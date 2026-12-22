import { openDB } from 'idb';
import {
  addSourceWithInitialRevision,
  createManualRecord,
  createWorkspace,
  replaceSourceWithNewRevision,
  type WorkspaceStateBundle,
} from '../src/domain/ledger';
import {
  createHandoffSnapshot,
  evaluateSnapshotFreshness,
  verifySnapshotContentIntegrity,
} from '../src/domain/handoff';
import { sha256Hex } from '../src/domain/crypto';

export type Slot = 'sample' | 'personal';
// A minimal excerpt of TrailBeacon's fictional decision 04. Keep other sample notes out of this build.
export const sampleDecision =
  'Prioritize a desktop Chrome web app for v0.1 and defer the native Android app until after the shift-lead workflow is validated.';
export const sampleNote = [
  '# TrailBeacon · Decision 04',
  'Approved by the project owner · 18 Nov 2026',
  '',
  sampleDecision,
  '',
  'Crew supervisors review changes on laptops at the ranger station. A later brainstorm mentioned Android without replacing this decision.',
].join('\n');
export const kickoff = 'Build an Android-first native client in Kotlin before any desktop browser UI.';
export const replacement =
  'Ship a desktop review-only pilot first. Wait for supervisor sign-off before enabling offline edits.';
export type Book = WorkspaceStateBundle & { version: string };
export type Evidence =
  | { state: 'current'; decision: string; revision: number }
  | { state: 'stale' | 'unavailable' };
export const comparable = (text: string) => text.replace(/\r\n?/g, '\n').trim();
export function uniqueLine(content: string, selected: string) {
  const q = comparable(selected);
  return (
    q.length > 0 &&
    q.length <= 650 &&
    !q.includes('\n') &&
    comparable(content)
      .split('\n')
      .filter((s) => s.trim() === q).length === 1 &&
    content.indexOf(q) === content.lastIndexOf(q)
  );
}
export async function approve(note: string, line: string, slot: Slot, previous?: Book): Promise<Book> {
  const text = comparable(note),
    quote = comparable(line);
  if (!uniqueLine(text, quote))
    throw Error('Choose one unique, complete line of up to 650 characters from this note.');
  const workspace =
    previous?.workspace ??
    createWorkspace({
      name: slot === 'sample' ? 'TrailBeacon' : 'My handoff',
      goal: 'Check the decision before work starts.',
      isSampleWorkspace: slot === 'sample',
    });
  const pair = previous
    ? { source: previous.sources[0]!, revision: previous.revisions.at(-1)! }
    : await addSourceWithInitialRevision({
        workspace,
        existingSources: [],
        title: 'Decision record',
        origin: slot === 'sample' ? 'sample' : 'paste',
        content: text,
      });
  if (pair.revision.content !== text)
    throw Error('Save the changed source first, then review the new decision.');
  const record = createManualRecord({
    workspaceId: workspace.id,
    statement: quote,
    quotation: quote,
    type: 'decision',
    ...pair,
    acceptImmediatelyByActor: slot === 'sample' ? 'Example reviewer' : 'Local reviewer',
  });
  if (record.quotationVerification.status !== 'exact_unique') throw Error('Choose an unambiguous line.');
  const data = {
    workspace,
    sources: [pair.source],
    revisions: previous?.revisions ?? [pair.revision],
    records: [record],
  };
  const snapshot = await createHandoffSnapshot(data);
  return { ...data, snapshots: [snapshot], cloudProposals: [], version: crypto.randomUUID() };
}
export async function revise(book: Book, note: string): Promise<Book> {
  const { nextState } = await replaceSourceWithNewRevision({
    state: book,
    sourceId: book.sources[0]!.id,
    content: comparable(note),
  });
  return { ...nextState, version: crypto.randomUUID() };
}
export async function check(book?: Book): Promise<Evidence> {
  if (!book) return { state: 'unavailable' };
  try {
    const snapshot = book.snapshots[0],
      rec = book.records[0],
      rev = book.revisions.at(-1);
    if (
      !snapshot ||
      !rev ||
      !rec ||
      snapshot.schemaVersion !== 3 ||
      !(await verifySnapshotContentIntegrity(snapshot)) ||
      (await sha256Hex(rev.content)) !== rev.contentHash
    )
      return { state: 'unavailable' };
    if (
      evaluateSnapshotFreshness({ ...book, snapshot }).freshness !== 'current' ||
      rec.lifecycleState !== 'accepted' ||
      !rec.userConfirmation ||
      rec.sourceRevisionId !== rev.id ||
      rec.quotation !== rec.statement ||
      snapshot.activeDecisions.length !== 1 ||
      snapshot.activeDecisions[0]?.statement !== rec.statement ||
      !uniqueLine(rev.content, rec.statement)
    )
      return { state: 'stale' };
    return { state: 'current', decision: rec.statement, revision: rev.revisionNumber };
  } catch {
    return { state: 'unavailable' };
  }
}
const db = () =>
  openDB('rebrief.relay.v1', 1, {
    upgrade(db) {
      db.createObjectStore('decisions');
    },
  });
export const sender = crypto.randomUUID();
export async function read(slot: Slot): Promise<Book | undefined> {
  return (await db()).get('decisions', slot);
}
// Compare inside the write transaction. An open editor can never overwrite a newer approval.
export async function save(slot: Slot, expected: Book | undefined, next: Book | undefined) {
  const tx = (await db()).transaction('decisions', 'readwrite');
  const stored = (await tx.store.get(slot)) as Book | undefined;
  if (stored?.version !== expected?.version)
    throw Error('This record changed in another window. Reload before saving.');
  if (next) await tx.store.put(next, slot);
  else await tx.store.delete(slot);
  await tx.done;
  const bus = new BroadcastChannel('rebrief.relay.changes');
  bus.postMessage({ slot, sender });
  bus.close();
}
export async function load(slot: Slot) {
  let book = await read(slot);
  if (!book && slot === 'sample') {
    book = await approve(sampleNote, sampleDecision, 'sample');
    try {
      await save(slot, undefined, book);
    } catch (e) {
      const current = await read(slot);
      if (!current) throw e;
      return current;
    }
  }
  return book;
}
