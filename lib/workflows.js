// Durable workflow checkpoints, outside the model's conversation so compaction
// cannot erase progress. One JSON file per workflow, written atomically with
// mode 0600. Saved element references are never stored: after a restart or
// resume the live browser must be observed again.

import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "@deepseek-ai/dsh-atomic-write";
import { sanitizeUrl, scrubText } from "./policy.js";

const ID = /^wf_[0-9a-f]{12}$/;
const OPEN_ATTEMPT = new Set(["pending", "dispatching"]);
/** Attempts that do not count as a final submission (form steps, sign-ins, accepting terms). */
const NON_FINAL = new Set(["step_submit", "step", "signIn", "terms", "remove"]);
export const SUBMITTED_LIKE = new Set(["likely_submitted", "unverified", "confirmed_submitted", "unknown"]);

function clip(text, n) {
	return scrubText(String(text ?? "")).slice(0, n);
}

export class WorkflowStore {
	constructor(dir, { log = () => {} } = {}) {
		this.dir = dir;
		this.log = log;
		this.items = new Map();
		this.inFlight = new Set();
		this.writes = new Map();
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		chmodSync(dir, 0o700);
		this.load();
	}

	load() {
		for (const name of readdirSync(this.dir)) {
			if (!name.endsWith(".json")) continue;
			try {
				const wf = JSON.parse(readFileSync(join(this.dir, name), "utf8"));
				if (!ID.test(wf.id)) continue;
				let changed = false;
				for (const attempt of wf.attempts ?? []) {
					if (OPEN_ATTEMPT.has(attempt.state)) {
						attempt.state = "uncertain";
						attempt.notes = [...(attempt.notes ?? []), "DSH or the browser restarted while this submission was in progress; inspect the site before retrying."];
						changed = true;
					}
				}
				wf.tabs = [];
				this.items.set(wf.id, wf);
				if (changed) this.save(wf);
			} catch (err) {
				this.log("could not read workflow " + name + ": " + err.message);
			}
		}
	}

	save(wf) {
		wf.updatedAt = new Date().toISOString();
		const { tabs, ...durable } = wf;
		durable.tabRefs = tabs ?? [];
		const path = join(this.dir, wf.id + ".json");
		const previous = this.writes.get(wf.id) ?? Promise.resolve();
		const next = previous.then(() => writeFileAtomic(path, JSON.stringify(durable, null, 1), { mode: 0o600 })).catch((err) => this.log("workflow save failed: " + err.message));
		this.writes.set(wf.id, next);
		return next;
	}

	async flush() {
		await Promise.all([...this.writes.values()]);
	}

	create({ name, owner, profile, notes }) {
		const wf = {
			id: "wf_" + randomBytes(6).toString("hex"),
			name: clip(name || "Browser workflow", 120),
			owner, profile, status: "active",
			createdAt: new Date().toISOString(),
			lastUrl: "", lastStep: null, steps: [], questions: [], documents: [], attempts: [], notes: clip(notes, 2000), tabs: [],
		};
		this.items.set(wf.id, wf);
		this.save(wf);
		return wf;
	}

	/** Same answer for missing and foreign ids, so ids cannot be probed. */
	get(id, owner) {
		const wf = this.items.get(id);
		return wf && wf.owner === owner ? wf : null;
	}

	peek(id) {
		return this.items.get(id) ?? null;
	}

	listFor(owner) {
		return [...this.items.values()].filter((w) => w.owner === owner);
	}

	checkpoint(wf, { step, note, url, tabId, questions, answers }) {
		if (url) wf.lastUrl = sanitizeUrl(url);
		if (tabId && !wf.tabs.includes(tabId)) wf.tabs.push(tabId);
		if (step) {
			wf.lastStep = { name: clip(step, 200), note: clip(note, 1000), url: wf.lastUrl, at: new Date().toISOString() };
			wf.steps.push(wf.lastStep);
			if (wf.steps.length > 60) wf.steps.splice(0, wf.steps.length - 60);
		}
		for (const q of questions ?? []) wf.questions.push({ id: "q" + (wf.questions.length + 1), text: clip(q, 500), status: "open", at: new Date().toISOString() });
		for (const a of answers ?? []) {
			const q = wf.questions.find((x) => x.id === a.id);
			if (q) { q.status = "answered"; q.answer = clip(a.answer, 1000); }
		}
		this.save(wf);
	}

	addDocument(wf, doc) {
		wf.documents = wf.documents.filter((d) => d.label !== doc.label);
		wf.documents.push({ ...doc, addedAt: new Date().toISOString() });
		this.save(wf);
	}

	beginAttempt(wf, data) {
		if (this.inFlight.has(wf.id)) return null;
		this.inFlight.add(wf.id);
		const attempt = { id: "a" + (wf.attempts.length + 1), at: new Date().toISOString(), state: "dispatching", outcome: null, notes: [], ...data };
		wf.attempts.push(attempt);
		this.save(wf);
		return attempt;
	}

	settleAttempt(wf, attempt, patch) {
		Object.assign(attempt, patch);
		this.inFlight.delete(wf.id);
		this.save(wf);
	}

	/** The attempt that blocks a new final submission, if any. */
	blockingAttempt(wf) {
		return [...wf.attempts].reverse().find((a) => !NON_FINAL.has(a.kind) && (a.state === "uncertain" || OPEN_ATTEMPT.has(a.state) || SUBMITTED_LIKE.has(a.outcome))) ?? null;
	}
}
