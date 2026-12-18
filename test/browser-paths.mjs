import { homedir } from "node:os";
import { resolve } from "node:path";
import { managedChromium } from "../lib/backend.js";

const home = process.env.DSH_HOME || resolve(homedir(), ".dsh");
export const SHARED_BROWSERS = resolve(process.env.DSH_BROWSER_TEST_BROWSERS || process.env.SHARED_BROWSERS || resolve(home, "browser-automation", "browsers"));

export function testChrome() {
	if (process.env.DSH_BROWSER_TEST_BACKEND !== "chrome") {
		const managed = managedChromium(SHARED_BROWSERS);
		if (managed.installed) return managed.executable;
	}
	return process.env.CHROME || "/usr/bin/google-chrome";
}
