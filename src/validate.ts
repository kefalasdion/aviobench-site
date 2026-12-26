// Checks what people type into the two forms. Returns cleaned values plus
// one plain-language message per field that needs fixing.

import { EXTRA_SLOTS, isMeasure, MEASURES, READY_EXTRAS, type Better, type ExtraNumber, type Measure } from "./measures";

export type Errors = Record<string, string>;

export interface BenchmarkInput {
	name: string;
	summary: string;
	/** Web-address name of an existing category the person picked, if any. */
	category: string;
	/** Name of a category the person wants to create. Wins over `category`. */
	new_category: string;
	url: string;
	task_count: string;
	metric: string;
	description: string;
	/** What the main result is: a score from 0 to 100, a time, a cost, errors, or something else. */
	measure: Measure;
	/** The unit of the main result. Always empty for a score. */
	unit: string;
	better: Better;
	/** The extra numbers, one entry for each slot. An empty name means the slot is not used. */
	extras: { name: string; unit: string }[];
	/** How the post's graph is drawn: "bars", or "dots" (the main result against the first extra number). */
	chart: Chart;
	/** How the test was run, e.g. "Everything in the prompt". */
	method: string;
	/** What was timed, e.g. "One task, one at a time". */
	timing: string;
}

export type Chart = "bars" | "dots";

/** A result as typed: one AI model and its main result. Everything after `score` may be empty. */
export interface ResultRow {
	model: string;
	score: string;
	/** The extra numbers, one entry for each slot. */
	extras: string[];
	/** What tells two results of the same model apart, e.g. "high thinking". */
	setting: string;
	/** How many times the test was run, and the lowest and highest result of those runs. */
	runs: string;
	low: string;
	high: string;
}

/** A result ready to be saved: with the day it was measured and, if there is one, a link to the evidence. */
export interface ScoreInput extends ResultRow {
	run_date: string;
	source_url: string;
}

export function emptyExtras(): { name: string; unit: string }[] {
	return Array.from({ length: EXTRA_SLOTS }, () => ({ name: "", unit: "" }));
}

/** The extra numbers a post has, spread over the slots of the form. */
export function extraSlots(extras: ExtraNumber[]): { name: string; unit: string }[] {
	const slots = emptyExtras();
	for (const { slot, name, unit } of extras) slots[slot - 1] = { name, unit };
	return slots;
}

export const EMPTY_BENCHMARK: BenchmarkInput = {
	name: "",
	summary: "",
	category: "",
	new_category: "",
	url: "",
	task_count: "",
	metric: "",
	description: "",
	measure: "score",
	unit: "",
	better: "higher",
	extras: emptyExtras(),
	chart: "bars",
	method: "",
	timing: "",
};

export const EMPTY_ROW: ResultRow = {
	model: "",
	score: "",
	extras: Array.from({ length: EXTRA_SLOTS }, () => ""),
	setting: "",
	runs: "",
	low: "",
	high: "",
};

export const EMPTY_SCORE: ScoreInput = { ...EMPTY_ROW, run_date: "", source_url: "" };

/** The extra numbers in use, each with its slot. */
export function namedExtras(input: BenchmarkInput): ExtraNumber[] {
	return input.extras.flatMap(({ name, unit }, index) => (name ? [{ slot: index + 1, name, unit }] : []));
}

/** What the posting form says about results: the rows, and the day they were measured. */
export interface FirstResults {
	rows: ResultRow[];
	test_date: string;
}

export const NO_RESULTS: FirstResults = { rows: [], test_date: "" };

/** The filled-in rows of the posting form as results to save, all measured on the form's test date. */
export function firstScores(results: FirstResults): ScoreInput[] {
	return results.rows
		.filter((row) => row.model)
		.map((row) => ({ ...row, run_date: results.test_date, source_url: "" }));
}

/** How many result rows the posting form starts with, and how far "Add another model" can grow it. */
export const FIRST_RESULT_ROWS = 3;
export const MAX_RESULT_ROWS = 20;

/**
 * Characters that cannot be seen, or that flip the direction text is read in.
 * They are removed from everything people type, because they can make one
 * name look like another ("GPT-5" spelled backwards under the hood) or hide
 * text inside a post.
 */
const INVISIBLE =
	/[\u0080-\u009f\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu;

/** One line of text: control and invisible characters removed, runs of spaces collapsed. */
export function cleanLine(raw: string): string {
	return raw
		.replace(INVISIBLE, "")
		.replace(/[\u0000-\u001f\u007f]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function line(form: URLSearchParams, key: string): string {
	const raw = form.get(key);
	return typeof raw === "string" ? cleanLine(raw) : "";
}

/** Longer text: keeps line breaks, removes other control and invisible characters. */
function block(form: URLSearchParams, key: string): string {
	const raw = form.get(key);
	if (typeof raw !== "string") return "";
	return raw
		.replace(INVISIBLE, "")
		.replace(/\r\n?/g, "\n")
		.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

/** A plain email address in small letters, or null. Names, lists and comments around it are refused. */
export function readEmail(value: string): string | null {
	const email = value.trim().toLowerCase();
	const plain = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
	return email.length <= 254 && plain.test(email) ? email : null;
}

/** Accepts only ordinary web links. Returns the tidied link, or null. */
export function cleanUrl(value: string): string | null {
	if (value.length > 300) return null;
	let parsed: URL;
	try {
		parsed = new URL(value);
	} catch {
		return null;
	}
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
	if (!parsed.hostname.includes(".")) return null;
	if (parsed.username || parsed.password) return null;
	return parsed.href;
}

/** Turns a name into the short web address part, e.g. "Part-145 Q&A" -> "part-145-q-a". */
export function slugify(name: string): string {
	return name
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 60)
		.replace(/-+$/g, "");
}

/**
 * The same model is often written differently ("GPT 5", "gpt-5"). The key
 * ignores capitals, spaces and punctuation so those count as one model.
 */
export function modelKey(model: string): string {
	return model
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "");
}

/** The words a post uses when the author gives none are not the author's own, so they are not kept as such. */
function ownWords(metric: string): string {
	return Object.values(MEASURES).some((kind) => kind.name === metric) ? "" : metric;
}

/** One extra number as typed. A ready-made one gets its usual unit when none is given. */
function readExtra(form: URLSearchParams, slot: number): { name: string; unit: string } {
	const name = line(form, `extra${slot}_name`);
	const unit = line(form, `extra${slot}_unit`);
	if (!name) return { name: "", unit: "" };
	const ready = READY_EXTRAS.find((extra) => extra.name.toLowerCase() === name.toLowerCase());
	return { name, unit: unit || ready?.unit || "" };
}

export function readBenchmark(form: URLSearchParams): { input: BenchmarkInput; errors: Errors } {
	const picked = form.get("measure");
	const measure = isMeasure(picked) ? picked : "score";
	const kind = MEASURES[measure];
	const better = form.get("better");
	const input: BenchmarkInput = {
		name: line(form, "name"),
		summary: line(form, "summary"),
		category: line(form, "category"),
		new_category: line(form, "new_category"),
		url: line(form, "url"),
		task_count: line(form, "task_count"),
		metric: ownWords(line(form, "metric")),
		description: block(form, "description"),
		measure,
		unit: measure === "score" ? "" : line(form, "unit") || kind.unit,
		// Less time, less cost and fewer errors are always better. Only "something else" needs to be told.
		better: measure === "other" && (better === "higher" || better === "lower") ? better : kind.better,
		extras: Array.from({ length: EXTRA_SLOTS }, (_, index) => readExtra(form, index + 1)),
		chart: form.get("chart") === "dots" ? "dots" : "bars",
		method: line(form, "method"),
		timing: line(form, "timing"),
	};
	const errors: Errors = {};

	if (input.name.length < 3) errors.name = "Give the benchmark a name of at least 3 characters.";
	else if (input.name.length > 80) errors.name = "Keep the name under 80 characters.";

	if (input.summary.length < 10) errors.summary = "Say in one sentence what it tests (at least 10 characters).";
	else if (input.summary.length > 160) errors.summary = "Keep the one-line summary under 160 characters.";

	if (input.new_category) {
		if (input.new_category.length < 2 || input.new_category.length > 30) {
			errors.category = "A new category name needs 2 to 30 characters.";
		} else if (slugify(input.new_category).length < 2) {
			errors.category = "Use letters or numbers in the category name.";
		}
	} else if (!/^[a-z0-9-]{1,60}$/.test(input.category)) {
		errors.category = "Pick a category, or create your own.";
	}

	if (input.url) {
		const url = cleanUrl(input.url);
		if (url) input.url = url;
		else errors.url = "That link does not look right. It should start with https://";
	}

	if (input.task_count) {
		const n = Number(input.task_count);
		if (!/^\d{1,8}$/.test(input.task_count) || n < 1) {
			errors.task_count = "Use a whole number, for example 250. Leave it empty if you are not sure.";
		}
	}

	if (input.metric.length > 40) errors.metric = "Keep this under 40 characters, for example “% correct”.";

	if (input.description.length > 4000) errors.description = "Keep the description under 4,000 characters.";

	if (input.unit.length > 12) errors.unit = "Keep the unit under 12 characters, for example “s” or “$”.";
	input.extras.forEach(({ name, unit }, index) => {
		if (name.length > 40) errors[`extra${index + 1}`] = "Keep the name under 40 characters.";
		else if (unit.length > 12) errors[`extra${index + 1}`] = "Keep the unit under 12 characters.";
	});
	if (input.chart === "dots" && namedExtras(input).length === 0) {
		errors.chart = "A dot graph needs an extra number to go along the bottom. Name one above, or pick bars.";
	}
	if (input.method.length > 120) errors.method = "Keep this under 120 characters. More fits in the description.";
	if (input.timing.length > 120) errors.timing = "Keep this under 120 characters. More fits in the description.";

	return { input, errors };
}

/** "87,5 %" is read as 87.5. */
function tidyScore(raw: string): string {
	return raw.replace(",", ".").replace(/\s*%$/, "");
}

function modelProblem(model: string): string | null {
	if (!model) return "Name the AI model that was tested.";
	if (model.length > 80) return "Keep the model name under 80 characters.";
	if (modelKey(model).length < 2) return "Use letters or numbers in the model name.";
	return null;
}

/**
 * "0,42" is read as 0.42. "1,200" is left as it is, and so refused: it could
 * mean 1200 or 1.2, and guessing wrong would post a false result.
 */
function tidyNumber(raw: string): string {
	return /^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(raw) ? raw : raw.replace(",", ".");
}

/** A number other than a score: zero or more, written plainly. */
function isPlainNumber(value: string): boolean {
	return /^\d{1,12}(\.\d{1,6})?$/.test(value) && Number.isFinite(Number(value));
}

function scoreProblem(score: string): string | null {
	const value = Number(score);
	if (!/^\d{1,3}(\.\d{1,4})?$/.test(score) || !Number.isFinite(value) || value > 100) {
		return "Enter the score as a number from 0 to 100, for example 87.5";
	}
	return null;
}

/**
 * The latest day a test can have been run on: today's date in the part of the
 * world where the day starts first. Using the server's own date would refuse
 * "today" from people east of it in the first hours of their day.
 */
export function today(): string {
	return new Date(Date.now() + 14 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Every result carries the day it was measured: a real date, not in the future. */
function testDateProblem(value: string, latest: string): string | null {
	if (!value) return "Pick the day the test was run.";
	const real =
		/^\d{4}-\d{2}-\d{2}$/.test(value) &&
		!Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
		new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
	if (!real) return "Use a real date.";
	if (value > latest) return "The test date cannot be in the future.";
	if (value < "2015-01-01") return "That date looks too old. Check the year.";
	return null;
}

/** What the results of a post are checked against. */
export type ResultRules = Pick<BenchmarkInput, "measure" | "extras">;

/** Reads one result. On the posting form every row has its own number at the end of the field names. */
function readRow(form: URLSearchParams, rules: ResultRules, ending = ""): ResultRow {
	const read = (key: string) => line(form, key + ending);
	const tidy = rules.measure === "score" ? tidyScore : tidyNumber;
	return {
		model: read("model"),
		score: tidy(read("score")),
		// A number for a slot that has no name belongs to nothing, so it is dropped.
		extras: rules.extras.map(({ name }, index) => (name ? tidyNumber(read(`extra${index + 1}`)) : "")),
		setting: read("setting"),
		runs: read("runs"),
		low: tidy(read("low")),
		high: tidy(read("high")),
	};
}

/** What needs fixing in a result, by field. Only the model and its main result are needed. */
function rowProblems(row: ResultRow, rules: ResultRules): Errors {
	const errors: Errors = {};
	const add = (key: string, problem: string | null) => {
		if (problem) errors[key] = problem;
	};
	const main = (value: string) =>
		rules.measure === "score"
			? scoreProblem(value)
			: isPlainNumber(value)
				? null
				: "Enter the result as a plain number, zero or more, without the unit and without commas, for example 1200 or 12.5";
	add("model", modelProblem(row.model));
	add("score", main(row.score));
	rules.extras.forEach(({ name }, index) => {
		const value = row.extras[index];
		if (value && !isPlainNumber(value)) {
			errors[`extra${index + 1}`] = `Enter “${name}” as a plain number, without the unit and without commas, for example 0.42`;
		}
	});
	if (row.setting.length > 60) errors.setting = "Keep the setting under 60 characters.";
	if (row.runs && !/^[1-9]\d{0,5}$/.test(row.runs)) errors.runs = "Enter the number of runs as a whole number, for example 3";
	if (row.low || row.high) {
		if (!row.low || !row.high) errors.low = "Give both the lowest and the highest result, or neither.";
		else if (main(row.low) || main(row.high)) errors.low = "Enter the lowest and the highest result as plain numbers, like the result itself.";
		else if (!errors.score && !(Number(row.low) <= Number(row.score) && Number(row.score) <= Number(row.high))) {
			errors.low = "The result should lie between the lowest and the highest.";
		}
	}
	return errors;
}

/**
 * Reads the results part of the posting form: the rows and their test date.
 * A row left completely empty is skipped, but at least one row must be filled
 * in. `latest` is the latest day a test can have been run on.
 */
export function readFirstResults(
	form: URLSearchParams,
	latest: string,
	benchmark: ResultRules & { chart: Chart },
): { results: FirstResults; errors: Errors } {
	const asked = Number.parseInt(form.get("rows") ?? "", 10);
	const count = Math.min(Math.max(Number.isFinite(asked) ? asked : 0, FIRST_RESULT_ROWS), MAX_RESULT_ROWS);
	const rows: ResultRow[] = [];
	const errors: Errors = {};
	let filled = 0;
	for (let n = 1; n <= count; n++) {
		const row = readRow(form, benchmark, `_${n}`);
		rows.push(row);
		if (![row.model, row.score, ...row.extras, row.setting, row.runs, row.low, row.high].some(Boolean)) continue;
		filled++;
		const [problem] = Object.values(rowProblems(row, benchmark));
		if (problem) errors[`result_${n}`] = problem;
	}
	if (filled === 0) errors.results = "Add at least one result: an AI model and what it got.";
	else if (benchmark.chart === "dots") {
		const bottom = benchmark.extras.findIndex((extra) => extra.name);
		if (bottom >= 0 && !rows.some((row) => row.extras[bottom])) {
			errors.results = `The dot graph needs “${benchmark.extras[bottom]?.name}” for at least one model. Add it, or pick bars.`;
		}
	}
	const test_date = line(form, "test_date");
	const dateError = testDateProblem(test_date, latest);
	if (dateError) errors.test_date = dateError;
	return { results: { rows, test_date }, errors };
}

/** Reads one result with its own test date and evidence link, as added to a post that exists. */
export function readScore(
	form: URLSearchParams,
	latest: string,
	rules: ResultRules,
): { input: ScoreInput; errors: Errors } {
	const row = readRow(form, rules);
	const input: ScoreInput = { ...row, run_date: line(form, "run_date"), source_url: line(form, "source_url") };
	const errors = rowProblems(row, rules);

	const dateError = testDateProblem(input.run_date, latest);
	if (dateError) errors.run_date = dateError;

	if (input.source_url) {
		const url = cleanUrl(input.source_url);
		if (url) input.source_url = url;
		else errors.source_url = "That link does not look right. It should start with https://";
	}

	return { input, errors };
}
