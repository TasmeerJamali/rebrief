# Sample notes: TrailBeacon field log

Everything in this folder is fictional. The project, the people and the notes were written for
this demo and contain no real personal, customer or employer data.

These are the same notes the app loads when you choose **Try sample project**. A unit test
(`tests/unit/sample-data.test.ts`) keeps the files and the app in step. You can also add them by
hand with **Add notes > Choose file**.

| File | What it is | What it is there to show |
| --- | --- | --- |
| `source-a-initial-plan.md` | Kickoff notes, 2026-11-12 | An early decision (Android first) that is later replaced on purpose. |
| `source-b-approved-revision-v1.md` | Decision record 04, 2026-11-18, approved | The approved decision (desktop Chrome first), two constraints and a rollout target. |
| `source-c-newer-brainstorm.md` | Hallway brainstorm, 2026-11-24, not approved | A newer note that floats going back to Android. Newer does not mean decided: it stays a suggestion until the owner chooses. |
| `source-d-progress-and-private-scratch.md` | Progress note, date not recorded | A component that "exists" and a pasted build log (a report, not a test result), an untested task, and a passage labelled private that holds the marker `PRIVATE_SENTINEL_UNSELECTED_9941_DO_NOT_TRANSMIT`. |
| `source-b-scoped-demo-revision-v2.md` | Decision record 04, revision 2, 2026-11-27 | Used with **Replace with a new revision** on source B. The decision and constraints keep their wording; the rollout sentence changes, so that item cannot simply be reaffirmed. |

The marker in source D is there so tests can prove that text nobody selected never appears in an
outgoing cloud request.
