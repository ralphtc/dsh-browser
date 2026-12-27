# Release checks

Build from a clean checkout of the release commit. Use synthetic data for
screenshots. Exclude session logs, browser profiles and credentials.

## Browser updates

1. Consult the [Chrome for Testing release index](https://googlechromelabs.github.io/chrome-for-testing/) and choose a stable build available for both Linux targets.
2. Download each archive directly from the listed Google storage URL. Verify its object checksum against the response metadata. Compute the SHA-256 digests independently on a second machine before publishing. Review the exact version and digests in `lib/browser-release.js` together.
3. On each supported architecture, test fresh installation into a temporary browser directory, repeat installation, failed update recovery and a real sandboxed launch. Existing browser directories are trusted local state. Never distribute one as a plugin dependency.
4. Check Chrome security releases regularly. Publish new pins promptly or advise use of a patched system browser. Google Chrome for Testing has no automatic updater.

## Source and package

- Run `npm ci --ignore-scripts` and `npm audit`. Review version changes, licenses and every new dependency.
- Follow the README for DSH test dependencies. Run `npm test`, `npm run test:native` and the offline installation smoke test.
- Run `npm run package:verify`. Inspect the complete archive manifest. Confirm all bundles, license files and the web entry point are present. Exclude host packages, local paths, profiles, caches and any symlinks.
- Import the packaged plugin in a clean DSH installation. Confirm workspace isolation, sandbox status, new approval defaults, saved-login opt-in, browser updates and mobile layout.
- Generate SHA-256 checksums of the final archives. Document the tested DSH, Node, OS and browser versions, migration steps, outstanding limitations and rollback procedure.

## Automation and publication

Prepare SECURITY.md while the repository is private. As soon as the repository
is public, enable private vulnerability reporting and verify the reporting path
before announcing the release. Check the issue forms and protect the main
branch. The verification workflow runs a clean install across four DSH Web
versions and the full suite on the two newest listed hosts. Successful builds
retain a package and checksum for seven days. Neither workflow publishes.

Run `npm run browser:check` for the daily Stable comparison. Run
`npm run browser:verify` for the Monday and manual archive checks.
Exit code 2 requests review of a changed Stable version. Investigate other
failures before changing any pin. No check modifies the source or installed browser.

Before upgrading, stop DSH and back up the web profile and browser data
privately. For rollback stop the host and restore the previous matching
profile, plugin and browser data together. Avoid opening newer browser data
with an older executable.
