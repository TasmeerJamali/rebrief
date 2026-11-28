import { beforeEach, describe, expect, it } from 'vitest';
import { openDB } from 'idb';
import { createHandoffSnapshot } from '../../src/domain/handoff';
import { createWorkspace, type WorkspaceStateBundle } from '../../src/domain/ledger';
import { validateExtractedCandidates } from '../../src/domain/evidence';
import {
  deleteWorkspaceCompletely,
  listQuarantinedLegacyProposals,
  listWorkspaces,
  loadWorkspaceBundle,
  REBRIEF_DB_NAME,
  resetDbConnectionForTests,
  saveWorkspaceBundle,
  StorageConflictError,
  StorageFailureError,
} from '../../src/storage/indexedDbStore';
import { approve, confirm, makeProject, proposalFrom, revisionOf, suggest, withRecords, wipeTestIndexedDb } from './helpers';

/**
 * Persistence tests run against fake-indexeddb, an in-memory IndexedDB implementation.
 */

async function projectWithProposal(name: string): Promise<WorkspaceStateBundle> {
  let project = await makeProject([{ title: `${name} notes`, content: `Decision for ${name}: use plan ${name}.` }], { name });
  const decision = confirm(
    project,
    suggest(project, 0, { statement: `Use plan ${name}.`, quotation: `Decision for ${name}: use plan ${name}.` }),
  );
  project = withRecords(project, [decision]);
  const proposal = proposalFrom(await approve(project, [decision.id]));
  const snapshot = await createHandoffSnapshot({ ...project, cloudProposal: proposal });
  return { ...project, cloudProposals: [proposal], snapshots: [snapshot] };
}

describe('project storage', () => {
  beforeEach(async () => {
    await wipeTestIndexedDb();
  });

  it('keeps each project cloud suggestions inside that project', async () => {
    const alpha = await projectWithProposal('Alpha');
    const beta = await projectWithProposal('Beta');
    await saveWorkspaceBundle(alpha);
    await saveWorkspaceBundle(beta);

    // A fresh connection, as after a page reload.
    await resetDbConnectionForTests();
    const loadedAlpha = (await loadWorkspaceBundle(alpha.workspace.id))!;
    const loadedBeta = (await loadWorkspaceBundle(beta.workspace.id))!;

    expect(loadedAlpha.cloudProposals.map((p) => p.id)).toEqual([alpha.cloudProposals[0]!.id]);
    expect(loadedBeta.cloudProposals.map((p) => p.id)).toEqual([beta.cloudProposals[0]!.id]);
    expect(loadedAlpha.cloudProposals[0]!.workspaceId).toBe(alpha.workspace.id);
    expect(loadedAlpha.snapshots[0]!.cloudProposal?.id).toBe(alpha.cloudProposals[0]!.id);
    expect(loadedAlpha.records.map((r) => r.statement)).toEqual(['Use plan Alpha.']);
  });

  it('refuses to save one project suggestion into another project', async () => {
    const alpha = await projectWithProposal('Alpha');
    const beta = await projectWithProposal('Beta');
    await saveWorkspaceBundle(alpha);

    await expect(
      saveWorkspaceBundle({ ...beta, cloudProposals: [...beta.cloudProposals, alpha.cloudProposals[0]!] }),
    ).rejects.toBeInstanceOf(StorageFailureError);
    // The failed write left nothing behind.
    expect(await loadWorkspaceBundle(beta.workspace.id)).toBeNull();
  });

  it('deleting a project removes everything it owned and nothing else', async () => {
    const alpha = await projectWithProposal('Alpha');
    const beta = await projectWithProposal('Beta');
    await saveWorkspaceBundle(alpha);
    await saveWorkspaceBundle(beta);

    await deleteWorkspaceCompletely(alpha.workspace.id);

    expect(await loadWorkspaceBundle(alpha.workspace.id)).toBeNull();
    expect((await listWorkspaces()).map((w) => w.id)).toEqual([beta.workspace.id]);

    const db = await openDB(REBRIEF_DB_NAME);
    for (const store of ['sources', 'revisions', 'records', 'snapshots', 'cloudProposals'] as const) {
      const rows = (await db.getAll(store)) as { workspaceId: string }[];
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.workspaceId === beta.workspace.id)).toBe(true);
    }
    db.close();
  });

  it('upgrades an older database without losing projects, and sets aside suggestions it cannot place', async () => {
    const wsA = createWorkspace({ name: 'Legacy A', goal: '' });
    const wsB = createWorkspace({ name: 'Legacy B', goal: '' });

    // Build a version 1 database: suggestions had no project field and no project index.
    const v1 = await openDB(REBRIEF_DB_NAME, 1, {
      upgrade(db) {
        db.createObjectStore('workspaces', { keyPath: 'id' });
        db.createObjectStore('sources', { keyPath: 'id' }).createIndex('by-workspace', 'workspaceId');
        const rev = db.createObjectStore('revisions', { keyPath: 'id' });
        rev.createIndex('by-workspace', 'workspaceId');
        rev.createIndex('by-source', 'sourceId');
        const rec = db.createObjectStore('records', { keyPath: 'id' });
        rec.createIndex('by-workspace', 'workspaceId');
        rec.createIndex('by-source', 'sourceId');
        db.createObjectStore('snapshots', { keyPath: 'id' }).createIndex('by-workspace', 'workspaceId');
        db.createObjectStore('cloudProposals', { keyPath: 'id' }).createIndex('by-Packet', 'approvalPacketId');
        db.createObjectStore('observations', { keyPath: 'id' });
      },
    });
    const legacyProposal = (id: string) => ({
      id,
      approvalPacketId: `pkt_${id}`,
      approvalPacketHash: 'hash',
      observedInferenceSource: 'IN_CLOUD',
      modelName: 'old-model',
      createdAt: '2026-11-20T00:00:00.000Z',
      freshness: 'current',
      staleReason: null,
      summary: `Legacy ${id}`,
      recommendedNextActions: [],
      openRisksAndQuestions: [],
      rejectedReferenceCount: 0,
      validationNotes: [],
    });
    await v1.put('workspaces', wsA);
    await v1.put('workspaces', wsB);
    await v1.put('cloudProposals', legacyProposal('cprop_orphan'));
    await v1.put('cloudProposals', legacyProposal('cprop_traceable'));
    // One legacy suggestion can be traced: a snapshot of project A embedded it.
    await v1.put('snapshots', {
      id: 'snap_legacy',
      workspaceId: wsA.id,
      createdAt: '2026-11-20T00:00:00.000Z',
      cloudProposal: legacyProposal('cprop_traceable'),
    });
    v1.close();
    await resetDbConnectionForTests();

    const loadedA = (await loadWorkspaceBundle(wsA.id))!;
    const loadedB = (await loadWorkspaceBundle(wsB.id))!;

    expect(loadedA.workspace.name).toBe('Legacy A');
    expect(loadedB.workspace.name).toBe('Legacy B');
    // The traceable suggestion went to its provable owner. The orphan went to neither project.
    expect(loadedA.cloudProposals.map((p) => p.id)).toEqual(['cprop_traceable']);
    expect(loadedB.cloudProposals).toEqual([]);
    expect((await listQuarantinedLegacyProposals()).map((q) => q.id)).toEqual(['cprop_orphan']);
  });

  it('never rewrites a stored source revision', async () => {
    const project = await makeProject([{ title: 'Notes', content: 'Original text.' }]);
    await saveWorkspaceBundle(project);
    const forged = { ...project.revisions[0]!, content: 'Rewritten text.', contentHash: 'f'.repeat(64) };
    await expect(saveWorkspaceBundle({ ...project, revisions: [forged] })).rejects.toThrow(/Immutability/);
    expect((await loadWorkspaceBundle(project.workspace.id))!.revisions[0]!.content).toBe('Original text.');
  });

  it('keeps items in the order they were created, even when created in the same instant', async () => {
    const lines = Array.from({ length: 8 }, (_, i) => `Line ${i} holds decision ${i}.`);
    const project = await makeProject([{ title: 'Many', content: lines.join('\n') }]);
    const source = project.sources[0]!;
    // One model response yields several records with an identical timestamp.
    const extracted = validateExtractedCandidates({
      workspaceId: project.workspace.id,
      source,
      revision: revisionOf(project, source),
      nowIso: '2026-11-28T00:00:00.000Z',
      rawJsonText: JSON.stringify({
        candidates: lines.map((line, i) => ({ type: 'decision', statement: `Decision number ${i}`, quotation: line })),
      }),
    });
    expect(new Set(extracted.records.map((r) => r.createdAt)).size).toBe(1);
    await saveWorkspaceBundle(withRecords(project, extracted.records));

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await resetDbConnectionForTests();
      const loaded = (await loadWorkspaceBundle(project.workspace.id))!;
      expect(loaded.records.map((r) => r.statement)).toEqual(extracted.records.map((r) => r.statement));
    }
  });

  it('refuses a save that was based on an outdated copy of the project, and changes nothing', async () => {
    // Two tabs open the same project.
    const project = await makeProject([{ title: 'Notes', content: 'Keep this. Also this.' }]);
    await saveWorkspaceBundle(project);
    const tabA = (await loadWorkspaceBundle(project.workspace.id))!;
    const tabB = (await loadWorkspaceBundle(project.workspace.id))!;

    // Tab A adds an item and saves.
    const added = suggest(tabA, 0, { statement: 'Added in tab A', quotation: 'Keep this.' });
    const afterA = {
      ...withRecords(tabA, [added]),
      workspace: { ...tabA.workspace, updatedAt: '2026-11-28T10:00:01.000Z' },
    };
    await saveWorkspaceBundle(afterA, { expectedStoredUpdatedAt: tabA.workspace.updatedAt });

    // Tab B, still holding the old copy, renames the project.
    const staleRename = {
      ...tabB,
      workspace: { ...tabB.workspace, name: 'Renamed in tab B', updatedAt: '2026-11-28T10:00:02.000Z' },
    };
    await expect(
      saveWorkspaceBundle(staleRename, { expectedStoredUpdatedAt: tabB.workspace.updatedAt }),
    ).rejects.toBeInstanceOf(StorageConflictError);

    // Tab A's work is intact: the item is still there and the name did not change.
    const stored = (await loadWorkspaceBundle(project.workspace.id))!;
    expect(stored.workspace.name).toBe(project.workspace.name);
    expect(stored.records.map((r) => r.statement)).toEqual(['Added in tab A']);

    // A save that starts from the stored state goes through.
    await saveWorkspaceBundle(
      { ...stored, workspace: { ...stored.workspace, name: 'Renamed properly', updatedAt: '2026-11-28T10:00:03.000Z' } },
      { expectedStoredUpdatedAt: stored.workspace.updatedAt },
    );
    expect((await loadWorkspaceBundle(project.workspace.id))!.workspace.name).toBe('Renamed properly');

    // A project that was deleted elsewhere cannot be brought back by a stale save.
    await deleteWorkspaceCompletely(project.workspace.id);
    await expect(
      saveWorkspaceBundle(staleRename, { expectedStoredUpdatedAt: tabB.workspace.updatedAt }),
    ).rejects.toBeInstanceOf(StorageConflictError);
    expect(await loadWorkspaceBundle(project.workspace.id)).toBeNull();
  });

  it('a save that fails part way leaves nothing behind', async () => {
    const project = await makeProject([{ title: 'Notes', content: 'Original text. Second line.' }]);
    await saveWorkspaceBundle(project);

    // One save that renames the project, adds an item, and (wrongly) tries to rewrite a revision.
    const forgedRevision = { ...project.revisions[0]!, content: 'Rewritten text.', contentHash: 'f'.repeat(64) };
    const bad = {
      ...withRecords(project, [suggest(project, 0, { statement: 'Should not be stored', quotation: 'Second line.' })]),
      workspace: { ...project.workspace, name: 'Should not be stored either' },
      revisions: [forgedRevision],
    };
    await expect(saveWorkspaceBundle(bad)).rejects.toThrow(/Immutability/);

    const stored = (await loadWorkspaceBundle(project.workspace.id))!;
    expect(stored.workspace.name).toBe(project.workspace.name);
    expect(stored.records).toEqual([]);
    expect(stored.revisions[0]!.content).toBe('Original text. Second line.');
  });

  it('removes items that are no longer in the saved state', async () => {
    const project = await makeProject([{ title: 'Notes', content: 'Keep this. Drop this.' }]);
    const keep = suggest(project, 0, { statement: 'Keep this item', quotation: 'Keep this.' });
    const drop = suggest(project, 0, { statement: 'Drop this item', quotation: 'Drop this.' });
    await saveWorkspaceBundle(withRecords(project, [keep, drop]));
    await saveWorkspaceBundle(withRecords(project, [keep]));
    expect((await loadWorkspaceBundle(project.workspace.id))!.records.map((r) => r.id)).toEqual([keep.id]);
  });
});
