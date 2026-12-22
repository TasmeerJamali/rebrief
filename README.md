# Rebrief

**[Try the two-site handoff checker](https://rebrief-planner-tj.netlify.app/)** · [Prototype guide and test commands](relay/README.md)

The new planner checks a decision from a previous session against a line you approve in a separate source window. It rechecks the approval before export. The original Firebase application and its build stay separate.

**Review what changed before your next AI session.**

You come back to a project after a week, or you move from one coding assistant to another. Your
notes say three different things about the same decision, and the newest one is a hallway idea.
If you paste all of it into a new chat, the newest note wins by accident and your private scratch
goes along for the ride.

Rebrief turns those notes into a short handoff you can trust, and makes you look at what changed
before you rely on it.

- It reads your notes with the model built into Chrome, on your device.
- Everything it finds is a suggestion until you confirm it, and each one shows the exact sentence
  it came from.
- When a note changes, the items that relied on it go back to review, and any saved handoff says
  it is stale.
- A cloud model can suggest next steps, but only from text you have read and approved, word for
  word: the items you pick and, unless you leave them out, the sentences they quote. Nothing else
  from your notes is sent.

Built for the Firebase #BuildHybridAI 2026 hackathon with Firebase AI Logic, Firebase App Check
and Firebase Hosting.

![Review after a source changed](evidence/screenshots/after/1440x900/17-changed-source-inspection.png)

## Where this stands (November 28, 2026)

| Part | State | Evidence |
| --- | --- | --- |
| Reading notes on the device through Firebase AI Logic (`ONLY_ON_DEVICE`) | Run for real in desktop Chrome on the author's machine, including the hosted release. After the author's Chrome setting change, a real diagnostic and a fresh four-note extraction completed. The extraction produced 11 suggestions; one invented quotation was visibly flagged and manually rejected. | [evidence/README.md](evidence/README.md), sections 1, 4 and 5 |
| Review, comparison, change review, handoff, Markdown and JSON export, offline reload | Built. Covered by unit tests and browser tests on the production build. | `npm test`, `npm run test:e2e` |
| Cloud suggestions through Firebase AI Logic (`ONLY_IN_CLOUD`) with App Check | Real hosted attestation, cloud diagnostics and an approved two-item continuation completed on November 28. A later real cloud diagnostic also succeeded. | [evidence/README.md](evidence/README.md), sections 4 and 5 |
| Hosted copy on Firebase Hosting | Deployed at [rebrief-c581d.web.app](https://rebrief-c581d.web.app), with the JavaScript build from `1ca33ee` and enforced Content-Security-Policy from `d2e4abb`. Real local and cloud diagnostics passed after enforcement. | [evidence/README.md](evidence/README.md), section 4 |
| Chrome flag "Gemma 4 for Built-in AI" | Off in the earlier local series. The author later reported enabling it and relaunching. Fresh model preparation completed, and a real local diagnostic then succeeded in 1,835 ms with SDK `on_device`. The SDK does not identify the model generation. | [evidence/README.md](evidence/README.md), sections 1 and 5 |

Release pull request [#2](https://github.com/TasmeerJamali/rebrief/pull/2) is merged into `main`
at `604b8373d3907d8127180100f4e7b2d8549cc15a`. Its runtime files match the deployed `d2e4abb`
release. The Devpost entry is still a draft; the video and final submission remain pending.

## The journey

1. **Add notes.** Paste a chat transcript, meeting notes or a decision record, or add a `.txt` or
   `.md` file. Up to 5 sources of 20,000 characters each. Longer text is rejected, never cut
   short.
2. **Review suggestions.** "Suggest items on this device" asks Chrome's built-in model for the
   decisions, constraints, tasks and open questions in each note. They land under
   **Needs review** as suggestions.
3. **Inspect the evidence.** Each item shows the passage it quotes, highlighted in the stored
   note, with a plain status: *Quote found*, *Quote appears more than once* or *Quote not found*.
   Confirm, edit, reject, or leave it unresolved.
4. **Compare and decide.** Put two items side by side, pick which one is current and what
   happens to the other. Nothing is preselected and looking changes nothing.
5. **Prepare the handoff.** A readable document: goal, confirmed decisions, constraints, open
   work, unresolved questions, superseded items, and the sources with their hashes. Copy it, or
   download Markdown or a JSON manifest.
6. **Optionally ask the cloud for next steps.** Pick confirmed items, read the exact text that
   will be sent, approve it, send it. The reply is shown apart as suggestions and changes nothing
   in your review.
7. **Change review.** Replace or delete a note later and every item that cited it returns to
   Needs review. The saved handoff is marked *Stale - needs review*, on screen and in anything you
   copy or download.

| | |
| --- | --- |
| ![Evidence for an item](evidence/screenshots/after/1440x900/05-evidence-inspection.png) | ![Comparing two items](evidence/screenshots/after/1440x900/07-comparison-decision-chosen.png) |
| ![The handoff document](evidence/screenshots/after/1440x900/10-handoff-current.png) | ![Approving what is sent](evidence/screenshots/after/1440x900/13-cloud-approval-selected.png) |

Suggestions from a real on-device run (Chrome 158, November 28, 2026):

![Suggestions from the real on-device model](evidence/real-chrome/01-review-after-real-on-device-run.jpg)

## Why the work is split between device and cloud

The split is the product, not a fallback.

| Job | Where it runs | Why there |
| --- | --- | --- |
| Reading raw notes and proposing items | On the device, Firebase AI Logic `InferenceMode.ONLY_ON_DEVICE` | Raw notes hold scratch, internal addresses and half-formed ideas. Nothing from them should leave unless you approved that exact sentence. It also works with no connection and costs nothing per request. |
| Suggesting next steps across confirmed items | In the cloud, Firebase AI Logic `InferenceMode.ONLY_IN_CLOUD`, with App Check | Planning across several items benefits from a larger model. By then a person has confirmed the items and approved the exact text. |

**Cloud data use:** The default cloud setup uses unpaid Gemini Developer API services. Google uses
approved content and replies for product improvement; human review may apply. Use public or
fictional content only. Paid projects follow different
[data-use terms](https://aistudio.google.com/docs/terms).

Rebrief never uses `PREFER_ON_DEVICE` or `PREFER_IN_CLOUD`. Those modes may answer from the other
side, which for raw notes would be a privacy bug and for approved text would make "what was sent
where" unknowable.

```
 notes -> IndexedDB in this browser
            |
            v
   Firebase AI Logic, ONLY_ON_DEVICE (Chrome's built-in model)
            |
            v
   suggestions ----(you confirm, edit, reject, compare)----> confirmed items
                                                                 |
                                 handoff: Markdown / JSON  <-----+
                                                                 |
                              (you pick items, read the exact text, approve)
                                                                 v
   Firebase AI Logic, ONLY_IN_CLOUD  <---- App Check token first, then the approved text only
            |
            v
   "Suggested next steps", shown apart, never changes your review
```

### One thing found in the SDK along the way

In `firebase` 13.4.0, a model created with `ONLY_ON_DEVICE` in a browser that has no
`LanguageModel` global gets no on-device adapter, and its request is sent to the cloud endpoint
instead of failing. This is pinned down by a unit test
(`tests/unit/ai-runtime.test.ts`, "characterization of firebase 13.4.0"). Rebrief does not rely
on the mode alone:

- it checks for the Prompt API and for `availability() === 'available'` before a model object is
  even created;
- the on-device path uses its own Firebase app with placeholder credentials and a request base URL
  under the reserved `.invalid` domain, so a missed check could still reach no server;
- a response is used only if the SDK reports `inferenceSource: "on_device"`.

## What the app promises, and what enforces it

| Promise | Enforced by | Checked by |
| --- | --- | --- |
| Raw notes are only ever read on the device. If that is not possible, nothing is read anywhere else. | The three guards above, in `src/ai/onDeviceExtractor.ts` and `src/ai/firebaseRuntime.ts` | `ai-runtime.test.ts`, `inference-source-check.test.ts`, browser test 03 (every outbound request blocked and counted: zero) |
| A model never confirms anything. | Every extracted item is created as a suggestion. A model's "confirmed complete" is reduced to open. | `evidence-validation.test.ts`, browser test 03 |
| A model's label must be supported by the words it quotes. | Text rules run after the model answers: a question must quote a question, "reported complete" must quote a report of completion (and not a negated one), and nothing is offered that quotes or repeats a passage the notes label as private. See [evidence/README.md](evidence/README.md). | `evidence-validation.test.ts` |
| A newer note does not replace an approved decision by being newer. | There is no date-based rule anywhere. Replacing takes an explicit choice in the comparison view. | `ledger-authority.test.ts`, browser tests 01 and 02 |
| An item cannot be confirmed on evidence that was deleted or replaced. | `acceptEvidenceRecord` requires an active source at its current revision. | `ledger-authority.test.ts`, browser test 02 |
| A handoff the project has moved past is never shown or exported as current. | Freshness is worked out live from the project every time, never read from a stored flag. | `freshness.test.ts`, browser tests 01 and 02 |
| The cloud receives exactly the approved text and nothing else. | The cloud module accepts only a frozen approval packet and sends its rendered text. Any edit, and any change to the items behind it, cancels the approval. This is checked before each attempt and again at the last moment before the text is transmitted. | `cloud-approval.test.ts`, `ai-runtime.test.ts`, browser test 04 (request body compared character for character) |
| Without an App Check token, the approved text is not sent at all. | Attestation is requested first; the model request is made only if a token was issued. | `ai-runtime.test.ts`, browser test 04 |
| Cloud suggestions stay with the project that asked, and never count as decisions. | Suggestions carry their project and the state they were based on. Saving one into another project is refused by storage. | `storage.test.ts`, `controller.test.tsx`, browser test 04 |
| The app reloads and exports with no connection, from the first visit. | A service worker precaches the built files, fonts included. | Browser test 01 |
| Work saved in one tab cannot be undone by another tab that holds an older copy. | A save is accepted only if storage still holds the copy it started from, and a whole save succeeds or fails as one. Tabs tell each other about saves. | `storage.test.ts`, `controller.test.tsx`, browser test 07 |
| Text from notes cannot add headings or list items to an exported handoff. | Every exported value is written on a single line. | `freshness.test.ts` |
| Text from notes or models is shown as text, never run. | React text nodes only. No `dangerouslySetInnerHTML` anywhere. | `app-ui.test.tsx`, browser test 05 |
| An App Check debug token cannot ship in a production build. | The variable is removed at build time, and the build fails if the token text is found in its output. | `npm run check:bundle` |

## Try it

Requirements: Node 24 and desktop Google Chrome. (Developed on Node 24.14.0, where one test
dependency prints an engine warning and works.)

```bash
npm ci
npm run dev        # http://127.0.0.1:5179
```

Then choose **Try sample project**. It loads four fictional notes.

- If Chrome's built-in model is available you will see **Suggest items on this device**.
- If not, the app says so, never sends the notes anywhere else, and offers
  **Load the pre-written sample review** (typed by hand, labelled as not model output) and
  **Add an item by hand**. Review, comparison, change review, handoff and export all work
  without any model.

The [hosted app](https://rebrief-c581d.web.app) supplies its Firebase configuration; judges do not
need to enter keys. Its cloud feature uses the unpaid setup described below and is subject to the
provider's data-use and regional requirements in [FIREBASE_SETUP.md](FIREBASE_SETUP.md). A local
copy needs your own Firebase project for cloud suggestions. Without configuration, the approval
dialog still shows the exact text, but sending is disabled and says why.

### Turning on Chrome's built-in model

1. Use Chrome on a desktop computer.
2. Open `chrome://flags`, search for **Gemma 4 for Built-in AI**, enable it, relaunch Chrome.
   This is the setting named in the hackathon FAQ.
3. Chrome needs free disk space for the model (about 22 GB free) and either a GPU with more than
   4 GB of memory or 16 GB of RAM.
4. In Rebrief open **Settings > This device**. If it says the model needs a download, choose
   **Prepare on-device AI**. Chrome asks for a real click before it downloads a model.

Rebrief can tell that a response was produced on the device. It cannot tell which model produced
it; Chrome shows that at `chrome://on-device-internals`.

### Setting up the cloud path and hosting

Step by step in [FIREBASE_SETUP.md](FIREBASE_SETUP.md): Firebase project, Firebase AI Logic,
App Check with reCAPTCHA Enterprise, a debug token for local development, and deploying to
Firebase Hosting. `.env.example` lists the variables with placeholders only.

## Tests

```bash
npm run typecheck     # TypeScript, strict
npm test              # unit tests (Vitest, jsdom)
npm run test:e2e      # browser tests: builds, serves the production build, drives Chrome
npm run check:bundle  # fails if a debug token would ship in a production build
npm run screenshots   # captures the states in evidence/screenshots/after (app must be running)
```

Browser tests look for Chrome in its usual install location; set `CHROME_EXECUTABLE_PATH` to
point at a different one.

| Suite | Tests | What is real | What is a stand-in |
| --- | --- | --- | --- |
| Unit | 135 | App logic, storage (in-memory IndexedDB), the Firebase AI Logic SDK build that ships | Chrome's `LanguageModel`, `fetch` |
| Browser 01 own notes, offline | 2 | Production build, service worker, offline mode, file downloads | Nothing. No model involved |
| Browser 02 sample change review | 1 | Same | Nothing. No model involved |
| Browser 03 on-device path, including a model that needs a download first | 4 | Same, plus Firebase AI Logic in `ONLY_ON_DEVICE` | Chrome's `LanguageModel` is scripted |
| Browser 04 cloud path | 3 | Same, plus App Check and Firebase AI Logic in `ONLY_IN_CLOUD` | reCAPTCHA, the App Check exchange and the Gemini endpoint are answered by the test. All other outbound requests are blocked |
| Browser 05 input, hostile text, keyboard | 4 | Same | Nothing. No model involved |
| Browser 06 layout at four sizes | 4 | Same | Nothing. No model involved |
| Browser 07 two tabs on one project | 2 | Same, two pages in one browser | Nothing. No model involved |

Synthetic tests show how the app treats what a model returns and what it would transmit. They are
not evidence that a real model ran. Real runs are listed in [evidence/README.md](evidence/README.md).

## How it is built

- React 19, TypeScript, Vite. No UI framework; one stylesheet (`src/styles.css`).
- `src/domain/`: all rules as plain functions with no React or browser dependency. Records and
  revisions, evidence checking, freshness, handoff formatting, approval packets.
- `src/ai/`: the two Firebase AI Logic paths and their guards.
- `src/storage/`: IndexedDB through `idb`. Source revisions are immutable and hashed with SHA-256.
- `src/state/useRebriefController.ts`: one serialized save path per project, so a late model reply
  cannot overwrite newer work or land in another project.
- `src/components/`: the screens.
- `public/sw.js`: offline app shell. It only handles same-origin GET requests and never touches
  model, App Check or reCAPTCHA traffic.
- Fonts (IBM Plex Sans and Mono) are bundled. The app loads nothing from another host until you
  send approved text to the cloud.
- Dependencies are pinned to exact versions. `npm audit` reported no known vulnerabilities on
  November 28, 2026.

## Limits and known gaps

- On-device suggestions need desktop Chrome with the built-in model. Elsewhere the app is a manual
  review tool.
- The on-device model makes mistakes: wrong labels, weak items, missed items. That is why nothing
  is confirmed for you. The text rules catch some mislabels; they check wording, not meaning.
- *Quote found* means the words are in the stored note. It does not mean they are true or were
  approved.
- Quote checking does not automatically reject every invented quotation or block confirmation.
  In the latest real four-note run, one of 11 suggestions quoted a sentence absent from the note.
  The app displayed **Quote not found** and still enabled Confirm; the operator explicitly
  rejected it. The remaining ten suggestions were left for review, not declared correct.
- The private-passage rule only sees labels in the notes such as "Private:" or
  "do not share:". It does not detect sensitive content that carries no label, and it compares
  wording, so a model that restates a private line in entirely different words is not caught.
  In a note that has a private part, a suggestion whose quotation is not found word for word is
  not offered at all.
- The check for emails, keys and private addresses in outgoing text spots a few common patterns.
  It is a prompt to look again, not anonymization.
- Text only: pasted text, `.txt`, `.md`. Five sources of 20,000 characters per project.
- Everything is stored in one browser profile. There are no accounts and no sync. Clearing the
  site's data removes it.
- The name on confirmations is a label you type. It does not prove identity.
- A handoff you already copied or downloaded does not update itself. The file says when it was
  saved and whether it was current at that moment.
- The November 28 hosted run saved a handoff that survived reload. Its Markdown download check
  was inconclusive because the browser tool's download event timed out. A later copy attempt
  displayed "Copied", but independent paste verification was blocked by the automation tool's
  empty virtual clipboard. That does not establish an app failure or verify the copied content.
  Automated browser tests cover exports separately.
- The hosted cloud path and App Check have run for real. Exact on-device model generation, a real
  run with the machine's network fully off, and the public demo video remain pending. No network
  capture was retained for the hosted runs; the zero cloud-model request counts are app
  instrumentation. See [evidence/README.md](evidence/README.md).

## License

Apache License 2.0, see [LICENSE](LICENSE). Third-party notices are in [NOTICE](NOTICE).
All sample content is fictional.
