// Everything the site reads from and writes to its database.

import type { User } from "./auth";
import type { Better, ExtraNumber, Measure } from "./measures";
import { MEASURES } from "./measures";
import type { BenchmarkInput, Chart, ScoreInput } from "./validate";
import { modelKey, namedExtras, slugify } from "./validate";

export interface Category {
	id: number;
	slug: string;
	name: string;
	hue: number;
	/** How many posts use it. */
	n: number;
}

export interface Benchmark {
	id: number;
	slug: string;
	user_id: number;
	name: string;
	summary: string;
	description: string;
	url: string;
	task_count: number | null;
	/** What the main result means, in the author's words, or the usual name for it. */
	metric: string;
	/** The kind of main result, its unit, and whether a higher or a lower number is better. */
	measure: Measure;
	unit: string;
	better: Better;
	/** The extra numbers that can go with every result. */
	extras: ExtraNumber[];
	/** How the graph is drawn: bars, or dots (the main result against the first extra number). */
	chart: Chart;
	/** How the test was run and what was timed. Empty when the author did not say. */
	method: string;
	timing: string;
	created_at: string;
	updated_at: string;
	login: string;
	author_name: string | null;
	github_id: number;
	category_slug: string;
	category_name: string;
	hue: number;
}

/** The extra numbers of one result, by slot. */
export type ExtraValues = Record<string, number>;

export interface TopScore {
	model: string;
	setting: string;
	score: number;
	extras: ExtraValues;
}

/** How many of a post's best results come with it in the feed: three for bars, all of these for dots. */
export const FEED_RESULTS = 12;

/** A post as shown in the feed: the benchmark plus its best few results. */
export interface Post extends Benchmark {
	top: TopScore[];
	score_count: number;
}

export interface Score {
	id: number;
	benchmark_id: number;
	model: string;
	/** What tells this result apart from others of the same model, e.g. "high thinking". */
	setting: string;
	score: number;
	extras: ExtraValues;
	runs: number | null;
	low: number | null;
	high: number | null;
	run_date: string | null;
	source_url: string | null;
}

/** One AI model with a score per category and a total across categories. */
export interface ModelCard {
	key: string;
	name: string;
	total: number;
	stats: { slug: string; name: string; hue: number; score: number; benchmarks: number }[];
	benchmarks: number;
	developers: number;
}

/** One batch of the feed, newest first. */
export interface FeedBatch {
	posts: Post[];
	/** Id to ask for the next batch with, or null when there are no older posts. */
	older: number | null;
}

export interface FeedData extends FeedBatch {
	categories: Category[];
	current: Category | null;
	models: ModelCard[];
	counts: { benchmarks: number; results: number; models: number; developers: number };
}

export const MAX_BENCHMARKS_PER_USER = 30;
export const MAX_SCORES_PER_BENCHMARK = 200;
/** How many posts the feed shows at a time. Older ones load as the reader scrolls. */
const PAGE = 10;

const BENCHMARK_COLUMNS = `b.id, b.slug, b.user_id, b.name, b.summary, b.description, b.url,
	b.task_count, b.metric, b.measure, b.unit, b.better, b.extras, b.chart, b.method, b.timing,
	b.created_at, b.updated_at,
	u.login, u.name AS author_name, u.github_id,
	c.slug AS category_slug, c.name AS category_name, c.hue`;

/** Rows as the database gives them: the extra numbers are kept there as text. */
type Stored<T> = Omit<T, "extras"> & { extras: string };

function unpack<T extends { extras: unknown }>(row: Stored<T>): T {
	return { ...row, extras: JSON.parse(row.extras) } as unknown as T;
}

/** Best result first, whichever way is better. For results "s" of a benchmark under the name given. */
export function bestFirst(benchmark: string): string {
	return `CASE ${benchmark}.better WHEN 'lower' THEN s.score ELSE -s.score END, s.id`;
}

const BENCHMARK_FROM = `benchmarks b JOIN users u ON u.id = b.user_id JOIN categories c ON c.id = b.category_id`;

// ---------- Model scores ----------

// A model's score on one benchmark is its best result there. Its score in a
// category is the average over that category's benchmarks. Its total is the
// average of its category scores, so one crowded category cannot dominate.
// Only benchmarks scored from 0 to 100 count: a time or a cost cannot be
// averaged with a score.
const MODEL_STATS_SQL = `
	WITH best AS (
		SELECT s.model_key, s.benchmark_id, MAX(s.score) AS score
		  FROM scores s JOIN benchmarks sb ON sb.id = s.benchmark_id AND sb.measure = 'score'
		 GROUP BY s.model_key, s.benchmark_id
	)
	SELECT best.model_key AS key, c.slug, c.name, c.hue,
	       AVG(best.score) AS score, COUNT(*) AS benchmarks
	  FROM best
	  JOIN benchmarks b ON b.id = best.benchmark_id
	  JOIN categories c ON c.id = b.category_id
	 GROUP BY best.model_key, c.id`;

// The name shown for a model is the spelling used the first time it was posted.
const MODEL_META_SQL = `
	SELECT m.key, first.model AS name, m.benchmarks, m.developers
	  FROM (
		SELECT s.model_key AS key, MIN(s.id) AS first_id,
		       COUNT(DISTINCT s.benchmark_id) AS benchmarks,
		       COUNT(DISTINCT b.user_id) AS developers
		  FROM scores s JOIN benchmarks b ON b.id = s.benchmark_id
		 WHERE b.measure = 'score'
		 GROUP BY s.model_key
	  ) m JOIN scores first ON first.id = m.first_id`;

interface StatRow {
	key: string;
	slug: string;
	name: string;
	hue: number;
	score: number;
	benchmarks: number;
}
interface MetaRow {
	key: string;
	name: string;
	benchmarks: number;
	developers: number;
}

function buildModels(stats: StatRow[], meta: MetaRow[]): ModelCard[] {
	const cards = new Map<string, ModelCard>();
	for (const row of meta) {
		cards.set(row.key, {
			key: row.key,
			name: row.name,
			total: 0,
			stats: [],
			benchmarks: row.benchmarks,
			developers: row.developers,
		});
	}
	for (const row of stats) {
		cards.get(row.key)?.stats.push({
			slug: row.slug,
			name: row.name,
			hue: row.hue,
			score: row.score,
			benchmarks: row.benchmarks,
		});
	}
	const list = [...cards.values()].filter((card) => card.stats.length > 0);
	for (const card of list) {
		card.stats.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
		card.total = card.stats.reduce((sum, stat) => sum + stat.score, 0) / card.stats.length;
	}
	// Best total first; with equal totals, the model tested on more benchmarks comes first.
	return list.sort((a, b) => b.total - a.total || b.benchmarks - a.benchmarks || a.name.localeCompare(b.name));
}

export async function loadModels(env: Env): Promise<ModelCard[]> {
	const [stats, meta] = await env.DB.batch([env.DB.prepare(MODEL_STATS_SQL), env.DB.prepare(MODEL_META_SQL)]);
	return buildModels((stats?.results ?? []) as StatRow[], (meta?.results ?? []) as MetaRow[]);
}

/** Model names already in use, most used first, offered as suggestions when adding a result. */
export async function listModelNames(env: Env): Promise<string[]> {
	const { results } = await env.DB.prepare(
		`SELECT first.model AS name
		   FROM (SELECT MIN(id) AS first_id, COUNT(*) AS n FROM scores GROUP BY model_key) m
		   JOIN scores first ON first.id = m.first_id
		  ORDER BY m.n DESC, first.model LIMIT 60`,
	).all<{ name: string }>();
	return results.map((row) => row.name);
}

// ---------- Categories ----------

const CATEGORIES_IN_USE_SQL = `
	SELECT c.id, c.slug, c.name, c.hue, COUNT(b.id) AS n
	  FROM categories c JOIN benchmarks b ON b.category_id = c.id
	 GROUP BY c.id ORDER BY n DESC, c.name`;

/** What the posting form offers: the starters plus every category somebody has used. */
export async function listCategoryChoices(env: Env): Promise<Category[]> {
	const { results } = await env.DB.prepare(
		`SELECT c.id, c.slug, c.name, c.hue,
		        (SELECT COUNT(*) FROM benchmarks b WHERE b.category_id = c.id) AS n
		   FROM categories c
		  WHERE c.starter = 1 OR EXISTS (SELECT 1 FROM benchmarks b WHERE b.category_id = c.id)
		  ORDER BY n DESC, c.starter DESC, c.name LIMIT 60`,
	).all<Category>();
	return results;
}

/**
 * Finds the category a post should go in. A typed name creates the category,
 * unless one with the same name already exists, in which case that one is used.
 * Returns null when the picked category does not exist.
 */
export async function resolveCategory(env: Env, input: BenchmarkInput): Promise<number | null> {
	let slug = input.category;
	if (input.new_category) {
		slug = slugify(input.new_category);
		await env.DB.prepare(
			`INSERT INTO categories (slug, name, hue)
			 VALUES (?1, ?2, (SELECT COUNT(*) FROM categories) % 8)
			 ON CONFLICT(slug) DO NOTHING`,
		)
			.bind(slug, input.new_category)
			.run();
	}
	const row = await env.DB.prepare("SELECT id FROM categories WHERE slug = ?1").bind(slug).first<{ id: number }>();
	return row?.id ?? null;
}

/**
 * The category a post would go in, without creating anything. Used to show a
 * post before it is saved. Returns null when the picked category does not exist.
 */
export async function peekCategory(
	env: Env,
	input: BenchmarkInput,
): Promise<{ slug: string; name: string; hue: number } | null> {
	const slug = input.new_category ? slugify(input.new_category) : input.category;
	const [found, total] = await env.DB.batch<{ slug: string; name: string; hue: number; n: number }>([
		env.DB.prepare("SELECT slug, name, hue, 0 AS n FROM categories WHERE slug = ?1").bind(slug),
		env.DB.prepare("SELECT '' AS slug, '' AS name, 0 AS hue, COUNT(*) AS n FROM categories"),
	]);
	const existing = found?.results[0];
	if (existing) return { slug: existing.slug, name: existing.name, hue: existing.hue };
	if (!input.new_category) return null;
	// A new category gets the next colour in turn, the same way resolveCategory assigns it.
	return { slug, name: input.new_category, hue: (total?.results[0]?.n ?? 0) % 8 };
}

/** The spelling already used on the site for each of these models, by model key. */
export async function knownSpellings(env: Env, keys: string[]): Promise<Map<string, string>> {
	const spellings = new Map<string, string>();
	const wanted = [...new Set(keys)].slice(0, 50);
	if (wanted.length === 0) return spellings;
	const marks = wanted.map((_, i) => `?${i + 1}`).join(", ");
	const { results } = await env.DB.prepare(
		`SELECT model_key, model FROM scores
		  WHERE id IN (SELECT MIN(id) FROM scores WHERE model_key IN (${marks}) GROUP BY model_key)`,
	)
		.bind(...wanted)
		.all<{ model_key: string; model: string }>();
	for (const row of results) spellings.set(row.model_key, row.model);
	return spellings;
}

/** Removes developer-made categories that no post uses any more. */
export function pruneCategories(env: Env): D1PreparedStatement {
	return env.DB.prepare(
		"DELETE FROM categories WHERE starter = 0 AND id NOT IN (SELECT category_id FROM benchmarks)",
	);
}

// ---------- Feed ----------

interface TopRow {
	benchmark_id: number;
	model: string;
	setting: string;
	score: number;
	extras: string;
	total: number;
}

/** The best few results of the benchmarks whose ids the inner query gives, best first within each. */
function topResultsSql(ids: string): string {
	return `SELECT benchmark_id, model, setting, score, extras, total FROM (
				SELECT s.benchmark_id, s.model, s.setting, s.score, s.extras,
				       ROW_NUMBER() OVER (PARTITION BY s.benchmark_id ORDER BY ${bestFirst("owner")}) AS place,
				       COUNT(*) OVER (PARTITION BY s.benchmark_id) AS total
				  FROM scores s JOIN benchmarks owner ON owner.id = s.benchmark_id
				 WHERE s.benchmark_id IN (${ids})
			 ) WHERE place <= ${FEED_RESULTS} ORDER BY benchmark_id, place`;
}

/** Turns benchmarks into posts by giving each its best few results and its number of results. */
function withTopResults(rows: Stored<Benchmark>[], tops: TopRow[]): Post[] {
	const posts: Post[] = rows.map((row) => ({ ...unpack<Benchmark>(row), top: [], score_count: 0 }));
	const byId = new Map(posts.map((post) => [post.id, post]));
	for (const row of tops) {
		const post = byId.get(row.benchmark_id);
		if (!post) continue;
		post.top.push({ model: row.model, setting: row.setting, score: row.score, extras: JSON.parse(row.extras) });
		post.score_count = row.total;
	}
	return posts;
}

/** Everything one developer has posted, newest first, for their "My benchmarks" page. */
export async function loadPostsBy(env: Env, userId: number): Promise<Post[]> {
	const [list, tops] = await env.DB.batch([
		env.DB.prepare(
			`SELECT ${BENCHMARK_COLUMNS} FROM ${BENCHMARK_FROM} WHERE b.user_id = ?1 ORDER BY b.id DESC LIMIT 200`,
		).bind(userId),
		env.DB.prepare(topResultsSql("SELECT id FROM benchmarks WHERE user_id = ?1")).bind(userId),
	]);
	return withTopResults((list?.results ?? []) as Stored<Benchmark>[], (tops?.results ?? []) as TopRow[]);
}

/**
 * The two questions that fetch one batch of the feed: its posts (one more than
 * a batch, to know whether older ones exist) and the best results of each.
 */
function feedStatements(env: Env, categorySlug: string | null, before: number | null): D1PreparedStatement[] {
	const batch = `FROM ${BENCHMARK_FROM}
	               WHERE (?1 IS NULL OR c.slug = ?1) AND (?2 IS NULL OR b.id < ?2)
	               ORDER BY b.id DESC LIMIT ${PAGE + 1}`;
	return [
		env.DB.prepare(`SELECT ${BENCHMARK_COLUMNS} ${batch}`).bind(categorySlug, before),
		env.DB.prepare(topResultsSql(`SELECT b.id ${batch}`)).bind(categorySlug, before),
	];
}

function readFeedBatch(list: D1Result | undefined, tops: D1Result | undefined): FeedBatch {
	const rows = (list?.results ?? []) as Stored<Benchmark>[];
	const posts = withTopResults(rows.slice(0, PAGE), (tops?.results ?? []) as TopRow[]);
	return { posts, older: rows.length > PAGE ? (posts[posts.length - 1]?.id ?? null) : null };
}

/** The batch of posts older than `before`, on its own, for loading more of the feed. */
export async function loadMorePosts(env: Env, categorySlug: string | null, before: number): Promise<FeedBatch> {
	const [list, tops] = await env.DB.batch(feedStatements(env, categorySlug, before));
	return readFeedBatch(list, tops);
}

export async function loadFeed(env: Env, categorySlug: string | null, before: number | null): Promise<FeedData> {
	const [list, tops, categories, counts, stats, meta] = await env.DB.batch([
		...feedStatements(env, categorySlug, before),
		env.DB.prepare(CATEGORIES_IN_USE_SQL),
		env.DB.prepare(
			`SELECT (SELECT COUNT(*) FROM benchmarks) AS benchmarks,
			        (SELECT COUNT(*) FROM scores) AS results,
			        (SELECT COUNT(DISTINCT model_key) FROM scores) AS models,
			        (SELECT COUNT(DISTINCT user_id) FROM benchmarks) AS developers`,
		),
		env.DB.prepare(MODEL_STATS_SQL),
		env.DB.prepare(MODEL_META_SQL),
	]);

	const inUse = (categories?.results ?? []) as Category[];
	return {
		...readFeedBatch(list, tops),
		categories: inUse,
		current: categorySlug ? (inUse.find((c) => c.slug === categorySlug) ?? null) : null,
		models: buildModels((stats?.results ?? []) as StatRow[], (meta?.results ?? []) as MetaRow[]),
		counts: (counts?.results?.[0] ?? { benchmarks: 0, results: 0, models: 0, developers: 0 }) as FeedData["counts"],
	};
}

// ---------- One benchmark ----------

export async function getBenchmark(env: Env, slug: string): Promise<Benchmark | null> {
	const row = await env.DB.prepare(`SELECT ${BENCHMARK_COLUMNS} FROM ${BENCHMARK_FROM} WHERE b.slug = ?1`)
		.bind(slug)
		.first<Stored<Benchmark>>();
	return row ? unpack<Benchmark>(row) : null;
}

/** Every result of one benchmark, best first. */
export async function listScores(env: Env, benchmarkId: number): Promise<Score[]> {
	const { results } = await env.DB.prepare(
		`SELECT s.id, s.benchmark_id, s.model, s.setting, s.score, s.extras, s.runs, s.low, s.high, s.run_date, s.source_url
		   FROM scores s JOIN benchmarks b ON b.id = s.benchmark_id
		  WHERE s.benchmark_id = ?1 ORDER BY ${bestFirst("b")}`,
	)
		.bind(benchmarkId)
		.all<Stored<Score>>();
	return results.map((row) => unpack<Score>(row));
}

/** The largest number among a benchmark's main results, counting the highest of several runs. */
export async function largestResult(env: Env, benchmarkId: number): Promise<number> {
	const row = await env.DB.prepare("SELECT MAX(MAX(score, COALESCE(high, 0))) AS top FROM scores WHERE benchmark_id = ?1")
		.bind(benchmarkId)
		.first<{ top: number | null }>();
	return row?.top ?? 0;
}

export async function countBenchmarksBy(env: Env, userId: number): Promise<number> {
	const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM benchmarks WHERE user_id = ?1")
		.bind(userId)
		.first<{ n: number }>();
	return row?.n ?? 0;
}

/** One account can post this many new benchmarks in 24 hours. */
export const MAX_NEW_POSTS_PER_DAY = 5;

/** How many benchmarks the person has posted in the last 24 hours. */
export async function countRecentBenchmarksBy(env: Env, userId: number): Promise<number> {
	const row = await env.DB.prepare(
		`SELECT COUNT(*) AS n FROM benchmarks
		  WHERE user_id = ?1 AND created_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-1 day')`,
	)
		.bind(userId)
		.first<{ n: number }>();
	return row?.n ?? 0;
}

export async function countScores(env: Env, benchmarkId: number): Promise<number> {
	const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM scores WHERE benchmark_id = ?1")
		.bind(benchmarkId)
		.first<{ n: number }>();
	return row?.n ?? 0;
}

function taskCount(input: BenchmarkInput): number | null {
	return input.task_count ? Number(input.task_count) : null;
}

/** What a post is called to measure: the author's words, or the usual name for that kind of result. */
export function metricName(input: BenchmarkInput): string {
	return input.metric || MEASURES[input.measure].name;
}

/** The limits on posting were reached while the post was being saved. */
export class LimitReached extends Error {}

/**
 * Saves a new benchmark with its first results in one step: all of it, or
 * nothing. The limits on posting are checked in that same step, so two posts
 * sent at the same moment cannot both slip under them. `also` can add
 * something that has to be saved together with the post.
 */
export async function createBenchmark(
	env: Env,
	user: User,
	categoryId: number,
	input: BenchmarkInput,
	results: ScoreInput[],
	also: (slug: string) => D1PreparedStatement[] = () => [],
): Promise<string> {
	const base = slugify(input.name) || "benchmark";
	// Two benchmarks can share a name; the second gets "-2", and so on.
	for (let attempt = 1; attempt <= 30; attempt++) {
		const slug = attempt === 1 ? base : `${base}-${attempt}`;
		const statements = [
			env.DB.prepare(
				// Over a limit there is no name to save, which the table refuses, and nothing is saved.
				`INSERT INTO benchmarks (slug, user_id, category_id, name, summary, description, url, task_count, metric, chart,
				                         measure, unit, better, extras, method, timing)
				 SELECT ?1, ?2, ?3,
				        CASE WHEN ?17 OR (SELECT COUNT(*) < ${MAX_BENCHMARKS_PER_USER}
				                             AND COALESCE(SUM(created_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-1 day')), 0)
				                                 < ${MAX_NEW_POSTS_PER_DAY}
				                            FROM benchmarks WHERE user_id = ?2)
				             THEN ?4 END,
				        ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16`,
			).bind(
				slug,
				user.id,
				categoryId,
				input.name,
				input.summary,
				input.description,
				input.url,
				taskCount(input),
				metricName(input),
				input.chart,
				input.measure,
				input.unit,
				input.better,
				JSON.stringify(namedExtras(input)),
				input.method,
				input.timing,
				user.isAdmin ? 1 : 0,
			),
			...results.map((result) => insertScore(env, "(SELECT id FROM benchmarks WHERE slug = ?1)", slug, result)),
			...also(slug),
		];
		try {
			await env.DB.batch(statements);
			return slug;
		} catch (error) {
			const reason = String(error);
			if (reason.includes("benchmarks.name")) throw new LimitReached();
			if (!reason.includes("benchmarks.slug")) throw error;
		}
	}
	throw new Error("could not find a free address for this benchmark");
}

export async function updateBenchmark(env: Env, id: number, categoryId: number, input: BenchmarkInput): Promise<void> {
	// An extra number whose name was emptied is gone, and so are its values on the results.
	const unused = input.extras.flatMap(({ name }, index) => (name ? [] : [`'$."${index + 1}"'`]));
	await env.DB.batch([
		env.DB.prepare(
			`UPDATE benchmarks
			    SET name = ?2, summary = ?3, description = ?4, category_id = ?5, url = ?6, task_count = ?7, metric = ?8,
			        chart = ?9, measure = ?10, unit = ?11, better = ?12, extras = ?13, method = ?14, timing = ?15,
			        updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
			  WHERE id = ?1`,
		).bind(
			id,
			input.name,
			input.summary,
			input.description,
			categoryId,
			input.url,
			taskCount(input),
			metricName(input),
			input.chart,
			input.measure,
			input.unit,
			input.better,
			JSON.stringify(namedExtras(input)),
			input.method,
			input.timing,
		),
		...(unused.length > 0
			? [
					env.DB.prepare(`UPDATE scores SET extras = json_remove(extras, ${unused.join(", ")}) WHERE benchmark_id = ?1`).bind(id),
				]
			: []),
		pruneCategories(env),
	]);
}

export async function deleteBenchmark(env: Env, id: number): Promise<void> {
	await env.DB.batch([env.DB.prepare("DELETE FROM benchmarks WHERE id = ?1").bind(id), pruneCategories(env)]);
}

export async function addScore(env: Env, benchmarkId: number, input: ScoreInput): Promise<void> {
	await addScores(env, benchmarkId, [input]);
}

/** Turns the extra numbers of a result, as typed, into values by slot. Empty ones are left out. */
export function extraValues(typed: string[]): ExtraValues {
	return Object.fromEntries(typed.flatMap((value, index) => (value === "" ? [] : [[String(index + 1), Number(value)]])));
}

function optionalNumber(typed: string): number | null {
	return typed === "" ? null : Number(typed);
}

/**
 * Saves one result. If its model is already on the site under another spelling
 * ("gpt-5" for "GPT 5"), the spelling already in use is kept, so names stay
 * consistent. `benchmark` is the SQL that finds the benchmark's id from `ref` (?1).
 */
function insertScore(env: Env, benchmark: string, ref: number | string, input: ScoreInput): D1PreparedStatement {
	return env.DB.prepare(
		`INSERT INTO scores (benchmark_id, model, model_key, score, run_date, source_url, extras, setting, runs, low, high)
		 VALUES (${benchmark}, COALESCE((SELECT model FROM scores WHERE model_key = ?3 ORDER BY id LIMIT 1), ?2), ?3, ?4, ?5, ?6,
		         ?7, ?8, ?9, ?10, ?11)`,
	).bind(
		ref,
		input.model,
		modelKey(input.model),
		Number(input.score),
		input.run_date || null,
		input.source_url || null,
		JSON.stringify(extraValues(input.extras)),
		input.setting,
		optionalNumber(input.runs),
		optionalNumber(input.low),
		optionalNumber(input.high),
	);
}

/** Saves several results for one benchmark together: all of them, or none. */
export async function addScores(env: Env, benchmarkId: number, inputs: ScoreInput[]): Promise<void> {
	if (inputs.length === 0) return;
	await env.DB.batch([
		...inputs.map((input) => insertScore(env, "?1", benchmarkId, input)),
		env.DB.prepare(
			"UPDATE benchmarks SET updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?1",
		).bind(benchmarkId),
	]);
}

export async function deleteScore(env: Env, benchmarkId: number, scoreId: number): Promise<void> {
	await env.DB.prepare("DELETE FROM scores WHERE id = ?1 AND benchmark_id = ?2").bind(scoreId, benchmarkId).run();
}

/** Blocks an account: it can no longer post, and everything it posted is removed. */
export async function blockUser(env: Env, userId: number): Promise<void> {
	await env.DB.batch([
		env.DB.prepare("UPDATE users SET blocked = 1 WHERE id = ?1").bind(userId),
		env.DB.prepare("DELETE FROM benchmarks WHERE user_id = ?1").bind(userId),
		env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(userId),
		env.DB.prepare("DELETE FROM connections WHERE user_id = ?1").bind(userId),
		env.DB.prepare("DELETE FROM moderators WHERE user_id = ?1").bind(userId),
		env.DB.prepare("DELETE FROM reports WHERE user_id = ?1").bind(userId),
		pruneCategories(env),
	]);
}

// ---------- Reports and moderators ----------

const REPORTS_PER_DAY = 20;

/**
 * Records that someone reported a post as spam. One per person per post:
 * reporting twice, or again after a moderator dismissed it, changes nothing.
 */
export async function reportBenchmark(env: Env, benchmarkId: number, userId: number): Promise<"ok" | "limit"> {
	const recent = await env.DB.prepare(
		`SELECT COUNT(*) AS n FROM reports
		  WHERE user_id = ?1 AND created_at > strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-1 day')`,
	)
		.bind(userId)
		.first<{ n: number }>();
	if ((recent?.n ?? 0) >= REPORTS_PER_DAY) return "limit";
	await env.DB.prepare(
		"INSERT INTO reports (benchmark_id, user_id) VALUES (?1, ?2) ON CONFLICT(benchmark_id, user_id) DO NOTHING",
	)
		.bind(benchmarkId, userId)
		.run();
	return "ok";
}

export async function hasReported(env: Env, benchmarkId: number, userId: number): Promise<boolean> {
	const row = await env.DB.prepare("SELECT 1 AS yes FROM reports WHERE benchmark_id = ?1 AND user_id = ?2")
		.bind(benchmarkId, userId)
		.first<{ yes: number }>();
	return !!row;
}

/** How many posts have a report waiting for a moderator. */
export async function countReportedPosts(env: Env): Promise<number> {
	const row = await env.DB.prepare(
		"SELECT COUNT(DISTINCT benchmark_id) AS n FROM reports WHERE dismissed = 0",
	).first<{ n: number }>();
	return row?.n ?? 0;
}

export interface ReportedPost {
	id: number;
	slug: string;
	name: string;
	summary: string;
	user_id: number;
	login: string;
	github_id: number;
	category_name: string;
	hue: number;
	/** 1 when the post's author is a moderator. */
	author_moderator: number;
	reports: number;
	first_at: string;
	/** GitHub usernames of the people who reported it, separated by commas. */
	reporters: string;
}

/** Posts with a report waiting, the most reported first. */
export async function listReportedPosts(env: Env): Promise<ReportedPost[]> {
	const { results } = await env.DB.prepare(
		`SELECT b.id, b.slug, b.name, b.summary, b.user_id, u.login, u.github_id,
		        c.name AS category_name, c.hue,
		        EXISTS (SELECT 1 FROM moderators m WHERE m.user_id = b.user_id) AS author_moderator,
		        COUNT(*) AS reports, MIN(r.created_at) AS first_at, GROUP_CONCAT(ru.login, ', ') AS reporters
		   FROM reports r
		   JOIN benchmarks b ON b.id = r.benchmark_id
		   JOIN users u ON u.id = b.user_id
		   JOIN categories c ON c.id = b.category_id
		   JOIN users ru ON ru.id = r.user_id
		  WHERE r.dismissed = 0
		  GROUP BY b.id ORDER BY reports DESC, first_at ASC LIMIT 100`,
	).all<ReportedPost>();
	return results;
}

/** A moderator looked and the post stays: its waiting reports are closed. */
export async function dismissReports(env: Env, benchmarkId: number): Promise<void> {
	await env.DB.prepare("UPDATE reports SET dismissed = 1 WHERE benchmark_id = ?1").bind(benchmarkId).run();
}

export interface Person {
	id: number;
	github_id: number;
	login: string;
	name: string | null;
}

export interface Moderator extends Person {
	created_at: string;
}

export async function listModerators(env: Env): Promise<Moderator[]> {
	const { results } = await env.DB.prepare(
		`SELECT u.id, u.github_id, u.login, u.name, m.created_at
		   FROM moderators m JOIN users u ON u.id = m.user_id ORDER BY m.created_at, u.id`,
	).all<Moderator>();
	return results;
}

/** The owner accounts that have signed in, for showing who runs the site to moderators. */
export async function listOwners(env: Env, githubIds: number[]): Promise<Person[]> {
	if (githubIds.length === 0) return [];
	const marks = githubIds.map((_, i) => `?${i + 1}`).join(", ");
	const { results } = await env.DB.prepare(
		`SELECT id, github_id, login, name FROM users WHERE github_id IN (${marks}) ORDER BY id`,
	)
		.bind(...githubIds)
		.all<Person>();
	return results;
}

export async function isAppointedModerator(env: Env, userId: number): Promise<boolean> {
	const row = await env.DB.prepare("SELECT 1 AS yes FROM moderators WHERE user_id = ?1")
		.bind(userId)
		.first<{ yes: number }>();
	return !!row;
}

/**
 * Makes someone a moderator by their GitHub username. They must have signed in
 * to the site before, because the site trusts GitHub's account number and not
 * the name, which a person can change.
 */
export async function addModerator(env: Env, login: string, addedBy: number): Promise<"ok" | "unknown" | "blocked"> {
	const { results } = await env.DB.prepare(
		"SELECT id, blocked FROM users WHERE login = ?1 COLLATE NOCASE LIMIT 2",
	)
		.bind(login)
		.all<{ id: number; blocked: number }>();
	const user = results.length === 1 ? results[0] : undefined;
	if (!user) return "unknown";
	if (user.blocked) return "blocked";
	await env.DB.prepare(
		"INSERT INTO moderators (user_id, added_by) VALUES (?1, ?2) ON CONFLICT(user_id) DO NOTHING",
	)
		.bind(user.id, addedBy)
		.run();
	return "ok";
}

export async function removeModerator(env: Env, userId: number): Promise<void> {
	await env.DB.prepare("DELETE FROM moderators WHERE user_id = ?1").bind(userId).run();
}

export async function listSlugs(env: Env): Promise<{ slug: string; updated_at: string }[]> {
	const { results } = await env.DB.prepare(
		"SELECT slug, updated_at FROM benchmarks ORDER BY id DESC LIMIT 5000",
	).all<{ slug: string; updated_at: string }>();
	return results;
}

/** Who an avatar belongs to, so the picture route only serves people who have signed in here. */
export async function findUserByGithubId(env: Env, githubId: number): Promise<{ login: string } | null> {
	return env.DB.prepare("SELECT login FROM users WHERE github_id = ?1").bind(githubId).first<{ login: string }>();
}
