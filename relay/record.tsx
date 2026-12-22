import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  FileText,
  FileSearch,
  LockKeyhole,
  PencilLine,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  approve,
  check,
  load,
  read,
  replacement,
  revise,
  sampleDecision,
  sampleNote,
  save,
  sender,
  uniqueLine,
  type Book,
  type Evidence,
  type Slot,
} from './ledger';
import { canWatch, chooseFile, currentFile, type Watch } from './live-file';
import { listen } from './connection';
import { planner } from './protocol';

const [key, requestId = ''] = location.hash.slice(1).split('/');
const slot: Slot = key === 'personal' ? 'personal' : 'sample';
export function RecordWindow() {
  const [book, setBook] = useState<Book>();
  const [result, setResult] = useState<Evidence>({ state: 'unavailable' });
  const [ready, setReady] = useState(false);
  const [draft, setDraft] = useState('');
  const [pick, setPick] = useState('');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [connection, setConnection] = useState<'ready' | 'ended' | 'shared' | 'none'>('none');
  const link = useRef<ReturnType<typeof listen> | undefined>(undefined);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const watch = useRef<Watch | null>(null);
  const [watchName, setWatchName] = useState('');
  const getBook = () => (watch.current ? currentFile(watch.current) : read(slot));
  async function attach() {
    let source: Watch;
    try {
      source = await chooseFile();
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      throw e;
    }
    link.current?.changed();
    watch.current = source;
    setWatchName(source.handle.name);
    setConfirmDelete(false);
    await show(undefined);
    setDraft(source.text);
  }
  async function approvePick() {
    if (!watch.current) return update(await approve(draft, pick, slot, book));
    const file = watch.current;
    await currentFile(file);
    const next = await approve(file.text, pick, slot);
    if (file !== watch.current) throw Error('Select the file again.');
    file.book = next;
    await show(next);
  }
  async function show(next?: Book) {
    const answer = await check(next);
    setResult(answer);
    setQuery('');
    setDraft(next?.revisions.at(-1)?.content ?? '');
    setPick(answer.state === 'current' ? answer.decision : '');
    setBook(next);
    setEditing(!next);
    setReady(true);
  }
  useEffect(() => {
    link.current = listen(getBook, requestId, setConnection);
    let checking = false;
    const monitor = setInterval(async () => {
      const file = watch.current;
      if (!file || checking) return;
      checking = true;
      try {
        await currentFile(file);
      } catch {
        if (file === watch.current) {
          link.current?.changed();
          watch.current = null;
          setWatchName('');
          setBook(undefined);
          setDraft('');
          setPick('');
          setReady(false);
          setResult({ state: 'stale' });
          setError('The file changed or became unreadable. Start a fresh check and select it again.');
          link.current?.end('invalidated');
        }
      } finally {
        checking = false;
      }
    }, 1800);
    const channel = new BroadcastChannel('rebrief.relay.changes');
    channel.onmessage = (e) => {
      if (!watch.current && e.data?.slot === slot && e.data?.sender !== sender) {
        link.current?.changed();
        setReady(false);
        setError('Another window changed this record. Reload to see it.');
      }
    };
    void load(slot)
      .then(show)
      .catch(() => {
        setError('Local storage is unavailable. Enable site storage and reload.');
        link.current?.end('error');
      });
    return () => {
      clearInterval(monitor);
      channel.close();
      link.current?.end();
    };
  }, []);
  const content = book?.revisions.at(-1)?.content ?? '';
  const lines = [
    ...new Set(
      draft
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => uniqueLine(draft, l)),
    ),
  ];
  const filtered = lines.filter((l) => l.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save. Check storage and try again.');
    } finally {
      setBusy(false);
    }
  }
  async function update(next?: Book) {
    await save(slot, book, next);
    link.current?.changed();
    await show(next);
    setConfirmDelete(false);
  }
  const current = result.state === 'current';
  const revision = book?.revisions.at(-1)?.revisionNumber;
  return (
    <main className="review wrap">
      <div className="crumb">
        <LockKeyhole size={15} /> Source window <span>/</span>{' '}
        {slot === 'sample' ? 'TrailBeacon · example' : 'Your private record'}
      </div>
      <h1>
        {!ready
          ? 'Decision record'
          : editing
            ? 'Review your source'
            : !current
              ? 'Review required'
              : connection === 'shared'
                ? 'Decision shared'
                : connection === 'ready'
                  ? 'Share this decision?'
                  : 'Approved decision'}
      </h1>
      <p className="lede">
        {editing
          ? 'Choose a complete line to approve. The full note stays in this browser.'
          : current
            ? 'Only the quoted line, its revision number and status can leave this window.'
            : 'The planner cannot reuse the previous approval.'}
      </p>
      {error && (
        <p className="error" role="alert">
          {error}{' '}
          {!ready && (
            <button className="link" onClick={() => window.close()}>
              Close
            </button>
          )}
        </p>
      )}
      {ready && (
        <>
          {slot === 'personal' && canWatch && connection !== 'shared' && (
            <section className="paper file">
              <div className="between">
                <div className="eyebrow">
                  <FileSearch /> {watchName ? 'Watching this file' : 'Check against a file'}
                </div>
                <button className="secondary" disabled={busy} onClick={() => void run(attach)}>
                  {watchName ? 'Change file' : 'Watch local file'}
                </button>
              </div>
              <p className="small">
                {watchName
                  ? watchName + ' · Session only. File edits stop the check.'
                  : 'Choose a .md or .txt file. Rebrief rereads it before export. The file stays on your device and is never written to the saved record.'}
              </p>
            </section>
          )}
          {connection === 'shared' && (
            <div className="notice">
              <Check size={17} /> Shared for five minutes. Leave this window open.{' '}
              <button className="link" onClick={() => link.current?.end('invalidated')}>
                Stop sharing
              </button>
            </div>
          )}
          {connection === 'ended' && (
            <p className="notice">
              This check ended. Start another check in the planner after making changes.
            </p>
          )}
          {!editing && (
            <section className="paper">
              <div className="eyebrow">
                <FileText size={16} /> {current ? 'Outgoing preview' : 'Status only'} · revision{' '}
                {revision}
              </div>
              {result.state === 'current' ? (
                <blockquote>{result.decision}</blockquote>
              ) : (
                <h3>{book ? 'Source needs review' : 'No decision on file'}</h3>
              )}
              <div className="small">
                {connection === 'ready'
                  ? 'Recipient · ' + new URL(planner).host
                  : 'This record is held on this device.'}
              </div>
              {connection === 'ready' && (
                <>
                  <p className="small">
                    The planner can recheck this approval for five minutes while this window stays open.
                    The AI tool receives a status only.
                  </p>
                  <div className="row">
                    <button
                      className="primary"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          await link.current!.share(book);
                        })
                      }
                    >
                      {current ? 'Share one decision' : 'Send status only'} <ArrowRight />
                    </button>
                    <button
                      className="secondary"
                      onClick={() => {
                        link.current?.end('decline');
                        window.close();
                      }}
                    >
                      Decline
                    </button>
                  </div>
                </>
              )}
              {connection === 'shared' && (
                <button className="primary" onClick={() => window.opener?.focus()}>
                  Return to planner <ArrowRight />
                </button>
              )}
              {connection === 'none' && (
                <a className="secondary" href={planner}>
                  Open planner
                </a>
              )}
            </section>
          )}
          <section className="paper">
            <div className="between">
              <div className="eyebrow">
                <LockKeyhole size={15} /> Private source {revision ? '· v' + revision : ''}
              </div>
              {!editing && !watchName && (
                <button
                  className="link"
                  onClick={() => {
                    setEditing(true);
                    setError('');
                  }}
                >
                  <PencilLine /> Edit source
                </button>
              )}
            </div>
            {editing ? (
              <>
                <label className="label" htmlFor="source">
                  Source note
                </label>
                <textarea
                  id="source"
                  readOnly={!!watchName}
                  placeholder="Paste a decision record, meeting note or spec. Put the agreed decision on its own line."
                  value={draft}
                  rows={7}
                  maxLength={20000}
                  onChange={(e) => {
                    setDraft(e.target.value);
                    setQuery('');
                    setPick('');
                  }}
                />
                {book && draft.trim() !== content.trim() ? (
                  <>
                    <p className="muted">
                      Saving a revision withdraws the current approval. Review the new wording before
                      sharing it.
                    </p>
                    <button
                      className="primary"
                      disabled={busy || !draft.trim()}
                      onClick={() => run(async () => update(await revise(book, draft)))}
                    >
                      Save new revision
                    </button>
                  </>
                ) : (
                  <>
                    <label className="label" htmlFor="line">
                      Decision to approve
                    </label>
                    {lines.length > 5 && (
                      <input
                        className="search"
                        type="search"
                        aria-label="Filter decision lines"
                        placeholder="Find a line in this note…"
                        value={query}
                        onChange={(e) => {
                          setQuery(e.target.value);
                          setPick('');
                        }}
                      />
                    )}
                    <select id="line" value={pick} onChange={(e) => setPick(e.target.value)}>
                      <option value="">Choose one unique line…</option>
                      {filtered.map((l) => (
                        <option key={l}>{l}</option>
                      ))}
                    </select>
                    {!filtered.length && draft.trim() && (
                      <p className="small">
                        No matching line. Use one complete, unique line of up to 650 characters.
                      </p>
                    )}
                    {pick && <blockquote>{pick}</blockquote>}
                    <p className="small">
                      {watchName
                        ? 'Approval lasts for this check.'
                        : 'Approval saves the selection and note on this device.'}{' '}
                      Sharing is a separate step.
                    </p>
                    <button
                      className="primary"
                      disabled={busy || !pick}
                      onClick={() => run(approvePick)}
                    >
                      <ShieldCheck /> Approve line
                    </button>
                  </>
                )}
                {book && (
                  <button className="link spaced" onClick={() => void show(book)}>
                    Cancel
                  </button>
                )}
                {!book && connection === 'ready' && (
                  <button
                    className="link spaced"
                    onClick={() => run(async () => link.current!.share(undefined))}
                  >
                    Report unavailable
                  </button>
                )}
              </>
            ) : (
              <>
                {result.state !== 'current' && (
                  <button className="primary" onClick={() => setEditing(true)}>
                    Review new source <ArrowRight />
                  </button>
                )}
                <details className="note">
                  <summary>Read full source on this device</summary>
                  <pre>{content}</pre>
                </details>
                {slot === 'sample' && book && (
                  <div className="rule">
                    <p className="small">
                      Try changing the decision while the planner is open. This invalidates any shared
                      copy.
                    </p>
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() =>
                        run(async () =>
                          update(
                            await revise(
                              book,
                              content.includes(sampleDecision)
                                ? content.replace(sampleDecision, replacement)
                                : sampleNote,
                            ),
                          ),
                        )
                      }
                    >
                      <RefreshCw /> Simulate source change
                    </button>
                    <button
                      className="link spaced"
                      disabled={busy}
                      onClick={() =>
                        run(async () => update(await approve(sampleNote, sampleDecision, 'sample')))
                      }
                    >
                      Reset example
                    </button>
                  </div>
                )}
              </>
            )}
            {book && slot === 'personal' && !watchName && (
              <div className="rule">
                {confirmDelete ? (
                  <>
                    <p>Erase this local record and all its revisions?</p>
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() => run(() => update(undefined))}
                    >
                      Erase local record
                    </button>
                    <button className="link spaced" onClick={() => setConfirmDelete(false)}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <button className="link" onClick={() => setConfirmDelete(true)}>
                    <X /> Remove local record
                  </button>
                )}
              </div>
            )}
          </section>
          <p className="small">
            {watchName
              ? 'Watching ' + watchName + ' locally. Keep this window open.'
              : 'Only a watched file updates automatically. Paste changes from other sources here.'}
          </p>
        </>
      )}
    </main>
  );
}
