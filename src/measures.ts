// What a benchmark can measure, and how its numbers are written and compared.

export type Measure = "score" | "time" | "cost" | "errors" | "other";
export type Better = "higher" | "lower";

interface MeasureKind {
	/** What the posting form calls it. */
	choice: string;
	/** What a post calls the main result when its author gives no words of their own. */
	name: string;
	/** The unit used when the author leaves it empty. */
	unit: string;
	/** Which way is better. For "other" the author says so; this is the answer already picked. */
	better: Better;
}

export const MEASURES: Record<Measure, MeasureKind> = {
	score: { choice: "Score, 0 to 100", name: "Score", unit: "", better: "higher" },
	time: { choice: "Time", name: "Time", unit: "s", better: "lower" },
	cost: { choice: "Cost", name: "Cost", unit: "$", better: "lower" },
	errors: { choice: "Errors", name: "Errors", unit: "", better: "lower" },
	other: { choice: "Something else", name: "Result", unit: "", better: "higher" },
};

export const MEASURE_KINDS = Object.keys(MEASURES) as Measure[];

export function isMeasure(value: string | null): value is Measure {
	return value !== null && Object.hasOwn(MEASURES, value);
}

/** Up to this many more numbers can go with every result. */
export const EXTRA_SLOTS = 4;

/** One of those numbers, such as the cost of a task. Results keep their values by slot (1 to 4). */
export interface ExtraNumber {
	slot: number;
	name: string;
	unit: string;
}

/** Ready-made extra numbers the form suggests, with the unit used when none is typed. */
export const READY_EXTRAS = [
	{ name: "Time per task", unit: "s" },
	{ name: "Cost per task", unit: "$" },
	{ name: "Same answer when repeated", unit: "%" },
];

/** What a main result is: enough to write it down, draw it and rank it. */
export interface MainResult {
	measure: Measure;
	unit: string;
	better: Better;
}

/** Best first: a comparison for two main results. */
export function compareResults(better: Better): (a: number, b: number) => number {
	return better === "lower" ? (a, b) => a - b : (a, b) => b - a;
}

/** The number as its author typed it, with commas between the thousands. */
export function plainNumber(value: number): string {
	return value.toLocaleString("en-GB", { maximumFractionDigits: 6 });
}

export function withUnit(number: string, unit: string): string {
	if (!unit) return number;
	if (/^[$€£¥]$/.test(unit)) return `${unit}${number}`;
	return unit === "%" ? `${number}%` : `${number} ${unit}`;
}

/** Scores are rounded to one decimal; any other result is shown as typed, with its unit. */
export function formatResult(value: number, main: MainResult): string {
	return main.measure === "score" ? String(Number(value.toFixed(1))) : withUnit(plainNumber(value), main.unit);
}

/** The value a full-length bar stands for: 100 for scores, otherwise the largest number shown. */
export function fullBar(values: number[], main: MainResult): number {
	return main.measure === "score" ? 100 : Math.max(0, ...values);
}

/** How long a bar is, in whole hundredths. Anything above zero stays visible. */
export function barLength(value: number, full: number): number {
	if (!(value > 0) || !(full > 0)) return 0;
	return Math.max(1, Math.min(100, Math.round((value / full) * 100)));
}

/** "Cost per task ($)": a name with its unit, for the side of a graph. */
export function nameWithUnit(name: string, unit: string): string {
	return unit ? `${name} (${unit})` : name;
}
