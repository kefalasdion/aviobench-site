// The pictures of a post. The graph (/b/<post>/picture.png) is what the "Share" button hands
// over: everything the graph on the post shows, in one tall picture. The card
// (/b/<post>/card.png) is the small wide preview a social network shows by itself when
// somebody pastes the link of a post. Both are drawn from the results at the moment they
// are asked for, so they are never older than the post.

import { initWasm, Resvg } from "@resvg/resvg-wasm";
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import boldFont from "../public/fonts/b612-latin-700-normal.woff2";
import regularFont from "../public/fonts/b612-latin-400-normal.woff2";
import monoFont from "../public/fonts/b612-mono-latin-400-normal.woff2";
import { type Benchmark, type ExtraValues, FEED_RESULTS, type Score } from "./db";
import { dotGraph, NUMBERED_DOTS, SCORE_SCALE, scaleFor } from "./dots";
import { type Html, html } from "./html";
import { cardLabel, kicker, MARK_SHAPES, plural, regNo } from "./labels";
import { BOLD, MONO, REGULAR } from "./letter-widths";
import { type ExtraNumber, formatResult, fullBar, MEASURES, nameWithUnit, plainNumber, withUnit } from "./measures";

/** Raise this when the look of the pictures changes, so that browsers fetch the new ones. */
const DESIGN = 1;

/** The graph: as wide as social networks show a picture, and as tall as its results need. */
const GRAPH_WIDTH = 1080;
const GRAPH_ROWS = 20;
const SIDE = 50;
/** The preview card of a link: the one shape all networks take. */
const CARD_WIDTH = 1200;
const CARD_HEIGHT = 630;
const CARD_ROWS = 5;
/** The dark strip with the logo. */
const FOOT = 72;

/** The category colours, as in public/styles.css (hue-0 to hue-7). */
const HUES = ["#55d6ea", "#63e08c", "#ffb938", "#f58be0", "#ff7d45", "#8db2ff", "#c9e552", "#bda4ff"];
const TEXT = "#eef2f3";
const DIM = "#a9b5ba";
const LINE = "#2f3a40";
const TRACK = "#1c2429";
const SIGNAL = "#ff6a2b";
const MONO_SPACING = 1.6;

interface Result {
	model: string;
	setting: string;
	score: number;
	extras: ExtraValues;
}

// ---------- Text ----------

/** Text with only the letters the font has. An accent it lacks is dropped from its letter, not the letter with it. */
function drawable(text: string): string {
	let out = "";
	for (const letter of text) {
		if (Object.hasOwn(REGULAR, letter)) out += letter;
		else if (/\s/.test(letter)) out += " ";
		else for (const part of letter.normalize("NFKD")) if (Object.hasOwn(REGULAR, part)) out += part;
	}
	return out.replace(/ {2,}/g, " ").trim();
}

function widthOf(text: string, size: number, font: Record<string, number>, spacing = 0): number {
	let width = 0;
	for (const letter of text) width += ((font[letter] ?? 600) * size) / 1000 + spacing;
	return width;
}

/** Cuts text that is too long and ends it with "…". */
function shorten(text: string, room: number, size: number, font: Record<string, number>, spacing = 0): string {
	if (widthOf(text, size, font, spacing) <= room) return text;
	const letters = [...text];
	while (letters.length > 0 && widthOf(`${letters.join("").trimEnd()}…`, size, font, spacing) > room) letters.pop();
	return `${letters.join("").trimEnd()}…`;
}

/** A model's name cut to fit. Its setting stays whole where it can: it is what tells two results of one model apart. */
function shortenName(name: string, room: number, size: number): string {
	const dot = name.lastIndexOf(" · ");
	const setting = dot > 0 ? name.slice(dot) : "";
	const left = room - widthOf(setting, size, REGULAR);
	if (!setting || widthOf(name, size, REGULAR) <= room || left < room / 3) return shorten(name, room, size, REGULAR);
	return shorten(name.slice(0, dot), left, size, REGULAR) + setting;
}

/** Breaks text into lines. A single word longer than a line is left as it is, for `shorten` to cut. */
function breakLines(text: string, room: number, size: number, font: Record<string, number>): string[] {
	const lines: string[] = [];
	for (const word of text.split(" ")) {
		const last = lines[lines.length - 1];
		const longer = last === undefined ? word : `${last} ${word}`;
		if (last === undefined || widthOf(longer, size, font) > room) lines.push(word);
		else lines[lines.length - 1] = longer;
	}
	return lines;
}

/** At most `most` lines; whatever does not fit is cut from the last one. */
function fitLines(text: string, room: number, size: number, font: Record<string, number>, most: number): string[] {
	const lines = breakLines(text, room, size, font);
	const kept = lines.length > most ? [...lines.slice(0, most - 1), lines.slice(most - 1).join(" ")] : lines;
	return kept.map((line) => shorten(line, room, size, font));
}

/** The largest of the sizes at which the name of a benchmark fits on two lines, or else three small lines. */
function fitTitle(name: string, room: number, sizes: number[]): { size: number; lines: string[] } {
	for (const size of sizes) {
		const lines = breakLines(name, room, size, BOLD);
		if (lines.length <= 2 && lines.every((line) => widthOf(line, size, BOLD) <= room)) return { size, lines };
	}
	return { size: 35, lines: fitLines(name, room, 35, BOLD, 3) };
}

// ---------- The pieces ----------

function hueOf(b: Benchmark): string {
	return HUES[((Math.trunc(b.hue) % 8) + 8) % 8] ?? TEXT;
}

/** One line of text. */
function write(x: number, y: number, size: number, fill: string, text: string, look: { bold?: boolean; mono?: boolean; end?: boolean } = {}): Html {
	return html`<text x="${x}" y="${Math.round(y)}" font-size="${size}" fill="${fill}"${look.bold ? html` font-weight="700"` : null}${
		look.mono ? html` font-family="B612 Mono" letter-spacing="${MONO_SPACING}"` : null
	}${look.end ? html` text-anchor="end"` : null}>${text}</text>`;
}

function box(x: number, y: number, width: number, height: number, fill: string, opacity = 1): Html {
	return html`<rect x="${x}" y="${Math.round(y)}" width="${Math.round(width)}" height="${Math.round(height)}" fill="${fill}"${opacity < 1 ? html` opacity="${opacity}"` : null} />`;
}

/** A bar with its track. Anything above zero stays visible. */
function bar(x: number, y: number, width: number, height: number, part: number, hue: string, first: boolean): Html {
	const length = part > 0 ? Math.max(6, Math.min(width, width * part)) : 0;
	return html`${box(x, y, width, height, TRACK)}${box(x, y, length, height, hue, first ? 1 : 0.55)}`;
}

/** The dark display everything stands on, with the logo and the address at its foot. */
function display(b: Benchmark, width: number, height: number, side: number, parts: Html[]): string {
	return html`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="B612">
<defs>
<radialGradient id="glow" gradientUnits="userSpaceOnUse" cx="${width}" cy="0" r="${Math.round(width * 0.8)}"><stop offset="0" stop-color="${hueOf(b)}" stop-opacity="0.26" /><stop offset="0.75" stop-color="${hueOf(b)}" stop-opacity="0" /></radialGradient>
<pattern id="grid" width="30" height="30" patternUnits="userSpaceOnUse"><path d="M0 0.5H30M0.5 0V30" stroke="#fff" stroke-opacity="0.04" /></pattern>
</defs>
${["#11161a", "url(#grid)", "url(#glow)"].map((fill) => box(0, 0, width, height, fill))}
${parts}
${box(0, height - FOOT, width, FOOT, "#0b0f12")}
${box(0, height - 8, width, 8, SIGNAL)}
<g transform="translate(${side - 8} ${height - 64}) scale(0.75)">
<g fill="${TEXT}">${MARK_SHAPES.ink}</g>
<g fill="${SIGNAL}">${MARK_SHAPES.signal}</g>
</g>
<text x="${side + 50}" y="${height - 30}" font-size="29" fill="${TEXT}">Avio<tspan font-weight="700">Bench</tspan></text>
${write(width - side, height - 31, 23, SIGNAL, "aviobench.com", { bold: true, end: true })}
</svg>`.value;
}

/** The line above the name, the name, and the best result at the right. Gives back how far down they reach. */
function heading(b: Benchmark, best: Result | undefined, width: number, side: number, sizes: number[], parts: Html[]): number {
	const right = width - side;
	const hue = hueOf(b);
	let room = right - side;
	let bottom = 0;
	const above = kicker(b, regNo(b.id)).toUpperCase();
	parts.push(write(side, 72, 21, hue, shorten(drawable(above), room, 21, MONO, MONO_SPACING), { mono: true }));
	if (best) {
		const figure = drawable(formatResult(best.score, b));
		const size = Math.max(34, Math.min(96, Math.floor((96 * 280) / widthOf(figure, 96, BOLD))));
		const text = shorten(figure, 380, size, BOLD);
		const y = 102 + size * 0.68;
		room -= Math.max(widthOf(text, size, BOLD), 170) + 44;
		bottom = y + 36;
		parts.push(write(right, y, size, hue, text, { bold: true, end: true }));
		parts.push(write(right, bottom, 20, DIM, b.measure === "score" ? "BEST SCORE" : "BEST RESULT", { mono: true, end: true }));
	}
	const title = fitTitle(drawable(b.name) || regNo(b.id), room, sizes);
	let y = 82;
	for (const line of title.lines) {
		y += Math.round(title.size * 1.14);
		parts.push(write(side, y, title.size, TEXT, line, { bold: true }));
	}
	return Math.max(y + 8, bottom);
}

/** Lines of text under each other. Gives back how far down they reach. */
function paragraph(text: string, x: number, y: number, room: number, size: number, fill: string, most: number, parts: Html[]): number {
	let bottom = y;
	for (const line of fitLines(drawable(text), room, size, REGULAR, most)) {
		bottom += Math.round(size * 1.35);
		parts.push(write(x, bottom, size, fill, line));
	}
	return bottom;
}

// ---------- The graph, for sharing ----------

/** The dots of a dot graph, with its scales. Gives back how far down it reaches. */
function dots(b: Benchmark, graph: NonNullable<ReturnType<typeof dotGraph>>, y: number, parts: Html[]): number {
	const hue = hueOf(b);
	const [left, right, top, bottom] = [SIDE + 70, GRAPH_WIDTH - SIDE - 14, y + 52, y + 470];
	const across = scaleFor(graph.points.map((point) => point.x));
	const up = b.measure === "score" ? SCORE_SCALE : scaleFor(graph.points.map((point) => point.value));
	const xAt = (at: number) => Math.round(left + ((right - left) * at) / 100);
	const yAt = (at: number) => Math.round(bottom - ((bottom - top) * at) / 100);
	parts.push(write(SIDE, y + 22, 20, DIM, shorten(drawable(nameWithUnit(MEASURES[b.measure].name, b.unit)), 700, 20, REGULAR)));
	parts.push(box(left, top, right - left, bottom - top, TRACK));
	for (const tick of up.ticks) {
		if (tick.at > 0) parts.push(box(left, yAt(tick.at), right - left, 1, LINE));
		parts.push(write(left - 12, yAt(tick.at) + 7, 20, DIM, tick.label, { end: true }));
	}
	for (const tick of across.ticks) {
		if (tick.at > 0) parts.push(box(xAt(tick.at), top, 1, bottom - top, LINE));
		parts.push(html`<text x="${xAt(tick.at)}" y="${bottom + 28}" font-size="20" fill="${DIM}" text-anchor="middle">${tick.label}</text>`);
	}
	parts.push(write(right, bottom + 58, 20, DIM, shorten(drawable(nameWithUnit(graph.bottom.name, graph.bottom.unit)), 700, 20, REGULAR), { end: true }));
	// Drawn worst first, so where dots overlap the better result is on top.
	for (const point of [...graph.points].reverse()) {
		const [x, middle] = [xAt(across.place(point.x)), yAt(up.place(point.value))];
		const numbered = point.rank <= NUMBERED_DOTS;
		const fill = point.rank === 1 ? hue : TEXT;
		parts.push(html`<circle cx="${x}" cy="${middle}" r="${numbered ? 17 : 8}" fill="${fill}" stroke="#11161a" stroke-width="2" />`);
		if (numbered) {
			parts.push(html`<text x="${x}" y="${middle + 7}" font-size="19" font-weight="700" fill="#11161a" text-anchor="middle">${point.rank}</text>`);
		}
	}
	return bottom + 66;
}

/**
 * The whole graph of a post as an SVG, tall enough for all of it: what is tested and how,
 * every result (up to twenty) with its bar, and the extra numbers beside them in columns.
 */
export function graphSvg(b: Benchmark, scores: Score[]): string {
	const parts: Html[] = [];
	const hue = hueOf(b);
	const right = GRAPH_WIDTH - SIDE;
	const shown = scores.slice(0, GRAPH_ROWS);
	let y = heading(b, shown[0], GRAPH_WIDTH, SIDE, [52, 46, 40], parts);

	y = paragraph(b.summary, SIDE, y + 8, right - SIDE, 25, TEXT, 4, parts);
	// How it was run decides what the numbers mean (with or without the regulation, say), so it stands above them.
	if (b.method) {
		const from = y + 24;
		y = paragraph(`How it was run: ${b.method}`, SIDE + 20, y + 18, right - SIDE - 20, 23, DIM, 4, parts);
		parts.push(box(SIDE, from, 5, y - from + 6, hue));
	}
	const graph = dotGraph(b, shown);
	if (graph) y = dots(b, graph, y + 26, parts);

	// The names of the extra numbers stand once, above their columns.
	const column = [0, 180, 165, 146, 130][b.extras.length] ?? 0;
	const main = right - column * b.extras.length;
	const heads = b.extras.map((extra) => fitLines(drawable(extra.name), column - 14, 18, REGULAR, 4));
	const headLines = Math.max(0, ...heads.map((lines) => lines.length));
	y += 24;
	heads.forEach((lines, index) => {
		lines.forEach((line, n) => {
			parts.push(write(main + column * (index + 1), y + 22 * (headLines - lines.length + n + 1), 18, DIM, line, { end: true }));
		});
	});
	y += 22 * headLines + (headLines > 0 ? 6 : 0);

	const extraText = (result: Score, { slot, unit }: ExtraNumber) => {
		const number = result.extras[slot];
		return number === undefined ? "–" : drawable(withUnit(plainNumber(number), unit));
	};
	// One size for all of them, small enough for the longest.
	const longest = Math.max(1, ...shown.flatMap((result) => b.extras.map((extra) => widthOf(extraText(result, extra), 23, BOLD))));
	const extraSize = Math.max(15, Math.min(23, Math.floor((23 * (column - 14)) / longest)));

	const full = fullBar(shown.map((result) => result.high ?? result.score), b);
	const best = shown[0] ? formatResult(shown[0].score, b) : "";
	const names = SIDE + 44;
	shown.forEach((result, index) => {
		const text = formatResult(result.score, b);
		const first = text === best;
		const value = shorten(drawable(text), (main - names) / 2, 30, BOLD);
		const room = main - names - widthOf(value, 30, BOLD) - 18;
		// The setting tells two results of one model apart, so a long name makes room for it.
		const setting = result.setting ? shorten(drawable(result.setting), room / 2, 21, REGULAR) : "";
		const model = shorten(drawable(result.model), setting ? room - widthOf(setting, 21, REGULAR) - 12 : room, 26, BOLD);
		parts.push(box(SIDE, y, right - SIDE, 1, LINE));
		parts.push(write(SIDE, y + 35, 20, first ? hue : DIM, String(index + 1), { mono: true }));
		parts.push(write(names, y + 35, 26, TEXT, model, { bold: true }));
		if (setting) parts.push(write(names + Math.ceil(widthOf(model, 26, BOLD)) + 12, y + 35, 21, DIM, setting));
		parts.push(write(main, y + 36, 30, first ? hue : TEXT, value, { bold: true, end: true }));
		parts.push(bar(names, y + 47, main - names, 13, full > 0 ? result.score / full : 0, hue, first));
		if (result.low !== null && result.high !== null && result.high > result.low && full > 0) {
			// The lowest and the highest of several runs, as two thin marks.
			for (const end of [result.low, result.high]) parts.push(box(names + ((main - names) * end) / full - 1, y + 44, 2, 19, TEXT));
		}
		b.extras.forEach((extra, place) => {
			const said = shorten(extraText(result, extra), column - 8, extraSize, BOLD);
			parts.push(write(main + column * (place + 1), y + 44, extraSize, TEXT, said, { bold: true, end: true }));
		});
		y += 72;
	});

	const left = scores.length - shown.length;
	const days = scores.flatMap((result) => result.run_date ?? []).sort();
	const [firstDay, lastDay] = [days[0], days[days.length - 1]];
	const facts = [
		shown.length === 0 ? "No results posted yet" : left > 0 ? `+ ${plural(left, "more result", "more results")}` : "",
		b.task_count ? plural(b.task_count, "task", "tasks") : "",
		firstDay ? `tested ${firstDay}${lastDay !== firstDay ? ` to ${lastDay}` : ""}` : "",
		`posted by @${b.login}`,
	].filter(Boolean);
	parts.push(box(SIDE, y, right - SIDE, 1, LINE));
	if (b.timing) y = paragraph(`What was timed: ${b.timing}`, SIDE, y + 8, right - SIDE, 20, DIM, 2, parts);
	y = paragraph(facts.join(" · "), SIDE, y + 8, right - SIDE, 20, DIM, 1, parts);
	return display(b, GRAPH_WIDTH, Math.max(810, y + 24 + FOOT), SIDE, parts);
}

// ---------- The preview card of a link ----------

/** "+ 6 more results, 3 of them also 100": nobody who shares first place is left out without a word. */
function moreResults(b: Benchmark, top: Result[], shown: Result[], count: number): string {
	const hidden = count - shown.length;
	if (hidden <= 0) return "";
	const best = top[0] ? formatResult(top[0].score, b) : "";
	const level = top.slice(shown.length).filter((result) => formatResult(result.score, b) === best).length;
	const more = `+ ${plural(hidden, "more result", "more results")}`;
	if (level === 0) return more;
	return hidden === 1 ? `${more}, also ${best}` : `${more}, ${level} of them also ${best}`;
}

/**
 * The card a social network shows by itself under a pasted link. Networks cut it to this
 * wide shape, so there is room for the best five results and how the test was run.
 */
export function cardSvg(b: Benchmark, scores: Score[]): string {
	const parts: Html[] = [];
	const hue = hueOf(b);
	const side = 64;
	const right = CARD_WIDTH - side;
	const shown = scores.slice(0, CARD_ROWS);
	const y = paragraph(b.method || b.summary, side, heading(b, shown[0], CARD_WIDTH, side, [46, 40], parts), right - side, 23, DIM, 2, parts);

	const from = y + 18;
	const step = Math.min(58, (500 - from) / Math.max(1, shown.length));
	const size = Math.min(28, Math.round(step * 0.64));
	const thick = Math.round(step * 0.54);
	const values = shown.map((result) => drawable(formatResult(result.score, b)));
	const valueRoom = Math.min(380, Math.max(70, ...values.map((value) => widthOf(value, size, BOLD))));
	const names = shown.map((result) => drawable(cardLabel(result, shown)));
	const nameRoom = Math.min(420, Math.max(180, ...names.map((name) => widthOf(name, size, REGULAR))));
	const barFrom = side + Math.ceil(nameRoom) + 28;
	const barRoom = right - Math.ceil(valueRoom) - 24 - barFrom;
	const full = fullBar(shown.map((result) => result.score), b);
	shown.forEach((result, index) => {
		const middle = Math.round(from + step * (index + 0.5));
		const baseline = middle + size * 0.35;
		// Results that share first place look the same.
		const first = values[index] === values[0];
		parts.push(write(side, baseline, size, TEXT, shortenName(names[index] ?? "", nameRoom + 2, size)));
		parts.push(bar(barFrom, middle - thick / 2, barRoom, thick, full > 0 ? result.score / full : 0, hue, first));
		parts.push(write(right, baseline, size, first ? hue : TEXT, shorten(values[index] ?? "", valueRoom + 2, size, BOLD), { bold: true, end: true }));
	});

	const facts = [
		shown.length > 0 ? moreResults(b, scores, shown, scores.length) : "No results posted yet",
		b.task_count ? plural(b.task_count, "task", "tasks") : "",
		`posted by @${b.login}`,
	].filter(Boolean);
	paragraph(facts.join(" · "), side, 503, right - side, 22, DIM, 1, parts);
	return display(b, CARD_WIDTH, CARD_HEIGHT, side, parts);
}

/** What the pictures show, in words, for people who cannot see them. */
export function pictureAlt(b: Benchmark, results: Result[]): string {
	const shown = results.slice(0, CARD_ROWS);
	const list = shown.map((result) => `${cardLabel(result, shown)} ${formatResult(result.score, b)}`).join(", ");
	return `${b.name}. ${list ? `Best results: ${list}.` : "No results yet."}`;
}

/**
 * The address of a post's picture. It ends with a fingerprint of the post, so when a result
 * changes the address does too, and no browser shows an old copy. The feed knows only the
 * best few results, so the fingerprint is taken from those and is the same everywhere.
 */
export function pictureAddress(b: Benchmark, results: Result[], count: number, which: "picture" | "card" = "picture"): string {
	const top = results.slice(0, FEED_RESULTS).map(({ model, setting, score, extras }) => [model, setting, score, extras]);
	return `/b/${b.slug}/${which}.png?v=${fingerprint(JSON.stringify([DESIGN, b, top, count], onlyPost))}`;
}

/** Leaves the best results out of the post itself: in the feed they come with it, on its own page they do not. */
function onlyPost(key: string, value: unknown): unknown {
	return key === "top" || key === "score_count" ? undefined : value;
}

/** A short fingerprint of a text (FNV-1a, twice with different starts). Not a secret, only a name. */
export function fingerprint(text: string): string {
	let a = 0x811c9dc5;
	let b = 0x9747b28c;
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		a = Math.imul(a ^ code, 0x01000193);
		b = Math.imul(b ^ code, 0x01000193);
	}
	return [a, b].map((part) => (part >>> 0).toString(16).padStart(8, "0")).join("");
}

let ready: Promise<void> | undefined;

/** Turns the SVG into a PNG, the one kind of picture every social network takes. */
export async function drawPicture(svg: string): Promise<Uint8Array> {
	ready ??= initWasm(resvgWasm);
	await ready;
	const drawing = new Resvg(svg, {
		font: {
			fontBuffers: [regularFont, boldFont, monoFont].map((font) => new Uint8Array(font)),
			defaultFontFamily: "B612",
		},
	});
	try {
		const image = drawing.render();
		try {
			return image.asPng();
		} finally {
			image.free();
		}
	} finally {
		drawing.free();
	}
}
