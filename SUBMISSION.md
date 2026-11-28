# Rebrief: submission notes for Firebase #BuildHybridAI 2026

Text for the Devpost form, plus an honest list of what is and is not done.
Last updated: November 29, 2026.

Hackathon facts below were read on the Devpost page on November 28, 2026: submissions close
November 30, 2026 at 2:00 PM Pacific time; the video must be 3 minutes or less; the repository
must be public with a visible open-source license; a hosted URL is strongly encouraged; the four
judging criteria carry equal weight.

## Before submitting

Done:

- [x] Public repository with the Apache-2.0 license at the top level
- [x] No keys, tokens, `.env` files or personal data in the repository or its history
- [x] All sample content is fictional and says so in the app
- [x] On-device path run for real in desktop Chrome and recorded in [evidence/README.md](evidence/README.md)
- [x] Unit tests, browser tests and the bundle check pass (see the pull request for the last run)
- [x] Personal Firebase project created; real hosted App Check and cloud inference observed
- [x] App deployed to Firebase Hosting; approved two-item cloud continuation completed on the hosted origin
- [x] Enforced Content-Security-Policy served; real local and cloud diagnostics repeated with it enabled
- [x] Hosted handoff saved and preserved after reload
- [x] Hosted URL filled in below
- [x] Devpost draft populated with project description, technology, links and judge instructions
- [x] Official rules/FAQ rechecked November 28: AI coding assistants are allowed; no separate mandatory AI-tool disclosure note was found
- [x] Release pull request #2 merged into `main` at `604b837`; runtime files match the deployed release
- [x] Author reported enabling the required Chrome flag and relaunching; fresh model preparation, a real `on_device` diagnostic and a four-note extraction completed afterward (the SDK does not identify model generation)
- [x] Author-supplied actual start date saved in Devpost: **November 24, 2026** (`11-24-26`)
- [x] The author's three personal eligibility declarations were already checked in Devpost and were preserved when saving
- [x] Real review and hybrid diagnostic screenshots embedded in the Devpost story and verified in its preview
- [x] Final demo video recorded and published to YouTube (upload and processing completed in YouTube Studio)
- [x] Demo video link recorded below

Still pending:

- [ ] One real run with the network fully off (Wi-Fi off, then "Suggest items on this device")
- [ ] Final hosted download and copy checks completed (the observed download check was inconclusive)
- [ ] Demo video URL entered and saved in the existing Devpost draft
- [ ] Final terms accepted at submission
- [ ] Final submission revision and Devpost submission completed

Devpost draft `1317393-rebrief` currently reports **3/5 complete**. Its name and pitch, project
story, tags (Firebase, React, Vite, TypeScript, Firebase AI Logic), live app and repository links,
individual/Pakistan/new-project/Web-platform fields, technology explanation, judge instructions
and Apache-2.0 license URL have been saved. The author-supplied actual start date,
**November 24, 2026**, has now been saved. All three personal eligibility declarations were
already checked by the author and were preserved. The demo video has been published;
its URL still needs to be saved in Devpost. YouTube Studio confirmed publication and processing,
but independent playback on the public watch page was not verified.
The final terms checkbox and **Submit project** have not been used; this is a draft, not a
submitted entry.

## Links

- Repository: <https://github.com/TasmeerJamali/rebrief>
- Hosted app: <https://rebrief-c581d.web.app>
- Video: <https://youtu.be/AgrGy8cUWfE> (2:51; 1080p)

Hosted observations on November 28 began with commit
`1ca33ee283160836bad551d43caae5396af34dab`. The final diagnostics used the same JavaScript build
after CSP-only commit `d2e4abbfabc019122e0ea02e5f1cb5a5cc0e1de8` was deployed. Release pull
request [#2](https://github.com/TasmeerJamali/rebrief/pull/2) is merged into `main` at
`604b8373d3907d8127180100f4e7b2d8549cc15a`; its runtime files match that deployed release.
The Devpost entry remains a draft and no final submission revision has been declared.

## Name and tagline

**Rebrief**. Review what changed before your next AI session.

## Short description

Rebrief turns scattered project notes into a handoff you can trust. Chrome's built-in model reads
your notes on your device and suggests decisions, tasks and open questions, each tied to the
exact sentence it came from. You confirm what is current. When a note changes, the items that
relied on it come back for review and the old handoff says it is stale. A cloud model can suggest
next steps, but only from text you approved word for word.

## Inspiration

Coming back to a half-finished project, or switching coding assistants, I kept doing the same
unsafe thing: pasting old chats and notes into a new session and hoping the model would sort out
which decision still stands. It usually trusts whatever is newest. A hallway "maybe we should go
back to Android" beats the decision record that was actually approved, and "the component exists"
quietly becomes "the feature is done". The notes also hold things that should never leave the
laptop.

What was missing was not memory. It was a moment of review: see what changed, look at the
sentence behind each claim, and say which one is current.

## What it does

- **Reads notes on the device.** Paste text or add `.txt` and `.md` files. Chrome's built-in
  model proposes decisions, constraints, tasks and open questions.
- **Keeps every proposal a suggestion** until a person confirms it. Each item shows the passage
  it quotes, highlighted in the stored note, with a plain status such as *Quote found* or
  *Quote not found*.
- **Makes conflicts a choice.** Two items side by side, nothing preselected. A newer note never
  replaces an approved decision on its own.
- **Separates "reported" from "done".** A note or build log saying something was built only makes
  a task *Reported complete*. Only the user can confirm it is done.
- **Reviews change.** Replace or delete a note and every item that cited it returns to review.
  A saved handoff is marked *Stale - needs review*, on screen and in every export.
- **Produces a readable handoff**: goal, decisions with their evidence, constraints, open work,
  open questions, superseded items and source hashes. Copy it or download Markdown or JSON.
- **Asks the cloud only with consent.** For next-step suggestions the user picks confirmed items,
  reads the exact text, approves it and sends it. The reply is shown apart and changes nothing.
- **Works offline** after the first visit, including on-device reading once the model is there.

## How it uses hybrid AI

The split between device and cloud is a privacy boundary, not a speed trick.

| Job | Mode | Why |
| --- | --- | --- |
| Reading raw notes | Firebase AI Logic, `ONLY_ON_DEVICE` | Raw notes contain scratch and private details. They are never given to a mode that may answer from the cloud. Works with no connection. |
| What can leave | Nothing, until the user approves it | Only the items the user ticks and, unless left out, the sentences they quote. The exact text is shown first. |
| Suggesting next steps | Firebase AI Logic, `ONLY_IN_CLOUD`, with App Check | Planning across several confirmed items benefits from a larger model, and by then the user has approved the exact text. |

`PREFER_ON_DEVICE` and `PREFER_IN_CLOUD` are not used anywhere. If the on-device model is not
available, the app says so and offers manual review. It does not read the notes somewhere else.

Around the two calls:

- A response is used only if the SDK reports the expected `inferenceSource`.
- The on-device path runs on its own Firebase app with placeholder credentials and an
  unroutable base URL, so a mistake could not deliver notes to a server.
- Before the cloud call the app asks App Check for a token. If none is issued, the approved
  text is not sent at all.
- The approved text is frozen and hashed. Editing it, or changing the items behind it, cancels
  the approval. This is checked again at the last moment before the text is transmitted.
- The cloud reply is validated: any suggestion that cites an item outside the approved text is
  dropped.
- A reply that arrives late stays with the project that asked for it.

## How it was built

React 19, TypeScript and Vite. Firebase JS SDK 13.4.0 for Firebase AI Logic and App Check;
Firebase Hosting for deployment. IndexedDB for storage, with immutable, SHA-256-hashed source
revisions. A small service worker for the offline app shell. All rules live in plain functions
under `src/domain/` with no UI dependency, which is what makes them testable: 135 unit tests and
20 browser tests on the production build.

## Challenges

- **`ONLY_ON_DEVICE` is not a guarantee by itself.** In `firebase` 13.4.0, when the browser has
  no `LanguageModel` global, a model created in that mode sends its request to the cloud. A unit
  test pins this down, and the app adds its own guards (see the README).
- **Real model output is messy.** On the sample notes the real on-device model invented
  questions the notes never ask, called a milestone "reported complete", and made a suggestion
  out of a line labelled private. Each of these became a small text rule that runs after the
  model answers and keeps a label only where the quoted words support it.
- **"Stale" has many causes.** A handoff goes stale when a source is replaced, deleted or added,
  when an included item is edited, retyped, rejected or superseded, when a task state or the goal
  changes, or when attached suggestions go out of date. Freshness is computed live from the
  project every time instead of being stored.
- **A click that did two things.** Browser tests found that "Revise item" opened the editor and
  confirmed the item in the same click, because the button turned into the form's submit button
  while its click was still being handled. Only a test in a real browser could catch it.
- **A debug token that could have shipped.** A token left in `.env.local` was being copied into
  production builds. The build now removes it and fails if the token text is found in its output.
- **A second pair of eyes.** An independent review of the branch before merging found more: a
  second tab holding an older copy could overwrite newer work, a held shortcut key confirmed item
  after item, the offline copy of the app could be replaced by one of its own files, and a note
  could add headings of its own to the exported handoff. Each was reproduced with a test first
  and then fixed.

## What I am proud of

- The comparison view: two passages, one explicit choice, a sentence that says what will happen.
- The approval dialog: the exact text, character for character, before anything is sent.
- That the claims are checkable: every promise in the README names the code that enforces it and
  the test that checks it, and the evidence file separates real runs from synthetic tests.

## What I learned

Hybrid AI is most useful when the boundary means something to the user. "Your notes are read
here, and only this text goes there" is a boundary a person can check. Fallback modes blur it.

## What is next

- Record a real run with the machine's network fully off.
- Complete hosted download and copy checks; the saved handoff already survived reload.
- Add the published demo video to Devpost and complete the submission.
- Import from more places: a folder of notes, a pasted chat export with speakers kept apart.
- A diff view between two revisions of the same note.
- Letting a handoff be re-imported to see what has changed since it was written.

## Judging criteria

- **Technological implementation.** Firebase AI Logic in both modes with App Check, structured
  output on both sides, validation of every model answer, and a tested answer to the question
  "what exactly left the device?".
- **Design.** A quiet document-like workspace with one primary action per view, distinct words
  for distinct facts (Confirmed, Quote found, Reported complete, Needs review), keyboard review,
  and layouts checked at four sizes.
- **Potential impact.** Anyone who works with AI assistants across sessions has this problem
  daily. The handoff is plain Markdown, so it works with any assistant.
- **Quality of the idea.** The point is not another memory feature. It is a review step for
  change, with the on-device model doing the reading and the person keeping the authority.

## Testing instructions for judges

The hosted app supplies its Firebase configuration. Judges do not need an account or configuration
keys. For a local copy, cloud suggestions need a Firebase project configured as described in
[FIREBASE_SETUP.md](FIREBASE_SETUP.md). Use the fictional sample for the unpaid cloud demo and
review the provider's data-use and regional requirements in that guide.

1. Open the app in desktop Chrome (hosted URL above, or `npm ci && npm run dev`).
2. Choose **Try sample project**. Four fictional notes are loaded.
3. Go to **Review**.
   - With Chrome's built-in model available: **Suggest items on this device**.
     (To enable it: `chrome://flags`, "Gemma 4 for Built-in AI", relaunch.)
   - Without it: **Load the pre-written sample review**. These items were typed by hand and are
     labelled as not model output.
4. Open an item to see its evidence. Confirm some with **Confirm** or the **C** key.
5. Open the item about going back to Android and choose **Compare**. Pick which one is current.
6. Go to **Handoff**, choose **Save handoff**, then **Copy handoff** or **Download**.
7. Go to **Sources**, open note B, choose **... > Replace with a new revision > Use the sample
   revision 2 > Save new revision**. The items that cited it return to **Needs review** and the
   handoff is marked stale.
8. On the hosted app, optionally use **Handoff > Suggest next steps**,
   tick items, read the text, **Approve this content**, **Send to cloud**.
9. **Settings > Diagnostics** runs one fixed synthetic request on each side and reports what was
   observed.

## Disclosures

- The repository's first commit is dated November 28, 2026. Nothing was reused from earlier work.
- All sample content is fictional.
- On November 28, the hosted app completed real App Check attestation, a real cloud diagnostic
  request and a real approved continuation using two fictional records. Source A also produced
  four real on-device suggestions and rejected one candidate before explicit user confirmation.
  Real local and cloud diagnostics passed again after CSP enforcement was deployed. No model
  response was mocked in those hosted observations. A later real cloud diagnostic at about
  22:18 PKT (17:18 UTC) also succeeded with App Check and SDK `inferenceSource: "in_cloud"`,
  taking 63,252 ms.
- The exact local-model generation and a real fully network-off run remain unverified. The Gemma
  4 flag was off in the earlier local series. The author later reported enabling it and
  relaunching; the app then downloaded a model, reached Ready, and completed a real local
  diagnostic in 1,835 ms with SDK `inferenceSource: "on_device"`. The setting is user-reported,
  and the SDK does not identify model generation. This diagnostic ran while online. No
  network capture was retained for the hosted runs; zero cloud-model request counts came from
  app instrumentation. Details and limits are in [evidence/README.md](evidence/README.md).
- A fresh four-note sample run after that preparation produced 11 suggestions, all initially
  unconfirmed. One suggestion invented a task and supporting quotation. The app visibly marked
  it **Quote not found** but did not disable Confirm; the operator explicitly rejected it.
  Ten suggestions remained awaiting review, with zero confirmed. This demonstrates visible
  evidence checking and human rejection, not automatic rejection of every hallucination or a
  claim that all remaining suggestions were correct.
- The saved hosted handoff survived reload. Hosted download completion was not established after
  the browser tool's download event timed out. A later copy attempt displayed "Copied", but the
  automation tool's virtual clipboard contained no data for the independent paste check. Copy
  contents remain unverified; this tool limitation does not establish an app failure. The
  automated browser suite covers exports separately.
