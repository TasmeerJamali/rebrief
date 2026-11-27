# Rebrief — 165-Second Demo Video Script (`<= 175s` Budget)

- **Target Duration:** 2 minutes 45 seconds (`165s`, safely under the 175-second script budget and the 3-minute Devpost limit)
- **Language:** English (with YouTube English captions enabled)
- **Target Platform Shown:** Desktop Google Chrome (v139+ / verified on Chrome 158, Windows 11, NVIDIA GeForce RTX 5060)
- **Honesty & Disclosure Rules:**
  - Explicitly state that **TrailBeacon Field Log** is **synthetic sample data** (fictional project, zero personal or employer data).
  - Never simulate or mock model execution in the recording: show real `ONLY_ON_DEVICE` (`on_device`) and real `ONLY_IN_CLOUD` (`in_cloud`) observations from Firebase AI Logic (`firebase@13.4.0`) with App Check enforced.
  - Clearly distinguish human confirmations (`Confirm Current`, `Reaffirm & Link`) from AI candidate extraction.

---

## Pre-Recording Checklist (2 Minutes Before Pressing Record)

1. Confirm `.env.local` has your authorized personal Firebase Web App configuration + App Check (`VITE_FIREBASE_RECAPTCHA_ENTERPRISE_SITE_KEY`, or registered `VITE_FIREBASE_APPCHECK_DEBUG_TOKEN` during local `npm run dev` recording).
2. Confirm Chrome has `chrome://flags/#prompt-api-for-gemini-nano-multimodal-input` set to **Enabled** and local weights prepared in **Capability Gate & Diagnostics** (`Local AI Ready`).
3. Start Rebrief cleanly (`npm run dev` or hosted Firebase Hosting URL) with an empty workspace view so the audience sees the full workflow from start to export.

---

## Timed Shot-by-Shot Script (`0:00` – `2:45`)

### 1. Problem & Hybrid Premise (`0:00` – `0:22` · 22s)
- **On Screen:** Rebrief welcome screen (`Start a Handoff Review Workspace`), showing header badges **`Local AI Ready`** and **`Online`**.
- **Action:** Click **Capability Gate & Diagnostics** briefly (`2s`), highlight **`Detected Browser: Chrome Desktop`**, **`Local Model Availability: AVAILABLE`**, and **`App Check Provider: Configured`**.
- **Narration:**
  > "When you return to unfinished engineering work or switch AI coding assistants, your project history is full of old chats, reversed plans, and untested claims. Dumping raw notes into a new chat leaks private scratchpads and lets newer brainstorms silently overwrite approved decisions. **Rebrief** lets you review what changed before your next AI session—using **Firebase AI Logic** on-device and in the cloud."

### 2. Synthetic Sample Load & Real Prepared On-Device Extraction (`0:22` – `0:52` · 30s)
- **On Screen:** Click **Load Sample Sources Only** (or **Load Synthetic Sample (A–D)**), pointing out the blue **`SYNTHETIC SAMPLE DATA (Fictional Project)`** disclosure badge and the **`4 / 5 active · max 20,000 chars each`** budget indicator.
- **Action:** On **Source C — Newer Brainstorm** (or **Source B**), click **`Extract Local`**. Show the chunk progress indicator and the green status banner: **`Observed ON_DEVICE (on_device): extracted proposed candidate(s)`**.
- **Narration:**
  > "All material shown here is clearly labeled synthetic sample data for a fictional app called TrailBeacon. Raw notes stay in local IndexedDB and are analyzed strictly with Firebase AI Logic `ONLY_ON_DEVICE`—never `PREFER_ON_DEVICE`, which could silently fall back to the cloud. Every extracted item starts as an unconfirmed proposal with its verbatim source quote verified against the stored revision."

### 3. Approved Decision vs. Newer Brainstorm & Explicit Task Status (`0:52` – `1:22` · 30s)
- **On Screen:** Switch to the **Decision Ledger** (`Active` tab).
- **Action:**
  1. Click **`Compare Both Passages`** on Source C's proposed brainstorm (*"Possibly return to Android first next week"*).
  2. Show the split **Conflict Evidence Comparison** in the right drawer: **Source B (`2026-11-18`, `ACCEPTED`)** prioritizing the desktop Chrome web app vs. **Source C (`2026-11-24`, `PROPOSED`)** hallway brainstorm.
  3. Scroll briefly to Source D's task card showing **`Reported Complete (Pasted Log / Claim Only — Unverified)`** and **`Open`**.
- **Narration:**
  > "Notice that newest timestamp does not win. Source B's human-confirmed decision to build a desktop Chrome web app stays active, while Source C's newer Android brainstorm stays proposed—with both exact passages side by side. And in Source D, a pasted Vite build log only marks the export UI *reported* built; AI cannot mark end-to-end or offline tests user-confirmed complete."

### 4. Exact Outgoing Packet Review & Real `ONLY_IN_CLOUD` Proposal (`1:22` – `1:57` · 35s)
- **On Screen:** Click **Prepare Handoff & Export** -> **Review Outgoing Cloud Packet**.
- **Action:**
  1. Scroll the **Exact Outgoing Model-Input Payload** preview. Point out that Source D's unselected private sentinel (`PRIVATE_SENTINEL_UNSELECTED_9941_DO_NOT_TRANSMIT`) is completely absent.
  2. Click **`Approve Exact Outgoing Packet`** to bind the immutable `ApprovalPacket` SHA-256 hash.
  3. Click **`Generate Cloud Continuation (ONLY_IN_CLOUD)`**.
  4. Show the returned **Advisory Cloud Continuation Proposal** card with **`Observed: IN_CLOUD (gemini-4-hydrogen)`** and validated record ID citations, then click **`Create Handoff Snapshot`** (`CURRENT SNAPSHOT`).
- **Narration:**
  > "For cross-record synthesis, we use cloud reasoning—but only across accepted, selected excerpts. Before anything leaves the browser, Rebrief shows the exact model-input payload so we can redact titles or quotes, and binds approval to an immutable SHA-256 packet hash. Unselected private notes never enter this packet. Running Firebase AI Logic `ONLY_IN_CLOUD` with App Check enforced returns a separately labeled continuation proposal that cites only allowed record IDs and never edits our accepted ledger."

### 5. Source Replacement, Stale Handoff Invalidation, Resolution & Local Export (`1:57` – `2:45` · 48s)
- **On Screen:** Return to **Review Workspace**.
- **Action:**
  1. On **Source B**, click **`Replace`**, click **`Load Synthetic Sample Rev 2 (Scoped Internal Demo Target)`**, and click **`Save New Revision & Flag Dependents`**.
  2. Show the amber **`3 items require Change Review`** banner, then click **Prepare Handoff & Export** briefly to show Snapshot #1 immediately flipped to **`NEEDS REVIEW — STALE`**.
  3. Return to **`Review Changes (3)`**: click **`Reaffirm & Link to Rev #2`** on the two unchanged Chrome/privacy items, then click **`Revise & Relink`** on the rollout target item, update it to the single-station internal demo scope, and click **`Save & Confirm`**.
  4. Click **Prepare Handoff & Export** -> **`Create Handoff Snapshot`** (`CURRENT SNAPSHOT`) -> **`Export .md`** and **`Export .json Manifest`**.
- **Narration:**
  > "Now watch what happens when requirements change. Replacing Source B with Revision 2 keeps its logical source ID, hashes the new revision, marks dependent records as *Needs Review*, and immediately invalidates our prior handoff so a stale snapshot never masquerades as current. Unchanged passages can be reaffirmed to Revision 2 in one click, while the changed rollout target is explicitly revised and confirmed by the project owner. Finally, we generate a fresh snapshot and export local Markdown and JSON manifests—ready to paste into our next coding session, even offline."
