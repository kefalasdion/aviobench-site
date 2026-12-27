// The emails the site sends. Mail programs ignore stylesheets and most layout,
// so these use tables and inline styles, in the colours of public/styles.css.

import { asset } from "./assets";
import type { Benchmark } from "./db";
import { html, type Html, type Part } from "./html";
import { barLength, formatResult, fullBar } from "./measures";
import { modelLabel, regNo } from "./labels";

export interface EmailText {
	subject: string;
	html: string;
	text: string;
}

export interface Result {
	model: string;
	setting: string;
	score: number;
}

/** How many results an email shows. The rest are on the post. */
const SHOWN_RESULTS = 5;

const FONT = "font-family:Verdana,'Segoe UI',Arial,sans-serif";
const SMALL = "font-family:Menlo,Consolas,'Courier New',monospace;font-size:12px;letter-spacing:1px;text-transform:uppercase";

function button(href: string, label: string): Html {
	return html`<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="background:#d4410b;border:2px solid #15181b"><a href="${href}" style="${FONT};display:inline-block;padding:12px 22px;font-size:16px;font-weight:bold;color:#ffffff;text-decoration:none">${label}</a></td>
</tr></table>`;
}

/** The frame every email shares: the logo, the message, and who it is from. */
function frame(origin: string, preheader: string, body: Html, footer: Part): string {
	return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>AvioBench</title>
</head>
<body style="margin:0;padding:0;background:#f5f3ec">
<div style="display:none;max-height:0;overflow:hidden">${preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f5f3ec"><tr><td align="center" style="padding:28px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:580px">
<tr><td style="padding:0 0 18px">
<a href="${origin}/" style="text-decoration:none;color:#15181b"><img src="${origin}${asset("/icon-192.png")}" width="38" height="38" alt="" style="vertical-align:middle;border:0"><span style="${FONT};font-size:20px;color:#15181b;padding-left:10px;vertical-align:middle">Avio<b>Bench</b></span></a>
</td></tr>
<tr><td style="${FONT};font-size:16px;line-height:1.55;color:#15181b;background:#fcfbf7;border:2px solid #15181b;padding:26px 24px 28px">
${body}
</td></tr>
<tr><td style="${FONT};font-size:13px;line-height:1.6;color:#4a5156;padding:20px 2px 0">
${footer}
</td></tr>
</table>
</td></tr></table>
</body>
</html>`.value;
}

function signature(contact: string): Html {
	return html`<p style="margin:0"><b>AvioBench</b> · Benchmarks for AI in aviation<br>An independent project maintained by the community. Questions: <a href="mailto:${contact}" style="color:#b03405">${contact}</a></p>`;
}

const SIGNATURE_TEXT = (contact: string) =>
	`AvioBench: benchmarks for AI in aviation\nAn independent project maintained by the community. Questions: ${contact}`;

/** The first email: nothing else is sent until its button has been pressed. */
export function confirmEmail(origin: string, link: string, contact: string): EmailText {
	const ignore = "If you did not ask for this, ignore this email. You will not hear from us again, and your address is deleted within a week.";
	return {
		subject: "Confirm your email updates from AvioBench",
		html: frame(
			origin,
			"One press and you will hear about new aviation AI benchmarks.",
			html`<h1 style="margin:0 0 14px;font-size:24px;line-height:1.25">Is this your address?</h1>
<p style="margin:0 0 22px">Someone, hopefully you, asked AvioBench to send updates here: an email when a benchmark is posted, and when one gets new results.</p>
${button(link, "Yes, send me updates")}
<p style="margin:22px 0 0;font-size:14px;color:#4a5156">${ignore}</p>`,
			signature(contact),
		),
		text: `Is this your address?

Someone, hopefully you, asked AvioBench to send updates here: an email when a benchmark is posted, and when one gets new results.

To confirm, open this link:
${link}

${ignore}

--
${SIGNATURE_TEXT(contact)}
`,
	};
}

/** One result as a bar, drawn with table cells. */
function bar(result: Result, benchmark: Benchmark, full: number): Html {
	const width = Math.max(1, barLength(result.score, full));
	return html`<tr>
<td style="${FONT};font-size:14px;color:#eef2f3;padding:7px 10px 0 0;word-break:break-word">${modelLabel(result)}</td>
<td align="right" style="${FONT};font-size:14px;font-weight:bold;color:#eef2f3;padding:7px 0 0;white-space:nowrap">${formatResult(result.score, benchmark)}</td>
</tr><tr><td colspan="2" style="padding:4px 0 3px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#2f3a40"><tr><td style="font-size:0;line-height:0">
<table role="presentation" width="${width}%" cellpadding="0" cellspacing="0" border="0"><tr><td height="9" style="height:9px;background:#ff6a2b;font-size:0;line-height:0">&nbsp;</td></tr></table>
</td></tr></table>
</td></tr>`;
}

/** Tells a subscriber about a new benchmark, or about new results on one. Results come best first. */
export function updateEmail(
	origin: string,
	kind: "new" | "update",
	benchmark: Benchmark,
	results: Result[],
	unsubscribe: string,
	contact: string,
): EmailText {
	const isNew = kind === "new";
	const link = `${origin}/b/${benchmark.slug}`;
	const author = benchmark.author_name ?? benchmark.login;
	const shown = results.slice(0, SHOWN_RESULTS);
	const full = fullBar(results.map((result) => result.score), benchmark);
	const lower = benchmark.better === "lower" ? "lower is better" : "";
	const rest = results.length - shown.length;
	const more = rest > 0 ? `+ ${rest} more ${rest === 1 ? "result" : "results"} on the post` : "";
	const intro = isNew
		? `${author} (@${benchmark.login}) posted a benchmark in ${benchmark.category_name}.`
		: `${author} (@${benchmark.login}) added ${results.length === 1 ? "a new result" : `${results.length} new results`} to a benchmark in ${benchmark.category_name}.`;
	const listName = isNew ? "Best results" : "New results";
	const action = isNew ? "See the benchmark" : "See all results";
	const why = "You get this email because you asked AvioBench for updates about new and updated benchmarks.";
	return {
		subject: `${isNew ? "New benchmark" : "New results"}: ${benchmark.name}`,
		html: frame(
			origin,
			benchmark.summary,
			html`<p style="margin:0 0 18px">${intro}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#11161a;margin:0 0 20px"><tr><td style="padding:18px 18px 20px">
<p style="margin:0 0 8px;${SMALL};color:#9eabb1">${regNo(benchmark.id)} · ${benchmark.metric}${lower ? ` · ${lower}` : ""}</p>
<h1 style="${FONT};margin:0 0 14px;font-size:22px;line-height:1.25;color:#eef2f3">${benchmark.name}</h1>
<p style="margin:0;${SMALL};color:#ff6a2b">${listName}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${shown.map((result) => bar(result, benchmark, full))}</table>
${more ? html`<p style="${FONT};margin:10px 0 0;font-size:13px;color:#9eabb1">${more}</p>` : null}
</td></tr></table>
<p style="margin:0 0 22px">${benchmark.summary}</p>
${button(link, action)}`,
			html`<p style="margin:0 0 12px">${why} <a href="${unsubscribe}" style="color:#b03405">Unsubscribe</a></p>${signature(contact)}`,
		),
		text: `${intro}

${benchmark.name}
${benchmark.summary}

${listName} (${benchmark.metric}${lower ? `, ${lower}` : ""}):
${shown.map((result) => `- ${modelLabel(result)}: ${formatResult(result.score, benchmark)}`).join("\n")}${more ? `\n${more}` : ""}

${action}: ${link}

--
${why}
Unsubscribe: ${unsubscribe}

${SIGNATURE_TEXT(contact)}
`,
	};
}
