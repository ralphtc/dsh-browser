<img src="media/mark.svg" width="76" alt="">

# DSH Browser

Watch an agent work in Chrome from **DeepSeek Harness**. Follow its tabs, take
over when you need to sign in, and review sensitive actions before they run.
Test a local web app in a separate browser profile with no access to your
signed-in tabs.

**DSH Web** · **Linux x64** · **MIT** · **Release candidate**

[Quick start](#quick-start) · [Try the demo](#try-the-demo) · [Mobile viewing](#mobile-viewing) · [User guide](docs/USER-GUIDE.md) · [Release notes](CHANGELOG.md) · [Security](SECURITY.md)

![DSH Web in light mode. Tool calls appear in chat as the browser panel opens Maya’s invitation, saves an unsent reply and checks desktop and mobile layouts.](media/mail-demo.gif)

*Recorded in DSH Web with a scripted model. DSH Browser performs the actions
in Chrome. The local address, session ID and test metrics are hidden.*

## Try the demo

Open [the sample inbox](media/demo.html) from a local copy of this repository.
It works offline. Drafts live in the current tab and disappear on reload.
There is no mail account or send action.

To try it with your own model, open this repository as a DSH workspace and give it this task.

> Open `media/demo.html` in a browser preview. Find Maya’s design review
> invitation. Draft a reply confirming the meeting time and what I’ll bring.
> Save it without sending. Reopen it from Drafts and check the text.
> Test the saved message at 1280 × 800 and 390 × 844. Report any horizontal
> overflow and show me both screenshots.

The standalone test runs the same task without a model or mail service.
It checks the reopened draft against the original reply and measures
horizontal overflow at both sizes.

<details>
<summary>Run the browser test and save the page screenshots</summary>

After [test setup](#tests), run the following from the repository root.

```sh
DSH_BROWSER_DEMO_FRAMES=1 node --test test/mail-demo.test.mjs
```

The test writes the screenshots to `.test-runtime/mail-demo/`. For the assertions
alone, omit the environment variable.

</details>

## Mobile viewing

On a metered or slow connection, open **View options** in the browser panel and
choose **Picture → Save data**. Scrolling looks less smooth. Use **Load sharp
frame** to read small text without changing the quality of the rest.

The default **Auto** mode sends video when you are away from the computer's own
network, sharp pictures on it, and works like Save data when your browser asks for
data saving. Your choice stays in this browser for this site. Collapse the panel to
pause its stream and status checks while the agent continues working.

### How much data does it save?

In a local Chrome scrolling test, **Save data used about 59% fewer stream
bytes** than Sharp. Both ran as pictures, without video, and kept the page at
1280 × 800. The difference came from sending fewer, smaller pictures. The agent
saw the same page layout.

| Picture | Median stream bytes |
| --- | ---: |
| Sharp | 405,951 |
| Save data | 167,564 |

<details>
<summary>Reproduce the measurement</summary>

After [test setup](#tests), run `node tools/measure-stream.mjs` from source.
The script sends 40 wheel inputs spaced 75 ms apart on a local test page
and waits 500 ms for the final picture. It runs each mode three times.
These results use Google Chrome 159.0.8154.112 on Linux x64.

The measurement counts the JPEG stream body, including its first picture
and frame metadata. It excludes HTTP and TLS overhead, other DSH traffic
and H.264 video. Both modes use the same plugin version. Page content,
Chrome version, codec and other viewers sharing a tab can change the savings.

</details>

## Changes since the last download

The source branch adds smoother remote scrolling in feeds and nested lists.
Resize a live preview without reloading it, or switch tabs while an agent uses
a screenshot. Clicks stay tied to the pictured tab and viewport. With a profile
per workspace, a project keeps its browser sign-ins when a chat moves folders.

**Upgrading from 0.64.0-rc.1** — Use `browser_preview` with `size` for layout checks.
The dedicated `browser_qa` and `browser_workflow` tools have been removed.
[See what happens to existing checkpoints and settings](CHANGELOG.md#unreleased).

## Quick start

Use DSH Web on Linux x64 with a Node.js version supported by your DSH
installation. The plugin itself requires Node.js 22.13 or newer. The host
supplies the DSH APIs. Chrome requires its usual system libraries.

| DSH Web | Plugin | Local or CI verification on Linux x64 with Node.js 24.24.0 |
| --- | --- | --- |
| 0.4.0-rc.1 | 0.64.0-rc.1 | Local native UI, mobile scrolling, in-tab sign-in, reconnect, approvals and package rollback |
| 0.4.0-rc.1 | 0.63.0-rc.5 | Local native UI, desktop and phone layouts, reconnect and approvals |
| 0.3.0-rc.4 | 0.63.0-rc.5 | Local package, native UI, upgrade and rollback on Ubuntu 26.04 |
| 0.3.0-rc.4 | 0.63.0-rc.4 | Fresh install, startup, status API and native UI |
| 0.3.0-rc.3 and 0.2.3-alpha.3 | 0.63.0-rc.4 | Fresh install, startup and status API only |

Choose the **plugin .tgz** from [Releases](https://github.com/ralphtc/dsh-browser/releases).
If no release is available, [build the package](#build-from-source).
The source archive contains tests and maintenance tools for contributors.

1. In **Plugins → Add plugin**, select the release archive by its path on the DSH host.
2. Follow any restart prompt. Open **Settings → DSH Browser**.
3. Choose **Install browser** or let the first browser session download Chrome
   for Testing from Google. To use an existing Chromium-family executable,
   select **Custom executable** and specify its path before starting a session.

The archive includes the Playwright driver and its JavaScript dependencies.
Chrome installs separately under `$DSH_HOME/browser-automation/browsers`.
**Update browser** installs the release-pinned build after SHA-256 verification.
New verified builds ship through plugin updates. For offline use, prepare a
compatible browser in advance. Linux ARM64 provisioning is experimental.
The web client is the tested target. Desktop compatibility is unverified.

## Choosing permissions

Open **Settings → DSH Browser → Approvals** to review the counts of global
and site allowances and request exceptions. Settings prompt before saving
broader access. Review any existing rules when upgrading.

| Goal | Suggested setting | Tradeoff |
| --- | --- | --- |
| Stay signed in across tasks | Sign in manually in a workspace profile | Other conversations in that workspace share cookies |
| Finish a long form | Try five minutes of step reuse | Later steps in the same session and origin can proceed without another prompt |
| Repeat a trusted workflow | Allow only form steps on a specific host | The rule persists and includes subdomains |
| Separate sensitive accounts | Use conversation profiles | More sign-ins |

Keep final submissions on Ask. Detected payments always require approval.
Explicit Ask and site rules take precedence over reuse. A page can receive
input before submission. These checks cover plugin actions and cannot
constrain separate tools with shell or network access.

<details>
<summary>View desktop approvals and mobile browser settings</summary>

<img src="media/settings-desktop-approvals.png" alt="Standing permissions and approval rules" width="640">
<img src="media/settings-mobile-browser.png" alt="Browser settings on a narrow screen" width="240">

</details>

## Defaults and upgrades

See the [0.62 upgrade and rollback guide](docs/UPGRADING.md). Run
`npm run install:dsh -- --check` from source to inspect the default
runtime before installation. This check makes no changes.

- Workspace isolation is the default. Matching older workspace profiles
  can be reused in place. Newer profiles take precedence. No data is merged.
- New installations ask before detected sign-ins, form steps, removals and
  submissions. Existing explicit rules take precedence. The Approvals tab
  offers older workspace users a confirmed shortcut to restore the previous
  three default allowances.
- Saved-login hints and unsandboxed fallback stay off unless enabled.
  Optional local commands prepare a blank login file, register a desktop
  icon or test a sandboxed launch. See the [security notes](docs/SECURITY-REVIEW.md).
- Full-page JPEG captures are limited to 64 million pixels and 65,500 pixels
  on each side. For larger pages use consecutive screens or an element.

## Build from source

Run `npm ci --ignore-scripts` and then `npm run package:verify` on Linux with GNU tar. Use the resulting `dist/dsh-browser-<version>.tgz`
in the plugin manager. To install directly from source into an initialized
web profile, stop DSH, back up the profile and run `npm run install:dsh`.
This writes to `$DSH_HOME` (default `~/.dsh`) and provisions Chrome.
Use `npm run install:dsh -- --no-browser` to skip provisioning during installation.
Choose one installation method to avoid duplicate activation. The source installer
can upgrade an existing local Browser archive in a standard pnpm 11 profile.
See the [supported layouts and rollback steps](docs/UPGRADING.md).

## Tests

Use a dedicated DSH test installation with its own initialized web profile.
From the checkout on Linux, after `npm ci`, make the host packages available
to Node for integration tests. This local link is excluded from the release.

```sh
export DSH_INSTALL_DIR=/path/to/test-dsh
export DSH_HOME="$DSH_INSTALL_DIR/.dsh"
ln -s "$DSH_INSTALL_DIR/node_modules/@deepseek-ai" node_modules/@deepseek-ai
"$DSH_INSTALL_DIR/node_modules/.bin/dsh" web --dump-config > /dev/null
export DSH_BROWSER_TEST_BROWSERS="$DSH_HOME/browser-automation/browsers"
node --input-type=module -e 'import { installManagedChromium } from "./lib/backend.js"; await installManagedChromium(process.env.DSH_BROWSER_TEST_BROWSERS)'
# Required for the pnpm upgrade and rollback test
export DSH_BROWSER_TEST_PNPM=/path/to/pnpm/bin/pnpm.cjs
npm test
npm run test:native
```

The pnpm test uses pnpm 11.25.0 in CI and skips without a configured CLI.
Install a managed browser in the test home or point `DSH_BROWSER_TEST_BROWSERS`
at a managed browser directory. To run the browser fixtures with system Chrome,
set `DSH_BROWSER_TEST_BACKEND=chrome` and `CHROME` to the executable path.
The window tests need a display or virtual display.

`npm run test:native` runs the web UI with a mock model and a managed browser.
It generates a fresh web profile from the host template in `.test-runtime`.
It uses local ports 3181, 3198 and 3199. Keep logs, screenshots and test
directories out of releases.

## Tools

| Tool | Purpose |
|---|---|
| `browser_controls` | Show the user a card with a button that opens the browser |
| `browser_status` | Backend, profiles, your tabs, takeover state, image support |
| `browser_tabs` | list / new / select / close your tabs (popups from your tabs are yours) |
| `browser_preview` | Open workspace HTML in an isolated preview browser with optional local assets and a view in the side panel. `size` shows it at a phone or desktop size |
| `browser_navigate` | URL (http/https), back, forward, reload |
| `browser_observe` | Structured page observations, compact fields with `mode=form` (invalid fields first), text paging, and `mode=diagnostics` for workspace previews |
| `browser_act` | click, double_click, fill, clear, type, select (native and custom dropdowns: searches and scrolls their lists, refuses an ambiguous partial match), date (types the field's own format or works the site's calendar), check, uncheck, press, hover, scroll, fill_form — always against the latest observation id |
| `browser_upload` | Upload one authorized file (workspace or configured folders) with SHA-256 identity |
| `browser_dialog` | Answer alert/confirm/prompt/beforeunload |
| `browser_screenshot` | Saves a JPEG of the viewport, one element, 2–4 consecutive screens (`screens`), or the full page. Use `attach: true` or omit it for visual inspection when the model supports image input and screenshot attachments are enabled. Use `attach: false` for a saved file only, or `marks: false` for a clean image. |
| `browser_pointer` | Coordinate click/move/wheel from a fresh viewport screenshot |
| `browser_wait` | Bounded waits: text, text_gone, url, navigation, download, dialog, human_return |
| `browser_takeover` | Ask the user to take over a tab (sign-in without credentials, codes, CAPTCHAs, payments, visual controls) |

### Preview workspace HTML

Call `browser_preview` with `{"path":"media/demo.html"}` for a standalone page. For a page
with relative scripts, styles or images, put them in an output folder and pass
`{"path":"dist/index.html","assets_dir":"dist"}`. The preview reads those files
inside DSH Browser without starting an HTTP listener. Use the regular browser
tools and the remote browser viewer with the resulting tab. Reload after edits
and use `browser_observe` with `mode=diagnostics` for JavaScript errors,
console warnings and failed asset loads.

To check a layout, give a `size`: `{"size":"390x844"}` shows the open preview as wide and
high as a phone, `{"size":"1280x800"}` as a desktop window, and `{"size":"auto"}`
returns to the panel's own size. The page is not loaded again, so what was
typed or opened stays. The preview also reports horizontal overflow, broken
images, text with low contrast and controls that are invisible but take the
keyboard focus. **Preview checks on navigation** turns those reports off.

Each preview runs in a temporary browser profile of its own, with network
access blocked and none of your sign-ins. On Linux the graphics card draws it
like your other tabs, or software when there is no usable card. In desktop mode
that browser is its own window and takes your mouse and keyboard directly;
otherwise the side panel shows it. A conversation keeps one preview: opening
another closes the earlier one.
They serve regular, non-hidden files with supported web asset types, up to
32 MiB per file. Bundle third-party assets locally. Closing the preview or
disposing of its DSH session discards the profile and keeps the workspace files.

### Preview a project's own web server

For a project with a dev or start server (Vite, webpack, npm start), start the
server as a background job and call `browser_preview` with
`{"url":"http://127.0.0.1:5173/"}` (`query` adds URL parameters, as with
`path`). Only `http://` addresses on this computer are accepted: `localhost`,
`127.0.0.1`–`127.255.255.255` and `[::1]` (`0.0.0.0` means `127.0.0.1`).
The page opens in the same offline preview browser, with the same GPU drawing,
diagnostics and isolation from your sign-ins. DSH fetches each request from
that one address on the page's behalf; requests to other sites or other ports
are blocked and show in diagnostics. Redirects within the address are followed,
redirects elsewhere are blocked, and WebSockets stay closed, so live reload
(HMR) is off: reload the preview after edits. If nothing answers at the
address, the preview reports that instead of opening a blank tab. A preview
cannot move to another address; open a separate tab for other pages.

## Architecture

```
DSH host process                                   worker process (one per profile)
┌─────────────────────────────────────┐  IPC      ┌──────────────────────────────────────┐
│ browser_* tools (dsh-tools)         │◄────────► │ Playwright MCP 0.0.83                │
│ ownership, leases, observations     │           │   createConnection(config, () => ctx)│
│ native approvals (dsh-user-approval)│           │ persistent Chromium context          │
│ native attachments                  │           │   (playwright-core, same build)      │
│ Settings page + takeover routes     │           │ narrow read-only page inspection     │
│ (DSH route admission: signed in)    │           │ tab ids, downloads, user-input watch │
└─────────────────────────────────────┘           └──────────────────────────────────────┘
```

**Backend.** Microsoft Playwright MCP is the browser backend, used through its
official programmatic API `createConnection(config, contextGetter)` inside a
worker process. The worker launches the persistent Chromium context itself
(with the exact `playwright-core` build MCP depends on) and hands it to MCP.
Site policies still apply. See the [security notes](docs/SECURITY-REVIEW.md) for launch settings and limitations.
MCP provides the ARIA snapshots with element references and the ref-based
actions (click, type, select, file chooser, dialogs, tabs, coordinate clicks).
The worker adds only what MCP does not expose and the security model needs:
stable unguessable tab ids (MCP addresses tabs by index, which shifts when tabs
open or close), main-frame navigation counters for stale-observation checks,
download capture with SHA-256, narrow read-only inspection used for action
classification/approval fingerprints/validation messages, and detection of
the user's own clicks and key presses in the window. MCP is in-process inside the worker; there
is no MCP, CDP or VNC port. Only an allowlist of MCP tools is reachable, and
never `browser_evaluate`, `browser_run_code_unsafe`, cookie, storage,
network or console tools.

**Page access.** The agent sees a short reason when the main document
requires verification or authentication, denies access, rate limits requests
or has a server error. The tab stays open. Browser never reloads a challenge
on a timer, switches profiles or clears storage to resolve it. For essential
steps the agent can request the existing takeover card. After Done, observe
the page again to confirm the result. The status is per tab, kept in memory
and excluded from workspace previews. Inline widgets and ordinary loading
screens alone do not trigger a handoff.

A verification response can also be automatic. Browser waits up to five
seconds for it to clear, checking only the current document. It returns
`verification_pending` if the check is unresolved. A clear human prompt
and a visible, enabled control support `verification_required`. Waiting
never clicks controls or starts another navigation. In Advanced settings,
**Automatic verification wait (ms)** (`verificationWaitMs`) accepts 0 to
15,000. Zero reports the current state immediately. Repeated observations
of the same pending page do not start another wait.

**Runtime.** Profiles, the managed Chromium, evidence and screenshots live in
`$DSH_HOME/browser-automation/` (mode 0700), never in the plugin source.
Browser processes get a minimal environment (no API keys).
