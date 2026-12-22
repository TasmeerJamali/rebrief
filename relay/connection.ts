import { protocol, planner, vault, parseEvidence, lifetime } from './protocol';
import { check, type Book, type Evidence, type Slot } from './ledger';

type Answer = Evidence | { state: 'expired' | 'denied' };
export type Session = { focus: () => void; close: () => void; refresh: () => Promise<boolean> };

// A new top-level window sees the source origin's actual storage, including in browsers
// that partition iframe storage. No plan, record, secret or recipient comes from the URL.
export function requestReview(slot: Slot, notify: (answer: Answer) => void): Session | null {
  const id = crypto.randomUUID();
  const win = window.open(
    vault + '/review.html#' + slot + '/' + id,
    '_blank',
    'popup,width=780,height=870,resizable=yes,scrollbars=yes',
  );
  if (!win) return null;
  let port: MessagePort | undefined,
    granted = false,
    ended = false;
  let expires = Date.now() + lifetime;
  const pending = new Map<string, (ok: boolean) => void>();
  function close() {
    if (ended) return;
    ended = true;
    window.removeEventListener('message', connect);
    clearInterval(timer);
    port?.postMessage({ type: 'end' });
    port?.close();
    for (const done of pending.values()) done(false);
    pending.clear();
  }
  function stop(answer: Answer) {
    if (!ended) {
      close();
      notify(answer);
    }
  }
  function connect(e: MessageEvent) {
    if (
      ended ||
      port ||
      e.origin !== vault ||
      e.source !== win ||
      e.data?.protocol !== protocol ||
      e.data?.id !== id ||
      e.data?.type !== 'ready'
    )
      return;
    const channel = new MessageChannel();
    port = channel.port1;
    port.onmessage = ({ data }) => {
      if (ended || !data) return;
      if (data.type === 'decline') return stop({ state: 'denied' });
      if (data.type === 'invalidated') return stop({ state: 'stale' });
      if (data.type === 'closed') return stop({ state: granted ? 'expired' : 'unavailable' });
      if (data.type === 'error') return stop({ state: 'unavailable' });
      if (data.type === 'valid' && typeof data.ticket === 'string' && granted) {
        const done = pending.get(data.ticket);
        pending.delete(data.ticket);
        done?.(Date.now() < expires && !win!.closed);
      }
      if (data.type !== 'share' || granted) return;
      const answer = parseEvidence(data.result);
      if (answer.state !== 'current') return stop(answer);
      granted = true;
      expires = Date.now() + lifetime;
      notify(answer);
    };
    win!.postMessage({ type: 'connect', id, protocol }, vault, [channel.port2]);
    window.removeEventListener('message', connect);
  }
  window.addEventListener('message', connect);
  const timer = window.setInterval(() => {
    if (win.closed || Date.now() >= expires) stop({ state: granted ? 'expired' : 'unavailable' });
  }, 450);
  return {
    close,
    focus: () => win.focus(),
    refresh: () => {
      if (ended || !granted || Date.now() >= expires || win.closed) return Promise.resolve(false);
      return new Promise((resolve) => {
        const ticket = crypto.randomUUID();
        const timeout = setTimeout(() => {
          pending.delete(ticket);
          stop({ state: 'unavailable' });
          resolve(false);
        }, 4500);
        pending.set(ticket, (ok) => {
          clearTimeout(timeout);
          resolve(ok);
        });
        port?.postMessage({ type: 'check', ticket });
      });
    },
  };
}

export function listen(
  getBook: () => Promise<Book | undefined>,
  id: string,
  connected: (state: 'ready' | 'ended' | 'shared') => void,
) {
  let port: MessagePort | undefined,
    version = '',
    ended = false;
  const peer = window.opener;
  let until = 0;
  function end(type = 'end') {
    if (ended) return;
    ended = true;
    window.removeEventListener('message', connect);
    window.removeEventListener('pagehide', exit);
    clearInterval(timer);
    port?.postMessage({ type });
    port?.close();
    connected('ended');
  }
  function exit() {
    end('closed');
  }
  function connect(e: MessageEvent) {
    if (
      ended ||
      port ||
      !peer ||
      e.origin !== planner ||
      e.source !== peer ||
      e.data?.protocol !== protocol ||
      e.data?.type !== 'connect' ||
      e.data?.id !== id ||
      !e.ports[0]
    )
      return;
    port = e.ports[0];
    port.onmessage = async ({ data }) => {
      if (data?.type === 'end') return end();
      if (ended || !version || data?.type !== 'check' || typeof data.ticket !== 'string') return;
      try {
        const book = await getBook();
        if (!book || version !== book.version || (await check(book)).state !== 'current')
          return end('invalidated');
        if (!ended && Date.now() < until) port?.postMessage({ type: 'valid', ticket: data.ticket });
      } catch {
        end('error');
      }
    };
    connected('ready');
  }
  window.addEventListener('message', connect);
  window.addEventListener('pagehide', exit);
  const timer = window.setInterval(() => {
    if (peer?.closed || (until && Date.now() >= until)) end('error');
  }, 500);
  if (peer && /^[0-9a-f-]{36}$/.test(id)) peer.postMessage({ type: 'ready', protocol, id }, planner);
  return {
    end,
    changed: () => {
      if (version) end('invalidated');
    },
    share: async (preview: Book | undefined) => {
      if (ended || !port || version) throw Error('Start a new check from the planner.');
      const book = await getBook();
      if (book?.version !== preview?.version)
        throw Error('The note changed. Reload and review the new version.');
      const result = await check(book);
      if (ended || version) return;
      if (book?.version !== (await getBook())?.version) throw Error('Source changed. Check again.');
      version = book?.version || 'missing';
      until = Date.now() + lifetime;
      port.postMessage({ type: 'share', result });
      connected('shared');
      peer.focus();
    },
  };
}
