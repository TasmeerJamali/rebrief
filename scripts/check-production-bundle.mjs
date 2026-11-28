// Release check: an App Check debug token must never be part of a production bundle.
//
// Builds the app the way a release is built, with a marker standing in for a debug token in the
// environment (as if it had been left in .env.local), then searches every emitted file for the
// marker. Exits with an error if it is found, or if the build guard did not let the build finish.
//
// Usage: node scripts/check-production-bundle.mjs

import { build } from 'vite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MARKER = 'debug-token-marker-7f3a9c52-must-not-ship';
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rebrief-bundle-check-'));

process.env.VITE_FIREBASE_APPCHECK_DEBUG_TOKEN = MARKER;
// Placeholder public web configuration, so the configured code path is the one that is built.
process.env.VITE_FIREBASE_API_KEY = 'bundle-check-web-api-key';
process.env.VITE_FIREBASE_PROJECT_ID = 'bundle-check-project';
process.env.VITE_FIREBASE_APP_ID = '1:1:web:bundlecheck';
process.env.VITE_FIREBASE_RECAPTCHA_ENTERPRISE_SITE_KEY = 'bundle-check-site-key';

function listFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full) : [full];
  });
}

let failure = null;
try {
  await build({ logLevel: 'error', build: { outDir, emptyOutDir: true } });
  const files = listFiles(outDir);
  const offenders = files.filter((file) => fs.readFileSync(file).includes(MARKER));
  const configured = files.some((file) => fs.readFileSync(file).includes('bundle-check-project'));
  if (offenders.length > 0) {
    failure = `the debug token marker is in: ${offenders.map((f) => path.relative(outDir, f)).join(', ')}`;
  } else if (!configured) {
    failure = 'the build did not include the web configuration, so this check did not test the configured path';
  } else {
    console.log(`ok: ${files.length} built files, none contains the debug token marker`);
  }
} catch (err) {
  failure = `the build did not finish: ${err instanceof Error ? err.message : String(err)}`;
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}

if (failure) {
  console.error(`FAILED: ${failure}`);
  process.exit(1);
}
