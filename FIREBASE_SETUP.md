# Firebase setup: cloud suggestions and hosting

Rebrief works without any of this: notes, on-device suggestions, review, handoff and export need
no account. This guide turns on the one feature that uses the cloud, **Suggest next steps**, and
puts the app on Firebase Hosting.

Use a personal Firebase project that you are allowed to use for this. Console wording changes
over time; where it differs from what is written here, follow the console and the linked docs.

Nothing in this guide puts a secret in the repository. The values in a Firebase web
configuration are identifiers, not secrets, and App Check is what protects the project. The one
value that must stay private is the App Check **debug token** (step 5).

## What you need

- A Google account that can open the [Firebase console](https://console.firebase.google.com/).
  On November 28, 2026 the console refused an account without 2-Step Verification, so turn that
  on first.
- Node 24 and this repository with `npm ci` done.
- The Firebase CLI for deploying: `npm install -g firebase-tools`, or use `npx firebase-tools`.

## 1. Create the project and a web app

1. Firebase console > **Add project**. Google Analytics is not needed.
2. In the project, **Add app > Web**. Give it a name. You can tick "Also set up Firebase
   Hosting".
3. The console shows a `firebaseConfig` object. Keep the page open for step 4.

## 2. Turn on Firebase AI Logic

1. Console > **AI Logic** (under Build or AI) > **Get started**.
2. Choose the **Gemini Developer API**. It needs no billing account to start; check the current
   limits in the console.
3. The console enables the APIs and creates a Gemini API key inside the project. That key stays
   in the project. **Do not copy it into this app or the repository**; Firebase AI Logic uses it
   on the server side.

The no-billing setup above uses Unpaid Services. Review
[Google's terms](https://aistudio.google.com/docs/terms) before enabling cloud suggestions: prompts
and replies are used for product improvement and may receive human review. Do not submit sensitive,
confidential or personal information. Paid-service data handling differs.

**Regional availability:** Google requires Paid Services when making API clients available to users
in the European Economic Area, United Kingdom or Switzerland. This unpaid setup does not satisfy
that requirement.

Docs: <https://firebase.google.com/docs/ai-logic/get-started?platform=web>

## 3. Set up App Check with reCAPTCHA Enterprise

App Check is what stops other sites and scripts from using your project's model access. Rebrief
requires it: without a token the app does not send the approved text at all.

1. Create a reCAPTCHA Enterprise key: Google Cloud console > **Security > reCAPTCHA** > create a
   key, platform **Website**, type **score-based** (no checkbox challenge).
2. Add the domains that will serve the app: `YOUR-PROJECT-ID.web.app` and
   `YOUR-PROJECT-ID.firebaseapp.com`. Do **not** add `localhost` or `127.0.0.1`; local
   development uses a debug token instead (step 5).
3. Firebase console > **App Check > Apps** > your web app > **reCAPTCHA Enterprise** > paste the
   site key > Save.
4. Firebase console > **App Check > APIs**. Check that **Firebase AI Logic** shows as enforced.
   For projects created since November 2, 2026 it is enforced by default.

Docs: <https://firebase.google.com/docs/app-check/web/recaptcha-enterprise-provider> and
<https://firebase.google.com/docs/ai-logic/app-check>

## 4. Put the configuration in `.env.local`

```bash
cp .env.example .env.local
```

Fill in the values from the `firebaseConfig` object of step 1 and the site key of step 3.
`.env.local` is ignored by git. Leave `VITE_FIREBASE_APPCHECK_DEBUG_TOKEN` empty for now.

## 5. Local development: register a debug token

reCAPTCHA cannot attest `127.0.0.1`, so local development uses App Check's debug provider.

1. In `.env.local` set `VITE_FIREBASE_APPCHECK_DEBUG_TOKEN=true`.
2. `npm run dev`, open <http://127.0.0.1:5179>, open DevTools > Console.
3. In the app go to **Settings > Cloud** and choose **Check App Check now**. The SDK prints a line
   with a debug token (a UUID) in the console.
4. Firebase console > **App Check > Apps** > your web app > menu > **Manage debug tokens** > add
   that token.
5. Choose **Check App Check now** again. It should say "App Check issued a token for project ...".

Treat the debug token like a password: anyone who has it can pass App Check for your project.

- Never commit it. `.env.local` is git-ignored; keep it that way.
- It cannot ship by accident: a production build replaces the variable with `undefined`, and the
  build stops with an error if the token text is found anywhere in its output.
  `npm run check:bundle` proves this with a marker token.
- If a token leaks, delete it under **Manage debug tokens**.

Docs: <https://firebase.google.com/docs/app-check/web/debug-provider>

## 6. Check the cloud path in the app

With the development server running:

1. **Settings > Diagnostics > Test cloud AI.** Expected: "Processed in the cloud by
   gemini-4-hydrogen in ... ms." The test sends one fixed synthetic sentence and no project data.
2. Load the sample project, confirm a few items, open **Handoff > Suggest next steps**, select
   items, read the text, **Approve this content**, **Send to cloud**. Expected: "Processed in the
   cloud by gemini-4-hydrogen." and the suggestions under Handoff.

If something fails, the dialog says which part: configuration missing, App Check refused, model
not found, rate limit, or network. "Model not found" means the model name is not available to
your project: set `VITE_FIREBASE_CLOUD_MODEL` to a model listed in the console's AI Logic page.

## 7. Deploy to Firebase Hosting

```bash
cp .firebaserc.example .firebaserc     # then put your project ID in it
npx firebase-tools login               # opens a browser; sign in yourself
npm run build                          # embeds the web configuration from .env.local
npm run check:bundle                   # optional: proves a debug token cannot ship
npx firebase-tools deploy --only hosting
```

`firebase.json` already serves `dist/`, rewrites all paths to `index.html`, keeps `sw.js` from
being cached, and allows the built-in model for the page.

Then open `https://YOUR-PROJECT-ID.web.app` in Chrome and repeat step 6 there. On the hosted
origin App Check uses reCAPTCHA Enterprise, so no debug token is involved. This is the check that
matters for a public demo.

Docs: <https://firebase.google.com/docs/hosting/quickstart>

## 8. After it works

- Record what you observed (date, origin, the two messages from step 6) in `evidence/README.md`,
  and update the status table at the top of `README.md`.
- Add the hosted URL to `SUBMISSION.md`.

## What must never be committed

- `.env.local` or any `.env` file with real values
- App Check debug tokens
- service account keys, the Gemini API key, the reCAPTCHA secret key
- `.firebaserc` (it is git-ignored here so a personal project ID does not land in the repository
  by accident)
