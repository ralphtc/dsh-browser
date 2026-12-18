// A minimal real DSH web host for route tests: Credentials (in a disposable
// DSH_HOME), Connection, WebServer on an ephemeral loopback port and the
// default Token sign-in, all from the installed DSH packages. No production
// home, credentials or running server are touched.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * @param {object} [options]
 * @param {string} [options.installDir] DSH install whose packages are used (default: this package's own resolution).
 * @param {Array<[object, object?]>} [options.plugins] extra [plugin, config] pairs mounted after the host.
 */
export async function bootNativeWebHost({ installDir, plugins = [] } = {}) {
	const req = createRequire(installDir ? join(installDir, "package.json") : import.meta.url);
	const imp = (name) => import(pathToFileURL(req.resolve(name)).href);
	const home = mkdtempSync(join(tmpdir(), "dsh-native-host-"));
	const previousHome = process.env.DSH_HOME;
	process.env.DSH_HOME = home;
	const { Context } = await imp("@deepseek-ai/cordis");
	const ctx = new Context();
	const credentials = await imp("@deepseek-ai/dsh-credentials-local");
	const connection = await imp("@deepseek-ai/dsh-client-connection");
	const web = await imp("@deepseek-ai/dsh-host-webserver");
	const token = await imp("@deepseek-ai/dsh-host-authentication-token");
	const fibers = [
		ctx.plugin(credentials.default),
		ctx.plugin(connection, {}),
		ctx.plugin(web.default, { host: "127.0.0.1", port: 0 }),
		ctx.plugin(token, {}),
	];
	for (const [plugin, config] of plugins) fibers.push(ctx.plugin(plugin, config));
	const deadline = Date.now() + 15000;
	while (!(ctx.get("webServer")?.port && ctx.get("connection"))) {
		if (Date.now() > deadline) throw new Error("native web host did not start");
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	const webServer = ctx.get("webServer");
	const origin = "http://127.0.0.1:" + webServer.port;
	// Token sign-in registers its entry once its own fiber has started, which
	// on DSH 0.2.3-alpha.4 can be after the web server has a port.
	let loginUrl;
	for (;;) {
		const entries = [];
		ctx.emit(webServer, "webserver/entry-url", origin + "/", entries);
		loginUrl = entries.find((entry) => entry.label === "dsh web")?.url;
		if (loginUrl) break;
		if (Date.now() > deadline) throw new Error("Token sign-in contributed no entry URL");
		await new Promise((resolve) => setTimeout(resolve, 25));
	}

	/** Exchange the launch token for a browser cookie, like opening the printed URL. */
	async function signIn() {
		const res = await fetch(loginUrl, { redirect: "manual" });
		if (res.status !== 303) throw new Error("token exchange answered " + res.status);
		return res.headers.get("set-cookie").split(";")[0];
	}

	async function dispose() {
		for (const fiber of fibers.reverse()) await fiber?.dispose?.();
		if (previousHome === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = previousHome;
		rmSync(home, { recursive: true, force: true });
	}

	return { ctx, webServer, origin, loginUrl, signIn, dispose, imp };
}
