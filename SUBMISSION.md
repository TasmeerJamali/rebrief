# Rebrief — Firebase #BuildHybridAI 2026 Submission Package

- **Project Title:** Rebrief
- **Tagline:** Review what changed before your next AI session.
- **Category / Target Platform:** Desktop Web Application (Google Chrome v139+, optionally installable as an offline-capable PWA)
- **Public Repository:** https://github.com/TasmeerJamali/rebrief
- **Open-Source License:** Apache License 2.0 (`LICENSE` & `NOTICE` in repository root)
- **Contest Window Disclosure:** **100% newly built during the contest submission period** (November 11 – November 30, 2026; zero pre-existing Rebrief code).

---

## 1. Elevator Pitch & Problem Statement

### Who It Is For
Developers, technical leads, and solo project owners returning to unfinished work after a context switch—or handing work from one AI coding assistant to another.

### The Problem
Real engineering history is messy: old chat transcripts, abandoned architecture plans, tentative hallway brainstorms, pasted compiler logs, and private local notes. Today's "session memory" tools make two dangerous mistakes:
1. **Silent State Drift:** Dumping raw transcripts into a new session—or sorting notes by newest timestamp—lets a tentative Friday brainstorm silently overwrite a Tuesday human-approved architecture decision, or treats *"the component compiled"* as *"end-to-end tests passed."*
2. **Unbounded Raw Disclosure:** Sending entire raw chat logs and scratchpads to cloud models leaks unselected credentials, internal URLs, and unreviewed scratch notes.

### Our Hypothesis
Rebrief does **not** claim to have invented memory, citations, or versioning, nor to have eliminated model hallucinations. Our product hypothesis is narrower and verifiable: **a calm, explicit change-review workflow—where AI extracts grounded proposals locally and humans confirm current decisions before handoff—earns repeated trust between coding sessions.**

---

## 2. Demonstrated Features

1. **Gate 1 Hybrid Capability & Privacy Diagnostics:**
   - Detects desktop Chrome version, `window.LanguageModel` availability, network state, Firebase AI Logic configuration, and App Check attestation status.
   - Provides an explicit **Prepare local AI** user-gesture flow (`model.initializeDeviceModel(onProgress)`) and separate real probes for `ONLY_ON_DEVICE` and `ONLY_IN_CLOUD`, recording actual observed `response.inferenceSource` receipts in IndexedDB.
2. **Bounded On-Device Candidate Extraction (`ONLY_ON_DEVICE`):**
   - Imports UTF-8 pasted text, `.txt`, and `.md` sources into local **IndexedDB** under a visible input budget (**5 active sources × 20,000 characters max**, rejecting oversized or non-UTF-8 inputs clearly rather than truncating).
   - Splits sources into conservative per-request chunks (default **3,000 chars**, respecting the 9,216-token on-device window) and runs single-turn structured JSON extraction strictly on-device.
   - Deterministically validates every extracted quotation against the stored immutable `SourceRevision` (`exact_unique`, `exact_ambiguous`, or `unverified`). Exact matches prove words exist in a source—never factual truth or user approval.
3. **Decision Ledger, Conflict Split View & Explicit Task Completion:**
   - Every AI-extracted item starts as **`proposed`**, never confirmed truth.
   - Suggested conflicts (such as a newer tentative brainstorm vs. an earlier accepted decision) display **both verbatim source passages side by side** in the Evidence Drawer.
   - Prior accepted decisions are only replaced via explicit **Supersede** confirmation, preserving full historical auditability.
   - Task completion is tracked separately from record acceptance (`open`, `reported_complete`, `user_confirmed_complete`); AI output is clamped so it can never mark a task `user_confirmed_complete`.
4. **Immutable `ApprovalPacket` & Cloud Continuation Synthesis (`ONLY_IN_CLOUD`):**
   - Displays the **exact outgoing model-input prompt** (instructions, goal, selected statements, source titles, and supporting quotations) for redaction or editing prior to approval, assisted by heuristic pattern warnings (with an explicit notice that heuristic warnings are not automatic anonymization).
   - Freezes consent into an immutable **`ApprovalPacket`** signed with a SHA-256 hash. Editing a single character invalidates approval.
   - `cloudSynthesizer.ts` accepts **only** `ApprovalPacket` and has zero imports from IndexedDB or `Source`/`SourceRevision` storage. Cloud output is validated to reject invented or foreign record IDs and stays a clearly labeled **Advisory Continuation Proposal**.
5. **Conservative Change Review & Local Offline Export:**
   - Replacing or deleting a source preserves its logical `source.id`, creates an immutable `SourceRevision` SHA-256 hash, transitions dependent records to **`Needs Review`**, and immediately marks dependent `HandoffSnapshot`s **`NEEDS REVIEW — STALE`** (never claiming `CURRENT`).
   - Unchanged passages in a revised source can be reaffirmed and relinked to the new revision in one click.
   - Exports deterministic **Markdown (`.md`)** and **JSON Manifest (`.json`)** snapshots locally and works across **offline reloads** via a minimal application-shell Service Worker (`public/sw.js`).

---

## 3. Why the Local / Cloud Split Is Meaningful

| Capability | Mode | Why This Execution Location Is Required |
| --- | --- | --- |
| Raw source candidate extraction (decisions, constraints, tasks, questions) | `InferenceMode.ONLY_ON_DEVICE` | Raw chats and scratchpads often contain unselected private notes, local URLs, or unvetted ideas. We **never** pass raw sources to `PREFER_ON_DEVICE` because `PREFER_ON_DEVICE` automatically falls back to cloud inference if the local model is downloading or unavailable. Local execution also works offline after preparation at zero per-token cost. |
| Cross-record continuation synthesis | `InferenceMode.ONLY_IN_CLOUD` (`gemini-4-hydrogen`) | Synthesizing a prioritized next-session continuation plan and cross-checking open risks across multiple accepted records benefits from stronger cloud reasoning—strictly **after** the user inspects, redacts, and cryptographically binds the exact outgoing `ApprovalPacket`. |

---

## 4. Technical Implementation & Real Engineering Challenges Solved

- **Stack:** React `19.3.1`, TypeScript `5.9.3`, Vite `8.4.0`, IndexedDB (`idb@8.0.4`), Firebase JS SDK `13.4.0` (`firebase/app`, `firebase/app-check`, `firebase/ai`), Vitest `5.1.2`, Playwright `1.65.1`. Business logic (`src/domain/`) has zero React imports.
- **Challenge 1 — Discovering & Mitigating a Privacy Fallback Edge Case in `@firebase/ai@13.4.0`:**
  While inspecting `node_modules/@firebase/ai/dist/esm/index.esm.js` (`chromeAdapterFactory` and `callCloudOrDevice`), we discovered that if `window.LanguageModel` is `undefined` (for example in a non-Chrome browser), `chromeAdapter` is `undefined`, causing `callCloudOrDevice` to execute `inCloudCall()` *even when `mode` was set to `InferenceMode.ONLY_ON_DEVICE`*. To guarantee our zero-fallback privacy promise, `onDeviceExtractor.ts` runs an explicit `assertLocalPromptApiAvailable()` pre-flight guard before calling the SDK and verifies `response.inferenceSource === InferenceSource.ON_DEVICE` (`"on_device"`) afterward.
- **Challenge 2 — `defaultExpectedInputs` Multimodal Trap on Stock Desktop Chrome:**
  `@firebase/ai@13.4.0` defaults `onDeviceParams.createOptions.expectedInputs` to include `{ type: "image" }`. On Chrome profiles where text Prompt API is enabled without multimodal image input, `availability()` returns `"unavailable"`. Explicitly configuring `expectedInputs: [{ type: "text", languages: ["en"] }]` unlocks text-only Gemini Nano sessions cleanly.
- **Challenge 3 — Chrome 158 Flag Naming & Playwright Automation Isolation:**
  Official documentation still cites `chrome://flags/#prompt-api-for-gemini-nano-multimodal-input`, whereas installed Chrome `158.0.8127.38` exposes `chrome://flags/#prompt-api` and `chrome://flags/#prompt-api-multimodal-input`. Furthermore, Playwright's default `launchPersistentContext` injects `--disable-features=...,OptimizationHints`, artificially forcing `LanguageModel.availability()` to report `"unavailable"`. Launching clean Chrome via CDP without `--disable-features=OptimizationHints` accurately reflects real end-user Chrome behavior.
- **Challenge 4 — November 2026 App Check Auto-Enforcement & December 1 Model Deprecation:**
  Firebase automatically enforced App Check across Firebase AI Logic projects on November 2, 2026, and `gemini-2.5-*` Developer API models auto-reroute starting December 1, 2026 (right before judging on December 10–16). Rebrief initializes `ReCaptchaEnterpriseProvider` *before* `getAI(app)` so `AIService` binds `app-check-internal` at construction, gates `FIREBASE_APPCHECK_DEBUG_TOKEN` strictly to `import.meta.env.DEV`, and targets stable `gemini-4-hydrogen`.
- **Compliance Clarification Note (Gemini Nano Generation & Automated Sandbox Observation):**
  Devpost materials reference *Gemini Nano 4* for Web/Android, while Firebase Web hybrid docs reference Chrome's *Prompt API (Gemini Nano)*. During live Gate 1 verification on Chrome `158.0.8127.38` (Windows 11, NVIDIA GeForce RTX 5060 `7,895 MiB` VRAM, `performance_class: 6` / `VeryHigh`), clicking **Prepare local AI** (`model.initializeDeviceModel(onProgress)`) completed a real `0% -> 100%` download of `OptGuideOnDeviceModel/2025.8.21.1028` (`BaseModelSpec.name: "v3Nano"`, `2025.08.14.1358`) and transitioned `LanguageModel.availability()` from `DOWNLOADABLE` to `AVAILABLE`, while `chrome://on-device-internals` separately listed `gemma4_component` (`2026.11.3.1140`) under an internal `prompt_api_gemma4` use case. Web APIs only expose `response.inferenceSource` (`"on_device"` / `"in_cloud"`), not a Nano version number. Rebrief displays honest execution-source telemetry without inventing a fake "Nano 4" badge, and notes this naming discrepancy for organizer clarity. (Note: when Chrome is spawned inside a restricted Windows CLI/agent sandbox job object rather than launched interactively from the desktop, Windows blocks Chrome's nested `OnDeviceModelService` GPU sandbox utility; Rebrief detects the resulting `InvalidStateError` and fails closed with zero cloud fallback.)

---

## 5. Judge Testing Instructions (Free Access Through Dec 17, 2026, 03:00 PKT)

1. **Open Hosted URL (or Run Locally via `npm ci && npm run dev`)** in **Desktop Google Chrome v139+**.
2. **(Optional — Enable On-Device Chrome AI):** Ensure `chrome://flags/#prompt-api` / `#prompt-api-multimodal-input` is **Enabled**, open **Capability Gate & Diagnostics**, and click **Prepare local AI** -> **Run ONLY_ON_DEVICE Probe** to observe `ON_DEVICE`. *(Even without local Chrome flags enabled, 100% of manual workspace review, conflict inspection, invalidation, and Markdown/JSON export works immediately.)*
3. **Walk the Reproducible Sample Flow (< 90 seconds):**
   - Click **Load Synthetic Sample (A–D)** in the top bar (loads fictional *TrailBeacon* sources from `src/domain/sampleData.ts`; standalone `.md` files are also in [`sample-data/`](./sample-data/)).
   - On the **Proposed** tab, click **Compare Both Passages** on Source C's newer Android brainstorm to see it side-by-side against Source B's accepted Chrome decision.
   - Click **Prepare Handoff & Export** -> **Review Outgoing Cloud Packet** to inspect the exact outgoing payload (confirming Source D's `PRIVATE_SENTINEL_UNSELECTED_9941_DO_NOT_TRANSMIT` is absent), click **Approve Exact Outgoing Packet**, and run **Generate Cloud Continuation (`ONLY_IN_CLOUD`)** -> **Create Handoff Snapshot**.
   - Return to **Review Workspace**, click **Replace** on Source B -> **Load Synthetic Sample Rev 2** -> **Save**. Observe the **3 items require Change Review** alert and verify Snapshot #1 immediately displays **NEEDS REVIEW — STALE**.
   - Reaffirm/revise the 3 items, create Snapshot #2, and click **Export .md** and **Export .json Manifest**.

---

## 6. Final Contest Compliance Checklist

- [x] **Submission Deadline Verified:** Before December 1, 2026, 03:00 Asia/Karachi (November 30, 2026, 14:00 PST).
- [x] **Target Platform:** Desktop Chrome Web Application (with optional PWA manifest & offline shell Service Worker).
- [x] **Runtime Firebase AI Logic Integration:** Uses `firebase@13.4.0` (`firebase/ai` `getAI`, `getGenerativeModel`, `GoogleAIBackend`, `InferenceMode.ONLY_ON_DEVICE`, `InferenceMode.ONLY_IN_CLOUD`, `Schema`, `initializeDeviceModel`).
- [x] **Firebase App Check Enforced:** Uses `firebase/app-check` (`initializeAppCheck`, `ReCaptchaEnterpriseProvider`), debug tokens strictly excluded from production builds and source control.
- [x] **English Support:** Full UI, sample dataset, documentation, and `< 3 min` YouTube demo script (`DEMO_SCRIPT.md`) in English.
- [x] **Open-Source License:** Apache-2.0 (`LICENSE`) and third-party attributions (`NOTICE`) in repository root.
- [x] **Truthful Contest Work Disclosure:** 100% original implementation built during the contest window; real vs. mocked tests explicitly separated.
- [x] **Free Judge Access Window:** Static Firebase Hosting + free-tier Gemini Developer API (`gemini-4-hydrogen`, billing not required) remain free of charge for judges through December 17, 2026, 03:00 PKT.
