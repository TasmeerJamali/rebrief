# Evidence

What was actually observed, when, and on what. Real runs and synthetic tests are kept apart on
purpose. Nothing here is a claim about a run that did not happen.

Last updated: November 28, 2026.

## 1. Real runs: on-device reading in desktop Chrome

Observed on November 28, 2026 on the author's own machine and Chrome profile.

| Fact | Value | How it was read |
| --- | --- | --- |
| Browser | Google Chrome 158.0.8127.38, Windows 11, desktop | `navigator.userAgentData` in the page |
| Built-in model state | `LanguageModel.availability()` returned `available` | Called in the page |
| Model files on disk | Chrome component `OptGuideOnDeviceModel/2025.8.8.1141`, about 4.3 GB | Folder in the Chrome profile |
| `chrome://flags` | No flags enabled, so "Gemma 4 for Built-in AI" was **off** | `enabled_labs_experiments` in Chrome's `Local State` |
| App build | Production build (`npm run build`) served by `npm run preview` on `127.0.0.1:4179` | Service worker cache name matches the build |

The app was driven through its own buttons from a browser extension. Each row is one run of
**Suggest items on this device** over the four fictional sample notes, unless it says otherwise.

| Time (UTC) | Commit | Result reported by the app | Requests the browser made during the run |
| --- | --- | --- | --- |
| 13:31:07 | `ccb5b27` | Processed on this device. 14 suggestions, 0 rejected by validation | 0 |
| 13:41:59 | `9740473` | Processed on this device. 12 suggestions, 2 rejected. 35.8 s | 0 |
| 13:43:02 | `9740473` | Diagnostics test: processed on this device in 1130 ms, SDK `inferenceSource: "on_device"` | 0 to cloud model endpoints |
| 13:48:23 | `1970b1f` | Processed on this device. 12 suggestions. 36.7 s. Private marker absent from every suggestion | 0 |
| 13:50:48 | `e792130` | Processed on this device. 11 suggestions, 3 rejected. 21.0 s | 0 |
| 13:52:11 | `e792130` | **App server stopped first.** Page reloaded from the service worker cache, then one note was read again on the device: completed, nothing new to add | 0 |
| 13:53 | `e792130` | Diagnostics test with the app server still stopped: processed on this device in 1404 ms | 0 to cloud model endpoints |

In every run all suggestions arrived as "Suggested": Needs review N, Current 0, History 0.
Nothing was confirmed by the app.

Earlier the same day (12:31 to 12:32 UTC, development server) four runs reported `on_device` with
0 cloud requests and took 27.9 s (first run after loading the model), 9.8 s, 5.3 s and 9.1 s.

The last run in this earlier local series was on commit `e792130`. The immediately following
commits changed how the cloud configuration is read, a build guard, one diagnostics log line and
the documents, without changing the on-device path. Those commits were not exercised by this
local series. A later real run on the hosted release is recorded separately in section 4.

The exact numbers are in [`real-chrome/observations-2026-11-28.json`](./real-chrome/observations-2026-11-28.json).
Two screenshots from the real run are in [`real-chrome/`](./real-chrome/).

### What these runs changed in the code

The real model's mistakes on the sample notes led to plain text rules that now run after the
model answers (see `src/domain/evidence.ts`):

- a "question" must quote a passage that asks something or marks it as open;
- a quoted passage that ends in a question mark is filed as a question;
- "reported complete" is kept only when the quoted words report completion;
- a bare "it exists" or "it is finished" sentence is filed as a task that is reported complete,
  never as a decision;
- no suggestion is built on a passage the notes label as private.

These rules were tightened again after the local series above (negated sentences such as "is not
finished" are no longer read as completion, and a suggestion that repeats private wording while
quoting something else is not offered). Those particular cases are covered by unit tests; the
later hosted Source A smoke test does not establish their behavior on every real model response.

### What these runs do not show

- **Which model generation ran.** The flag "Gemma 4 for Built-in AI" was off, so these runs used
  the model Chrome already had installed. The SDK reports where a response was produced, not
  which model produced it. Chrome shows the model at `chrome://on-device-internals`.
- **A run with the network fully off.** In the 13:52 run only the app's own server was stopped;
  the machine stayed online. The network-off case is covered by a browser test with a synthetic
  model (section 2), not by a real model run.
- **Anything about the cloud path.** No Firebase project was configured during this earlier
  local series, so it did not exercise a Google cloud model or App Check. See section 4 for the
  later hosted checks.
- **A hosted copy.** This local series preceded deployment. See section 4.

## 2. Synthetic tests

Run with `npm test`, `npm run test:e2e` and `npm run check:bundle`. Counts are from the last full
run on the final commit of the branch (see the pull request).

| Suite | What is real | What is replaced by a stand-in |
| --- | --- | --- |
| Unit tests (Vitest, jsdom) | The app's own logic, storage on an in-memory IndexedDB, and the real Firebase AI Logic SDK build that ships | Chrome's `LanguageModel` and `fetch`. No model, no Google server. |
| Browser tests 01, 02, 05, 06, 07 | Production build in Chrome, real service worker, real downloads, real offline mode, two tabs | Nothing. No model is involved. |
| Browser test 03 | Production build, real Firebase AI Logic SDK in `ONLY_ON_DEVICE` mode, real offline mode | Chrome's `LanguageModel` is a scripted stand-in. |
| Browser test 04 | Production build, real Firebase SDK (App Check, then AI Logic in `ONLY_IN_CLOUD` mode) | reCAPTCHA, the App Check token exchange and the Gemini endpoint are answered by the test. Every other outbound request is blocked. |
| Bundle check | A real production build with a marker debug token in the environment | Nothing. It fails if the marker is in the output. |

The synthetic tests show how the app treats what a model returns and what it would transmit.
They are not evidence that a real model ran.

A mutation check was also done on November 28, 2026: safety rules were broken on purpose, one
at a time, to see whether a test notices. In the first pass 12 of 17 breakages were caught. Of the
5 that were not, 4 were rules that are guarded twice (breaking both guards together is caught) and
1 was a real gap: nothing noticed when a response with an unexpected inference source was let
through. A test file was added for it. A second pass of 10 breakages, including those five in
their stronger form, was caught in full.

An independent review of the whole branch was run on November 28, 2026 by a separate reviewer
that was given the code and the promises, not the author's conclusions. It reported 11 findings.
Ten were reproduced with a failing test and fixed, among them: a second tab with an older copy
could overwrite newer work, a held shortcut key confirmed several items, the approval was not
re-checked at the moment of transmitting, a failed save could leave part of itself behind, and
the request counter in diagnostics could report zero in a long session. One needed no change: it
concerned item text quoted in a message shown only on screen. A further suspicion from the same
review, that note text could add headings to exported Markdown, was confirmed and fixed.

## 3. Screenshots

- [`screenshots/before/`](./screenshots/before/): the first version (commit `0e44da1`) at 1440x900,
  1024x768 and 390x844.
- [`screenshots/after/`](./screenshots/after/): this version, 24 states each at 1440x900,
  1366x768, 1024x768 and 390x844. Captured by `npm run screenshots` in an automated Chrome that
  has no on-device model, so they show the manual path and the pre-written sample review. The
  capture reported no sideways overflow in any state.
- [`real-chrome/`](./real-chrome/): two screenshots from the real on-device run above, plus the
  hosted hybrid diagnostics screenshot described below.

## 4. Hosted release observations: November 28, 2026

The release was deployed to <https://rebrief-c581d.web.app> from commit
`1ca33ee283160836bad551d43caae5396af34dab` at approximately 16:24 UTC. Deployment ran in
authorized Google Cloud Shell with Node 26.13.0 and Firebase CLI 15.34.2. The production build
passed; `check:bundle` checked 14 files and found no debug-token marker.

A CSP-only update, commit `d2e4abbfabc019122e0ea02e5f1cb5a5cc0e1de8`, was deployed at
approximately 16:33:47 UTC with the JavaScript build unchanged from `1ca33ee`. A public `curl`
HEAD check at approximately 16:34 UTC confirmed an enforced `Content-Security-Policy` response
header. The hosted app was then reloaded with `?release=d2e4abb` for the final diagnostics.

The app was then operated through its own controls in the author's desktop Chrome using the
connected browser extension. No model, reCAPTCHA or App Check response was mocked. The project
was observed on the Spark plan at $0, with reCAPTCHA Enterprise registered for
`rebrief-c581d.web.app` and `rebrief-c581d.firebaseapp.com`. Firebase AI Logic showed Basic
enforcement enabled and replay protection off.

| Approximate time (UTC) | Operation | Observed result |
| --- | --- | --- |
| After deployment | Hosted **Check App Check now** | App Check issued a token on the production origin. No token value is recorded here. |
| 16:26 | **Settings > Diagnostics > Test cloud AI** | Real `gemini-4-hydrogen` response in 17,009 ms; SDK `inferenceSource: "in_cloud"`. The fixed fictional request returned a next step and referenced IDs. |
| Between 16:26 and 16:29 | Sample Source A, 451 characters, **Suggest items on this device** | The `ONLY_ON_DEVICE` path produced four suggestions and rejected one candidate. The app counter reported zero cloud-model endpoint requests. None of the suggestions were confirmed until explicit UI actions confirmed two unfinished tasks. |
| 16:29 | **Handoff > Suggest next steps**, select two fictional tasks, approve, send | The full 1,651-character outgoing preview was inspected. Supporting quotations and source titles were included; unselected raw notes B, C and D were absent from that preview. The real cloud response contained two suggested next steps and two risks, citing the two selected records. |
| After that response | Inspect the review state | Two confirmed tasks remained open and two other suggestions remained unreviewed. The cloud response did not confirm or complete them. |
| 16:31 | **Save handoff**, then inspect after the later reload | The saved handoff persisted with two confirmed open tasks and the cloud suggestions. |
| 16:36 | Local diagnostic after enforced CSP was deployed | Real SDK `inferenceSource: "on_device"` in 16,551 ms. The machine was online. App instrumentation reported zero cloud-model endpoint requests. |
| 16:37 | Cloud diagnostic after enforced CSP was deployed | Real `gemini-4-hydrogen` response in 4,919 ms; SDK `inferenceSource: "in_cloud"`, with an App Check token. |

The first hosted runs used a report-only Content-Security-Policy. The final local and cloud
diagnostics above ran after enforcement was deployed and the response header was checked. No CSP
violation appeared in the captured console entries; the only captured warning concerned App
Check automatic token refresh. The final diagnostic display is retained in
[`hosted-hybrid-diagnostics-2026-11-28.jpg`](./real-chrome/hosted-hybrid-diagnostics-2026-11-28.jpg).

The hosted **Markdown download** was clicked, but the browser tool's download event timed out.
That did not establish whether a file was saved. **Copy handoff** completion was also not
independently verified. Saving and reloading the handoff succeeded; these hosted download and
copy checks remain inconclusive. The baseline automated browser suite covers exports separately.

**Evidence limits:** No request-body trace or network capture was retained for these hosted
runs. The outgoing-content observation describes the visible pre-send preview, not an
independent capture of the transmitted body. The zero cloud-model request counts are the app's
instrumentation, not an independently retained network trace, and no zero-network claim is made.
The Gemma 4 flag was not checked in this hosted session; it had been off in the earlier local
series. Browser automation policy blocked `chrome://flags`; no workaround was attempted, and
checking or enabling the flag requires a manual browser step. The exact on-device model
generation, a real run with the machine's network fully off, and the public demo video remain
unverified or unfinished.

The structured observation record is
[`real-chrome/hosted-observations-2026-11-28.json`](./real-chrome/hosted-observations-2026-11-28.json).
It preserves what was known during that observation window. Release pull request
[#2](https://github.com/TasmeerJamali/rebrief/pull/2) subsequently merged into `main` at
`604b8373d3907d8127180100f4e7b2d8549cc15a`, with runtime files matching the deployed `d2e4abb`
release. The Devpost entry remains a draft.

Earlier release verification independently passed 135/135 unit tests, the production build and
the bundle check. The disclosure-only update also passed typechecking and 11/11 existing app UI
tests. Those are separate checks, not fresh full-suite runs performed during the hosted journey.

## 5. Follow-up after the author's Chrome setting change: November 28, 2026

After being asked to enable **Gemma 4 for Built-in AI** and relaunch Chrome, the author replied
"done". This records the author's report, not an independent inspection of the flag or the exact
model generation. The browser policy still prevents automated inspection of `chrome://flags`.

On returning to the hosted app, **Settings > This device** required a fresh model download.
**Prepare on-device AI** was clicked, and the visible progress advanced from 0% through 90%.
Preparation subsequently finished: the app explicitly displayed **"The on-device model is
ready. Nothing has been analyzed yet."** and **Ready**, with the recent-runs display showing
22:30 PKT (approximately 17:30 UTC). The earlier local successes remain recorded as earlier
runs, not evidence of the newly selected model's generation.

While preparation continued, a second tab on the hosted origin ran the fixed synthetic
**Test cloud AI** diagnostic. At approximately 22:18 PKT (17:18 UTC), it reported a successful
real `gemini-4-hydrogen` response in **63,252 ms**, SDK `inferenceSource: "in_cloud"`, and App
Check. The response contained the diagnostic `nextStep` and referenced IDs. No project content,
token value or network request body is recorded here.

After preparation completed, **Test on-device AI** succeeded in **1,835 ms** with SDK
`inferenceSource: "on_device"`. It returned the fixed synthetic test's JSON decision and
quotation. The diagnostic recorded **Network at start: online** and the app's counter reported
zero cloud-model endpoint requests. This was a genuine local model response, not a stand-in,
but the counter is app instrumentation rather than an independent retained network trace.
Neither the observed Ready state nor the SDK inference source identifies the model generation.
The actual viewport showing this local result alongside the 63,252 ms cloud result is retained
in [`post-flag-hybrid-diagnostics-2026-11-28.jpg`](./real-chrome/post-flag-hybrid-diagnostics-2026-11-28.jpg).

At approximately 22:33 PKT (17:33 UTC), **Project menu > Try sample project** created a fresh
fictional project while preserving the earlier saved project. **Review > Suggest items on this
device** then completed over all four notes while the machine was online:

| Source | Suggestions | Parts | Candidates automatically rejected | App-reported cloud-model requests |
| --- | --- | --- | --- | --- |
| A | 3 | 1 | 0 | 0 |
| B | 4 | 1 | 0 | 0 |
| C | 2 | 1 | 0 | 0 |
| D | 2 | 1 | 0 | 0 |
| **Total** | **11** | **4** | **0** | **0** |

All 11 results initially remained suggestions, with **zero confirmed**. No exact total duration
was observed. The request counts came from the app's recent-runs instrumentation, not an
independent network trace.

One Source B task read **"None specified for immediate action in the notes."** and cited **"No
specific task was noted for immediate action."** The cited sentence was absent from the source,
and the UI prominently displayed **Quote not found**. **Confirm remained enabled.** The app
did not automatically reject this candidate; the operator explicitly chose **Reject**, leaving
**10 to review and zero confirmed**. No claim is made that the remaining ten suggestions were
correct. The screenshot before that manual rejection is retained in
[`post-flag-unverified-quotation-2026-11-28.jpg`](./real-chrome/post-flag-unverified-quotation-2026-11-28.jpg).
This observation shows an invented quotation being exposed for human review, not a system that
automatically prevents every unsupported confirmation.

A separate **Copy handoff** attempt displayed **Copied** in the app. An independent paste check
could not read the content because the browser automation tool's virtual clipboard contained
no data. The unsaved Add notes dialog used for that check was cancelled. This is a verification
limitation: it neither establishes an app copy failure nor independently verifies the copied
text. The earlier hosted download check also remains inconclusive.

The current `main` commit was independently checked as
`604b8373d3907d8127180100f4e7b2d8549cc15a`. The source, public assets, Firebase configuration and
package files match the deployed `d2e4abb` release; the merge added documentation and evidence,
not a different runtime build. No full test suite was rerun for these documentation updates.

The follow-up record is
[`post-flag-observations-2026-11-28.json`](./real-chrome/post-flag-observations-2026-11-28.json).
A real fully network-off model run, completed export verification, the public demo video, the
author's actual start date and eligibility declarations, and final Devpost submission remain
pending.
