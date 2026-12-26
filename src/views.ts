// The pages. Plain server-rendered HTML. The only scripts in the browser are
// public/feed.js, which loads older posts into the feed as the reader scrolls,
// public/person-check.js, which shows the "are you a person?" check on two forms, and
// public/post-form.js, which repeats the names of extra numbers next to their boxes.
// Every post is drawn as a picture: a dark "display" panel with the results as bars.

import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";
import { agentName, type Connection, IDLE_DAYS } from "./agents";
import { asset } from "./assets";
import type { User } from "./auth";
import type {
	Benchmark,
	Category,
	ExtraValues,
	FeedBatch,
	FeedData,
	ModelCard,
	Moderator,
	Person,
	Post,
	ReportedPost,
	Score,
} from "./db";
import { Html, html, type Part } from "./html";
import {
	barLength,
	EXTRA_SLOTS,
	type ExtraNumber,
	formatResult,
	fullBar,
	type MainResult,
	MEASURE_KINDS,
	MEASURES,
	nameWithUnit,
	plainNumber,
	READY_EXTRAS,
	withUnit,
} from "./measures";
import {
	EMPTY_ROW,
	EMPTY_SCORE,
	FIRST_RESULT_ROWS,
	MAX_RESULT_ROWS,
	NO_RESULTS,
	type BenchmarkInput,
	type Errors,
	type FirstResults,
	type ResultRow,
	type ScoreInput,
} from "./validate";

const SITE_NAME = "AvioBench";
const SHARE_PICTURE_ALT = "AvioBench: how AI models perform on real aviation work";

export function regNo(id: number): string {
	return `AB-${String(id).padStart(4, "0")}`;
}

export function formatScore(value: number): string {
	return String(Number(value.toFixed(1)));
}

/** Bar length. Widths come from ready-made classes because inline styles are switched off for safety. */
function barWidth(score: number, full = 100): string {
	return `w${barLength(score, full)}`;
}

/** "Model A · high thinking": the model, and what tells this result apart from its others. */
export function modelLabel(result: { model: string; setting: string }): string {
	return result.setting ? `${result.model} · ${result.setting}` : result.model;
}

/** The same for the small cards of the feed, where room is short: the setting only when the model is there twice. */
function cardLabel(result: { model: string; setting: string }, shown: { model: string }[]): string {
	return shown.filter((other) => other.model === result.model).length > 1 ? modelLabel(result) : result.model;
}

const OPTIONAL = html` <span class="opt">optional</span>`;

function hueClass(hue: number): string {
	return `hue-${((Math.trunc(hue) % 8) + 8) % 8}`;
}

/** "today", "3 days ago", "2 weeks ago" and so on. */
export function ago(iso: string, now: Date): string {
	const then = Date.parse(iso);
	if (Number.isNaN(then)) return "";
	const days = Math.floor((now.getTime() - then) / 86_400_000);
	if (days <= 0) return "today";
	if (days === 1) return "yesterday";
	if (days < 14) return `${days} days ago`;
	if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
	if (days < 365) return `${Math.floor(days / 30)} months ago`;
	return iso.slice(0, 10);
}

function plural(n: number, one: string, many: string): string {
	return `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
}

function avatar(githubId: number, size: number): Html {
	return html`<img class="avatar" src="/avatar/${githubId}" alt="" width="${size}" height="${size}" loading="lazy" decoding="async">`;
}

function hostOf(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./, "");
	} catch {
		return "link";
	}
}

// The mark is a windsock in a light wind: the airfield's own measuring instrument,
// whose stripes are also the bars of a results chart. Drawn on a 64 x 64 grid by
// brand/marks.py; the same shapes are in public/favicon.svg and brand/.
const MARK = html`<svg class="mark" viewBox="0 0 64 64" width="34" height="34" aria-hidden="true">
	<path class="mark-ink" d="M11.6 59.2V7.1a2.3 2.3 0 0 1 4.6 0V59.2z" />
	<path class="mark-ink" d="M31.97 8.19C34.26 8.62 36.5 9.13 38.66 9.72C40.82 10.31 42.91 10.98 44.93 11.74C46.95 12.49 48.89 13.31 50.75 14.22C52.62 15.12 54.4 16.1 56.1 17.15C57.2 17.51 57.11 20.8 55.88 24.49C54.65 28.18 52.75 30.87 51.65 30.5C50.08 30.46 48.51 30.49 46.93 30.59C45.35 30.69 43.76 30.86 42.15 31.09C40.54 31.32 38.92 31.61 37.27 31.97C35.62 32.32 33.95 32.74 32.26 33.21C34.33 33.19 35.95 27.57 35.87 20.66C35.79 13.75 34.04 8.16 31.97 8.19Z" />
	<path class="mark-signal" fill-rule="evenodd" d="M22.13 6.88C23.06 6.95 23.98 7.04 24.9 7.14C25.81 7.24 26.72 7.36 27.61 7.48C28.51 7.61 29.4 7.74 30.28 7.89C31.16 8.04 32.03 8.2 32.89 8.37C34.93 8.36 36.6 13.88 36.62 20.69C36.63 27.5 34.98 33.02 32.94 33.03C32.3 33.2 31.66 33.38 31.01 33.57C30.36 33.76 29.71 33.96 29.06 34.17C28.4 34.38 27.74 34.6 27.08 34.82C26.41 35.05 25.75 35.28 25.07 35.52C22.7 35.77 20.12 29.55 19.3 21.64C18.49 13.73 19.75 7.12 22.13 6.88ZM22.4 9.56C23.29 9.47 24.55 14.61 25.21 21.03C25.87 27.46 25.69 32.75 24.8 32.84C23.91 32.93 22.65 27.79 21.99 21.37C21.33 14.94 21.51 9.65 22.4 9.56Z" />
	<path class="mark-signal" d="M40.23 10.17C41.03 10.41 41.82 10.66 42.61 10.92C43.39 11.18 44.17 11.45 44.93 11.74C45.69 12.02 46.45 12.31 47.19 12.62C47.93 12.93 48.66 13.24 49.38 13.57C50.8 13.87 51.14 17.94 50.14 22.67C49.15 27.39 47.19 30.98 45.78 30.68C45.18 30.73 44.57 30.79 43.97 30.86C43.37 30.93 42.76 31 42.15 31.09C41.54 31.18 40.93 31.27 40.32 31.38C39.71 31.48 39.09 31.6 38.47 31.72C40.26 31.87 42.1 27.16 42.58 21.21C43.07 15.26 42.01 10.31 40.23 10.17ZM55.41 16.73C56.05 17.11 56.67 17.5 57.28 17.9C57.9 18.29 58.5 18.7 59.09 19.12C59.67 19.54 60.25 19.96 60.82 20.4C61.38 20.83 61.94 21.27 62.48 21.72C63.25 22.1 62.86 24.5 61.6 27.08C60.35 29.66 58.7 31.45 57.92 31.08C57.35 30.98 56.78 30.9 56.2 30.83C55.63 30.76 55.05 30.71 54.48 30.66C53.9 30.61 53.32 30.57 52.75 30.54C52.17 30.52 51.59 30.5 51.01 30.49C52.16 30.85 54.06 28.07 55.28 24.27C56.49 20.47 56.55 17.09 55.41 16.73Z" />
</svg>`;

interface LayoutOptions {
	title: string;
	description?: string;
	path: string;
	origin: string;
	user: User | null;
	/** For moderators: how many reported posts are waiting. */
	openReports?: number;
	body: Html;
	noindex?: boolean;
	/** A script from public/ this page uses, by name. Most pages use none. */
	script?: "feed" | "person-check" | "post-form";
}

export function layout(o: LayoutOptions): Html {
	const fullTitle = o.path === "/" ? o.title : `${o.title} · ${SITE_NAME}`;
	const description =
		o.description ??
		"See how AI models perform on real aviation work. Benchmarks and results posted by the developers who build them.";
	const signinHref = `/signin?next=${encodeURIComponent(o.path)}`;
	const nav = (href: string, label: string) =>
		html`<a href="${href}"${o.path === href ? html` aria-current="page"` : null}>${label}</a>`;
	return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${fullTitle}</title>
<meta name="description" content="${description}">
${o.noindex ? html`<meta name="robots" content="noindex">` : html`<link rel="canonical" href="${o.origin}${o.path}">`}
<meta property="og:site_name" content="${SITE_NAME}">
<meta property="og:title" content="${fullTitle}">
<meta property="og:description" content="${description}">
<meta property="og:type" content="website">
<meta property="og:url" content="${o.origin}${o.path}">
<meta property="og:image" content="${o.origin}${asset("/share.png")}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${SHARE_PICTURE_ALT}">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#f5f3ec">
<link rel="icon" href="${asset("/favicon.ico")}" sizes="32x32">
<link rel="icon" href="${asset("/favicon-48.png")}" type="image/png" sizes="48x48">
<link rel="icon" href="${asset("/favicon.svg")}" type="image/svg+xml">
<link rel="apple-touch-icon" href="${asset("/apple-touch-icon.png")}">
<link rel="manifest" href="/site.webmanifest">
<link rel="preload" href="/fonts/b612-latin-700-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${asset("/styles.css")}">
${o.script ? html`<script src="${asset(`/${o.script}.js`)}" defer></script>` : null}
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="top">
	<div class="wrap top-in">
		<a class="brand" href="/" aria-label="${SITE_NAME} home">${MARK}<span>Avio<b>Bench</b></span></a>
		<nav class="nav" aria-label="Main">
			${nav("/", "Feed")}
			${nav("/models", "Model scores")}
			${nav("/about", "About")}
			${o.user ? nav("/mine", "My benchmarks") : null}
			${
				o.user?.isModerator
					? html`<a href="/moderation"${o.path === "/moderation" ? html` aria-current="page"` : null}>Moderation${
							o.openReports ? html` <span class="count" title="Reported posts waiting">${o.openReports}</span>` : null
						}</a>`
					: null
			}
			${
				o.user
					? html`<span class="who" title="Signed in as @${o.user.login}">${avatar(o.user.github_id, 26)}<span class="sr">Signed in as @${o.user.login}</span></span>
						<form method="post" action="/signout"><button class="linkish" type="submit">Sign out</button></form>`
					: html`<a href="${signinHref}">Sign in</a>`
			}
			<a class="btn btn-small" href="/new">Post a benchmark</a>
		</nav>
	</div>
</header>
<main id="main" class="wrap">
${o.body}
</main>
<footer class="foot">
	<div class="wrap foot-in">
		<p><b>${SITE_NAME}</b> is an independent project maintained by the community. It is not owned by any company or organisation.</p>
		<p><a href="/connect">Connect your agent</a> · <a href="/subscribe">Get email updates</a> · <a href="/about">About and rules</a> · <a href="/about#privacy">Privacy</a> · <a href="/about#contact">Contact</a></p>
	</div>
</footer>
</body>
</html>`;
}

// ---------- Shared pieces ----------

function tag(slug: string, name: string, hue: number): Html {
	return html`<a class="tag ${hueClass(hue)}" href="/?category=${slug}"><i></i>${name}</a>`;
}

function byline(b: Benchmark, now: Date): Html {
	return html`<header class="post-head">
		${avatar(b.github_id, 44)}
		<p class="post-who">
			<b>${b.author_name ?? b.login}</b>
			<span><a href="https://github.com/${b.login}" rel="nofollow noopener" target="_blank">@${b.login}</a> · ${ago(b.created_at, now)}</span>
		</p>
		${tag(b.category_slug, b.category_name, b.hue)}
	</header>`;
}

function bar(name: string, value: number, main: MainResult, full: number): Html {
	return html`<span class="bar">
		<span class="bar-name">${name}</span>
		<span class="bar-track"><span class="bar-fill ${barWidth(value, full)}"></span></span>
		<span class="bar-val">${formatResult(value, main)}</span>
	</span>`;
}

/** Numbers with a unit need more room beside their bars than a score does. */
function wide(name: string, main: MainResult): string {
	return main.measure === "score" ? name : `${name} ${name}-wide`;
}

/** The small line above a post's name. Where the shortest bar wins, it says so. */
function kicker(b: Benchmark, number: string): string {
	return [number, b.metric, b.better === "lower" ? "lower is better" : ""].filter(Boolean).join(" · ");
}

/** The best result in large figures. A long number is set smaller, so it does not push the name aside. */
function bestResult(value: number, b: Benchmark): Html {
	const text = formatResult(value, b);
	return html`<span class="poster-best${text.length > 5 ? " poster-best-long" : ""}"><b>${text}</b><span>${b.measure === "score" ? "Best score" : "Best result"}</span></span>`;
}

// ---------- Dot graph ----------

/** How many dots carry their place number. Results further down are drawn as small plain dots. */
const NUMBERED_DOTS = 12;

/** Where a number sits along a side of a dot graph (0 to 100), and the numbers printed there. */
export interface Scale {
	place(value: number): number;
	ticks: { at: number; label: string }[];
}

function axisNumber(value: number): string {
	const short = (n: number) => String(Number(n.toPrecision(3)));
	if (value >= 1_000_000) return `${short(value / 1_000_000)}M`;
	if (value >= 10_000) return `${short(value / 1000)}k`;
	return short(value);
}

/** The nearest round number (1, 2 or 5 times a power of ten) at or below, or at or above, a value. */
function roundNumber(value: number, direction: "down" | "up"): number {
	const base = 10 ** Math.floor(Math.log10(value));
	const times = value / base;
	if (direction === "down") return ([5, 2, 1].find((n) => n <= times * (1 + 1e-9)) ?? 1) * base;
	return ([1, 2, 5, 10].find((n) => n >= times * (1 - 1e-9)) ?? 10) * base;
}

/** Numbers printed along the bottom are kept at least this far apart, in hundredths of the width. */
const TICK_GAP = 15;

/**
 * Chooses the scale along the bottom from the numbers themselves. Numbers that
 * span a wide range (0.03 next to 1.45) are spread out by their size, each
 * step ten times the one before, or the small ones would all sit in a corner;
 * otherwise the scale runs evenly from zero to a round number above the largest.
 */
export function scaleFor(values: number[]): Scale {
	const max = Math.max(0, ...values);
	const min = values.length > 0 ? Math.min(...values) : 0;
	if (values.length > 1 && min > 0 && max / min >= 20) {
		const low = roundNumber(min, "down");
		const high = roundNumber(max, "up");
		const from = Math.log10(low);
		const span = Math.log10(high) - from;
		const place = (value: number) => ((Math.log10(value) - from) / span) * 100;
		const ticks: Scale["ticks"] = [{ at: 0, label: axisNumber(low) }];
		for (let power = Math.floor(from) + 1; 10 ** power < high; power++) {
			const at = place(10 ** power);
			const last = ticks[ticks.length - 1]?.at ?? 0;
			if (at - last >= TICK_GAP && 100 - at >= TICK_GAP) ticks.push({ at, label: axisNumber(10 ** power) });
		}
		ticks.push({ at: 100, label: axisNumber(high) });
		return { place, ticks };
	}
	const rough = (max || 1) / 4;
	const unit = 10 ** Math.floor(Math.log10(rough));
	const step = [1, 2, 2.5, 5, 10].map((times) => times * unit).find((size) => size >= rough * (1 - 1e-9)) ?? 10 * unit;
	return {
		place: (value) => (value / (step * 4)) * 100,
		ticks: [0, 1, 2, 3, 4].map((n) => ({ at: n * 25, label: axisNumber(step * n) })),
	};
}

/** A whole number from 0 to 100, for the classes that place things across and up the graph. */
function percent(value: number): number {
	return Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 0;
}

/** A result on a dot graph: its main result, the number along the bottom, and its place among the post's results. */
interface Point {
	value: number;
	x: number;
	rank: number;
}

/** The results that can be drawn as dots: those with a number for the bottom. `rank` counts every result, best first. */
function pointsOf(results: { score: number; extras: ExtraValues }[], bottom: ExtraNumber): Point[] {
	const points: Point[] = [];
	results.forEach((result, index) => {
		const x = result.extras[bottom.slot];
		if (x !== undefined) points.push({ value: result.score, x, rank: index + 1 });
	});
	return points;
}

/** What a post's dot graph is drawn from, or null when it shows bars. */
function dotGraph(b: Benchmark, results: { score: number; extras: ExtraValues }[]): { points: Point[]; bottom: ExtraNumber } | null {
	const bottom = b.chart === "dots" ? b.extras[0] : undefined;
	if (!bottom) return null;
	const points = pointsOf(results, bottom);
	// A dot graph needs at least one result with a number for the bottom; otherwise the bars are shown.
	return points.length > 0 ? { points, bottom } : null;
}

const SCORE_SCALE: Scale = {
	place: (value) => value,
	ticks: [0, 25, 50, 75, 100].map((n) => ({ at: n, label: String(n) })),
};

const SCORE: MainResult = { measure: "score", unit: "", better: "higher" };

/**
 * The dot graph: each result is a dot, higher up for a larger main result and
 * further right for more of the number along the bottom. Dots carry the place
 * number that the list of results beside the graph shows.
 */
function plot(points: Point[], bottom: { name: string; unit: string }, main: MainResult, size: "card" | "full"): Html {
	const across = scaleFor(points.map((point) => point.x));
	const up = main.measure === "score" ? SCORE_SCALE : scaleFor(points.map((point) => point.value));
	const upName = nameWithUnit(MEASURES[main.measure].name, main.unit);
	const acrossName = nameWithUnit(bottom.name, bottom.unit);
	// Drawn worst first, so where dots overlap the better result is on top.
	const dots = [...points].reverse();
	return html`<span class="${wide("plot", main)}${size === "full" ? " plot-full" : ""}" role="img" aria-label="Dot graph of ${plural(points.length, "result", "results")}: ${upName} up the side, ${acrossName} along the bottom.">
		<span class="plot-yname" aria-hidden="true">${upName} ↑${main.better === "lower" ? " lower is better" : null}</span>
		<span class="plot-y" aria-hidden="true">${up.ticks.map((tick) => html`<span class="py${percent(tick.at)}">${tick.label}</span>`)}</span>
		<span class="plot-area" aria-hidden="true">
			${up.ticks.filter((tick) => tick.at > 0).map((tick) => html`<span class="plot-h py${percent(tick.at)}"></span>`)}
			${across.ticks.filter((tick) => tick.at > 0).map((tick) => html`<span class="plot-v px${percent(tick.at)}"></span>`)}
			${dots.map(
				(point) =>
					html`<span class="dot${point.rank === 1 ? " dot-best" : ""}${point.rank > NUMBERED_DOTS ? " dot-small" : ""} px${percent(across.place(point.x))} py${percent(up.place(point.value))}">${point.rank <= NUMBERED_DOTS ? point.rank : null}</span>`,
			)}
		</span>
		<span class="plot-x" aria-hidden="true">${across.ticks.map((tick) => html`<span class="px${percent(tick.at)}">${tick.label}</span>`)}</span>
		<span class="plot-xname" aria-hidden="true">${acrossName} →</span>
	</span>`;
}

// ---------- Feed ----------

function postCard(post: Post, now: Date, ownerActions: Html | null, viewerId: number | null): Html {
	const best = post.top[0];
	const graph = dotGraph(post, post.top);
	const shown = post.top.slice(0, 3);
	const extra = post.score_count - shown.length;
	const full = fullBar(post.top.map((s) => s.score), post);
	const facts: string[] = [];
	if (post.task_count) facts.push(plural(post.task_count, "task", "tasks"));
	facts.push(post.score_count > 0 ? plural(post.score_count, "result", "results") : "No results yet");
	return html`<article class="post ${hueClass(post.hue)}">
	${byline(post, now)}
	<a class="poster" href="/b/${post.slug}" aria-label="${post.name}: open the post">
		<span class="poster-top">
			<span class="poster-title-block">
				<span class="kicker">${kicker(post, regNo(post.id))}</span>
				<span class="poster-title">${post.name}</span>
			</span>
			${best ? bestResult(best.score, post) : null}
		</span>
		${
			graph
				? html`${plot(graph.points, graph.bottom, post, "card")}
					<span class="legend">${shown.map((s, i) => html`<span><b class="dot-key${i === 0 ? " dot-best" : ""}">${i + 1}</b>${cardLabel(s, shown)}</span>`)}</span>
					${extra > 0 ? html`<span class="poster-more">+ ${plural(extra, "more result", "more results")}</span>` : null}`
				: shown.length > 0
				? html`<span class="${wide("bars", post)}">${shown.map((s) => bar(cardLabel(s, shown), s.score, post, full))}</span>
					${extra > 0 ? html`<span class="poster-more">+ ${plural(extra, "more result", "more results")}</span>` : null}`
				: html`<span class="bars bars-empty" aria-hidden="true">
						<span class="bar"><span class="bar-track"></span></span>
						<span class="bar"><span class="bar-track"></span></span>
						<span class="bar"><span class="bar-track"></span></span>
					</span>
					<span class="poster-more">No results posted yet</span>`
		}
	</a>
	<p class="post-text">${post.summary}</p>
	<footer class="post-foot">
		<span class="post-facts">${facts.join(" · ")}</span>
		<span class="post-links">
			<a href="/b/${post.slug}">View post</a>
			${post.url ? html`<a href="${post.url}" rel="nofollow ugc noopener" target="_blank">Open benchmark ↗</a>` : null}
			${viewerId !== post.user_id ? html`<a class="quiet" href="/b/${post.slug}?report=1#report">Report spam</a>` : null}
		</span>
	</footer>
	${ownerActions}
</article>`;
}

/**
 * One batch of the feed: its posts, then the link to the older ones. On the
 * feed page a script follows that link by itself as the reader scrolls near it;
 * without the script it is an ordinary link to a page of older posts.
 */
function feedItems(
	batch: FeedBatch,
	categorySlug: string | null,
	now: Date,
	viewerId: number | null,
	continued: boolean,
): Html {
	const query = `${categorySlug ? `category=${categorySlug}&` : ""}before=${batch.older}`;
	return html`${batch.posts.map((post) => postCard(post, now, null, viewerId))}
				${
					batch.older
						? html`<p class="pager"><a class="btn btn-ghost" href="/?${query}" data-more="/more?${query}">Show older posts</a></p>`
						: continued
							? html`<p class="pager pager-end">That is every post. <a href="#main">Back to the top</a></p>`
							: null
				}`;
}

/** The next batch of the feed on its own, added to the page while the reader scrolls. */
export function moreBody(batch: FeedBatch, categorySlug: string | null, now: Date, viewerId: number | null): Html {
	return feedItems(batch, categorySlug, now, viewerId, true);
}

// ---------- My benchmarks ----------

/** The signed-in developer's own posts, each with the buttons to change or delete it. */
export function mineBody(user: User, posts: Post[], now: Date, notice: string | null): Html {
	return html`
<div class="single">
<section class="page-head">
	<p class="eyebrow">Signed in as @${user.login}</p>
	<h1>My benchmarks</h1>
	<p class="lead">Everything you have posted. Change the details, add results, or delete a post.</p>
</section>
${notice ? html`<p class="notice" role="status">${notice}</p>` : null}
${
	posts.length > 0
		? posts.map((post) =>
				postCard(
					post,
					now,
					html`<div class="post-owner">
		<a class="btn btn-ghost btn-small" href="/b/${post.slug}/edit">Edit details</a>
		<a class="btn btn-ghost btn-small" href="/b/${post.slug}#add-result">Add results</a>
		<details class="confirm">
			<summary>Delete</summary>
			<form method="post" action="/b/${post.slug}/delete?from=mine">
				<p>This removes “${post.name}” and all its results. It cannot be undone.</p>
				<button class="btn btn-danger btn-small" type="submit">Yes, delete it</button>
			</form>
		</details>
	</div>`,
					user.id,
				),
			)
		: html`<div class="empty">
			<p>You have not posted a benchmark yet.</p>
			<p><a class="btn" href="/new">Post your benchmark</a></p>
		</div>`
}
${posts.length > 0 ? html`<p class="pager"><a class="btn" href="/new">Post another benchmark</a></p>` : null}
</div>`;
}

function miniModels(models: ModelCard[]): Html {
	if (models.length === 0) {
		return html`<p class="rail-empty">Model scores appear here once developers post results.</p>`;
	}
	return html`<ol class="mini">
		${models.slice(0, 5).map(
			(m, i) => html`<li>
				<span class="mini-rank">${i + 1}</span>
				<span class="mini-name">${m.name}</span>
				<b class="mini-score">${formatScore(m.total)}</b>
				<span class="bar-track"><span class="bar-fill ${barWidth(m.total)}"></span></span>
			</li>`,
		)}
	</ol>`;
}

export function homeBody(data: FeedData, now: Date, firstPage: boolean, viewerId: number | null): Html {
	const pad = (n: number) => String(n).padStart(3, "0");
	const cat = data.current;

	const hero =
		firstPage && !cat
			? html`<section class="hero">
				<div class="hero-text">
					<p class="eyebrow">Aviation AI benchmarks, posted by developers</p>
					<h1>Benchmarks for AI in aviation.</h1>
					<p class="lead">See how AI models perform on real aviation work, on tests built and posted by the
					developers themselves. Every post shows its results.</p>
					<p class="hero-cta">
						<a class="btn" href="/new">Post your benchmark</a>
						<a class="more" href="/models">See model scores</a>
						<a class="more" href="/subscribe">Get email updates</a>
					</p>
				</div>
				<dl class="plate" aria-label="What is on AvioBench">
					<div><dt>Benchmarks</dt><dd>${pad(data.counts.benchmarks)}</dd></div>
					<div><dt>Results</dt><dd>${pad(data.counts.results)}</dd></div>
					<div><dt>AI models</dt><dd>${pad(data.counts.models)}</dd></div>
					<div><dt>Developers</dt><dd>${pad(data.counts.developers)}</dd></div>
				</dl>
			</section>`
			: null;

	const chips =
		data.categories.length > 0
			? html`<nav class="chips" aria-label="Categories">
				<a href="/" class="chip${cat ? "" : " on"}">All <span>${data.counts.benchmarks}</span></a>
				${data.categories.map(
					(c) =>
						html`<a href="/?category=${c.slug}" class="chip ${hueClass(c.hue)}${cat?.slug === c.slug ? " on" : ""}"><i></i>${c.name} <span>${c.n}</span></a>`,
				)}
			</nav>`
			: null;

	const feed =
		data.posts.length > 0
			? feedItems(data, cat?.slug ?? null, now, viewerId, !firstPage)
			: html`<div class="empty">
				<p class="empty-no">AB-0001</p>
				<p>No benchmarks posted yet. The first one gets number AB-0001.</p>
				<p><a class="btn" href="/new">Post your benchmark</a></p>
			</div>`;

	return html`
${hero}
<div class="columns">
	<section class="feed" aria-labelledby="feed-title" data-feed>
		<h2 id="feed-title" class="feed-title">${cat ? cat.name : firstPage ? "Latest posts" : "Older posts"}</h2>
		${chips}
		${feed}
		<p class="sr" role="status" data-feed-status></p>
	</section>
	<aside class="rail">
		<section class="rail-box rail-dark" aria-labelledby="rail-models">
			<h2 id="rail-models">Top models</h2>
			${miniModels(data.models)}
			<p class="rail-link"><a href="/models">All model scores →</a></p>
		</section>
		<section class="rail-box" aria-labelledby="rail-updates">
			<h2 id="rail-updates">Email updates</h2>
			<form method="post" action="/subscribe" class="rail-form">
				<label for="f-rail-email">Hear about it when a benchmark is posted or gets new results.</label>
				<input id="f-rail-email" name="email" type="email" required maxlength="254" autocomplete="email" placeholder="you@example.com">
				<button class="btn btn-small" type="submit">Subscribe</button>
			</form>
		</section>
		<section class="rail-box" aria-labelledby="rail-how">
			<h2 id="rail-how">Post yours in two minutes</h2>
			<ol class="how">
				<li><b>Sign in with GitHub.</b> No new account or password.</li>
				<li><b>Describe your benchmark.</b> Name, one sentence, category.</li>
				<li><b>Type in the results.</b> A score, a time, a cost: whatever you measured. The site draws the graph.</li>
				<li><b>Check and post.</b> You see how it will look before it goes up.</li>
			</ol>
			<p><a class="btn btn-small" href="/new">Post a benchmark</a></p>
		</section>
	</aside>
</div>`;
}

// ---------- Model scores ----------

export function modelsBody(models: ModelCard[]): Html {
	return html`
<section class="page-head">
	<p class="eyebrow">Built from the posts</p>
	<h1>Model scores</h1>
	<p class="lead">Every result developers post here as a score from 0 to 100 feeds into a score card for each AI model: one score per
	category, and a total.</p>
</section>
${
	models.length > 0
		? html`<ol class="models">
			${models.map(
				(m, i) => html`<li class="model${i === 0 ? " model-first" : ""}">
					<header class="model-head">
						<span class="model-rank">${String(i + 1).padStart(2, "0")}</span>
						<h2>${m.name}</h2>
						<p class="model-total"><b>${formatScore(m.total)}</b><span>Total</span></p>
					</header>
					<div class="stats">
						${m.stats.map(
							(s) => html`<p class="stat ${hueClass(s.hue)}">
								<span class="bar-name">${s.name}</span>
								<span class="bar-track"><span class="bar-fill ${barWidth(s.score)}"></span></span>
								<span class="bar-val">${formatScore(s.score)}</span>
							</p>`,
						)}
					</div>
					<p class="model-foot">Based on ${plural(m.benchmarks, "benchmark", "benchmarks")} from ${plural(m.developers, "developer", "developers")}</p>
				</li>`,
			)}
		</ol>`
		: html`<div class="empty">
			<p>No results have been posted yet, so there are no model scores to show.</p>
			<p><a class="btn" href="/new">Post your benchmark</a></p>
		</div>`
}
<section class="doc method">
	<h2>How the scores are worked out</h2>
	<ul>
		<li>Only benchmarks scored from 0 to 100, where higher is better, count here. Results measured in time, cost,
		errors or anything else stay on their own posts, because they cannot be averaged with a score.</li>
		<li>On each benchmark, a model counts with its best result.</li>
		<li>A model's score in a category is the average over the benchmarks in that category it was tested on.</li>
		<li>Its total is the average of its category scores.</li>
	</ul>
	<p>Results are posted by the benchmark authors and are not checked by AvioBench. Benchmarks differ in difficulty, and
	a model tested on only one or two is not directly comparable with one tested on many, so read the totals as a rough guide.</p>
</section>`;
}

// ---------- Benchmark page ----------

/**
 * A small marker next to a label. The stylesheet makes it read "to fill" while
 * the field is empty and "filled" once something is typed. No script is needed.
 */
const NEED = html` <span class="need" aria-hidden="true"></span>`;

function field(
	label: string,
	name: string,
	control: Html,
	options: { hint?: string; error?: string; optional?: boolean; need?: boolean | "date" } = {},
): Html {
	// A date box has no "empty" look the page can read, so its marker follows whether the date is valid.
	const needClass = options.need === "date" ? " need-date" : options.need ? " need-text" : "";
	return html`<div class="field${needClass}${options.error ? " field-bad" : ""}">
	<label for="f-${name}">${label}${options.optional ? OPTIONAL : null}${options.need ? NEED : null}</label>
	${options.hint ? html`<p class="hint" id="h-${name}">${options.hint}</p>` : null}
	${control}
	${options.error ? html`<p class="err" id="e-${name}">${options.error}</p>` : null}
</div>`;
}

function describedBy(name: string, hint: boolean, error: boolean): Html | null {
	const ids = [hint ? `h-${name}` : "", error ? `e-${name}` : ""].filter(Boolean).join(" ");
	return ids ? html` aria-describedby="${ids}"` : null;
}

function paragraphs(text: string): Html[] {
	return text
		.split(/\n{2,}/)
		.filter((p) => p.trim())
		.map((p) => {
			const lines = p.split("\n");
			return html`<p>${lines.map((line, i) => (i === 0 ? line : html`<br>${line}`))}</p>`;
		});
}

/** Where the "are you a person?" check appears in a form. `action` ties an answer to that one form. */
function personCheckBox(siteKey: string, action: string, what: string): Html {
	return html`<div class="person-check" data-person-check data-sitekey="${siteKey}" data-action="${action}"></div>
					<p class="hint" data-person-status role="status"></p>
					<noscript><p class="hint">${what} needs JavaScript, for a short check that you are a person.</p></noscript>`;
}

export interface BenchmarkPageOptions {
	canEdit: boolean;
	/** The viewer may delete this post: its author, the owner or a moderator. */
	canRemove: boolean;
	/** The viewer may block the author's account. */
	canBlock: boolean;
	/** The "Report as spam" control: not shown, offered, or already used by this viewer. */
	report: "hidden" | "offer" | "sent";
	/** Show the report box already opened (after coming from a "Report spam" link). */
	reportOpen: boolean;
	/** The public key of the "are you a person?" check shown with the report button, if there is one. */
	personCheck?: string | null;
	viewerId: number | null;
	scoreInput: ScoreInput;
	scoreErrors: Errors;
	notice: string | null;
	today: string;
	atLimit: boolean;
	modelNames: string[];
	now: Date;
	/** Set on the check page shown before posting: what goes above and below the post. */
	preview?: { before: Html; after: Html };
}

/** The runs behind a result: how many, and the lowest and highest of them. */
function runsText(s: Score, main: MainResult): string {
	const count = s.runs === null ? "" : plural(s.runs, "run", "runs");
	if (s.low === null || s.high === null) return count;
	if (s.low === s.high) return `${count || "Runs"}, all ${formatResult(s.low, main)}`;
	const range = `${formatResult(s.low, main)} to ${formatResult(s.high, main)}`;
	return count ? `${count}, from ${range}` : `Runs from ${range}`;
}

/** The extra numbers of one result, in columns that line up from one result to the next. */
function extraNumbers(s: Score, extras: ExtraNumber[]): Html | null {
	if (extras.length === 0) return null;
	return html`<span class="extras extras-${extras.length}">${extras.map(({ slot, name, unit }) => {
		const value = s.extras[slot];
		return html`<span><span>${name}</span><b>${value === undefined ? "–" : withUnit(plainNumber(value), unit)}</b></span>`;
	})}</span>`;
}

/** The boxes for what may be said about a result besides its number: the setting and the runs behind it. */
function runBoxes(row: ResultRow, ending: string): Html {
	const box = (key: "setting" | "runs" | "low" | "high", label: string, placeholder: string, length: number) =>
		html`<label class="box box-${key}"><span>${label}</span><input id="f-${key}${ending}" name="${key}${ending}" maxlength="${length}" value="${row[key]}" autocomplete="off" placeholder="${placeholder}"${key === "setting" ? null : html` inputmode="${key === "runs" ? "numeric" : "decimal"}"`}></label>`;
	return html`<span class="boxes">
		${box("setting", "Setting", "e.g. high thinking", 60)}${box("runs", "Number of runs", "e.g. 3", 6)}
		${box("low", "Lowest result", " ", 19)}${box("high", "Highest result", " ", 19)}
	</span>`;
}

/** The same boxes folded away, because most results do not need them. Open when something is in them. */
function runDetails(row: ResultRow, ending: string, problems: (string | undefined)[] = []): Html {
	const errors = problems.filter((problem) => problem !== undefined);
	const open = errors.length > 0 || !!(row.setting || row.runs || row.low || row.high);
	return html`<details class="run-details"${open ? html` open` : null}>
		<summary>Setting and runs${OPTIONAL}</summary>
		${runBoxes(row, ending)}
		${errors.map((problem) => html`<p class="err">${problem}</p>`)}
	</details>`;
}

export function benchmarkBody(b: Benchmark, scores: Score[], o: BenchmarkPageOptions): Html {
	const best = scores[0];
	// A post always keeps at least one result, so the last one cannot be removed.
	const removable = o.canEdit && scores.length > 1;
	const facts: Part[] = [];
	if (b.task_count) facts.push(html`<li><b>${b.task_count.toLocaleString("en-GB")}</b> tasks</li>`);
	if (b.measure !== "score") {
		facts.push(html`<li>Measures <b>${nameWithUnit(MEASURES[b.measure].name, b.unit)}</b>, ${b.better} is better</li>`);
	}
	else if (b.metric !== MEASURES.score.name) facts.push(html`<li>Scored as <b>${b.metric}</b></li>`);
	const graph = dotGraph(b, scores);
	const bottom = b.chart === "dots" ? b.extras[0] : undefined;
	if (bottom) facts.push(html`<li>Graph: ${MEASURES[b.measure].name.toLowerCase()} against <b>${bottom.name}</b></li>`);
	const full = fullBar(scores.map((s) => s.high ?? s.score), b);
	facts.push(html`<li>Posted <b>${b.created_at.slice(0, 10)}</b></li>`);
	if (b.updated_at.slice(0, 10) !== b.created_at.slice(0, 10)) {
		facts.push(html`<li>Updated <b>${b.updated_at.slice(0, 10)}</b></li>`);
	}

	const results =
		scores.length > 0
			? html`<ol class="${wide("results", b)}">
				${scores.map(
					(s, i) => html`<li class="result">
						<span class="result-rank">${
							graph && s.extras[graph.bottom.slot] !== undefined && i < NUMBERED_DOTS
								? html`<b class="dot-key${i === 0 ? " dot-best" : ""}">${i + 1}</b>`
								: i + 1
						}</span>
						<span class="result-main">
							<span class="result-name">${s.model}${s.setting ? html` <span class="result-setting">${s.setting}</span>` : null}</span>
							<span class="bar-track"><span class="bar-fill ${barWidth(s.score, full)}"></span>${
								s.low !== null && s.high !== null && s.high > s.low
									? [s.low, s.high].map((end) => html`<span class="bar-end px${barLength(end, full)}"></span>`)
									: null
							}</span>
							${extraNumbers(s, b.extras)}
							${
								s.run_date || s.source_url || removable || s.runs !== null || s.low !== null || bottom
									? html`<span class="result-meta">
										${s.runs !== null || s.low !== null ? html`<span>${runsText(s, b)}</span>` : null}
										${bottom && s.extras[bottom.slot] === undefined ? html`<span>Not on the graph: no ${bottom.name}</span>` : null}
										${s.run_date ? html`<span>Tested ${s.run_date}</span>` : null}
										${
											s.source_url
												? html`<a href="${s.source_url}" rel="nofollow ugc noopener" target="_blank">Evidence: ${hostOf(s.source_url)} ↗</a>`
												: null
										}
										${
											removable
												? html`<form method="post" action="/b/${b.slug}/results/${s.id}/delete">
													<button class="linkish" type="submit" aria-label="Remove the result for ${s.model}">Remove</button>
												</form>`
												: null
										}
									</span>`
									: null
							}
						</span>
						<span class="result-val">${formatResult(s.score, b)}</span>
					</li>`,
				)}
			</ol>`
			: html`<p class="poster-more">No results posted yet.${o.canEdit ? " Add the first one below." : ""}</p>`;

	const removeControl = html`<details class="confirm">
					<summary>Delete this post</summary>
					<form method="post" action="/b/${b.slug}/delete">
						<p>This removes the benchmark and all its results. It cannot be undone.</p>
						<button class="btn btn-danger" type="submit">Yes, delete it</button>
					</form>
				</details>`;
	const blockControl = o.canBlock
		? html`<details class="confirm">
					<summary>Block @${b.login}</summary>
					<form method="post" action="/admin/block/${b.user_id}">
						<p>This removes everything @${b.login} has posted and stops the account from posting again.</p>
						<button class="btn btn-danger" type="submit">Yes, block this account</button>
					</form>
				</details>`
		: null;
	const report =
		o.preview || o.report === "hidden"
			? null
			: o.report === "sent"
				? html`<p class="report hint" id="report">You reported this post. The moderators will look at it.</p>`
				: html`<details data-person-box class="confirm report" id="report"${o.reportOpen ? html` open` : null}>
				<summary>Report as spam</summary>
				<form method="post" action="/b/${b.slug}/report">
					<p>This tells the moderators that the post is spam or does not belong on AvioBench.${
						o.viewerId === null ? " You will be asked to sign in first." : ""
					}</p>
					${
						o.personCheck ? personCheckBox(o.personCheck, "report", "Reporting") : null
					}
					<button class="btn btn-danger btn-small" type="submit">Yes, report it</button>
				</form>
			</details>`;

	const tools = o.canEdit
		? html`<section class="tools" aria-labelledby="tools-title">
			<h2 id="tools-title">Your post</h2>
			${
				o.atLimit
					? html`<p class="hint">This post is full. Remove a result before adding another.</p>`
					: html`<form method="post" action="/b/${b.slug}/results" class="score-form" id="add-result">
						<h3>Add a result</h3>
						${field(
							"AI model",
							"model",
							html`<input id="f-model" name="model" required maxlength="80" value="${o.scoreInput.model}" list="known-models"
								autocomplete="off" placeholder="Full name and version"${describedBy("model", false, !!o.scoreErrors.model)}>
								<datalist id="known-models">${o.modelNames.map((name) => html`<option value="${name}"></option>`)}</datalist>`,
							{ error: o.scoreErrors.model },
						)}
						${field(
							b.measure === "score" ? "Score, 0 to 100" : nameWithUnit(MEASURES[b.measure].name, b.unit),
							"score",
							html`<input id="f-score" name="score" required inputmode="decimal" maxlength="19" value="${o.scoreInput.score}"
								placeholder="e.g. 87.5"${describedBy("score", false, !!o.scoreErrors.score)}>`,
							{ error: o.scoreErrors.score },
						)}
						${b.extras.map(({ slot, name, unit }) => {
							const key = `extra${slot}`;
							return field(
								nameWithUnit(name, unit),
								key,
								html`<input id="f-${key}" name="${key}" inputmode="decimal" maxlength="19" value="${o.scoreInput.extras[slot - 1]}"
								placeholder="e.g. 0.42"${describedBy(key, false, !!o.scoreErrors[key])}>`,
								{ error: o.scoreErrors[key], optional: true },
							);
						})}
						${field(
							"Test date",
							"run_date",
							html`<input id="f-run_date" name="run_date" type="date" required min="2015-01-01" max="${o.today}" value="${o.scoreInput.run_date}"${describedBy("run_date", false, !!o.scoreErrors.run_date)}>`,
							{ error: o.scoreErrors.run_date },
						)}
						${field(
							"Evidence link",
							"source_url",
							html`<input id="f-source_url" name="source_url" type="url" maxlength="300" value="${o.scoreInput.source_url}"
								placeholder="https://"${describedBy("source_url", false, !!o.scoreErrors.source_url)}>`,
							{ error: o.scoreErrors.source_url, optional: true },
						)}
						${runDetails(o.scoreInput, "", [o.scoreErrors.setting, o.scoreErrors.runs, o.scoreErrors.low])}
						<p class="hint score-hint">${
							b.measure === "score"
								? "Higher must mean better. If your benchmark uses another scale, convert it to a percentage first."
								: `On this post, ${b.better} is better.${b.unit ? ` Type the number without “${b.unit}”.` : ""}`
						}</p>
						<button class="btn" type="submit">Add result</button>
					</form>`
			}
			<div class="tools-row">
				<a class="btn btn-ghost" href="/b/${b.slug}/edit">Edit details</a>
				${removeControl}
				${blockControl}
			</div>
		</section>`
		: o.canRemove
			? html`<section class="tools" aria-labelledby="tools-title">
			<h2 id="tools-title">Moderator tools</h2>
			<div class="tools-row tools-row-first">
				${removeControl}
				${blockControl}
			</div>
		</section>`
			: null;

	return html`
<div class="single">
	${
		o.preview
			? o.preview.before
			: html`<p class="crumb"><a href="/">← All posts</a></p>
	${o.notice ? html`<p class="notice" role="status">${o.notice}</p>` : null}`
	}
	<article class="post post-full ${hueClass(b.hue)}${o.preview ? " is-preview" : ""}">
		${byline(b, o.now)}
		<div class="poster">
			<div class="poster-top">
				<div class="poster-title-block">
					<p class="kicker">${kicker(b, o.preview ? "New post" : regNo(b.id))}</p>
					${o.preview ? html`<h2 class="poster-title">${b.name}</h2>` : html`<h1 class="poster-title">${b.name}</h1>`}
				</div>
				${best ? bestResult(best.score, b) : null}
			</div>
			${graph ? plot(graph.points, graph.bottom, b, "full") : null}
			${results}
		</div>
		<div class="post-body">
			<p class="lead">${b.summary}</p>
			<ul class="facts">${facts}</ul>
			${
				b.method || b.timing
					? html`<dl class="how-run">
				${b.method ? html`<div><dt>How it was run</dt><dd>${b.method}</dd></div>` : null}
				${b.timing ? html`<div><dt>What was timed</dt><dd>${b.timing}</dd></div>` : null}
			</dl>`
					: null
			}
			${b.description ? html`<div class="prose">${paragraphs(b.description)}</div>` : null}
			${
				b.url
					? html`<p class="hero-cta">
				<a class="btn" href="${b.url}" rel="nofollow ugc noopener" target="_blank">Open the benchmark ↗</a>
				<span class="host">${hostOf(b.url)}</span>
			</p>`
					: html`<p class="hint">The author gave no link to the benchmark itself.</p>`
			}
			<p class="hint">Results are posted by the benchmark's author and are not checked by AvioBench.</p>
			${report}
		</div>
	</article>
	${o.preview ? o.preview.after : tools}
</div>`;
}

// ---------- Post / edit form ----------

/** The things to fix, in the order they appear on the form, each with the place to jump to. */
function problemList(errors: Errors): { target: string; label: string }[] {
	const list: { target: string; label: string }[] = [];
	const add = (key: string, target: string, label: string) => {
		if (errors[key]) list.push({ target, label });
	};
	add("name", "f-name", "Name of the benchmark");
	add("summary", "f-summary", "What it tests, in one sentence");
	add("category", "g-category", "Category");
	add("measure", "g-measure", "Main result");
	add("unit", "f-unit", "Unit of the main result");
	for (let slot = 1; slot <= EXTRA_SLOTS; slot++) add(`extra${slot}`, `f-extra${slot}_name`, `Extra number ${slot}`);
	add("chart", "g-chart", "Graph: a dot graph needs an extra number");
	add("results", "g-results", "Results: at least one is needed");
	for (let n = 1; n <= MAX_RESULT_ROWS; n++) add(`result_${n}`, `f-model_${n}`, `Results, row ${n}`);
	add("test_date", "f-test_date", "Test date");
	add("task_count", "f-task_count", "Number of tasks or questions");
	add("metric", "f-metric", "What the main result means");
	add("method", "f-method", "How it was run");
	add("timing", "f-timing", "What was timed");
	add("url", "f-url", "Link to the benchmark");
	add("description", "f-description", "More detail");
	return list;
}

/**
 * The check page: the post exactly as it will look, built from the form and
 * not yet saved, with one button to post it and one to go back and change it.
 */
export function previewBody(
	b: Benchmark,
	scores: Score[],
	input: BenchmarkInput,
	results: FirstResults,
	now: Date,
): Html {
	const { rows } = results;
	const keep = (name: string, value: string) => html`<input type="hidden" name="${name}" value="${value}">`;
	const before = html`<section class="preview-head">
		<p class="eyebrow">New post · step 2 of 2</p>
		<h1>Check your post</h1>
		<p class="lead">This is how it will look. <b>Nothing is posted yet.</b></p>
	</section>`;
	const after = html`<form method="post" action="/new" class="preview-actions">
		${keep("name", input.name)}${keep("summary", input.summary)}${keep("category", input.category)}
		${keep("new_category", input.new_category)}${keep("url", input.url)}${keep("task_count", input.task_count)}
		${keep("metric", input.metric)}${keep("description", input.description)}${keep("rows", String(rows.length))}
		${keep("measure", input.measure)}${keep("unit", input.unit)}${keep("better", input.better)}
		${input.extras.map(({ name, unit }, i) => [keep(`extra${i + 1}_name`, name), keep(`extra${i + 1}_unit`, unit)])}
		${keep("chart", input.chart)}${keep("method", input.method)}${keep("timing", input.timing)}
		${rows.map((row, i) => {
			const { extras, ...fields } = row;
			return [
				Object.entries(fields).map(([name, value]) => keep(`${name}_${i + 1}`, value)),
				extras.map((value, slot) => keep(`extra${slot + 1}_${i + 1}`, value)),
			];
		})}
		${keep("test_date", results.test_date)}
		<h2>Happy with it?</h2>
		<p class="form-actions">
			<button class="btn" type="submit" name="confirm" value="1">Post it now</button>
			<button class="btn btn-ghost" type="submit" name="edit" value="1">← Change something</button>
		</p>
		<p class="hint">${
			input.chart === "dots"
				? "In the feed, a post shows its graph and names its best three results."
				: "In the feed, a post shows its best three results."
		} Your post gets its number (AB-…) when you post it.</p>
	</form>`;
	return benchmarkBody(b, scores, {
		canEdit: false,
		canRemove: false,
		canBlock: false,
		report: "hidden",
		reportOpen: false,
		viewerId: null,
		scoreInput: EMPTY_SCORE,
		scoreErrors: {},
		notice: null,
		today: "",
		atLimit: false,
		modelNames: [],
		now,
		preview: { before, after },
	});
}

/** What the main result is. A score from 0 to 100 is already picked, so nobody has to choose. */
function measureChoice(input: BenchmarkInput, errors: Errors): Html {
	return html`<fieldset class="field${errors.measure || errors.unit ? " field-bad" : ""}" id="g-measure">
			<legend>Main result${OPTIONAL}</legend>
			<p class="hint">What your results are ranked by. Leave it as it is for a score where higher is better. Only scores count towards the model scores.</p>
			<div class="choices">
				${MEASURE_KINDS.map(
					(kind) => html`<label class="choice">
					<input type="radio" name="measure" value="${kind}" id="f-measure-${kind}"${input.measure === kind ? html` checked` : null}>
					<span>${MEASURES[kind].choice}</span>
				</label>`,
				)}
			</div>
			${errors.measure ? html`<p class="err">${errors.measure}</p>` : null}
			<div class="only-other">
				<p class="sub" id="l-better">Which is better?</p>
				<div class="choices" role="group" aria-labelledby="l-better">
					<label class="choice"><input type="radio" name="better" value="higher"${input.better === "higher" ? html` checked` : null}><span>Higher</span></label>
					<label class="choice"><input type="radio" name="better" value="lower"${input.better === "lower" ? html` checked` : null}><span>Lower</span></label>
				</div>
			</div>
			<div class="only-measured">
				<label class="sub" for="f-unit">Unit${OPTIONAL}</label>
				<p class="hint" id="h-unit">Left empty, a time is in seconds (s) and a cost in dollars ($). For time, cost and errors the lowest result comes first.</p>
				<input id="f-unit" name="unit" class="short" maxlength="12" value="${input.unit}" list="known-units" autocomplete="off" placeholder="e.g. min" aria-describedby="h-unit"${errors.unit ? html` aria-invalid="true"` : null}>
				${errors.unit ? html`<p class="err">${errors.unit}</p>` : null}
			</div>
		</fieldset>`;
}

/** Up to four more numbers for every model. Each next line appears once the one before it has a name. */
function extrasEntry(mode: "new" | "edit", input: BenchmarkInput, errors: Errors): Html {
	const slots = input.extras.map((extra, i) => ({ ...extra, slot: i + 1, error: errors[`extra${i + 1}`] }));
	return html`<fieldset class="field${slots.some((extra) => extra.error) ? " field-bad" : ""}" id="g-extras">
			<legend>Extra numbers${OPTIONAL}</legend>
			<p class="hint">Up to four more things you measured for each model, such as time or cost. Pick a name from the list or type your own.${
				mode === "edit" ? " Emptying a name removes its numbers from your results." : ""
			}</p>
			${slots.map(
				({ slot, name, unit, error }) => html`<div class="extra-line extra-line-${slot}">
				<label class="sr" for="f-extra${slot}_name">Name of extra number ${slot}</label>
				<input id="f-extra${slot}_name" name="extra${slot}_name" class="extra-name" data-extra-name="${slot}" maxlength="40" value="${name}" list="known-extras" autocomplete="off" placeholder="${slot === 1 ? "e.g. Time per task" : `Extra number ${slot}`}">
				<label class="sr" for="f-extra${slot}_unit">Unit of extra number ${slot}</label>
				<input id="f-extra${slot}_unit" name="extra${slot}_unit" maxlength="12" value="${unit}" list="known-units" autocomplete="off" placeholder="Unit">
				${error ? html`<p class="err">${error}</p>` : null}
			</div>`,
			)}
			<datalist id="known-extras">${READY_EXTRAS.map(({ name }) => html`<option value="${name}"></option>`)}</datalist>
			<datalist id="known-units">${["s", "min", "h", "$", "€", "%"].map((unit) => html`<option value="${unit}"></option>`)}</datalist>
		</fieldset>`;
}

/** The choice between bars and dots. */
function graphChoice(input: BenchmarkInput, errors: Errors): Html {
	return html`<fieldset class="field${errors.chart ? " field-bad" : ""}" id="g-chart">
			<legend>Graph${OPTIONAL}</legend>
			<p class="hint">How AvioBench draws your results. With dots, the first extra number goes along the bottom.</p>
			<div class="choices">
				<label class="choice">
					<input type="radio" name="chart" value="bars" id="f-chart-bars"${input.chart === "dots" ? null : html` checked`}>
					<span>Bars: the main result of each model</span>
				</label>
				<label class="choice">
					<input type="radio" name="chart" value="dots" id="f-chart-dots"${input.chart === "dots" ? html` checked` : null}>
					<span>Dots: the main result against an extra number</span>
				</label>
			</div>
			${errors.chart ? html`<p class="err">${errors.chart}</p>` : null}
		</fieldset>`;
}

const DEMO_POINTS: Point[] = [
	{ value: 88, x: 0.9, rank: 1 },
	{ value: 81, x: 0.35, rank: 2 },
	{ value: 74, x: 0.12, rank: 3 },
];
const DEMO_TIME: MainResult = { measure: "time", unit: "s", better: "lower" };

/** The result rows on the posting form, next to an example of the graph they become. */
function resultsEntry(input: BenchmarkInput, results: FirstResults, errors: Errors, modelNames: string[], focusRow: number): Html {
	const count = Math.min(Math.max(results.rows.length, FIRST_RESULT_ROWS), MAX_RESULT_ROWS);
	const rows = Array.from({ length: count }, (_, i) => ({ n: i + 1, row: results.rows[i] ?? EMPTY_ROW }));
	const anyProblem = Object.keys(errors).some((key) => key.startsWith("result"));
	return html`<fieldset class="field need-rows${anyProblem ? " field-bad" : ""}" id="g-results">
			<legend>Results${NEED}</legend>
			<p class="hint">Type in each AI model and its result: a plain number, without the unit. A score goes from 0 to 100. At least one
			is needed. AvioBench draws the graph of your post from these numbers.</p>
			<input type="hidden" name="rows" value="${count}">
			<div class="entry">
				<div class="entry-rows">
					<p class="entry-head" aria-hidden="true"><span>AI model</span><span>Result</span></p>
					${rows.map(({ n, row }) => {
						// "At least one result" is shown on the first row.
						const error = errors[`result_${n}`] ?? (n === 1 ? errors.results : undefined);
						return html`<div class="entry-row${error ? " field-bad" : ""}" role="group" aria-label="Result ${n}">
						<label class="sr" for="f-model_${n}">AI model, result ${n}</label>
						<input id="f-model_${n}" name="model_${n}" maxlength="80" value="${row.model}" list="known-models" autocomplete="off" placeholder="${n === 1 ? "Full name and version" : " "}" class="m"${n === focusRow ? html` autofocus` : null}>
						<label class="sr" for="f-score_${n}">Main result, result ${n}</label>
						<input id="f-score_${n}" name="score_${n}" inputmode="decimal" maxlength="19" value="${row.score}" placeholder="${n === 1 ? "87.5" : " "}" class="s">
						<span class="boxes boxes-extra">${input.extras.map(
							({ name }, i) => html`<label class="box extra-box-${i + 1}"><span data-extra-label="${i + 1}">${name || `Extra number ${i + 1}`}</span><input id="f-extra${i + 1}_${n}" name="extra${i + 1}_${n}" inputmode="decimal" maxlength="19" value="${row.extras[i]}" placeholder=" "></label>`,
						)}</span>
						${runDetails(row, `_${n}`)}
						${error ? html`<p class="err">${error}</p>` : null}
					</div>`;
					})}
					${
						count < MAX_RESULT_ROWS
							? html`<p class="entry-more"><button class="btn btn-ghost btn-small" type="submit" name="more" value="1">+ Add another model</button></p>`
							: html`<p class="hint">That is as many as this form takes. You can add the rest on your post.</p>`
					}
					<datalist id="known-models">${modelNames.map((name) => html`<option value="${name}"></option>`)}</datalist>
				</div>
				<div class="entry-demo hue-0" aria-hidden="true">
					<span class="kicker">Example of the graph</span>
					<span class="only-bars only-score"><span class="bars">${bar("Model A", 88, SCORE, 100)}${bar("Model B", 81, SCORE, 100)}${bar("Model C", 74, SCORE, 100)}</span></span>
					<span class="only-bars only-measured"><span class="bars">${bar("Model A", 12, DEMO_TIME, 31)}${bar("Model B", 19, DEMO_TIME, 31)}${bar("Model C", 31, DEMO_TIME, 31)}</span></span>
					<span class="only-dots">${plot(DEMO_POINTS, { name: "Cost per task", unit: "$" }, SCORE, "card")}</span>
				</div>
			</div>
		</fieldset>`;
}

const METHODS = [
	"Everything in the prompt",
	"Database with word search",
	"Database with embeddings",
	"Agent with tools",
];
const TIMINGS = [
	"One task, one at a time",
	"One task, several at once",
	"The whole run, one at a time",
	"The whole run, several at once",
];

export function benchmarkFormBody(
	mode: "new" | "edit",
	action: string,
	input: BenchmarkInput,
	errors: Errors,
	cancelHref: string,
	categories: Category[],
	results: FirstResults = NO_RESULTS,
	modelNames: string[] = [],
	focusRow = 0,
	today = "",
): Html {
	const problems = problemList(errors);
	const errorCount = problems.length;
	return html`
<div class="single">
<p class="crumb"><a href="${cancelHref}">← ${mode === "new" ? "All posts" : "Back to the post"}</a></p>
<section class="form-page">
	<p class="eyebrow">${mode === "new" ? "New post · step 1 of 2" : "Edit post"}</p>
	<h1>${mode === "new" ? "Post your benchmark" : "Edit the details"}</h1>
	${
		mode === "new"
			? html`<p class="lead">Describe your benchmark and type in its results. Next you see how your post will look, and then you post it.</p>`
			: null
	}
	${
		errorCount > 0
			? html`<div class="notice notice-bad" role="alert">
				<p>${errorCount === 1 ? "One thing needs fixing below." : `${errorCount} things need fixing below.`}</p>
				<ul>${problems.map((p) => html`<li><a href="#${p.target}">${p.label}</a></li>`)}</ul>
			</div>`
			: null
	}
	<form method="post" action="${action}" class="form" novalidate>
		${
			// Pressing Enter in a field uses the first button of a form. This unseen copy of the
			// main button makes that "post", not "add another model".
			mode === "new" ? html`<button class="sr" type="submit" tabindex="-1" aria-hidden="true">Preview post</button>` : null
		}
		${field(
			"Name of the benchmark",
			"name",
			html`<input id="f-name" name="name" required maxlength="80" value="${input.name}" autocomplete="off" placeholder=" "${describedBy("name", false, !!errors.name)}>`,
			{ error: errors.name, need: true },
		)}
		${field(
			"What does it test, in one sentence?",
			"summary",
			html`<input id="f-summary" name="summary" required maxlength="160" value="${input.summary}" autocomplete="off" placeholder=" "${describedBy("summary", true, !!errors.summary)}>`,
			{ hint: "Shown under the picture of your post.", error: errors.summary, need: true },
		)}
		<fieldset class="field need-choice${errors.category ? " field-bad" : ""}" id="g-category">
			<legend>Category${NEED}</legend>
			<p class="hint">Pick one, or create your own.</p>
			<div class="choices">
				${categories.map(
					(c) => html`<label class="choice ${hueClass(c.hue)}">
						<input type="radio" name="category" value="${c.slug}"${input.category === c.slug && !input.new_category ? html` checked` : null}>
						<span><i></i>${c.name}</span>
					</label>`,
				)}
			</div>
			<label class="sub" for="f-new_category">Or create a new category</label>
			<input id="f-new_category" name="new_category" maxlength="30" value="${input.new_category}" autocomplete="off" placeholder="e.g. Ground handling">
			${errors.category ? html`<p class="err">${errors.category}</p>` : null}
		</fieldset>
		${measureChoice(input, errors)}
		${extrasEntry(mode, input, errors)}
		${graphChoice(input, errors)}
		${mode === "new" ? resultsEntry(input, results, errors, modelNames, focusRow) : null}
		${
			mode === "new"
				? field(
						"Test date",
						"test_date",
						html`<input id="f-test_date" name="test_date" type="date" required min="2015-01-01" max="${today}" value="${results.test_date}"${describedBy("test_date", true, !!errors.test_date)}>`,
						{
							hint: "The day you ran the test that gave these results. It is shown with each result.",
							error: errors.test_date,
							need: "date",
						},
					)
				: null
		}
		<div class="pair">
			${field(
				"Number of tasks or questions",
				"task_count",
				html`<input id="f-task_count" name="task_count" inputmode="numeric" maxlength="8" value="${input.task_count}" placeholder="e.g. 250"${describedBy("task_count", true, !!errors.task_count)}>`,
				{ hint: "In one full run of the benchmark.", error: errors.task_count, optional: true },
			)}
			${field(
				"What does the main result mean?",
				"metric",
				html`<input id="f-metric" name="metric" maxlength="40" value="${input.metric}" placeholder="e.g. % correct"${describedBy("metric", true, !!errors.metric)}>`,
				{ hint: "Shown above the name of your post.", error: errors.metric, optional: true },
			)}
		</div>
		<div class="pair">
			${field(
				"How was it run?",
				"method",
				html`<input id="f-method" name="method" maxlength="120" value="${input.method}" list="known-methods" autocomplete="off" placeholder="e.g. Everything in the prompt"${describedBy("method", true, !!errors.method)}>
				<datalist id="known-methods">${METHODS.map((method) => html`<option value="${method}"></option>`)}</datalist>`,
				{ hint: "What the models were given, and how.", error: errors.method, optional: true },
			)}
			${field(
				"What was timed?",
				"timing",
				html`<input id="f-timing" name="timing" maxlength="120" value="${input.timing}" list="known-timings" autocomplete="off" placeholder="e.g. One task, one at a time"${describedBy("timing", true, !!errors.timing)}>
				<datalist id="known-timings">${TIMINGS.map((timing) => html`<option value="${timing}"></option>`)}</datalist>`,
				{ hint: "If you give a time: one task or the whole run, and one at a time or several at once.", error: errors.timing, optional: true },
			)}
		</div>
		${field(
			"Link to the benchmark",
			"url",
			html`<input id="f-url" name="url" type="url" maxlength="300" value="${input.url}" placeholder="https://"${describedBy("url", true, !!errors.url)}>`,
			{
				hint: "Where people can get it or read about it: a GitHub repository, a paper, a web page.",
				error: errors.url,
				optional: true,
			},
		)}
		${field(
			"More detail",
			"description",
			html`<textarea id="f-description" name="description" rows="7" maxlength="4000"${describedBy("description", true, !!errors.description)}>${input.description}</textarea>`,
			{
				hint: "What the tasks look like, where the material comes from, how answers are checked. Plain text.",
				error: errors.description,
				optional: true,
			},
		)}
		${
			mode === "new"
				? html`<div class="todo">
			<p class="todo-left"><b>Still to fill in:</b>
				<a class="todo-name" href="#f-name">Name</a>
				<a class="todo-summary" href="#f-summary">One sentence</a>
				<a class="todo-category" href="#g-category">Category</a>
				<a class="todo-extra" href="#f-extra1_name">An extra number for the dots</a>
				<a class="todo-results" href="#g-results">One result</a>
				<a class="todo-date" href="#f-test_date">Test date</a>
			</p>
			<p class="todo-done">Everything needed is filled in. Next you see how your post will look.</p>
		</div>`
				: null
		}
		<p class="form-actions">
			<button class="btn" type="submit">${mode === "new" ? "Preview post" : "Save changes"}</button>
			<a class="more" href="${cancelHref}">Cancel</a>
		</p>
	</form>
</section>
</div>`;
}

// ---------- Moderation ----------

export interface ModerationView {
	viewer: User;
	reported: (ReportedPost & { blockable: boolean })[];
	owners: Person[];
	moderators: Moderator[];
	notice: string | null;
	problem: string | null;
	now: Date;
}

/** The moderators' page: posts reported as spam, and who moderates. */
export function moderationBody(v: ModerationView): Html {
	const person = (p: Person) =>
		html`${avatar(p.github_id, 34)}<span class="mod-who"><b>${p.name ?? p.login}</b> <a href="https://github.com/${p.login}" rel="nofollow noopener" target="_blank">@${p.login}</a></span>`;
	return html`
<div class="single">
<section class="page-head">
	<p class="eyebrow">For moderators</p>
	<h1>Moderation</h1>
	<p class="lead">Posts that readers reported as spam, and the people who keep AvioBench clean.</p>
</section>
${v.notice ? html`<p class="notice" role="status">${v.notice}</p>` : null}
${v.problem ? html`<p class="notice notice-bad" role="alert">${v.problem}</p>` : null}

<section class="mod-section" aria-labelledby="reported-title">
	<h2 id="reported-title">Reported posts${v.reported.length > 0 ? html` <span class="count">${v.reported.length}</span>` : null}</h2>
	${
		v.reported.length > 0
			? v.reported.map(
					(post) => html`<article class="mod-item ${hueClass(post.hue)}">
		<div class="mod-item-body">
			<p class="mod-meta">${plural(post.reports, "report", "reports")} · first ${ago(post.first_at, v.now)}</p>
			<h3><a href="/b/${post.slug}">${post.name}</a></h3>
			<p>${post.summary}</p>
			<p class="hint">Posted by @${post.login} in ${post.category_name}. Reported by: ${post.reporters}.</p>
		</div>
		<div class="post-owner">
			<form method="post" action="/moderation/keep/${post.id}">
				<button class="btn btn-ghost btn-small" type="submit">Keep the post</button>
			</form>
			<details class="confirm">
				<summary>Delete the post</summary>
				<form method="post" action="/b/${post.slug}/delete?from=moderation">
					<p>This removes “${post.name}” and all its results. It cannot be undone.</p>
					<button class="btn btn-danger btn-small" type="submit">Yes, delete it</button>
				</form>
			</details>
			${
				post.blockable
					? html`<details class="confirm">
				<summary>Block @${post.login}</summary>
				<form method="post" action="/admin/block/${post.user_id}?from=moderation">
					<p>This removes everything @${post.login} has posted and stops the account from posting again.</p>
					<button class="btn btn-danger btn-small" type="submit">Yes, block this account</button>
				</form>
			</details>`
					: null
			}
		</div>
	</article>`,
				)
			: html`<p class="mod-empty">Nothing is waiting. When a reader presses “Report as spam” on a post, it appears here.</p>`
	}
</section>

<section class="mod-section" aria-labelledby="people-title">
	<h2 id="people-title">Who moderates</h2>
	<p class="hint">Moderators can delete any post, block an account and deal with reports. They cannot change
	other people's posts, and only the owner chooses the moderators.</p>
	<ul class="mod-people">
		${v.owners.map((p) => html`<li>${person(p)}<span class="role">Owner</span></li>`)}
		${v.moderators.map(
			(p) => html`<li>${person(p)}<span class="role">Moderator</span>
			${
				v.viewer.isAdmin
					? html`<form method="post" action="/moderation/moderators/${p.id}/remove">
				<button class="linkish" type="submit" aria-label="Remove ${p.login} as moderator">Remove</button>
			</form>`
					: null
			}</li>`,
		)}
	</ul>
	${
		v.viewer.isAdmin
			? html`<form method="post" action="/moderation/moderators" class="add-mod">
		<div class="field">
			<label for="f-login">Add a moderator</label>
			<p class="hint" id="h-login">Type their GitHub username. They must have signed in to AvioBench at least once.</p>
			<input id="f-login" name="login" required maxlength="40" autocomplete="off" autocapitalize="none" spellcheck="false"
				placeholder="github-username" aria-describedby="h-login">
		</div>
		<button class="btn" type="submit">Add moderator</button>
	</form>`
			: null
	}
</section>
</div>`;
}

// ---------- Agents ----------

/** "Allow this agent?": shown once, after the agent has opened the developer's browser. */
export function allowBody(user: User, agent: ConsentDescription, handle: string): Html {
	const name = agentName(agent.clientName);
	return html`
<section class="doc message">
	<p class="eyebrow">Signed in as @${user.login}</p>
	<h1>Let ${name} post for you?</h1>
	<p class="lead">${name} is asking to use AvioBench in your name.</p>
	<p>The agent chose this name itself, so AvioBench cannot confirm it. ${
		agent.redirectIsLoopback
			? html`The access goes to a program <b>on your own computer</b>. Continue only if you have just started this
	from your agent.`
			: html`The access goes to <b>${agent.redirectHost}</b>. Continue only if you know that address.`
	}</p>
	<h2>It can</h2>
	<ul>
		<li>Post benchmarks as @${user.login}. They are public at once, and subscribers get an email about them.</li>
		<li>Add results to your own posts and change their details.</li>
		<li>See the list of your posts.</li>
	</ul>
	<h2>It cannot</h2>
	<ul>
		<li>Delete anything, or touch other developers' posts.</li>
		<li>See or change anything on GitHub.</li>
	</ul>
	<p>Depending on your settings, an agent may post without asking you first. You can disconnect it at any time under
	<a href="/connect">Connect your agent</a>.</p>
	<form method="post" action="/authorize" class="allow">
		<input type="hidden" name="handle" value="${handle}">
		<input type="hidden" name="account" value="${user.id}">
		<button class="btn" type="submit" name="decision" value="allow">Allow</button>
		<button class="btn btn-ghost" type="submit" name="decision" value="deny">Do not allow</button>
	</form>
</section>`;
}

export function connectBody(o: {
	user: User | null;
	connections: Connection[];
	/** The address agents connect to. */
	address: string;
	notice: string | null;
	now: Date;
}): Html {
	return html`
<section class="doc">
	<p class="eyebrow">For developers</p>
	<h1>Connect your agent</h1>
	<p class="lead">Post your benchmark without leaving your terminal. Connect the AI agent you already use, then ask it
	to post your results to AvioBench.</p>
	${o.notice ? html`<p class="notice" role="status">${o.notice}</p>` : null}

	<h2>1. Add AvioBench to your agent</h2>
	<h3>Claude Code</h3>
	<pre class="code"><code>claude mcp add --transport http aviobench ${o.address}</code></pre>
	<p>Then type <code>/mcp</code> in Claude Code, pick aviobench and sign in.</p>
	<h3>Codex</h3>
	<pre class="code"><code>codex mcp add aviobench --url ${o.address}
codex mcp login aviobench</code></pre>
	<h3>Cursor and others</h3>
	<p>Add this to the agent's MCP settings (in Cursor, the file <code>.cursor/mcp.json</code>):</p>
	<pre class="code"><code>{ "mcpServers": { "aviobench": { "url": "${o.address}" } } }</code></pre>

	<h2>2. Allow it</h2>
	<p>Your browser opens. Sign in with GitHub as usual and press “Allow”. There is no key to copy.</p>

	<h2>3. Ask it to post</h2>
	<p>For example: “Post the results in results.csv to AvioBench.” The agent first shows you what it is going to post.
	Keep your agent's “ask before using a tool” setting on for AvioBench, so that nothing is posted without your yes.</p>
	<p>The same rules and limits apply as on the website. An agent cannot delete a post; you do that here, under
	<a href="/mine">My benchmarks</a>.</p>

	<h2 id="connected">Your connected agents</h2>
	${
		!o.user
			? html`<p><a href="/signin?next=/connect">Sign in</a> to see and disconnect your agents.</p>`
			: o.connections.length === 0
				? html`<p>No agent is connected to your account.</p>`
				: html`<ul class="agents">${o.connections.map(
						(agent) => html`<li>
		<div>
			<b>${agent.client_name}</b>
			<p class="hint">Allowed ${ago(agent.created_at, o.now)}, ${
				agent.last_used_at ? html`last used ${ago(agent.last_used_at, o.now)}` : "not used yet"
			}</p>
		</div>
		<form method="post" action="/connect/${agent.id}/disconnect">
			<button class="btn btn-ghost btn-small" type="submit" aria-label="Disconnect ${agent.client_name}">Disconnect</button>
		</form>
	</li>`,
					)}</ul>
	<p class="hint">A disconnected agent is out at once. An agent not used for ${IDLE_DAYS} days is disconnected by itself.</p>`
	}
</section>`;
}

// ---------- About ----------

export function aboutBody(contactEmail: string): Html {
	return html`
<section class="doc">
	<p class="eyebrow">About and rules</p>
	<h1>What AvioBench is</h1>
	<p class="lead">AvioBench is a free, public place where developers post benchmarks for AI in aviation, together with
	their results. A benchmark is a fixed set of tasks or questions used to measure how well an AI model does a job, so
	that different models can be compared fairly.</p>

	<h2>Who it is for</h2>
	<p>Developers and researchers who build AI for aviation, in any part of it: regulations, maintenance, flight
	operations, air traffic, safety, training and more. If you have built a way to test AI on aviation work, post it
	here so that others can find it and use it.</p>

	<h2>How to post</h2>
	<ol>
		<li>Sign in with your GitHub account. Nothing is posted to GitHub and no private information is requested.</li>
		<li>Fill in the short form: name, one sentence on what it tests and a category. Pick a category others already
		use, or create your own. A link to the benchmark is welcome but not needed.</li>
		<li>Say what you measured, if it is not a score from 0 to 100: a time, a cost, errors or something else.
		You can also name up to four extra numbers for each model, such as the cost of a task.</li>
		<li>Type in your results on the same form: each AI model and what it got. At least one is needed,
		and you can add as many models as you tested. AvioBench draws the graph of your post from those numbers.
		Nothing is uploaded.</li>
		<li>Choose the graph. <b>Bars</b> show the main result of each model. <b>Dots</b> set it against the first
		extra number, such as cost or time for each task.</li>
	</ol>
	<p>Before anything is posted you see how your post will look, and you confirm it. It then appears in the feed
	at once. On your post you can add more results, with the date of the run and a
	link to the evidence, and you can change or delete the post at any time. Scores from 0 to 100
	also count towards the <a href="/models">model scores</a>; times, costs and other results do not.</p>

	<h2>Posting from your AI agent</h2>
	<p>If you work with an AI agent such as Claude Code, Codex or Cursor, you can <a href="/connect">connect it</a> and
	let it post for you. You allow it once in your browser. It can post, add results and change details in your name; it
	cannot delete anything. The same rules and limits apply.</p>

	<h2>Email updates</h2>
	<p>Anyone can <a href="/subscribe">subscribe with an email address</a>; no account is needed. You get an email when
	a benchmark is posted, about half an hour later so that its author can still correct it, and when a benchmark
	gets new results, at most once a day for each benchmark.</p>

	<h2>Rules</h2>
	<ul>
		<li>The benchmark must be about aviation.</li>
		<li>If you give a link, it must lead to the benchmark itself or to a clear description of it.</li>
		<li>Post only results you ran yourself or can point to. Say honestly what was measured.</li>
		<li>No advertising, no spam, nothing unlawful.</li>
	</ul>
	<p>Every post has a “Report as spam” button. Reports go to the moderators, who decide whether the post stays.</p>
	<p>To keep spam out, one account can post up to five benchmarks in 24 hours, and a GitHub account must be at
	least three days old before it can post.</p>
	<p>Results are posted by each benchmark's author and are not checked by AvioBench. Posts that break the rules are
	removed, and accounts that keep breaking them are blocked.</p>

	<h2 id="privacy">Privacy</h2>
	<p>When you sign in, AvioBench receives from GitHub your public username, your public display name and your
	account number, and stores them so your posts can be shown under your name. Your public GitHub profile picture is
	shown next to your posts. AvioBench does not get your email address from GitHub, never sees your password, and cannot read
	your private repositories or change anything on GitHub.</p>
	<p>One cookie keeps you signed in for up to 30 days. There are no advertising or tracking cookies and no analytics
	scripts. The site is hosted on Cloudflare, which processes technical data such as IP addresses to deliver and
	protect it. When you report a post or sign up for email updates, a short check by Cloudflare (Turnstile) confirms
	that a person is sending the form; it runs only when you open the report box or the sign-up page. To have your account and posts removed, delete your posts or write to the address below.</p>

	<p>If you ask for <a href="/subscribe">email updates</a>, AvioBench stores your email address with the dates you
	asked and confirmed, and uses it only to send you those updates. It is not shown to anyone and not connected to a
	GitHub account. Cloudflare delivers the emails. Every one has an unsubscribe link, which deletes your address at
	once. An address that is never confirmed is deleted within about a week.</p>

	<p>If you <a href="/connect">connect an AI agent</a>, AvioBench stores the name the agent gives, when you allowed it
	and when it was last used, until you disconnect it or it has not been used for about ${IDLE_DAYS} days. The agent's key
	is stored only as a fingerprint that cannot be turned back into the key. What your agent does with the texts you
	give it is up to the company behind that agent.</p>

	<h2 id="contact">Who maintains it</h2>
	<p>AvioBench is an independent project maintained by the community of aviation developers who use it. It is not
	owned by, and does not speak for, any company or organisation. To report a post or ask a question, write to
	<a href="mailto:${contactEmail}">${contactEmail}</a>.</p>
</section>`;
}

// ---------- Small pages ----------

/** The sign-up for email updates. */
export function subscribeBody(o: {
	email: string;
	error?: string;
	/** The public key of the "are you a person?" check, if there is one. */
	personCheck: string | null;
	/** The visitor pressed "Subscribe" on another page: send the form as soon as the check has passed. */
	sendWhenPassed: boolean;
}): Html {
	return html`
<section class="doc message">
	<p class="eyebrow">Email updates</p>
	<h1>Hear about new benchmarks</h1>
	<p class="lead">Get an email when a developer posts a benchmark, and when a benchmark gets new results. Nothing else.</p>
	<form method="post" action="/subscribe" class="subscribe" data-person-box${o.sendWhenPassed ? html` data-send-when-passed` : null}>
		${field(
			"Your email address",
			"email",
			html`<input id="f-email" name="email" type="email" required maxlength="254" autocomplete="email" placeholder="you@example.com" value="${o.email}"${o.error ? html` aria-invalid="true"` : null}${describedBy("email", false, !!o.error)}>`,
			{ error: o.error },
		)}
		${o.personCheck ? personCheckBox(o.personCheck, "subscribe", "Signing up") : null}
		<button class="btn" type="submit">Subscribe</button>
		<p class="hint">We first send you one email to confirm the address. You can unsubscribe in any email, and your
		address is then deleted. <a href="/about#privacy">Privacy</a></p>
	</form>
</section>`;
}

/**
 * Where a link in an email leads: one button that does what the link says.
 * Opening the link changes nothing by itself, because mail programs and virus
 * scanners open links on their own.
 */
export function emailLinkBody(heading: string, text: string, action: string, label: string): Html {
	return html`
<section class="doc message">
	<p class="eyebrow">Email updates</p>
	<h1>${heading}</h1>
	<p class="lead">${text}</p>
	<form method="post" action="${action}"><button class="btn" type="submit">${label}</button></form>
</section>`;
}

export function messageBody(heading: string, text: string, action?: { href: string; label: string }): Html {
	return html`
<section class="doc message">
	<h1>${heading}</h1>
	<p class="lead">${text}</p>
	<p><a class="btn" href="${action?.href ?? "/"}">${action?.label ?? "Back to the feed"}</a></p>
</section>`;
}

/** Local preview only. The real site sends people straight to GitHub instead of showing this page. */
export function previewSigninBody(next: string): Html {
	return html`
<section class="doc message">
	<h1>Sign in</h1>
	<p class="lead">AvioBench has one way to sign in: your GitHub account.</p>
	<form method="post" action="/auth/dev">
		<input type="hidden" name="next" value="${next}">
		<button class="btn" type="submit">Sign in with GitHub</button>
	</form>
	<p class="hint preview-note">Preview on this computer: the button signs you in as the site owner without contacting
	GitHub. On the real site it opens GitHub's own sign-in screen.</p>
</section>`;
}
