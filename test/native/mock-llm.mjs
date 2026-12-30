// Local test endpoint. Each scenario returns scripted tool calls and
// resolves element references from the preceding browser response.
import http from "node:http";
import { writeFileSync, appendFileSync } from "node:fs";

const port = Number(process.env.MOCK_LLM_PORT || 3199);
const log = process.env.MOCK_LLM_LOG;

function text(content) {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) return content.map((p) => p.text ?? (p.type === "image_url" ? "[image]" : "")).join("\n");
	return "";
}

function plan(scenario, site, results, told) {
	const last = results.at(-1) ?? "";
	const obs = /Observation (obs_[0-9a-f]+)/.exec(last)?.[1];
	const ref = (role, name) => new RegExp(`- ((?:f\\d+)?e\\d+) ${role} "[^"]*${name}`).exec(last)?.[1];
	const steps = {
		submit: [
			() => ["browser_tabs", { action: "new", url: site + (scenario === "checkout" ? "/checkout" : "/busy?ms=1") }],
			() => ["browser_observe", {}],
			() => ["browser_act", { action: "click", observation: obs, ref: ref("button", "Send payment") }],
		],
		screenshot: [
			() => ["browser_tabs", { action: "new", url: site + "/" }],
			() => ["browser_screenshot", {}],
		],
		preview: [() => ["browser_preview", { url: site + "/" }]],
		// Looks, thinks for a while (time to resize the panel), then clicks on what it saw.
		thinking: [
			() => ["browser_tabs", { action: "new", url: site + "/" }],
			() => ["browser_screenshot", {}],
			() => ["browser_pointer", { screenshot: /shot_[0-9a-f]+/.exec(last)?.[0], x: 5, y: 5 }, 9000],
		],
		browserpages: [
			() => ["browser_tabs", { action: "new", url: site + "/" }],
			() => ["browser_tabs", { action: "new" }],
		],
		// Asks for a login, ends its turn, and looks again when the message comes that the user is done.
		login: [
			() => ["browser_tabs", { action: "new", url: site + "/account" }],
			() => ["browser_takeover", { action: "request", reason: "Sign in to Mock Jobs" }],
		].concat(told ? [() => ["browser_observe", { mode: "text" }]] : []),
		status: [() => ["browser_status", {}], () => ["mcp__playwright__browser_click", { target: "e1" }]],
	}[scenario === "checkout" ? "submit" : scenario] ?? [];
	const i = results.length;
	if (i < steps.length) return { tool: steps[i]() };
	return { final: `Finished ${scenario}. Last result: ${last.split("\n")[0].slice(0, 200)}` };
}

function sse(res, chunks) {
	res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
	for (const c of chunks) res.write("data: " + JSON.stringify(c) + "\n\n");
	res.write("data: [DONE]\n\n");
	res.end();
}

http.createServer((req, res) => {
	let body = "";
	req.on("data", (d) => { body += d; });
	req.on("end", () => {
		if (!req.url.endsWith("/chat/completions")) { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ object: "list", data: [{ id: "mock-text" }, { id: "mock-vision" }] })); }
		const json = JSON.parse(body || "{}");
		const messages = json.messages ?? [];
		const first = messages.find((m) => m.role === "user");
		const m = text(first?.content).includes("Open the sample checkout") ? [null, "checkout", process.env.DEMO_SITE] : /SCENARIO:(\w+) SITE:(\S+)/.exec(text(first?.content));
		const results = messages.filter((x) => x.role === "tool").map((x) => text(x.content));
		const images = messages.filter((x) => Array.isArray(x.content) && x.content.some((p) => p.type === "image_url")).length;
		if (log) appendFileSync(log, JSON.stringify({ model: json.model, scenario: m?.[1] ?? null, tools: (json.tools ?? []).map((t) => t.function?.name).filter((n) => n?.startsWith("browser_")), toolResults: results.length, images, lastResult: results.at(-1)?.slice(0, 600) ?? null, attached: /The screenshot is attached/.test(results.at(-1) ?? "") }) + "\n");
		const base = { id: "mock", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: json.model };
		const usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 };
		if (!m || !json.tools?.length) return sse(res, [{ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "Browser test" }, finish_reason: "stop" }], usage }]);
		const next = plan(m[1], m[2], results, messages.some((x) => x.role !== "tool" && x.role !== "system" && /finished the step you asked for/.test(text(x.content))));
		if (next.final) return sse(res, [{ ...base, choices: [{ index: 0, delta: { role: "assistant", content: next.final }, finish_reason: "stop" }], usage }]);
		const [name, args, wait = 0] = next.tool;
		setTimeout(() => sse(res, [{ ...base, choices: [{ index: 0, delta: { role: "assistant", content: null, tool_calls: [{ index: 0, id: "call_" + results.length + "_" + Date.now(), type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] },
			{ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage }]), wait);
	});
}).listen(port, "127.0.0.1", () => { if (log) writeFileSync(log, ""); console.log("mock llm on " + port); });
