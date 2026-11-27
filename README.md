# Rebrief

**Review what changed before your next AI session.**

Rebrief is a privacy-first desktop Chrome web application (with offline-capable PWA shell) built for the **Firebase #BuildHybridAI 2026 Hackathon**. It helps developers and project owners returning to unfinished work—or switching coding assistants—turn messy prior chats, architecture revisions, and progress notes into a short, inspectable session handoff without letting newer brainstorms silently overwrite confirmed decisions or leaking raw private scratchpads to the cloud.

---

## Why Hybrid AI Matters Here (Not Just Fallback)

Most hybrid AI demos use `PREFER_ON_DEVICE` as a latency optimization that silently falls back to the cloud whenever the local model is busy or unavailable. **For raw developer transcripts and scratch notes, silent cloud fallback is a privacy bug.**

Rebrief uses **Firebase AI Logic (`firebase@13.4.0`)** with an intentional, per-feature architectural split:

1. **Private Raw Source Extraction (`InferenceMode.ONLY_ON_DEVICE`):**
   - Original pasted notes and UTF-8 `.txt`/`.md` files are stored locally in **IndexedDB** and analyzed strictly on-device via Chrome's built-in **Prompt API (Gemini Nano)** through Firebase AI Logic (`getGenerativeModel(ai, { mode: InferenceMode.ONLY_ON_DEVICE, onDeviceParams: { promptOptions: { responseConstraint } } })`).
   - Raw source text **never** uses `PREFER_ON_DEVICE` and **never** falls back to the cloud. If local AI is unavailable on a browser/device, Rebrief fails closed to manual evidence selection and local export.
   - AI candidates always enter the ledger as **`proposed`**—never accepted truth—and their verbatim quotations are deterministically verified against the immutable `SourceRevision` (`exact_unique`, `exact_ambiguous`, or `unverified`).
2. **Explicitly Approved Continuation Synthesis (`InferenceMode.ONLY_IN_CLOUD`):**
   - Cross-record continuation planning uses stronger cloud reasoning (`gemini-4-hydrogen` via Firebase AI Logic `GoogleAIBackend` + **Firebase App Check**).
   - Before any cloud call, Rebrief displays the **exact outgoing model-input prompt** (instructions, goal, selected statements, source titles, and quotations), lets the user edit or redact any field, runs an assistive (non-automatic) pattern check for emails/keys/internal URLs, and binds user consent to a deep-frozen **`ApprovalPacket`** with a verified SHA-256 hash.
   - `cloudSynthesizer.ts` accepts **only** `ApprovalPacket` and has zero imports from IndexedDB or `Source`/`SourceRevision` storage—making transmission of unselected sources (such as Source D's private test sentinel) architecturally impossible.
   - Editing a single character of outgoing content invalidates `ApprovalPacket` approval. Cloud structured output (`responseMimeType: "application/json"`, `responseSchema`) is independently validated to reject invented or foreign record IDs, and remains a separately labeled **Advisory Continuation Proposal** that never mutates the accepted ledger.

---

## Core Product Guarantees

- **Change Review & Conservative Invalidation:** Replacing or deleting a source preserves its logical `source.id`, creates an immutable `SourceRevision` with a SHA-256 `contentHash`, marks dependent records as **`Needs Review`**, and immediately flips dependent `HandoffSnapshot`s to **`NEEDS REVIEW — STALE`**. A stale handoff never displays a current status. Unchanged passages can be reaffirmed and relinked to the new revision in one click.
- **Newest Timestamp Never Wins:** A newer tentative brainstorm (`Source C`) remains `Proposed` with a side-by-side passage comparison against a prior human-confirmed decision (`Source B`) until a human explicitly supersedes the prior record (preserving full history).
- **Explicit Task Completion Discipline:** Record acceptance is separate from task completion (`open`, `reported_complete`, `user_confirmed_complete`). Pasted compiler logs or AI claims cannot mark a task `user_confirmed_complete`.
- **Offline Shell & Local Export:** A minimal Service Worker (`public/sw.js`) caches only same-origin static shell assets (never inference endpoints or App Check tokens). Saved IndexedDB workspaces, manual review, prepared on-device extraction, and Markdown (`.md`) + JSON Manifest (`.json`) exports work completely offline.

---

## Supported Browser, Hardware & Input Budget

### Browser & Device Requirements (On-Device AI)
- **Browser:** Desktop **Google Chrome v139+** (verified on **Chrome `158.0.8127.38`** on Windows 11).
- **Hardware (per Chrome Prompt API spec):** Windows 10/11, macOS 13+, Linux, or Chromebook Plus; `>= 22 GB` free storage on the Chrome profile volume; GPU with `> 4 GB` VRAM (verified on **NVIDIA GeForce RTX 5060, ~8 GB VRAM**) or CPU with `>= 16 GB` RAM and `>= 4` cores.
- **Chrome Setup for Local Prompt API:**
  1. Open `chrome://flags/#prompt-api` and `chrome://flags/#prompt-api-multimodal-input` in Chrome 158 (note: older Firebase docs still cite `#prompt-api-for-gemini-nano-multimodal-input`) and set to **Enabled**, then relaunch Chrome interactively from your normal Windows desktop (not as a child process of a sandboxed CLI/agent runner, which blocks Chrome's nested `OnDeviceModelService` GPU sandbox).
  2. In Rebrief, open **Capability Gate & Diagnostics** and click **Prepare local AI** (satisfies Chrome's user-activation requirement and invokes `model.initializeDeviceModel()`).
- **Gemini Nano Generation Transparency Note:** Devpost contest materials name *Gemini Nano 4* for Web/Android, whereas Firebase Web hybrid docs name Chrome's *Prompt API (Gemini Nano)*. On November 28, 2026, triggering a live `0% -> 100%` model download in Chrome `158.0.8127.38` installed `OptGuideOnDeviceModel/2025.8.21.1028` (`BaseModelSpec.name: "v3Nano"`, version `2025.08.14.1358`), while `chrome://on-device-internals` separately listed `gemma4_component` (`2026.11.3.1140`) under an internal `prompt_api_gemma4` use case. Web pages have no standard API to query Nano generation—`result.response.inferenceSource` proves execution location (`"on_device"` vs `"in_cloud"`), not model generation. Rebrief never fabricates a "Nano 4" version badge and records this compliance observation transparently.

### Visible Input & Request Budgets
- **Workspace Import Ceiling:** Up to **5 active sources** per workspace, **at most 20,000 UTF-8 characters each** (`.txt`, `.md`, or pasted text). Oversized inputs, binary/non-UTF-8 files, and unsupported formats (e.g. `.pdf`) are rejected clearly rather than silently truncated.
- **Per-Request On-Device Chunk Limit:** Default **3,000 characters** per single-turn request (configurable `600`–`5,000` chars in Diagnostics). Characters are not tokens; Chrome's on-device context limit is `9,216` tokens including system instructions, JSON `responseConstraint` schema, input, and output.

---

## Quick Start & Reproducible Setup

### 1. Install Pinned Dependencies
```bash
npm ci
```
*(Dependencies are pinned to exact versions in `package.json` and `package-lock.json`, including `firebase@13.4.0`, `react@19.3.1`, `vite@8.4.0`, `vitest@5.1.2`, and `@playwright/test@1.65.1`.)*

### 2. Configure Firebase AI Logic & App Check (`.env.local`)
Copy `.env.example` to `.env.local` (git-ignored):
```bash
cp .env.example .env.local
```
Populate your Firebase Web App and App Check values:
- `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`
- `VITE_FIREBASE_RECAPTCHA_ENTERPRISE_SITE_KEY`: Score-based Web key created in Google Cloud Fraud Defense / reCAPTCHA Enterprise and registered under **Firebase Console -> Security -> App Check -> Apps** (never add `localhost` to a production reCAPTCHA key).
- `VITE_FIREBASE_CLOUD_MODEL`: Defaults to `gemini-4-hydrogen` (avoids `gemini-2.5-*` models deprecating December 1, 2026).
- **Localhost Development with Enforced App Check:** Set `VITE_FIREBASE_APPCHECK_DEBUG_TOKEN=true` in `.env.local` (gated strictly behind `import.meta.env.DEV` so debug tokens are dead-code-eliminated from production builds), copy the printed debug UUID from Chrome DevTools Console into **Firebase Console -> App Check -> Manage debug tokens**, and reload.

> **Note for Judges Evaluating Locally Without `.env.local`:** Rebrief boots cleanly without `.env.local`. Local IndexedDB workspaces, the synthetic TrailBeacon sample dataset (`sample-data/`), prepared `ONLY_ON_DEVICE` extraction in Chrome, change review, and local `.md`/`.json` exports work immediately; `ONLY_IN_CLOUD` fails closed with an explicit configuration notice (or accepts a tab-scoped session config on the Capability Gate screen).

### 3. Run Development Server or Production Preview
```bash
npm run dev       # Starts Vite on http://127.0.0.1:5179
npm run build     # Runs tsc --noEmit && vite build
npm run preview   # Serves production bundle + Service Worker on http://127.0.0.1:4179
```

### 4. Deploy to Firebase Hosting
```bash
cp .firebaserc.example .firebaserc   # Set your authorized personal Firebase project ID
npm run build
npx firebase-tools deploy --only hosting
```

---

## Verification & Test Results (Real vs. Mocked Evidence)

Run all verification suites locally:
```bash
npm run typecheck   # Strict TypeScript check (0 errors)
npm test            # Vitest unit & domain promise suite
npm run test:e2e    # Real desktop Chrome 158 Playwright E2E journey + offline reload
npm run probe:chrome # Gate 1 Chrome 158 hardware/Prompt API diagnostic probe
```

| Verification Layer | Execution Type | What Is Proven |
| --- | --- | --- |
| `tests/unit/domain-promise.test.ts` | Deterministic unit + `fake-indexeddb` + mocked runners for error paths | Approved decision vs newer brainstorm; conservative invalidation on source replace/delete; exact/ambiguous/invented quote verification; foreign cloud ID rejection; AI cannot mark tasks `user_confirmed_complete`; private sentinel `PRIVATE_SENTINEL_UNSELECTED_9941_DO_NOT_TRANSMIT` absent from outgoing packet; packet edit invalidates approval; mid-flight source change marks cloud proposal `needs_review`; input budget & chunking bounds. |
| `tests/unit/hybrid-ai-and-appcheck.test.ts` | Mocked error-path & retry-isolation unit tests | Missing Firebase/App Check config fails closed (no empty-string fallbacks); `403 PERMISSION_DENIED` classified as `APP_CHECK_FAILED`; transient `429` retries strictly within `ONLY_IN_CLOUD`; malformed JSON retries strictly within `ONLY_ON_DEVICE`; mid-request source replacement aborts stale candidate insertion. |
| `tests/unit/storage-and-xss.test.tsx` | `fake-indexeddb` + React Testing Library | Adversarial prompt-injection strings and `<img onerror>` / `<script>` payloads survive IndexedDB round-trip and render strictly as inert text. |
| `tests/e2e/rebrief-journey.spec.ts` | **Real Desktop Google Chrome `158.0.8127.38`** against production Vite build | Full user journey (Synthetic Sample A–D -> Conflict split comparison -> Evidence highlight -> Outgoing packet sentinel check & edit invalidation -> Handoff #1 -> Replace Source B with Rev #2 -> Stale snapshot exposure -> Reaffirm & revise -> Export `.md`/`.json` -> Service Worker offline reload -> Oversized & XSS browser checks). |
| `scripts/probe-chrome-hybrid.mjs` | **Real Desktop Chrome `158.0.8127.38` + RTX 5060** | Hardware, Prompt API global, local model availability, `ONLY_ON_DEVICE` online/offline execution, and `ONLY_IN_CLOUD` fail-closed verification recorded in `evidence/gate1-chrome-observation.json`. |

---

## Known Limitations (v0.1 Scope)

- Supports UTF-8 pasted text, `.txt`, and `.md` files only (up to 5 active sources × 20,000 characters). PDF/OCR, audio, browser scraping, MCP, inbox sync, vector databases, user accounts, and multi-user sync are intentionally out of scope.
- Exported Markdown and JSON manifests are static local files: copies already pasted into external coding assistants do not auto-update when sources change, and unimported external edits remain unknown.
- Cold-start offline AI is not possible before Chrome completes its initial local Gemini Nano model download (`Prepare local AI`).

---

## License

Licensed under the **Apache License, Version 2.0** ([LICENSE](./LICENSE)). Third-party attribution notices are documented in [NOTICE](./NOTICE).
