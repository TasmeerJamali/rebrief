import { describe, expect, it, vi } from 'vitest';
import {
  acceptEvidenceRecord,
  replaceSourceWithNewRevision,
  setTaskCompletionByUser,
  transitionRecordLifecycle,
  updateWorkspaceMetadata,
} from '../../src/domain/ledger';
import {
  ApprovalInvalidatedError,
  buildOutgoingPacketDraft,
  createApprovalPacket,
  renderApprovedPrompt,
  scanSensitivePatterns,
  validateCloudContinuationOutput,
  verifyApprovalPacketIntegrity,
  verifyApprovalPacketWorkspaceEligibility,
} from '../../src/domain/approvalPacket';
import { MalformedModelOutputError } from '../../src/domain/evidence';
import {
  synthesizeContinuationFromApprovedPacket,
  type CloudModelRunner,
} from '../../src/ai/cloudSynthesizer';
import type { ApprovalPacket, EvidenceRecord } from '../../src/domain/types';
import type { WorkspaceStateBundle } from '../../src/domain/ledger';
import { approve, cloudReplyFor, confirm, makeProject, revisionOf, suggest, withRecords } from './helpers';

/**
 * Cloud approval rules, tested with a stand-in runner. The runner here is a test double, not
 * Firebase: these tests are about what Rebrief is willing to hand to any cloud runner.
 */

const SENTINEL = 'SENTINEL_NEVER_SEND_7731';

async function fixture() {
  let project = await makeProject(
    [
      { title: 'Decisions', content: 'Decision: ship the web client first.\nConstraint: keep raw notes local.' },
      {
        title: 'Scratch with secrets',
        content: `Task: test offline export.\nPrivate: ${SENTINEL} token=abc123\nIdea: maybe add a CLI.`,
      },
    ],
    { goal: 'Ship v1' },
  );
  const decision = confirm(
    project,
    suggest(project, 0, { statement: 'Ship the web client first.', quotation: 'Decision: ship the web client first.' }),
  );
  const constraint = confirm(
    project,
    suggest(project, 0, { type: 'constraint', statement: 'Keep raw notes local.', quotation: 'Constraint: keep raw notes local.' }),
  );
  const task = confirm(
    project,
    suggest(project, 1, { type: 'task', statement: 'Test offline export.', quotation: 'Task: test offline export.' }),
  );
  // Confirmed but deliberately NOT selected: it quotes the private line.
  const privateItem = confirm(
    project,
    suggest(project, 1, { type: 'constraint', statement: `Keep ${SENTINEL} private.`, quotation: `Private: ${SENTINEL} token=abc123` }),
  );
  // Never confirmed.
  const idea = suggest(project, 1, { statement: 'Maybe add a CLI.', quotation: 'Idea: maybe add a CLI.' });
  project = withRecords(project, [decision, constraint, task, privateItem, idea]);
  return { project, decision, constraint, task, privateItem, idea };
}

function draftFor(project: WorkspaceStateBundle, ids: string[]) {
  return buildOutgoingPacketDraft({
    workspace: project.workspace,
    records: project.records,
    selectedRecordIds: new Set(ids),
    sourcesById: new Map(project.sources.map((s) => [s.id, s])),
    revisionsById: new Map(project.revisions.map((r) => [r.id, r])),
  });
}

function replaceRecord(state: WorkspaceStateBundle, next: EvidenceRecord): WorkspaceStateBundle {
  return withRecords(state, state.records.map((r) => (r.id === next.id ? next : r)));
}

function eligibility(packet: ApprovalPacket, state: WorkspaceStateBundle) {
  return () => verifyApprovalPacketWorkspaceEligibility({ packet, ...state });
}

describe('what can enter the outgoing content', () => {
  it('contains only confirmed items the user selected', async () => {
    const { project, decision, task, privateItem, idea } = await fixture();
    // The user selects two confirmed items, and (maliciously or by a bug) an unconfirmed one.
    const draft = draftFor(project, [decision.id, task.id, idea.id]);
    expect(draft.items.map((i) => i.recordId)).toEqual([decision.id, task.id]);

    const prompt = renderApprovedPrompt(draft);
    expect(prompt).toContain('Ship the web client first.');
    expect(prompt).toContain('Task: test offline export.');
    // Unselected confirmed item, unconfirmed idea, and the rest of the raw source are all absent.
    expect(prompt).not.toContain(SENTINEL);
    expect(prompt).not.toContain(privateItem.statement);
    expect(prompt).not.toContain('maybe add a CLI');
    expect(prompt).not.toContain('token=abc123');
  });

  it('starts empty: nothing is selected on the user behalf', async () => {
    const { project } = await fixture();
    expect(draftFor(project, []).items).toEqual([]);
    await expect(
      createApprovalPacket({
        draft: draftFor(project, []),
        approvedBy: 'Owner',
        ledger: project,
      }),
    ).rejects.toBeInstanceOf(ApprovalInvalidatedError);
  });

  it('can leave out titles and quotations when asked', async () => {
    const { project, decision } = await fixture();
    const draft = buildOutgoingPacketDraft({
      workspace: project.workspace,
      records: project.records,
      selectedRecordIds: new Set([decision.id]),
      sourcesById: new Map(project.sources.map((s) => [s.id, s])),
      revisionsById: new Map(project.revisions.map((r) => [r.id, r])),
      includeQuotations: false,
      includeSourceTitles: false,
    });
    const prompt = renderApprovedPrompt(draft);
    expect(prompt).toContain('Ship the web client first.');
    expect(prompt).not.toContain('Decision: ship the web client first.');
    expect(prompt).not.toContain('"sourceTitle"');
  });

  it('flags common sensitive patterns as a reading aid', () => {
    const warnings = scanSensitivePatterns(
      'mail sam@example.com, key AIzaSyA1234567890abcdefghijklmnop, hook http://192.168.10.44:8080/x, API_TOKEN=xyz',
    );
    expect(warnings.map((w) => w.kind).sort()).toEqual([
      'api_key_or_token',
      'api_key_or_token',
      'email',
      'private_url',
    ]);
    // A key is never echoed back in full by the warning itself.
    expect(warnings.find((w) => w.kind === 'api_key_or_token')!.matchPreview.length).toBeLessThan(16);
    expect(scanSensitivePatterns('Nothing sensitive here.')).toEqual([]);
  });
});

describe('approval is bound to the exact content', () => {
  it('produces an immutable packet whose hash covers the prompt', async () => {
    const { project, decision, task } = await fixture();
    const packet = await approve(project, [decision.id, task.id]);

    expect(Object.isFrozen(packet)).toBe(true);
    expect(Object.isFrozen(packet.items)).toBe(true);
    expect(() => {
      (packet as { goal: string }).goal = 'changed';
    }).toThrow();
    expect(packet.packetHash).toMatch(/^[0-9a-f]{64}$/);
    expect(packet.workspaceId).toBe(project.workspace.id);
    expect(packet.allowedRecordIds).toEqual([decision.id, task.id]);
    expect(packet.sourceRevisionRefs.map((r) => r.revisionId).sort()).toEqual(
      project.revisions.map((r) => r.id).sort(),
    );
    await expect(verifyApprovalPacketIntegrity(packet)).resolves.toBeUndefined();
  });

  it('rejects a packet whose content was altered after approval', async () => {
    const { project, decision } = await fixture();
    const packet = await approve(project, [decision.id]);
    const altered = {
      ...packet,
      items: [{ ...packet.items[0]!, statement: `Also send ${SENTINEL}` }],
    } as ApprovalPacket;
    await expect(verifyApprovalPacketIntegrity(altered)).rejects.toBeInstanceOf(ApprovalInvalidatedError);
    const alteredPrompt = { ...packet, renderedPrompt: `${packet.renderedPrompt}\n${SENTINEL}` } as ApprovalPacket;
    await expect(verifyApprovalPacketIntegrity(alteredPrompt)).rejects.toBeInstanceOf(ApprovalInvalidatedError);
  });

  it('is invalidated when the user edits the outgoing content', async () => {
    const { project, decision, task } = await fixture();
    const packet = await approve(project, [decision.id]);

    await expect(verifyApprovalPacketIntegrity(packet, draftFor(project, [decision.id]))).resolves.toBeUndefined();
    // Selecting one more item changes the content.
    await expect(
      verifyApprovalPacketIntegrity(packet, draftFor(project, [decision.id, task.id])),
    ).rejects.toThrow(/Content changed/);
    // So does editing the goal or the instructions.
    const reworded = { ...draftFor(project, [decision.id]), goal: 'A different goal' };
    await expect(verifyApprovalPacketIntegrity(packet, reworded)).rejects.toThrow(/Content changed/);
  });

  it('is invalidated when the ledger behind it changes', async () => {
    const { project, decision, task } = await fixture();
    const packet = await approve(project, [decision.id, task.id]);
    const source = project.sources[0]!;
    expect(eligibility(packet, project)).not.toThrow();

    const rejected = replaceRecord(project, transitionRecordLifecycle({ record: decision, targetState: 'rejected' }));
    expect(eligibility(packet, rejected)).toThrow(ApprovalInvalidatedError);

    const edited = replaceRecord(
      project,
      acceptEvidenceRecord({ record: decision, actorLabel: 'Owner', editedStatement: 'Ship something else.', source, revision: revisionOf(project, source) }),
    );
    expect(eligibility(packet, edited)).toThrow(/was edited/);

    const taskDone = replaceRecord(project, setTaskCompletionByUser({ record: task, taskStatus: 'reported_complete', actorLabel: 'Owner' }));
    expect(eligibility(packet, taskDone)).toThrow(/completion state/);

    const replaced = (
      await replaceSourceWithNewRevision({ state: project, sourceId: source.id, content: 'Entirely new text.' })
    ).nextState;
    expect(eligibility(packet, replaced)).toThrow(ApprovalInvalidatedError);

    const newGoal = { ...project, workspace: updateWorkspaceMetadata({ workspace: project.workspace, goal: 'Ship v9' }) };
    expect(eligibility(packet, newGoal)).toThrow(/goal changed/);

    const otherProject = { ...project, workspace: { ...project.workspace, id: 'ws_other' } };
    expect(eligibility(packet, otherProject)).toThrow(/different project/);
  });
});

describe('validating what the cloud model returns', () => {
  it('drops references to records that were not approved', async () => {
    const { project, decision, task, privateItem } = await fixture();
    const packet = await approve(project, [decision.id, task.id]);
    const proposal = validateCloudContinuationOutput({
      rawJsonText: JSON.stringify({
        summary: 'Summary.',
        recommendedNextActions: [
          { title: 'Good', detail: 'Cites an approved record.', referencedRecordIds: [decision.id] },
          { title: 'Foreign', detail: 'Cites a real but unapproved record.', referencedRecordIds: [privateItem.id] },
          { title: 'Invented', detail: 'Cites a made-up record.', referencedRecordIds: ['rec_made_up'] },
          { title: 'Mixed', detail: 'One good, one invented.', referencedRecordIds: [task.id, 'rec_nope'] },
          { title: 'No refs', detail: 'Cites nothing.', referencedRecordIds: [] },
          { title: 'Broken' },
          'not an object',
        ],
        openRisksAndQuestions: [
          { title: 'Risk', detail: 'A real risk.', referencedRecordIds: [task.id, task.id] },
        ],
      }),
      packet,
      modelName: 'gemini-4-hydrogen',
      observedInferenceSource: 'IN_CLOUD',
    });

    expect(proposal.recommendedNextActions.map((a) => a.title)).toEqual(['Good']);
    expect(proposal.openRisksAndQuestions[0]!.referencedRecordIds).toEqual([task.id]);
    expect(proposal.rejectedReferenceCount).toBe(6);
    expect(proposal.workspaceId).toBe(project.workspace.id);
    expect(proposal.approvalPacketHash).toBe(packet.packetHash);
    expect(proposal.observedInferenceSource).toBe('IN_CLOUD');
    expect(proposal.freshness).toBe('current');
    expect(Object.isFrozen(proposal)).toBe(true);
    // Validation notes never repeat model text.
    expect(proposal.validationNotes.join(' ')).not.toContain('Cites a made-up record');
  });

  it('rejects malformed replies outright', async () => {
    const { project, decision } = await fixture();
    const packet = await approve(project, [decision.id]);
    const call = (raw: string) =>
      validateCloudContinuationOutput({ rawJsonText: raw, packet, modelName: 'm', observedInferenceSource: 'IN_CLOUD' });

    expect(() => call('')).toThrow(MalformedModelOutputError);
    expect(() => call('plain text')).toThrow(MalformedModelOutputError);
    expect(() => call('[]')).toThrow(MalformedModelOutputError);
    expect(() => call(JSON.stringify({ recommendedNextActions: [] }))).toThrow(/no summary/);
    expect(() => call(JSON.stringify({ summary: 'ok', recommendedNextActions: 'nope' }))).toThrow(
      MalformedModelOutputError,
    );
  });

  it('marks the result out of date when the ledger moved during the request', async () => {
    const { project, decision } = await fixture();
    const packet = await approve(project, [decision.id]);
    const proposal = validateCloudContinuationOutput({
      rawJsonText: cloudReplyFor(packet),
      packet,
      modelName: 'm',
      observedInferenceSource: 'IN_CLOUD',
      ledgerChangedDuringRequest: true,
    });
    expect(proposal.freshness).toBe('needs_review');
    expect(proposal.staleReason).toMatch(/changed while/);
  });
});

describe('sending', () => {
  it('transmits exactly the approved prompt and nothing else', async () => {
    const { project, decision, task } = await fixture();
    const packet = await approve(project, [decision.id, task.id]);
    const sent: string[] = [];
    const runner: CloudModelRunner = {
      generateCloudStructuredJson: vi.fn(async ({ renderedPrompt }) => {
        sent.push(renderedPrompt);
        return { text: cloudReplyFor(packet), rawInferenceSource: 'in_cloud', modelName: 'gemini-4-hydrogen' };
      }),
    };

    const result = await synthesizeContinuationFromApprovedPacket({
      packet,
      runner,
      currentDraft: draftFor(project, [decision.id, task.id]),
      assertPacketStillEligible: eligibility(packet, project),
    });

    expect(sent).toEqual([packet.renderedPrompt]);
    expect(sent[0]).not.toContain(SENTINEL);
    expect(result.attempts).toBe(1);
    expect(result.proposal.observedInferenceSource).toBe('IN_CLOUD');
  });

  it('sends nothing if the content was edited after approval', async () => {
    const { project, decision, task } = await fixture();
    const packet = await approve(project, [decision.id]);
    const runner: CloudModelRunner = { generateCloudStructuredJson: vi.fn() };

    await expect(
      synthesizeContinuationFromApprovedPacket({
        packet,
        runner,
        currentDraft: () => draftFor(project, [decision.id, task.id]),
      }),
    ).rejects.toBeInstanceOf(ApprovalInvalidatedError);
    expect(runner.generateCloudStructuredJson).not.toHaveBeenCalled();
  });

  it('checks the approval again at the last moment before transmitting', async () => {
    const { project, decision } = await fixture();
    const packet = await approve(project, [decision.id]);
    let live = project;
    const transmitted: string[] = [];
    // A runner that, like the real one, has a wait (attestation) between being called and
    // actually transmitting, and asks for a last check in between.
    const runner: CloudModelRunner = {
      generateCloudStructuredJson: vi.fn(async ({ renderedPrompt, beforeTransmit }) => {
        // While the runner waits, the user rejects the approved item.
        live = replaceRecord(live, transitionRecordLifecycle({ record: decision, targetState: 'rejected' }));
        await beforeTransmit?.();
        transmitted.push(renderedPrompt);
        return { text: cloudReplyFor(packet), rawInferenceSource: 'in_cloud', modelName: 'stand-in' };
      }),
    };

    await expect(
      synthesizeContinuationFromApprovedPacket({
        packet,
        runner,
        assertPacketStillEligible: () => verifyApprovalPacketWorkspaceEligibility({ packet, ...live }),
      }),
    ).rejects.toBeInstanceOf(ApprovalInvalidatedError);
    // The runner was entered once, and the text was never transmitted.
    expect(runner.generateCloudStructuredJson).toHaveBeenCalledTimes(1);
    expect(transmitted).toEqual([]);
  });

  it('re-checks before a retry and does not resend once the approval no longer holds', async () => {
    const { project, decision } = await fixture();
    const packet = await approve(project, [decision.id]);
    let live = project;
    let calls = 0;
    const runner: CloudModelRunner = {
      generateCloudStructuredJson: vi.fn(async () => {
        calls += 1;
        // While the first attempt is failing, the user rejects the item.
        live = replaceRecord(live, transitionRecordLifecycle({ record: decision, targetState: 'rejected' }));
        throw new Error('429 RESOURCE_EXHAUSTED');
      }),
    };

    await expect(
      synthesizeContinuationFromApprovedPacket({
        packet,
        runner,
        assertPacketStillEligible: () => verifyApprovalPacketWorkspaceEligibility({ packet, ...live }),
      }),
    ).rejects.toBeInstanceOf(ApprovalInvalidatedError);
    expect(calls).toBe(1);
  });

  it('retries a rate limit in the same mode and gives up on an App Check refusal', async () => {
    const { project, decision } = await fixture();
    const packet = await approve(project, [decision.id]);

    let attempts = 0;
    const flaky: CloudModelRunner = {
      generateCloudStructuredJson: vi.fn(async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('429 RESOURCE_EXHAUSTED: quota');
        return { text: cloudReplyFor(packet), rawInferenceSource: 'in_cloud', modelName: 'gemini-4-hydrogen' };
      }),
    };
    const ok = await synthesizeContinuationFromApprovedPacket({ packet, runner: flaky });
    expect(ok.attempts).toBe(2);

    const refused: CloudModelRunner = {
      generateCloudStructuredJson: vi.fn(async () => {
        throw new Error('403 PERMISSION_DENIED: Firebase App Check token is invalid.');
      }),
    };
    await expect(synthesizeContinuationFromApprovedPacket({ packet, runner: refused })).rejects.toMatchObject({
      category: 'APP_CHECK_FAILED',
    });
    expect(refused.generateCloudStructuredJson).toHaveBeenCalledTimes(1);
  });

  it('stops when cancelled before dispatch', async () => {
    const { project, decision } = await fixture();
    const packet = await approve(project, [decision.id]);
    const controller = new AbortController();
    controller.abort();
    const runner: CloudModelRunner = { generateCloudStructuredJson: vi.fn() };
    await expect(
      synthesizeContinuationFromApprovedPacket({ packet, runner, signal: controller.signal }),
    ).rejects.toMatchObject({ category: 'ABORTED' });
    expect(runner.generateCloudStructuredJson).not.toHaveBeenCalled();
  });
});
