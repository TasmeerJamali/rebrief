import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Writes the list of built files into the service worker at build time.
 * Hashed JS and CSS and the bundled woff2 fonts are precached when the worker installs, so the
 * app reloads offline after a single visit. The cache name is a hash of those files, so each
 * build gets its own cache and the previous one is removed on activation.
 */
function rebriefOfflineSwPlugin(): Plugin {
  let outDir = 'dist';
  return {
    name: 'rebrief-offline-sw-precache',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    writeBundle() {
      const swPath = path.join(outDir, 'sw.js');
      if (!fs.existsSync(swPath)) return;

      const assetsDir = path.join(outDir, 'assets');
      const builtAssets: string[] = [];

      const collectDir = (dir: string, prefix: string) => {
        if (!fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.isDirectory()) {
            collectDir(path.join(dir, entry.name), `${prefix}/${entry.name}`);
          } else if (/\.(js|css|woff2|svg|png|webmanifest)$/i.test(entry.name)) {
            builtAssets.push(`${prefix}/${entry.name}`);
          }
        }
      };

      collectDir(assetsDir, '/assets');
      builtAssets.sort();

      const hash = crypto.createHash('sha256');
      for (const rel of ['/index.html', ...builtAssets]) {
        const diskPath = path.join(outDir, rel.replace(/^\//, ''));
        if (fs.existsSync(diskPath)) {
          hash.update(rel);
          hash.update(fs.readFileSync(diskPath));
        }
      }
      const cacheVersion = `rebrief-shell-${hash.digest('hex').slice(0, 12)}`;

      const rawSw = fs.readFileSync(swPath, 'utf8');
      const assetLiterals = builtAssets.map((u) => `  ${JSON.stringify(u)},`).join('\n');
      const updatedSw = rawSw
        .replace('__REBRIEF_CACHE_NAME__', cacheVersion)
        .replace('  /* __REBRIEF_BUILT_ASSETS__ */', assetLiterals);

      fs.writeFileSync(swPath, updatedSw, 'utf8');
    },
  };
}

/**
 * App Check debug tokens are for local development only. One that sits in `.env.local` must
 * never become part of a production bundle, where anyone could read it and use it to pass App
 * Check for the project. During a build the variable is replaced with `undefined`, and the
 * finished output is scanned as a second check: if the token text is found, the build fails.
 */
function rebriefNoDebugTokenInBuildPlugin(): Plugin {
  let outDir = 'dist';
  let tokenText = '';
  return {
    name: 'rebrief-no-debug-token-in-build',
    apply: 'build',
    config() {
      return {
        define: { 'import.meta.env.VITE_FIREBASE_APPCHECK_DEBUG_TOKEN': 'undefined' },
      };
    },
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
      tokenText = String(config.env.VITE_FIREBASE_APPCHECK_DEBUG_TOKEN ?? '').trim();
    },
    writeBundle() {
      // "true" only asks the SDK to print a new token; it is not a secret.
      if (tokenText.length < 8) return;
      const offenders: string[] = [];
      const scan = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            scan(full);
          } else if (fs.readFileSync(full).includes(tokenText)) {
            offenders.push(path.relative(outDir, full));
          }
        }
      };
      scan(outDir);
      if (offenders.length > 0) {
        throw new Error(
          `Build stopped: the App Check debug token from the environment was found in ${offenders.join(', ')}. ` +
            'Debug tokens must not ship. Remove VITE_FIREBASE_APPCHECK_DEBUG_TOKEN before building.',
        );
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), rebriefOfflineSwPlugin(), rebriefNoDebugTokenInBuildPlugin()],
  build: {
    target: 'es2022',
    sourcemap: false,
  },
  server: {
    port: 5179,
    strictPort: true,
  },
  preview: {
    port: 4179,
    strictPort: true,
  },
});
