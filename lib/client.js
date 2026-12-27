/* dsh-browser: Browser Automation settings page and the takeover card in the
 * chat (browser client half).
 * Settings fields use DSH's native configForms/SettingsFormModel (persisted in
 * the active profile); live status, profiles and takeover use the plugin's
 * authenticated /browser-automation routes. The pop-out icon uses the dock
 * kit's header anchors because DSH does not expose a slot for those controls.
 */
window.__ModuleLoader__.load({
	id: "dsh-browser",
	factory(require) {
		const React = require("react");
		const h = React.createElement;
		const NS = "dsh-browser-settings";
		const COPY = {
			title: "DSH Browser", description: "A dedicated browser you and your agents can use from the side panel or a separate window. Submissions and file uploads can require your approval.",
			status: "Status", general: "Which browser", window: "In the browser window", retention: "Screenshots and evidence", files: "Files and logins", approving: "How you approve",
			automation: "Adaptive browser behavior", pages: "Pages and timeouts", limits: "Limits", folders: "Folders", advancedHint: "Launch settings apply the next time a browser starts; idle browsers restart automatically.",
			tabsLabel: "DSH Browser settings", tab_overview: "Overview", tab_approvals: "Approvals", tab_browser: "Browser", tab_advanced: "Advanced",
			needsYou: "Needs you", unsavedElsewhere: "You have unsaved changes on another tab (marked •). Save keeps all of them.",
			profiles: "Profiles", takeover: "Human takeover", refresh: "Refresh", returnControl: "Done", cancelHelp: "Cancel", showWindow: "Show window",
			save: "Save", saving: "Saving…", saveFailed: "The deployment did not accept these values; they were left for you to correct.", readOnly: "This deployment stores settings read-only.", unavailable: "DSH Browser is not loaded, so it cannot be configured right now.",
			overridden: "Overridden", reset: "Reset to default", invalid: "Enter a valid value.", invalidList: "Enter a JSON array of strings.",
			signIn: "Sign in to sites", finishSignIn: "Finish sign-in", signInOpen: "you are signing in", showSignIn: "Show sign-in",
			signInHint: "Some sites refuse to sign in while a browser is remote-controlled. Sign in to sites opens this profile in a normal browser that nothing controls: in the DSH Browser view, where only you can see and use it, or as a window on the computer running DSH where that is not possible. Sign in there, then press Done (or Finish sign-in here). Agents wait meanwhile and use the signed-in browser session afterwards. Agent tabs in this profile close.",
			install: "Install browser", update: "Update browser",
			sandboxOff: "Chrome's sandbox is off", systemChrome: "Using Google Chrome", systemChromeHint: "This computer blocks the security sandbox of the plugin's own Chrome, so agents use the installed Google Chrome with its sandbox on.", installing: "Installing…", installed: "Installed", notInstalled: "Not installed", start: "Start", stop: "Stop", restart: "Restart", resetProfile: "Clear profile data", deleteProfile: "Delete", create: "Add profile", newProfile: "New profile name",
			confirmReset: "Clear all cookies, logins and site data of profile \"{name}\"? This cannot be undone.", confirmDelete: "Delete profile \"{name}\" and its logins? This cannot be undone.", confirmForce: "{error}\n\nContinue anyway?",
			noTabs: "No open tabs.", running: "Running", stopped: "Stopped", starting: "Starting", failed: "Failed", disconnected: "Disconnected", pendingRestart: "restart pending",
			human: "you are working in it", requested: "agent asks for your help", unreachable: "Could not reach DSH Browser: {error}", lastError: "Last error",
			windowHint: "Agents' tabs are tabs in one browser window on this computer. Agents only wait for you when they ask for your help (Done / Cancel). Clicking or typing in an agent's tab makes it look again before its next action; tabs you open yourself are yours alone.",
			noWindowHint: "Open the page in DSH Browser to take over. Press Done when the agent can continue.",
			cardAsking: "Asking for your help in the browser…", cardDone: "Done. The agent was told and continues.", cardCancelled: "Cancelled. The agent was told you won't do this.", cardClosed: "This browser tab is closed.",
			cardTitle: "Your help is needed in the browser", cardNote: "Note for the agent (optional)", cardInUse: "You're working in the tab; the agent is paused on it.",
			cardSignIn: "Press Sign in to use a normal browser that only you can see and use. Or sign in on the page in DSH Browser, then press Done.",
			cardSigningIn: "You are signing in. Press Done when you are finished.", cardAway: "This page opens again when your sign-in on another page is done.",
			signInHere: "Sign in", signInOpening: "Opening…", signInOthers: "Other tabs of this browser profile close while you sign in and open again afterwards. Anything not saved in them is lost. Continue?",
			cardWindow: "Open the page in DSH Browser, then press Done or Cancel.", cardFailed: "The takeover request failed.",
			pendingTitle: "Waiting for you in the browser", pendingDetails: "Details", approvalTitle: "Approval needed", approvalGone: "This request is no longer pending.", cardInChat: "Shown in the conversation.",
			openRemote: "Open remote browser", openDock: "Open in side panel", remoteTitle: "DSH Browser",
			popOut: "Open separate window", popIn: "Close separate window", poppedOut: "DSH Browser is open in a separate window.", popupBlocked: "Allow pop-ups for DSH and try again.",
			rulesTitle: "When agents need your approval", rulesHint: "Only actions that send data or are hard to undo can ask: navigation, typing, keys, dropdowns, checkboxes and banners never do. For each kind: Ask (an approval card), Allow (agents go ahead on their own judgement, and still ask you before anything you asked to review) or Reject (the browser refuses it). Payments and purchases always ask.",
			ruleAsk: "Ask", ruleAllow: "Allow", ruleReject: "Reject", ruleDefault: "(default)",
			submitAllowConfirm: "Let agents submit applications, send messages, post and delete without the browser asking you? They are told to still ask before anything you asked to review, but the browser will no longer stop them. Payments still ask.",
			sitesTitle: "Per-site rules", sitesHint: "Override a rule on one site (and its subdomains), for example allow form steps on forms.example.com only. Cards also offer \"on this site\".", sitesNone: "No per-site rules yet.",
			endpointAllowed: "Always sent without asking:", siteAdd: "Add", sitePlaceholder: "example.com", siteRemove: "Remove", siteUseDefault: "Use the general rule",
			hintsTitle: "Word hints (advanced)", hintsHint: "Words are only hints for what the page's structure cannot tell, in any language. One word or phrase per line.",
			hint_step: "Form step buttons (Next, Continue)", hint_irreversible: "Buttons that do something hard to undo, outside forms", hint_remove: "Remove and delete buttons", hint_money: "Payment and purchase words", hint_acceptTerms: "Accepting terms (Accept, I agree)", hint_termsText: "Terms and privacy text nearby", hint_searchField: "Search and filter field names", hint_profileWide: "Sign-out and account changes (affect every tab)",
			hintSave: "Save", hintReset: "Restore defaults", hintCustom: "customised",
			timingsTitle: "Timings", timingSave: "Save timings",
			controlsHint: "Open the remote browser to watch and use it from this device (also through Remote Access). More options are in Settings → DSH Browser.",
			signInConfirm: "Sign in to this site yourself in a normal browser that agents cannot see or use? Tabs of this profile close meanwhile and open again afterwards; anything not saved in them is lost.", signInOpened: "Sign in in the side panel and press Done.", signInOpenedWindow: "A sign-in window opened on the computer running DSH. Close it (or press Finish sign-in in Settings) when done.",
			remoteHint: "Watch and use the DSH Browser from any device signed in to DSH (through Remote Access when you are away): tabs, address bar, clicks and typing, like a normal browser.",
		};
		const RULE_KINDS = [["signIn", "Sign-ins, verification codes and account recovery"], ["step", "Steps of multi-page forms (Next, Continue)"], ["remove", "Removing or deleting entries (Remove, Delete)"], ["terms", "Accepting terms and privacy statements"], ["signUp", "Creating accounts and setting passwords"], ["authorize", "Signing in to sites with your other accounts (OAuth / single sign-on)"], ["submit", "Other submissions (applications, messages, posts, deletions…)"]];
		const ENUMS = {
			observationFormat: [["auto", "Auto"], ["interactive", "Interactive"], ["form", "Form"], ["text", "Text"], ["full", "Full"]],
			recoveryStrictness: [["conservative", "Conservative"], ["strict", "Strict"]],
			loopIntervention: [["advisory", "Advisory"], ["silent", "Silent"]],
			backend: [["managed", "DSH Browser (installed by this plugin)"], ["chrome", "Google Chrome (system)"], ["custom", "Custom executable"]],
			display: [["dock", "DSH side panel"], ["host", "Host Chrome window"], ["headless", "Headless"]],
			approvalStyle: [["card", "Question card (agent keeps working)"], ["prompt", "Approval prompt (agent waits)"]],
			profileScope: [["shared", "Shared: one browser for everything"], ["workspace", "One per workspace"], ["session", "One per conversation"]],
		};
		/** The settings page's tabs; every field group and panel belongs to one. */
		const TABS = ["overview", "approvals", "browser", "advanced"];
		const FIELDS = [
			{ group: "approving", tab: "approvals", fields: [
				["approvalStyle", "How submissions are approved", "enum", "Question card: the agent asks in the chat (Approve, Reject, or type a reply) and keeps working; the browser does it when you answer. Approval prompt: the agent waits for DSH's approval prompt."],
				["stepSubmitGrantMinutes", "Reuse Next/Continue approval (minutes)", "number", "After you approve a step submission on a site, later step submissions there skip the prompt for this long. Final submission rules are separate. Explicit Ask always prompts. 0 disables reuse.", 0, 240],
				["blockForeignBrowserTools", "Block raw MCP browser tools", "boolean", "Denies browser tools from other MCP servers that would bypass ownership and approvals."],
			] },
			{ group: "general", tab: "browser", fields: [
				["enabled", "Enable browser automation", "boolean", "Registers the browser tools. Turning this off stops running browsers."],
				["allowUnsandboxed", "Allow fallback without Chrome’s sandbox", "boolean", "Unsafe for untrusted sites. Only for isolated test hosts. Restart the browser after changing this setting."],
				["backend", "Browser", "enum", "DSH Browser is Google's Chrome for Testing, installed by this plugin into DSH's own folder and kept separate from your everyday Chrome; your system Chrome or a custom executable are alternatives."],
				["display", "Browser presentation", "enum", "Use the DSH side panel or also show Chrome on the host desktop. Headless runs without a browser window, which some sites refuse. Applies when the browser next starts."],
				["executablePath", "Executable path", "text", "For Google Chrome or a custom Chromium-family browser. Empty uses /usr/bin/google-chrome."],
				["reuseLegacyProfiles", "Reuse matching 0.62 workspace profiles", "boolean", "Reuse cookies and history only for a matching workspace. A newer profile takes precedence. Switching off starts separate profiles on next use. Stop active sessions before changing."],
				["profileScope", "Separate browsers", "enum", "Shared: agents use the default profile (or one they name), with the same logins, cookies and history. One per workspace: each workspace gets its own profile, created the first time it is used, so agents in one workspace cannot see another's logins, cookies, history or cache; the conversation's side panel uses it too. One per conversation: the same for each conversation. Each profile is its own Chrome while it runs (a few hundred MB of memory); idle ones stop after the idle time below. Profiles are listed in the Overview tab, where you can sign in to sites in each or delete them."],
				["defaultProfile", "Default profile", "text", "Profile used when an agent does not choose one (with shared browsers)."],
			] },
			{ group: "window", tab: "browser", fields: [
				["showAgentCursor", "Show the agent's cursor", "boolean", "A small DSH pointer in each agent tab shows where the agent is about to click or type. Your own cursor works as usual; the agent's screenshots leave it out."],
				["markAgentTabs", "Mark the tab each agent is working in", "boolean", "A dot on that tab's icon in the browser window, like the remote browser: blue while the agent works, amber when it needs you, green while you have control. Bot-check pages are left unmarked."],
			] },
			{ group: "retention", tab: "browser", fields: [
				["qaAuto", "Preview checks on navigation", "boolean", "Report possible visual or runtime problems when a preview opens or navigates."],
				["qaContrast", "Solid color contrast", "boolean", "Sample visible text on simple backgrounds in preview checks."],
				["qaFocus", "Transparent focus targets", "boolean", "Flag opacity-zero keyboard targets for manual review."],
				["cleanScreenshots", "Clean saved screenshots", "boolean", "Keep control labels on model copies only when attaching screenshots."],
				["previewDownloads", "Verify preview downloads", "boolean", "Verify downloads up to 8 MiB. Keep the latest for two minutes for approved re-import into that preview tab. Reopen preview to apply."],
				["qaKeys", "Preview keyboard traces", "boolean", "Allow explicit Tab, Shift+Tab and Escape sequences in workspace previews."],
				["qaAnalysis", "Detailed preview analysis", "boolean", "Measure layout stability and motion against the observed cadence."],
				["qaPixelThreshold", "Baseline pixel threshold", "number", "Minimum color channel difference to flag, from 1 to 255.", 1, 255],
				["retryReads", "Retry temporary read failures", "boolean", "Retry a safe page read once if the same tab is still under agent control."],
				["qaMultiple", "Frame gap multiplier", "number", "Relative to the observed median.", 2, 10],
				["qaTarget", "QA minimum target size (CSS px)", "number", "", 12, 64],
				["qaSamples", "Motion evidence frames (0 for timing only)", "number", "", 0, 12],
				["qaGap", "Flag frame gaps over (ms)", "number", "", 10, 500],
				["qaSettle", "Wait after each viewport resize (ms)", "number", "", 0, 2000],
				["qaEdge", "QA sheet maximum edge (px)", "number", "", 320, 2400],
				["qaKeep", "QA runs kept per session", "number", "", 1, 100],
				["attachScreenshots", "Send screenshots to vision models", "boolean", "Only when the current model declares image input; otherwise agents use structured observations."],
				["screenshotMaxEdge", "Screenshot size for the model (pixels)", "number", "Attached screenshots are shrunk so their long edge is at most this, which uses far fewer image tokens; the saved file keeps full size. 1280 keeps normal text legible; 0 sends full size.", 0, 4096],
				["imageTokenPixels", "Pixels per image token", "number", "The side, in pixels, of the square one image token covers for your vision model (see its documentation). Used to estimate what a picture costs the model.", 1, 1024],
				["fullPageAttachTokens", "Largest full-page screenshot to attach (image tokens)", "number", "A full-page screenshot estimated above this is saved but not attached, since it is never shrunk. Keep it well below your model's image budget per request; 0 never attaches one.", 0, 1000000],
				["coordinateActions", "Allow coordinate actions", "boolean", "Pointer actions at screenshot positions, reviewed like ordinary clicks."],
				["screenshotRetention", "Screenshots kept per session", "number", "Older screenshots are deleted from disk.", 1, 1000],
				["evidenceRetentionDays", "Keep submission evidence (days)", "number", "Confirmation screenshots of submissions.", 1, 3650],
			] },
			{ group: "files", tab: "browser", fields: [
				["trustWorkspaceGroup", "Trust group-writable workspace roots", "boolean", "Only for groups you trust. Login hints still require your own private file in a protected subfolder. Never permits world-writable workspaces."],
				["credentialsFile", "Saved login file", "text", "Relative to each workspace. Use credentials.md, credentials.txt or credentials.json in a private folder. Empty uses .dsh-browser/credentials.md. The old off value still disables hints."],
				["savedLogins", "Offer saved logins to agents", "boolean", "Off by default. Agents may read an existing owner-only login file in the workspace. Plaintext secrets may reach the model provider. Prefer manual sign-in."],
				["uploadRoots", "Extra upload folders", "array", "JSON array of folders files may be uploaded from, besides the session workspace."],
			] },
			{ group: "automation", tab: "advanced", fields: [
				["differentialObservations", "Shorten repeat observations", "boolean", "Show changed controls when a complete previous list is still in context. Explicit modes always return the normal view."],
				["adaptiveObservations", "Adapt observations to the page", "boolean", "Prioritize relevant content within the observation limit. Explicit tool modes take precedence."],
				["observationFormat", "Default observation format", "enum", "Used when the caller omits mode. Auto follows the structure of the page."],
				["prioritizeInvalid", "Prioritize validation errors", "boolean", "Show invalid controls first in automatic observations."],
				["prioritizeChanged", "Prioritize changed controls", "boolean", "Move new or changed controls up in automatic observations."],
				["smartDropdowns", "Navigate long dropdowns intelligently", "boolean", "Search ordered lists by position and fall back to scanning when ordering is uncertain."],
				["dropdownSteps", "Dropdown search steps", "number", "Maximum internal search rounds for a custom dropdown.", 1, 120],
				["recoverElements", "Recover redrawn controls", "boolean", "Only resolve replacements in the original frame and container before dispatch."],
				["recoveryStrictness", "Recovery strictness", "enum", "Strict requires a matching stable attribute. Neither mode guesses between ambiguous controls."],
				["detectLoops", "Detect repeated actions", "boolean", "Compare actions and observed changes within the current tab."],
				["loopThreshold", "No-progress threshold", "number", "Number of repeated attempts before advising the agent.", 2, 10],
				["loopIntervention", "Progress intervention", "enum", "Advisory adds a suggestion. Silent records the signal only. Actions are never blocked or replayed."],
				["persistProgress", "Keep action summaries across sessions", "boolean", "Store the last 100 action types and progress flags locally. No page text, fields, addresses or identifiers."],
				["browserDiagnostics", "Log browser decisions", "boolean", "Log strategy names, counts and progress flags without page data."],
				["accessSummary", "Page access summary", "boolean", "Show counts in Overview. Turning this off clears the counts. No browsing data is written to disk by this summary."],
			] },
			{ group: "pages", tab: "advanced", fields: [
				["viewportWidth", "Viewport width", "number", "", 320, 3840], ["viewportHeight", "Viewport height", "number", "", 320, 2160],
				["locale", "Locale", "literal", "For example en-US."], ["timezone", "Time zone", "literal", "IANA name; empty follows this computer."],
				["actionTimeoutMs", "Action timeout (ms)", "number", "", 1000, 60000], ["navigationTimeoutMs", "Navigation timeout (ms)", "number", "", 5000, 120000],
				["verificationWaitMs", "Automatic verification wait (ms)", "number", "Wait up to this long for a site check to finish on its own. Use 0 to report pending checks immediately.", 0, 15000],
				["maxWaitSeconds", "Longest single wait (s)", "number", "", 1, 120], ["observationMaxChars", "Observation size limit (characters)", "number", "", 1500, 30000],
				["screenshotMaxAgeSeconds", "Coordinate screenshot lifetime (s)", "number", "", 5, 600],
			] },
			{ group: "limits", tab: "advanced", fields: [
				["uploadMaxBytes", "Upload size limit (bytes)", "number", "", 1024], ["downloadMaxBytes", "Download size limit (bytes)", "number", "", 1024],
				["blockedOrigins", "Blocked origins", "array", "JSON array of origins the browser must not request. Not a security boundary."],
				["idleStopMinutes", "Stop idle browser after (minutes)", "number", "0 keeps it running.", 0, 1440],
			] },
			{ group: "folders", tab: "advanced", fields: [
				["runtimeDir", "Runtime directory", "text", "Profiles, evidence and checkpoints. Empty uses $DSH_HOME/browser-automation."],
				["browsersPath", "Managed browser directory", "text", "Empty uses <runtime directory>/browsers."],
			] },
		];
		const ALL = FIELDS.flatMap((g) => g.fields);
		function spec([field, , type, , min = -Infinity, max = Infinity]) {
			return { field,
				format(value) { return type === "array" ? JSON.stringify(value ?? []) : value == null ? "" : String(value); },
				parse(text) {
					const t = text.trim();
					if (!t) return type === "literal" || type === "text" ? { kind: "set", value: "" } : { kind: "clear" };
					if (type === "number") { const n = Number(t); return Number.isSafeInteger(n) && n >= min && n <= max ? { kind: "set", value: n } : undefined; }
					if (type === "boolean") return t === "true" || t === "false" ? { kind: "set", value: t === "true" } : undefined;
					if (type === "enum") return ENUMS[field].some(([v]) => v === t) ? { kind: "set", value: t } : undefined;
					if (type === "array") { try { const v = JSON.parse(t); return Array.isArray(v) && v.every((x) => typeof x === "string" && x.trim()) ? { kind: "set", value: v } : undefined; } catch { return undefined; } }
					return { kind: "set", value: t };
				} };
		}
		const CSS = `
.dbr-page{color:var(--dsw-alias-label-primary);font-size:14px;line-height:22px;min-width:0;container-type:inline-size}
.dbr-title{font-size:18px;font-weight:500;line-height:28px;margin:0 0 4px}
.dbr-desc{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;margin:0 0 20px}
.dbr-stack{display:flex;flex-direction:column;gap:28px;min-width:0}
.dbr-tab-panel{padding-block-start:28px}
.dbr-group,.dbr-advanced{min-width:0;margin:0}
.dbr-groupTitle{font-size:13px;font-weight:500;line-height:22px;margin:0 0 8px;color:var(--dsw-alias-label-secondary)}
.dbr-card{border:.5px solid var(--dsw-alias-settings-card-stroke);background:var(--dsw-alias-settings-card-fill);border-radius:var(--dsw-radius-xl);padding:0 16px;min-width:0}
.dbr-card>:where(.dbr-row,.dbr-field)+:where(.dbr-row,.dbr-field){border-top:.5px solid var(--dsw-alias-border-l2)}
.dbr-row{display:flex;justify-content:space-between;align-items:center;gap:16px;padding:16px 0;min-width:0}
.dbr-row>div:first-child{min-width:0}
.dbr-rowTitle{font-size:14px;line-height:22px;overflow-wrap:anywhere}
.dbr-hint{margin:4px 0 0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.dbr-controls,.dbr-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;min-width:0}
.dbr-controls{flex:none;max-width:60%}
.dbr-controls:empty{display:none}
.dbr-selector{display:inline-flex;align-items:center;justify-content:space-between;gap:12px;min-height:36px;padding:6px 14px;border:0;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform);color:inherit;font:inherit;text-align:start;cursor:pointer}
.dbr-selector:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dbr-selector:disabled{cursor:default;opacity:.5}
.dbr-selector>span{min-width:0;overflow-wrap:anywhere}
.dbr-selector>svg{flex:none}
.dbr-field{padding:16px 0;min-width:0}
.dbr-value>div{padding:0}
.dbr-value label{font-size:14px;line-height:22px;font-weight:400}
.dbr-reset{border:0;background:none;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;padding:0;margin-top:4px;cursor:pointer;text-decoration:underline;text-underline-offset:3px}
.dbr-error{color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;margin:4px 0 0;overflow-wrap:anywhere}
.dbr-stack>:is(.dbr-hint,.dbr-error){margin:0}
.dbr-mono{font-family:var(--dsw-font-family-mono,ui-monospace,monospace);font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere;white-space:pre-wrap;margin:6px 0 0}
.dbr-tabs{margin:6px 0 0;padding:0;list-style:none;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dbr-tabs li{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dbr-advanced>summary{cursor:pointer;padding:14px 0}
.dbr-advanced>summary .dbr-hint{display:block;margin-inline-start:16px}
.dbr-advanced>.dbr-field{border-top:.5px solid var(--dsw-alias-border-l2)}
.dbr-input{box-sizing:border-box;min-width:0;padding:7px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-base);color:inherit;font:inherit}
.dbr-siteInput{flex:1 1 160px}
.dbr-timeInput{width:88px;max-width:100%}
.dbr-words{display:block;width:100%;min-height:72px;resize:vertical;margin:6px 0 8px}
.dbr-tabbar{margin:0}
.dbr-tabfallback{display:grid;grid-template-columns:repeat(auto-fit,minmax(96px,1fr));gap:4px}
.dbr-tabfallback>button{border:.5px solid var(--dsw-alias-border-l3);border-radius:8px;background:none;color:inherit;font:inherit;font-size:13px;padding:4px 8px;cursor:pointer;overflow-wrap:anywhere}
.dbr-tabfallback>button[aria-selected=true]{background:var(--dsw-alias-bg-layer-1);border-color:var(--dsw-alias-label-primary);font-weight:600}
.dbr-new{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.dbr-new input{flex:1 1 150px}
@container (max-width:399px){.dbr-profile{align-items:stretch;flex-direction:column;gap:12px}.dbr-profile .dbr-controls{max-width:100%}.dbr-row{gap:8px}}
.dbr-page :is(input,summary,button,a):focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.dbr-dock{height:100%;min-height:0;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
[data-dbr-window-control]{flex:none;display:inline-flex}
.dbr-window-button{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:6px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
.dbr-window-button:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dbr-window-button:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.dbr-dock-launch{margin:12px 16px}
.dbr-dock-launch .dbr-dock-message{margin:0 0 12px}
.dbr-dock-title{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:100%}
.dbr-dock-title-icon{display:inline-flex;flex:none;position:relative;color:var(--dsw-alias-label-tertiary)}
.dbr-dock-favicon{display:block;width:16px;height:16px;object-fit:contain}
.dbr-dock-badge{position:absolute;right:-3px;bottom:-3px;width:8px;height:8px;border-radius:50%;background:currentColor;box-shadow:0 0 0 1.5px var(--dsw-alias-bg-base)}
.dbr-dock-spin{display:block;width:14px;height:14px;margin:1px;box-sizing:border-box;border-radius:50%;border:2px solid var(--dsw-alias-border-l2);border-top-color:#1a73e8;animation:dbr-spin .8s linear infinite}
@media(prefers-reduced-motion:reduce){.dbr-dock-spin{animation:none}}
@keyframes dbr-spin{to{transform:rotate(360deg)}}
.dbr-dock-title-icon[data-state="active"]{color:#1a73e8}
[data-ds-dark-theme] .dbr-dock-title-icon[data-state="active"]{color:#8ab4f8}
.dbr-dock-title-icon[data-state="waiting"]{color:#e37400}
[data-ds-dark-theme] .dbr-dock-title-icon[data-state="waiting"]{color:#fdd663}
.dbr-dock-title-icon[data-state="human"]{color:#1e8e3e}
[data-ds-dark-theme] .dbr-dock-title-icon[data-state="human"]{color:#81c995}
.dbr-dock-title-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dbr-dock iframe{display:block;flex:1;width:100%;min-height:0;border:0;color-scheme:light dark}
.dbr-dock iframe[hidden]{display:none}
.dbr-dock-message{margin:12px 16px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
@media(prefers-reduced-motion:no-preference){.dbr-selector,.dbr-window-button,.dbr-tabfallback>button{transition:background-color 125ms ease-out,color 125ms ease-out}}
.dbr-selector{max-width:100%}
@container (max-width:460px){.dbr-row{flex-direction:column;align-items:stretch;gap:10px}.dbr-controls{justify-content:flex-start;max-width:none}}
@media(max-width:540px){.dbr-row{flex-direction:column;align-items:stretch;gap:10px}.dbr-controls{justify-content:flex-start;max-width:none}.dbr-page input{font-size:16px}}
`;
		// Root of the DSH app: an explicit <base> (prefix-mounted deployments) or the origin.
		const appRoot = () => document.querySelector("base[href]")?.href ?? location.origin + "/";
		const api = (path) => new URL("browser-automation/api/" + path, appRoot()).href;
		// The remote browser page: use the DSH Browser from this device (carried by Remote Access when away).
		const BROWSER_KIND = "dsh-browser";
		const BROWSER_LAUNCHER = "dsh-browser-new";
		const DSH_START_KIND = "guide"; // DSH's own Start page in the side panel
		const BROWSER_PAGE = "dsh-resource://dsh-browser/page/";
		const browserTabId = (id) => typeof id === "string" && /^t_[0-9a-f]{1,64}$/.test(id);
		const dockPageId = (tab) => tab?.kind === BROWSER_KIND && tab.contentId?.startsWith(BROWSER_PAGE) ? tab.contentId.slice(BROWSER_PAGE.length) : null;
		let dockRoster = { defaultProfile: "default", tabs: [] };
		const dockCloseErrors = new Map();
		const dockRosterListeners = new Set();
		const readDockRoster = () => dockRoster;
		const subscribeDockRoster = (listener) => { dockRosterListeners.add(listener); return () => dockRosterListeners.delete(listener); };
		function publishDockRoster(next) {
			if (JSON.stringify(next) === JSON.stringify(dockRoster)) return;
			dockRoster = next;
			for (const listener of dockRosterListeners) listener();
		}
		let pendingInteractions;
		const mobileDock = () => matchMedia("(max-width: 767px)").matches;
		const waitingApproval = session => {
			const pending = pendingInteractions?.getSnapshot().get(session);
			return pending?.kind === "approval" ? pending.key : undefined;
		};
		const protectedApprovals = new Map();
		function protectMobileApproval() {
			const session = sidebar?.mounted.getSnapshot();
			if (!session || !mobileDock()) return;
			const key = waitingApproval(session);
			if (!key) { protectedApprovals.delete(session); return; }
			if (protectedApprovals.get(session) === key) return;
			protectedApprovals.set(session, key);
			const active = sidebar.active();
			if (sidebar.isExpanded() && (dockPageId(active) || active?.kind === BROWSER_LAUNCHER)) sidebar.toggleExpanded();
		}
		function syncDockPages(session, tabs, previous) {
			const existing = sidebar.tabsIn(session);
			const live = new Set(tabs.map(tab => tab.tabId));
			const active = sidebar.active();
			const placeholder = active?.kind === BROWSER_KIND && !dockPageId(active) ? active : null;
			const firstBrowserPage = !tabs.some(tab => previous.has(tab.tabId)) && !existing.some(tab => live.has(dockPageId(tab)));
			const expanded = sidebar.isExpanded();
			for (const tab of existing) {
				const id = dockPageId(tab);
				if (id && previous.has(id) && !live.has(id)) sidebar.close(tab.id);
			}
			const added = tabs.filter(({ tabId }) => !previous.has(tabId) && !existing.some(tab => dockPageId(tab) === tabId));
			const activePageId = dockPageId(active);
			const openedPopup = expanded && activePageId && !popOuts.has(session) && added.find(page => page.openerTabId === activePageId);
			const preferred = openedPopup || tabs.find(tab => tab.current) || tabs[0];
			if (placeholder && preferred && !existing.some(tab => dockPageId(tab) === preferred.tabId) && !added.includes(preferred)) added.unshift(preferred);
			for (const [index, page] of added.entries()) {
				sidebar.openResource(BROWSER_PAGE + page.tabId, { kind: BROWSER_KIND, replaceTab: index === 0 ? placeholder?.id : undefined });
			}
			const revealFirstPage = firstBrowserPage && added.length && !(mobileDock() && waitingApproval(session));
			if (preferred && (openedPopup || placeholder || revealFirstPage)) {
				const target = sidebar.tabsIn(session).find(tab => dockPageId(tab) === preferred.tabId);
				if (target) { if (placeholder) sidebar.close(placeholder.id); sidebar.focus(target.id); }
			} else if (added.length) {
				if (active) sidebar.focus(active.id);
				if (!expanded && sidebar.isExpanded()) sidebar.toggleExpanded();
			}
			// Opening the panel seeds DSH's Start (guide) tab. With nothing else open, the browser page stands alone.
			if (added.length) {
				const present = sidebar.tabsIn(session);
				const others = present.filter(tab => !dockPageId(tab));
				if (others.length && others.every(tab => tab.kind === DSH_START_KIND) && present.some(tab => dockPageId(tab))) {
					for (const tab of others) sidebar.close(tab.id);
				}
			}
			return live;
		}
		let readRosterNow = () => {}; // a tab just opened in the panel: its title and icon without waiting for the next read
		function watchDockPages(controller) {
			let session, timer, request, synchronizing = false, stopped = false;
			const seenBySession = new Map();
			const closing = new Set();
			const unregisterClose = controller.registerCloseHandler?.(BROWSER_KIND, (sessionId, tab) => {
				const tabId = dockPageId(tab);
				if (!browserTabId(tabId) || closing.has(tabId) || synchronizing) return;
				closing.add(tabId);
				dockCloseErrors.delete(tabId);
				const seen = seenBySession.get(sessionId) ?? new Set();
				seen.add(tabId); // a roster fetched during the close must not reopen it
				seenBySession.set(sessionId, seen);
				void post({ action: "close-dock-tab", tab: tabId }).catch(error => {
					if (stopped) return;
					dockCloseErrors.set(tabId, "Could not close Chrome page. " + error.message);
					seenBySession.get(sessionId)?.delete(tabId);
				}).finally(() => closing.delete(tabId));
			});
			const tick = async () => {
				const expected = session;
				const abort = new AbortController();
				request = abort;
				try {
					// The pages this panel shows, so the service can say which no longer exist (from before a restart).
					const shown = [...new Set(sidebar.tabsIn(expected).map(dockPageId).filter(browserTabId))].slice(0, 100);
					const response = await fetch(api("dock-tabs?session=" + encodeURIComponent(expected) + (shown.length ? "&open=" + shown.join(",") : "")), { signal: abort.signal, credentials: "same-origin", cache: "no-store" });
					if (!response.ok) return;
					const data = await response.json();
					if (abort.signal.aborted || session !== expected || !Array.isArray(data.tabs)) return;
					const tabs = data.tabs.filter(tab => browserTabId(tab.tabId));
					publishDockRoster({ defaultProfile: data.defaultProfile, tabs });
					const previous = seenBySession.get(expected) ?? new Set();
					// Sidebar removals that mirror a closed Chrome page must not send another close.
					synchronizing = true;
					try {
						seenBySession.set(expected, syncDockPages(expected, tabs, previous));
						// A page the browser no longer has (it restarted, or stopped while unused) never comes back: close its tab.
						const gone = new Set(Array.isArray(data.gone) ? data.gone : []);
						if (gone.size) for (const tab of sidebar.tabsIn(expected)) if (gone.has(dockPageId(tab))) sidebar.close(tab.id);
					}
					finally { synchronizing = false; }
					focusReturnedDock(expected, true);
					protectMobileApproval();
					lastCount = tabs.length;
				} catch { /* retry after a transient disconnect or while the sidebar is mounting */ }
				finally { if (!abort.signal.aborted && session === expected) schedule(); }
			};
			// Read often while this session has Chrome pages; less often while it has none (an agent's first
			// page still appears within a few seconds); not at all while the page is hidden.
			let lastCount = 0;
			const schedule = () => {
				clearTimeout(timer);
				if (document.visibilityState === "hidden") { timer = undefined; return; }
				timer = setTimeout(tick, lastCount > 0 ? 1500 : 4000);
			};
			const onVisibility = () => {
				if (document.visibilityState !== "visible" || !session || stopped) return;
				clearTimeout(timer); request?.abort(); void tick();
			};
			document.addEventListener("visibilitychange", onVisibility);
			const changeSession = () => {
				const next = controller.mounted.getSnapshot();
				if (session === next) return;
				clearTimeout(timer); request?.abort(); session = next;
				publishDockRoster({ defaultProfile: "default", tabs: [] });
				protectMobileApproval();
				if (session) void tick();
			};
			readRosterNow = () => { if (!session || stopped) return; clearTimeout(timer); request?.abort(); void tick(); };
			const unsubscribe = controller.mounted.subscribe(changeSession);
			window.addEventListener("message", onPopOutMessage);
			window.addEventListener("focus", pruneClosedPopOuts);
			changeSession();
			return () => {
				stopped = true; unsubscribe(); unregisterClose?.(); clearTimeout(timer); request?.abort(); dockCloseErrors.clear();
				document.removeEventListener("visibilitychange", onVisibility);
				window.removeEventListener("message", onPopOutMessage);
				window.removeEventListener("focus", pruneClosedPopOuts);
				clearInterval(popOutTimer); popOutTimer = 0;
				for (const { handle } of popOuts.values()) handle.close();
				popOuts.clear(); pendingReturn = null;
			};
		}
		const remoteUrl = (tab, session, surface) => {
			const url = new URL("browser-automation/viewer", appRoot());
			if (browserTabId(tab)) url.searchParams.set("tab", tab);
			if (session) url.searchParams.set("session", session);
			if (surface) url.searchParams.set("surface", surface);
			return url.href;
		};
		const openRemote = (tab, session) => window.open(remoteUrl(tab, session), "dsh-browser-remote");
		let sidebar, workspaceNavigation;
		function openBrowser(tab, session, fallback = true) {
			if (sidebar?.mounted.getSnapshot() && (!session || sidebar.mounted.getSnapshot() === session)) {
				if (browserTabId(tab)) sidebar.openResource(BROWSER_PAGE + tab, { kind: BROWSER_KIND, destination: "sidebar" });
				else sidebar.openTab(BROWSER_KIND);
			} else if (fallback) openRemote(tab, session);
		}
		const openBrowserLabel = () => sidebar?.mounted.getSnapshot() ? COPY.openDock : COPY.openRemote;
		const popOuts = new Map();
		const popOutKey = session => "dsh-browser:popout:" + appRoot() + ":" + session;
		function storedPopOut(session, channel) {
			try {
				const key = popOutKey(session);
				if (channel === null) return sessionStorage.removeItem(key);
				if (channel !== undefined) return sessionStorage.setItem(key, channel);
				return sessionStorage.getItem(key);
			} catch { /* The current page can still track its window when storage is unavailable. */ }
		}
		const popOutListeners = new Set();
		const subscribePopOut = (listener) => { popOutListeners.add(listener); return () => popOutListeners.delete(listener); };
		let popOutTimer = 0, pendingReturn = null;
		function focusReturnedDock(session, rosterSettled = false) {
			if (pendingReturn?.session !== session || sidebar?.mounted.getSnapshot() !== session) return;
			const tabs = sidebar.tabsIn(session).filter(tab => dockPageId(tab));
			const requested = tabs.find(tab => dockPageId(tab) === pendingReturn.tabId);
			if (!requested && pendingReturn.tabId && !rosterSettled) return;
			const selected = requested ?? tabs[0];
			if (selected) {
				if (!sidebar.isExpanded()) sidebar.toggleExpanded();
				sidebar.focus(selected.id);
			}
			pendingReturn = null;
		}
		function returnPopOut(session, navigate = false) {
			const entry = popOuts.get(session);
			if (!entry) return;
			popOuts.delete(session);
			storedPopOut(session, null);
			if (!entry.handle.closed) entry.handle.close();
			for (const listener of popOutListeners) listener();
			if (!popOuts.size) { clearInterval(popOutTimer); popOutTimer = 0; }
			if (sidebar?.mounted.getSnapshot() === session || navigate) {
				pendingReturn = { session, tabId: entry.selected };
				if (sidebar?.mounted.getSnapshot() !== session) workspaceNavigation?.openSession(session);
				else focusReturnedDock(session);
			}
			if (navigate) window.focus();
		}
		function onPopOutMessage(event) {
			if (event.origin !== location.origin ||
				!["dsh-browser:popout-selection", "dsh-browser:return-to-dock"].includes(event.data?.type)) return;
			const { session, tab, channel, type } = event.data;
			if (typeof session !== "string" || session.length > 160 || !/^[a-f0-9]{32}$/.test(channel) || !event.source) return;
			let entry = popOuts.get(session);
			if (entry) {
				if (event.source !== entry.handle || entry.channel !== channel) return;
			} else {
				if (channel !== storedPopOut(session)) return;
				try { if (event.source.opener !== window) return; } catch { return; }
				entry = { handle: event.source, selected: null, channel };
				popOuts.set(session, entry);
				popOutTimer ||= setInterval(pruneClosedPopOuts, 350);
				for (const listener of popOutListeners) listener();
			}
			if (browserTabId(tab)) entry.selected = tab;
			if (type === "dsh-browser:return-to-dock") returnPopOut(session, true);
		}
		function openPopOut(session, tabId, mobile) {
			const channel = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
			const url = new URL(remoteUrl(tabId, session, "popup"));
			url.searchParams.set("channel", channel);
			const handle = mobile ? window.open(url, "_blank") : window.open(url, "_blank", "popup,width=1100,height=780,resizable=yes");
			if (!handle) return false;
			popOuts.set(session, { handle, selected: tabId, channel });
			storedPopOut(session, channel);
			for (const listener of popOutListeners) listener();
			popOutTimer ||= setInterval(pruneClosedPopOuts, 350);
			return true;
		}
		function pruneClosedPopOuts() {
			for (const [session, entry] of popOuts) if (entry.handle.closed) returnPopOut(session);
		}
		function useWindowControlSeat(body, panelId, floating, visible) {
			const [seat, setSeat] = React.useState(null);
			React.useLayoutEffect(() => {
				if (!visible) { setSeat(null); return; }
				const pane = body.current?.closest(floating ? "[data-dockkit-float]" : "[data-dockkit-pane]");
				if (!pane) return;
				const mount = document.createElement("span");
				mount.setAttribute("data-dbr-window-control", "");
				const sync = () => {
					const header = pane.querySelector(floating ? "[data-dockkit-float-grip]" : "[data-dockkit-strip]");
					if (!header) { mount.remove(); setSeat(null); return; }
					// Right beside the panel's own buttons: the split button before them is hidden (but keeps its room) on narrow screens.
					const beside = header.querySelector(floating ? "[data-dockkit-float-dock]" : "[data-dockkit-strip-chrome]");
					if (mount.parentNode !== header || mount.nextElementSibling !== beside) header.insertBefore(mount, beside);
					setSeat(mount);
				};
				sync();
				const observer = new MutationObserver(sync);
				observer.observe(pane, { childList: true, subtree: true });
				return () => { observer.disconnect(); mount.remove(); };
			}, [body, panelId, floating, visible]);
			return seat;
		}
		function BrowserLauncher({ sessionId, useTabInfo }) {
			const { tab } = useTabInfo();
			const [attempt, setAttempt] = React.useState(tab.navigation.revision ? 1 : 0);
			const [error, setError] = React.useState("");
			const started = React.useRef(0);
			React.useEffect(() => {
				if (!tab.visible || started.current === attempt) return;
				started.current = attempt;
				setError("");
				void post({ action: "new-tab", session: sessionId }).then(result => {
					if (tab.signal.aborted) return post({ action: "close-dock-tab", tab: result.tabId });
					tab.actions.openResource(BROWSER_PAGE + result.tabId, { replaceTab: true });
					tab.actions.close();
				}).catch(err => { if (!tab.signal.aborted) setError(err.message); });
			}, [attempt, sessionId, tab.visible, tab.actions, tab.signal]);
			const P = require("@deepseek-ai/dsh-client-ui-primitives/client");
			return h("div", { className: "dbr-dock-launch" },
				error ? h("p", { className: "dbr-dock-message", role: "alert" }, error) :
					attempt ? h("p", { className: "dbr-dock-message", role: "status" }, "Opening browser tab…") : null,
				error || !attempt ? h(P.Button, { size: "sm", onClick: () => setAttempt(value => value + 1) }, error ? "Try again" : "Open browser tab") : null);
		}
		function BrowserDock({ sessionId, useTabInfo }) {
			const { panel, tab } = useTabInfo();
			const tabId = dockPageId(tab);
			const body = React.useRef(null), frame = React.useRef(null);
			const [error, setError] = React.useState(() => dockCloseErrors.get(tabId) ?? "");
			const detached = React.useSyncExternalStore(subscribePopOut, () => popOuts.has(sessionId));
			const mobileLayout = React.useMemo(() => matchMedia("(max-width: 767px), (hover: none) and (pointer: coarse)"), []);
			const mobile = React.useSyncExternalStore(
				React.useCallback(listener => {
					mobileLayout.addEventListener("change", listener);
					return () => mobileLayout.removeEventListener("change", listener);
				}, [mobileLayout]), () => mobileLayout.matches);
			const seat = useWindowControlSeat(body, panel.id, panel.isFloating, tab.visible && !!tabId);
			// The page stays loaded once shown (hidden, it asks for nothing): switching back to this tab is instant.
			const [loaded, setLoaded] = React.useState(tab.visible);
			React.useEffect(() => { if (tab.visible) setLoaded(true); }, [tab.visible]);
			React.useEffect(() => {
				frame.current?.contentWindow?.postMessage({ type: "dsh-browser:shown", shown: !!tab.visible }, location.origin);
			}, [tab.visible, loaded]);
			React.useEffect(() => {
				if (tabId) return;
				const onMessage = (event) => {
					if (event.origin !== location.origin || !frame.current || event.source !== frame.current.contentWindow ||
						event.data?.type !== "dsh-browser:open-page" || !browserTabId(event.data.tab)) return;
					tab.actions.openResource(BROWSER_PAGE + event.data.tab, { replaceTab: true });
					tab.actions.close();
				};
				window.addEventListener("message", onMessage);
				return () => window.removeEventListener("message", onMessage);
			}, [tab.actions, tabId]);
			// A tab the page in this panel opened (a link to a new tab, a pop-up, "Open link in new tab"): in the side
			// panel at once, instead of at the next roster read; in front unless it was opened in the background.
			React.useEffect(() => {
				if (!tabId) return;
				const onMessage = (event) => {
					if (event.origin !== location.origin || !frame.current || event.source !== frame.current.contentWindow ||
						event.data?.type !== "dsh-browser:opened-page" || !browserTabId(event.data.tab) || !sidebar) return;
					const before = sidebar.active();
					const find = () => sidebar.tabsIn(sessionId).find(t => dockPageId(t) === event.data.tab);
					if (!find()) sidebar.openResource(BROWSER_PAGE + event.data.tab, { kind: BROWSER_KIND });
					readRosterNow();
					// The side panel adds the tab on its next render: settle its focus once it is there.
					let tries = 0;
					const settle = () => {
						const opened = find();
						if (!opened) { if (++tries < 40) setTimeout(settle, 25); return; }
						if (!event.data.background) sidebar.focus(opened.id);
						else if (before && sidebar.active()?.id !== before.id) sidebar.focus(before.id);
					};
					settle();
				};
				window.addEventListener("message", onMessage);
				return () => window.removeEventListener("message", onMessage);
			}, [tabId, sessionId]);
			React.useEffect(() => tab.actions.bindCommands({ refresh: () => {
				frame.current?.contentWindow?.postMessage({ type: "dsh-browser:reload" }, location.origin);
			} }), [tab.actions]);
			const P = require("@deepseek-ai/dsh-client-ui-primitives/client");
			const label = detached ? (mobile ? "Return browser to side panel" : COPY.popIn) : (mobile ? "Open in new tab" : COPY.popOut);
			const icon = detached ? h(P.IconPanelLeftOutlineRegular, { size: 15, style: { transform: "scaleX(-1)" } }) : h(P.IconWindowOutlineRegular, { size: 15 });
			const control = seat && tab.visible && tabId ? require("react-dom").createPortal(
				h(P.Tooltip, { label, side: "bottom", delayMs: 500 }, h("button", {
					type: "button", className: "dbr-window-button", "aria-label": label,
					onPointerDown: event => event.stopPropagation(),
					onClick: event => {
						event.stopPropagation(); setError("");
						if (detached) returnPopOut(sessionId);
						else if (!openPopOut(sessionId, tabId, mobile)) setError(COPY.popupBlocked);
					},
				}, icon)), seat) : null;
			return h("div", { ref: body, className: "dbr-dock" }, control,
				error ? h("p", { role: "alert", className: "dbr-dock-message" }, error) : null,
				detached ? h("p", { role: "status", className: "dbr-dock-message" }, mobile ? "DSH Browser is open in another tab." : COPY.poppedOut) :
					loaded || tab.visible ? h("iframe", { ref: frame, title: COPY.remoteTitle, src: remoteUrl(tabId, sessionId, "dock"), hidden: !tab.visible,
						onLoad: (e) => e.currentTarget.contentWindow?.postMessage({ type: "dsh-browser:shown", shown: !!tab.visible }, location.origin) }) : null);
		}
		function BrowserDockTitle({ useTabInfo }) {
			const { tab } = useTabInfo();
			const { tabs } = React.useSyncExternalStore(subscribeDockRoster, readDockRoster, readDockRoster);
			const page = tabs.find(page => page.tabId === dockPageId(tab));
			const active = page?.active === true;
			const state = page?.state ?? (active ? "active" : "idle");
			const label = { waiting: "Browser tab, an agent is waiting for your input", human: "Browser tab, you have control", active: "Browser tab, agent active" }[state] ?? "Browser tab, agent inactive";
			const P = require("@deepseek-ai/dsh-client-ui-primitives/client");
			// The site's icon (a spinner while it loads), with the agent's state as a coloured badge; the page's title.
			const face = page?.loading ? h("span", { className: "dbr-dock-spin", "aria-hidden": true })
				: page?.icon ? h("img", { className: "dbr-dock-favicon", src: api("icon?k=" + encodeURIComponent(page.icon)), alt: "", "aria-hidden": true })
				: h(P.IconGlobeOutlineRegular, { size: 16, "aria-hidden": true });
			const text = page?.title ?? (tab.kind === BROWSER_LAUNCHER ? tab.title : COPY.remoteTitle);
			return h("span", { className: "dbr-dock-title" },
				h("span", { className: "dbr-dock-title-icon", "data-active": active, "data-state": state, "data-face": page?.loading ? "loading" : page?.icon ? "site" : "globe", role: "img", "aria-label": label, title: label },
					face, (page?.icon || page?.loading) && state !== "idle" ? h("span", { className: "dbr-dock-badge", "aria-hidden": true }) : null),
				h("span", { className: "dbr-dock-title-text", title: text }, text));
		}
		async function post(body) {
			const r = await fetch(api("action"), { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "x-dsh-browser": "1" }, body: JSON.stringify(body) });
			const j = await r.json().catch(() => ({ ok: false, error: "HTTP " + r.status }));
			if (!j.ok) { const e = new Error(j.error || "failed"); e.code = j.code; throw e; }
			return j;
		}
		function useStatus() {
			const [state, set] = React.useState({ loading: true });
			const [tick, refresh] = React.useState(0);
			React.useEffect(() => {
				let timer, active, disposed = false;
				const poll = async () => {
					if (disposed || active || document.visibilityState === "hidden") return;
					clearTimeout(timer);
					const request = new AbortController();
					active = request;
					timer = setTimeout(() => request.abort(), 15000);
					try {
						const response = await fetch(api("status"), { credentials: "same-origin", cache: "no-store", signal: request.signal });
						const data = await response.json();
						if (active === request) set(data.ok ? { data } : { error: data.error || "HTTP " + response.status });
					} catch (error) {
						if (active === request) set({ error: error.message });
					} finally {
						if (active === request) {
							clearTimeout(timer);
							active = null;
							timer = setTimeout(poll, 4000);
						}
					}
				};
				const stop = () => {
					clearTimeout(timer);
					active?.abort();
					active = null;
				};
				const visibility = () => document.visibilityState === "hidden" ? stop() : poll();
				document.addEventListener("visibilitychange", visibility);
				poll();
				return () => {
					disposed = true;
					document.removeEventListener("visibilitychange", visibility);
					stop();
				};
			}, [tick]);
			return [state, () => refresh(n => n + 1)];
		}
		function Group({ id, title, children }) {
			return h("section", { className: "dbr-group", "aria-labelledby": id },
				h("h3", { id, className: "dbr-groupTitle" }, title), h("div", { className: "dbr-card" }, children));
		}
		function Row({ title, hint, children, error, reset }) {
			return h("div", { className: "dbr-row" }, h("div", null, h("div", { className: "dbr-rowTitle" }, title), hint ? h("p", { className: "dbr-hint" }, hint) : null, error ? h("p", { className: "dbr-error", role: "alert" }, error) : null, reset), children ? h("div", { className: "dbr-controls" }, children) : null);
		}
		function Dropdown({ P, id, value, options, disabled, label, onSelect }) {
			const [open, setOpen] = React.useState(false);
			const current = options.find(([v]) => v === value)?.[1] ?? value;
			return h(P.Menu, { open: open && !disabled, portal: true, align: "end", autoFocus: true, onClose: () => setOpen(false), selectedId: value,
				items: options.map(([v, l]) => ({ id: v, label: l })), onSelect: (v) => { setOpen(false); onSelect(v); },
				anchor: h("button", { id, className: "dbr-selector", type: "button", disabled, "aria-label": label, "aria-haspopup": "menu", "aria-expanded": open, onClick: () => setOpen(!open) }, h("span", null, current), h(P.IconChevronDownOutlineRegular, { size: 16, "aria-hidden": true })) });
		}
		const sensitiveChanges = {
			reuseLegacyProfiles: "Reuse signed-in browser data from matching older workspace profiles?",
			trustWorkspaceGroup: "Group members can replace folders in these workspaces. Trust all such workspace groups for login hints?",
			savedLogins: "Agents may read plaintext passwords from eligible workspace files. These may reach your model provider. Enable saved login hints?",
			allowUnsandboxed: "If Chrome cannot start its sandbox, web content could run with reduced isolation. Use only on an isolated test host. Allow this fallback?",
			blockForeignBrowserTools: "Other browser tools can act outside these approval rules. Stop blocking them?",
		};
		function permissionSummary(d) {
			const allow = rules => Object.values(rules ?? {}).filter(v => v === "allow").length;
			const global = Object.values(d.rules ?? {}).filter(rule => rule.value === "allow").length;
			const sites = Object.values(d.sites ?? {}).reduce((n, rules) => n + allow(rules), 0);
			const endpoints = Object.values(d.endpoints ?? {}).reduce((n, list) => n + list.length, 0);
			return `Standing permissions · ${global} global · ${sites} per-site · ${endpoints} request exceptions`;
		}
		const choiceOptions = (t) => [["ask", t("ruleAsk")], ["allow", t("ruleAllow")], ["reject", t("ruleReject")]];
		/** Approvals tab: rules per kind of action and per-site overrides (kept in preferences.json). */
		function RulesPanel({ P, t, d, run, busy }) {
			const [site, setSite] = React.useState(""), [kind, setKind] = React.useState("signUp"), [value, setValue] = React.useState("allow");
			if (!d.rules) return null;
			const kindName = (k) => RULE_KINDS.find(([x]) => x === k)?.[1] ?? k;
			return h("div", { className: "dbr-stack", "data-dbr-rules": "" },
				h(Group, { id: "dbr-rules", title: t("rulesTitle") },
					h("div", { className: "dbr-field" }, h("p", { className: "dbr-hint" }, t("rulesHint")), h("p", { className: "dbr-hint", role: "status" }, permissionSummary(d))),
					d.legacyProfiles && ["signIn", "step", "remove"].some(k => !d.rules[k]?.set) ? h(Row, { title: "Previous approval defaults", hint: "Only fills unset global rules. Review each rule below to change it later." },
						h(P.Button, { variant: "outline", disabled: !!busy, onClick: () => run("restore", { action: "restore-approval-defaults" }, "Allow sign-ins, intermediate form steps and removals on all sites where no explicit rule exists? This persists across sessions. Existing rules and payment checks stay in place.") }, "Apply 0.62 defaults")) : null,
					...RULE_KINDS.map(([key, title]) => h(Row, { key, title, hint: d.rules[key].set ? "" : t("ruleDefault") },
						h(Dropdown, { P, id: "dbr-rule-" + key, value: d.rules[key].value, options: choiceOptions(t), label: title, disabled: !!busy,
							onSelect: (v) => run("rule" + key + v, { action: "preference", key, value: v }, v === "allow" ? (key === "submit" ? t("submitAllowConfirm") : `Allow “${title}” on every site unless a site rule overrides it? For a narrower permission, use Per-site rules.`) : undefined) })))),
				h(Group, { id: "dbr-sites", title: t("sitesTitle") },
					h("div", { className: "dbr-field" }, h("p", { className: "dbr-hint" }, t("sitesHint")),
						Object.keys(d.sites ?? {}).length === 0 && Object.keys(d.endpoints ?? {}).length === 0 ? h("p", { className: "dbr-hint" }, t("sitesNone")) : null),
					...Object.entries(d.sites ?? {}).flatMap(([host, rules]) => Object.entries(rules).map(([k, v]) => h(Row, { key: host + k, title: host, hint: `${kindName(k)}: ${t("rule" + v[0].toUpperCase() + v.slice(1))}` },
						h(P.Button, { variant: "outline", disabled: !!busy, onClick: () => run("site" + host + k, { action: "preference", key: k, value: "default", site: host }) }, t("siteRemove"))))),
					...Object.entries(d.endpoints ?? {}).flatMap(([host, list]) => list.map((e) => h(Row, { key: host + e, title: host, hint: t("endpointAllowed") + " " + e },
						h(P.Button, { variant: "outline", disabled: !!busy, onClick: () => run("ep" + host + e, { action: "endpoint", site: host, endpoint: e, allow: false }) }, t("siteRemove"))))),
					h("div", { className: "dbr-field dbr-actions" },
						h("input", { className: "dbr-input dbr-siteInput", type: "text", value: site, placeholder: t("sitePlaceholder"), "aria-label": t("sitePlaceholder"), onChange: (e) => setSite(e.target.value) }),
						h(Dropdown, { P, id: "dbr-site-kind", value: kind, options: RULE_KINDS, label: "Kind", onSelect: setKind }),
						h(Dropdown, { P, id: "dbr-site-value", value, options: choiceOptions(t), label: "Rule", onSelect: setValue }),
						h(P.Button, { variant: "outline", disabled: !!busy || !site.trim(), onClick: () => run("siteadd", { action: "preference", key: kind, value, site: site.trim() }, value === "allow" ? `Allow “${kindName(kind)}” on ${site.trim()} and its subdomains in future sessions?` : undefined).then(ok => { if (ok) setSite(""); }) }, t("siteAdd")))));
		}
		/** Advanced tab: timings, and the word hints folded away (kept in preferences.json). */
		function TuningPanel({ P, t, d, run, busy }) {
			const [drafts, setDrafts] = React.useState({}), [times, setTimes] = React.useState({});
			return h("div", { className: "dbr-stack" },
				h(Group, { id: "dbr-timings", title: t("timingsTitle") },
					...Object.entries(d.timings ?? {}).map(([key, x]) => h(Row, { key, title: x.label, hint: `${x.min}–${x.max}, default ${x.default}` },
						h("input", { className: "dbr-input dbr-timeInput", type: "number", min: x.min, max: x.max, value: times[key] ?? x.value, "aria-label": x.label, onChange: (e) => setTimes({ ...times, [key]: e.target.value }) }))),
					h("div", { className: "dbr-field dbr-actions" },
						h(P.Button, { variant: "outline", disabled: !!busy || !Object.keys(times).length, onClick: () => run("timings", { action: "timings", values: Object.fromEntries(Object.entries(times).map(([k, v]) => [k, Number(v)])) }).then(() => setTimes({})) }, t("timingSave")))),
				h("details", { className: "dbr-card dbr-advanced" },
					h("summary", null, t("hintsTitle"), h("span", { className: "dbr-hint" }, t("hintsHint"))),
					...Object.entries(d.hints ?? {}).map(([name, x]) => h("div", { key: name, className: "dbr-field" },
						h("div", { className: "dbr-rowTitle" }, t("hint_" + name) + (x.custom ? ` (${t("hintCustom")})` : "")),
						h("textarea", { className: "dbr-input dbr-words", value: drafts[name] ?? x.words.join("\n"), "aria-label": t("hint_" + name), onChange: (e) => setDrafts({ ...drafts, [name]: e.target.value }) }),
						h("div", { className: "dbr-actions" },
							h(P.Button, { variant: "outline", disabled: !!busy || drafts[name] === undefined, onClick: () => run("hint" + name, { action: "hints", name, words: drafts[name].split(/\n|,/) }).then(() => setDrafts({ ...drafts, [name]: undefined })) }, t("hintSave")),
							x.custom ? h(P.Button, { variant: "outline", disabled: !!busy, onClick: () => run("hintr" + name, { action: "hints", name, words: null }).then(() => setDrafts({ ...drafts, [name]: undefined })) }, t("hintReset")) : null)))));
		}
		/** Plugin actions (status routes): one at a time, with the error of the last one. */
		function useActions(t, reload) {
			const [busy, setBusy] = React.useState(""), [err, setErr] = React.useState("");
			const run = async (key, body, confirmText) => {
				if (confirmText && !window.confirm(confirmText)) return;
				setBusy(key); setErr("");
				try { await post(body); return true; }
				catch (e) {
					if ((e.code === "OWNERSHIP_CONFLICT" || e.code === "BUSY") && body.action === "profile" && !body.force && window.confirm(t("confirmForce").replace("{error}", e.message))) { try { await post({ ...body, force: true }); } catch (e2) { setErr(e2.message); } }
					else setErr(e.message);
				}
				finally { setBusy(""); reload(); }
			};
			return { run, busy, err };
		}
		const pendingTabs = (d) => d.profiles.flatMap((p) => p.tabs.filter((x) => x.human || x.takeoverRequest).map((x) => ({ ...x, profile: p.name })));
		function AccessPanel({ P, counts: a, busy, run }) {
			return h("details", { className: "dbr-card dbr-advanced", id: "dbr-access" },
				h("summary", { className: "dbr-rowTitle" }, "Page access",
					h("span", { className: "dbr-hint" }, `Pages ${a.documents} · Verification checks ${a.checks} · Help requests ${a.requests}`)),
				h(Row, { title: "Page loads", hint: `Observed clear (2xx) ${a.clear} · Sign-in required ${a.authentication} · Access denied ${a.denied} · Rate limits ${a.rateLimited} · Server errors ${a.unavailable}` }),
				h(Row, { title: "Verification", hint: `Cloudflare markers ${a.cloudflare} · Interactive prompts ${a.interactive} · Cleared during wait ${a.clearedDuringWait} · Time waiting ${(a.waitMs / 1000).toFixed(1)} s` }),
				h(Row, { title: "Interruptions avoided", hint: `Duplicate visits held ${a.heldRetries} · Unconfirmed help requests withheld ${a.staleRequests}` }),
				h(Row, { title: "In memory across profiles", hint: "Since startup or reset. Counts can overlap as a page changes. No page addresses or content are saved here. Previews are excluded." },
					h(P.Button, { variant: "outline", disabled: !!busy, onClick: () => run("reset-access", { action: "reset-access-summary" }) }, "Reset counts")));
		}
		/** Overview tab: what needs you first, then the browser's status and the profiles. */
		function OverviewPanel({ P, t, d, run, busy }) {
			const [name, setName] = React.useState("");
			const stateLabel = (s) => t(s) || s;
			const asks = pendingTabs(d);
			return h(React.Fragment, null,
				asks.length ? h(Group, { id: "dbr-needs", title: t("needsYou") },
					...asks.map((x) => h(Row, { key: x.tabId, title: x.url || "about:blank", hint: `[${x.profile}] ${x.human ? t("human") : t("requested")}${x.takeoverRequest?.reason ? ": " + x.takeoverRequest.reason : ""} — ${x.owner}` },
						h(P.Button, { variant: x.takeoverRequest && !x.human ? "primary" : "outline", disabled: !!busy, onClick: () => openBrowser(x.tabId) }, openBrowserLabel()),
						h(P.Button, { variant: "outline", disabled: !!busy, onClick: () => run("ret" + x.tabId, { action: "return", profile: x.profile, tab: x.tabId }) }, t("returnControl")),
						h(P.Button, { variant: "outline", disabled: !!busy, onClick: () => run("cancel" + x.tabId, { action: "cancel-takeover", profile: x.profile, tab: x.tabId }) }, t("cancelHelp"))))) : null,
				h(Group, { id: "dbr-status", title: t("status") },
					d.backend === "managed"
						? h(Row, { title: d.managed.installed ? "DSH Browser · Chrome " + d.managed.version : "DSH Browser", hint: d.managed.installing ? d.managed.installLog?.at(-1) || t("installing") : d.managed.updateAvailable ? t("installed") + " · Verified release available · Chrome " + d.managed.availableVersion : (d.managed.installed ? t("installed") : t("notInstalled")) + " · " + d.managed.path, error: d.managed.installLog?.at(-1)?.startsWith("Failed:") ? d.managed.installLog.at(-1) : "" },
							h(P.Button, { variant: "outline", disabled: d.managed.installing || !!busy || (d.managed.installed && d.managed.updateAvailable === false), onClick: () => run("install", { action: "install-browser" }) }, d.managed.installing ? t("installing") : d.managed.installed ? t("update") : t("install")))
						: h(Row, { title: d.executablePath || "(no executable)", hint: d.executableFound ? t("installed") : t("notInstalled") }),
					d.legacyProfiles ? h(Row, { title: "Older workspace profiles · " + d.legacyProfiles, hint: d.reuseLegacyProfiles ? "Matching profiles can be reused in place. Newer profiles take priority. Review permissions in Approvals." : "Reuse is disabled. Older data remains on disk." }) : null,
					d.usingSystemChrome ? h(Row, { title: t("systemChrome"), hint: t("systemChromeHint") }) : null,
					d.sandboxFix ? h("div", { className: "dbr-field" },
						h("div", { className: "dbr-rowTitle" }, t("sandboxOff")),
						h("p", { className: "dbr-hint" }, d.sandboxFix.reason)) : null,
					h(Row, { title: t("remoteTitle"), hint: t("remoteHint") }, h(P.Button, { variant: "outline", onClick: () => openBrowser() }, t(openBrowserLabel() === COPY.openDock ? "openDock" : "openRemote"))),
					h(Row, { title: t("takeover"), hint: d.windowMode ? t("windowHint") : t("noWindowHint") })),
				d.accessSummary ? h(AccessPanel, { P, counts: d.accessSummary, busy, run }) : null,
				h(Group, { id: "dbr-profiles", title: t("profiles") },
					...d.profiles.filter((p) => !p.preview).map((p) => h("div", { className: "dbr-row dbr-profile", key: p.name },
						h("div", null,
							h("div", { className: "dbr-rowTitle" }, p.label ? h("span", { title: p.name }, p.label) : p.name, " ", h("span", { className: "dbr-hint" }, "· " + (p.signInWindow ? t("signInOpen") : stateLabel(p.state) + (p.browserVersion ? " " + p.browserVersion : "")) + (p.pendingRestart ? " · " + t("pendingRestart") : ""))),
							p.signInWindow ? h("p", { className: "dbr-hint" }, t("signInHint")) : null,
							p.lastError ? h("p", { className: "dbr-error" }, t("lastError") + ": " + p.lastError.code + " — " + p.lastError.message) : null,
							p.tabs.length ? h("ul", { className: "dbr-tabs" }, p.tabs.map((x) => h("li", { key: x.tabId, title: x.url }, (x.human ? "● " : x.takeoverRequest ? "◆ " : "") + (x.url || "about:blank") + " — " + x.owner))) : h("p", { className: "dbr-hint" }, t("noTabs")),
							p.state === "failed" && p.stderr?.length ? h("p", { className: "dbr-mono" }, p.stderr.slice(-4).join("\n")) : null),
						h("div", { className: "dbr-controls" },
							p.signInWindow
								? [p.tabs.some(tab => tab.signIn) ? h(P.Button, { key: "show", variant: "outline", onClick: () => openRemote(p.tabs.find(tab => tab.signIn).tabId) }, t("showSignIn")) : null,
									h(P.Button, { key: "finish", variant: "primary", disabled: !!busy, onClick: () => run("finish" + p.name, { action: "profile", op: "finish-sign-in", name: p.name }) }, t("finishSignIn"))]
								: d.signInPlace ? h(P.Button, { variant: "outline", disabled: !!busy || !d.enabled, title: t("signInHint"), onClick: () => run("signin" + p.name, { action: "profile", op: "sign-in", name: p.name }) }, t("signIn")) : null,
							p.signInWindow ? null : p.state === "running"
								? [h(P.Button, { key: "r", variant: "outline", disabled: !!busy, onClick: () => run("restart" + p.name, { action: "profile", op: "restart", name: p.name }) }, t("restart")), h(P.Button, { key: "s", variant: "outline", disabled: !!busy, onClick: () => run("stop" + p.name, { action: "profile", op: "stop", name: p.name }) }, t("stop"))]
								: h(P.Button, { variant: "outline", disabled: !!busy || !d.enabled, onClick: () => run("start" + p.name, { action: "profile", op: "start", name: p.name }) }, t("start")),
							h(P.Button, { variant: "outline", disabled: !!busy, onClick: () => run("reset" + p.name, { action: "profile", op: "reset", name: p.name }, t("confirmReset").replace("{name}", p.name)) }, t("resetProfile")),
							p.name !== "default" ? h(P.Button, { variant: "outline", disabled: !!busy, onClick: () => run("del" + p.name, { action: "profile", op: "delete", name: p.name }, t("confirmDelete").replace("{name}", p.name)) }, t("deleteProfile")) : null))),
					h("div", { className: "dbr-field dbr-new" },
						h("input", { className: "dbr-input", "aria-label": t("newProfile"), placeholder: t("newProfile"), value: name, maxLength: 32, onChange: (e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "")) }),
						h(P.Button, { variant: "outline", disabled: !name || !!busy, onClick: () => { run("create", { action: "profile", op: "create", name }); setName(""); } }, t("create")))));
		}
		/** DSH's segmented tabs where available and wide enough; wrapping tab buttons otherwise. */
		function Tabs({ P, label, items, value, onChange, narrow }) {
			if (P.SegmentedTabs && !narrow) return h(P.SegmentedTabs, { items, value, onChange, label, className: "dbr-tabbar" });
			return h("div", { role: "tablist", "aria-label": label, className: "dbr-tabbar dbr-tabfallback" },
				items.map((x) => h("button", { key: x.value, id: x.id, type: "button", role: "tab", "aria-selected": value === x.value, "aria-controls": x.panelId, onClick: () => onChange(x.value) }, x.label)));
		}
		const TAB_KEY = "dsh-browser-settings-tab";
		/**
		 * The settings page, in tabs. One SettingsForm stays mounted across tabs (it
		 * discards unsaved edits when unmounted) and shows the active tab's field groups;
		 * on a tab without fields it appears only while there are unsaved changes.
		 */
		function BrowserSettings(props) {
			const P = require("@deepseek-ai/dsh-client-ui-primitives/client");
			const state = props.useBrowserSettings((s) => s);
			const t = props.t, disabled = !state.writable || state.saving;
			const [st, reload] = useStatus();
			const actions = useActions(t, reload);
			const [tab, setTabState] = React.useState(() => { try { const v = localStorage.getItem(TAB_KEY); return TABS.includes(v) ? v : "overview"; } catch { return "overview"; } });
			const setTab = (v) => { setTabState(v); try { localStorage.setItem(TAB_KEY, v); } catch { /* storage blocked */ } };
			// Fields whose text differs from when the form was last clean: marks the tabs with unsaved edits.
			const saved = React.useRef(null);
			if (!state.dirty || !saved.current) saved.current = Object.fromEntries(ALL.map(([f]) => [f, state.fields[f].text]));
			const changed = new Set(state.dirty ? ALL.map(([f]) => f).filter((f) => state.fields[f].text !== saved.current[f]) : []);
			const tabChanged = (id) => FIELDS.some((g) => g.tab === id && g.fields.some(([f]) => changed.has(f)));
			const groups = FIELDS.filter((g) => g.tab === tab);
			const elsewhere = [...changed].some((f) => !groups.some((g) => g.fields.some(([x]) => x === f)));
			const asks = st.data ? pendingTabs(st.data).length : 0;
			const items = TABS.map((id) => ({ value: id, id: "dbr-tab-" + id, panelId: "dbr-panel", label: t("tab_" + id) + (id === "overview" && asks ? ` (${asks})` : "") + (tabChanged(id) ? " •" : "") }));
			// Four segments need about 400 px; DSH's settings dialog can leave far less on a phone.
			const pageRef = React.useRef(null), [narrow, setNarrow] = React.useState(false);
			React.useLayoutEffect(() => {
				const el = pageRef.current;
				if (!el || typeof ResizeObserver === "undefined") return undefined;
				const ro = new ResizeObserver(() => setNarrow(el.clientWidth < 400));
				ro.observe(el);
				return () => ro.disconnect();
			}, []);
			const withStatus = (render) => st.loading ? h("p", { className: "dbr-hint" }, "…") : st.error ? h("p", { className: "dbr-error", role: "alert" }, t("unreachable").replace("{error}", st.error)) : render({ P, t, d: st.data, ...actions });
			function field(def) {
				const [name, label, type, hint] = def, value = state.fields[name];
				const reset = value.overridden ? h("button", { type: "button", className: "dbr-reset", disabled, onClick: () => props.resetField(name) }, t("reset")) : null;
				if (type === "boolean") return h(Row, { key: name, title: label, hint, reset }, h(P.Switch, { id: "dbr-" + name, checked: value.text === "true", label, disabled, onChange: (on) => {
					const risk = name === "blockForeignBrowserTools" ? !on : on;
					if (!risk || !sensitiveChanges[name] || window.confirm(sensitiveChanges[name])) props.edit(name, String(on));
				} }));
				if (type === "enum") return h(Row, { key: name, title: label, hint, reset }, h(Dropdown, { P, id: "dbr-" + name, value: value.text, options: ENUMS[name], disabled, label, onSelect: (v) => {
					if (name === "profileScope" && v === "shared" && value.text !== v &&
						!window.confirm("Let agents across workspaces reuse the same browser logins, cookies and history?")) return;
					props.edit(name, v);
				} }));
				return h("div", { className: "dbr-field dbr-value", key: name }, h(P.SettingsValueField, { id: "dbr-" + name, label, hint, overriddenLabel: t("overridden"), resetLabel: t("reset"), invalidLabel: t(type === "array" ? "invalidList" : "invalid"), disabled, ...value, numeric: type === "number", onEdit: (text) => props.edit(name, text), onReset: () => props.resetField(name) }));
			}
			const group = (g) => h(Group, { key: g.group, id: "dbr-g-" + g.group, title: t(g.group) }, ...g.fields.map(field));
			// Each tab: its panels, then its settings with the Save bar last.
			return h("div", { className: "dbr-page", ref: pageRef },
				h("h2", { className: "dbr-title" }, t("title")),
				h("p", { className: "dbr-desc" }, t("description")),
				h(Tabs, { P, label: t("tabsLabel"), items, value: tab, onChange: setTab, narrow }),
				h("div", { id: "dbr-panel", className: "dbr-stack dbr-tab-panel", role: "tabpanel", "aria-labelledby": "dbr-tab-" + tab },
					tab === "overview" ? withStatus((p) => h(OverviewPanel, p)) : null,
					tab === "approvals" ? withStatus((p) => h(RulesPanel, p)) : null,
					tab === "advanced" ? h("p", { className: "dbr-hint" }, t("advancedHint")) : null,
					tab === "advanced" ? withStatus((p) => h(TuningPanel, p)) : null,
					actions.err ? h("p", { className: "dbr-error", role: "alert" }, actions.err) : null,
					h("div", { hidden: !groups.length && !state.dirty },
						h(P.SettingsForm, { labels: { unavailable: t("unavailable"), readOnly: t("readOnly"), saveFailed: t("saveFailed"), save: t("save"), saving: t("saving") }, state, onSave: props.save, onDiscard: props.discard },
							h("div", { className: "dbr-stack" },
								elsewhere ? h("p", { className: "dbr-hint", role: "status" }, t("unsavedElsewhere")) : null,
								...groups.map((g) => g.group === "automation" ? h("details", { key: g.group, className: "dbr-advanced" }, h("summary", null, t(g.group)), ...g.fields.map(field)) : group(g)))))));
		}
		function createController(scope, primitives) {
			const listeners = new Set();
			const model = new primitives.SettingsFormModel(scope, ALL.map(spec));
			const project = () => ({ ...model.shell(), fields: Object.fromEntries(ALL.map(([f]) => [f, model.field(f)])) });
			let snapshot = project();
			let disposed = false;
			const publish = () => { if (disposed) return; snapshot = project(); for (const l of listeners) l(); };
			const off = model.bind(() => model.shell()).subscribe(publish);
			return {
				store: { getSnapshot: () => snapshot, subscribe(l) { listeners.add(l); return () => listeners.delete(l); } },
				...model.actions(),
				dispose() { disposed = true; off(); model.dispose(); listeners.clear(); },
			};
		}
		function installSettings(ctx) {
			const mirror = ctx.configForms.describe();
			let current = "", unmount = () => {};
			const refresh = () => {
				const namespaces = mirror.getSnapshot().view?.namespaces ?? [];
				const ns = namespaces.find((entry) => {
					const root = entry.schema?.refs?.[entry.schema.uid] ?? entry.schema;
					return root?.dict?.blockForeignBrowserTools && root?.dict?.coordinateActions && root?.dict?.stepSubmitGrantMinutes;
				})?.ns ?? "";
				if (current === ns) return;
				unmount(); current = ns; unmount = () => {};
				if (!ns) return;
				const id = "dsh-browser";
				const primitives = require("@deepseek-ai/dsh-client-ui-primitives/client");
				const controller = createController(ctx.configForms.get(ns), primitives);
				const offSlot = ctx.slots.inject("settings.section", () => ctx.slots.register({
					name: "settings.section", id, order: 32, label: () => ctx.locale.bind(NS)("title"), locale: NS,
					inject: () => ({ hooks: { browserSettings: controller.store }, edit: controller.edit, resetField: controller.resetField, save: controller.save, discard: controller.discard }),
				}, BrowserSettings));
				const offIcon = ctx.slots.inject("settings.section.icon", () => ctx.slots.register({
					name: "settings.section.icon", id
				}, primitives.IconBrowseOutlineMedium));
				unmount = () => { offSlot(); offIcon(); controller.dispose(); };
			};
			ctx.effect(() => { const off = mirror.subscribe(refresh); refresh(); mirror.ensure(); return () => { off(); unmount(); }; }, "dsh-browser settings section");
		}
		/*
		 * Chat cards, made like DSH Enhanced's restart card: a small card with a header
		 * (tool · title), short status lines and one row of small buttons, the live action
		 * filled. A card stays where it was raised, in the conversation outside the turn's
		 * collapsed work; once answered its buttons grey out and a line says what happened,
		 * remembered on this device so it reads the same after a reload.
		 */
		const K = {
			card: { border: "1px solid var(--dsw-alias-border-l1)", background: "var(--dsw-alias-bg-layer-1)", borderRadius: 10, padding: "8px 10px", maxWidth: "100%", boxSizing: "border-box", margin: "4px 0" },
			head: { display: "flex", alignItems: "baseline", gap: 8, marginBottom: 6, minWidth: 0 },
			tool: { color: "var(--dsw-alias-label-secondary)", fontSize: 12, flex: "none" },
			title: { color: "var(--dsw-alias-label-primary)", fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 },
			text: { color: "var(--dsw-alias-label-primary)", fontSize: 12, lineHeight: "18px", overflowWrap: "anywhere" },
			muted: { color: "var(--dsw-alias-label-secondary)", fontSize: 12, lineHeight: "18px", overflowWrap: "anywhere" },
			error: { color: "var(--dsw-alias-state-error-primary)", fontSize: 12, lineHeight: "18px", overflowWrap: "anywhere" },
			row: { display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 },
			btn: { flex: "none", border: "1px solid var(--dsw-alias-border-l2)", background: "var(--dsw-alias-bg-layer-2)", color: "var(--dsw-alias-label-primary)", borderRadius: 8, fontSize: 12, lineHeight: "18px", padding: "4px 12px", cursor: "pointer", transition: "background-color .1s, border-color .1s, opacity .1s" },
			primary: { border: "1px solid transparent", background: "var(--dsw-alias-button-info-fill)", color: "#fff", fontWeight: 600 },
			off: { opacity: 0.45, cursor: "default", border: "1px solid var(--dsw-alias-border-l1)", background: "var(--dsw-alias-bg-layer-1)" },
			field: { width: "100%", boxSizing: "border-box", marginTop: 8, padding: "4px 8px", borderRadius: 8, border: "1px solid var(--dsw-alias-border-l2)", background: "var(--dsw-alias-bg-base)", color: "inherit", font: "inherit", fontSize: 12, lineHeight: "18px" },
		};
		function Btn({ primary, disabled, onClick, children }) {
			return h("button", { type: "button", style: disabled ? { ...K.btn, ...K.off } : primary ? { ...K.btn, ...K.primary } : K.btn, disabled: !!disabled, onClick }, children);
		}
		function Card({ tool, title, attrs, children }) {
			return h("div", { style: K.card, ...attrs }, h("div", { style: K.head }, h("span", { style: K.tool }, tool), h("span", { style: K.title, title }, title)), children);
		}
		const remember = {
			get(key) { try { return JSON.parse(localStorage.getItem("dsh-browser.card." + key) ?? "null"); } catch { return null; } },
			set(key, value) { try { localStorage.setItem("dsh-browser.card." + key, JSON.stringify(value)); } catch { /* private mode */ } },
		};

		/** What the sign-in browser should suit: this device. The panel tells it its exact size once it shows it. */
		const signInDevice = () => {
			const touch = !!window.matchMedia?.("(pointer: coarse)").matches;
			return { scale: window.devicePixelRatio || 1, touch, ...(touch ? { width: window.innerWidth, height: window.innerHeight } : {}) };
		};
		const TAKEOVER = /Takeover requested for tab (t_[0-9a-f]+) \(profile ([a-z0-9-]+)\)/;
		function resultText(block) {
			const content = Array.isArray(block?.content) ? block.content : [];
			return content.filter((c) => c && c.type === "text" && typeof c.text === "string").map((c) => c.text).join("\n");
		}
		const argsOf = (block) => { try { return JSON.parse(block?.call?.argsRaw ?? block?.argsRaw ?? "{}") ?? {}; } catch { return {}; } };
		const settledBlock = (props) => props.block?.kind === "tool-result" || props.phase === "result";
		/**
		 * A request for the user's help in a browser tab (browser_takeover): Done and Cancel while it
		 * is open; afterwards the buttons grey out and the outcome stays.
		 */
		function TakeoverCard(props) {
			const t = (k) => COPY[k];
			const text = settledBlock(props) ? resultText(props.block) : "";
			const m = TAKEOVER.exec(text);
			const [tab, setTab] = React.useState(undefined); // undefined: loading, null: gone
			const [err, setErr] = React.useState("");
			const [busy, setBusy] = React.useState(false);
			const [note, setNote] = React.useState("");
			const tabId = m?.[1], profile = m?.[2];
			const active = (x) => !!x && (!!x.takeoverRequest || !!x.human);
			const load = React.useCallback(async () => {
				const r = await fetch(api("status"), { credentials: "same-origin", cache: "no-store" });
				const j = await r.json();
				if (!j.ok) throw new Error(j.error || "HTTP " + r.status);
				const tabs = j.profiles.find((p) => p.name === profile)?.tabs ?? [], own = tabs.find((x) => x.tabId === tabId);
				const found = own ? { ...own, profile, windowMode: j.windowMode, signInPlace: j.signInPlace, others: tabs.some((x) => x !== own && /^https?:/.test(x.url)) } : null;
				setTab(found);
				return found;
			}, [tabId, profile]);
			React.useEffect(() => {
				if (!tabId) return undefined;
				let stop = false, timer = 0;
				const tick = async () => { let x; try { x = await load(); } catch { x = undefined; } if (!stop && (x === undefined || active(x))) timer = setTimeout(tick, 2000); };
				tick();
				return () => { stop = true; clearTimeout(timer); };
			}, [tabId, load]);
			const reason = tab?.takeoverRequest?.reason || tab?.lastTakeover?.reason || argsOf(props.block).reason || "";
			const outcome = tab && !active(tab) ? (tab.lastTakeover?.outcome === "cancelled" ? "cancelled" : "done") : null;
			React.useEffect(() => { if (tabId && outcome) remember.set("help." + tabId, { outcome, reason }); }, [tabId, outcome, reason]);
			if (!settledBlock(props)) return h(Card, { tool: "browser_takeover", title: t("cardTitle") }, h("div", { style: K.muted }, t("cardAsking")));
			if (props.block?.isError || !m) return h(Card, { tool: "browser_takeover", title: t("cardFailed") }, h("div", { style: K.error }, (props.block?.error?.reason || text || "").replace(/^Error:\s*/, "").slice(0, 400)));
			const act = async (body) => { setBusy(true); setErr(""); try { await post(body); await load(); } catch (e) { setErr(e.message); } finally { setBusy(false); } };
			const kept = tab === null ? remember.get("help." + tabId) : null;
			const done = outcome ?? kept?.outcome ?? null;
			const live = !!tab && !done;
			const signing = live ? tab.signIn : undefined, canSignIn = live && !signing && !!tab.takeoverRequest?.signIn && !!tab.signInPlace;
			const signIn = async () => {
				if (tab.others && !window.confirm(t("signInOthers"))) return;
				setBusy(true); setErr("");
				try {
					const result = await post({ action: "profile", op: "sign-in", name: profile, tab: tabId, force: true, ...signInDevice() });
					if (result.place === "panel") openBrowser(tabId, props.sessionId);
					await load();
				} catch (e) { setErr(e.message); } finally { setBusy(false); }
			};
			const status = tab === undefined ? h("div", { style: K.muted }, "…")
				: done === "cancelled" ? h("div", { style: K.muted }, "✕ " + t("cardCancelled"))
				: done ? h("div", { style: K.muted }, "✓ " + t("cardDone"))
				: tab === null ? h("div", { style: K.muted }, t("cardClosed"))
				: signing ? h("div", { style: K.muted }, signing === "away" ? t("cardAway") : t("cardSigningIn"))
				: canSignIn && !tab.human ? h("div", { style: K.muted }, t("cardSignIn"))
				: h("div", { style: K.muted }, tab.human ? t("cardInUse") + " " + t("cardWindow") : t("cardWindow"));
			return h(Card, { tool: "browser_takeover", title: t("cardTitle"), attrs: { "data-dbr-takeover": tabId } },
				reason || kept?.reason ? h("div", { style: K.text }, reason || kept.reason) : null,
				tab?.url ? h("div", { style: K.muted }, tab.url) : null,
				status,
				live ? h("input", { type: "text", style: K.field, value: note, maxLength: 500, placeholder: t("cardNote"), "aria-label": t("cardNote"), onChange: (e) => setNote(e.target.value) }) : null,
				h("div", { style: K.row },
					canSignIn ? h(Btn, { primary: true, disabled: busy, onClick: signIn }, busy ? t("signInOpening") : t("signInHere")) : null,
					signing === "open" ? h(Btn, { primary: true, onClick: () => openBrowser(tabId, props.sessionId) }, t("showSignIn")) : null,
					h(Btn, { primary: live && !canSignIn && signing !== "open", disabled: !live || busy, onClick: () => act({ action: "return", profile, tab: tabId, note }) }, t("returnControl")),
					h(Btn, { disabled: !live || busy, onClick: () => act({ action: "cancel-takeover", profile, tab: tabId, note }) }, t("cancelHelp")),
					signing ? null : h(Btn, { disabled: !live, onClick: () => openBrowser(tabId, props.sessionId) }, openBrowserLabel()),
					tab?.windowMode !== false && !signing ? h(Btn, { disabled: !live || busy, onClick: () => act({ action: "show", profile, tab: tabId }) }, t("showWindow")) : null),
				err ? h("div", { style: K.error, role: "alert" }, err) : null);
		}
		/**
		 * One shared status poll for the approval cards: it runs only while a card is
		 * mounted, and every card reads the same snapshot.
		 */
		const pendingStore = (() => {
			const listeners = new Set();
			let snapshot = { items: [], windowMode: false, loaded: false }, timer = 0;
			const tick = async () => {
				try {
					const r = await fetch(api("status"), { credentials: "same-origin", cache: "no-store" });
					const j = await r.json();
					if (j.ok) { snapshot = { items: j.pending ?? [], windowMode: !!j.windowMode, loaded: true }; for (const l of listeners) l(); }
				} catch { /* try again */ }
				timer = listeners.size ? setTimeout(tick, snapshot.items.some((x) => x.open || x.state === "waiting" || x.state === "deciding" || x.state === "running") ? 2000 : 6000) : 0;
			};
			return {
				get: () => snapshot,
				refresh: () => { clearTimeout(timer); tick(); },
				subscribe(l) { listeners.add(l); if (listeners.size === 1) tick(); return () => { listeners.delete(l); if (!listeners.size) { clearTimeout(timer); timer = 0; } }; },
			};
		})();
		const sameSession = (a, b) => String(a ?? "").replace(/^session-/, "") === String(b ?? "").replace(/^session-/, "") && !!a;
		const OUTCOME = { done: "✓ Approved — the browser did it.", rejected: "✕ Not done.", failed: "⚠ Approved, but it could not be done; the agent was told why.", void: "Out of date (the page changed or the agent asked again) — not done.", deciding: "Working on it…", running: "Working on it…" };
		/**
		 * One approval the agent is waiting on. Approvals the agent asked through DSH's own
		 * question card are answered there, so they show nothing here (no second card).
		 */
		function ApprovalCard({ id }) {
			const snap = React.useSyncExternalStore(pendingStore.subscribe, pendingStore.get, pendingStore.get);
			const [busy, setBusy] = React.useState(false), [err, setErr] = React.useState(""), [chosen, setChosen] = React.useState("");
			const live = snap.items.find((x) => x.kind === "approval" && x.id === id) ?? null;
			React.useEffect(() => {
				if (live) remember.set("approval." + id, { asked: live.asked, state: live.state, headline: live.headline, choices: live.choices, chosen: chosen || remember.get("approval." + id)?.chosen || "" });
			}, [id, live?.state, live?.asked]);
			const x = live ?? remember.get("approval." + id);
			if (!x || x.asked) return null; // unknown here (an old one) or answered in DSH's question card
			const act = async (label) => { setBusy(true); setErr(""); setChosen(label); try { await post({ action: "answer-approval", id, choice: label }); } catch (e) { setErr(e.message); } finally { setBusy(false); pendingStore.refresh(); } };
			const waiting = x.state === "waiting" && !!live;
			const picked = chosen || x.chosen;
			return h(Card, { tool: "browser", title: COPY.approvalTitle, attrs: { "data-dbr-approval": id } },
				h("div", { style: K.text }, x.headline),
				x.details ? h("details", { style: { ...K.muted, marginTop: 2 } }, h("summary", { style: { cursor: "pointer" } }, COPY.pendingDetails), h("div", { style: { whiteSpace: "pre-wrap", marginTop: 4 } }, x.details)) : null,
				waiting ? null : h("div", { style: { ...K.muted, marginTop: 4 } }, (picked ? picked + " — " : "") + (OUTCOME[x.state] ?? (live ? "" : COPY.approvalGone))),
				h("div", { style: K.row }, ...(x.choices ?? []).map((label, i) => h(Btn, { key: label, primary: waiting && i === 0, disabled: !waiting || busy, onClick: () => act(label) }, label))),
				err ? h("div", { style: K.error, role: "alert" }, err) : null);
		}
		/** The browser_controls card: the browser's buttons, on request. */
		const CONTROLS = /Browser controls for (?:tab (t_[0-9a-f]+)|the browser) \(profile ([a-z0-9-]+)\)/;
		function ControlsCard(props) {
			const [msg, setMsg] = React.useState(""), [busy, setBusy] = React.useState(false);
			if (!settledBlock(props)) return h(Card, { tool: "browser_controls", title: COPY.remoteTitle }, h("div", { style: K.muted }, "…"));
			const m = CONTROLS.exec(resultText(props.block));
			if (props.block?.isError || !m) return h(Card, { tool: "browser_controls", title: COPY.remoteTitle }, h("div", { style: K.error }, resultText(props.block).replace(/^Error:\s*/, "").slice(0, 300) || COPY.cardFailed));
			const [, tabId, profile] = m;
			const act = async (body, done) => { setBusy(true); setMsg(""); try { const result = await post(body); setMsg(typeof done === "function" ? done(result) : done); } catch (e) { setMsg(e.message); } finally { setBusy(false); } };
			return h(Card, { tool: "browser_controls", title: COPY.remoteTitle, attrs: { "data-dbr-controls": "" } },
				h("div", { style: K.muted }, COPY.controlsHint),
				h("div", { style: K.row },
					h(Btn, { primary: true, onClick: () => openBrowser(tabId, props.sessionId) }, openBrowserLabel()),
					resultText(props.block).includes("Sign in to sites") ? h(Btn, { disabled: busy, onClick: () => { if (window.confirm(COPY.signInConfirm)) act({ action: "profile", op: "sign-in", name: profile, tab: tabId, force: true, ...signInDevice() }, result => { if (result.place !== "panel") return COPY.signInOpenedWindow; openBrowser(tabId, props.sessionId); return COPY.signInOpened; }); } }, COPY.signIn) : null),
				msg ? h("div", { style: { ...K.muted, marginTop: 6 } }, msg) : null);
		}

		/*
		 * Conversation blocks (DSH's conversation assembler, as DSH Enhanced's restart card):
		 * a block per help request, controls card and approval, anchored where it was raised
		 * in the turn and shown outside the collapsed work. The tool trace then only points to it.
		 */
		let inConversation = false;
		const NODE = { takeover: "dsh-browser-takeover", controls: "dsh-browser-controls", approval: "dsh-browser-approval", preview: "dsh-browser-preview" };
		const previewTab = (block) => !block?.isError && /^Opened (?:workspace preview|a preview of [^\n]+) in tab (t_[0-9a-f]+)\b/.exec(resultText(block))?.[1];
		function PreviewCard({ block, sessionId }) {
			const id = previewTab(block);
			if (!id) return null;
			return h(Card, { tool: "browser_preview", title: "Workspace preview" },
				h("div", { style: K.row }, h(Btn, { onClick: () => openBrowser(id, sessionId) }, openBrowserLabel())));
		}
		const callIdOf = (event) => event.type === "tool/call" ? event.data.callId : event.data.subCallId;
		const callMatch = (name) => (event) => { if (event.data?.name !== name) return null; const id = callIdOf(event); return typeof id === "string" && id !== "" ? { id, role: "start" } : null; };
		function resultMatch(event) {
			if (event.surfaceOp !== "append") return null;
			const id = event.data?.message?.source?.callId;
			return typeof id === "string" && id !== "" ? { id, role: "update" } : null;
		}
		function eventBlock(name, event, previous) {
			const data = event.data;
			if (event.type === "tool/result") return { kind: "tool-result", callId: data.message.source.callId, call: { name, argsRaw: previous?.argsRaw ?? previous?.call?.argsRaw ?? "{}" }, content: data.message.content ?? [], isError: data.message.isError === true };
			const nested = event.type !== "tool/call";
			const callId = nested ? data.subCallId : data.callId;
			const argsRaw = nested ? JSON.stringify(data.arguments ?? {}) : data.arguments;
			if (event.type === "tool/ptc-dispatch") return { kind: "tool-result", callId, call: { name, argsRaw }, content: data.content ?? [], isError: data.isError === true };
			return { phase: "start", callId, name, argsRaw };
		}
		const viewNode = (kind, context, data) => {
			const first = context.start ?? context.matches[0];
			return { key: context.key, id: context.id, kind, target: "chat", anchorSeq: first.event.seq + 0.01, location: first.location, visibility: "visible", groupTree: "turn", data };
		};
		function toolDefinition(kind, name, wanted = () => true) {
			return {
				kind, target: "chat",
				match: { "tool/call": callMatch(name), "tool/result": resultMatch, "tool/ptc-dispatch-start": callMatch(name), "tool/ptc-dispatch": callMatch(name) },
				start: (_context, match) => eventBlock(name, match.event),
				update: (context, match) => eventBlock(name, match.event, context.state),
				buildViewNode: (context) => context.state === undefined || !wanted(context.state) ? null : viewNode(kind, context, { block: context.state }),
			};
		}
		const isRequest = (block) => (argsOf(block).action ?? "request") === "request";
		// An approval raised by any browser tool: its result says "Needs the user's approval … (approval apv_…)".
		const APPROVAL = /Needs the user's approval:[\s\S]*?\(approval (apv_[0-9a-f]+)\)/;
		function approvalMatch(event) {
			if (event.type === "tool/result" && event.surfaceOp !== "append") return null;
			if (event.type !== "tool/result" && !String(event.data?.name ?? "").startsWith("browser_")) return null;
			const content = event.type === "tool/result" ? event.data?.message?.content : event.data?.content;
			const m = APPROVAL.exec(resultText({ content }));
			return m ? { id: m[1], role: "start" } : null;
		}
		const approvalDefinition = {
			kind: NODE.approval, target: "chat",
			match: { "tool/result": approvalMatch, "tool/ptc-dispatch": approvalMatch },
			start: (_context, match) => ({ approval: approvalMatch(match.event)?.id }),
			update: (context) => context.state,
			buildViewNode: (context) => context.state?.approval ? viewNode(NODE.approval, context, { approval: context.state.approval }) : null,
		};
		const definitions = [toolDefinition(NODE.takeover, "browser_takeover", isRequest), toolDefinition(NODE.controls, "browser_controls"), approvalDefinition,
			toolDefinition(NODE.preview, "browser_preview", (block) => !!previewTab(block))];
		/** In the tool trace, when the card is in the conversation: a pointer to it (other takeover actions show their result). */
		function TraceNote(props) {
			if (props.toolName === "browser_takeover" && !isRequest(props.block)) return h("span", { style: K.muted }, resultText(props.block).replace(/^Error:\s*/, "").slice(0, 300));
			return h("span", { style: K.muted, "data-dbr-trace": "1" }, COPY.cardInChat);
		}

		/**
		 * Fallback without DSH's conversation blocks: what the turn still waits on, after the
		 * turn's collapsed work (approvals not asked in DSH's question card, open help requests).
		 */
		function PendingForTurn(props) {
			const snap = React.useSyncExternalStore(pendingStore.subscribe, pendingStore.get, pendingStore.get);
			if (inConversation) return null;
			const sessionId = props.sessionKey ?? props.sessionId;
			const turn = props.turn?.turn;
			const items = snap.items.filter((x) => sameSession(x.session, sessionId) && turn !== undefined && x.turn === turn && x.kind === "approval" && !x.asked && x.state === "waiting");
			if (!items.length) return null;
			return h("div", { "data-dbr-pending": "" }, ...items.map((x) => h(ApprovalCard, { key: x.id, id: x.id })));
		}

		function apply(ctx) {
			ctx.inject?.(["uiWorkspace"], (scope) => scope.effect(() => {
				workspaceNavigation = scope.uiWorkspace;
				return () => { if (workspaceNavigation === scope.uiWorkspace) workspaceNavigation = undefined; };
			}, "dsh-browser return to dock session"));
			ctx.inject?.(["uiSession"], scope => scope.effect(() => {
				pendingInteractions = scope.uiSession.pendingInteractions;
				protectMobileApproval();
				const stop = pendingInteractions.subscribe(protectMobileApproval);
				return () => { stop(); pendingInteractions = undefined; protectedApprovals.clear(); };
			}, "dsh-browser mobile approvals"));
			ctx.inject?.(["sidebarRight", "sidebarRightTabs"], (scope) => {
				if (!scope.sidebarRight.mounted || !scope.sidebarRight.tabsIn) return;
				const P = require("@deepseek-ai/dsh-client-ui-primitives/client");
				scope.effect(() => {
					const unregister = scope.sidebarRightTabs.register({ id: BROWSER_KIND, kind: BROWSER_KIND,
						patterns: [BROWSER_PAGE + "*"], keepMounted: true,
						canOpen: (address) => address.startsWith(BROWSER_PAGE) && browserTabId(address.slice(BROWSER_PAGE.length)),
						title: () => COPY.remoteTitle });
					const unregisterLauncher = scope.sidebarRightTabs.register({
						id: BROWSER_LAUNCHER, kind: BROWSER_LAUNCHER, multiple: true, keepMounted: true, title: () => "New tab",
						guide: [{ id: "open", order: 30, title: () => COPY.remoteTitle, description: () => "Open a new browser tab", icon: P.IconGlobeOutlineRegular }],
					});
					sidebar = scope.sidebarRight;
					const stopWatching = watchDockPages(sidebar);
					return () => { stopWatching(); if (sidebar === scope.sidebarRight) sidebar = undefined; unregisterLauncher(); unregister(); };
				}, "dsh-browser dock tab type");
				scope.slots.inject("sidebar.right.pane.tab", () => scope.slots.register({ name: "sidebar.right.pane.tab", key: BROWSER_KIND }, BrowserDock));
				scope.slots.inject("sidebar.right.pane.tab", () => scope.slots.register({ name: "sidebar.right.pane.tab", key: BROWSER_LAUNCHER }, BrowserLauncher));
				scope.slots.inject("sidebar.right.pane.tab.title", () => scope.slots.register({ name: "sidebar.right.pane.tab.title", key: BROWSER_KIND }, BrowserDockTitle));
				scope.slots.inject("sidebar.right.pane.tab.title", () => scope.slots.register({ name: "sidebar.right.pane.tab.title", key: BROWSER_LAUNCHER }, BrowserDockTitle));
			});
			// Cards in the tool trace and after the turn: used when DSH has no conversation blocks.
			ctx.slots.inject("tool.call.toolview", () => {
				ctx.slots.register({ name: "tool.call.toolview", key: "browser_takeover", priority: 100 }, TakeoverCard);
				ctx.slots.register({ name: "tool.call.toolview", key: "browser_controls", priority: 100 }, ControlsCard);
			});
			ctx.slots.inject("conversation.chat.turnTail", () => ctx.slots.register({ name: "conversation.chat.turnTail", id: "dsh-browser-pending", order: -10, inject: (sessionId) => ({ sessionKey: sessionId }) }, PendingForTurn));
			// With them: each card is a block in the conversation where it was raised, and the trace points to it
			// (the lower priority renders).
			ctx.inject?.(["uiConversation"], (scope) => {
				scope.slots.inject("conversation.chat.node", () => {
					inConversation = true;
					for (const d of definitions) scope.uiConversation.events.register(d);
					scope.slots.register({ name: "conversation.chat.node", key: NODE.takeover }, (props) => h(TakeoverCard, { block: props.node.data.block, sessionId: props.sessionId }));
					scope.slots.register({ name: "conversation.chat.node", key: NODE.controls }, (props) => h(ControlsCard, { block: props.node.data.block, sessionId: props.sessionId }));
					scope.slots.register({ name: "conversation.chat.node", key: NODE.preview }, (props) => h(PreviewCard, { block: props.node.data.block, sessionId: props.sessionId }));
					scope.slots.register({ name: "conversation.chat.node", key: NODE.approval }, (props) => h(ApprovalCard, { id: props.node.data.approval }));
					scope.slots.inject("tool.call.toolview", () => {
						scope.slots.register({ name: "tool.call.toolview", key: "browser_takeover", priority: 0 }, (props) => h(TraceNote, { ...props, toolName: "browser_takeover" }));
						scope.slots.register({ name: "tool.call.toolview", key: "browser_controls", priority: 0 }, (props) => h(TraceNote, { ...props, toolName: "browser_controls" }));
					});
				});
			});
			ctx.effect(() => { const style = document.createElement("style"); style.dataset.pluginCss = "dsh-browser/settings.css"; style.textContent = CSS; document.head.appendChild(style); return () => style.remove(); }, "dsh-browser styles");
			ctx.inject(["locale", "configForms"], (scope) => {
				scope.effect(() => scope.locale.register(NS, { en: COPY, zh: { ...COPY, title: "DSH 浏览器", save: "保存", saving: "保存中…", advanced: "高级设置", reset: "恢复默认" } }), "dsh-browser settings locale");
				installSettings(scope);
			});
		}
		return { apply, inject: ["slots"], __testing: { permissionSummary, FIELDS, TABS, ENUMS, spec, BrowserSettings, createController, COPY, TakeoverCard, TAKEOVER, PendingForTurn, pendingStore, ControlsCard, CONTROLS, ApprovalCard, definitions, NODE } };
	},
});
