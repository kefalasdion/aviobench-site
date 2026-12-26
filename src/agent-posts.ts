// Turns what an agent sends into the same things the website's forms produce, and
// checks them with the same rules (src/validate.ts), so a post is the same post
// whichever way it came. Also writes a post out as plain text for the developer.

import { z } from "zod";
import {
	type Benchmark,
	extraValues,
	knownSpellings,
	listCategoryChoices,
	metricName,
	peekCategory,
	type Score,
} from "./db";
import { compareResults, EXTRA_SLOTS, formatResult, MEASURE_KINDS, type MainResult, plainNumber, withUnit } from "./measures";
import {
	type BenchmarkInput,
	type Errors,
	extraSlots,
	MAX_RESULT_ROWS,
	modelKey,
	namedExtras,
	readBenchmark,
	readScore,
	type ResultRules,
	type ScoreInput,
	today,
} from "./validate";

// ---------- What an agent may send ----------

const DETAILS = {
	name: z.string().describe("Name of the benchmark, 3 to 80 characters."),
	summary: z.string().describe("One sentence on what it tests, 10 to 160 characters."),
	category: z.string().optional().describe("A category from get_posting_options, by slug or name. Leave out when giving new_category."),
	new_category: z.string().optional().describe("Name of a new category, 2 to 30 characters, only when none of the existing ones fits."),
	url: z.string().optional().describe("Link to the benchmark or to a clear description of it."),
	description: z.string().optional().describe("Longer text, up to 4,000 characters. Plain text, no formatting."),
	task_count: z.number().optional().describe("How many tasks or questions the benchmark has."),
	metric: z.string().optional().describe("What the main result means, in a few words, such as '% correct'. Up to 40 characters."),
	chart: z.enum(["bars", "dots"]).optional().describe("bars (default), or dots: the main result against the first extra number."),
	method: z.string().optional().describe("How the test was run, up to 120 characters."),
	timing: z.string().optional().describe("What was timed, up to 120 characters."),
};

const EXTRA = z.strictObject({
	name: z.string().describe("Such as 'Cost per task'. Up to 40 characters."),
	unit: z.string().optional().describe("Such as '$' or 's'. Up to 12 characters."),
});

export const NEW_BENCHMARK = z.strictObject({
	...DETAILS,
	measure: z
		.enum(MEASURE_KINDS as [string, ...string[]])
		.optional()
		.describe("What the main result is. score (default): 0 to 100, higher is better. time, cost, errors: lower is better. other: say with 'better' which way is better."),
	unit: z.string().optional().describe("Unit of the main result, up to 12 characters. Not used for score. Default: s for time, $ for cost."),
	better: z.enum(["higher", "lower"]).optional().describe("Only for measure 'other'."),
	extra_numbers: z.array(EXTRA).max(EXTRA_SLOTS).optional().describe("Up to four more numbers measured for the models, such as cost or time per task."),
});

const NAMES_OF_EXTRAS = "By name, exactly as in the benchmark's extra_numbers.";

export const RESULTS = z
	.array(
		z.strictObject({
			model: z.string().describe("Name of the AI model tested. Use the spelling from get_posting_options when the model is there."),
			result: z.number().describe("The main result, in the benchmark's unit. At most 4 decimals for a score and 6 for anything else."),
			test_date: z.string().describe("The day the test was run, as YYYY-MM-DD. Ask the developer if you do not know it; never guess."),
			extra_numbers: z.record(z.string(), z.number()).optional().describe(NAMES_OF_EXTRAS),
			setting: z.string().optional().describe("What tells two results of one model apart, such as 'high thinking'. Up to 60 characters."),
			runs: z.number().optional().describe("How many times the test was run."),
			lowest: z.number().optional().describe("Lowest result of those runs. Give highest as well."),
			highest: z.number().optional().describe("Highest result of those runs."),
			evidence_url: z.string().optional().describe("Link to the evidence for this result."),
		}),
	)
	.min(1)
	.max(MAX_RESULT_ROWS);

export const CHANGES = z.strictObject({
	...Object.fromEntries(Object.entries(DETAILS).map(([key, field]) => [key, field.optional()])),
	add_extra_numbers: z.array(EXTRA).optional().describe("More numbers that can go with results from now on. A post has at most four."),
} as { [K in keyof typeof DETAILS]: z.ZodOptional<z.ZodType<z.output<(typeof DETAILS)[K]>>> } & {
	add_extra_numbers: z.ZodOptional<z.ZodArray<typeof EXTRA>>;
});

type NewBenchmark = z.output<typeof NEW_BENCHMARK>;
type Results = z.output<typeof RESULTS>;
type Changes = z.output<typeof CHANGES>;

/** Something the agent has to put right, and where. */
export interface Problem {
	where: string;
	problem: string;
}

// ---------- Checking it ----------

/** The names agents use for fields that are called something else on the form. */
const FIELD_NAMES: Errors = { score: "result", run_date: "test_date", source_url: "evidence_url", low: "lowest, highest" };

function problems(errors: Errors, where = ""): Problem[] {
	return Object.entries(errors).map(([field, problem]) => ({
		where: where + (/^extra\d$/.test(field) ? "extra_numbers" : (FIELD_NAMES[field] ?? field)),
		problem,
	}));
}

function fill(form: URLSearchParams, values: Record<string, string | number | null | undefined>): void {
	for (const [key, value] of Object.entries(values)) {
		if (value !== undefined && value !== null) form.set(key, String(value));
	}
}

function fillExtras(form: URLSearchParams, extras: { name: string; unit?: string }[]): void {
	extras.forEach(({ name, unit }, index) => fill(form, { [`extra${index + 1}_name`]: name, [`extra${index + 1}_unit`]: unit }));
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Agents may name a category the way people see it; the form works with its web-address name. */
async function categorySlug(env: Env, wanted: string | undefined): Promise<string | undefined> {
	if (wanted === undefined) return undefined;
	const choices = await listCategoryChoices(env);
	return choices.find((choice) => choice.slug === wanted || sameName(choice.name, wanted))?.slug ?? wanted;
}

const NO_CATEGORY: Problem = {
	where: "category",
	problem: "There is no such category. Use one from get_posting_options, or give new_category.",
};

export function readResults(results: Results, rules: ResultRules): { scores: ScoreInput[]; problems: Problem[] } {
	const found: Problem[] = [];
	const scores = results.map((result, index) => {
		const where = `results[${index}].`;
		const form = new URLSearchParams();
		fill(form, {
			model: result.model,
			score: result.result,
			setting: result.setting,
			runs: result.runs,
			low: result.lowest,
			high: result.highest,
			run_date: result.test_date,
			source_url: result.evidence_url,
		});
		for (const [name, value] of Object.entries(result.extra_numbers ?? {})) {
			const slot = rules.extras.findIndex((extra) => extra.name && sameName(extra.name, name));
			if (slot >= 0) form.set(`extra${slot + 1}`, String(value));
			else found.push({ where: `${where}extra_numbers`, problem: `The benchmark has no extra number called “${name}”.` });
		}
		const { input, errors } = readScore(form, today(), rules);
		found.push(...problems(errors, where));
		return input;
	});
	return { scores, problems: found };
}

/** A post ready to be saved, in the one form it is both shown and saved in. */
export interface ReadyPost {
	input: BenchmarkInput;
	scores: ScoreInput[];
}

export async function readPost(
	env: Env,
	benchmark: NewBenchmark,
	results: Results,
): Promise<{ post: ReadyPost; category: string; problems: Problem[] }> {
	const { extra_numbers = [], category, ...details } = benchmark;
	const form = new URLSearchParams();
	fill(form, { ...details, category: await categorySlug(env, category) });
	fillExtras(form, extra_numbers);
	const { input, errors } = readBenchmark(form);
	const found = problems(errors);
	const { scores, problems: inResults } = readResults(results, input);
	found.push(...inResults);

	const bottom = input.extras.findIndex((extra) => extra.name);
	if (input.chart === "dots" && bottom >= 0 && !scores.some((score) => score.extras[bottom])) {
		found.push({ where: "results", problem: `A dot graph needs “${input.extras[bottom]?.name}” for at least one model.` });
	}
	const place = errors.category ? null : await peekCategory(env, input);
	if (!errors.category && !place) found.push(NO_CATEGORY);

	// A model already on the site keeps the spelling in use there. Doing that here
	// means the developer sees the very names that will be saved.
	const spellings = await knownSpellings(env, scores.map((score) => modelKey(score.model)));
	for (const score of scores) {
		const key = modelKey(score.model);
		if (!spellings.has(key)) spellings.set(key, score.model);
		score.model = spellings.get(key) ?? score.model;
	}
	return { post: { input, scores }, category: place?.name ?? "", problems: found };
}

/** A post's details with some of them changed. What the agent does not mention stays as it is. */
export async function readChanges(
	env: Env,
	benchmark: Benchmark,
	changes: Changes,
): Promise<{ input: BenchmarkInput; problems: Problem[] }> {
	const { add_extra_numbers = [], category, new_category, ...details } = changes;
	const form = new URLSearchParams();
	fill(form, {
		name: benchmark.name,
		summary: benchmark.summary,
		url: benchmark.url,
		task_count: benchmark.task_count,
		metric: benchmark.metric,
		description: benchmark.description,
		chart: benchmark.chart,
		method: benchmark.method,
		timing: benchmark.timing,
		...Object.fromEntries(Object.entries(details).filter(([, value]) => value !== undefined)),
		category: (await categorySlug(env, category)) ?? benchmark.category_slug,
		new_category,
		// What the results mean is not for an agent to change once they are published.
		measure: benchmark.measure,
		unit: benchmark.unit,
		better: benchmark.better,
	});
	const found: Problem[] = [];
	const extras = extraSlots(benchmark.extras);
	for (const { name, unit = "" } of add_extra_numbers) {
		const free = extras.findIndex((extra) => !extra.name);
		if (extras.some((extra) => extra.name && sameName(extra.name, name))) continue;
		if (free < 0) found.push({ where: "add_extra_numbers", problem: `A post has at most ${EXTRA_SLOTS} extra numbers.` });
		else extras[free] = { name, unit };
	}
	fillExtras(form, extras);
	const { input, errors } = readBenchmark(form);
	found.push(...problems(errors));
	if (!errors.category && !(await peekCategory(env, input))) found.push(NO_CATEGORY);
	return { input, problems: found };
}

/** The results that are not on the post yet. Sending the same ones twice adds them once. */
export function onlyNew(scores: ScoreInput[], existing: Score[]): ScoreInput[] {
	const mark = (model: string, rest: unknown[]) => JSON.stringify([modelKey(model), ...rest]);
	const number = (typed: string) => (typed === "" ? null : Number(typed));
	const sorted = (extras: Record<string, number>) => Object.entries(extras).sort(([a], [b]) => a.localeCompare(b));
	const seen = new Set(
		existing.map((s) => mark(s.model, [s.score, s.setting, s.runs, s.low, s.high, s.run_date, s.source_url, sorted(s.extras)])),
	);
	return scores.filter((s) => {
		const own = mark(s.model, [
			Number(s.score),
			s.setting,
			number(s.runs),
			number(s.low),
			number(s.high),
			s.run_date || null,
			s.source_url || null,
			sorted(extraValues(s.extras)),
		]);
		if (seen.has(own)) return false;
		seen.add(own);
		return true;
	});
}

// ---------- Writing it out ----------

function resultLine(score: ScoreInput, main: MainResult, input: BenchmarkInput): string {
	const parts = [`${score.model}${score.setting ? ` (${score.setting})` : ""}: ${formatResult(Number(score.score), main)}`];
	if (score.low) parts.push(`from ${formatResult(Number(score.low), main)} to ${formatResult(Number(score.high), main)}`);
	if (score.runs) parts.push(`${score.runs} ${score.runs === "1" ? "run" : "runs"}`);
	for (const { slot, name, unit } of namedExtras(input)) {
		const value = score.extras[slot - 1];
		if (value) parts.push(`${name} ${withUnit(plainNumber(Number(value)), unit)}`);
	}
	parts.push(`tested ${score.run_date}`);
	if (score.source_url) parts.push(score.source_url);
	return parts.join(", ");
}

/** The whole post as plain text, best result first, for the developer to read before it is posted. */
export function writeOut({ input, scores }: ReadyPost, category: string): string {
	const best = compareResults(input.better);
	const ranked = [...scores].sort((a, b) => best(Number(a.score), Number(b.score)));
	const lines = [
		input.name,
		input.summary,
		"",
		`Category: ${category}${input.new_category ? " (new)" : ""}`,
		`Main result: ${metricName(input)}, ${input.better} is better`,
		`Graph: ${input.chart}`,
	];
	const more: [string, string][] = [
		["Link", input.url],
		["Tasks", input.task_count],
		["How it was run", input.method],
		["What was timed", input.timing],
	];
	for (const [label, value] of more) if (value) lines.push(`${label}: ${value}`);
	lines.push("", "Results:", ...ranked.map((score, index) => `${index + 1}. ${resultLine(score, input, input)}`));
	if (input.description) lines.push("", "Description:", input.description);
	return lines.join("\n");
}
