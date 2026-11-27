import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type {
  CloudContinuationProposal,
  EvidenceRecord,
  HandoffSnapshot,
  Source,
  SourceRevision,
  Workspace,
} from '../domain/types';
import type { WorkspaceStateBundle } from '../domain/ledger';

export const REBRIEF_DB_NAME = 'rebrief_local_v1';
export const REBRIEF_DB_VERSION = 1;

export interface CapabilityObservationLog {
  readonly id: string;
  readonly recordedAt: string;
  readonly action:
    | 'probe_environment'
    | 'prepare_local_ai'
    | 'test_on_device'
    | 'test_in_cloud'
    | 'extract_source_on_device'
    | 'synthesize_cloud_continuation';
  readonly requestedMode: 'ONLY_ON_DEVICE' | 'ONLY_IN_CLOUD' | 'DIAGNOSTIC';
  readonly observedInferenceSource: 'ON_DEVICE' | 'IN_CLOUD' | 'NONE';
  readonly rawSdkInferenceSource: string | null;
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly onlineAtStart: boolean;
  readonly detail: string;
}

interface RebriefDbSchema extends DBSchema {
  workspaces: {
    key: string;
    value: Workspace;
  };
  sources: {
    key: string;
    value: Source;
    indexes: { 'by-workspace': string };
  };
  revisions: {
    key: string;
    value: SourceRevision;
    indexes: { 'by-workspace': string; 'by-source': string };
  };
  records: {
    key: string;
    value: EvidenceRecord;
    indexes: { 'by-workspace': string; 'by-source': string };
  };
  snapshots: {
    key: string;
    value: HandoffSnapshot;
    indexes: { 'by-workspace': string };
  };
  cloudProposals: {
    key: string;
    value: CloudContinuationProposal;
    indexes: { 'by-Packet': string };
  };
  observations: {
    key: string;
    value: CapabilityObservationLog;
  };
}

export class StorageFailureError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'StorageFailureError';
    if (cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = cause;
    }
  }
}

let dbPromise: Promise<IDBPDatabase<RebriefDbSchema>> | null = null;

export function resetDbConnectionForTests(): void {
  dbPromise = null;
}

async function getDb(): Promise<IDBPDatabase<RebriefDbSchema>> {
  if (!globalThis.indexedDB) {
    throw new StorageFailureError(
      'IndexedDB is unavailable in this browser context. Local source persistence cannot initialize.',
    );
  }
  if (!dbPromise) {
    dbPromise = openDB<RebriefDbSchema>(REBRIEF_DB_NAME, REBRIEF_DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('workspaces')) {
          db.createObjectStore('workspaces', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('sources')) {
          const store = db.createObjectStore('sources', { keyPath: 'id' });
          store.createIndex('by-workspace', 'workspaceId');
        }
        if (!db.objectStoreNames.contains('revisions')) {
          const store = db.createObjectStore('revisions', { keyPath: 'id' });
          store.createIndex('by-workspace', 'workspaceId');
          store.createIndex('by-source', 'sourceId');
        }
        if (!db.objectStoreNames.contains('records')) {
          const store = db.createObjectStore('records', { keyPath: 'id' });
          store.createIndex('by-workspace', 'workspaceId');
          store.createIndex('by-source', 'sourceId');
        }
        if (!db.objectStoreNames.contains('snapshots')) {
          const store = db.createObjectStore('snapshots', { keyPath: 'id' });
          store.createIndex('by-workspace', 'workspaceId');
        }
        if (!db.objectStoreNames.contains('cloudProposals')) {
          const store = db.createObjectStore('cloudProposals', { keyPath: 'id' });
          store.createIndex('by-Packet', 'approvalPacketId');
        }
        if (!db.objectStoreNames.contains('observations')) {
          db.createObjectStore('observations', { keyPath: 'id' });
        }
      },
    }).catch((err) => {
      dbPromise = null;
      throw new StorageFailureError(
        `Failed to open IndexedDB (${err instanceof Error ? err.message : String(err)}).`,
        err,
      );
    });
  }
  return dbPromise;
}

export async function listWorkspaces(): Promise<Workspace[]> {
  try {
    const db = await getDb();
    const all = await db.getAll('workspaces');
    return all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  } catch (err) {
    if (err instanceof StorageFailureError) throw err;
    throw new StorageFailureError('Failed to read workspaces from IndexedDB.', err);
  }
}

export async function loadWorkspaceBundle(
  workspaceId: string,
): Promise<WorkspaceStateBundle | null> {
  try {
    const db = await getDb();
    const workspace = await db.get('workspaces', workspaceId);
    if (!workspace) {
      return null;
    }
    const [sources, revisions, records, snapshots, allProposals] = await Promise.all([
      db.getAllFromIndex('sources', 'by-workspace', workspaceId),
      db.getAllFromIndex('revisions', 'by-workspace', workspaceId),
      db.getAllFromIndex('records', 'by-workspace', workspaceId),
      db.getAllFromIndex('snapshots', 'by-workspace', workspaceId),
      db.getAll('cloudProposals'),
    ]);

    sources.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    revisions.sort((a, b) => a.revisionNumber - b.revisionNumber);
    records.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    snapshots.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    allProposals.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    return {
      workspace,
      sources,
      revisions,
      records,
      snapshots,
      cloudProposals: allProposals,
    };
  } catch (err) {
    if (err instanceof StorageFailureError) throw err;
    throw new StorageFailureError('Failed to load workspace bundle from IndexedDB.', err);
  }
}

export async function saveWorkspaceBundle(bundle: WorkspaceStateBundle): Promise<void> {
  try {
    const db = await getDb();
    const tx = db.transaction(
      ['workspaces', 'sources', 'revisions', 'records', 'snapshots', 'cloudProposals'],
      'readwrite',
    );

    await tx.objectStore('workspaces').put(bundle.workspace);

    const existingRecords = await tx
      .objectStore('records')
      .index('by-workspace')
      .getAllKeys(bundle.workspace.id);
    const nextRecordIds = new Set(bundle.records.map((r) => r.id));
    for (const oldKey of existingRecords) {
      if (!nextRecordIds.has(oldKey)) {
        await tx.objectStore('records').delete(oldKey);
      }
    }

    for (const src of bundle.sources) {
      await tx.objectStore('sources').put(src);
    }
    for (const rev of bundle.revisions) {
      // Immutable SourceRevision check: never overwrite an existing revision with different hash
      const prev = await tx.objectStore('revisions').get(rev.id);
      if (prev && prev.contentHash !== rev.contentHash) {
        throw new StorageFailureError(
          `Immutability violation: SourceRevision "${rev.id}" already exists with a different content hash.`,
        );
      }
      if (!prev) {
        await tx.objectStore('revisions').put(rev);
      }
    }
    for (const rec of bundle.records) {
      await tx.objectStore('records').put(rec);
    }
    for (const snap of bundle.snapshots) {
      await tx.objectStore('snapshots').put(snap);
    }
    for (const prop of bundle.cloudProposals) {
      await tx.objectStore('cloudProposals').put(prop);
    }

    await tx.done;
  } catch (err) {
    if (err instanceof StorageFailureError) throw err;
    throw new StorageFailureError(
      `Failed to persist workspace state (${err instanceof Error ? err.message : String(err)}).`,
      err,
    );
  }
}

export async function deleteWorkspaceCompletely(workspaceId: string): Promise<void> {
  try {
    const db = await getDb();
    const tx = db.transaction(
      ['workspaces', 'sources', 'revisions', 'records', 'snapshots'],
      'readwrite',
    );
    await tx.objectStore('workspaces').delete(workspaceId);
    for (const storeName of ['sources', 'revisions', 'records', 'snapshots'] as const) {
      const keys = await tx
        .objectStore(storeName)
        .index('by-workspace')
        .getAllKeys(workspaceId);
      for (const k of keys) {
        await tx.objectStore(storeName).delete(k);
      }
    }
    await tx.done;
  } catch (err) {
    if (err instanceof StorageFailureError) throw err;
    throw new StorageFailureError('Failed to delete workspace from IndexedDB.', err);
  }
}

export async function recordCapabilityObservation(
  entry: CapabilityObservationLog,
): Promise<void> {
  try {
    const db = await getDb();
    await db.put('observations', entry);
  } catch {
    // Diagnostic log persistence failure must never crash core workflow
  }
}

export async function listCapabilityObservations(): Promise<CapabilityObservationLog[]> {
  try {
    const db = await getDb();
    const all = await db.getAll('observations');
    return all.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt)).slice(0, 50);
  } catch {
    return [];
  }
}
