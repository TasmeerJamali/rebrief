import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  ClipboardCheck,
  Clock3,
  Copy,
  Download,
  FileCheck2,
  FileInput,
  FileText,
  Fingerprint,
  FolderOpen,
  HelpCircle,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
  ShieldQuestion,
  Unplug,
  X,
} from 'lucide-react';
import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import './style.css';
import { kickoff, type Slot, type Evidence } from './ledger';
import { isDesk, planner, vault, textReceipt, verdict, type State } from './protocol';
import { requestReview, type Session } from './connection';
import { verifySnapshotContentIntegrity } from '../src/domain/freshness';
import { MANIFEST_FORMAT_ID } from '../src/domain/handoff';
import { RecordWindow } from './record';
import { nextStep } from './peer';
import { Assistant } from './runtime';
import { compare } from './compare';

const privateWindow = location.pathname.startsWith('/review');
const titles: Record<State, string> = {
  idle: 'Awaiting a check',
  waiting: 'Waiting for approval',
  verified: 'Exact match',
  different: 'Wording differs',
  stale: 'Source changed',
  denied: 'Sharing declined',
  expired: 'Check expired',
  unavailable: 'Unable to verify',
};
const guidance: Record<State, string> = {
  idle: 'Compare this line with the decision approved in the source window.',
  waiting: 'Choose what to share in the source window. You can decline without sending a line.',
  verified: 'This line matches the approved source. We’ll check the live record again before export.',
  different: 'Pause before starting work. This handoff differs from the approved line below.',
  stale: 'The old approval no longer applies. Review the current source before continuing.',
  denied: 'No decision was shared. Leave the work on hold until the owner agrees.',
  expired: 'The source window closed or sharing ended. Request a fresh check.',
  unavailable:
    'Check that the source exists and allow the review window to open. No verified copy is available.',
};
function Header() {
  const info = useRef<HTMLDialogElement>(null);
  return (
    <header>
      <div className="nav wrap">
        <div className="brand">
          <img alt="" src="/mark.svg" width="34" height="34" />
          Rebrief
        </div>
        <span className="location">{isDesk ? 'Planner' : 'Source'}</span>
        <div className="grow" />
        {!privateWindow && (
          <>
            <button className="link" onClick={() => info.current?.showModal()}>
              <HelpCircle /> How it works
            </button>
            <a className="nav-ai" href="#assistant">
              Ask AI <ArrowUpRight />
            </a>
          </>
        )}
        <dialog ref={info}>
          <div className="between">
            <div className="eyebrow">Using Rebrief</div>
            <button aria-label="Close" className="link" onClick={() => info.current?.close()}>
              <X />
            </button>
          </div>
          <h2>Check one decision at a time.</h2>
          <ol>
            <li>Paste a decision from a previous coding session, or use the TrailBeacon example.</li>
            <li>
              In the source window, watch a local file in Chrome or paste your latest note. Approve one
              complete line. Only you decide which wording is authoritative.
            </li>
            <li>
              Share that one line. If the wording differs, compare it and decide whether to use the
              approved line. Keep the source open while copying.
            </li>
          </ol>
          <p>
            Only an exact match can be exported. Rebrief checks a watched file again before export.
            Update pasted notes manually. A copied receipt is static.
          </p>
          <p>
            The comparison works locally. Optional AI can explain the result using a status code. It
            cannot authorize an export.
          </p>
        </dialog>
      </div>
    </header>
  );
}
function Diagram() {
  return (
    <svg className="diagram" viewBox="0 0 308 104" aria-hidden="true" fill="none">
      <defs>
        <pattern width="10" height="10" id="dots" patternUnits="userSpaceOnUse">
          <circle cx="4" cy="4" r="1" fill="#ced5c9" />
        </pattern>
      </defs>
      <rect x="2" y="2" width="304" height="100" fill="url(#dots)" />
      <g stroke="#447d68" strokeWidth="1.8">
        <path d="M78 50H232" strokeDasharray="4 5" />
        <path d="m218 45 7 5-7 5" />
      </g>
      <g stroke="#355c51" strokeWidth="1.6" fill="#f8faf3">
        <rect x="35" y="26" width="44" height="59" rx="5" transform="rotate(-9 57 55)" />
        <rect x="42" y="20" width="45" height="59" rx="5" />
        <path d="M50 32h29m-29 8h23m-23 8h26m-26 8h14" strokeLinecap="round" />
      </g>
      <circle cx="154" cy="50" r="20" fill="#ddebcc" stroke="#547b51" strokeWidth="1.5" />
      <path
        d="M149 49v-3a5 5 0 1 1 10 0v3m-12 0h14v11h-14z"
        stroke="#19483d"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <path
        d="M229 27l20-8 21 8v21q0 19-21 31-20-12-20-31z"
        stroke="#21473c"
        fill="#25574a"
        strokeWidth="2"
      />
      <path
        d="M239 48l7 7 14-16"
        stroke="#d9efad"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
function Desk() {
  const [slot, setSlot] = useState<Slot>('sample');
  const [plan, setPlan] = useState(kickoff);
  const [phase, setPhase] = useState<State>('idle');
  const [proof, setProof] = useState<Extract<Evidence, { state: 'current' }>>();
  const [checked, setChecked] = useState('');
  const [policy, setPolicy] = useState('');
  const [notice, setNotice] = useState('');
  const [fileError, setFileError] = useState('');
  const [choices, setChoices] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const session = useRef<Session | null>(null);
  const seq = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const status = proof ? verdict(plan, proof) : phase;
  const locked = status === 'waiting';
  const ok = status === 'verified';
  const sample = slot === 'sample';
  function clear() {
    seq.current++;
    session.current?.close();
    session.current = null;
    setProof(undefined);
    setPhase('idle');
    setPolicy('');
    setChecked('');
    setNotice('');
    setBusy(false);
  }
  function reset(mode: Slot) {
    clear();
    setSlot(mode);
    setPlan(mode === 'sample' ? kickoff : '');
    setChoices([]);
    setFileError('');
  }
  function consult() {
    clear();
    setPhase('waiting');
    const run = seq.current;
    session.current = requestReview(slot, (result) => {
      if (run !== seq.current) return;
      setNotice('');
      setPolicy('');
      if (result.state === 'current') {
        setChecked(new Date().toISOString());
        setProof(result);
      } else {
        session.current = null;
        setProof(undefined);
        setPhase(result.state);
        setChecked('');
      }
    });
    if (!session.current) setPhase('unavailable');
  }
  useEffect(() => {
    if (!proof) return;
    let canceled = false;
    setPolicy('');
    // A status is the only input to the external read. Advice can never set the verdict.
    void nextStep(status)
      .then((text) => {
        if (!canceled) setPolicy(text);
      })
      .catch(() => {
        if (!canceled) setPolicy('Partner guidance unavailable. The local comparison still applies.');
      });
    return () => {
      canceled = true;
    };
  }, [proof, status]);
  useEffect(() => {
    window.rebriefStatus = async () => {
      const active = session.current;
      if (!proof) return { status };
      if (!active || !(await active.refresh()) || active !== session.current)
        return { status: 'unavailable' };
      return { status };
    };
    return () => {
      delete window.rebriefStatus;
    };
  }, [status, proof]);
  useEffect(
    () => () => {
      session.current?.close();
    },
    [],
  );
  async function exportChecked(kind: 'copy' | 'file') {
    if (!proof || !ok || !session.current || busy) return;
    const active = session.current,
      run = seq.current;
    setBusy(true);
    setNotice('');
    try {
      if (!(await active.refresh()) || active !== session.current || run !== seq.current) {
        if (active === session.current) {
          clear();
          setPhase('expired');
        }
        return;
      }
      const stamp = new Date().toISOString();
      setChecked(stamp);
      const text = textReceipt(proof.decision, proof.revision, stamp);
      if (kind === 'copy') await navigator.clipboard.writeText(text);
      else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }));
        a.download = 'rebrief-checked-decision.md';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1500);
      }
      if (active === session.current)
        setNotice(
          kind === 'copy' ? 'Checked again and copied.' : 'Checked again. Markdown file prepared.',
        );
    } catch {
      setNotice('Could not copy automatically. Download the Markdown file instead.');
    } finally {
      setBusy(false);
    }
  }
  async function importHandoff(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    reset('personal');
    const run = seq.current;
    try {
      if (file.size > 2000000) throw Error('Choose a Rebrief JSON file under 2 MB.');
      const parsed = JSON.parse(await file.text());
      if (
        parsed?.format !== MANIFEST_FORMAT_ID ||
        parsed.snapshot?.schemaVersion !== 3 ||
        !(await verifySnapshotContentIntegrity(parsed.snapshot))
      )
        throw Error('Choose an intact v3 JSON handoff exported by Rebrief.');
      const list = parsed.snapshot.activeDecisions
        .map((v: { statement: string }) => v.statement)
        .filter(
          (s: unknown) => typeof s === 'string' && s.trim() && s.length <= 650 && !/[\n\r]/.test(s),
        );
      if (!list.length) throw Error('No single-line active decisions found. Paste a decision manually.');
      if (run !== seq.current) return;
      setChoices(list);
      setPlan(list[0]);
      setFileError('Imported as an unverified claim. Check it against the current source.');
    } catch (err) {
      if (run === seq.current)
        setFileError(
          err instanceof SyntaxError ? 'Choose a Rebrief JSON handoff.' : (err as Error).message,
        );
    }
  }
  return (
    <main className="wrap">
      <div className="titlebar">
        <div>
          <h1>Check a handoff</h1>
          <p className="lede">Catch an outdated decision before your next AI session.</p>
        </div>
        <div className="toggle" role="group" aria-label="Handoff type">
          <button aria-pressed={sample} onClick={() => !sample && reset('sample')}>
            Try example
          </button>
          <button aria-pressed={!sample} onClick={() => sample && reset('personal')}>
            My handoff
          </button>
        </div>
      </div>
      <section className="board">
        <article className="claim">
          <div className="between">
            <div className="eyebrow">
              <FileText /> Incoming handoff
            </div>
            <span className="tag">{sample ? 'TrailBeacon' : 'Private draft'}</span>
          </div>
          <label className="label" htmlFor="claim">
            {sample ? 'Decision from the previous session' : 'Decision to check'}
          </label>
          {choices.length > 1 && (
            <select
              aria-label="Imported decisions"
              disabled={busy}
              value={choices.includes(plan) ? plan : ''}
              onChange={(e) => {
                clear();
                setPlan(e.target.value);
              }}
            >
              <option disabled value="">
                Select decision
              </option>
              {choices.map((s, i) => (
                <option key={i}>{s}</option>
              ))}
            </select>
          )}
          <div className="writing">
            <textarea
              id="claim"
              maxLength={650}
              rows={4}
              value={plan}
              placeholder="Paste one decision from a previous chat or handoff…"
              readOnly={busy || locked}
              onChange={(e) => {
                clear();
                setPlan(e.target.value);
              }}
            />
            <span>{plan.length} / 650</span>
          </div>
          {sample ? (
            <div className="context">
              <Clock3 />{' '}
              <span>
                A newer brainstorm mentions Android. Check which platform the team actually approved.
              </span>
            </div>
          ) : (
            <>
              <input
                type="file"
                accept=".json,application/json"
                ref={input}
                hidden
                onChange={importHandoff}
              />
              <button disabled={busy} className="link import" onClick={() => input.current?.click()}>
                <FileInput /> Import Rebrief JSON
              </button>
              {fileError && (
                <p className="small" role="status">
                  {fileError}
                </p>
              )}
            </>
          )}
          <div className="claim-bottom">
            {locked ? (
              <div className="row">
                <button className="primary" onClick={() => session.current?.focus()}>
                  <FolderOpen /> Return to source
                </button>
                <button className="link" onClick={clear}>
                  Cancel
                </button>
              </div>
            ) : proof ? (
              <div className="row">
                <button className="secondary" onClick={() => session.current?.focus()}>
                  <ArrowUpRight /> View source
                </button>
                <button className="link" onClick={clear}>
                  <Unplug /> Disconnect
                </button>
              </div>
            ) : (
              <button className="primary" disabled={!plan.trim() || busy} onClick={consult}>
                {status === 'idle' ? 'Check with Rebrief' : 'Check again'} <ArrowUpRight />
              </button>
            )}
            <div className="fine">
              Opens <strong>{new URL(vault).host}</strong>. Only a status code goes back for guidance.
            </div>
          </div>
        </article>
        <article className={'result ' + status} aria-live="polite">
          <div className="between">
            <div className="eyebrow">
              <Fingerprint /> Verification
            </div>
            <span className={'tag badge ' + status}>
              <i />
              {ok ? 'Verified' : locked ? 'In progress' : status === 'idle' ? 'Unchecked' : 'On hold'}
            </span>
          </div>
          <div className={'answer ' + (proof ? '' : 'center')}>
            {status === 'idle' ? (
              <Diagram />
            ) : ok ? (
              <CheckCircle2 className="status-icon" />
            ) : locked ? (
              <RefreshCw className="status-icon" />
            ) : (
              <ShieldQuestion className="status-icon" />
            )}
            <h2>{titles[status]}</h2>
            <p>{guidance[status]}</p>
            {proof && (
              <>
                <div className="approved">
                  <div className="eyebrow">Approved · v{proof.revision}</div>
                  <div>{proof.decision}</div>
                </div>
                {!ok && (
                  <details className="delta">
                    <summary>Compare exact changes</summary>
                    <div className="small">
                      <del>Removed</del> <ins>Added</ins>
                    </div>
                    <p>
                      {compare(plan, proof.decision).map(({ kind, value }, i) =>
                        kind === 'equal' ? (
                          value
                        ) : kind === 'removed' ? (
                          <del key={i}>{value}</del>
                        ) : (
                          <ins key={i}>{value}</ins>
                        ),
                      )}
                    </p>
                  </details>
                )}
                {ok ? (
                  <div className="row">
                    <button
                      className="primary"
                      disabled={busy}
                      onClick={() => void exportChecked('copy')}
                    >
                      <Copy /> Copy checked handoff
                    </button>
                    <button
                      className="secondary"
                      aria-label="Download Markdown"
                      title="Download Markdown"
                      disabled={busy}
                      onClick={() => void exportChecked('file')}
                    >
                      <Download />
                    </button>
                  </div>
                ) : (
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() => {
                      setPlan(proof.decision);
                      setNotice('Updated the draft on this page only.');
                    }}
                  >
                    Use approved line <ArrowRight />
                  </button>
                )}
                {notice && (
                  <div className="notice" role="status">
                    <ClipboardCheck />
                    {notice}
                  </div>
                )}
                <div className="fine">
                  Compared at {new Date(checked).toLocaleTimeString()} · Keep the source window open.
                </div>
              </>
            )}
          </div>
        </article>
      </section>
      <section className="trail">
        <div>
          <div className="eyebrow">
            <LockKeyhole /> Disclosure
          </div>
          <p>
            {proof ? 'One approved line and revision shared.' : 'No active share.'} Full notes stay in
            the source window.
          </p>
        </div>
        <div>
          <div className="eyebrow">
            <ShieldCheck /> Source guidance
          </div>
          <p data-testid="guidance">
            {policy ||
              (proof
                ? 'Asking the source agent…'
                : 'The planner can export only an exact match with a live approval.')}
          </p>
        </div>
      </section>
      <Assistant />
    </main>
  );
}
function SourceHome() {
  return (
    <main className="wrap sourcehome">
      <div className="crumb">
        <FileCheck2 /> Decision record
      </div>
      <h1>Keep the source private.</h1>
      <p className="lede">Choose one approved decision for the planner to check.</p>
      <section className="paper">
        <h2>Where do you want to start?</h2>
        <p>
          Keep one personal record and an independent example on this browser. Only a request from the
          planner can receive a decision you share.
        </p>
        <div className="row">
          <a className="primary" href={planner}>
            Go to planner <ArrowRight />
          </a>
          <a className="secondary" href="/review.html#personal">
            Manage my source
          </a>
        </div>
      </section>
      <Assistant />
    </main>
  );
}
const content = isDesk ? <Desk /> : privateWindow ? <RecordWindow /> : <SourceHome />;
createRoot(document.getElementById('root')!).render(
  <>
    <Header />
    {content}
    <footer className="wrap between">
      <span>Rebrief · Open Agentic Web</span>
      <a href="/agent-manifest.json">
        Agent manifest <ArrowUpRight />
      </a>
    </footer>
  </>,
);
