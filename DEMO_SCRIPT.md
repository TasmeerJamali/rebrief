# Rebrief: demo video script

Running time: **2 minutes 50 seconds** (170 s). The hackathon limit is 3 minutes.
Narration: about 335 words.

Everything shown must be real. Do not use the pre-written sample review in the video, do not
edit a result into place, and if a wait is shortened in editing, put "sped up" on screen.

## Before recording

Setup (once):

- [ ] Cloud path works: `FIREBASE_SETUP.md` steps 1 to 6 done, and step 7 if recording on the
      hosted URL (preferred).
- [ ] Chrome: `chrome://flags` > "Gemma 4 for Built-in AI" > Enabled > relaunch. In Rebrief,
      **Settings > This device** says "Ready".
- [ ] **Settings > Diagnostics**: "Test on-device AI" and "Test cloud AI" both succeed.

Each take:

- [ ] Chrome window about 1440 x 900 at 100% zoom, bookmarks bar hidden, no other tabs,
      notifications off.
- [ ] Warm up with **Settings > Diagnostics > Test on-device AI**. The first run after Chrome
      starts is slow because the model is loading; this test does not add review items.
- [ ] Return to **Sources** in the existing saved sample project. Keep that project intact.
      In part 2, **Project menu > Try sample project** creates a fresh project with four
      fictional notes and no review items; the previous project remains in the menu.
- [ ] Know how you will switch Wi-Fi off and on quickly.

The model's wording differs a little from run to run. The script names items by what they are
about, not by their exact text.

## Script

### 1. The problem (0:00 to 0:16)

**Screen:** **Sources** in the existing saved sample project, with its notes visible.

> My project notes disagree with each other: an approved decision, a newer hallway idea, a build
> log. Paste them into a new AI chat and the newest note wins by accident. Rebrief makes me
> review what changed first.

### 2. Notes are read on the device (0:16 to 0:44)

**Do:** Open **Project menu > Try sample project** to create the fresh take. Point at "Sample
project, fictional content". Switch Wi-Fi off; the sidebar shows "Offline. Your work is saved
here." Go to **Review** and choose **Suggest items on this device** to read all four notes. Let
it run. If this wait is shortened in the final edit, label it "sped up" on screen.

> These four notes are fictional. I am switching Wi-Fi off, because this part does not need it.
> Chrome's built-in model reads the notes through Firebase AI Logic in on-device-only mode. If
> the model is not available, nothing is sent anywhere else. And everything it finds is only a
> suggestion.

**Show:** the message "Processed on this device. ... Nothing is confirmed until you confirm it."

### 3. Evidence, and a newer note that does not win (0:44 to 1:12)

**Do:** Click the item about prioritizing the desktop Chrome app; the quoted sentence is
highlighted in the note. Press **C** to confirm it, and **C** on the other items from notes B
and D. Press **X** on the old Android-first plan from note A. Select the item that starts
"Idea only, not decided" and choose **Compare**. Pick the approved Chrome decision as current,
choose **Carry it forward as an open question**, then **Apply decision**.

> Each suggestion shows the exact sentence it came from. I confirm what is right. This newer note
> says "maybe go back to Android". Newer does not mean decided. I compare the two, keep the
> approved decision, and carry the idea forward as an open question. Nothing was chosen for me.

### 4. Reported is not done (1:12 to 1:24)

**Do:** In **Current**, open the task about the export panel. Point at **Reported complete**
and the three choices under "Is this task done?".

> The notes say a component exists. Rebrief files that as reported complete. Only I can confirm
> that a task is done.

### 5. The cloud sees only what I approve (1:24 to 2:00)

**Do:** Switch Wi-Fi on. Go to **Handoff** and choose **Save handoff**. Choose
**Suggest next steps**. Show the actual provider data-use notice while selecting three fictional
items. Scroll the box under "This content will be sent to the cloud model." Choose **Approve
this content**, then **Send to cloud**. Keep the real response visible; label any shortened wait
"sped up". When it says "Processed in the cloud by ...", choose **See suggestions in Handoff**.

> Wi-Fi back on. For next steps I want a larger model, so this part runs in the cloud, but only
> on what I choose. Nothing is selected for me. This is the exact text that will be sent: the
> items I ticked and the sentences they quote. The rest of my notes, and the private scratch, are
> not in it. I approve it, and it goes through Firebase AI Logic with App Check. The reply comes
> back as suggestions, kept apart from my decisions.

### 6. Change review (2:00 to 2:38)

**Do:** Go to **Sources**, open note B, choose **... > Replace with a new revision**, then
**Use the sample revision 2** and **Save new revision**. Review opens with "Source changed".
Click **Handoff** in the sidebar to show "Stale - needs review", then go back to **Review**.
Press **C** on the items whose passage is unchanged ("Reaffirm on revision 2"). On the rollout
item choose **Revise item**, replace the statement and the quotation with the new sentence, and
choose **Save and confirm**. Go to **Handoff**, choose **Save a new handoff**, then
**Copy handoff**.

> Now the plan changes. I replace the decision record with a new revision. The items that relied
> on it come back for review, and my saved handoff is marked stale, on screen and in anything I
> export. Where the passage did not change, I reaffirm. The rollout sentence did change, so I
> revise that item against the new text. I save a new handoff and copy it into my next session.

### 7. Close (2:38 to 2:50)

**Screen:** the handoff document.

> Rebrief. My notes are read on my device. Only text I approve reaches the cloud. And nothing is
> decided for me.

## Timing

| Part | Length | Words |
| --- | --- | --- |
| 1. The problem | 16 s | 38 |
| 2. Read on the device | 28 s | 49 |
| 3. Evidence and comparison | 28 s | 50 |
| 4. Reported is not done | 12 s | 21 |
| 5. Cloud with approval | 36 s | 84 |
| 6. Change review | 38 s | 71 |
| 7. Close | 12 s | 21 |
| **Total** | **170 s** | **334** |

## If something goes differently on camera

- **The model returns different items.** Fine. Confirm the ones that are right, reject the ones
  that are not. That is the product working.
- **"Suggest items on this device" is missing.** Chrome's model is not available in this
  profile. Fix that before recording (see "Before recording"); do not switch to the pre-written
  review for the video.
- **The cloud step fails.** The dialog says why. An App Check message means the site key or the
  debug token is not registered for the origin you are recording on.
- **Reading takes long.** The first run after starting Chrome loads the model. Do a warm-up run
  before recording.

## Upload

- Title: "Rebrief: review what changed before your next AI session"
- Turn on English captions and check them.
- Description: one paragraph from `SUBMISSION.md`, the repository link, the hosted link, and the
  line "All notes shown are fictional sample data."
