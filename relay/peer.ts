import { vault, type State } from './protocol';
// Fetch the exact published network and discover the read through the official
// action bridge. Neither an arbitrary URL nor text from a model can route this call.
export async function nextStep(status: State): Promise<string> {
  const ctl = AbortSignal.timeout(11000);
  const get = async (path: string) => {
    const response = await fetch(vault + path, {
      signal: ctl,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
    });
    if (!response.ok) throw Error('Peer unavailable');
    return response.json();
  };
  const manifest = await get('/agent-manifest.json');
  const peer = manifest.networks.find((n: { name: string }) => n.name === 'decision_policy');
  if (
    peer?.hocon !== './decision_policy.network.json' ||
    manifest.actions?.bridge !== './bridge/action-bridge.html'
  )
    throw Error('Unrecognized policy network');
  const network = await get('/decision_policy.network.json');
  if (!network.tools.some((t: { toolbox: string }) => t.toolbox === 'website_next_step'))
    throw Error('No public action');
  const module = '/runtime/action-transport.js';
  const { ActionBridgeClient } = await import(/* @vite-ignore */ module);
  const client = new ActionBridgeClient(vault + '/bridge/action-bridge.html', 'Rebrief');
  try {
    await client.connect(false, ctl);
    const catalog = await client.request('catalog');
    if (
      !catalog.some(
        (t: { name: string; effect: string }) => t.name === 'next_step' && t.effect === 'read',
      )
    )
      throw Error('No advice');
    const result = await client.request('execute', {
      name: 'next_step',
      args: { status },
      requestId: crypto.randomUUID(),
      slyData: {},
    });
    if (typeof result.advice !== 'string' || result.advice.length > 200) throw Error('Invalid advice');
    return result.advice;
  } finally {
    client.dispose();
  }
}
