import { useEffect, useRef, useState } from 'react';
import { MessagesSquare } from 'lucide-react';
import { isDesk, vault } from './protocol';

export function Assistant() {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState(false);
  const [bootId, setBootId] = useState(0);
  useEffect(() => {
    const remount = () => {
      setError(false);
      setBootId((id) => id + 1);
    };
    window.addEventListener('rebrief:restart-assistant', remount);
    return () => window.removeEventListener('rebrief:restart-assistant', remount);
  }, []);
  useEffect(() => {
    const url = '/runtime/index.js';
    void import(/* @vite-ignore */ url)
      .then(async ({ boot }) => {
        const { engine } = await boot(ref.current, {
          originUrl: location.origin + '/',
          sandboxWorkerUrl: location.origin + '/runtime/sandbox-worker.js',
        });
        const ask = engine.onConsent;
        engine.onConsent = async (info: { peerOrigin: string; kind: string; requestText: string }) => {
          if (!isDesk || info.kind !== 'network' || info.peerOrigin !== new URL(vault).host || !ask) return 'decline';
          const response = await ask.call(engine, info);
          if (response !== 'allow' && response !== 'always') return 'decline';
          // Approval is specific to the displayed code. A late click must not
          // send a code that is already out of date.
          return (await window.rebriefStatus?.())?.status === info.requestText ? 'allow' : 'decline';
        };
      })
      .catch(() => setError(true));
  }, [bootId]);
  return (
    <section className="assistant" id="assistant">
      <div className="eyebrow">
        <MessagesSquare /> Optional · Open Agentic Web
      </div>
      <h2>{isDesk ? 'Ask the planner' : 'Ask about decision rules'}</h2>
      <p>
        {isDesk
          ? 'Try “Check my handoff and ask the source agent what to do next.” The check tool returns a status code only.'
          : 'Ask what a stale decision means. This agent has access to public status rules only.'}{' '}
        Your chosen provider receives your messages and may charge for usage. Settings can save your key
        in this browser. Keep private notes out of chat.
      </p>
      {error && (
        <p role="alert">The assistant couldn’t load. You can still check a decision manually.</p>
      )}
      <div ref={ref} key={bootId} id="agent-app">
        <div data-ns-slot="header"></div>
        <div className="ai-tools">
          <div data-ns-slot="agents"></div>
          <details>
            <summary>AI model settings</summary>
            <div data-ns-slot="settings"></div>
          </details>
        </div>
        <div data-ns-slot="chat"></div>
      </div>
    </section>
  );
}
