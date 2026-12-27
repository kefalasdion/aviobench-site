// The dot graph of a post: which results are on it and where. The page and the picture
// of a post each draw it in their own way from this.

import type { Benchmark, ExtraValues } from "./db";
import type { ExtraNumber } from "./measures";

/** How many dots carry their place number. Results further down are drawn as small plain dots. */
export const NUMBERED_DOTS = 12;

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

/** A result on a dot graph: its main result, the number along the bottom, and its place among the post's results. */
export interface Point {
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
export function dotGraph(b: Benchmark, results: { score: number; extras: ExtraValues }[]): { points: Point[]; bottom: ExtraNumber } | null {
	const bottom = b.chart === "dots" ? b.extras[0] : undefined;
	if (!bottom) return null;
	const points = pointsOf(results, bottom);
	// A dot graph needs at least one result with a number for the bottom; otherwise the bars are shown.
	return points.length > 0 ? { points, bottom } : null;
}

export const SCORE_SCALE: Scale = {
	place: (value) => value,
	ticks: [0, 25, 50, 75, 100].map((n) => ({ at: n, label: String(n) })),
};
