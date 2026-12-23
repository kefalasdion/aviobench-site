// A tiny HTML template helper. Every interpolated value is escaped unless it is
// already an Html object, so user text can never become markup by accident.

export class Html {
	constructor(readonly value: string) {}
	toString(): string {
		return this.value;
	}
}

export type Part = Html | string | number | null | undefined | false | Part[];

const ESCAPES: Record<string, string> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};

export function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

function render(part: Part): string {
	if (part === null || part === undefined || part === false) return "";
	if (part instanceof Html) return part.value;
	if (Array.isArray(part)) return part.map(render).join("");
	return escapeHtml(String(part));
}

export function html(strings: TemplateStringsArray, ...parts: Part[]): Html {
	let out = strings[0] ?? "";
	for (let i = 0; i < parts.length; i++) {
		out += render(parts[i]) + (strings[i + 1] ?? "");
	}
	return new Html(out);
}
