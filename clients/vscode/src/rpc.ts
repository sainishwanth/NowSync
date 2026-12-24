// JSON-RPC 2.0, one message per line, in both directions. No editor types here.
export type Outcome = { outcome: string };

export class Peer {
  private parts = '';
  private serial = 0;
  private waiting = new Map<number, (err: Outcome | null, result?: unknown) => void>();
  closed = false;

  constructor(
    private write: (line: string) => void,
    private handlers: Record<string, (params: unknown) => unknown | Promise<unknown>>,
  ) {}

  request(method: string, params: unknown, ms: number): Promise<unknown> {
    if (this.closed) return reject('disconnected');
    const id = ++this.serial;
    return new Promise((resolve, done) => {
      const timer = setTimeout(() => {
        if (this.waiting.delete(id)) done(fail('timeout'));
      }, ms);
      this.waiting.set(id, (err, result) => {
        clearTimeout(timer);
        if (err) done(fail(err.outcome));
        else resolve(result);
      });
      this.send({ id, method, params });
    });
  }

  send(message: Record<string, unknown>) {
    this.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }

  feed(chunk: string) {
    this.parts += chunk;
    let at: number;
    while ((at = this.parts.indexOf('\n')) >= 0) {
      const line = this.parts.slice(0, at);
      this.parts = this.parts.slice(at + 1);
      if (line.trim()) void this.receive(line);
    }
  }

  close() {
    this.closed = true;
    for (const done of this.waiting.values()) done({ outcome: 'disconnected' });
    this.waiting.clear();
  }

  private async receive(line: string) {
    let message: { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: { data?: { outcome?: string } } };
    try { message = JSON.parse(line); } catch { return; }
    if (message.method == null && (typeof message.id === 'number' || typeof message.id === 'string')) {
      const done = this.waiting.get(Number(message.id));
      if (!done) return;
      this.waiting.delete(Number(message.id));
      if (message.error) done({ outcome: message.error.data?.outcome ?? 'internal_error' });
      else done(null, message.result);
      return;
    }
    if (typeof message.method !== 'string' || message.id == null) return;
    const handler = this.handlers[message.method];
    if (!handler) {
      this.send({ id: message.id, error: { code: -32601, message: 'method_not_found', data: { outcome: 'method_not_found' } } });
      return;
    }
    try {
      this.send({ id: message.id, result: await handler(message.params) });
    } catch {
      this.send({ id: message.id, error: { code: -32603, message: 'internal_error', data: { outcome: 'internal_error' } } });
    }
  }
}

function fail(outcome: string): Error & Outcome {
  return Object.assign(new Error(outcome), { outcome });
}
function reject(outcome: string): Promise<never> {
  return Promise.reject(fail(outcome));
}
