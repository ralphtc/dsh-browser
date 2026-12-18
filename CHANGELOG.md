# Release notes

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
