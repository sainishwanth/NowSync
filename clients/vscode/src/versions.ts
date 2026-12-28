import * as vscode from 'vscode';

const scheme = 'nowsync';

// A part of one line that runs a command of this extension.
export type Link = { line: number; from: number; to: number; command: string; argument: unknown };

// Texts that are shown but are no files. Documents of a content provider are
// read-only and never unsaved. The text is only kept in memory, while a tab shows it.
export class Versions implements vscode.TextDocumentContentProvider, vscode.DocumentLinkProvider {
  private texts = new Map<string, string>();
  private links = new Map<string, Link[]>();
  private serial = 0;

  register(): vscode.Disposable[] {
    return [
      vscode.workspace.registerTextDocumentContentProvider(scheme, this),
      vscode.languages.registerDocumentLinkProvider({ scheme }, this),
      vscode.window.tabGroups.onDidChangeTabs(event => { if (event.closed.length) this.forget(event.closed); }),
    ];
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.texts.get(uri.toString()) ?? 'This version is no longer loaded. Run the NowSync command again.';
  }

  provideDocumentLinks(document: vscode.TextDocument): vscode.DocumentLink[] {
    return (this.links.get(document.uri.toString()) ?? []).map(({ line, from, to, command, argument }) =>
      new vscode.DocumentLink(new vscode.Range(line, from, line, to), vscode.Uri.parse(`command:${command}?${encodeURIComponent(JSON.stringify([argument]))}`)));
  }

  async diff(file: string, title: string, left: string, right: string) {
    await vscode.commands.executeCommand('vscode.diff', this.add(file, left), this.add(file, right), `${baseName(file)}: ${title}`, { preview: false });
  }

  async show(file: string, text: string, links: Link[] = []) {
    const uri = this.add(file, text);
    this.links.set(uri.toString(), links);
    await vscode.window.showTextDocument(uri, { preview: false });
  }

  // The file name stays the last part of the path, so the editor picks the language by its ending.
  private add(file: string, text: string): vscode.Uri {
    const uri = vscode.Uri.from({ scheme, path: `/${++this.serial}/${baseName(file)}` });
    this.texts.set(uri.toString(), text);
    return uri;
  }

  // Moving a tab to another group also closes it, so look at the tabs that are left.
  private forget(closed: readonly vscode.Tab[]) {
    const open = new Set(vscode.window.tabGroups.all.flatMap(group => group.tabs).flatMap(shown));
    for (const uri of closed.flatMap(shown)) if (!open.has(uri)) {
      this.texts.delete(uri);
      this.links.delete(uri);
    }
  }
}

function shown(tab: vscode.Tab): string[] {
  const input = tab.input;
  if (input instanceof vscode.TabInputText) return [input.uri.toString()];
  if (input instanceof vscode.TabInputTextDiff) return [input.original.toString(), input.modified.toString()];
  return [];
}

export function baseName(file: string): string {
  return file.split(/[\\/]/).pop() ?? file;
}
