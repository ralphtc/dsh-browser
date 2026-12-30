import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setup, refOf, obsId } from "./harness.mjs";

test("mail demo saves the requested reply and fits both viewport widths", { timeout: 60000 }, async t => {
	const h = await setup({ viewportWidth: 840, viewportHeight: 616 });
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

	for (const [name, size] of [["desktop", "1280x800"], ["phone", "390x844"]]) {
		const resized = await s.openPreview(caller, { size });
		assert.match(resized, new RegExp(`The preview is ${size}\\.`));
		assert.doesNotMatch(resized, /overflow/);
		assert.ok((await s.observe(caller, { mode: "text" })).includes(reply), "the saved reply is still open");
		await capture(name);
	}
});
