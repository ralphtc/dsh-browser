// Load this checkout alongside DSH core. Reject other unscoped dsh-*
// packages so a developer's installed plugins cannot mask dependencies.
import { registerHooks } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const peer = name => name.startsWith("dsh-") && name !== "dsh-browser";
const MAP = { "dsh-browser": "lib/index.js", "dsh-browser/client": "lib/client.js", "dsh-browser/package.json": "package.json" };
registerHooks({
	resolve(specifier, context, next) {
		if (peer(specifier.split("/", 1)[0])) throw new Error("standalone check blocked peer plugin: " + specifier);
		if (Object.hasOwn(MAP, specifier)) return { url: pathToFileURL(join(repo, MAP[specifier])).href, shortCircuit: true, format: specifier.endsWith(".json") ? "json" : "module" };
		const result = next(specifier, context);
		if (result.url.startsWith("file:")) {
			const parts = fileURLToPath(result.url).split(/[\\/]/);
			if (parts.some((name, index) => parts[index - 1] === "node_modules" && peer(name)))
				throw new Error("standalone check blocked peer file: " + result.url);
		}
		return result;
	},
});
