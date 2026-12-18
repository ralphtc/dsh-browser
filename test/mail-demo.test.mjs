import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setup, refOf, obsId } from "./harness.mjs";
import { qa } from "../lib/qa.js";
import { sessionDirName } from "../lib/files.js";

test("mail demo saves the requested reply and fits both viewport widths", { timeout: 60000 }, async t => {
	const h = await setup({ viewportWidth: 840, viewportHeight: 616, qaSettle: 200 });
	t.after(() => h.teardown());
	const s = h.service;
	const caller = h.caller("mail-demo");
	const record = process.env.DSH_BROWSER_DEMO_FRAMES === "1";
	const out = join(h.root, "..", "mail-demo");
	if (record) mkdirSync(out, { recursive: true });
	async function capture(name) {
		if (!record) return;
		await s.screenshot(caller, { marks: false });
		copyFileSync([...s.screenshots.values()].at(-1).path, join(out, name + ".jpg"));
	}
	async function act(name, value) {
		const text = await s.observe(caller, { mode: "interactive" });
		const action = value ? "fill" : "click";
		const ref = refOf(text, value ? "textbox" : "button", name);
		await s.act(caller, { observation: obsId(text), ref, action, value });
	}

	h.file("demo.html", readFileSync(new URL("../media/demo.html", import.meta.url)));
	await s.openPreview(caller, { path: "demo.html" });
	await capture("inbox");
	await act("Maya Chen");
	const message = await s.observe(caller, { mode: "text" });
	assert.match(message, /Wednesday at 10:30 AM/);
	assert.match(message, /mobile prototype/);
	await capture("message");
	await act("Reply");
	await capture("editor");
	const reply = "Wednesday at 10:30 AM works for me. I'll bring the mobile prototype.";
	await act("Reply text", reply);
	await capture("reply");
	await act("Save draft");
	await capture("saved");
	await act("Drafts");
	await capture("drafts");
	await act("To Maya Chen");
	const reopened = await s.observe(caller, { mode: "text" });
	assert.match(reopened, /Draft saved/);
	assert.match(reopened, /Not sent/);
	assert.ok(reopened.includes(reply), reopened);
	await capture("reopened");

	const result = await qa(s, caller, { action: "viewports", sizes: ["1280x800", "390x844"] });
	const { reports, run } = JSON.parse(result.text.split("\n")[1]);
	assert.deepEqual(reports.map(r => [r.width, r.height, r.overflowPx]), [[1280, 800, 0], [390, 844, 0]]);
	if (record) {
		const dir = join(s.root, "qa", sessionDirName(caller.session), run);
		for (const [i, name] of ["desktop", "phone"].entries()) copyFileSync(join(dir, i + ".jpg"), join(out, name + ".jpg"));
	}
});
