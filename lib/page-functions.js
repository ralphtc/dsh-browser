// Narrow, reviewed in-page functions. These are the ONLY scripts dsh-browser
// evaluates in pages. Each one reads state; none writes to the page, follows
// links, or returns raw values of password/OTP/payment fields. They are passed
// to Playwright as functions (serialized source), never built from model text.

/** Describe one element for action classification and approval fingerprints. */
export function inspectTarget(el) {
	const SENSITIVE_AUTOCOMPLETE = /(^|\s)(current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp|cc-exp-month|cc-exp-year)(\s|$)/i;
	const SENSITIVE_NAME = /\bpass(word|code)?\b|passwd|\bpwd\b|\botp\b|one.?time|verification.?code|security.?code|\bpin\b|cvv|cvc|card.?number|\bssn\b|secret|token|api.?key/i;
	const fnv = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16); };
	const clean = (s, n = 160) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
	const labelOf = (f) => {
		if (!f || f.nodeType !== 1) return "";
		const aria = f.getAttribute("aria-label");
		if (aria) return clean(aria);
		const by = f.getAttribute("aria-labelledby");
		if (by) { const t = by.split(/\s+/).map((id) => f.ownerDocument.getElementById(id)?.textContent || "").join(" "); if (clean(t)) return clean(t); }
		if (f.labels && f.labels.length) return clean(f.labels[0].textContent);
		return clean(f.getAttribute("title") || f.getAttribute("placeholder") || f.getAttribute("name") || "");
	};
	// Hidden inputs (anti-forgery tokens and the like) are not the user's secrets.
	const isSensitive = (f) => {
		if ((f.getAttribute?.("type") || "").toLowerCase() === "hidden") return false;
		const type = (f.getAttribute?.("type") || "").toLowerCase();
		return type === "password" || SENSITIVE_AUTOCOMPLETE.test(f.getAttribute?.("autocomplete") || "") || SENSITIVE_NAME.test((f.getAttribute?.("name") || "") + " " + labelOf(f));
	};
	const describeField = (f) => {
		const tag = f.tagName.toLowerCase();
		const type = (f.type || tag).toLowerCase();
		const sensitive = isSensitive(f);
		const out = { tag, type, name: clean(f.name || f.id, 80), label: labelOf(f), required: !!f.required, sensitive };
		const ac = clean(f.getAttribute("autocomplete") || "", 60);
		if (ac) out.autocomplete = ac;
		if (type === "file") out.files = [...(f.files || [])].map((x) => ({ name: x.name, size: x.size }));
		else if (type === "checkbox" || type === "radio") out.checked = !!f.checked;
		else if (tag === "select") out.value = clean([...f.selectedOptions].map((o) => o.textContent).join(", "), 200);
		else if (sensitive) { out.hasValue = !!f.value; out.valueHash = fnv(String(f.value || "")); }
		else if (type !== "submit" && type !== "button" && type !== "image" && type !== "reset" && type !== "hidden") out.value = clean(f.value, 200);
		if (type === "hidden") { out.hidden = true; out.valueHash = fnv(String(f.value || "")); }
		if (f.validity && f.willValidate) { out.valid = f.validity.valid; if (!f.validity.valid) out.message = clean(f.validationMessage, 200); }
		return out;
	};
	const tag = el.tagName.toLowerCase();
	const type = (el.getAttribute("type") || "").toLowerCase();
	const anchor = el.closest("a[href]");
	const form = el.form || el.closest("form");
	const submitter = (tag === "button" && (type === "" || type === "submit") && !!el.form) || (tag === "input" && (type === "submit" || type === "image") && !!el.form);
	const role = el.getAttribute("role") || "";
	const text = clean(el.innerText || el.textContent || el.value || "", 200);
	const hintOf = (n) => String(n.getAttribute("title") || n.querySelector?.("img[alt]")?.getAttribute("alt") || n.querySelector?.("svg title")?.textContent || n.getAttribute("data-testid") || n.getAttribute("data-automation") || n.getAttribute("data-qa") || n.getAttribute("data-test") || n.getAttribute("name") || n.id || "").replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
	// Inside a cookie / consent banner: a consent-manager container nearby, or a
	// small surrounding block of text that talks about cookies or consent.
	const consent = (() => {
		const CMP = /cookie|consent|gdpr|onetrust|ot-sdk|truste|cookiebot|didomi|usercentrics|qc-cmp|cc-window|cc-banner|privacy-banner/i;
		let n = el;
		for (let i = 0; n && n.nodeType === 1 && i < 8; i++, n = n.parentElement) {
			const marks = (n.id || "") + " " + (typeof n.className === "string" ? n.className : "") + " " + (n.getAttribute("aria-label") || "") + " " + (n.getAttribute("data-testid") || "");
			if (CMP.test(marks)) return true;
			// Past the banner into page content (text fields, a form): stop looking.
			if (n !== el && (n.tagName === "FORM" || n.tagName === "BODY" || n.querySelector('input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=submit]):not([type=button]),textarea,select'))) break;
			const t = i > 0 ? n.innerText || "" : "";
			if (t.length > 0 && t.length < 1500 && /\bcookies?\b|\bconsent\b/i.test(t)) return true;
		}
		return false;
	})();
	const info = {
		tag, type, role, text, consent,
		name: clean(el.getAttribute("aria-label") || labelOf(el) || text || el.getAttribute("value") || hintOf(el) || "", 160),
		disabled: !!el.disabled || el.getAttribute("aria-disabled") === "true",
		readOnly: !!el.readOnly || el.getAttribute("aria-readonly") === "true",
		expanded: el.getAttribute("aria-expanded") === "true",
		listControl: el.hasAttribute("aria-controls") || el.hasAttribute("aria-owns") || el.getAttribute("aria-haspopup") === "listbox",
		contentEditable: !!el.isContentEditable,
		sensitive: (tag === "input" || tag === "textarea") ? isSensitive(el) : false,
		isFileInput: tag === "input" && type === "file",
		submitter,
		hasClickHandler: typeof el.onclick === "function" || el.hasAttribute("onclick"),
		frameUrl: location.href,
		origin: location.origin,
		topFrame: window === window.top,
	};
	// Bind approvals for repeated row controls to their logical record. Never
	// use an index or a transient accessibility ref as an identity.
	const row = el.closest("[data-row-id],[data-record-id],[data-key],tr,[role=row],fieldset");
	if (row && !submitter) {
		const key = row.getAttribute("data-row-id") || row.getAttribute("data-record-id") || row.getAttribute("data-key") || row.id || labelOf(row);
		if (key) info.rowKey = fnv(key);
	}
	if (anchor) info.link = { href: anchor.href, target: anchor.getAttribute("target") || "", download: anchor.hasAttribute("download"), javascript: /^\s*javascript:/i.test(anchor.getAttribute("href") || "") };
	if (form) {
		const fields = [...form.elements].filter((f) => f.tagName && f.tagName.toLowerCase() !== "fieldset" && f.tagName.toLowerCase() !== "object").slice(0, 80).map(describeField);
		const submitters = [...form.elements].filter((f) => (f.tagName.toLowerCase() === "button" && ((f.getAttribute("type") || "submit").toLowerCase() === "submit")) || (f.tagName.toLowerCase() === "input" && /^(submit|image)$/i.test(f.type))).slice(0, 10).map((f) => clean(f.innerText || f.value || f.getAttribute("aria-label") || "", 80));
		// A field named "action" or "method" hides the form's own property (form.action is then
		// that field): read the real ones from the prototype.
		const own = (prop) => Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, prop).get.call(form);
		info.form = {
			action: submitter && el.hasAttribute("formaction") ? el.formAction : own("action"),
			method: ((submitter && el.getAttribute("formmethod")) || form.getAttribute("method") || "get").toLowerCase(),
			enctype: form.enctype,
			id: clean(form.id || form.getAttribute("name") || "", 80),
			fieldCount: form.elements.length,
			fields,
			submitters,
			novalidate: form.noValidate,
		};
	}
	if (tag === "input" || tag === "textarea" || tag === "select") info.field = describeField(el);
	// A checkbox, radio or switch (or the label of one): clicking it only ticks or unticks it.
	const toggle = (() => {
		if (tag === "input" && (type === "checkbox" || type === "radio")) return el;
		if (/^(checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/i.test(role)) return el;
		const lab = el.closest("label");
		if (lab && lab.control && /^(checkbox|radio)$/i.test(lab.control.type || "")) return lab.control;
		return el.closest('[role="checkbox"],[role="switch"],[role="radio"]');
	})();
	if (toggle) info.toggle = { checked: typeof toggle.checked === "boolean" ? toggle.checked : toggle.getAttribute("aria-checked") === "true" };
	// The text around the control (a dialog's, or the largest nearby block up to
	// 1500 characters): the policy looks for terms of use or privacy statements in it.
	let n = el, context = "";
	for (let i = 0; n && n.nodeType === 1 && i < 12; i++, n = n.parentElement) {
		const dialog = n.tagName.toLowerCase() === "dialog" || /^(dialog|alertdialog)$/i.test(n.getAttribute("role") || "") || n.getAttribute("aria-modal") === "true";
		const t = clean((n.getAttribute("aria-label") || "") + " " + (n.innerText || ""), 20000);
		if (dialog) { context = t.slice(0, 1500); break; }
		if (t.length > 1500) break;
		context = t;
	}
	if (context) info.contextText = context;
	// A script button outside any form: the filled fields around it are what it would send.
	if (!form) {
		let box = el.parentElement;
		for (let i = 0; box && i < 6 && box !== document.body; i++, box = box.parentElement) {
			const inputs = [...box.querySelectorAll("input,select,textarea")].filter((f) => f !== el);
			if (inputs.length) { info.group = { fields: inputs.slice(0, 40).map(describeField) }; break; }
		}
	}
	return info;
}

/** Field-level state for observation rows: value (unless sensitive), validity, messages. */
export function inspectControl(el) {
	const SENSITIVE_AUTOCOMPLETE = /(^|\s)(current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp|cc-exp-month|cc-exp-year)(\s|$)/i;
	const SENSITIVE_NAME = /\bpass(word|code)?\b|passwd|\bpwd\b|\botp\b|one.?time|verification.?code|security.?code|\bpin\b|cvv|cvc|card.?number|\bssn\b|secret|token|api.?key/i;
	const clean = (s, n = 200) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
	const tag = el.tagName.toLowerCase();
	const type = (el.getAttribute("type") || (tag === "input" ? "text" : tag)).toLowerCase();
	const nameBits = (el.getAttribute("name") || "") + " " + (el.getAttribute("aria-label") || "") + " " + (el.labels?.[0]?.textContent || "") + " " + (el.getAttribute("placeholder") || "");
	const sensitive = (tag === "input" || tag === "textarea") && (type === "password" || SENSITIVE_AUTOCOMPLETE.test(el.getAttribute("autocomplete") || "") || SENSITIVE_NAME.test(nameBits));
	const out = { tag, type, sensitive };
	// Metadata for matching a replacement, never an entered field value.
	const group = el.closest("form,fieldset,[role=dialog],[role=row],[data-row-id]");
	out.identity = {
		tag, type, id: clean(el.id), name: clean(el.getAttribute("name")), test: clean(el.getAttribute("data-testid")),
		group: clean(group?.getAttribute("data-row-id") || group?.id || group?.getAttribute("aria-label")),
		label: clean(el.labels?.[0]?.textContent || el.getAttribute("aria-label") || el.getAttribute("placeholder")),
	};
	// Controls without visible text or a label (icon buttons, social sign-in icons) get a hint, so agents
	// can tell them apart: a title, alt text, test id, or else the icon's image / sprite name and class names.
	const clickable = tag === "button" || tag === "a" || /^(button|link|menuitem|tab)$/.test(el.getAttribute("role") || "") || getComputedStyle(el).cursor === "pointer";
	if (clickable && !clean(el.innerText || el.getAttribute("aria-label") || el.getAttribute("value") || "")) {
		const pick = (s) => String(s || "").replace(/[-_./]+/g, " ").replace(/\s+/g, " ").trim();
		// Developer names (test ids, ids, file and class names) only tell something when made of
		// words: generated ones ("djehqe", "lvg55u", "ember123") would only cost the agent tokens.
		const wordy = (s) => String(s || "").replace(/([a-z])([A-Z])/g, "$1 $2").split(/[-_./\s#:]+/).filter((p) => /^[a-z]{3,}$/i.test(p) && /[aeiouy]/i.test(p) && !/[^aeiouy]{4,}/i.test(p) && !/q(?!u)/i.test(p)).join(" ");
		let hint = pick(el.getAttribute("title") || el.querySelector?.("img[alt]")?.getAttribute("alt") || el.querySelector?.("svg title")?.textContent);
		if (!hint) hint = ["data-testid", "data-automation", "data-qa", "data-test", "name", "id"].map((a) => wordy(el.getAttribute(a))).find(Boolean) || "";
		if (!hint) {
			const nodes = [el, ...el.querySelectorAll("*")].slice(0, 6);
			const src = nodes.map((n) => n.getAttribute("src") || n.getAttribute("href") || n.getAttribute("xlink:href") || (getComputedStyle(n).backgroundImage.match(/url\("?([^")]+)/) || [])[1] || "").find((u) => u && !u.startsWith("data:")) || "";
			const file = src.split(/[?#]/)[0].split("/").pop().replace(/\.(svg|png|jpe?g|gif|webp|ico)$/i, "") + " " + (src.split("#")[1] || "");
			const classes = nodes.flatMap((n) => typeof n.className === "string" ? n.className.split(/\s+/) : []).filter((c) => c && c.length < 40 && !/[0-9a-f]{5,}|^(css|sc|jsx)-|^_|^(icon|icons|btn|button|item|wrapper|container|flex|inner|active|hover|svg|img|image|link|wrap|box)$/i.test(c)).map(wordy).filter(Boolean);
			hint = pick([wordy(file), ...new Set(classes)].join(" "));
		}
		if (hint) out.hint = hint.slice(0, 80);
		else {
			// Nothing to read at all (an arrow, a bare icon): where it sits tells a Back from a Next.
			const r = el.getBoundingClientRect();
			const cx = r.left + r.width / 2;
			if (r.width && r.height) out.place = cx < innerWidth / 3 ? "at the left" : cx > innerWidth * 2 / 3 ? "at the right" : "in the middle";
		}
	}
	// A field the page draws itself: text inside a box sized and styled like a form field (a border,
	// an underline or a fill), with an icon at its right end (an arrow, a calendar) or a hand cursor,
	// and no real form control inside. Dropdowns and date pickers built from divs look like this.
	if (!/^(input|select|textarea|button|a|option)$/.test(tag) && !el.getAttribute("role")) {
		const FORM = "input:not([type=hidden]),select,textarea,button,a[href],[role=button],[role=combobox],[role=listbox],[role=textbox],[contenteditable=true]";
		const styled = (cs, parent) => {
			const side = (s) => parseFloat(cs["border" + s + "Width"]) >= 1 && cs["border" + s + "Style"] !== "none" && !/rgba\(.*,\s*0\)$|transparent/.test(cs["border" + s + "Color"]);
			const fill = cs.backgroundColor && !/rgba\(.*,\s*0\)$|transparent/.test(cs.backgroundColor) && (!parent || getComputedStyle(parent).backgroundColor !== cs.backgroundColor);
			return (side("Top") && side("Bottom")) || side("Bottom") || (cs.boxShadow && cs.boxShadow !== "none") || fill;
		};
		const textRect = el.getBoundingClientRect();
		for (let n = el, i = 0; n && n !== document.body && i < 5; n = n.parentElement, i++) {
			const r = n.getBoundingClientRect();
			// Field-sized: wider than a tag chip, one line tall.
			if (r.width < 120 || r.height < 24 || r.height > 90 || r.width > 1000) continue;
			if (textRect.height > r.height || [...n.querySelectorAll(FORM)].some((c) => c.getClientRects().length)) break;
			const cs = getComputedStyle(n);
			if (!styled(cs, n.parentElement)) continue;
			const icon = [...n.querySelectorAll("svg,img,i,span,em,div")].slice(0, 30).some((c) => {
				if (c === el || c.contains(el) || (c.textContent || "").trim()) return false;
				const b = c.getBoundingClientRect();
				return b.width >= 4 && b.width <= 36 && b.height >= 4 && b.height <= 36 && b.left + b.width / 2 > r.left + r.width * 0.7;
			}) || /\S/.test(getComputedStyle(n, "::after").content.replace(/^(none|normal|"")$/, ""));
			if (icon || cs.cursor === "pointer" || n.tabIndex >= 0) { out.box = true; break; }
		}
	}
	if (el.required || el.getAttribute("aria-required") === "true") out.required = true;
	if (el.disabled || el.getAttribute("aria-disabled") === "true") out.disabled = true;
	if (el.readOnly) out.readOnly = true;
	if (type === "file") { out.files = [...(el.files || [])].map((f) => f.name); if (el.accept) out.accept = clean(el.accept, 80); }
	// What the field now shows (never for sensitive fields), so a fill can be confirmed without looking.
	if (!sensitive) {
		if (tag === "select") out.shows = [...el.selectedOptions].map((o) => clean(o.textContent, 80)).join(", ");
		else if (type === "checkbox" || type === "radio") out.shows = el.checked ? "checked" : "not checked";
		else if (tag === "input" || tag === "textarea") out.shows = clean(el.value, 120);
		else if (el.isContentEditable || /^(combobox|textbox|spinbutton)$/.test(el.getAttribute("role") || "")) out.shows = clean(el.getAttribute("aria-valuetext") || el.value || el.innerText || el.textContent, 120);
	}
	const errIds = ((el.getAttribute("aria-errormessage") || "") + " " + (el.getAttribute("aria-describedby") || "")).split(/\s+/).filter(Boolean);
	const described = errIds.map((id) => el.ownerDocument.getElementById(id)).filter((n) => n && n.offsetParent !== null).map((n) => clean(n.textContent, 200)).filter(Boolean);
	const ariaInvalid = el.getAttribute("aria-invalid") === "true";
	let userInvalid = false;
	try { userInvalid = el.matches(":user-invalid"); } catch { /* older engines */ }
	if (ariaInvalid || userInvalid) {
		out.invalid = true;
		const msgs = [];
		if (el.validationMessage) msgs.push(clean(el.validationMessage));
		msgs.push(...described);
		out.messages = [...new Set(msgs)].slice(0, 3);
	} else if (el.validity && !el.validity.valid && el.willValidate) {
		out.pendingInvalid = clean(el.validationMessage, 160);
	}
	// Whether the user can see it: no box or clipped away inside a collapsed part ("not shown"), or
	// something else drawn over it ("covered by …", unless that is the control's own styled layer).
	// Elements merely scrolled out of view are fine to act on and are not marked.
	if (type !== "file" && type !== "hidden") {
		const up = (n) => n.parentNode?.nodeType === 11 ? n.parentNode.host : n.parentElement;
		const within = (n, outer) => { for (; n; n = up(n)) if (n === outer) return true; return false; };
		const r = el.getBoundingClientRect();
		let shown = r.width >= 1 && r.height >= 1 && getComputedStyle(el).visibility !== "hidden";
		let left = r.left, right = r.right, top = r.top, bottom = r.bottom;
		for (let n = up(el); shown && n && n !== document.body && n !== document.documentElement; n = up(n)) {
			const cs = getComputedStyle(n);
			if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
			const c = n.getBoundingClientRect();
			left = Math.max(left, c.left); right = Math.min(right, c.right); top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom);
			if ((right - left < 1 || bottom - top < 1) && !/auto|scroll/.test(cs.overflowX + cs.overflowY)) shown = false;
		}
		if (!shown) out.shown = "not shown";
		else {
			const x = Math.min(Math.max((Math.max(left, 0) + Math.min(right, innerWidth)) / 2, 0), innerWidth - 1), y = Math.min(Math.max((Math.max(top, 0) + Math.min(bottom, innerHeight)) / 2, 0), innerHeight - 1);
			const inView = right > 0 && left < innerWidth && bottom > 0 && top < innerHeight;
			let hit = inView ? document.elementFromPoint(x, y) : null;
			while (hit?.shadowRoot) { const inner = hit.shadowRoot.elementFromPoint(x, y); if (!inner || inner === hit) break; hit = inner; }
			if (hit && !within(hit, el) && !within(el, hit)) {
				const modal = "dialog,[role=dialog],[role=alertdialog],[aria-modal=true]";
				const inModal = (n) => { for (; n; n = up(n)) if (n.matches?.(modal)) return n; return null; };
				const ancestors = new Set();
				for (let n = up(el), k = 0; n && k < 5 && n !== document.body; n = up(n), k++) ancestors.add(n);
				let own = false;
				for (let n = hit, k = 0; !own && n && k < 6; n = up(n), k++) if (ancestors.has(n)) own = true;
				if (!own || inModal(hit) !== inModal(el)) {
					const cover = inModal(hit) ?? hit.querySelector?.(modal) ?? hit;
					const name = clean(cover.getAttribute("aria-label") || cover.querySelector?.("h1,h2,h3,[role=heading]")?.textContent || "", 50);
					out.shown = `covered by ${cover.getAttribute("role") || cover.tagName.toLowerCase()}${name ? ` "${name}"` : ""}`;
				}
			}
		}
	}
	return out;
}

/**
 * A click that lands just beside a small control (icons, round buttons) instead
 * of on it: the centre of the nearest control within radius, or null when the
 * point is already on something clickable.
 */
export function snapTarget([x, y, radius]) {
	const SELECTOR = "a[href],button,input,select,textarea,label,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=option],[role=menuitem],[role=tab],[role=switch],[onclick]";
	const actionable = (n) => !!n && n.nodeType === 1 && (!!n.closest(SELECTOR) || getComputedStyle(n).cursor === "pointer");
	const at = document.elementFromPoint(x, y);
	if (!at || actionable(at) || at.tagName === "IFRAME" || at.tagName === "FRAME") return null;
	for (let r = 3; r <= radius; r += 3) {
		for (let a = 0; a < 16; a++) {
			const n = document.elementFromPoint(x + r * Math.cos(a * Math.PI / 8), y + r * Math.sin(a * Math.PI / 8));
			if (!actionable(n)) continue;
			const target = n.closest(SELECTOR) || n;
			const b = target.getBoundingClientRect();
			if (!b.width || !b.height || b.width > 320 || b.height > 120) continue; // small controls, not whole cards or rows
			return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
		}
	}
	return null;
}

/**
 * The text field a remote page's keyboard is for: the one with the focus, or the one at a point.
 * mode: the keyboard it wants ("" when it is no text field, or brings its own keypad); enter: the Enter key's label;
 * at: what to keep in sight, as fractions of the viewport: the field, or the line written in when the field is large.
 * frame: it is inside an embedded page, which only that page can tell (fieldInFrames in worker.js).
 */
export function textField(point) {
	const TEXT = "textarea,input:not([type]),input[type=text],input[type=search],input[type=email],input[type=url],input[type=tel],input[type=number],input[type=password]";
	const inside = (root) => point ? root.elementFromPoint(...point) : root.activeElement;
	let el = inside(document);
	while (el?.shadowRoot) { const next = inside(el.shadowRoot); if (!next || next === el) break; el = next; }
	if (point) el = el?.closest("label")?.control ?? el;
	if (!el || el === document.body || el === document.documentElement) return { mode: "" };
	if (el.tagName === "IFRAME") return { mode: "", frame: true };
	const text = el.isContentEditable || (el.matches(TEXT) && !el.readOnly && !el.disabled);
	const box = el.getBoundingClientRect();
	let { left, top, width, height } = box;
	if (text && height > 90) {
		const style = getComputedStyle(el), line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.3 || 20;
		let caret = null;
		if (el.isContentEditable) {
			const range = getSelection()?.rangeCount ? getSelection().getRangeAt(0) : null;
			caret = range?.getClientRects()[0]?.top ?? (range?.startContainer.nodeType === 1 && range.startContainer !== el ? range.startContainer.getBoundingClientRect().top : null);
		} else {
			// A textarea does not say where its caret is: count the lines before it, wrapped ones by their width.
			const pen = new OffscreenCanvas(1, 1).getContext("2d");
			pen.font = style.font;
			const room = Math.max(20, el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
			const before = el.value.slice(0, el.selectionEnd ?? 0).slice(-20000).split("\n");
			const lines = before.reduce((n, part) => n + Math.max(1, Math.ceil(pen.measureText(part).width / room)), 0);
			caret = Math.min(box.bottom - line, box.top + parseFloat(style.paddingTop) + (lines - 1) * line - el.scrollTop);
		}
		if (caret !== null) { top = Math.max(box.top, caret); height = line; }
	}
	const wanted = text ? el.getAttribute("inputmode") || { email: "email", url: "url", tel: "tel", number: "decimal", search: "search" }[el.type] || "text" : "";
	const enter = !text ? "" : el.enterKeyHint || (el.isContentEditable || el.tagName === "TEXTAREA" ? "" : el.type === "search" ? "search" : el.form ? "go" : "");
	return { mode: wanted === "none" ? "" : wanted, enter, at: { x: left / innerWidth, y: top / innerHeight, w: width / innerWidth, h: height / innerHeight } };
}

/** Whether an embedded page's element is the one with the focus, or at a point, and where that page is in this one. */
export function frameHere(el, point) {
	const root = el.getRootNode();
	if ((point ? root.elementFromPoint(...point) : root.activeElement) !== el) return null;
	const r = el.getBoundingClientRect();
	return { x: r.left + el.clientLeft, y: r.top + el.clientTop, w: el.clientWidth, h: el.clientHeight, width: innerWidth, height: innerHeight };
}

/**
 * Short visible text items (leaf-like elements) with their viewport centres,
 * found from what is drawn rather than from accessibility markup, so script
 * dropdowns and menus made of plain divs are reachable too. floating: inside a
 * positioned layer (an open list, menu or popup), not the page's normal flow.
 */
export function visibleTextItems(limit = 600) {
	const vw = innerWidth, vh = innerHeight;
	const layers = new Map();
	// A layer that can be an open list or menu: positioned above the page and smaller than it,
	// but not an announcement (a toast, a status line) or a bar along the screen's edge (a sticky
	// header or footer with its badges). Returns the layer's number, or 0.
	let layerCount = 0;
	const announcing = (n) => { for (let a = n; a && a !== document.body; a = a.parentElement) if (/^(alert|status|log|marquee|timer)$/.test(a.getAttribute("role") || "") || (a.getAttribute("aria-live") || "off") !== "off") return true; return false; };
	const floating = (el) => {
		for (let n = el.parentElement, i = 0; n && n !== document.body && i < 14; n = n.parentElement, i++) {
			if (layers.has(n)) return layers.get(n);
			const cs = getComputedStyle(n);
			if ((cs.position === "fixed" || cs.position === "absolute" || cs.position === "sticky") && ((parseInt(cs.zIndex, 10) || 0) > 0 || n.parentElement === document.body || cs.position === "sticky")) {
				const r = n.getBoundingClientRect();
				const bar = r.width >= vw * 0.8 && (r.top <= 2 || r.bottom >= vh - 2);
				const yes = cs.position !== "sticky" && r.width * r.height < vw * vh * 0.6 && !bar && !announcing(n) ? ++layerCount : 0;
				layers.set(n, yes);
				return yes;
			}
		}
		return 0;
	};
	// Boxes that clip what is inside them (a scrolling list): an item shows only within them.
	const clips = new Map();
	const clipsOf = (n) => { if (!clips.has(n)) { const cs = getComputedStyle(n); clips.set(n, cs.overflowX !== "visible" || cs.overflowY !== "visible"); } return clips.get(n); };
	const out = [];
	const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
	for (let el = walker.nextNode(); el && out.length < limit; el = walker.nextNode()) {
		if (el.children.length > 3 || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG)$/i.test(el.tagName)) continue;
		const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" ").replace(/\s+/g, " ").trim();
		if (!own || own.length > 80) continue;
		const r = el.getBoundingClientRect();
		if (r.width < 2 || r.height < 2 || r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw) continue;
		const cs = getComputedStyle(el);
		if (cs.visibility === "hidden" || cs.opacity === "0") continue;
		let left = Math.max(r.left, 0), right = Math.min(r.right, vw), top = Math.max(r.top, 0), bottom = Math.min(r.bottom, vh);
		for (let n = el.parentElement; n && n !== document.body && right - left >= 2 && bottom - top >= 2; n = n.parentElement) {
			if (!clipsOf(n)) continue;
			const c = n.getBoundingClientRect();
			left = Math.max(left, c.left); right = Math.min(right, c.right); top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom);
		}
		if (right - left < 2 || bottom - top < 2) continue; // scrolled out of its list
		const x = Math.min(vw - 1, (left + right) / 2), y = Math.min(vh - 1, (top + bottom) / 2);
		const hit = document.elementFromPoint(x, y);
		if (!hit || !(hit === el || el.contains(hit) || hit.contains(el))) continue; // covered by something else
		const layer = floating(el);
		out.push({ text: own, x: Math.round(x), y: Math.round(y), w: Math.round(r.width), h: Math.round(r.height), floating: !!layer, layer, pointer: cs.cursor === "pointer" });
	}
	return out;
}

/** Where a visible text item is now: the nearest exact match to where it was seen (in a floating layer when it was in one). */
export function locateText([text, x, y, floatingOnly]) {
	let best = null;
	const vw = innerWidth, vh = innerHeight;
	const floating = (el) => {
		for (let n = el.parentElement, i = 0; n && n !== document.body && i < 14; n = n.parentElement, i++) {
			const cs = getComputedStyle(n);
			if ((cs.position === "fixed" || cs.position === "absolute") && ((parseInt(cs.zIndex, 10) || 0) > 0 || n.parentElement === document.body)) { const r = n.getBoundingClientRect(); return r.width * r.height < vw * vh * 0.6; }
		}
		return false;
	};
	const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
	for (let el = walker.nextNode(); el; el = walker.nextNode()) {
		const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" ").replace(/\s+/g, " ").trim();
		if (own !== text) continue;
		const r = el.getBoundingClientRect();
		if (r.width < 2 || r.height < 2 || r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw) continue;
		const cx = Math.min(vw - 1, Math.max(0, r.left + r.width / 2)), cy = Math.min(vh - 1, Math.max(0, r.top + r.height / 2));
		const hit = document.elementFromPoint(cx, cy);
		if (!hit || !(hit === el || el.contains(hit) || hit.contains(el))) continue;
		if (floatingOnly && !floating(el)) continue;
		const d = Math.hypot(cx - x, cy - y);
		if (!best || d < best.d) best = { x: Math.round(cx), y: Math.round(cy), d };
	}
	return best && { x: best.x, y: best.y };
}

/** Visible alerts, live regions and error-styled messages in one frame (bounded). */
export function collectAlerts() {
	const clean = (s, n = 300) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
	const seen = new Set();
	const out = [];
	const visible = (n) => { const r = n.getBoundingClientRect(); const cs = getComputedStyle(n); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
	const push = (kind, n) => {
		const t = clean(n.textContent);
		if (!t || seen.has(t) || !visible(n)) return;
		seen.add(t);
		out.push({ kind, text: t });
	};
	for (const n of document.querySelectorAll('[role=alert],[role=alertdialog],[aria-live=assertive]')) { push("alert", n); if (out.length >= 15) break; }
	for (const n of document.querySelectorAll('[role=status],[aria-live=polite]')) { push("status", n); if (out.length >= 20) break; }
	const errorClass = /(^|[\s_-])(error|errors|invalid|danger|field-error|form-error|has-error)([\s_-]|$)/i;
	for (const n of document.querySelectorAll("[class],[id]")) {
		if (out.length >= 25) break;
		const cls = (typeof n.className === "string" ? n.className : "") + " " + (n.id || "");
		if (!errorClass.test(cls)) continue;
		if (n.matches("input,select,textarea,form,body,html") || n.children.length > 4) continue;
		const t = clean(n.textContent);
		if (t.length > 0 && t.length < 300) push("error", n);
	}
	return out;
}

/** Viewport, scroll and document dimensions of the main frame. */
export function pageMetrics() {
	return {
		width: window.innerWidth, height: window.innerHeight,
		scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY),
		docWidth: document.documentElement.scrollWidth, docHeight: document.documentElement.scrollHeight,
		dpr: window.devicePixelRatio,
		hasPassword: !!document.querySelector('input[type=password]'),
		readyState: document.readyState,
	};
}

/**
 * Multi-screen captures: the page's main scroller is the window, or, when the window does
 * not scroll (many web apps), the largest scrolling panel. Scrolls it to `top` (null only
 * reports) and returns its position, scroll range and visible height.
 */
/**
 * How wide the page is laid out, where that is more than its window shows: as far as a person can scroll to the
 * right, or as far as something reaches that the window's right edge cuts through (many apps hide what sticks out).
 * What a smaller box clips or scrolls by itself (a carousel, a wide table) does not count, nor does anything that
 * waits wholly outside or was pushed aside (a menu).
 */
export function contentWidth() {
	const root = document.documentElement, body = document.body, wide = innerWidth, high = innerHeight;
	if (!body || !(wide > 0)) return 0;
	const clips = (el) => getComputedStyle(el).overflowX;
	const own = clips(root), page = own === "visible" ? clips(body) : own; // what applies to the window
	let need = page === "hidden" || page === "clip" ? 0 : root.scrollWidth;
	const seen = new Set();
	for (let row = 0; row < 12; row++) for (const hit of document.elementsFromPoint(wide - 2, high * (row + 0.5) / 12)) {
		if (seen.has(hit)) continue;
		seen.add(hit);
		let reach = 0;
		for (let el = hit; el && el !== body && el !== root; el = el.parentElement ?? el.getRootNode().host) {
			const box = el.getBoundingClientRect(), style = getComputedStyle(el);
			const window = box.width >= wide * 0.9 && box.height >= high * 0.8; // an app's own scrolling or clipping "window"
			reach = style.overflowX === "visible" || window ? Math.max(reach, box.right) : Math.min(Math.max(reach, box.right), box.right);
			if (style.transform !== "none") reach -= Math.max(0, new DOMMatrixReadOnly(style.transform).m41);
			if (style.overflowX !== "visible" && window && /auto|scroll/.test(style.overflowX)) reach = Math.max(reach, box.left + el.scrollWidth);
		}
		need = Math.max(need, reach);
	}
	return Math.ceil(need);
}

/**
 * Before a wheel at a point: where the page is scrolled to; whether something else there may take it (box: one that
 * scrolls that way, or another document); and whether pulling down there is not for the browser (above): box or page
 * can still scroll up, or the page keeps that movement for itself, as on a phone. A box that scrolls in the page's place
 * (main, as pageBox told it) is the page here, and for scrolledTo after it; then a scroll of the page itself is another
 * box's (box, too).
 */
export function wheelSpot([x, y, dx, dy, main]) {
	const page = document.scrollingElement ?? document.documentElement, down = Math.abs(dy) >= Math.abs(dx);
	const scrolls = (el) => { const style = getComputedStyle(el); return down ? el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(style.overflowY) : el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(style.overflowX); };
	const isMain = (el) => { const r = el.getBoundingClientRect(); return !!main && el.clientWidth === main.width && Math.abs(r.left + el.clientLeft - main.x) < 1 && Math.abs(r.top + el.clientTop - main.y) < 1; };
	let el = document.elementFromPoint(x, y), box = false, sheet = null;
	const own = (style) => style.overscrollBehaviorY !== "auto", root = getComputedStyle(document.documentElement);
	let above = page.scrollTop > 0 || own(root) || own(getComputedStyle(document.body ?? page));
	for (let inner; (inner = el?.shadowRoot?.elementFromPoint(x, y)) && inner !== el;) el = inner;
	for (; el && el !== page; el = el.assignedSlot ?? el.parentElement ?? el.getRootNode().host) {
		// The body's scrolling is the page's, unless the root has its own.
		if (el === document.body && root.overflowY === "visible") break;
		const other = /^(IFRAME|FRAME|OBJECT|EMBED)$/.test(el.tagName), scrolling = scrolls(el), style = getComputedStyle(el);
		const first = style.flexDirection === "column-reverse" ? el.clientHeight - el.scrollHeight : 0; // (its scrollTop at the top)
		if (!box && !sheet && (down || !scrolling) && isMain(el)) sheet = { el, first };
		else if (!sheet) box ||= other || scrolling;
		above ||= other || /^(none|pan-x|pinch-zoom)/.test(style.touchAction) || (scrolling && down && (el.scrollTop > first + (first && 1) || own(style)));
	}
	globalThis.wheeled = sheet;
	box ||= !!main && !sheet;
	return { x: (sheet?.el ?? page).scrollLeft, y: (sheet?.el ?? page).scrollTop - (sheet?.first ?? 0), box, above };
}

/** After that wheel: where the page is scrolled to, and how far it can go. A busy page takes the wheel later, so one that should scroll gets up to so many frames. */
export function scrolledTo([from, frames]) {
	const { el = document.scrollingElement ?? document.documentElement, first = 0 } = globalThis.wheeled ?? {};
	return new Promise((done) => {
		const look = (n) => requestAnimationFrame(() => {
			if (n < 2 || (n < frames && el.scrollLeft === from.x && el.scrollTop - first === from.y)) return look(n + 1);
			done({ x: el.scrollLeft, y: el.scrollTop - first, maxX: el.scrollWidth - el.clientWidth, maxY: el.scrollHeight - el.clientHeight });
		});
		look(1);
	});
}

/**
 * What scrolls when somebody scrolls this page: the page itself (page), or a box in it that takes its place, as in many
 * apps, below a header or beside a menu: the one at the point somebody last scrolled at, else the largest, if the page does
 * not. Of a box: x, y, width, height on the screen, n (another number for another box), where it is scrolled to (top), how
 * far it can go (most), where the page around it is (page) and the colour under what is in it. null when nothing scrolls.
 * keep: remember it for layerFacts and pageBlanks.
 */
export function pageBox(point, keep) {
	const page = document.scrollingElement ?? document.documentElement, { clientWidth: wide, clientHeight: high } = document.documentElement;
	const far = page.scrollHeight - high, over = (el) => el ? getComputedStyle(el).overflowY : "", own = over(document.documentElement) !== "visible"; // (else the body's is the page's)
	const fixed = far < 1 || /hidden|clip/.test(own ? over(document.documentElement) : over(document.body));
	/** The boxes at a point that scroll up and down and cover much of the screen, the innermost first. */
	const boxes = ([x, y]) => {
		const found = [];
		let el = document.elementFromPoint(x, y);
		for (let inner; (inner = el?.shadowRoot?.elementFromPoint(x, y)) && inner !== el;) el = inner;
		for (; el && el !== document.documentElement; el = el.assignedSlot ?? el.parentElement ?? el.getRootNode().host) {
			if (el.scrollHeight - el.clientHeight < high / 20 || !/auto|scroll/.test(over(el)) || (el === document.body && !own)) continue;
			const r = el.getBoundingClientRect(), left = r.left + el.clientLeft, top = r.top + el.clientTop;
			const area = (Math.min(wide, left + el.clientWidth) - Math.max(0, left)) * (Math.min(high, top + el.clientHeight) - Math.max(0, top));
			// (not one that is scaled, nor one that stops where it likes: from here nobody knows where)
			if (area > 0.3 * wide * high && Math.abs(r.width - el.offsetWidth) <= 1 && !/(y|block|both) mandatory/.test(getComputedStyle(el).scrollSnapType)) found.push({ el, x: left, y: top, area, in: y });
		}
		return found;
	};
	let found = point ? boxes(point)[0] : null;
	// (a few pixels are no page to scroll: many an app leaves them)
	if (!found && (fixed || far < high / 20)) for (const [x, y] of [[0.5, 0.5], [0.5, 0.25], [0.5, 0.75], [0.25, 0.5], [0.75, 0.5]]) for (const box of boxes([x * wide, y * high])) if (box.area > (found?.area ?? 0)) found = box;
	if (!found) { if (keep) globalThis.scrollBox = null; return fixed ? null : { page: true }; }
	const { el, x, y } = found, first = getComputedStyle(el).flexDirection === "column-reverse" ? el.clientHeight - el.scrollHeight : 0;
	const numbers = globalThis.scrollBoxes ??= new WeakMap();
	if (!numbers.has(el)) numbers.set(el, globalThis.lastBox = (globalThis.lastBox ?? 0) + 1);
	const about = { x, y, width: el.clientWidth, height: el.clientHeight, n: numbers.get(el) };
	if (!keep) return about;
	globalThis.scrollBox = { el, y, first };
	const under = document.elementsFromPoint(Math.max(0, x) + 1, found.in), from = under.indexOf(el), dot = document.createElement("canvas").getContext("2d");
	for (const colour of ["#fff", ...(from < 0 ? [el, document.body, document.documentElement] : under.slice(from)).reverse().map((e) => getComputedStyle(e).backgroundColor)]) { dot.fillStyle = colour; dot.fillRect(0, 0, 1, 1); }
	return { ...about, top: el.scrollTop - first, most: el.scrollHeight - el.clientHeight, page: scrollY, colour: [...dot.getImageData(0, 0, 1, 1).data.slice(0, 3)] };
}

export function screenScroll(top) {
	const scrolls = (el) => el.scrollHeight > el.clientHeight + 2;
	const page = document.scrollingElement ?? document.documentElement;
	let el = page;
	if (!scrolls(page)) {
		let area = 0;
		for (const n of document.querySelectorAll("body *")) {
			if (n.clientHeight < 120 || !scrolls(n) || !/auto|scroll|overlay/.test(getComputedStyle(n).overflowY)) continue;
			const a = n.clientWidth * n.clientHeight;
			if (a > area) { area = a; el = n; }
		}
	}
	if (top !== null) el.scrollTop = top;
	const view = el === page ? window.innerHeight : el.clientHeight;
	return { top: Math.round(el.scrollTop), max: Math.max(0, el.scrollHeight - (el === page ? window.innerHeight : el.clientHeight)), view, panel: el !== page };
}

/** File inputs in one frame with their selected file names and sizes. */
export function listFileInputs() {
	return [...document.querySelectorAll("input[type=file]")].slice(0, 30).map((el, index) => ({
		index, name: (el.name || el.id || "").slice(0, 80),
		files: [...(el.files || [])].map((f) => ({ name: f.name, size: f.size })),
	}));
}

/** Element under a viewport point (top frame only), for coordinate-action review. Returns the element or null. */
export function elementAtPoint([x, y]) {
	const el = document.elementFromPoint(x, y);
	if (!el) return null;
	if (el.tagName === "IFRAME" || el.tagName === "FRAME") return el;
	return el.closest("button,a[href],input,select,textarea,[role=button],[role=link],[role=checkbox],[role=menuitem],[role=option],[onclick],label,summary") || el;
}

/**
 * Whether a click on the element would reach it, checked the way the browser routes a
 * click (what is drawn on top at that point). Returns { state: "ok", point } when some
 * point of it is clickable; { state: "hidden" } when it has no visible box;
 * { state: "offscreen" } when no part is in the viewport; or { state: "covered", by,
 * related, point } when something else is drawn over it. related means the cover
 * belongs to the same control (a styled layer over a native input, its wrapper or
 * label), so clicking that point is what a person would do; an unrelated cover is an
 * overlay such as a dialog or banner. Reads only; point is relative to the element.
 */
export function hitCheck(el) {
	const clean = (s, n = 60) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
	const describe = (n) => {
		const role = n.getAttribute("role") || n.tagName.toLowerCase();
		const name = clean(n.getAttribute("aria-label") || n.innerText || n.getAttribute("title") || "");
		return name ? `${role} "${name}"` : role;
	};
	const up = (n) => n.parentNode?.nodeType === 11 ? n.parentNode.host : n.parentElement;
	const within = (n, outer) => { for (; n; n = up(n)) if (n === outer) return true; return false; };
	const style = getComputedStyle(el);
	if (style.display === "contents") return null; // no box of its own; leave it to the browser
	const r = el.getBoundingClientRect();
	if (style.visibility === "hidden" || r.width < 1 || r.height < 1) return { state: "hidden" };
	// The part of it that can be seen: inside the viewport and every clipping ancestor.
	let left = Math.max(r.left, 0), right = Math.min(r.right, innerWidth), top = Math.max(r.top, 0), bottom = Math.min(r.bottom, innerHeight);
	let clipped = false;
	for (let n = up(el); n && n !== document.body && n !== document.documentElement; n = up(n)) {
		const s = getComputedStyle(n);
		if (s.overflowX === "visible" && s.overflowY === "visible") continue;
		const c = n.getBoundingClientRect();
		left = Math.max(left, c.left); right = Math.min(right, c.right); top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom);
		if (right - left < 1 || bottom - top < 1) { clipped = /auto|scroll/.test(s.overflowX + s.overflowY) && c.width >= 1 && c.height >= 1 ? "scroll" : "hidden"; break; }
	}
	if (clipped === "hidden") {
		// A control outside the viewport may still be visible within its
		// container after a scroll. Recheck all clipping before clicking.
		if (r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) return { state: "offscreen" };
		return { state: "hidden" };
	}
	if (clipped || right - left < 1 || bottom - top < 1) return { state: "offscreen" };
	const at = (x, y) => { let n = document.elementFromPoint(x, y); while (n?.shadowRoot) { const inner = n.shadowRoot.elementFromPoint(x, y); if (!inner || inner === n) break; n = inner; } return n; };
	const xs = [0.5, 0.2, 0.8], ys = [0.5, 0.25, 0.75];
	let cover = null, coverAt = null;
	for (const fy of ys) for (const fx of xs) {
		const x = left + (right - left) * fx, y = top + (bottom - top) * fy;
		const hit = at(x, y);
		if (hit && within(hit, el)) return { state: "ok", point: [x - r.left, y - r.top] };
		if (!cover && hit) { cover = hit; coverAt = [x - r.left, y - r.top]; }
	}
	if (!cover) return { state: "offscreen" };
	const modal = "dialog,[role=dialog],[role=alertdialog],[aria-modal=true]";
	const inModal = (n) => { for (; n; n = up(n)) if (n.matches?.(modal)) return n; return null; };
	// Related: the cover holds the element (it lets clicks through to its parent), or both sit
	// in one small wrapper a few levels up, and the cover is not a dialog over the element.
	const ancestors = new Set();
	for (let n = up(el), i = 0; n && i < 5 && n !== document.body && n !== document.documentElement; n = up(n), i++) ancestors.add(n);
	let shared = within(el, cover);
	for (let n = cover, i = 0; !shared && n && i < 6; n = up(n), i++) if (ancestors.has(n)) shared = true;
	const related = shared && inModal(cover) === inModal(el);
	// Name the dialog when the cover is one, is in one, or is its backdrop.
	const dialog = inModal(cover) ?? cover.querySelector?.(modal);
	return { state: "covered", by: describe(dialog ?? cover), related, point: coverAt };
}

/** Scrolls the element to the middle of its scroll containers (clear of sticky headers and footers). Changes only the scroll position. */
export function centerInView(el, block = "center") {
	el.scrollIntoView({ block, inline: "center" });
}

/**
 * Scroll by a fraction of the visible height (or width) of the box that scrolls: the nearest
 * scrollable box around el (when given), else the page, and when the page cannot move that
 * way, the largest visible box that can (a results list or form in its own panel). Changes
 * only scroll positions. Returns what scrolled, how far, and whether it reached the end.
 */
export async function scrollBox(el, opts) {
	// Called on an element (el, [x, y, amount]) or on the page ([x, y, amount]).
	if (Array.isArray(el)) { opts = el; el = null; }
	const [dirX, dirY, amount] = opts;
	const clean = (s, n = 50) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
	const page = document.scrollingElement || document.documentElement;
	const vertical = dirY !== 0;
	const canScroll = (n) => {
		if (!n || n.nodeType !== 1) return false;
		if (n === page) return vertical ? n.scrollHeight > innerHeight + 2 : n.scrollWidth > innerWidth + 2;
		const s = getComputedStyle(n), o = vertical ? s.overflowY : s.overflowX;
		if (!/(auto|scroll|overlay)/.test(o)) return false;
		return vertical ? n.scrollHeight > n.clientHeight + 2 : n.scrollWidth > n.clientWidth + 2;
	};
	const room = (n) => {
		const pos = vertical ? n.scrollTop : n.scrollLeft;
		const max = vertical ? n.scrollHeight - (n === page ? innerHeight : n.clientHeight) : n.scrollWidth - (n === page ? innerWidth : n.clientWidth);
		return (vertical ? dirY : dirX) > 0 ? max - pos : pos;
	};
	const label = (n) => {
		if (n === page) return "page";
		const by = n.getAttribute("aria-labelledby");
		const named = n.getAttribute("aria-label") || (by && clean(by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" "))) || n.querySelector("h1,h2,h3,h4,[role=heading]")?.textContent || "";
		const role = n.getAttribute("role") || (n.matches("ul,ol") ? "list" : n.matches("dialog,[aria-modal=true]") ? "dialog" : "panel");
		return clean(named) ? `${role} "${clean(named)}"` : role;
	};
	const up = (n) => n.parentNode?.nodeType === 11 ? n.parentNode.host : n.parentElement;
	let box = null;
	if (el) for (let n = up(el); n; n = up(n)) { if (n === page || n === document.body) break; if (canScroll(n) && room(n) > 0) { box = n; break; } }
	if (!box && canScroll(page) && room(page) > 0) box = page;
	const others = [];
	if (!box && !el) {
		// The page does not move this way: the largest box on screen that does (others are named, to pick one by ref).
		const boxes = [];
		for (const n of document.querySelectorAll("body *")) {
			if (!canScroll(n) || room(n) <= 0) continue;
			const r = n.getBoundingClientRect();
			const visible = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
			if (visible > 2000 && !boxes.some((b) => b.n.contains(n))) boxes.push({ n, visible });
		}
		boxes.sort((a, b) => b.visible - a.visible);
		box = boxes[0]?.n ?? null;
		for (const b of boxes.slice(1, 4)) others.push(label(b.n));
	}
	if (!box) return { scrolled: null, moved: 0, atEnd: true };
	const span = vertical ? (box === page ? innerHeight : box.clientHeight) : (box === page ? innerWidth : box.clientWidth);
	const delta = Math.round(span * 0.8 * amount) * (vertical ? Math.sign(dirY) : Math.sign(dirX));
	const before = vertical ? box.scrollTop : box.scrollLeft;
	if (box === page) window.scrollBy({ left: vertical ? 0 : delta, top: vertical ? delta : 0, behavior: "instant" });
	else box.scrollBy({ left: vertical ? 0 : delta, top: vertical ? delta : 0, behavior: "instant" });
	const after = vertical ? box.scrollTop : box.scrollLeft;
	// Lists that load more as they scroll: give them a moment, then judge the end.
	if (after !== before) await new Promise((r) => setTimeout(r, 350));
	const rect = box === page ? null : (({ left, top, right, bottom }) => ({ left, top, right, bottom }))(box.getBoundingClientRect());
	return { scrolled: label(box), moved: Math.abs(after - before), atEnd: room(box) <= 1, position: Math.round(after), size: Math.round(vertical ? box.scrollHeight : box.scrollWidth), others, rect };
}

/**
 * The words drawn in the view (or in one panel of it, rect), line by line as a reader sees them:
 * what a screenshot would show, as text. Text clipped by its scrolling box or covered by another
 * layer is left out. Field values show in [brackets]; never for password or other secret fields.
 */
export function viewText(rect) {
	const vw = innerWidth, vh = innerHeight;
	const view = rect ? { left: Math.max(0, rect.left), top: Math.max(0, rect.top), right: Math.min(vw, rect.right), bottom: Math.min(vh, rect.bottom) } : { left: 0, top: 0, right: vw, bottom: vh };
	const SECRET = /pass|otp|one.?time|verification|security.?code|\bpin\b|cvv|cvc|card.?num|\bssn\b|secret|token/i;
	const clips = new Map();
	const clipsOf = (n) => { if (!clips.has(n)) { const cs = getComputedStyle(n); clips.set(n, cs.overflowX !== "visible" || cs.overflowY !== "visible"); } return clips.get(n); };
	const shown = (el, r) => {
		let left = Math.max(r.left, view.left), right = Math.min(r.right, view.right), top = Math.max(r.top, view.top), bottom = Math.min(r.bottom, view.bottom);
		for (let n = el; n && n !== document.body && right - left >= 1 && bottom - top >= 1; n = n.parentElement) {
			if (!clipsOf(n)) continue;
			const c = n.getBoundingClientRect();
			left = Math.max(left, c.left); right = Math.min(right, c.right); top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom);
		}
		if (right - left < 1 || bottom - top < 1) return null;
		const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
		if (!hit || !(hit === el || el.contains(hit) || hit.contains(el))) return null;
		return { left, top, right, bottom };
	};
	const skip = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|OPTION|OPTGROUP|TEXTAREA)$/i;
	const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
		acceptNode: (n) => n.nodeType === 1 && skip.test(n.tagName) && n.tagName !== "TEXTAREA" ? NodeFilter.FILTER_REJECT : n.nodeType === 3 && skip.test(n.parentElement?.tagName || "") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
	});
	const range = document.createRange();
	const items = [];
	for (let n = walker.nextNode(); n && items.length < 1500; n = walker.nextNode()) {
		let text = "", el, r;
		if (n.nodeType === 3) {
			text = n.textContent.replace(/\s+/g, " ").trim();
			if (!text) continue;
			el = n.parentElement;
			range.selectNodeContents(n);
			r = range.getBoundingClientRect();
		} else if (/^(INPUT|TEXTAREA|SELECT)$/.test(n.tagName)) {
			const type = (n.getAttribute("type") || "").toLowerCase();
			if (/^(hidden|password|file|submit|button|reset|image)$/.test(type)) continue;
			if (SECRET.test([n.name, n.id, n.getAttribute("autocomplete"), n.getAttribute("aria-label"), n.getAttribute("placeholder")].join(" "))) continue;
			const v = n.tagName === "SELECT" ? [...n.selectedOptions].map((o) => o.textContent).join(", ") : type === "checkbox" || type === "radio" ? (n.checked ? "x" : " ") : n.value;
			text = "[" + String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 120) + "]";
			el = n;
			r = n.getBoundingClientRect();
		} else continue;
		if (r.width < 1 || r.height < 1 || r.bottom <= view.top || r.top >= view.bottom || r.right <= view.left || r.left >= view.right) continue;
		const cs = getComputedStyle(el);
		if (cs.visibility === "hidden" || cs.opacity === "0") continue;
		const s = shown(el, r);
		if (s) items.push({ text: text.slice(0, 300), x: s.left, y: s.top, r: s.right, h: s.bottom - s.top });
	}
	items.sort((a, b) => a.y - b.y || a.x - b.x);
	const lines = [];
	for (const it of items) {
		const cur = lines[lines.length - 1];
		if (cur && Math.abs(it.y - cur.y) <= Math.max(4, Math.min(it.h, cur.h) / 2)) cur.parts.push(it);
		else lines.push({ y: it.y, h: it.h, parts: [it] });
	}
	return lines.slice(0, 200).map((l) => {
		l.parts.sort((a, b) => a.x - b.x);
		let t = "", end = null;
		for (const p of l.parts) { t += end === null ? p.text : (p.x - end > 80 ? " | " : p.x - end > 16 ? " · " : " ") + p.text; end = p.r; }
		return t;
	});
}

/** How many controls one frame shows (links, buttons, fields, options): settles once content stops arriving. Reads only. */
export function countControls() {
	return document.querySelectorAll("a[href],button,input,select,textarea,[role=button],[role=link],[role=option],[role=checkbox],[role=radio],[role=combobox],[role=textbox],[role=menuitem],[role=tab],[contenteditable=true]").length;
}

/**
 * Scroll the list an element (or the element at a point, [x, y]) is in, by most of its height:
 * the nearest scrolling box around it, never the page (an open dropdown's options). null when
 * it is in no such box.
 */
export async function scrollList(el, options) {
	if (!el?.nodeType) { options = el; el = null; }
	const { xy, position, smart } = options;
	if (!el) el = document.elementFromPoint(xy[0], xy[1]);
	const up = (n) => n.parentNode?.nodeType === 11 ? n.parentNode.host : n.parentElement;
	let box = null;
	for (let n = el; n && n !== document.body && n !== document.documentElement; n = up(n)) {
		const o = getComputedStyle(n).overflowY;
		if (/(auto|scroll|overlay)/.test(o) && n.scrollHeight > n.clientHeight + 2) { box = n; break; }
	}
	if (!box) return null;
	const before = box.scrollTop;
	const height = box.scrollHeight;
	if (Number.isFinite(position)) box.scrollTo({ top: position * (height - box.clientHeight), behavior: "instant" });
	else box.scrollBy({ top: Math.max(20, box.clientHeight * (smart ? 0.95 : 0.9)), behavior: "instant" });
	// Lists that draw only what is in view (or load more) need a moment to draw the new part.
	await new Promise((r) => setTimeout(r, 200));
	if (smart && box.scrollTop + box.clientHeight >= box.scrollHeight - 2 && height === box.scrollHeight) {
		// Give a lazy list one bounded chance to append more rows.
		await new Promise(r => setTimeout(r, 300));
	}
	return { position: box.scrollTop / Math.max(1, box.scrollHeight - box.clientHeight), grew: box.scrollHeight > height, moved: Math.abs(box.scrollTop - before), atEnd: box.scrollTop + box.clientHeight >= box.scrollHeight - 2 };
}

/** What a date field takes: its type, editability, and the hints of its format (placeholder, label, value). */
export function dateFieldInfo(el) {
	const clean = (s, n = 120) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
	const tag = el.tagName.toLowerCase();
	const labelled = (el.getAttribute("aria-labelledby") || "").split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
	return {
		tag,
		type: (el.getAttribute("type") || "").toLowerCase(),
		editable: (tag === "input" || tag === "textarea") && !el.readOnly && !el.disabled,
		disabled: !!el.disabled || el.getAttribute("aria-disabled") === "true",
		placeholder: clean(el.getAttribute("placeholder")),
		format: clean(el.getAttribute("data-date-format") || el.getAttribute("data-format") || el.getAttribute("pattern") || ""),
		label: clean([el.getAttribute("aria-label"), el.labels?.[0]?.textContent, labelled, el.getAttribute("title")].filter(Boolean).join(" ")),
		value: tag === "input" || tag === "textarea" ? clean(el.value) : clean(el.textContent),
	};
}

/** Take keyboard focus away from a field, as clicking elsewhere would (many sites commit a choice then). */
export function blurElement(el) {
	let a = el.ownerDocument.activeElement;
	while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
	const focused = a && (a === el || el.contains(a)) ? a : null;
	focused?.blur();
	return !!focused;
}

/**
 * For the page around a phone's picture (around.js): of each layer's element how strongly it shows, the box that cuts
 * it off (on the page: that scrolls meanwhile), whether it blurs what is behind it (glass), the size of what a mask or
 * clip-path shapes and its fade, whether it stays in place while the page scrolls (fixed, or sticky and stuck now), and,
 * for a sticky one, where: which of the page's sticky elements it belongs to, at what height that stays and is now,
 * and the page's scroll.
 */
export function layerFacts(...nodes) {
	// The box that scrolls in the page's place, if one does (pageBox): the page is what is in it, and around it all stays.
	const { el: main, y: head = 0, first = 0 } = globalThis.scrollBox ?? {}, down = main ? main.scrollTop - first : scrollY, side = main ? 0 : scrollX;
	const outer = (el) => el.parentElement ?? el.getRootNode().host, inMain = (el) => { while (el && el !== main) el = outer(el); return !!el; };
	const sticky = [], high = main ? head + main.clientHeight : document.documentElement.clientHeight, runs = (style) => style.animationName !== "none" && style.animationIterationCount.includes("infinite");
	return nodes.map((node) => {
		const own = node?.nodeType === 1 ? node : node?.parentElement ?? node?.element, piece = node?.element ? node.type : undefined; // (a ::before or ::after of it)
		if (!own) return null;
		const look = getComputedStyle(own, piece), box = own.getBoundingClientRect(), size = [parseFloat(look.width), parseFloat(look.height)];
		const [width, height] = piece && size.every(Number.isFinite) ? size : [Math.max(box.width, own.scrollWidth), Math.max(box.height, own.scrollHeight)];
		let opacity = piece ? Number(look.opacity) : 1, stays = !!piece && look.position === "fixed", stick = null, deep = 0, endless = false;
		const clip = [-1e9, -1e9, 1e9, 1e9], held = [...clip], hold = [...clip]; // by all around it; by the boxes it scrolls in; by itself, if that scrolls
		const cut = (to, el) => { const r = el.getBoundingClientRect(), x = r.left + el.clientLeft, y = r.top + el.clientTop; to[0] = Math.max(to[0], x); to[1] = Math.max(to[1], y); to[2] = Math.min(to[2], x + el.clientWidth); to[3] = Math.min(to[3], y + el.clientHeight); };
		const scrolls = (style) => /auto|scroll/.test(style.overflowX + style.overflowY), onPage = (to) => to[2] - to[0] < 1e9 || to[3] - to[1] < 1e9 ? [to[0] + side, to[1] + down, to[2] + side, to[3] + down] : null;
		if (own !== main && own !== document.body && own !== document.documentElement && scrolls(look)) cut(hold, own);
		for (let el = own; !stays && el && el !== document.documentElement && el !== main; el = outer(el)) {
			const style = getComputedStyle(el), box = el.getBoundingClientRect();
			opacity *= Number(style.opacity);
			endless ||= runs(style);
			if (el !== own && el !== document.body) {
				if (style.overflowX !== "visible") { clip[0] = Math.max(clip[0], box.left); clip[2] = Math.min(clip[2], box.right); }
				if (style.overflowY !== "visible") { clip[1] = Math.max(clip[1], box.top); clip[3] = Math.min(clip[3], box.bottom); }
				if (scrolls(style)) cut(held, el);
				if (/auto|scroll|hidden/.test(style.overflowX + style.overflowY)) { stays = false; stick = null; } // it sticks to that box, not to the screen
			}
			if (style.position === "fixed") { stays = true; stick = null; break; }
			if (style.position === "sticky") {
				const top = head + parseFloat(style.top), bottom = parseFloat(style.bottom), at = style.top !== "auto" ? top : high - bottom - box.height;
				if (Number.isNaN(at)) continue;
				const place = box.top - (style.transform === "none" ? 0 : new DOMMatrix(style.transform).m42); // a header that a script pushes off the screen is still one that stays
				if (Math.abs(place - at) < 1.5) stays = true;
				if (!sticky.includes(el)) sticky.push(el);
				stick = deep++ ? null : { group: sticky.indexOf(el), edge: style.top !== "auto" ? "top" : "bottom", at, height: box.height, top: place, y: down };
			}
		}
		endless ||= !!piece && runs(look);
		if (main && !inMain(own)) { stays = true; stick = null; } // beside, above or over the box
		return { opacity, stays, stick, endless, width, height, glass: /blur/.test(look.backdropFilter), shaped: look.maskImage !== "none" || look.clipPath !== "none" ? [box.width, box.height] : null, fade: /gradient/.test(look.maskImage) && !/url|image/.test(look.maskImage) ? look.maskImage : null, shows: look.display !== "none", clip: onPage(clip), held: onPage(held), hold: onPage(hold) };
	});
}

/**
 * The images between two heights of the page that have not loaded yet, and all videos without a picture for the time
 * before they play, [x, y, width, height] each: Chrome's recording has nothing there.
 */
export function pageBlanks(from, to) {
	const empty = (el) => el instanceof HTMLVideoElement ? !el.poster : !el.complete || !el.naturalWidth;
	const { el: sheet, first = 0 } = globalThis.scrollBox ?? {}, [side, down] = sheet ? [0, sheet.scrollTop - first] : [scrollX, scrollY];
	return [...(sheet ?? document).querySelectorAll("img, video")].filter(empty).map((el) => { const box = el.getBoundingClientRect(); return [box.left + side, box.top + down, box.width, box.height].map(Math.round); })
		.filter(([, y, width, height]) => width > 32 && height > 32 && y < to && y + height > from).slice(0, 60);
}

/**
 * What this video or canvas shows now, laid out as in its own box, as a base64 PNG; null for anything else, one the page
 * may not read, or one without a picture yet.
 */
export function layerStill(width, height) {
	const video = this instanceof HTMLVideoElement, w = video ? this.videoWidth : this.width, h = video ? this.videoHeight : this.height;
	if (!(video ? this.readyState >= 2 : this instanceof HTMLCanvasElement) || !w || !h) return null;
	const sheet = document.createElement("canvas"), fit = getComputedStyle(this).objectFit, scale = fit === "fill" ? null : (fit === "cover" ? Math.max : Math.min)(width / w, height / h);
	const [wide, high] = scale ? [w * scale, h * scale] : [width, height];
	Object.assign(sheet, { width, height });
	try {
		const g = sheet.getContext("2d");
		g.drawImage(this, (width - wide) / 2, (height - high) / 2, wide, high);
		return g.getImageData(width >> 1, height >> 1, 1, 1).data[3] ? sheet.toDataURL().split(",")[1] : null; // (nothing decoded yet)
	}
	catch { return null; }
}
