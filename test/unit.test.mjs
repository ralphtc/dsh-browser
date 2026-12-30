import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync, symlinkSync, rmSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { actionFingerprint, classifyActivation, classifyDialog, classifyNavigation, compileHints, describeForApproval, displayUrl, sanitizeUrl, scrubText } from "../lib/policy.js";
import { parseResponse, parseSnapshot, walk } from "../lib/mcp-parse.js";
import { renderObservation } from "../lib/observe.js";
import { resolveUpload } from "../lib/files.js";

const here = dirname(fileURLToPath(import.meta.url));
const tmp = () => { mkdirSync(join(here, "..", ".test-runtime"), { recursive: true }); return mkdtempSync(join(here, "..", ".test-runtime", "unit-")); };

test("URLs and free text are scrubbed of credentials and tokens", () => {
	const u = sanitizeUrl("https://user:pw@example.test/cb?code=abc123&state=xyz&page=2&ref=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig#access_token=zzz");
	assert.ok(!u.includes("pw@"));
	assert.match(u, /code=\[redacted\]/);
	assert.match(u, /state=\[redacted\]/);
	assert.match(u, /page=2/);
	assert.match(u, /ref=\[redacted\]/);
	assert.match(u, /#\[redacted\]$/);
	assert.equal(scrubText("Authorization: Bearer abcdefghijklmnop1234"), "Authorization: Bearer [redacted]");
	assert.match(scrubText("go to https://x.test/a?token=QWERTYUIOPASDFGHJKLZXCVB12 now"), /token=\[redacted\] now/);
});

const button = (name, form) => ({ tag: "button", type: "", role: "", name, text: name, submitter: !!form, form, origin: "https://jobs.test", frameUrl: "https://jobs.test/apply", topFrame: true });
const postForm = (fields = []) => ({ action: "https://jobs.test/apply", method: "post", fields, submitters: [] });

const kind = (info, opts) => classifyActivation(info, opts).kind;
const pw = { type: "password", sensitive: true, hasValue: true };
const filled = (type, value = "x") => ({ type, value });

test("only actions that send data or are hard to undo are gated; everything else is an interaction", () => {
	// Keys, script controls, toggles, links, banners, search.
	assert.equal(kind({ tag: "span", name: "", form: postForm([filled("text")]) }, { via: "enter" }), "interaction", "Enter on a span in a form is a key press");
	assert.equal(kind({ tag: "div", name: "Yes", hasClickHandler: true, form: postForm([filled("text")]) }), "interaction", "a custom Yes/No answer");
	assert.equal(kind({ ...button(""), submitter: false, form: postForm() }), "interaction", "unlabelled script button");
	assert.equal(kind({ ...button("Add another"), submitter: false }), "interaction");
	assert.equal(kind({ ...button("Expand all sections"), submitter: false, group: { fields: [filled("text")] } }), "interaction");
	assert.equal(kind({ ...button("Accept"), consent: true }), "interaction", "cookie banner");
	assert.equal(kind({ tag: "a", name: "Careers", link: { href: "https://jobs.test/careers" } }), "interaction");
	assert.equal(kind(button("Submit search", postForm([{ type: "text", name: "q", value: "nurse" }]))), "interaction", "search form, whatever the button says");
	assert.equal(kind(button("Go", { ...postForm([filled("text")]), method: "get" })), "interaction", "same-site GET form");
	assert.equal(kind({ tag: "input", type: "checkbox", name: "I accept the terms", toggle: { checked: false }, form: postForm([pw]) }), "interaction", "ticking a box");
	assert.equal(kind({ tag: "label", name: "Terms of Use Read and accept the data privacy statement", hasClickHandler: true, toggle: { checked: false } }), "interaction", "the label of a box");
	// Sending data: by what is sent, whatever the button says.
	assert.equal(kind(button("Go", postForm([filled("text"), filled("email")]))), "submit", "neutral label, POST form with data");
	assert.equal(kind(button("Continue", postForm([filled("text")]))), "step");
	assert.equal(kind(button("Weiter", postForm([filled("text")]))), "step", "German step button");
	assert.equal(kind(button("Submit and continue", postForm([filled("text")]))), "submit", "hard-to-undo wording wins over step");
	assert.equal(kind(button("Continue", postForm([filled("text")])), { intent: "next_step" }), "step");
	assert.equal(kind(button("Submit application", postForm([filled("text")])), { intent: "next_step" }), "submit", "intent cannot lower a final submission");
	assert.equal(kind({ tag: "input", type: "text", name: "Email", form: postForm([filled("email")]) }, { via: "enter" }), "submit", "Enter in a text field submits its form");
	// Credentials.
	assert.equal(kind(button("Anmelden", postForm([filled("email"), pw]))), "signIn", "sign-in in any language");
	assert.equal(kind(button("Next", postForm([pw]))), "signIn", "password step");
	assert.equal(kind(button("Create Account", postForm([filled("email"), filled("email"), pw, pw, filled("text"), filled("text")]))), "signUp");
	assert.equal(kind(button("Submit", postForm([pw, pw]))), "signUp", "setting a new password");
	assert.equal(kind(button("Sign in", { ...postForm([filled("text"), pw]), action: "https://elsewhere.test/login" })), "submit", "password to another site");
	assert.equal(kind(button("Submit", postForm([filled("email")])), { intent: "sign_in" }), "signIn", "account recovery, as declared");
	assert.equal(kind(button("Submit", postForm([filled("email"), filled("text"), filled("text"), filled("text")])), { intent: "sign_in" }), "submit", "intent cannot make a big form a sign-in");
	// Terms.
	assert.equal(kind({ ...button("I Accept"), contextText: "Please read our Data Privacy Statement" }), "terms");
	assert.equal(kind(button("Accept Terms of Use")), "terms");
	assert.equal(kind({ ...button("I agree", postForm([{ type: "checkbox", checked: true }])), contextText: "Terms and conditions" }), "terms");
	assert.equal(kind({ ...button("I agree", postForm([filled("text")])), contextText: "Terms and conditions" }), "submit", "with typed data it is a submission");
	assert.equal(kind(button("Accept offer")), "interaction", "words alone, nothing typed sent: left to the agent's judgement");
	assert.equal(kind(button("Apply on company website"), { intent: "submit" }), "interaction", "nor a declared intent");
	assert.equal(kind(button("Pay now")), "money", "payments still always ask");
	// Every name counts: a label read from the page ("Login") next to the name the agent saw ("Next").
	assert.equal(kind({ ...button("Login", postForm([filled("email")])), text: "Login" }, { names: ["Next"] }), "step");
	assert.equal(kind({ ...button("Next", postForm([filled("email")])) }, { names: ["Submit application"] }), "submit", "any final-sounding name keeps it a submission");
	// Nothing typed is sent and nothing sounds final: a step of the site's flow.
	assert.equal(kind(button("Next", postForm([{ type: "hidden", hidden: true, name: "csrf" }]))), "step");
	assert.equal(kind(button("Verify identity", postForm([{ type: "hidden", hidden: true, name: "state" }]))), "step");
	assert.equal(kind(button("Submit application", postForm([{ type: "hidden", hidden: true, name: "app" }]))), "submit", "a review page's final button");
	assert.equal(kind(button("Continue", { ...postForm([{ type: "hidden", hidden: true }]), action: "https://elsewhere.test/sso" })), "step", "step wording still counts on another site");
	assert.equal(kind(button("Go", { ...postForm([{ type: "hidden", hidden: true }]), action: "https://elsewhere.test/sso" })), "submit", "another site, no step wording: asks");
	// Hard to undo, outside forms; payments.
	assert.equal(kind({ ...button("Delete draft"), submitter: false }), "remove");
	assert.equal(kind({ tag: "div", role: "menuitem", name: "Delete" }), "remove");
	assert.equal(kind({ ...button("Yes, remove it"), submitter: false, contextText: "Remove this position?" }), "remove");
	assert.equal(kind(button("Delete", postForm([{ type: "hidden", hidden: true, name: "id" }]))), "remove", "a form that only says which entry to delete");
	assert.equal(kind(button("Delete", postForm([filled("text")]))), "submit", "with typed data it is a submission");
	assert.equal(kind({ ...button("Skip sign in"), submitter: false, contextText: "Terms of use apply", group: { fields: [{ type: "text", name: "Username" }, { type: "password", sensitive: true, hasValue: false }] } }), "interaction", "empty fields around a button are not data; not a terms acceptance");
	assert.equal(kind({ ...button("Apply to job"), submitter: false }), "interaction", "no data, hard-to-undo wording: left to the agent's judgement");
	assert.equal(kind({ ...button("Apply to job"), submitter: false }, { intent: "open" }), "interaction", "the agent declares it only opens the form");
	assert.equal(kind(button("Apply", postForm([filled("text")])), { intent: "open" }), "submit", "open is ignored when typed data is sent");
	assert.equal(kind({ ...button("Send"), submitter: false, group: { fields: [filled("textarea")] } }), "submit", "script button sending the fields around it");
	for (const label of ["Pay now", "Place order", "Buy", "Checkout", "Donate", "Comprar"]) assert.equal(kind(button(label, postForm())), "money", label);
	assert.equal(kind(button("Continue", postForm([{ name: "cardnumber", label: "Card number", sensitive: true, hasValue: true }]))), "money", "card details in the form");
	assert.equal(kind(button("Continue", postForm([{ type: "text", autocomplete: "cc-number", value: "4111" }]))), "money", "card autocomplete");
	// Profile-wide, files, nothing to inspect.
	assert.equal(kind({ ...button("Delete account"), submitter: false }), "profile_wide");
	assert.equal(kind({ tag: "a", name: "Log out", text: "Log out", link: { href: "https://jobs.test/logout" }, origin: "https://jobs.test" }), "profile_wide");
	assert.equal(kind({ tag: "input", type: "file", isFileInput: true }), "file_chooser");
	assert.equal(kind(null), "submit");
	assert.equal(kind(button("Create Account", { ...postForm([filled("email"), pw, pw]), fields: [filled("email"), pw, pw, { type: "file", files: [{ name: "cv.pdf" }] }] })), "submit", "with files it is a submission");
});

test("signing in with another account (OAuth / SSO consent) is its own kind, recognised by the protocol, not the words", () => {
	const cat = (info, opts) => classifyActivation(info, opts).category;
	const consentPage = "https://www.linkedin.com/oauth/v2/login-success?app_id=52450054&flow=%7B%22scope%22%3A%22r_awliprofile%22%2C%22redirectUri%22%3A%22https%3A%2F%2Fplatform.linkedin.com%22%7D";
	const at = (frameUrl, info) => ({ ...info, origin: new URL(frameUrl).origin, frameUrl });
	const hidden = (name) => ({ type: "hidden", name, hidden: true, value: "x" });
	assert.equal(cat(at(consentPage, button("Allow", postForm([hidden("csrfToken")])))), "authorize", "LinkedIn's Allow");
	assert.equal(cat(at("https://accounts.example.test/o/oauth2/auth?client_id=1&redirect_uri=https%3A%2F%2Fjobs.test&scope=email", button("Continue", { ...postForm(), method: "get" }))), "authorize", "a GET consent form is not a search");
	assert.equal(cat(at("https://idp.test/login", button("Yes", postForm([hidden("client_id"), hidden("redirect_uri"), hidden("state")])))), "authorize", "by the form's own fields");
	assert.equal(cat(at(consentPage, { ...button("Authorize"), submitter: false, hasClickHandler: true })), "authorize", "a script button on a consent page");
	assert.equal(kind(at(consentPage, { ...button("Learn more"), submitter: false, hasClickHandler: true })), "interaction", "other controls on the page stay free");
	assert.equal(cat(at(consentPage, button("Sign in", { ...postForm([{ type: "email", name: "session_key", value: "a@b.test" }, pw]), action: "https://www.linkedin.com/checkpoint/lg/login-submit" }))), "signIn", "signing in on the provider is a sign-in");
	assert.equal(cat(button("Allow", postForm([hidden("csrfToken")]))), "step", "the same button elsewhere is just a step");
});

test("intent save: part of a form saved on the page is a step; submit stays a submission", () => {
	const cat = (info, opts) => classifyActivation(info, opts).category;
	const dialog = { ...button("Save"), submitter: false, hasClickHandler: true, group: { fields: [filled("text"), filled("url")] } };
	assert.equal(cat(dialog, { intent: "save" }), "step");
	assert.equal(cat(dialog, { intent: "submit" }), "submit");
});

test("word hints can be replaced by the user", () => {
	const hints = compileHints({ step: ["onward"], irreversible: [] });
	assert.equal(kind(button("Onward", postForm([filled("text")])), { hints }), "step");
	assert.equal(kind(button("Continue", postForm([filled("text")])), { hints }), "submit");
	assert.equal(kind({ ...button("Submit draft"), submitter: false }, { hints }), "interaction");
	assert.equal(kind(button("下一步", postForm([filled("text")]))), "step", "CJK step words");
});

test("cards show URLs as site and path, without long parameters", () => {
	assert.equal(displayUrl("https://career10.successfactors.com/career?company=MBTCHCM&requestParams=eWRiMJPdUMMpjnBKjlc1tc%2BksTZ42m1RzW4TQQw2KaEpRdCqEjcue66"), "career10.successfactors.com/career (+ parameters)");
	assert.equal(displayUrl("https://jobs.test/"), "jobs.test");
	assert.ok(displayUrl("https://jobs.test/" + "a".repeat(300)).length <= 90);
	const text = describeForApproval({ form: { method: "post", action: "https://jobs.test/apply?token=" + "x".repeat(200), fields: [] } }, { reason: "submits" }, { pageUrl: "https://jobs.test/apply?step=2&session=" + "y".repeat(200) });
	assert.ok(text.split(/\s+/).every((w) => w.length <= 100), "no unbreakable run longer than 100 characters");
});

test("dialogs and navigation", () => {
	assert.equal(classifyDialog({ type: "confirm", message: "Delete this draft permanently?" }, true).kind, "submit");
	assert.equal(classifyDialog({ type: "confirm", message: "Confirm payment of $20?" }, true).kind, "money");
	assert.equal(classifyDialog({ type: "confirm", message: "Delete?" }, false).kind, "interaction");
	assert.equal(classifyNavigation("file:///etc/passwd").kind, "blocked");
	assert.equal(classifyNavigation("javascript:alert(1)").kind, "blocked");
	assert.equal(classifyNavigation("https://jobs.test/signout").kind, "profile_wide");
});

test("fingerprints change when destination or content changes; approval text hides secrets", () => {
	const info = button("Apply", postForm([{ name: "name", type: "text", value: "Jane" }, { name: "pw", type: "password", sensitive: true, hasValue: true, valueHash: "aa" }]));
	const a = actionFingerprint(info);
	assert.equal(a, actionFingerprint(structuredClone(info)));
	assert.notEqual(a, actionFingerprint({ ...info, form: { ...info.form, action: "https://evil.test/x" } }));
	assert.notEqual(a, actionFingerprint({ ...info, form: { ...info.form, fields: [{ name: "name", type: "text", value: "John" }, info.form.fields[1]] } }));
	assert.notEqual(a, actionFingerprint({ ...info, form: { ...info.form, fields: [info.form.fields[0], { ...info.form.fields[1], valueHash: "bb" }] } }));
	const text = describeForApproval(info, { reason: "submits" }, { pageUrl: "https://jobs.test/apply?token=QWERTYUIOPASDFGHJKLZXCVB12" });
	assert.match(text, /•••• \(hidden\)/);
	assert.match(text, /Page: jobs\.test\/apply \(\+ parameters\)/, "parameters (and any token in them) are left out");
});

test("MCP responses and snapshots parse; observation redacts sensitive values and stays bounded", () => {
	const parsed = parseResponse({ text: "### Open tabs\n- 0: [A](http://a/)\n- 1: (current) [B [x]](http://b/)\n### Modal state\n- [File chooser]: can be handled by browser_file_upload\n### Error\nError: Ref e9 not found" });
	assert.deepEqual(parsed.tabs.map((t) => [t.index, t.current, t.title]), [[0, false, "A"], [1, true, "B [x]"]]);
	assert.equal(parsed.modal[0], "[File chooser]: can be handled by browser_file_upload");
	assert.equal(parsed.error, "Ref e9 not found");
	const snap = `- generic [ref=e1]:\n  - heading "Apply" [level=1] [ref=e2]\n  - textbox "Pass" [ref=e3]: s3cret-value\n  - textbox "Name" [ref=e4]: Jane\n  - textbox "One-time code" [ref=e5]: 123456\n  - combobox [ref=e6]:\n    - option "One" [selected]\n    - option "Two"\n  - link "Docs" [ref=e7] [cursor=pointer]:\n    - /url: /docs?token=QWERTYUIOPASDFGHJKLZXCVB12\n  - checkbox "Agree" [checked] [ref=e8]`;
	const tree = parseSnapshot(snap);
	const nodes = [...walk(tree)];
	assert.equal(nodes.find((n) => n.ref === "e3").value, "s3cret-value");
	assert.equal(nodes.find((n) => n.ref === "e8").attrs.checked, true);
	const obs = renderObservation({ snapshot: snap, controls: { e3: { sensitive: true }, e4: { sensitive: false, required: true }, e6: {} }, state: { url: "http://site.test/?code=abc", title: "T" } });
	assert.ok(!obs.text.includes("s3cret-value"), "password value must not appear");
	assert.ok(!obs.text.includes("123456"), "uninspected OTP-named value must not appear");
	assert.match(obs.text, /e4 textbox "Name" = "Jane" \[required\]/);
	assert.match(obs.text, /options: \*"One", "Two"/);
	assert.match(obs.text, /token=\[redacted\]/);
	assert.match(obs.text, /code=\[redacted\]/);
	const big = "- generic [ref=e1]:\n" + Array.from({ length: 3000 }, (_, i) => `  - link "Item number ${i} with a fairly long label" [ref=e${i + 2}]`).join("\n");
	const bounded = renderObservation({ snapshot: big, state: { url: "http://x/" }, maxChars: 4000 });
	assert.ok(bounded.text.length <= 4000, `observation length ${bounded.text.length}`);
	assert.match(bounded.text, /more elements: read them with query/);
	const queried = renderObservation({ snapshot: big, state: { url: "http://x/" }, query: "number 2999" });
	assert.match(queried.text, /Item number 2999/);
	assert.ok(queried.text.length < 1000);
});

test("elements and text that the snapshot quotes are read like any other", () => {
	const snap = [`- generic [ref=e1]:`,
		`  - 'heading "Note: a title" [level=2] [ref=e2]'`,
		`  - 'button "Save: now" [ref=e3]'`,
		`  - 'link "Issue #12" [ref=e4] [cursor=pointer]':`,
		`    - /url: "#a"`,
		`  - 'button "It''s {x}: \\"y\\"" [disabled] [ref=e5]'`,
		`  - 'textbox "Access token: main" [ref=e6]': s3cret-value`,
		`  - 'group "Row: 1" [ref=e7]':`,
		`    - button "Open" [ref=e8]`,
		`  - paragraph [ref=e9]: "Price: 5 {json: \\"a\\"} C:\\\\new"`,
		`  - text: "say \\"hi\\": now"`,
		`  - paragraph [ref=e10]: 'tis fine'`].join("\n");
	const nodes = [...walk(parseSnapshot(snap))], byRef = (ref) => nodes.find((n) => n.ref === ref);
	assert.deepEqual(["e2", "e3", "e4", "e5", "e6", "e7"].map((ref) => [byRef(ref).role, byRef(ref).name]), [
		["heading", "Note: a title"], ["button", "Save: now"], ["link", "Issue #12"], ["button", `It's {x}: "y"`], ["textbox", "Access token: main"], ["group", "Row: 1"]]);
	assert.equal(byRef("e4").props.url, "#a");
	assert.equal(byRef("e5").attrs.disabled, true);
	assert.deepEqual(byRef("e7").children.map((n) => n.name), ["Open"], "what is inside a quoted element stays inside it");
	assert.equal(byRef("e9").value, `Price: 5 {json: "a"} C:\\new`);
	assert.equal(nodes.find((n) => n.role === "text").value, `say "hi": now`);
	assert.equal(byRef("e10").value, "'tis fine'");
	const { text } = renderObservation({ snapshot: snap, state: { url: "http://site.test/" } });
	for (const line of [/e3 button "Save: now"/, /e4 link "Issue #12"/, /e6 textbox "Access token: main"/]) assert.match(text, line);
	assert.ok(!text.includes("s3cret-value"), "a private field that is quoted stays private");
});

test("upload eligibility: workspace only, no secrets, no DSH home, size cap, symlink escape", async () => {
	const root = tmp();
	try {
		const ws = join(root, "ws"), outside = join(root, "outside"), home = join(root, "dsh");
		for (const d of [ws, outside, home]) mkdirSync(d);
		writeFileSync(join(ws, "resume.txt"), "synthetic resume");
		writeFileSync(join(outside, "private.txt"), "x");
		writeFileSync(join(ws, "id_rsa"), "x");
		writeFileSync(join(ws, ".env"), "x");
		writeFileSync(join(ws, "big.bin"), Buffer.alloc(2048));
		symlinkSync(join(outside, "private.txt"), join(ws, "link.txt"));
		const opts = { workspace: ws, roots: [], dshHome: home, maxBytes: 1024 };
		const ok = await resolveUpload("resume.txt", opts);
		assert.equal(ok.name, "resume.txt");
		assert.equal(ok.sha256.length, 64);
		await assert.rejects(resolveUpload(join(outside, "private.txt"), opts), /outside the session workspace/);
		await assert.rejects(resolveUpload("link.txt", opts), /outside the session workspace/, "symlink resolving outside");
		await assert.rejects(resolveUpload("id_rsa", opts), /credential or key file/);
		await assert.rejects(resolveUpload(".env", opts), /credential or key file/);
		for (const name of ["credentials.md", "credentials.txt", "Credentials", "passwords.csv", "password.txt"]) {
			writeFileSync(join(ws, name), "x");
			await assert.rejects(resolveUpload(name, opts), /credential or key file/, name);
		}
		writeFileSync(join(ws, "credential-ideas-resume.pdf"), "x");
		assert.equal((await resolveUpload("credential-ideas-resume.pdf", opts)).name, "credential-ideas-resume.pdf", "only whole names match");
		await assert.rejects(resolveUpload("big.bin", opts), /upload limit/);
		await assert.rejects(resolveUpload("missing.txt", opts), /No such file/);
		await assert.rejects(resolveUpload(join(home, "x"), { ...opts, roots: [home] }), /No such file|DSH home/);
		writeFileSync(join(home, "x"), "y");
		await assert.rejects(resolveUpload(join(home, "x"), { ...opts, roots: [home] }), /DSH home/);
		const extra = await resolveUpload(join(outside, "private.txt"), { ...opts, roots: [outside] });
		assert.equal(extra.name, "private.txt", "configured upload roots are allowed");
	} finally { rmSync(root, { recursive: true, force: true }); }
});

test("launch arguments: pages do not see that software started the browser, and its sandbox stays on", async () => {
	const { launchArgs, offscreenArgs } = await import("../lib/worker.js");
	const base = { viewport: { width: 1280, height: 800 } };
	const headed = launchArgs(base, true);
	const headless = launchArgs(base, false);
	for (const args of [headed, headless, [...headless, ...offscreenArgs(base.viewport)]]) {
		assert.ok(!args.some(a => /user-agent|webdriver/i.test(a)), "nothing the browser says about itself is replaced");
		assert.ok(args.includes("--disable-blink-features=AutomationControlled"), "the same browser for a person and an agent");
		assert.ok(!args.includes("--no-sandbox"));
		assert.ok(args.includes("--no-first-run"));
	}
	assert.ok(headed.includes("--window-size=1280,800"), "headed window keeps the configured size");
	assert.ok(!headless.includes("--window-size=1280,800"), "headless pages use the fixed viewport instead");
	assert.deepEqual(launchArgs({ ...base, extraArgs: ["--foo=bar"] }, true).at(-1), "--foo=bar");
	const reopened = launchArgs({ ...base, window: { width: 1517, height: 1428, maximized: false } }, true);
	assert.ok(reopened.includes("--window-size=1517,1428") && !reopened.includes("--start-maximized"), "the window reopens at the size it was left");
	assert.ok(launchArgs({ ...base, window: { width: 1517, height: 1428, maximized: true } }, true).includes("--start-maximized"));
	// Tab marks are drawn in the page: the browser never loads an extension.
	for (const args of [headed, headless, launchArgs({ ...base, markTabs: true }, true)]) assert.ok(!args.some((a) => a.includes("extension")));
	assert.ok(!headed.some((a) => a.startsWith("--lang")), "no locale configured: no --lang flag");
	assert.ok(launchArgs({ ...base, locale: "en-US" }, true).includes("--lang=en-US"), "the locale is the browser's own --lang switch");
	assert.ok(launchArgs({ ...base, locale: "en-GB,fr" }, true).includes("--lang=en-GB"), "a locale list takes the first language");
});

test("shrinkJpeg: the long edge is capped with area averaging; smaller images are left alone", async () => {
	const { shrinkJpeg } = await import("../lib/worker.js");
	const { default: jpegjs } = await import("jpeg-js");
	const data = new Uint8Array(400 * 200 * 4);
	for (let i = 0; i < data.length; i += 4) { const x = (i / 4) % 400; data[i] = x < 200 ? 0 : 255; data[i + 1] = data[i + 2] = data[i]; data[i + 3] = 255; }
	const jpeg = Buffer.from(jpegjs.encode({ data, width: 400, height: 200 }, 90).data);
	const small = shrinkJpeg(jpeg, 100);
	assert.deepEqual([small.width, small.height, small.scale], [100, 50, 0.25]);
	const px = jpegjs.decode(small.buffer, { useTArray: true });
	assert.ok(px.data[(25 * 100 + 10) * 4] < 40 && px.data[(25 * 100 + 90) * 4] > 215, "black stays black, white stays white");
	const same = shrinkJpeg(jpeg, 1280);
	assert.equal(same.scale, 1);
	assert.equal(same.buffer, jpeg);
});

test("very deep pages: the snapshot walk does not overflow and keeps document order", async () => {
	const { parseSnapshot, walk } = await import("../lib/mcp-parse.js");
	let y = ""; for (let i = 0; i < 20000; i++) y += " ".repeat(i * 2) + `- generic [ref=e${i}]\n`;
	assert.equal([...walk(parseSnapshot(y))].length, 20000);
	assert.deepEqual([...walk(parseSnapshot("- a [ref=e1]\n  - b [ref=e2]\n- c [ref=e3]"))].map((n) => n.role), ["a", "b", "c"]);
});

test("a tree that skips levels (a child two levels deeper than its parent) reads without crashing", async () => {
	const { renderObservation } = await import("../lib/observe.js");
	const snapshot = "- main [ref=e1]:\n      - generic [ref=e2]: Deep text\n  - link \"Jobs\" [ref=e3]:\n    - /url: /jobs\n- generic [ref=e4]: After";
	for (const mode of ["interactive", "text", "full"]) assert.match(renderObservation({ snapshot, mode, query: mode === "full" ? "deep" : undefined }).text, mode === "full" ? /Deep text/ : /Deep text|Jobs/);
});

test("profiles are named DSH Browser with the DeepSeek blue colour, keeping a colour the user chose", async () => {
	const { brandProfile } = await import("../lib/worker.js");
	const { mkdtempSync, readFileSync, writeFileSync, mkdirSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const ud = mkdtempSync(join(tmpdir(), "dbr-brand-"));
	await brandProfile(ud);
	assert.equal(JSON.parse(readFileSync(join(ud, "Local State"), "utf8")).profile.info_cache.Default.name, "DSH Browser");
	const prefs = JSON.parse(readFileSync(join(ud, "Default", "Preferences"), "utf8"));
	assert.equal(prefs.profile.name, "DSH Browser");
	assert.equal(prefs.browser.theme.user_color, -11703298);
	writeFileSync(join(ud, "Default", "Preferences"), JSON.stringify({ profile: { name: "x" }, browser: { theme: { user_color: 123 } }, other: { kept: true } }));
	await brandProfile(ud);
	const again = JSON.parse(readFileSync(join(ud, "Default", "Preferences"), "utf8"));
	assert.equal(again.browser.theme.user_color, 123, "the user's colour is kept");
	assert.equal(again.other.kept, true, "other settings are untouched");
	assert.equal(again.profile.name, "DSH Browser");
	// A profile with the DSH colour switched to the desktop's GTK theme (which ignores the
	// colour) goes back to Chrome's own theme; one with the user's colour keeps its mode.
	const theme = (color, mode) => writeFileSync(join(ud, "Default", "Preferences"), JSON.stringify({ browser: { theme: { user_color: color, user_color2: color } }, extensions: { theme: { system_theme: mode, id: "kept" } } }));
	const mode = () => JSON.parse(readFileSync(join(ud, "Default", "Preferences"), "utf8")).extensions.theme;
	theme(-11703298, 1); await brandProfile(ud);
	assert.deepEqual(mode(), { system_theme: 0, id: "kept" }, "back to Chrome's theme mode");
	theme(123, 1); await brandProfile(ud);
	assert.equal(mode().system_theme, 1, "the user's own colour and mode are left alone");
});

test("choosing: options by text and dates by format", async () => {
	const c = await import("../lib/choose.js");
	assert.equal(c.pickOption(["Limited Professional", "Professional", "Fully Professional"], "professional"), "Professional");
	assert.equal(c.pickOption(["Philippines (+63)", "Peru (+51)"], "philippines"), "Philippines (+63)");
	assert.deepEqual(c.pickOption(["Fully Professional", "Limited Professional"], "professional").ambiguous, ["Fully Professional", "Limited Professional"]);
	assert.equal(c.pickOption(["Yes", "No"], "maybe"), null);
	const t = c.parseTarget("2003-08-06");
	assert.deepEqual(t, { y: 2003, m: 7, d: 6 });
	assert.equal(c.parseTarget("2003-02-30"), null);
	const fmt = (p) => c.formatDate(c.formatFromHints({ placeholder: p }), t);
	assert.equal(fmt("DD/MM/YYYY"), "06/08/2003");
	assert.equal(fmt("MM/DD/YYYY"), "08/06/2003");
	assert.equal(fmt("DD-MMM-YYYY"), "06-Aug-2003");
	assert.equal(fmt("MMM D, YYYY"), "Aug 6, 2003");
	assert.equal(c.formatFromHints({ placeholder: "Select date" }), null);
	assert.equal(c.formatDate(c.formatFromHints({ label: "Date of birth (dd.mm.yyyy)" }), t), "06.08.2003");
	assert.ok(c.showsDate("6 Aug 2003", null, t));
	assert.ok(!c.showsDate("08/06/2003", c.parseFormat("DD/MM/YYYY"), t));
	assert.deepEqual(c.readMonthHeading("August 2003"), { m: 7, y: 2003 });
	assert.equal(c.readMonthHeading("August 6, 2003"), null);
	assert.deepEqual(c.readDayName("Choose Wednesday, August 6th, 2003"), { y: 2003, m: 7, d: 6 });
});

test("local terms and removal controls in populated forms respect separate gates and actual submitters", () => {
	const origin = "https://fixture.test";
	const fields = [1, 2].map(() => ({ type: "password", sensitive: true, hasValue: true }));
	const terms = { tag: "button", type: "button", name: "Terms of Use", origin, form: { action: origin, method: "post", fields } };
	const gate = (info, intent) => classifyActivation(info, { intent }).kind;
	assert.equal(gate(terms, "accept_terms"), "terms");
	assert.equal(gate({ ...terms, submitter: true }, "accept_terms"), "signUp");
	assert.equal(gate({ ...terms, name: "Create account" }, "accept_terms"), "signUp");
	assert.equal(gate({ ...terms, name: "Pay now" }, "accept_terms"), "money");
	const row = { tag: "button", type: "button", name: "Remove Work experience", origin, group: { fields: [{ type: "text", value: "Analyst" }] } };
	assert.equal(gate(row, "remove"), "remove");
	assert.equal(gate({ ...row, name: "Submit" }, "remove"), "submit");
	assert.notEqual(actionFingerprint(row), actionFingerprint({ ...row, group: { fields: [{ type: "text", value: "Designer" }] } }));
	const print = (rowKey, kind) => actionFingerprint({ ...row, rowKey }, { kind });
	assert.notEqual(print("A", "remove"), print("B", "remove"));
	assert.equal(print("A", "submit"), print("B", "submit"));
});

test("compact queries surface iframe matches ahead of long URLs and form mode prioritizes invalid fields", () => {
	const snapshot = '- link "Next" [ref=e1]\n- textbox "Name" [ref=e2]\n- combobox "School" [ref=e3]\n- menuitem "Computer Engineering" [ref=f11e4]';
	const args = { snapshot, state: { url: "https://fixture.test/" + "a".repeat(800) }, controls: { e3: { invalid: true } }, maxChars: 400 };
	const hit = renderObservation({ ...args, query: "Computer Engineering" });
	assert.match(hit.text, /f11e4 menuitem "Computer Engineering"/);
	assert.ok(hit.text.length <= 400);
	const form = renderObservation({ ...args, mode: "form" });
	assert.ok(form.text.indexOf("e3 combobox") < form.text.indexOf("e2 textbox"));
	assert.match(form.text, /INVALID/);
	assert.doesNotMatch(form.text, /link "Next"/);
});

test("download completion waits for the reserved file to be replaced and honors the size limit", async t => {
	const { readCompletedDownload } = await import("../lib/worker.js");
	const dir = tmp();
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, "report.txt");
	writeFileSync(file, "");
	assert.equal((await readCompletedDownload(file, 0, 1024)).content.length, 0);
	const pending = readCompletedDownload(file, 5, 1024);
	const timer = setTimeout(() => writeFileSync(file, "ready"), 50);
	t.after(() => clearTimeout(timer));
	const { info, content } = await pending;
	assert.equal(info.size, 5);
	assert.equal(content.toString(), "ready");
	assert.equal((await readCompletedDownload(file, 5, 4)).content, undefined);
	writeFileSync(file, "");
	await assert.rejects(readCompletedDownload(file, 5, 1024), /did not finish/);
});

test("restoring a staged download never replaces a completed file with its placeholder", async t => {
	const { restoreStagedFile } = await import("../lib/worker.js");
	const dir = tmp();
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const stage = join(dir, "staged"), file = join(dir, "report.txt");
	writeFileSync(stage, "ready");
	await restoreStagedFile(stage, file);
	assert.equal(readFileSync(file, "utf8"), "ready");
	writeFileSync(stage, "");
	await restoreStagedFile(stage, file);
	assert.equal(readFileSync(file, "utf8"), "ready");
	assert.deepEqual(readdirSync(dir), ["report.txt"]);
});
