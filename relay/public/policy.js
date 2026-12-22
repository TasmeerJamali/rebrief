// Public operation used in the peer's network and by the direct, no-key workflow.
const responses = {
  verified: ['copy', 'Copy the dated decision. Check it again if the source changes.'],
  different: [
    'replace',
    'Compare the wording on the planner page using Compare exact changes. Keep export on hold and keep both lines out of chat.',
  ],
  stale: ['review', 'Review and approve the latest source before planning.'],
  unavailable: ['stop', 'Open the source in its original browser and request a fresh check.'],
  denied: ['stop', 'The owner declined. Do not infer or reuse a decision.'],
  expired: ['stop', 'The sharing window ended. Ask for a new check.'],
  idle: ['stop', 'Start a check with the source owner.'],
  waiting: ['stop', 'Wait for the source owner to respond.'],
};
export function registerActions(actions) {
  actions.register({
    name: 'next_step',
    effect: 'read',
    availability: '__SCOPE__',
    callerOrigins: ['__DESK_ORIGIN__'],
    description:
      'Turn a Rebrief status code into a safe next step. This action cannot grant approval or read any source.',
    inputSchema: {
      type: 'object',
      properties: { status: { type: 'string', enum: Object.keys(responses) } },
      required: ['status'],
      additionalProperties: false,
    },
    execute: ({ status }) => {
      const [action, advice] = Object.hasOwn(responses, status)
        ? responses[status]
        : responses.unavailable;
      return { action, advice };
    },
  });
}
