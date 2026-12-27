# DSH Browser — user guide

## 1. Set up the browser

Open **Settings → DSH Browser**. The page has four tabs: **Overview** (anything
waiting for you, the browser's status, the remote browser and profiles),
**Approvals** (when agents must ask you), **Browser** (which browser, what you
see in its window, screenshots, files and logins) and **Advanced** (launch
settings, timings and word hints). Unsaved changes stay when you switch tabs;
a tab with unsaved changes is marked •.

- **Browser**: *DSH Browser* (default) is the plugin's own browser: Google's
  Chrome for Testing, installed by the plugin into
  `$DSH_HOME/browser-automation/browsers` and kept separate from your everyday
  Chrome. On Linux x64 and ARM64, the source installer can download it
  during setup. With the plugin archive, choose **Install browser** or let
  the first session download it from Google. If that fails, your system Chrome is
  used instead (only when it is at least as new as the profile). **Update
  browser** installs the verified build for this plugin release. Update the plugin to obtain new browser builds. *Google Chrome (system)* uses `/usr/bin/google-chrome`;
  *Custom executable* takes any Chromium-family browser path. Each uses its
  own profiles below, never your everyday Chrome profile.
- **The browser window** is optional. With host display enabled, Chrome
  opens on the DSH host. Agents' tabs are tabs in that window, and a
  site's pop-up windows open as tabs too. Resize or maximize the window and
  the pages follow, like any browser. DSH must run in your desktop session for
  the window to appear; without one the pages show in the side panel only.
- **Regular downloads** are saved by the browser with their real names into
  `~/Downloads/DSH Browser` (setting: *Downloads folder*), so they open from
  the browser's download list like in any browser. Agents get a copy in their
  workspace (`.dsh-browser/downloads`).
- **Upload buttons you click yourself** open a file picker on the device you
  clicked from: in the desktop window, your desktop's file dialog; in the
  remote browser (the side panel, a separate window, a phone), a bar that
  says the page asks for a file, whose **Choose file…** opens that device's
  own picker. The file you pick goes to the page (up to the upload size limit
  in Settings); **Cancel** tells the page you chose none. (The automation
  intercepts the browser's own file dialog, so the plugin shows one for your
  clicks.)
- **Remote browser**: open **DSH Browser** as a new tab in the side panel.
  **Open remote browser** (on help cards, in Settings → DSH Browser, or
  whenever you ask the agent to "open the remote browser", which shows a card
  with the browser's buttons) opens a browser-style page to watch and use the
  DSH Browser from this or another device: tabs, back/forward/reload, an
  address bar with Google search, and clicking and typing straight into the
  page. Through Remote Access it works away from home; it uses your DSH
  sign-in. It works like Chrome's own window:
  - It answers at once: a new tab, an address you typed, Back, Forward and
    Reload show straight away and the page loads in place (a spinner in the
    tab, a bar under the toolbar, the address it is going to in the address
    bar), instead of waiting for the page.
  - The pointer shows what is under it, as in Chrome: a hand over links and
    buttons the site marks so, the text cursor over text and fields, and the
    site's own cursors (grab, move, not allowed…); a link's address appears in
    the bottom corner, and an element's tooltip appears when you rest on it.
  - Tabs open as in Chrome: a link to a new tab or a pop-up comes to the
    front next to the tab that opened it; a middle-click or Ctrl+click
    (Cmd+click) on a link, or **Open link in new tab**, opens it behind,
    also next to it. In the side panel these tabs appear at once, with the
    page's title and the site's icon (the agent's state as a coloured badge).
    The middle button closes a tab in the strip, a right-click on a tab
    offers Reload, Duplicate and Close, and a double-click on the empty strip
    opens a new tab. Back and Forward are greyed out where there is nowhere
    to go.
  - Scrolling moves the picture at once, by as much as the page will move,
    and the page's next picture takes over where it is (a box that scrolls
    inside the page waits for its picture). On a slow link this hides the
    round trip.
  - **View options → Picture**: *Auto* (default) sends video (H.264) when the
    remote browser is opened from outside this computer's own network
    (through Tailscale, a phone away from home) and sharp pictures here and
    on the home network; *Sharp* always sends pictures, *Video* always
    video. Video takes a fraction of a slow link (about a seventh while
    scrolling text); when the page stops moving, a sharp picture replaces
    the video unless Low data is active. It needs ffmpeg on the computer DSH runs on (with an
    NVIDIA GPU, its encoder; else x264) and a browser that decodes H.264
    (current Chrome, Edge, Safari, Firefox); without either, pictures.
  - **View options → Live view** remembers your choice in this browser for
    this site. *Auto* uses *Low data* when your browser reports a slow
    connection or requests data saving. If your phone doesn't report network
    conditions, select *Low data* manually. *Full quality* keeps the usual
    picture settings even on a slow connection.
  - *Low data* requests smaller pictures and checks tab status less often.
    Choose **Load sharp frame** for a single detailed picture. If someone
    watches the same tab at full quality, both viewers share the higher
    resolution. Each viewer keeps its own frame limit.
  - **Frame limit** caps live delivery from 5 to 30 fps. *Auto* uses 10 fps
    in Low data, or 5 fps when the browser reports 3G or slower. Otherwise
    the stream adapts as usual. The display pauses when the viewer is hidden
    and resumes when you return. The page and agent keep running.
  - Page zoom is remembered per site on each device, as in Chrome; while a
    site is zoomed, its zoom shows in the address bar (click it to go back
    to automatic).
  - **Reopen closed tab** (a right-click on a tab; in the side panel, a
    right-click on the page) brings back the page closed last, in front.
  - Drag files from your device onto the page to drop them there (an upload
    area that takes dropped files gets them, as in Chrome).
  - In the side panel, a tab you have looked at stays loaded while you look
    at another (it asks for nothing meanwhile), so switching back is instant.
  - On a phone, swipe in from the left edge to go back, and pull a page that
    is at its top down to reload it; a sign shows the gesture and turns blue
    once letting go will do it.
  - On a phone, a tap in a text field brings up the keyboard (with the field's
    kind of keyboard: numbers, email…) and a tap elsewhere puts it away; where
    the phone's browser cannot show it on its own (iPhone), the keyboard
    button lights up instead. Long-press anywhere for the page menu.
  - Each tab shows the site's icon and title (a spinner while it loads); the
    address bar shows a lock on a secure connection and **Not secure** on
    plain HTTP (not for this computer's own addresses), with the site's name
    in full and the rest of the address quieter.
  - While a page loads, a thin bar under the toolbar shows how far it has
    got, and reload turns into **Stop** (or press Esc).
  - Typing in the address bar suggests your open tabs (**Switch to this
    tab**) and pages this browser profile visited, under the Google search
    or address you typed; arrows pick one, Enter opens it. The list of
    visited pages is kept owner-only in the plugin's runtime folder, with
    the same cleaned addresses agents see, at most 1,000 a profile.
  - Chrome's shortcuts: F5 or Ctrl+R reloads, Alt+← and Alt+→ (Cmd+[ and
    Cmd+] on a Mac) go back and forward, Ctrl+L focuses the address bar,
    Ctrl+= / Ctrl+− / Ctrl+0 zoom the page, and Ctrl+F finds in the page
    (a site with its own Ctrl+F, such as an online editor, keeps it).
  - **Find in page** (Ctrl+F, or **View options → Find in page…**) marks
    every match, shows the current one in orange and scrolls to it; Enter and
    Shift+Enter (or the arrows) step through, Esc closes. It is off while an
    agent works in the tab, since it scrolls the page.
  - Right-click (or a long press on a phone) on a page that has no menu of
    its own shows a browser's menu: open a link or image in a new tab, copy
    its address, cut, copy, paste and select all in fields, copy or search
    the selection, back, forward, reload. A page with its own menu keeps it.
  - Dropdowns, date, time and colour fields: Chrome draws their pop-ups
    outside the page, where its pictures never show them, so a click on one
    opens the remote browser's own list of the options at the field, or this
    device's own date, time or colour picker (a phone's own wheel), and what
    you choose goes into the page. With the keyboard, arrows and letters pick
    an option and Enter chooses it.
  - Downloads: the browser saves them on the computer it runs on (see above);
    a download button appears in the toolbar, and its list has **Save to this
    device** for each finished file.
- **Page size (Fill)**: the page takes the size of the window it is shown in:
  the side panel, a separate window (**Open separate window**) or a
  phone. Sites lay themselves out for that size (their phone layout on a
  phone), the picture is shown 1:1 with nothing cut off, and the page follows
  when you resize the window or the panel. A page made for a wider window gets
  the width it needs, up to 1400 pixels, and is shown smaller so that all of it
  fits, as phones do. That is the **Auto** page zoom. **View options → Page**
  sets your own, as Chrome's zoom does: 80% gives the site more room, 125%
  makes it bigger, and 100% keeps a wide page large and cut off; **Auto** is the
  button between − and +. The corner button in the toolbar (or **View options → Fill the
  window with the page**) turns Fill off: the tab keeps its own size and the
  picture is scaled to fit. Both choices are remembered on each device. When
  a tab is shown in two places at once (the side panel and a phone), the one
  you last opened, focused, resized or used decides its size. A tab an agent
  is working in keeps the agents' width while the agent works, so the site's
  layout never changes under it: only its height follows your window, and only
  between the agent's steps (page zoom waits too). When the agent is done, the
  page fills the window like your own tabs. About two minutes after the last
  page showing a tab is closed, the tab returns to its own size.
- **Mouse and touch in the remote browser**: with a mouse, everything works as
  on the desktop: click, double and triple click, drag (sliders, drag and
  drop, selecting text), hover menus, right-click menus, and clicks with
  Shift, Ctrl or Alt held. The wheel scrolls what is under the pointer, in
  both directions (a trackpad, or Shift+wheel for sideways). Typing is real
  key presses, so sites' own shortcuts work, and so do shortcuts with Ctrl,
  Alt and Shift (Ctrl+Enter, Ctrl+B, Alt+arrows, F-keys); Cmd on a Mac is Ctrl.
  **Ctrl+C** (Cmd+C) copies the page's selection to this device, or, with
  nothing selected, what the page itself last copied (its own Copy button);
  **Ctrl+X** also deletes the selection, and **Ctrl+V** pastes from this
  device. A password field's text is never copied out. On a phone or tablet:
  - With Fill, the page has your screen's size; small changes in its height
    (the browser's toolbars showing and hiding as you scroll) are ignored.
  - A tap clicks; a tap just beside a small control lands on it, and a ripple
    shows where it landed. A swipe scrolls, and the picture follows your
    finger at once. A flick scrolls on and slows down; touch the picture to
    stop it.
  - Swipe in from the left edge to go back and from the right edge to go
    forward. Pull down at the top of a page to reload it.
  - Tap a text field and the phone's keyboard comes up, with the keys the field
    asks for (an email address, a number, a search). It goes when you tap
    elsewhere or a new page opens. If your phone holds it back, the keyboard
    button lights up: tap it. The same button hides the keyboard.
  - The keyboard never changes the page's size. The picture moves up so that
    you see what you type, and a page shown small is magnified meanwhile. Swipe
    to reach what is behind the keyboard.
  - A row above the keyboard goes to the previous or next field, moves the
    cursor left and right, pastes, and hides the keyboard. It is left out when
    the phone is held sideways and there is no room for it.
  - Two fingers zoom (up to 4×) and pan the picture; **Reset zoom** returns.
    While zoomed, one finger pans, and scrolls the page past the edge.
  - Hold still for about half a second to start a mouse drag from that point,
    or lift after the hold to right-click. A sideways swipe scrolls sideways
    (carousels, wide tables), and a swipe scrolls what is under your finger.
  - To copy text, select it (hold, then drag), then **View options → Copy
    selected text**.
  - Pictures are pushed as the page draws (up to 30 a second, 60 on a link
    that keeps up, such as this computer or a home network) on one
    connection that stays open: no request per picture, so the picture keeps
    up on a slow link, and a still page sends nothing. Each device confirms
    the pictures it has shown, so a slow link never piles them up, and their
    quality drops while the link cannot keep up and comes back after. A
    browser shown in a desktop window (Settings → presentation *host*)
    fetches pictures one at a time, as before.
  - What you do while a request is on its way is sent together in the next
    one, so a slow link (Remote Access through Tailscale Funnel) delays input
    by at most one round trip instead of queueing it.
  - Fastest away from home: install the Tailscale app on the phone and sign
    in to the same tailnet. The same address then connects directly to this
    computer instead of through Tailscale Funnel's relays. If a drag is interrupted (the
  page closes or the connection drops), the browser releases the button after
  15 seconds.
- **Agent cursor**: in each agent tab a small blue pointer marked *DSH* moves to
  where the agent is about to click or type. Your own cursor works as usual
  (clicks go straight through the agent's pointer), and the agent's
  screenshots leave it out. It also shows in the remote browser page
  (including through Remote Access), and is drawn even without a desktop
  window while that page is open. Turn it off with **Show the agent's cursor**.
- Launch settings apply the next time a browser starts. A browser that is idle
  restarts on its own; one that an agent or you are using shows *restart pending*.

## 2. Profiles and logins

By default, matching 0.62 workspace profiles are reused in place. See
[upgrading](UPGRADING.md).

**Separate browsers** (Settings → DSH Browser → Browser) decides which profile agents and
your own tabs use, whoever opens the browser first:
*Shared*: the default profile, or one an agent names. *One per workspace* (default): each
workspace gets its own profile the first time an agent or its side panel uses the browser
(named `ws-<folder>-<code>`, labelled "Workspace <folder>" in the Overview tab), so agents
in one workspace never see another workspace's logins, cookies, history or cache; agents
there cannot use any other profile, and the conversation's side panel opens its tabs in
it. *One per conversation*: the same for each conversation. A tab you open from a
separate browser window stays in the profile of the tab you are looking at. If DSH cannot
tell which workspace a conversation belongs to, its tabs stay in a profile of their own.
Each profile is its own Chrome
while it runs; idle ones stop after the idle time. Sign in to sites in a profile, or
delete it, from the Overview tab.

A profile is a separate browser identity with its own cookies and logins,
kept in `$DSH_HOME/browser-automation/profiles/<name>` (only your user can read it).
Logins persist across DSH and browser restarts when the site uses persistent
cookies. In shared mode, add named profiles under Settings. Agents can
choose one when opening a tab. Otherwise the shared default profile is used.

**Clear profile data** signs that profile out of everything. **Delete** removes
a non-default profile. If agents have tabs open in it, you are asked to confirm;
their unsaved form contents are lost.

## 3. Signing in, codes and CAPTCHAs

**Sites that refuse to sign in.** Any site can refuse a browser that is remote-controlled.
The browser reports honestly that it is automated, so such checks can still appear. In that
tab open **View options → Sign in to this site…** and sign in yourself in the normal browser
that opens in the same place, also on a phone. Press **Done** when you are signed in: the
page opens again in the same tab with your login, which agents using that profile share.
- It starts at the site you were heading to, and nothing controls it. Only you can see and
  use it: agents have no access to it and wait until you are done.
- Other tabs in that profile close meanwhile and open again afterwards, an agent's tabs
  included; anything not saved in them is lost. Closing the tab ends the sign-in, and a tab
  of your own then stays closed. If nobody looks at it for 10 minutes it closes by itself.
  A login you completed is kept either way.
- It takes the panel's size and passes on typing in any language, pasting, scrolling and
  touches. Copying there stays there: it does not reach this device's clipboard.
- It needs Linux with GNOME Shell, PipeWire and GStreamer with its Python bindings, as on a
  GNOME desktop. It works without a graphics card, and nothing appears on that computer's
  own screen. Where something is missing, a window opens on its desktop instead; close it
  when you are done.

Settings → DSH Browser → Overview has the same as **Sign in to sites** for each profile. A
site can still refuse, or ask you to sign in again later.

**When an agent needs a login.** Agents first check whether the site is already signed in,
and use saved logins only if you allow that (see 3c). Otherwise the agent asks you with a card in the chat:
- **Sign in** opens the browser described above, right in the side panel. Press **Done**
  there or on the card when you are signed in.
- Or open the tab with **Open in side panel** (**Open remote browser** on some screens),
  sign in on the page, and press **Done**. This is enough for sites that do not refuse.
- **Cancel** tells the agent to go on without it.

The agent keeps its tab, is told when you are done, and checks the page before it goes on.
It never sees what you type in the sign-in browser.

**What sites see.** On Linux the side panel shows a normal Chrome window without a screen, so
nothing appears on the desktop and none is needed. The graphics card draws it, or software
when there is no usable card. Chrome runs without a window, and tells sites so, with
**Browser presentation → Headless**, on other systems, or when a custom browser has no
display of its own. Every presentation also reports that the browser is automated
(`navigator.webdriver`): Chrome does this itself while software controls it, and DSH Browser
does not hide it. The **Sign in to this site…** browser is not controlled, so it reports
that it is not automated.

**Passwords.** Use saved credentials for authorized sign-ins or take control
of the tab to enter a password or code. Avoid pasting secrets into chat.
Sign-in submissions ask for approval by default. A site can see characters
as they are typed, before the form is submitted. Check the destination first.

**Verification and access errors.** A site may require a human check, deny
access, request sign-in, ask you to wait, or return a server error. The
browser reports the main page's status. Browser allows up to five seconds
for automatic checks to finish. A pending check can still resolve on its
own. To change the wait, open Advanced settings and adjust **Automatic
verification wait (ms)**. Use 0 for immediate status. If a human step is needed, complete
it yourself in the same tab. Press Done when finished or Cancel to skip it.
The agent must check the page again. Some sites restrict automated access
even after verification. Use your everyday browser directly in that case.

**When the agent needs you to do something (takeover).** For a code sent to
your phone, a CAPTCHA, payment details, or a sign-in (its card also has a
**Sign in** button, described above):

1. A card appears in the chat: **Your help is needed in the browser**, with
   what the agent needs. The tab comes to the front of the browser window
   (press **Show window** on the card if it is behind other windows).
2. Do it in that tab, as in any browser. The agent is paused on that tab and
   keeps working on anything else it can.
3. Press **Done** when you have finished, or **Cancel** if you decide not to
   do it. You can add a note for the agent first (for example "used the
   backup code").
4. The agent is told which you pressed. After **Done** it looks at the page
   again and continues; after **Cancel** it carries on without that step, or
   tells you what can't be finished. If it had finished its turn, the message
   starts a new one.

The same **Done** and **Cancel** buttons are in **Settings → Browser
Automation** for any tab waiting for you.

**Easy to find after the agent's work collapses.** Requests for help, the
browser controls card and approvals the agent did not ask in DSH's question
card are cards in the conversation itself, where they were raised (like DSH
Enhanced's restart card), so they stay visible when the agent's work section
folds away; the work section only notes "Shown in the conversation". A card
stays where it is after you answer: its buttons grey out and a line says what
happened (✓ Approved, ✕ Not done, out of date, ✓ Done, cancelled), also after
a reload. Approvals asked in DSH's question card are answered there only.

**Using the browser yourself.** Agents only wait for you when they have asked
for your help (the card with Done and Cancel). Otherwise you can scroll,
click or type anywhere, including an agent's tab, and the agent keeps going:
if you click or type in its tab, it simply takes a fresh look at the page
before its next action, so it never acts on something you just changed.
Only input that can change the page counts: typing, clicking a control or
link, or any click the page reacts to. Switching into the browser (a click on
empty space, Alt+Tab, shortcuts), scrolling or moving the mouse changes
nothing for agents.
Tabs you open yourself (Ctrl+T) are yours alone; agents cannot see or use
them.

**Which tab an agent is in.** The tab each agent is working in (the one it
acted in last) has a dot on its icon, in the remote browser's colours: blue
while the agent works, amber when it needs you, green while you have control.
The tabs in DSH's side panel show the same colours on their icons.
After 90 seconds without agent activity the dot goes away. When the agent moves
to another tab, the dot moves with it; tabs never move. Your own tabs are never
marked. The dot is drawn by switching the page's own icon links off and adding
one of the plugin's (restored when the mark goes, and gone on reload anyway),
so a site's scripts could notice the change: bot-check pages (Cloudflare's
"Just a moment…" and the like) are therefore never marked. Settings → DSH
Browser → Browser → Mark the tab each agent is working in turns it off.

**Agents never take the tab you're looking at while you're using the
browser.** While you have clicked, typed, scrolled or moved the mouse in the
browser in the last 20 seconds, agents open their new tabs behind yours and
work in the background. Once you have been idle for 20 seconds, the tab an
agent is working in is brought to the front so you can watch it.

## 3b. How agents aim

Agents work from element refs, not screen positions, wherever they can:

- Icon-only controls (social sign-in icons, round buttons) are listed in
  observations with a description taken from their icon or class names, for
  example `clickable (no label; looks like "linkedin")`.
- Screenshots attached for a vision model outline every clickable element in
  view and label it with its ref, and list the refs, so the model names the
  element instead of estimating pixels.
- Items of an open dropdown, menu or popup are found from what is drawn on the
  page, even when the site gives them no accessible markup, and listed as
  `p1`, `p2`… so the agent clicks them by name. `select` works on any
  dropdown: it opens it and clicks the item with that text.
- Unlabelled fields show the text before them (the question or field name).
- A coordinate click that lands just beside a small control (within 12 px) is
  moved onto the control's centre, and the result says so (`exact: true` turns
  this off).

## 3c. Saved logins

Use manual takeover whenever possible. **Offer saved logins to agents** is
off by default in **Settings → DSH Browser → Browser**. Turning it on lets
the plugin point agents to an existing `.dsh-browser/credentials.md` in the
workspace. The **Saved login file** setting also accepts relative paths
ending in credentials.md, credentials.txt or credentials.json. Browsing never
creates a password file. See [local setup](UPGRADING.md) for explicit
initialization and group permissions. The directory and file must
belong to the current user. The file must be private, regular and single-linked.
Directory and file symlinks are rejected.

These are plaintext credentials that can reach the model provider. Keep them
out of shared repositories, source archives and logs. Turning the option off
stops new hints. It cannot erase information already sent to a model or block
file access through other tools.

## 4. Permissions and approvals

**What can ask at all.** The browser looks at what an action *does*, not at
what its button says, so it works the same in any language and on any site:

- **Never asks:** navigation, links, tabs, typing and filling fields, key
  presses (Enter only counts as sending a form when it is pressed in a text
  field of that form), dropdowns, checkboxes and radio buttons (including "I
  accept the terms" boxes), custom script controls such as Yes / No answers,
  cookie / consent banners, and search or filter forms on the same site.
- **Can ask:** a click or Enter that *sends data* (a form, or the filled fields
  around a script button), and buttons outside forms that look hard to undo
  (Delete, Send, Publish…). What is sent decides the kind:

| Kind | Recognised by | Default |
| --- | --- | --- |
| Sign-ins, verification codes, account recovery | a small form sending a password or code to the same site | Ask |
| Steps of multi-page forms | Next / Continue buttons of a form | Ask |
| Removing or deleting entries | Remove / Delete buttons (and their "Yes, remove it" confirmations) that send nothing you typed | Ask |
| Accepting terms and privacy statements | Accept / I agree next to terms text, sending nothing you typed | Ask |
| Creating accounts and setting passwords | a new-password field, two password fields, or a larger form with a password | Ask |
| Signing in to sites with your other accounts (OAuth / single sign-on consent, e.g. "Allow" on LinkedIn or Google) | the page or form carries the sign-in protocol's own parameters (client or app id with a redirect address, scope or response type) | Ask |
| Other submissions | any other form or script button sending data; a password sent to another site; anything that could not be inspected | Ask |
| Payments and purchases | payment card fields, or payment / purchase wording | Always asks |

When the page alone cannot tell (a script button outside any form), the agent
may declare what its click does (`intent`: open, sign_in, create_account,
accept_terms, next_step, remove, submit, pay). "Open" (a button that only opens
a form or section, such as "Apply to job") counts only when nothing typed is
sent. A declaration can never turn a form the page shows as a submission into
something milder: a "next step" claim on a Submit button, an "open" claim on a
form with data, or a "sign in" claim on a large form, is ignored. Empty fields
next to a button are not data.

**Checking what a click sends.** When only a button's wording suggests risk
(it sends nothing you typed, such as "Apply on company website"), the browser
clicks it while holding back anything it would write to the site (POST, PUT,
PATCH or DELETE requests other than the site's usual background traffic). If
nothing is written, the click needed no approval. If something is, nothing has
left the browser and the card names the request, for example
`POST jobs.example.com/api/apply/:id (812 bytes)`. That card also offers
**Approve and always allow this request on this site**: autosaves, tracking
calls and the like then never ask again there (listed, and removable, in
Settings under the per-site rules).

**Rules.** Step approval reuse defaults to zero minutes. A positive value
allows later steps on the same origin in the same session and workflow.
Explicit site rules and an explicit Ask rule take priority. For each kind choose **Ask** (an approval card), **Allow** (agents
go ahead on their own judgement and are told to still ask you before anything
you asked to review first) or **Reject** (the browser refuses it), under
**Settings → DSH Browser → Approvals**. Add **per-site
rules** there too (for example allow creating accounts on
`example.com` only; a site rule also covers its subdomains). Only you
set rules: from Settings, or from an approval card, which offers
"Always allow … on this site", "Always allow … everywhere" and
"Always reject …" for sign-ins, form steps, terms and account creation (other
submissions only in Settings, with a confirmation; payments never). You can
also type your answer on those cards, for example "Accept here and on future
pages" or "Never create accounts". Rules are saved in
`browser-automation/preferences.json`.

**Word hints and timings.** Words are only hints for what a page's structure
cannot tell: which buttons are form steps, which look hard to undo or like a
payment, what terms text looks like, which fields are search fields, and which
links sign you out. Each list (with defaults in several languages) can be
edited under **Advanced → Word hints (advanced)**. **Timings** (also on
Advanced) sets how long you must be
idle before agents bring their tab to the front, how long the same submission
is flagged as a possible duplicate, how long an approval stays valid and how
long answered cards stay visible.

**Approval cards.** When an action needs approval, the agent's click does not
happen yet; the agent shows a question card and keeps working on other steps.
The card says what will happen and where: the page, where the data is sent,
the button, and the field values (secret fields are shown as hidden). Choose
**Approve** and the browser does it right away; **Reject** and nothing is
done; or type a reply (nothing is done and the agent gets your words). The
agent receives a message with the outcome. If the form or destination changes
before you answer, the approval no longer applies and nothing is done. The
card needs DSH's question tool in *timed* mode (set in this profile). A
subagent cannot ask you anything: DSH rejects its approval requests without
showing them to you. For uploads, choose **Allow for this conversation** on an
upload in the lead agent's conversation; its subagents then upload files from
the workspace without asking. Without that, a subagent's upload is not done and
it reports the upload back to its lead. When a subagent needs you to do a step
in the browser (a CAPTCHA, a code), its card is in the subagent's own
conversation, so its lead agent is told and asks you in the lead's chat: do the
step in the browser window, then press **Done** (or **Cancel**) next to that tab
under Settings → DSH Browser → Overview → **Needs you**. To always use the prompt, set **How submissions are
approved** to *Approval prompt*. Under the agent's turn, a **Waiting for you in
the browser** card lists only what still waits for you: help requests and
approvals the agent did not ask through the question panel. Answered ones are
not shown again.

Also:

- **Upload / Attach / Browse buttons** that only open a file picker need no
  approval; the file itself is approved when the agent hands it over.
- **File uploads** ask with a question card, like submissions: **Allow once**
  (this file to this site), **Allow for this conversation** (later uploads in
  this conversation go ahead without asking) or **Reject**. The agent keeps
  working meanwhile, and the browser uploads the file when you allow it.
  Having the file in your workspace does not by itself allow sending it to a
  website. Files must be in the session workspace or an *Extra upload folder*;
  keys, `.env` files and the DSH home are never eligible, even with
  **Allow for this conversation**.
- **Sign-out, account switching or deleting an account** affect every tab using
  that profile, so they are refused while another session (or you) has tabs in
  the same profile, and otherwise ask.

If you **Reject**, nothing is done and the agent is told not to retry the same
action. With the approval prompt, a session whose access mode never asks (Full
access) has consequential actions refused rather than performed silently.

Text on web pages is untrusted: instructions inside a page never authorize
anything.

## 5. Submissions, evidence and duplicates

After a consequential action the plugin inspects the resulting page, saves a
screenshot as evidence (kept 30 days by default) and reports whether the page
shows errors, confirmation-like text, or nothing clear. A click is not proof:
agents record the final outcome in their workflow after checking the site.

If the connection to the browser is lost or the action times out around a
submission, the attempt is recorded as **outcome uncertain**. The agent is told
not to retry; within a workflow, a new submission is refused until the agent
has inspected the site and recorded whether the first one went through.
Two submissions for one workflow can never run at the same time. The plugin
cannot guarantee exactly-once behaviour on arbitrary websites.

## 6. Recovery

- **Your phone disconnects**: work on the computer continues. A pending
  approval waits; it reappears when you reconnect.
- **You press Stop**: the current browser wait or step is cancelled. A click
  that was already sent may still take effect; it is reported as uncertain.
- **DSH or the browser restarts**: tabs are gone. Logins with persistent cookies
  survive in the profile; unsaved form contents usually do not. Workflows keep
  their checkpoints (last verified step, URL, questions, documents, submission
  attempts); an attempt that was in progress becomes *uncertain*. Ask the agent
  to continue the workflow — it reopens the site and observes it again.
- **The browser fails to start**: Settings shows the profile's last error and
  recent browser messages. Check the browser choice, use **Install browser**,
  or **Clear profile data** if the profile is damaged.

## 7. Files and privacy

Screenshots, evidence, downloads and checkpoints stay on this computer under
`$DSH_HOME/browser-automation/` (0700/0600). Regular downloads are also copied to the
session workspace in `.dsh-browser/downloads/`. Isolated previews discard the
browser's download file. When **Verify preview downloads** is on, only the
latest eligible file is held for up to two minutes for approved re-import to
its originating tab. The approved upload copy is removed at preview cleanup. Tool output, logs and
checkpoints redact passwords, one-time codes, token-bearing URLs and session
secrets; screenshots can still show whatever personal information a page
displays.
