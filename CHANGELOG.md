# Release notes

## 0.63.0-rc.5

### Workspaces and sign-in

- Workspace moves refresh the directory used for uploads and saved logins.
  Two directories with the same session folder key and project name now
  stay in separate browser profiles. Existing profiles remain in place.
- A tab you open yourself now follows **Separate browsers** like an agent's
  tab, even if you open it before an agent used the browser. Before, such a
  tab could land in a temporary conversation profile, and a sign-in there was
  not available to the workspace's agents.
- Conversations in the same folder share one workspace profile, new ones
  included. The profile records its folder.
- If Linux blocks the sandbox of the plugin's own Chrome, an installed Google
  Chrome is used with its sandbox on. **Allow fallback without Chrome's
  sandbox** only applies when neither can start one.
- On Linux the side panel's browser is now a normal Chrome window without a
  screen: nothing appears on the desktop, no desktop is needed, and sites no
  longer see a headless browser. The graphics card draws it, or software when
  there is no usable card. It still reports that it is automated.
  **Browser presentation → Headless** runs without a window as before.
- **View options → Sign in to this site…** opens a separate browser
  for manual sign-in. Site verification requirements still apply. Sign in and press **Done**: the page opens again in
  the same tab, signed in. Nothing controls that browser, and agents cannot
  see or use it; they wait and use the login afterwards. It needs GNOME Shell,
  PipeWire and GStreamer on the computer running DSH, and opens a window on
  its desktop where they are missing.
- It starts where the tab was heading. **Sign in to sites** in Settings no
  longer starts at one fixed site. Both work in every browser presentation,
  report a browser that cannot open, and never open one without a sandbox.
- Finishing a sign-in no longer loses a login made in the last half minute.
- When an agent needs a login, its card in the chat has a **Sign in** button
  that opens this browser right away. The agent is told when you are done and
  goes on by itself. Agents now have clear steps for sites that need a login.
- All tabs of the profile come back after a sign-in, under the same ids and for
  the same agents. Before, only the tab you signed in from did, and an agent
  lost its tabs.

### Mobile layout and input

- A page that needs more width than the side panel or phone has is shown whole,
  only smaller, instead of cut off at the right. Pages that adapt look as
  before. Page zoom is **Auto** until you choose one; a chosen zoom, 100%
  included, is kept for that site.
- Closing a tab in the moment its page arrives no longer blocks the browser.
- On a phone, the keyboard comes up by itself when you tap a text field, also
  on an iPhone, and goes when you tap elsewhere or a new page opens. What you
  type stays in sight above it, a page shown small is magnified meanwhile, and
  a row of keys goes to the next field, moves the cursor, pastes or hides it.
- Words show on the page while a phone's keyboard or an input method is still
  writing them. Suggestions, dictation and deleting whole words work, and so
  does deleting in a field that was already filled in.
- On a phone, a flick scrolls on and slows down, and a swipe in from the right
  edge goes forward. Buttons are larger and the address bar has more room.
- Resizing the panel while a picture was being taken could leave the page at its
  old size, so clicks landed in the wrong place. Pictures and resizes now take
  turns.
- The composer's **+** menu no longer lists the browser, and the
  `/remote-browser` command is gone. Open **DSH Browser** as a new tab in the
  side panel instead.

### Live viewing on slower connections

- **View options → Live view** adds Auto, Low data and Full quality. Auto
  follows browser data-saving and network hints when available. Low data
  requests smaller pictures, checks tab status less often and lets you
  load a single sharp frame on demand.
- Set a frame limit of 5, 10, 15, 24 or 30 fps. Each browser remembers its
  own settings. A slower viewer receives the newest available picture
  instead of a backlog of intermediate frames. Viewers of the same tab
  share its capture resolution and keep separate frame limits.
- Collapsing the panel pauses its stream and status checks. Reopening the
  panel refreshes the view. Tasks in the tab continue while it is hidden.

In a [local scrolling test](README.md#how-much-data-does-it-save), Low data
at 5 fps reduced median JPEG stream traffic from 405,951 to 87,460 bytes
(about 78%) compared with Full quality on the same build. Both kept the
1280 × 800 page layout. The tradeoffs are less fluid motion and softer
text. Savings vary by site, codec and device.

### Fixes and compatibility

- The loading bar starts from the left on a new load or when switching
  to a tab with less progress. It no longer slides backwards.
- Fixed a download race that could leave an empty workspace file even
  though Chrome reported a successful transfer. The worker now waits for
  the file to be ready and reports the size of the bytes it read.
- Shared helpers replace duplicated browser and policy code. The managed
  Chrome version and runtime dependencies are unchanged from rc.4.
- Tested locally with DSH Web 0.3.0-rc.4 and 0.4.0-rc.1 on Linux x64.
  Desktop and ARM64
  remain unverified for this candidate. No settings migration is required.
  For rollback, stop DSH and restore the previous package and matching
  profile backup. See the [upgrade guide](docs/UPGRADING.md).

## 0.63.0-rc.4

A release candidate for DSH Web on Linux x64. This build updates packaging,
installation and documentation. Browser runtime behavior is unchanged from rc.3.

- The source installer stages supported pnpm upgrades offline and checks a
  frozen reinstall before replacing files. It keeps a rollback copy of
  previous lockfiles, package metadata and Browser files.
- The offline mailbox demo shows a draft being saved and reopened in Chrome.
  A browser test checks the saved text and desktop and phone layouts.
  Package checks verify the linked demo, screenshots and security instructions.
- Use the DSH plugin manager for new installations or custom profiles.
  Select the plugin `.tgz` on the DSH host. Chrome downloads separately on
  first use unless a compatible browser is already available.

### Upgrading from 0.62

- Back up browser data and read the [upgrade guide](docs/UPGRADING.md).
  Matching older workspace profiles are reused in place. Ambiguous matches
  can require a new sign-in. Saved approval rules remain in effect.
- Review sign-in, removal and intermediate form approvals. These default to
  Ask. The legacy shortcut is optional. Detected payments still require approval.
- Login hints and sandbox fallback are opt-in. Managed Chrome uses its native
  identity. Websites may handle authentication or verification differently.
- Managed browser downloads are pinned to Chrome for Testing 159.0.8154.112.
  A plugin upgrade preserves an existing working browser. Verify the plugin
  before updating Chrome separately.

### Scope

Linux ARM64 provisioning is experimental. Desktop, Windows and macOS have
not been validated. Automated scenarios use a local fixture site and a
scripted model. Site-specific sign-in and verification results can vary.
