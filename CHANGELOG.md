# Release notes

## 0.63.0-rc.5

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
- Tested locally with DSH Web 0.3.0-rc.4 on Linux x64. Desktop and ARM64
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
