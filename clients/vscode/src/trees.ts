import * as vscode from 'vscode';
import type { Job } from './contract';
import { explain, isVerified, outcomeOf } from './messages';
import { wait, type Session } from './session';

// The service writes {instance}/{scope}/{table}/{file} below its root.
const levels = ['server', 'package', 'table', 'file'];

type FileNode = { uri: vscode.Uri; name: string; level: number };

export class FilesTree implements vscode.TreeDataProvider<FileNode> {
  private changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;

  constructor(private root: () => string) {}
  refresh() { this.changed.fire(); }

  async getChildren(node?: FileNode): Promise<FileNode[]> {
    const parent = node?.uri ?? (this.root() ? vscode.Uri.file(this.root()) : undefined);
    if (!parent) return [];
    const level = node ? node.level + 1 : 0;
    const wanted = level === levels.length - 1 ? vscode.FileType.File : vscode.FileType.Directory;
    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(parent);
    } catch {
      // Nothing was opened yet, or the folder went away.
      return [];
    }
    // The service refuses links, and names with a dot in front are its temporary files.
    return entries.filter(([name, type]) => type === wanted && !name.startsWith('.'))
      .map(([name]) => ({ uri: vscode.Uri.joinPath(parent, name), name, level }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  getTreeItem(node: FileNode): vscode.TreeItem {
    const isFile = node.level === levels.length - 1;
    const item = new vscode.TreeItem(node.name, isFile ? vscode.TreeItemCollapsibleState.None : vscode.TreeItemCollapsibleState.Collapsed);
    item.id = node.uri.toString();
    item.iconPath = new vscode.ThemeIcon(levels[node.level]);
    if (isFile) {
      item.resourceUri = node.uri;
      item.command = { command: 'vscode.open', title: 'Open', arguments: [node.uri] };
    }
    return item;
  }
}

export type JobNode = { job: Job } | { line: string };

export class JobsTree implements vscode.TreeDataProvider<JobNode> {
  private changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;

  constructor(private session: Session) {}
  refresh() { this.changed.fire(); }

  async getChildren(node?: JobNode): Promise<JobNode[]> {
    if (node) return 'job' in node ? details(node.job).map(line => ({ line })) : [];
    if (!this.session.connection()) return [];
    try {
      const { jobs } = await this.session.ask<{ jobs: Job[] }>('job.list', {}, wait.local);
      return jobs.reverse().map(job => ({ job }));
    } catch (error) {
      return [{ line: explain(outcomeOf(error)) }];
    }
  }

  getTreeItem(node: JobNode): vscode.TreeItem {
    if ('line' in node) return new vscode.TreeItem(node.line, vscode.TreeItemCollapsibleState.None);
    const { job } = node;
    const item = new vscode.TreeItem(job.name ?? job.recordId, vscode.TreeItemCollapsibleState.Collapsed);
    item.id = 'job.' + job.jobId;
    item.description = `${stateText(job)}, ${job.table}.${job.field}`;
    item.contextValue = 'job.' + job.state;
    return item;
  }
}

function stateText(job: Job): string {
  if (job.state === 'saved' || job.state === 'verified' && !isVerified(job)) return 'saved, capture not proven';
  return job.state.replaceAll('_', ' ');
}

function details(job: Job): string[] {
  return [
    `Job: ${job.jobId}`,
    `Instance: ${job.origin}`,
    `User: ${job.user?.name ?? 'unknown'}`,
    `Scope: ${job.scope?.name ?? 'unknown'}`,
    `Update set: ${job.updateSet ? `${job.updateSet.name} (${job.updateSet.state})` : 'unknown'}`,
    `Based on revision: ${job.baseRevision}`,
    ...(job.revision ? [`Revision read back: ${job.revision}`] : []),
    ...(job.value ? [`Value: ${job.value.replaceAll('_', ' ')}`] : []),
    ...(job.capture ? [`Capture: ${job.capture.replaceAll('_', ' ')}`] : []),
    ...job.problems.map(explain),
    `Changed: ${job.updatedAt}`,
  ];
}
