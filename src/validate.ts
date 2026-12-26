// Checks what people type into the two forms. Returns cleaned values plus
// one plain-language message per field that needs fixing.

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
	/** How the post's graph is drawn: "bars", or "dots" (score against a second number). */
	chart: Chart;
	/** For a dot graph: what the second number is, e.g. "Cost per task ($)". */
	x_label: string;
}

export type Chart = "bars" | "dots";

export interface ScoreInput {
	model: string;
	score: string;
	/** The second number, on a post drawn as dots. Empty otherwise. */
	x_value: string;
	run_date: string;
	source_url: string;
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
	chart: "bars",
	x_label: "",
};

export const EMPTY_SCORE: ScoreInput = { model: "", score: "", x_value: "", run_date: "", source_url: "" };

/** A result typed on the posting form: one AI model, its score and, for a dot graph, its second number. */
export interface ResultRow {
	model: string;
	score: string;
	x: string;
}

/** What the posting form says about results: the rows, and the day they were measured. */
export interface FirstResults {
	rows: ResultRow[];
	test_date: string;
}

export const NO_RESULTS: FirstResults = { rows: [], test_date: "" };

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

/** Accepts only ordinary web links. Returns the tidied link, or null. */
/** A plain email address in small letters, or null. Names, lists and comments around it are refused. */
export function readEmail(value: string): string | null {
	const email = value.trim().toLowerCase();
	const plain = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
	return email.length <= 254 && plain.test(email) ? email : null;
}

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

export function readBenchmark(form: URLSearchParams): { input: BenchmarkInput; errors: Errors } {
	const input: BenchmarkInput = {
		name: line(form, "name"),
		summary: line(form, "summary"),
		category: line(form, "category"),
		new_category: line(form, "new_category"),
		url: line(form, "url"),
		task_count: line(form, "task_count"),
		metric: line(form, "metric"),
		description: block(form, "description"),
		chart: form.get("chart") === "dots" ? "dots" : "bars",
		x_label: line(form, "x_label"),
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

	if (!input.url) errors.url = "Add the link where people can find the benchmark.";
	else {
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

	if (input.chart === "dots") {
		if (input.x_label.length < 2) errors.x_label = "Say what the second number is, for example “Cost per task ($)”.";
		else if (input.x_label.length > 40) errors.x_label = "Keep this under 40 characters.";
	} else {
		// Bars have no second number, so nothing typed for it is kept.
		input.x_label = "";
	}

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

/** "0,42" is read as 0.42. */
function tidyNumber(raw: string): string {
	return raw.replace(",", ".");
}

/** The second number of a dot graph: zero or more, written plainly. */
function secondNumberProblem(value: string): string | null {
	if (!value) return "Add the second number for this model.";
	if (!/^\d{1,9}(\.\d{1,6})?$/.test(value) || !Number.isFinite(Number(value))) {
		return "Enter the second number plainly, without units, for example 0.42";
	}
	return null;
}

function scoreProblem(score: string): string | null {
	const value = Number(score);
	if (!/^\d{1,3}(\.\d{1,4})?$/.test(score) || !Number.isFinite(value) || value > 100) {
		return "Enter the score as a number from 0 to 100, for example 87.5";
	}
	return null;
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

/**
 * Reads the results part of the posting form: the rows and their test date.
 * A row left completely empty is skipped, but at least one row must be filled
 * in. `latest` is the latest day a test can have been run on.
 */
export function readFirstResults(
	form: URLSearchParams,
	latest: string,
	chart: Chart,
): { results: FirstResults; errors: Errors } {
	const asked = Number.parseInt(form.get("rows") ?? "", 10);
	const count = Math.min(Math.max(Number.isFinite(asked) ? asked : 0, FIRST_RESULT_ROWS), MAX_RESULT_ROWS);
	const rows: ResultRow[] = [];
	const errors: Errors = {};
	let filled = 0;
	for (let n = 1; n <= count; n++) {
		const row: ResultRow = {
			model: line(form, `model_${n}`),
			score: tidyScore(line(form, `score_${n}`)),
			// Only a dot graph has a second number; on bars whatever was typed there is dropped.
			x: chart === "dots" ? tidyNumber(line(form, `x_${n}`)) : "",
		};
		rows.push(row);
		if (!row.model && !row.score && !row.x) continue;
		filled++;
		const problem =
			modelProblem(row.model) ?? scoreProblem(row.score) ?? (chart === "dots" ? secondNumberProblem(row.x) : null);
		if (problem) errors[`result_${n}`] = problem;
	}
	if (filled === 0) errors.results = "Add at least one result: an AI model and its score.";
	const test_date = line(form, "test_date");
	const dateError = testDateProblem(test_date, latest);
	if (dateError) errors.test_date = dateError;
	return { results: { rows, test_date }, errors };
}

export function readScore(
	form: URLSearchParams,
	latest: string,
	chart: Chart,
): { input: ScoreInput; errors: Errors } {
	const input: ScoreInput = {
		model: line(form, "model"),
		score: tidyScore(line(form, "score")),
		x_value: chart === "dots" ? tidyNumber(line(form, "x_value")) : "",
		run_date: line(form, "run_date"),
		source_url: line(form, "source_url"),
	};
	const errors: Errors = {};

	const modelError = modelProblem(input.model);
	if (modelError) errors.model = modelError;
	const scoreError = scoreProblem(input.score);
	if (scoreError) errors.score = scoreError;
	if (chart === "dots") {
		const secondError = secondNumberProblem(input.x_value);
		if (secondError) errors.x_value = secondError;
	}

	const dateError = testDateProblem(input.run_date, latest);
	if (dateError) errors.run_date = dateError;

	if (input.source_url) {
		const url = cleanUrl(input.source_url);
		if (url) input.source_url = url;
		else errors.source_url = "That link does not look right. It should start with https://";
	}

	return { input, errors };
}
