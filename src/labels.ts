// Small pieces of text, and the logo, shared by the pages and by the picture of a post.

import type { Benchmark } from "./db";
import { html } from "./html";

export function regNo(id: number): string {
	return `AB-${String(id).padStart(4, "0")}`;
}

/** "Model A · high thinking": the model, and what tells this result apart from its others. */
export function modelLabel(result: { model: string; setting: string }): string {
	return result.setting ? `${result.model} · ${result.setting}` : result.model;
}

/** The same for the small cards of the feed, where room is short: the setting only when the model is there twice. */
export function cardLabel(result: { model: string; setting: string }, shown: { model: string }[]): string {
	return shown.filter((other) => other.model === result.model).length > 1 ? modelLabel(result) : result.model;
}

export function plural(n: number, one: string, many: string): string {
	return `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
}

/** The small line above a post's name. Where the shortest bar wins, it says so. */
export function kicker(b: Benchmark, number: string): string {
	return [number, b.metric, b.better === "lower" ? "lower is better" : ""].filter(Boolean).join(" · ");
}

// The mark is a windsock in a light wind: the airfield's own measuring instrument,
// whose stripes are also the bars of a results chart. Drawn on a 64 x 64 grid by
// brand/marks.py; the same shapes are in public/favicon.svg and brand/.
export const MARK_SHAPES = {
	ink: html`<path d="M11.6 59.2V7.1a2.3 2.3 0 0 1 4.6 0V59.2z" />
		<path d="M31.97 8.19C34.26 8.62 36.5 9.13 38.66 9.72C40.82 10.31 42.91 10.98 44.93 11.74C46.95 12.49 48.89 13.31 50.75 14.22C52.62 15.12 54.4 16.1 56.1 17.15C57.2 17.51 57.11 20.8 55.88 24.49C54.65 28.18 52.75 30.87 51.65 30.5C50.08 30.46 48.51 30.49 46.93 30.59C45.35 30.69 43.76 30.86 42.15 31.09C40.54 31.32 38.92 31.61 37.27 31.97C35.62 32.32 33.95 32.74 32.26 33.21C34.33 33.19 35.95 27.57 35.87 20.66C35.79 13.75 34.04 8.16 31.97 8.19Z" />`,
	signal: html`<path fill-rule="evenodd" d="M22.13 6.88C23.06 6.95 23.98 7.04 24.9 7.14C25.81 7.24 26.72 7.36 27.61 7.48C28.51 7.61 29.4 7.74 30.28 7.89C31.16 8.04 32.03 8.2 32.89 8.37C34.93 8.36 36.6 13.88 36.62 20.69C36.63 27.5 34.98 33.02 32.94 33.03C32.3 33.2 31.66 33.38 31.01 33.57C30.36 33.76 29.71 33.96 29.06 34.17C28.4 34.38 27.74 34.6 27.08 34.82C26.41 35.05 25.75 35.28 25.07 35.52C22.7 35.77 20.12 29.55 19.3 21.64C18.49 13.73 19.75 7.12 22.13 6.88ZM22.4 9.56C23.29 9.47 24.55 14.61 25.21 21.03C25.87 27.46 25.69 32.75 24.8 32.84C23.91 32.93 22.65 27.79 21.99 21.37C21.33 14.94 21.51 9.65 22.4 9.56Z" />
		<path d="M40.23 10.17C41.03 10.41 41.82 10.66 42.61 10.92C43.39 11.18 44.17 11.45 44.93 11.74C45.69 12.02 46.45 12.31 47.19 12.62C47.93 12.93 48.66 13.24 49.38 13.57C50.8 13.87 51.14 17.94 50.14 22.67C49.15 27.39 47.19 30.98 45.78 30.68C45.18 30.73 44.57 30.79 43.97 30.86C43.37 30.93 42.76 31 42.15 31.09C41.54 31.18 40.93 31.27 40.32 31.38C39.71 31.48 39.09 31.6 38.47 31.72C40.26 31.87 42.1 27.16 42.58 21.21C43.07 15.26 42.01 10.31 40.23 10.17ZM55.41 16.73C56.05 17.11 56.67 17.5 57.28 17.9C57.9 18.29 58.5 18.7 59.09 19.12C59.67 19.54 60.25 19.96 60.82 20.4C61.38 20.83 61.94 21.27 62.48 21.72C63.25 22.1 62.86 24.5 61.6 27.08C60.35 29.66 58.7 31.45 57.92 31.08C57.35 30.98 56.78 30.9 56.2 30.83C55.63 30.76 55.05 30.71 54.48 30.66C53.9 30.61 53.32 30.57 52.75 30.54C52.17 30.52 51.59 30.5 51.01 30.49C52.16 30.85 54.06 28.07 55.28 24.27C56.49 20.47 56.55 17.09 55.41 16.73Z" />`,
};
