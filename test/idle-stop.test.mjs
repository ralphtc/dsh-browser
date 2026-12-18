// An idle browser stops to free memory even though agents' tabs stay open after their work, but never while a
// tab is in use, shown, or waited on; the agent learns why its tabs went. A side panel's pages from a browser
// that stopped or restarted are reported gone.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { setup } from "./harness.mjs";

let h;
before(async () => { h = await setup(); });
after(async () => { await h?.teardown(); });

test("idle browsers stop despite agents' open tabs; use, a panel or a waiting question keeps them; agents learn why", { timeout: 90000 }, async () => {
	const s = h.service;
	const caller = h.caller("idle-stop-session");
	await s.openTab(caller, { url: h.site.base + "/interact" });
	const tab = s.tabs.get(s.current.get(caller.session));
	const entry = s.profiles.get(tab.profile);
	const previousBusy = s.agentBusy;
	const age = () => { entry.lastActivity = Date.now() - 2 * 60_000; };
	s.config.idleStopMinutes = 1;
	try {
		s.agentBusy = () => false;
		assert.equal(s.profileIdle(tab.profile), true, "an agent's tab left open is not use");
		assert.equal(s.profileBusy(tab.profile), true, "while settings restarts still wait for owned tabs");

		s.agentBusy = () => true;
		assert.equal(s.profileIdle(tab.profile), false, "its conversation's turn is running");
		s.agentBusy = () => false;

		tab.view = { viewer: "v1", width: 800, height: 600, zoom: 1, fill: true, at: Date.now() };
		assert.equal(s.profileIdle(tab.profile), false, "shown in a side panel");
		tab.view = null;

		tab.takeoverRequest = { at: Date.now() };
		assert.equal(s.profileIdle(tab.profile), false, "waiting for the person");
		tab.takeoverRequest = null;

		s.approvals.set("a_test", { id: "a_test", session: caller.session, state: "waiting", createdAt: Date.now(), job: { label: "x" } });
		assert.equal(s.profileIdle(tab.profile), false, "a question waits for the person's answer");
		s.approvals.delete("a_test");

		age(); tab.human = { since: Date.now(), last: Date.now() };
		await s.idleSweep();
		assert.equal(entry.backend.state, "running", "a person's control keeps it running");
		tab.human = null;

		entry.lastActivity = Date.now();
		await s.idleSweep();
		assert.equal(entry.backend.state, "running", "used recently");

		const shown = tab.tabId;
		age();
		await s.idleSweep();
		assert.notEqual(entry.backend.state, "running", "stopped after the idle time");
		assert.deepEqual(s.dockTabs(caller.session, [shown]).gone, [shown], "the panel's page is reported gone");
		assert.throws(() => s.ownTab(caller, shown), (err) => /stopped after 1 min without use, to free memory/.test(err.message) && err.message.includes("/interact"));
		assert.match(await s.status(caller), /Lost \(The browser was stopped after 1 min without use/);

		// The next call starts it again.
		await s.openTab(caller, { url: h.site.base + "/interact" });
		assert.equal(entry.backend.state, "running");
		assert.deepEqual(s.dockTabs(caller.session, [s.current.get(caller.session)]).gone, [], "a live page is not gone");
	} finally { s.agentBusy = previousBusy; s.config.idleStopMinutes = 0; }
});
