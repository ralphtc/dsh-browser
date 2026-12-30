# Upgrading from 0.62

## Before you install

1. Run `npm run install:dsh -- --check` in the source folder. Use
   `--dsh-home /path/to/home` and `--profile web` if needed. This reads the host
   manifest and default runtime. Check custom directories separately. Record
   **Separate browsers**, saved allowances and any custom login location.
2. Let active tasks finish. Close browser windows and stop DSH. Keep a private
   backup of the DSH web profile and browser runtime, including external
   profile directories. Never commit backups or test logs.
3. Use one installation method. For a host-managed bundle, use the plugin
   manager to replace the package. For source installs, follow the README,
   then run `npm run install:dsh -- --no-browser` to keep the existing browser.
   The source installer recognizes host bundles and avoids a duplicate patch.
   It stages the new package, saves the previous plugin and configuration on
   upgrade, and reverses failed replacements. The plugin manager has its own
   installation behavior. Restart DSH.
4. Check Overview and open a familiar workspace with a harmless read-only
   task. Verify logins and approvals before resuming any workflow. Update
   Chrome separately after validating the plugin. Browser data updated by a
   new Chrome version can be incompatible with older Chrome builds.

## Package manager compatibility

Prefer **Plugins → Add plugin** for any profile managed by DSH. The source
installer supports an initialized profile without package-manager state or
a standard DSH hoisted pnpm 11 profile already using a local Browser archive.
For the latter, put the same pnpm version on PATH or set `DSH_BROWSER_PNPM`
to the absolute path of its trusted `pnpm.cjs`. Keep DSH stopped throughout.

The installer needs all local plugin archives in the profile. It checks their
digests against the existing lock, rehearses the upgrade offline, runs a frozen
install with scripts disabled, and checks that unrelated package locations and
resolutions stay unchanged. It replaces both locks and the Browser entry in
the hoist metadata. It refuses custom or incomplete layouts. Use the plugin
manager if the installer declines. Do not delete lockfiles to force an install.

## Profiles and rules

- **Browser → Reuse matching 0.62 workspace profiles** starts enabled.
  An existing newer profile wins. Otherwise the directory name, workspace
  key hash, full label, ownership and profile structure must match. Short
  hashes alone never grant access. Missing, moved, ambiguous or truncated
  matches can require a fresh sign-in. The resolver never copies cookies.
  Turning reuse off and starting a new profile makes that profile take
  precedence even after turning reuse back on. Stop active work first.
- If you previously relied on the implicit shared profile, select **Shared**
  and your original profile only if you trust all workspaces with its logins.
- Saved global rules, site rules and request exceptions persist. For older
  workspace profiles **Approvals → Apply 0.62 defaults** offers to set
  sign-ins, form steps and removals to Allow wherever no explicit global
  approval rule exists. Review this choice even if an old configuration
  disabled automatic steps. Site rules still win. Change each category to
  Ask to revoke. Detected payments still ask.
- For fewer prompts with narrower permissions, allow steps for a trusted
  site (including subdomains), or set a short reuse window with the default
  step rule. Explicit Ask prevents reuse. The old 30-minute setting is
  available. It has no effect when steps already run automatically.
- The browser uses its native identity. Verification prompts and access
  decisions can differ from older releases. Take over for human checks.

## Optional local setup

Run from a prepared checkout or the installed plugin directory. These commands
are local maintenance operations. Agents receive no new browser tools.

| Command | Effect |
| --- | --- |
| `npm run setup:local -- sandbox` | Test a temporary sandboxed launch of the managed browser. Append its browser directory for a custom path. |
| `npm run setup:local -- desktop` | Register an icon for host windows in the current Linux user's data directory. Existing entries stay untouched. |
| `npm run setup:local -- logins /absolute/workspace` | Create a blank, private `.dsh-browser/credentials.md` with a local ignore rule. Leaves existing private files alone. |

**Credentials.** Prefer manual sign-in. Creating a template does not enable
hints. Only turn on **Browser → Offer saved logins to agents** when plaintext
access by agents and the configured provider is acceptable. The plugin hints
at the path. It never automatically records new passwords. Existing custom
files must be owner-only, single-linked and named credentials.md, credentials.txt
or credentials.json under the workspace. Use simple directory names containing
letters, digits, dots, underscores and hyphens. The old value `off` still
suppresses hints. Confirm that login files are excluded from version control,
including already tracked files.

Group-writable workspace roots are refused unless you explicitly trust their
group. Only for trusted groups, append `--trust-group` to the login command
and enable **Trust group-writable workspace roots** separately for hints.
That setting applies across workspaces. It requires your ownership and group
membership. Private subdirectories remain required. World-writable roots are
always refused. No command changes permissions on existing project files.

**Linux.** If AppArmor restricts user namespaces, a successful sandbox test
requires no action. On failure, the plugin uses an installed Google Chrome with
its sandbox on, if that version can open the profile. Chrome upgrades the
profile then, so an older browser cannot open it afterwards. Without a usable
Google Chrome, check denial logs with the administrator. No system policies are written. Desktop
icon registration creates `applications/dsh-browser.desktop` and
`icons/hicolor/scalable/apps/dsh-browser.svg` below the user data directory
(usually `~/.local/share`). Remove only files created by this command to undo
it. Some desktops refresh after signing in again.

## Rollback

Stop DSH. Restore your private matching backup before reopening Chrome.
For a source-only plugin rollback, the installer prints a private
`.dsh-browser-backup-*` directory inside the profile. Restore its
`dsh-browser` directory to `node_modules/dsh-browser`, its manifest and
patch to the profile root and any saved archive to `plugins/`. Preserve
unrelated changes made after the backup. For pnpm upgrades, restore
`pnpm-lock.yaml` at the profile root, `node_modules__.pnpm__lock.yaml`
to `node_modules/.pnpm/lock.yaml` and `node_modules__.modules.yaml` to
`node_modules/.modules.yaml`. Run `pnpm install --offline --ignore-scripts --frozen-lockfile`
in the stopped profile and verify the restored version before restarting. The installer snapshot excludes
browser data, preferences and other plugins. Keep it private and remove
obsolete copies after validation.

## Tested combinations

| DSH Web | Plugin | Local or CI verification on Linux x64 with Node.js 24.24.0 |
| --- | --- | --- |
| 0.4.0-rc.1 | 0.64.0-rc.1 | Local native UI, mobile scrolling, in-tab sign-in, reconnect, approvals and package rollback |
| 0.4.0-rc.1 | 0.63.0-rc.5 | Local native UI, desktop and phone layouts, reconnect and approvals |
| 0.3.0-rc.4 | 0.63.0-rc.5 | Local package, native UI, upgrade and rollback on Ubuntu 26.04 |
| 0.3.0-rc.4 | 0.63.0-rc.4 | Fresh install, startup, status API and native UI |
| 0.3.0-rc.3 and 0.2.3-alpha.3 | 0.63.0-rc.4 | Fresh install, startup and status API only |
