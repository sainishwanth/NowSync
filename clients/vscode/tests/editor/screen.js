// What the user sees and does in the window, over the DevTools connection of this VS Code.
// The extension API cannot tell what the status bar, a list or a notification shows.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

// Checks a condition until it holds. The time limit only ends a test that has failed.
async function until(what, check, ms = 15000) {
  for (const end = Date.now() + ms; ;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error('never happened: ' + what);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

class Screen {
  serial = 0;
  waiting = new Map();

  static async connect(userFolder) {
    const port = await until('a DevTools port', () => {
      try { return readFileSync(join(userFolder, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch { return undefined; }
    });
    const page = await until('the window', async () => {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      return targets.find(target => target.type === 'page' && target.url.includes('workbench'));
    });
    const screen = new Screen();
    screen.socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((yes, no) => { screen.socket.onopen = yes; screen.socket.onerror = () => no(new Error('no DevTools connection')); });
    screen.socket.onmessage = event => {
      const { id, result, error } = JSON.parse(event.data);
      const { yes, no } = screen.waiting.get(id) ?? {};
      screen.waiting.delete(id);
      if (error) no?.(new Error(error.message));
      else yes?.(result);
    };
    return screen;
  }

  close() { this.socket.close(); }

  send(method, params = {}) {
    const id = ++this.serial;
    return new Promise((yes, no) => {
      this.waiting.set(id, { yes, no });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  // Runs a function of the page. It cannot use anything from around it.
  async page(run, ...args) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', {
      expression: `(${run})(...${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  // The visible texts of all elements that match.
  texts(selector) {
    return this.page(css => [...document.querySelectorAll(css)].filter(item => item.checkVisibility() && item.getClientRects().length)
      .map(item => item.innerText.replace(/\s+/g, ' ').trim()), selector);
  }

  async status() { return (await this.texts('.statusbar-item')).find(text => text.startsWith('NowSync:')); }
  rows() { return this.texts('.quick-input-widget .monaco-list-row'); }
  notes() { return this.texts('.notification-list-item-message'); }
  // Keys only reach the list once it has the focus.
  picking() { return this.page(() => document.activeElement?.closest('.quick-input-widget') != null); }
  dialogs() { return this.texts('.monaco-dialog-box'); }

  async click(selector, text) {
    const at = await until(`${text} to click`, () => this.page((css, wanted) => {
      const item = [...document.querySelectorAll(css)].find(e => e.checkVisibility() && e.innerText.replace(/\s+/g, ' ').trim().startsWith(wanted));
      if (!item) return undefined;
      const { x, y, width, height } = item.getBoundingClientRect();
      return { x: x + Math.min(width / 2, 60), y: y + height / 2 };
    }, selector, text));
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await this.send('Input.dispatchMouseEvent', { type, ...at, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
    }
  }

  async press(key, code) {
    for (const type of ['rawKeyDown', 'keyUp']) await this.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code });
  }
}

module.exports = { Screen, until };
