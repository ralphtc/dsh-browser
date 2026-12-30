# Release notes

## Unreleased

- With a profile per workspace, browser sign-ins follow the original project
  when a chat moves into its own directory or a worktree. File uploads still
  use the validated working directory.

- Pulling down in an inbox or another list inside a page scrolls the list. The
  page reloads only when nothing under your finger can scroll up, and not on
  pages that use that movement themselves, such as maps.
- Lists inside a page scroll smoothly on slow connections instead of in jumps.
- Sites that scroll a part of the page instead of the page itself, as many feeds,
  chats, inboxes and dashboards do, now follow your finger at once like any other
  page. What is around that part stays where it is. Lists that snap from one item
  to the next still move with the live picture.
- Code boxes and rows inside a page no longer spill over what is below them while
  you scroll.
- Photos and thumbnails appear sooner while you scroll. A flick takes the page
  ahead of your screen, so the page loads what is there while your screen still
  glides, and what lies beyond the screen is refreshed more often.
- Several quick swipes in a row leave less empty space on connections with a long
  delay, above all in feeds that draw their posts only as you get to them.
- Scrolling on pages with many moving pieces, such as video sites and social
  feeds, no longer leaves white areas or square holes in photos and videos, and
  no longer shows a dark strip as if you had scrolled past the page.
- While you scroll, videos show their picture instead of a black or white box,
  and floating buttons and bars leave no blocks or copies of themselves behind.
- Frosted glass bars and headers look the same while you scroll as when the page
  stands still, and content that fades out at an edge no longer turns black.
- Scrolling with a finger no longer highlights what is under it or starts video
  previews there, which also saves data.
- Headers that a page slides away or takes along while you scroll no longer stay
  on the screen.
- Resizing your window no longer makes an agent miss. A page keeps its size while
  the agent may still click on its latest screenshot, says so if your window has
  another shape, and takes that shape just before the next screenshot.
- A click on a screenshot goes to the tab the screenshot is of, also when another
  tab has become current, and to the latest screenshot when the agent names none.
- Previews no longer add a card to the chat, since the side panel opens them itself.
  Cards remain for what needs you: help requests and approvals.
- On Linux the graphics card now draws previews too, like your other tabs. 3D
  pages, games and animations run smoother in them and hardly use the processor.
  Without a usable card they are drawn in software as before.
- The agent now sees buttons, links, headings and fields whose words contain a colon
  and a space, a `#` after a space, or curly braces, such as "Re: hello" or
  "Issue #12". They were missing from what it read before.
- The agent can press keys on a page where no field is selected, or where a button
  was clicked last. Games and sites with their own keyboard shortcuts now react.
- A page that stopped changing while its picture was on the way could stay
  without its last change, such as a photo that had just loaded, for about a
  second. It now follows at once.
- On a computer away from home, scrolling shows the page itself beyond the
  screen, as on a phone, instead of an empty area.
- Opening another page in a tab no longer restarts its live picture.
- Messages in the remote browser are shorter and plainer.
- Agents have two tools fewer to read about, which leaves more room for the
  task. `browser_qa` (page tests with traces, baselines and picture comparisons)
  and `browser_workflow` (saved checkpoints) are gone, with their settings. Saved
  values of those settings are ignored.
- `browser_preview` takes a `size`, such as `390x844`, to check phone and desktop
  layouts. On its own it resizes the open preview without loading it again. The
  automatic preview checks remain and also run after a resize.
- Sending the same form with the same content twice is still refused for 15
  minutes. `browser_upload` still refuses a changed file with `expected_sha256`.
- Checkpoint files of earlier versions stay in `browser-automation/workflows`
  until you delete them. Pictures of earlier page tests expire with **Keep
  submission evidence**.

## 0.64.0-rc.1

Sign in directly in the tab the agent is using, scroll more smoothly over slow connections and control picture quality from one menu.

### Navigation and sign-in

- We relaxed the sign-in flow so you can finish in the same tab with fewer handoffs. Open the tab from the agent’s card, sign in and choose **Done**. The agent checks the page again before continuing. Choose **Cancel** to skip the request. Your other tabs stay open.
- Chrome no longer uses its usual signal to tell websites that software launched the browser. This applies whether you or the agent controls the tab. Sites can still require verification or deny access. Existing approval settings for sensitive actions still apply.
- The separate, isolated sign-in window and its shortcuts are gone. Sign-in now happens in the shared tab. Check the destination and enter credentials on the page, never in chat. This also removes the sign-in flow’s dependency on GNOME Shell, PipeWire and GStreamer.

### Mobile controls and scrolling

- Swipe the tab strip to reach hidden tabs. On iPhone, tabs, the **+** button and panel controls respond again after you dismiss the keyboard.
- The address bar now opens a keyboard with a space bar and releases focus when you return to the page. Embedded forms open the appropriate keyboard only for text fields and keep the active field visible. The phone handles previous and next field controls.
- The viewer prepares nearby page content while idle, so swipes can show content immediately. Repeated flicks register even while the next frame is on its way.
- Fixed headers, bottom bars and floating controls stay together as you scroll. The view no longer jumps at page boundaries or when content loads above it.
- Accidental two-finger touches are less likely to zoom. Zooming out stops when the page fits the panel, and one finger can keep scrolling after a pinch.

### Picture quality and reconnects

- **View options → Picture** replaces the separate picture, live view and frame limit controls. **Auto** uses video remotely when available, detailed images on the local network and lighter settings when the browser requests data saving or reports a very slow connection.
- **Save data** prefers video even on local networks, limits updates to 10 frames per second and skips nearby page previews. Use **Load sharp frame** for occasional detail. **Sharp** always sends full images.
- Corrected video colors and fixed blank or shifted high-resolution images after scrolling. Zooming avoids restarting video when it would add no detail.
- Live video recovers more reliably after reloads, redirects, failed starts, new tabs and rotation. During a stall, scroll input carries over. Taps and keystrokes require a fresh view.

### Upgrading from 0.63.0-rc.5

The update keeps your browser profiles and saved logins. **Low data** becomes **Save data**, and **Full quality** becomes **Sharp**. The separate frame limit setting is retired.

This candidate targets DSH Web on Linux x64. DSH Desktop and ARM are unverified. Back up the web profile and browser data, then install the plugin `.tgz` through **Plugins → Add plugin**. Restart if prompted and refresh open viewers. To roll back, stop DSH and restore the previous plugin, profile and browser data together.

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
  type stays in sight above it, and a page shown small is magnified meanwhile.
  The arrows above an iPhone's keyboard go to the page's next or previous field.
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
