// Explicit, user-run maintenance. Never registered as a browser tool or web route.
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { privateLoginFile, trustedWorkspace } from "./compatibility.js";

export function initializeLogins(workspace, trustGroup = false) {
	if (!workspace || !isAbsolute(workspace)) throw Error("Specify an absolute workspace folder.");
	const dir = join(workspace, ".dsh-browser");
	const file = join(dir, "credentials.md");
	for (const path of [workspace, dir]) {
		if (path === dir && !existsSync(dir)) mkdirSync(dir, { mode: 0o700 });
		const info = lstatSync(path);
		if (!trustedWorkspace(info, path === workspace && trustGroup))
			throw Error("Use an owner-controlled workspace and login directory without symlinks or shared write access.");
	}
	if (privateLoginFile(workspace, "", trustGroup)) return false;
	const ignore = join(dir, ".gitignore");
	if (!existsSync(ignore)) writeFileSync(ignore, "*\n", { flag: "wx", mode: 0o600 });
	const info = lstatSync(ignore);
	if (!info.isFile() || info.nlink !== 1 || info.size > 4096 || readFileSync(ignore, "utf8").trim() !== "*")
		throw Error("Review .dsh-browser/.gitignore before setup. Expected a single * rule.");
	writeFileSync(file, "# Private site logins\n\nUse a separate entry for each authorized site. Keep this file out of source control.\n\n## Site\n- Address:\n- Username:\n- Password:\n", { flag: "wx", mode: 0o600 });
	return true;
}

export function registerDesktop(dataHome) {
	if (process.platform !== "linux" || !isAbsolute(dataHome)) throw Error("Requires a Linux desktop with an absolute data directory.");
	const apps = join(dataHome, "applications");
	const icons = join(dataHome, "icons/hicolor/scalable/apps");
	const entry = join(apps, "dsh-browser.desktop");
	if (existsSync(entry)) return false;
	mkdirSync(apps, { recursive: true });
	mkdirSync(icons, { recursive: true });
	const icon = join(icons, "dsh-browser.svg");
	const mark = readFileSync(new URL("./assets/mark.svg", import.meta.url));
	if (!existsSync(icon)) writeFileSync(icon, mark, { flag: "wx" });
	else if (!lstatSync(icon).isFile() || !mark.equals(readFileSync(icon))) throw Error("Another desktop icon already exists.");
	writeFileSync(entry, "[Desktop Entry]\nType=Application\nName=DSH Browser\nIcon=dsh-browser\nStartupWMClass=dsh-browser\nExec=false\nNoDisplay=true\n", { flag: "wx" });
	return true;
}

async function checkSandbox() {
	const { managedChromium } = await import("./backend.js");
	const { chromium } = await import("playwright-core");
	const root = process.env.DSH_HOME || join(homedir(), ".dsh");
	const browser = managedChromium(process.argv[3] || join(root, "browser-automation/browsers"));
	if (!browser.installed) throw Error("No managed browser in this directory.");
	const setting = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
	if (existsSync(setting) && readFileSync(setting, "utf8").trim() === "1")
		console.log("AppArmor restricts user namespaces. This alone does not imply a sandbox failure.");
	try {
		const instance = await chromium.launch({ executablePath: browser.executable, chromiumSandbox: true, headless: true, timeout: 15000 });
		await instance.close();
		console.log("Sandboxed Chrome launch passed", browser.version);
	} catch (error) {
		if (/no usable sandbox|failed to move to new namespace|suid sandbox helper|namespace sandbox failed/i.test(String(error.message)))
			throw Error("Sandbox launch failed. Check AppArmor denial logs with your administrator or select a distribution-supported Chrome installation. Keep system-wide restrictions enabled.");
		throw Error("Chrome failed to launch. Check system libraries, executable permissions and browser installation.");
	}
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	try {
		switch (process.argv[2]) {
			case "logins":
				console.log(initializeLogins(process.argv[3], process.argv[4] === "--trust-group") ? "Created a blank private login template. Hints remain separately configurable." : "Existing private login file left unchanged.");
				break;
			case "desktop":
				console.log(registerDesktop(process.env.XDG_DATA_HOME || join(homedir(), ".local/share")) ? "Registered the DSH Browser window icon." : "Existing desktop entry left unchanged.");
				break;
			case "sandbox": await checkSandbox(); break;
			default: throw Error("Choose logins <absolute workspace>, desktop, or sandbox [managed browser directory].");
		}
	} catch (error) { console.error(error.message); process.exitCode = 1; }
}
