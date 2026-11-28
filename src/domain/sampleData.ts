import {
  acceptEvidenceRecord,
  addSourceWithInitialRevision,
  createManualRecord,
  createWorkspace,
  linkSuggestedConflict,
  supersedePriorRecord,
  transitionRecordLifecycle,
  type WorkspaceStateBundle,
} from './ledger';
import type { EvidenceRecord, Source, SourceRevision, Workspace } from './types';

/**
 * Synthetic sample project. Everything here is fictional: the project, the people, the notes.
 *
 * The sentinel below appears only in Source D, inside a passage that no pre-written item quotes
 * and that the walkthrough never selects. Tests use it to prove that unselected material does
 * not reach an outgoing cloud request.
 */
export const DEMO_UNSELECTED_PRIVATE_SENTINEL =
  'PRIVATE_SENTINEL_UNSELECTED_9941_DO_NOT_TRANSMIT';

export const SAMPLE_REVIEWER_LABEL = 'Sample reviewer (pre-written)';

export const SYNTHETIC_SAMPLE_SOURCES = {
  sourceA: {
    fileName: 'source-a-initial-plan.md',
    title: 'A - Kickoff notes: initial plan',
    author: 'Maya Lin (fictional)',
    recordedDate: '2026-11-12',
    content: [
      '# TrailBeacon field log - kickoff notes',
      'Fictional sample material. Recorded 2026-11-12.',
      '',
      'Goal: help park trail crews record hazard repairs and hand a clean summary to the next shift.',
      '',
      'Platform plan:',
      'We will build an Android-first native client in Kotlin before touching any desktop browser UI.',
      '',
      'Still unfinished after kickoff:',
      '- Offline reload and conflict recovery remain unfinished.',
      '- End-to-end tests for Markdown and JSON export remain unfinished.',
    ].join('\n'),
  },
  sourceB: {
    fileName: 'source-b-approved-revision-v1.md',
    title: 'B - Decision record 04: approved platform change',
    author: 'Maya Lin and Omar Reyes (fictional)',
    recordedDate: '2026-11-18',
    content: [
      '# Decision record 04 - approved platform change',
      'Fictional sample material. Recorded 2026-11-18. Status: approved by the project owner.',
      '',
      'Approved decision:',
      'Prioritize a desktop Chrome web app for v0.1 and defer the native Android app until after the shift-lead workflow is validated.',
      '',
      'Reason for the change:',
      'Crew supervisors review and sign off handoffs on desktop Chrome laptops at the ranger station, and maintaining an Android build slowed schema iteration.',
      '',
      'Data handling constraints:',
      'Raw field notes must stay on the device in browser storage and be analyzed on-device only.',
      'Only excerpts the owner has reviewed and approved may be sent to a cloud model.',
      '',
      'Rollout target:',
      'The first milestone is a supervisor pilot across four districts.',
    ].join('\n'),
  },
  sourceC: {
    fileName: 'source-c-newer-brainstorm.md',
    title: 'C - Hallway brainstorm (newer, not approved)',
    author: 'Sam Okafor (fictional)',
    recordedDate: '2026-11-24',
    content: [
      '# Post-standup brainstorm',
      'Fictional sample material. Recorded 2026-11-24. These are loose ideas, nothing here was approved.',
      '',
      'Sam: Maybe we should go back to Android first if there is spare time before the demo? Just an idea, not a reversal of decision record 04.',
      '',
      'Open question from the thread:',
      'Should exported JSON manifests include the full quoted passages, or only the source hashes, when shared with outside contractors?',
    ].join('\n'),
  },
  sourceD: {
    fileName: 'source-d-progress-and-private-scratch.md',
    title: 'D - Progress note and private scratch',
    author: 'Omar Reyes (fictional)',
    recordedDate: null, // deliberately unknown: an undetermined date stays unknown
    content: [
      '# Engineering progress note (date not recorded)',
      'Fictional sample material.',
      '',
      'Component update:',
      'The ExportBundlePanel component exists and renders a Markdown preview locally.',
      'Pasted build log: [vite] built ExportBundlePanel.tsx in 384ms (0 warnings).',
      '',
      'Testing status:',
      'End-to-end export and offline reload have NOT been tested yet.',
      '',
      'Private scratch (keep on this device, do not share):',
      `Sandbox marker: ${DEMO_UNSELECTED_PRIVATE_SENTINEL}`,
      'Staging hook: http://192.168.10.44:8080/internal-hook',
    ].join('\n'),
  },
  sourceBRevisedReplacement: {
    fileName: 'source-b-scoped-demo-revision-v2.md',
    title: 'B - Decision record 04: approved platform change',
    author: 'Maya Lin and Omar Reyes (fictional)',
    recordedDate: '2026-11-27',
    changeSummary:
      'Rollout target narrowed from a four-district pilot to a single-station internal demo. Platform decision and data handling constraints unchanged.',
    content: [
      '# Decision record 04 (revision 2) - approved platform change',
      'Fictional sample material. Recorded 2026-11-27. Status: revised by the project owner.',
      '',
      'Approved decision:',
      'Prioritize a desktop Chrome web app for v0.1 and defer the native Android app until after the shift-lead workflow is validated.',
      '',
      'Reason for the change:',
      'Crew supervisors review and sign off handoffs on desktop Chrome laptops at the ranger station, and maintaining an Android build slowed schema iteration.',
      '',
      'Data handling constraints:',
      'Raw field notes must stay on the device in browser storage and be analyzed on-device only.',
      'Only excerpts the owner has reviewed and approved may be sent to a cloud model.',
      '',
      'Revised rollout target:',
      'The first milestone is a single-station internal demo for shift leads, not the four-district pilot.',
    ].join('\n'),
  },
} as const;

export const SAMPLE_WORKSPACE_NAME = 'TrailBeacon field log (sample)';
export const SAMPLE_WORKSPACE_GOAL =
  'Ship a dependable v0.1 shift-handoff workspace for trail supervisors, keeping raw notes on the device and export verified.';

function findSampleSource(
  sources: readonly Source[],
  fileName: string,
): Source | undefined {
  return sources.find((s) => s.origin === 'sample' && s.fileName === fileName);
}

/** True when a project still holds the four untouched sample sources at revision 1. */
export function canLoadPrewrittenSampleReview(bundle: {
  workspace: Workspace;
  sources: readonly Source[];
  records: readonly EvidenceRecord[];
}): boolean {
  if (!bundle.workspace.isSampleWorkspace || bundle.records.length > 0) {
    return false;
  }
  return (
    [
      SYNTHETIC_SAMPLE_SOURCES.sourceA,
      SYNTHETIC_SAMPLE_SOURCES.sourceB,
      SYNTHETIC_SAMPLE_SOURCES.sourceC,
      SYNTHETIC_SAMPLE_SOURCES.sourceD,
    ] as const
  ).every((sample) => {
    const src = findSampleSource(bundle.sources, sample.fileName);
    return Boolean(src && src.status === 'active' && src.revisionIds.length === 1);
  });
}

/**
 * Builds the pre-written review of the sample sources.
 *
 * These items were written by hand for the walkthrough. They carry origin 'sample' and a
 * sample reviewer label, so the interface never presents them as model output or as the
 * visitor's own confirmations. They exist so the review, handoff and change-review flow can be
 * explored on a browser that has no on-device model.
 */
export function buildPrewrittenSampleReview(bundle: {
  workspace: Workspace;
  sources: readonly Source[];
  revisions: readonly SourceRevision[];
}): EvidenceRecord[] {
  const { workspace } = bundle;
  const revOf = (src: Source): SourceRevision => {
    const rev = bundle.revisions.find((r) => r.id === src.currentRevisionId);
    if (!rev) {
      throw new Error('Sample source revision is missing.');
    }
    return rev;
  };
  const need = (fileName: string): Source => {
    const src = findSampleSource(bundle.sources, fileName);
    if (!src) {
      throw new Error('The sample sources were changed, so the pre-written review cannot be loaded.');
    }
    return src;
  };

  const srcA = need(SYNTHETIC_SAMPLE_SOURCES.sourceA.fileName);
  const srcB = need(SYNTHETIC_SAMPLE_SOURCES.sourceB.fileName);
  const srcC = need(SYNTHETIC_SAMPLE_SOURCES.sourceC.fileName);
  const srcD = need(SYNTHETIC_SAMPLE_SOURCES.sourceD.fileName);
  const revA = revOf(srcA);
  const revB = revOf(srcB);
  const revC = revOf(srcC);
  const revD = revOf(srcD);

  const confirm = (record: EvidenceRecord, source: Source, revision: SourceRevision, at: string) =>
    acceptEvidenceRecord({
      record,
      actorLabel: SAMPLE_REVIEWER_LABEL,
      source,
      revision,
      nowIso: at,
    });

  // A: the original Android-first decision (later replaced by B's decision)
  const recAAndroid = confirm(
    createManualRecord({
      workspaceId: workspace.id,
      type: 'decision',
      statement: 'Build an Android-first native client in Kotlin before any desktop browser UI.',
      rationale: 'Kickoff assumption, made before the supervisor workflow was reviewed.',
      source: srcA,
      revision: revA,
      quotation:
        'We will build an Android-first native client in Kotlin before touching any desktop browser UI.',
      origin: 'sample',
      nowIso: '2026-11-12T10:00:00.000Z',
    }),
    srcA,
    revA,
    '2026-11-12T10:05:00.000Z',
  );

  // B: the approved platform decision (replaces A's decision below)
  const recBChrome = createManualRecord({
    workspaceId: workspace.id,
    type: 'decision',
    statement:
      'Prioritize a desktop Chrome web app for v0.1 and defer native Android until the shift-lead workflow is validated.',
    rationale:
      'Supervisors sign off handoffs on desktop Chrome laptops, and the Android build slowed schema iteration.',
    source: srcB,
    revision: revB,
    quotation:
      'Prioritize a desktop Chrome web app for v0.1 and defer the native Android app until after the shift-lead workflow is validated.',
    origin: 'sample',
    nowIso: '2026-11-18T11:00:00.000Z',
  });

  const recBLocalConstraint = confirm(
    createManualRecord({
      workspaceId: workspace.id,
      type: 'constraint',
      statement: 'Raw field notes stay on the device and are analyzed on-device only.',
      rationale: 'Keeps unreviewed notes and scratch material from leaving the device.',
      source: srcB,
      revision: revB,
      quotation:
        'Raw field notes must stay on the device in browser storage and be analyzed on-device only.',
      origin: 'sample',
      nowIso: '2026-11-18T11:02:00.000Z',
    }),
    srcB,
    revB,
    '2026-11-18T11:05:00.000Z',
  );

  const recBRolloutTarget = confirm(
    createManualRecord({
      workspaceId: workspace.id,
      type: 'decision',
      statement: 'First milestone: a supervisor pilot across four districts.',
      rationale: 'Rollout scope recorded in decision record 04.',
      source: srcB,
      revision: revB,
      quotation: 'The first milestone is a supervisor pilot across four districts.',
      origin: 'sample',
      nowIso: '2026-11-18T11:04:00.000Z',
    }),
    srcB,
    revB,
    '2026-11-18T11:06:00.000Z',
  );

  // C: the newer, tentative idea. Deliberately left as a suggestion: newer text does not win.
  const recCBrainstorm = createManualRecord({
    workspaceId: workspace.id,
    type: 'decision',
    statement: 'Maybe go back to Android first if there is spare time before the demo.',
    rationale: 'Tentative idea from a hallway chat. The note itself says it is not a reversal.',
    source: srcC,
    revision: revC,
    quotation:
      'Maybe we should go back to Android first if there is spare time before the demo? Just an idea, not a reversal of decision record 04.',
    origin: 'sample',
    nowIso: '2026-11-24T16:00:00.000Z',
  });

  const recCQuestion = transitionRecordLifecycle({
    record: createManualRecord({
      workspaceId: workspace.id,
      type: 'question',
      statement:
        'Should exported JSON manifests include full quoted passages or only source hashes for outside contractors?',
      source: srcC,
      revision: revC,
      quotation:
        'Should exported JSON manifests include the full quoted passages, or only the source hashes, when shared with outside contractors?',
      origin: 'sample',
      nowIso: '2026-11-24T16:02:00.000Z',
    }),
    targetState: 'unresolved',
    source: srcC,
    revision: revC,
    nowIso: '2026-11-24T16:05:00.000Z',
  });

  // D: a component "exists" and a build log was pasted. That is a report, not a verified result.
  const recDExportReported = confirm(
    createManualRecord({
      workspaceId: workspace.id,
      type: 'task',
      statement: 'Finish the export panel (component exists; end-to-end export not yet tested).',
      rationale: 'The pasted build log shows the file compiled. It does not show that export works.',
      source: srcD,
      revision: revD,
      quotation: 'The ExportBundlePanel component exists and renders a Markdown preview locally.',
      taskStatus: 'reported_complete',
      origin: 'sample',
      nowIso: '2026-11-26T09:00:00.000Z',
    }),
    srcD,
    revD,
    '2026-11-26T09:10:00.000Z',
  );

  const recDOfflineTask = confirm(
    createManualRecord({
      workspaceId: workspace.id,
      type: 'task',
      statement: 'Test end-to-end export and offline reload.',
      source: srcD,
      revision: revD,
      quotation: 'End-to-end export and offline reload have NOT been tested yet.',
      taskStatus: 'open',
      origin: 'sample',
      nowIso: '2026-11-26T09:02:00.000Z',
    }),
    srcD,
    revD,
    '2026-11-26T09:11:00.000Z',
  );

  let records: EvidenceRecord[] = [
    recAAndroid,
    recBChrome,
    recBLocalConstraint,
    recBRolloutTarget,
    recCBrainstorm,
    recCQuestion,
    recDExportReported,
    recDOfflineTask,
  ];

  // The Chrome decision replaces the Android-first decision by an explicit act, not by date.
  records = supersedePriorRecord({
    records,
    priorRecordId: recAAndroid.id,
    replacementRecordId: recBChrome.id,
    actorLabel: SAMPLE_REVIEWER_LABEL,
    sources: bundle.sources,
    revisions: bundle.revisions,
    nowIso: '2026-11-18T11:05:00.000Z',
  });

  // The newer brainstorm is linked to the approved decision for comparison. Linking decides nothing.
  records = linkSuggestedConflict({
    records,
    recordAId: recBChrome.id,
    recordBId: recCBrainstorm.id,
  });

  return records;
}

/**
 * Creates the sample project: four fictional sources, and optionally the pre-written review.
 */
export async function createSyntheticSampleWorkspaceBundle(options?: {
  includePrewrittenReview?: boolean;
  nowIso?: string;
}): Promise<WorkspaceStateBundle> {
  const baseTimeMs = Date.parse(options?.nowIso ?? new Date().toISOString());
  const workspace = createWorkspace({
    name: SAMPLE_WORKSPACE_NAME,
    goal: SAMPLE_WORKSPACE_GOAL,
    isSampleWorkspace: true,
    sampleLabel: 'Synthetic sample: a fictional project with no real personal or company data.',
    nowIso: new Date(baseTimeMs).toISOString(),
  });

  const sources: Source[] = [];
  const revisions: SourceRevision[] = [];

  const sampleInputs = [
    SYNTHETIC_SAMPLE_SOURCES.sourceA,
    SYNTHETIC_SAMPLE_SOURCES.sourceB,
    SYNTHETIC_SAMPLE_SOURCES.sourceC,
    SYNTHETIC_SAMPLE_SOURCES.sourceD,
  ] as const;

  for (let i = 0; i < sampleInputs.length; i += 1) {
    const raw = sampleInputs[i]!;
    const added = await addSourceWithInitialRevision({
      workspace,
      existingSources: sources,
      title: raw.title,
      author: raw.author,
      recordedDate: raw.recordedDate,
      origin: 'sample',
      fileName: raw.fileName,
      content: raw.content,
      // Distinct timestamps keep A, B, C, D in order after a reload.
      nowIso: new Date(baseTimeMs + i * 1000).toISOString(),
    });
    sources.push(added.source);
    revisions.push(added.revision);
  }

  const base: WorkspaceStateBundle = {
    workspace,
    sources,
    revisions,
    records: [],
    snapshots: [],
    cloudProposals: [],
  };

  if (!options?.includePrewrittenReview) {
    return base;
  }

  return {
    ...base,
    records: buildPrewrittenSampleReview(base),
  };
}
