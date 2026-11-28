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
import { compareByCreation } from '../domain/crypto';

export const REBRIEF_DB_NAME = 'rebrief_local_v1';
export const REBRIEF_DB_VERSION = 2;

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
  readonly observedCloudEgressCount?: number;
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly onlineAtStart: boolean;
  readonly detail: string;
}

export interface QuarantinedLegacyProposalEntry {
  readonly id: string;
  readonly quarantinedAt: string;
  readonly reason: 'unprovable_legacy_workspace_ownership';
  readonly legacyProposal: Record<string, unknown>;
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
    indexes: { 'by-Packet': string; 'by-workspace': string };
  };
  quarantinedLegacyProposals: {
    key: string;
    value: QuarantinedLegacyProposalEntry;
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

/** Closes the shared connection. Used by tests to simulate a page reload. */
export async function resetDbConnectionForTests(): Promise<void> {
  const pending = dbPromise;
  dbPromise = null;
  if (pending) {
    try {
      (await pending).close();
    } catch {
      // The connection never opened; nothing to close.
    }
  }
}

async function getDb(): Promise<IDBPDatabase<RebriefDbSchema>> {
  if (!globalThis.indexedDB) {
    throw new StorageFailureError(
      'IndexedDB is unavailable in this browser context. Local storage cannot initialize.',
    );
  }
  if (!dbPromise) {
    dbPromise = openDB<RebriefDbSchema>(REBRIEF_DB_NAME, REBRIEF_DB_VERSION, {
      // Another tab wants to upgrade or delete the database: step aside instead of blocking it.
      blocking(_currentVersion, _blockedVersion, event) {
        (event.target as IDBDatabase | null)?.close();
        dbPromise = null;
      },
      terminated() {
        dbPromise = null;
      },
      async upgrade(db, oldVersion, _newVersion, tx) {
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

        if (!db.objectStoreNames.contains('quarantinedLegacyProposals')) {
          db.createObjectStore('quarantinedLegacyProposals', { keyPath: 'id' });
        }

        if (!db.objectStoreNames.contains('cloudProposals')) {
          const store = db.createObjectStore('cloudProposals', { keyPath: 'id' });
          store.createIndex('by-Packet', 'approvalPacketId');
          store.createIndex('by-workspace', 'workspaceId');
        } else if (oldVersion < 2) {
          const proposalStore = tx.objectStore('cloudProposals');
          if (!proposalStore.indexNames.contains('by-workspace')) {
            proposalStore.createIndex('by-workspace', 'workspaceId');
          }

          // Upgrade from v1 without wiping legitimate user data:
          // Quarantine any legacy proposals whose workspace ownership cannot be proven.
          const workspaceKeys = new Set(
            await tx.objectStore('workspaces').getAllKeys(),
          );
          // Check if any snapshot explicitly embedded a legacy proposal id -> provable owner
          const allSnapshots = await tx.objectStore('snapshots').getAll();
          const snapshotOwnerByProposalId = new Map<string, Set<string>>();
          for (const snap of allSnapshots) {
            const propId = snap?.cloudProposal?.id;
            if (typeof propId === 'string' && workspaceKeys.has(snap.workspaceId)) {
              const owners = snapshotOwnerByProposalId.get(propId) ?? new Set<string>();
              owners.add(snap.workspaceId);
              snapshotOwnerByProposalId.set(propId, owners);
            }
          }

          const existingProposals = (await proposalStore.getAll()) as unknown as Record<
            string,
            unknown
          >[];
          const quarantineStore = tx.objectStore('quarantinedLegacyProposals');
          const nowIso = new Date().toISOString();

          for (const rawProp of existingProposals) {
            const id = typeof rawProp.id === 'string' ? rawProp.id : '';
            if (!id) continue;
            const explicitWsId =
              typeof rawProp.workspaceId === 'string' ? rawProp.workspaceId : '';

            if (explicitWsId && workspaceKeys.has(explicitWsId)) {
              continue;
            }

            const inferredOwners = snapshotOwnerByProposalId.get(id);
            if (inferredOwners && inferredOwners.size === 1) {
              const singleOwner = Array.from(inferredOwners)[0]!;
              await proposalStore.put({
                ...(rawProp as unknown as CloudContinuationProposal),
                workspaceId: singleOwner,
              });
              continue;
            }

            // Ownership is unprovable -> quarantine instead of assigning to whichever project opens
            await quarantineStore.put({
              id,
              quarantinedAt: nowIso,
              reason: 'unprovable_legacy_workspace_ownership',
              legacyProposal: rawProp,
            });
            await proposalStore.delete(id);
          }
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
    return all.sort((a, b) =>
      a.updatedAt === b.updatedAt ? compareByCreation(b, a) : a.updatedAt < b.updatedAt ? 1 : -1,
    );
  } catch (err) {
    if (err instanceof StorageFailureError) throw err;
    throw new StorageFailureError('Failed to read projects from IndexedDB.', err);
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
    const [sources, revisions, records, snapshots, scopedProposals] = await Promise.all([
      db.getAllFromIndex('sources', 'by-workspace', workspaceId),
      db.getAllFromIndex('revisions', 'by-workspace', workspaceId),
      db.getAllFromIndex('records', 'by-workspace', workspaceId),
      db.getAllFromIndex('snapshots', 'by-workspace', workspaceId),
      db.getAllFromIndex('cloudProposals', 'by-workspace', workspaceId),
    ]);

    // Defensive ownership guard: exclude any record/proposal without matching workspaceId
    const ownedProposals = scopedProposals.filter((p) => p.workspaceId === workspaceId);

    // Creation order with a stable tiebreak, so lists never reshuffle after a reload.
    sources.sort(compareByCreation);
    revisions.sort((a, b) => a.revisionNumber - b.revisionNumber || compareByCreation(a, b));
    records.sort(compareByCreation);
    snapshots.sort((a, b) => compareByCreation(b, a));
    ownedProposals.sort((a, b) => compareByCreation(b, a));

    return {
      workspace,
      sources,
      revisions,
      records,
      snapshots,
      cloudProposals: ownedProposals,
    };
  } catch (err) {
    if (err instanceof StorageFailureError) throw err;
    throw new StorageFailureError('Failed to load project data from IndexedDB.', err);
  }
}

export async function saveWorkspaceBundle(bundle: WorkspaceStateBundle): Promise<void> {
  try {
    const wsId = bundle.workspace.id;
    for (const prop of bundle.cloudProposals) {
      if (prop.workspaceId !== wsId) {
        throw new StorageFailureError(
          `Proposal ownership mismatch: cannot save proposal "${prop.id}" (owner "${String(prop.workspaceId)}") into project "${wsId}".`,
        );
      }
    }

    const db = await getDb();
    const tx = db.transaction(
      ['workspaces', 'sources', 'revisions', 'records', 'snapshots', 'cloudProposals'],
      'readwrite',
    );

    await tx.objectStore('workspaces').put(bundle.workspace);

    const existingRecords = await tx
      .objectStore('records')
      .index('by-workspace')
      .getAllKeys(wsId);
    const nextRecordIds = new Set(bundle.records.map((r) => r.id));
    for (const oldKey of existingRecords) {
      if (!nextRecordIds.has(oldKey)) {
        await tx.objectStore('records').delete(oldKey);
      }
    }

    const existingProposals = await tx
      .objectStore('cloudProposals')
      .index('by-workspace')
      .getAllKeys(wsId);
    const nextProposalIds = new Set(bundle.cloudProposals.map((p) => p.id));
    for (const oldPropKey of existingProposals) {
      if (!nextProposalIds.has(oldPropKey)) {
        await tx.objectStore('cloudProposals').delete(oldPropKey);
      }
    }

    for (const src of bundle.sources) {
      await tx.objectStore('sources').put(src);
    }
    for (const rev of bundle.revisions) {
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
      `Failed to save local changes (${err instanceof Error ? err.message : String(err)}).`,
      err,
    );
  }
}

export async function deleteWorkspaceCompletely(workspaceId: string): Promise<void> {
  try {
    const db = await getDb();
    const tx = db.transaction(
      ['workspaces', 'sources', 'revisions', 'records', 'snapshots', 'cloudProposals'],
      'readwrite',
    );
    await tx.objectStore('workspaces').delete(workspaceId);
    for (const storeName of [
      'sources',
      'revisions',
      'records',
      'snapshots',
      'cloudProposals',
    ] as const) {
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
    throw new StorageFailureError('Failed to delete project from IndexedDB.', err);
  }
}

export async function listQuarantinedLegacyProposals(): Promise<
  QuarantinedLegacyProposalEntry[]
> {
  try {
    const db = await getDb();
    return await db.getAll('quarantinedLegacyProposals');
  } catch {
    return [];
  }
}

export async function clearQuarantinedLegacyProposals(): Promise<void> {
  const db = await getDb();
  await db.clear('quarantinedLegacyProposals');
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
