# Security model and limitations

DSH Browser runs Playwright in a worker. The host checks session ownership
and permissions before dispatching actions. Treat pages, downloads and
workspace previews as untrusted input. Review the destination and data shown
in approval prompts. Use a dedicated account and isolated browser profile.

## Browser process

- Chrome starts with sandboxing enabled. If this computer blocks the sandbox of
  the plugin's own Chrome, an installed Google Chrome is used with its sandbox
  on. If neither can start one, launch stops
  unless **Allow fallback without Chrome’s sandbox** is enabled. That setting
  weakens isolation and is intended only for isolated test hosts. Keep it off
  for real browsing.
- The browser reports its native automation status. Follow site access rules.
- **Sign in to this site…** runs the profile in a Chrome that nothing controls,
  on a private invisible desktop whose connections are removed once the window
  shows. No `browser_*` tool can see or use it, and an agent can only ask
  for it: a person opens it. Its picture and input go only through the
  authenticated viewer. As below, this does not hold back an agent
  that can run programs as your user.
- Managed downloads use the Google Chrome for Testing release bucket over
  HTTPS. The installer rejects redirects and checks a release-pinned SHA-256
  digest before extraction. Protect installed files and profiles from other
  users. An existing installation or custom executable is trusted locally.
- Browser cookies can persist. Do not rely on an encrypted OS password store.
  Each workspace has its own profile by default. Conversations in one workspace
  share its logins. Choose conversation scope if these must be separated.
- A DSH user with access to the authenticated viewer can see browser data.
  Use a trusted DSH account. Check the model provider's privacy policy before
  sharing screenshots, page text or login details.

## Limitations

- **Not a sandbox against the agent.** Agents that also have shell, Python or
  network tools can run their own browser or HTTP requests outside this plugin;
  ownership, approvals and redaction apply only to `browser_*`. The guard only
  matches known MCP browser tool names.
- **Classification is heuristic.** A neutral-looking button whose script sends
  data with `fetch()` (no form) is treated as an ordinary interaction. The
  fingerprint covers form fields and destinations, not script-built requests.
  Between the final revalidation and the click there is a millisecond window in
  which page scripts could still change the page.
- **Confirmation detection is heuristic** and never treated as proof; exactly-once
  submission is not claimed.
- **Screenshots and evidence can contain personal data** the page shows (and a
  one-time code that remains visible after the human returns control).
  Chrome masks password fields.
- Closing a browser may lose form contents and session cookies. Browser
  profiles, evidence and downloaded files can persist across restarts.
