// No automatic scraping of text inputs, rendered notes or local records.
export function registerActions(actions) {
  actions.register({
    name: 'check_handoff',
    effect: 'read',
    description:
      'Read the live comparison status. No text is returned. Call again each turn. Only verified permits a checked copy.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => (window.rebriefStatus ? window.rebriefStatus() : { status: 'unavailable' }),
  });
}
