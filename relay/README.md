# Rebrief handoff check

[Open the planner](https://rebrief-planner-tj.netlify.app/) · [Source site](https://rebrief-source-tj.netlify.app/) · [Planner manifest](https://rebrief-planner-tj.netlify.app/agent-manifest.json) · [Source manifest](https://rebrief-source-tj.netlify.app/agent-manifest.json)

The previous session told a developer to build Android first. The signed-off product decision actually prioritizes desktop Chrome. Rebrief checks the next decision before a coding assistant turns it into work.

### Try the example without a model key

1. Choose **Check with Rebrief**. In the second window, read the approved line and choose **Share one decision**. Leave that window open.
2. See **Wording differs**. Expand **Compare exact changes** to compare the actual words. A difference requires human review even if the wording looks similar.
3. Choose **Use approved line**, then copy or download the checked handoff. Each export rechecks the source window.
4. Choose **View source** and **Simulate source change**. The planner withdraws export. A fresh review is necessary. **Reset example** restores the fictional TrailBeacon record.

### Use a real decision

Select **My handoff**. Paste one claim or import a v3 Rebrief JSON handoff. Imports validate the snapshot and offer active decisions as unverified claims. In the source window, choose **Watch local file** in desktop Chrome or paste your current note. Select a unique complete line, approve it and review the disclosure before sharing.

The watcher reads a Markdown or text file (UTF-8, 20,000 characters maximum) on this device. It checks for changes periodically and rereads the file before an export. Any content change, including a change elsewhere in the document, stops sharing. Reopen the source and approve a line again. No path, handle or file body is persisted in Rebrief's saved record. Browsers without the file picker can use paste.

Pasted notes and their revisions stay in IndexedDB on this source origin and browser profile. One personal record and one separate fictional example are supported. Use **Remove local record** to erase the personal record. Reimport changes from other sites or external files when using paste. The original Firebase app has separate browser storage. There is no background synchronization.

### What verification means

A match means the incoming line, after trimming surrounding whitespace, equals an approved unique line of the current source revision. Rebrief checks the record, revision content and saved snapshot using the original domain functions. The person choosing a line determines its authority. No identity verification, semantic guarantee, repository inspection or enforcement inside an external coding assistant is implied. Copied text is static. A receipt refers to a revision in this review session and a check time.

Before disclosure, a top-level window checks the exact opener origin, window identity and per-request nonce. A dedicated MessageChannel carries the approved line, status and revision. Declining sends no quote. After approval, closing the source or reaching five minutes withdraws export. The source can revoke earlier. A failed check never releases a new verified handoff. Closing the connection cannot retract an earlier copy.

### How the agents work

- The planner runs a published network with an internal evidence reader. Its read-only action checks a live session and reports only a status code. An optional call can delegate that status to the source network after the visitor consents.
- The peer publishes a status policy and an origin-limited read action. It runs in the caller's browser via Cognizant's runtime. The direct path also loads the named policy and calls the real action bridge with a status code. Advice cannot unlock copying or change an approval.
- The direct comparison and export use deterministic checks and need no model. The chat uses a visitor-configured provider with Otari as the default router. Provider usage may incur charges. Model settings can store a key in this browser. Use a dedicated key, clear saved settings when done and never type private notes or keys into chat. Chat messages and tool results go to the chosen provider.
- The private review page does not mount the model runtime. Its content policy blocks network connections and framing. Only the dedicated public bridge permits the configured partner to frame it. Hosting diagnostics may report blocked Netlify toolbar scripts. Keep these restrictions in place.

### Build and run

From the repository root, with Node 24.15 or newer and Chrome installed, run

```sh
npm ci
npm run relay:build
npm run relay:start
```

Open http://127.0.0.1:4281/ in desktop Chrome. The source listens on http://127.0.0.1:4282/. Both ports serve only the compiled static assets. Use the exact hosts above because access is origin-bound.

For separate HTTPS hosts, set PLANNER_ORIGIN and SOURCE_ORIGIN to their exact origins without a trailing slash before building. Publish the contents of dist-relay/live/planner and dist-relay/live/source to their respective hosts. Preserve the generated _headers, MIME types and HTML paths. For a new host, test the two-site flow before directing users there. The original Firebase release uses npm run build separately.

### Verification

```sh
npm test
npm run relay:build
npm run relay:test
```

The Playwright tests start the local server as needed. Set both origin variables to test the live deployments. The chat test uses scripted streaming responses to exercise real browser agent delegation and peer consent. The file test uses a real browser-private file handle in place of the native operating system picker. No credentials are required or embedded.

Run the [official checker](https://github.com/cognizant-ai-labs/agentic-web/tree/1dea725bfd77e2a6cdeca13eea3547ad7672fabe/conformance) from its repository root.

```sh
node conformance/check_site.mjs https://rebrief-planner-tj.netlify.app/ --scripted-only
node conformance/check_site.mjs https://rebrief-source-tj.netlify.app/ --scripted-only
```

A scripted pass establishes discovery, published files and browser behavior under scripted inference. A separate provider-backed run is required to confirm model acceptance. Follow the checker's dedicated-key instructions. Never put secrets in a URL, client bundle, shell argument or chat.

### Provenance

The public networks and actions are authored for Rebrief. The browser runtime and bridge HTML come from cognizant-ai-labs/agentic-web at 1dea725bfd77e2a6cdeca13eea3547ad7672fabe. The Apache-2.0 runtime license is bundled. Rebrief disables the loopback key cookie, refreshes the assistant without dropping the source window and recommends Gemini 3.1 Flash-Lite for Google AI Studio. The runner constructs partner requests from a fixed set of live status codes. The planner rechecks that the displayed code is still current before allowing a call. See NOTICE and relay/THIRD_PARTY.txt.
