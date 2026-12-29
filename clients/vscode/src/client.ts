import { Peer } from './rpc';

const calls = ['editor.register', 'editor.open', 'editor.state', 'field.open', 'field.refresh', 'field.diff', 'workspace.resolve',
  'push.status', 'edit.stage', 'edit.review', 'edit.commit', 'edit.cancel',
  'conflict.resolve', 'history.list', 'history.read', 'report.updates', 'review.list', 'script.origins', 'script.find',
  'job.list', 'job.reconcile', 'job.changed', 'editor.context', 'context.changed',
  // Not a request: the push review shows when the user marked an instance as not production.
  // Without it the service refuses such a push. An older service does not know it.
  'push.not-production',
  // The same for a review that says when only the revision of the record has changed.
  // Without it that is a conflict.
  'push.record-moved'];

export type OpenRequest = {
  path: string; origin: string; table: string; recordId: string; field: string; name: string;
  revision: string; localChanges: boolean; production: boolean;
};

export type Handlers = {
  open: (request: OpenRequest) => Promise<{ opened: boolean }>;
  state: (path: string) => { open: boolean; unsaved: boolean };
  jobChanged: () => void;
  contextChanged: (origin: string) => void;
};

export async function greet(peer: Peer, workspace: string | undefined) {
  const hello = await peer.request('session.hello', {
    major: 1, minor: 1, kind: 'vscode', clientId: 'vscode-' + process.pid,
    wanted: calls.map(name => ({ name, version: 1 })),
  }, 5000) as { major: number; enabled?: { name: string }[] };
  if (hello.major !== 1) throw Object.assign(new Error('incompatible_major'), { outcome: 'incompatible_major' });
  const enabled = new Set((hello.enabled ?? []).map(item => item.name));
  for (const name of ['editor.register', 'editor.open', 'editor.state']) {
    if (!enabled.has(name)) throw Object.assign(new Error('unsupported'), { outcome: 'unsupported' });
  }
  const registered = await peer.request('editor.register', {
    surface: 'vscode', actions: ['open', 'state'], ...(workspace ? { workspace } : {}),
  }, 5000) as { workspaceRoot?: string };
  return { root: registered.workspaceRoot ?? '', enabled };
}

export function editorHandlers(handlers: Handlers): Record<string, (params: unknown) => unknown | Promise<unknown>> {
  return {
    'editor.open': params => handlers.open(params as OpenRequest),
    'editor.state': params => handlers.state((params as { path: string }).path),
    'context.changed': params => { handlers.contextChanged((params as { origin: string }).origin); return {}; },
    'job.changed': () => { handlers.jobChanged(); return {}; },
  };
}
