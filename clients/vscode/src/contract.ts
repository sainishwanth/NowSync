// The parts of contracts/v1/types.ts that this client reads. The tests check every
// message, also the made-up replies, against contracts/v1/schema.json.
export type Named = { id: string; name: string };
export type UpdateSet = Named & { state: string };

export type Job = {
  jobId: string; state: string; origin: string; table: string; recordId: string; field: string;
  baseRevision: string; createdAt: string; updatedAt: string; problems: string[];
  name?: string; path?: string; revision?: string; user?: Named; scope?: Named; updateSet?: UpdateSet;
  value?: string; capture?: string;
};

export type Review = {
  job: Job; local: string; remote: string; remoteRevision: string; preconditions: string[]; production: boolean;
  notProductionSince?: string;
  recordMoved?: { fromRevision: string; updatedBy?: string; updatedOn?: string };
  user: Named; scope?: Named; updateSet?: UpdateSet; reviewId?: string;
};

export type PushStatus = { enabled: boolean };

export type Resolved = { origin: string; name: string; table: string; field: string; revision: string; state: 'synced' | 'modified' | 'missing' };
export type Difference = { base: string; local: string; remote: string; revision: string; remoteRevision: string };
export type HistoryEntry = { id: string; revision: string; savedAt: string; source: 'replaced' | 'server' | 'local' };
export type Report = {
  origin: string; user: Named; updateSet: UpdateSet; hidden: number; unnamed: number;
  records: { table: string; recordId: string; name?: string }[];
};
