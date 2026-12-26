// Putting a new post on the site, apart from any page or form: the limits that
// apply to an account, and saving a post together with its first results.

import type { User } from "./auth";
import {
	addScores,
	countBenchmarksBy,
	countRecentBenchmarksBy,
	createBenchmark,
	deleteBenchmark,
	MAX_BENCHMARKS_PER_USER,
	MAX_NEW_POSTS_PER_DAY,
	resolveCategory,
} from "./db";
import type { BenchmarkInput, ScoreInput } from "./validate";

/** Why an account cannot post right now, in words for the person. */
export interface Refusal {
	status: 403 | 429;
	heading: string;
	text: string;
}

/** A GitHub account must be this old before it can post. Throwaway spam accounts are new. */
const MIN_ACCOUNT_AGE_DAYS = 3;

/**
 * The limits that keep spam out: a blocked account, one that is too new, and
 * one that has already posted its share. Null when the account can post. The
 * limits on age and number do not apply to the site's owner.
 */
export async function postingRefusal(env: Env, user: User): Promise<Refusal | null> {
	if (user.blocked) {
		return {
			status: 403,
			heading: "This account cannot post",
			text: "This account has been blocked from posting on AvioBench.",
		};
	}
	if (user.isAdmin) return null;
	const made = user.github_created_at ? Date.parse(user.github_created_at) : Number.NaN;
	if (Number.isFinite(made)) {
		const opens = made + MIN_ACCOUNT_AGE_DAYS * 24 * 60 * 60 * 1000;
		if (opens > Date.now()) {
			const day = new Date(opens).toLocaleDateString("en-GB", {
				day: "numeric",
				month: "long",
				year: "numeric",
				timeZone: "UTC",
			});
			return {
				status: 403,
				heading: "Your GitHub account is new",
				text: `To keep spam out, a GitHub account can post here once it is ${MIN_ACCOUNT_AGE_DAYS} days old. Yours can post from ${day}.`,
			};
		}
	}
	if ((await countRecentBenchmarksBy(env, user.id)) >= MAX_NEW_POSTS_PER_DAY) {
		return {
			status: 429,
			heading: "That is enough for one day",
			text: `To keep spam out, one account can post up to ${MAX_NEW_POSTS_PER_DAY} benchmarks in 24 hours. Please come back tomorrow.`,
		};
	}
	if ((await countBenchmarksBy(env, user.id)) >= MAX_BENCHMARKS_PER_USER) {
		return {
			status: 429,
			heading: "You have reached the limit",
			text: `One account can post up to ${MAX_BENCHMARKS_PER_USER} benchmarks. Delete one you no longer need, or get in touch.`,
		};
	}
	return null;
}

export type Published = { ok: true; slug: string; id: number } | { ok: false; reason: "no-category" | "not-saved" };

/**
 * Saves a checked post and its first results, or nothing at all. Each result
 * carries its own test date and, if there is one, its own evidence link.
 */
export async function publishBenchmark(
	env: Env,
	userId: number,
	input: BenchmarkInput,
	results: ScoreInput[],
): Promise<Published> {
	const categoryId = await resolveCategory(env, input);
	if (categoryId === null) return { ok: false, reason: "no-category" };
	const { slug, id } = await createBenchmark(env, userId, categoryId, input);
	try {
		await addScores(env, id, results);
	} catch (error) {
		// A post is never left without results: take it back and ask the author to try again.
		console.error(JSON.stringify({ message: "the first results of a post were not saved", slug, error: String(error) }));
		await deleteBenchmark(env, id);
		return { ok: false, reason: "not-saved" };
	}
	return { ok: true, slug, id };
}
