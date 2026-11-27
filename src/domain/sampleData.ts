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
import type { EvidenceRecord, Source, SourceRevision } from './types';

/**
 * Sentinel value placed ONLY in Source D (unselected material) to prove in both unit and
 * browser E2E tests that unselected source passages NEVER enter ApprovalPacket or cloud requests.
 */
export const DEMO_UNSELECTED_PRIVATE_SENTINEL =
  'PRIVATE_SENTINEL_UNSELECTED_9941_DO_NOT_TRANSMIT';

export const SYNTHETIC_SAMPLE_SOURCES = {
  sourceA: {
    title: 'Source A — Initial Plan: Kickoff Spec',
    author: 'Maya Lin (Product Lead, fictional)',
    recordedDate: '2026-11-12',
    content: [
      '# TrailBeacon Offline Field Log — Initial Kickoff Plan',
      'Recorded: 2026-11-12 | Fictional Sample Material',
      '',
      'Goal: Help park trail crews record hazard repairs and generate clean shift handoffs.',
      '',
      'Initial platform plan:',
      'We will build an Android-first native client in Kotlin before touching any desktop browser UI.',
      '',
      'Unfinished engineering work from kickoff:',
      '- Offline reload persistence and conflict recovery remain unfinished.',
      '- End-to-end Markdown and JSON export tests remain unfinished.',
    ].join('\n'),
  },
  sourceB: {
    title: 'Source B — Approved Revision: Architecture Review',
    author: 'Maya Lin & Dev Lead Omar (fictional)',
    recordedDate: '2026-11-18',
    content: [
      '# Architecture Decision Record #04 — Approved Platform Revision',
      'Recorded: 2026-11-18 | Status: Approved by Project Owner | Fictional Sample Material',
      '',
      'Approved decision:',
      'Prioritize a desktop Chrome web app for v0.1 and defer the native Android app until after the shift-lead workflow is validated.',
      '',
      'Explicit reason for the change:',
      'Crew supervisors review and sign off handoffs on desktop Chrome laptops at the ranger station, and maintaining an Android build slowed schema iteration.',
      '',
      'Privacy & data-handling constraints:',
      'Raw field notes must remain local in browser IndexedDB and be analyzed strictly on-device.',
      'Only user-approved excerpts inside an inspected packet may reach cloud models for continuation synthesis.',
      '',
      'Rollout target:',
      'Target milestone is the regional multi-park supervisor pilot across four districts.',
    ].join('\n'),
  },
  sourceC: {
    title: 'Source C — Newer Brainstorm: Hallway Chat',
    author: 'Samir (Prototype Contributor, fictional)',
    recordedDate: '2026-11-24',
    content: [
      '# Post-Standup Brainstorm Thread (Unapproved Notes)',
      'Recorded: 2026-11-24 (newer than Source B, tentative) | Fictional Sample Material',
      '',
      ' Sam: Maybe we should return to Android first next week if there is spare time before the demo? Just tossing ideas around — definitely a brainstorm suggestion, not an approved reversal of ADR #04.',
      '',
      'Open question from the thread:',
      'Should exported JSON manifests embed full quoted passages or only revision SHA-256 hashes when shared with external contractors?',
    ].join('\n'),
  },
  sourceD: {
    title: 'Source D — Progress Note: Dev Log & Private Scratch',
    author: 'Omar (Engineer, fictional)',
    recordedDate: null, // Intentionally omitted: unknown dates stay unknown!
    content: [
      '# Engineering Progress Scratchpad (Date Unknown)',
      'Fictional Sample Material — Contains unselected private sentinel for disclosure testing',
      '',
      'Component update:',
      'An ExportBundlePanel UI component exists and renders Markdown preview locally.',
      'Pasted build log: `[vite] built ExportBundlePanel.tsx in 384ms (0 warnings)`.',
      '',
      'Testing reality check:',
      'End-to-end export verification and offline reload after service-worker caching have NOT been tested yet.',
      '',
      'Private local scratch note (keep unselected — must never leave device):',
      `Internal sandbox marker: ${DEMO_UNSELECTED_PRIVATE_SENTINEL}`,
      'Local staging webhook: http://192.168.10.44:8080/internal-hook',
    ].join('\n'),
  },
  sourceBRevisedReplacement: {
    title: 'Source B — Approved Revision: Scoped Internal Demo Target (Rev 2)',
    author: 'Maya Lin & Dev Lead Omar (fictional)',
    recordedDate: '2026-11-27',
    changeSummary:
      'Scoped rollout target down from four-district regional pilot to a single-station internal shift-lead demo; kept desktop Chrome and local-raw-notes constraints.',
    content: [
      '# Architecture Decision Record #04 (Revision 2) — Scoped Internal Demo Target',
      'Recorded: 2026-11-27 | Status: Revised by Project Owner | Fictional Sample Material',
      '',
      'Approved decision:',
      'Prioritize a desktop Chrome web app for v0.1 and defer the native Android app until after the shift-lead workflow is validated.',
      '',
      'Explicit reason for the change:',
      'Crew supervisors review and sign off handoffs on desktop Chrome laptops at the ranger station, and maintaining an Android build slowed schema iteration.',
      '',
      'Privacy & data-handling constraints:',
      'Raw field notes must remain local in browser IndexedDB and be analyzed strictly on-device.',
      'Only user-approved excerpts inside an inspected packet may reach cloud models for continuation synthesis.',
      '',
      'Revised rollout target:',
      'Scope the December release strictly to a single-station internal shift-lead demo rather than the four-district regional pilot.',
    ].join('\n'),
  },
} as const;

/**
 * Builds the reproducible synthetic sample workspace with Sources A, B, C, D imported
 * and an initial pre-seeded ledger state that demonstrates:
 * - Source A Android decision superseded by Source B Chrome web app decision (user-confirmed)
 * - Source C newer brainstorm Android idea kept in 'proposed' state with conflict link to Source B
 * - Source D export component note kept as 'reported_complete' / 'open' (NOT user-confirmed complete)
 * - Source D private sentinel record kept unaccepted/unselected so it never enters cloud packets
 */
export async function createSyntheticSampleWorkspaceBundle(
  options?: { preseedReviewedLedger?: boolean; nowIso?: string },
): Promise<WorkspaceStateBundle> {
  const baseTime = options?.nowIso ?? '2026-11-27T10:00:00.000Z';
  const workspace = createWorkspace({
    name: 'TrailBeacon Field Log (Synthetic Sample)',
    goal: 'Deliver a reliable v0.1 shift-handoff web workspace for trail supervisors with strict local-first note privacy and verified export.',
    isSampleWorkspace: true,
    sampleLabel: 'SYNTHETIC SAMPLE DATA — Fictional project, zero personal or employer data',
    nowIso: baseTime,
  });

  const sources: Source[] = [];
  const revisions: SourceRevision[] = [];

  for (const raw of [
    SYNTHETIC_SAMPLE_SOURCES.sourceA,
    SYNTHETIC_SAMPLE_SOURCES.sourceB,
    SYNTHETIC_SAMPLE_SOURCES.sourceC,
    SYNTHETIC_SAMPLE_SOURCES.sourceD,
  ]) {
    const added = await addSourceWithInitialRevision({
      workspace,
      existingSources: sources,
      title: raw.title,
      author: raw.author,
      recordedDate: raw.recordedDate,
      origin: 'sample',
      content: raw.content,
      nowIso: baseTime,
    });
    sources.push(added.source);
    revisions.push(added.revision);
  }

  if (options?.preseedReviewedLedger === false) {
    return {
      workspace,
      sources,
      revisions,
      records: [],
      snapshots: [],
      cloudProposals: [],
    };
  }

  const [srcA, srcB, srcC, srcD] = sources as [Source, Source, Source, Source];
  const [revA, revB, revC, revD] = revisions as [
    SourceRevision,
    SourceRevision,
    SourceRevision,
    SourceRevision,
  ];

  // 1. Source A: Initial Android decision (will be superseded by Source B)
  const recAAndroid = acceptEvidenceRecord({
    record: createManualRecord({
      workspaceId: workspace.id,
      type: 'decision',
      statement: 'Build an Android-first native client in Kotlin before any desktop browser UI.',
      rationale: 'Initial kickoff assumption before supervisor workstation workflow review.',
      source: srcA,
      revision: revA,
      quotation:
        'We will build an Android-first native client in Kotlin before touching any desktop browser UI.',
      nowIso: '2026-11-12T10:00:00.000Z',
    }),
    actorLabel: 'Project Owner (Sample)',
    sourceForValidation: srcA,
    revisionForValidation: revA,
    nowIso: '2026-11-12T10:05:00.000Z',
  });

  // 2. Source B: Approved Chrome web app decision (supersedes Source A)
  const recBChromeDraft = createManualRecord({
    workspaceId: workspace.id,
    type: 'decision',
    statement:
      'Prioritize a desktop Chrome web app for v0.1 and defer native Android until shift-lead workflow validation.',
    rationale:
      'Supervisors review and sign off handoffs on desktop Chrome laptops at the ranger station; Android slowed schema iteration.',
    source: srcB,
    revision: revB,
    quotation:
      'Prioritize a desktop Chrome web app for v0.1 and defer the native Android app until after the shift-lead workflow is validated.',
    nowIso: '2026-11-18T11:00:00.000Z',
  });

  // 3. Source B: Privacy constraints (accepted)
  const recBLocalConstraint = acceptEvidenceRecord({
    record: createManualRecord({
      workspaceId: workspace.id,
      type: 'constraint',
      statement:
        'Keep raw field notes local in IndexedDB with on-device analysis; transmit only user-approved packet excerpts to cloud synthesis.',
      rationale: 'Prevents raw private notes and unreviewed scratch material from leaving the device.',
      source: srcB,
      revision: revB,
      quotation:
        'Raw field notes must remain local in browser IndexedDB and be analyzed strictly on-device.',
      nowIso: '2026-11-18T11:02:00.000Z',
    }),
    actorLabel: 'Project Owner (Sample)',
    sourceForValidation: srcB,
    revisionForValidation: revB,
    nowIso: '2026-11-18T11:05:00.000Z',
  });

  // 4. Source B: Rollout target decision (accepted — will become needs_review when Source B is replaced!)
  const recBRolloutTarget = acceptEvidenceRecord({
    record: createManualRecord({
      workspaceId: workspace.id,
      type: 'decision',
      statement: 'Target the four-district regional supervisor pilot for the initial milestone.',
      rationale: 'Initial rollout scope recorded in ADR #04 rev 1.',
      source: srcB,
      revision: revB,
      quotation:
        'Target milestone is the regional multi-park supervisor pilot across four districts.',
      nowIso: '2026-11-18T11:04:00.000Z',
    }),
    actorLabel: 'Project Owner (Sample)',
    sourceForValidation: srcB,
    revisionForValidation: revB,
    nowIso: '2026-11-18T11:06:00.000Z',
  });

  // 5. Source C: Newer tentative brainstorm (MUST stay 'proposed', NOT override Source B!)
  const recCBrainstorm: EvidenceRecord = {
    ...createManualRecord({
      workspaceId: workspace.id,
      type: 'decision',
      statement: 'Possibly return to Android first next week if spare time opens up before demo.',
      rationale: 'Tentative hallway brainstorm; explicitly not an approved reversal of ADR #04.',
      source: srcC,
      revision: revC,
      quotation:
        'Maybe we should return to Android first next week if there is spare time before the demo? Just tossing ideas around — definitely a brainstorm suggestion, not an approved reversal of ADR #04.',
      nowIso: '2026-11-24T16:00:00.000Z',
    }),
    origin: 'on_device_ai',
  };

  // 6. Source C: Open question (unresolved / accepted question)
  const recCQuestion = transitionRecordLifecycle({
    record: {
      ...createManualRecord({
        workspaceId: workspace.id,
        type: 'question',
        statement:
          'Should exported JSON manifests embed full quoted passages or only revision SHA-256 hashes for external contractors?',
        source: srcC,
        revision: revC,
        quotation:
          'Should exported JSON manifests embed full quoted passages or only revision SHA-256 hashes when shared with external contractors?',
        nowIso: '2026-11-24T16:02:00.000Z',
      }),
      origin: 'on_device_ai',
    },
    targetState: 'unresolved',
    nowIso: '2026-11-24T16:05:00.000Z',
  });

  // 7. Source D: Export component reported built, but E2E export & offline reload NOT tested
  const recDExportReported = acceptEvidenceRecord({
    record: {
      ...createManualRecord({
        workspaceId: workspace.id,
        type: 'task',
        statement:
          'Verify ExportBundlePanel end-to-end Markdown/JSON export (component compiled, E2E test not yet run).',
        rationale:
          'Pasted Vite build log shows compilation only, not verified E2E export behavior.',
        source: srcD,
        revision: revD,
        quotation:
          'An ExportBundlePanel UI component exists and renders Markdown preview locally.',
        taskStatus: 'reported_complete',
        nowIso: '2026-11-26T09:00:00.000Z',
      }),
      origin: 'on_device_ai',
    },
    actorLabel: 'Project Owner (Sample)',
    sourceForValidation: srcD,
    revisionForValidation: revD,
    nowIso: '2026-11-26T09:10:00.000Z',
  });

  const recDOfflineTask = acceptEvidenceRecord({
    record: {
      ...createManualRecord({
        workspaceId: workspace.id,
        type: 'task',
        statement: 'Run end-to-end export verification and offline service-worker reload test.',
        source: srcD,
        revision: revD,
        quotation:
          'End-to-end export verification and offline reload after service-worker caching have NOT been tested yet.',
        taskStatus: 'open',
        nowIso: '2026-11-26T09:02:00.000Z',
      }),
      origin: 'on_device_ai',
    },
    actorLabel: 'Project Owner (Sample)',
    sourceForValidation: srcD,
    revisionForValidation: revD,
    nowIso: '2026-11-26T09:11:00.000Z',
  });

  // 8. Source D: Unaccepted private scratch item containing sentinel (never accepted, never selected)
  const recDPrivateScratch: EvidenceRecord = {
    ...createManualRecord({
      workspaceId: workspace.id,
      type: 'constraint',
      statement: `Keep internal sandbox marker ${DEMO_UNSELECTED_PRIVATE_SENTINEL} local only.`,
      source: srcD,
      revision: revD,
      quotation: `Internal sandbox marker: ${DEMO_UNSELECTED_PRIVATE_SENTINEL}`,
      nowIso: '2026-11-26T09:03:00.000Z',
    }),
    origin: 'on_device_ai',
  };

  let records: EvidenceRecord[] = [
    recAAndroid,
    recBChromeDraft,
    recBLocalConstraint,
    recBRolloutTarget,
    recCBrainstorm,
    recCQuestion,
    recDExportReported,
    recDOfflineTask,
    recDPrivateScratch,
  ];

  // Explicitly mark Source A Android decision superseded by Source B Chrome web app decision
  records = supersedePriorRecord({
    records,
    priorRecordId: recAAndroid.id,
    replacementRecordId: recBChromeDraft.id,
    actorLabel: 'Project Owner (Sample)',
    sources,
    revisions,
    nowIso: '2026-11-18T11:05:00.000Z',
  });

  // Link suggested conflict between accepted Source B Chrome decision and proposed Source C brainstorm
  records = linkSuggestedConflict({
    records,
    recordAId: recBChromeDraft.id,
    recordBId: recCBrainstorm.id,
  });

  return {
    workspace,
    sources,
    revisions,
    records,
    snapshots: [],
    cloudProposals: [],
  };
}
