# NowSync · Phase 0

Preview the last saved version of a ServiceNow Script Include in Chrome or Brave. Unsaved edits stay on the form. This browser-only build does not require SN Utils, a backend or an editor plugin.

## Build and test

From the repository root with Node 26 and npm:

```sh
cd clients/browser
npm ci
npm test
BROWSER_PATH=/usr/bin/brave npm run e2e
```

`npm test` builds `dist` with TypeScript. The last command uses a temporary browser profile and a synthetic form with intercepted HTTP requests. Change `BROWSER_PATH` to your Chromium executable. The test triggers the actual toolbar action without connecting to ServiceNow.

## Load and check on a PDI

1. Open `brave://extensions` or `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `clients/browser/dist`. After rebuilding, reload the extension.
2. Sign in to an authorized HTTPS instance under `service-now.com`. Open an existing Script Include, not the list or API Explorer. No property changes are needed for this test.
3. Click **NowSync**. Check for **GET 200** and compare the name, sys_id, scope, revision and saved source. If the embedded form is not detected, open the form directly in a new tab.
4. Click **Refresh** to repeat the read. On a list or new form, expect **No request**. On failure, record the status and diagnostic only, not tokens or source.

The live check so far covered a direct form URL. Refresh, the form inside the navigation shell and the list case have only been exercised by the offline browser harness.

## Trust boundary

The popup uses `activeTab` and `scripting` on demand. `src/probe.ts` runs in the page’s main world, so use it only on trusted instances. It checks the form identity and makes a same-origin Table API GET by sys_id using the browser session and the page’s user token when available. The extension does not request cookie access or persistent host permissions, save scripts, send telemetry or perform writes. The popup renders source as text. A successful fixture test does not prove live session access.
