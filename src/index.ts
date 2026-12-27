// AvioBench: a public feed of aviation AI benchmarks and their results.
// One Worker renders every page; the data lives in one D1 database.

import { AuthorizationError, type AuthRequest, authorizationErrorRedirect } from "@cloudflare/workers-oauth-provider";
import {
	agentRoutes,
	agentSignIn,
	clearAgentRecords,
	connectAgent,
	disconnectAgent,
	isAgentAddress,
	isProtected,
	listConnections,
} from "./agents";
import { asset } from "./assets";
import {
	currentUser,
	devLoginAllowed,
	endSession,
	fetchGithubProfile,
	getCookie,
	githubAuthorizeUrl,
	githubConfigured,
	isAdminId,
	randomToken,
	safeNext,
	sameSecret,
	setCookie,
	startSession,
	upsertUser,
	type User,
} from "./auth";
import {
	addModerator,
	addScore,
	blockUser,
	countReportedPosts,
	countScores,
	deleteBenchmark,
	deleteScore,
	dismissReports,
	extraValues,
	findUserByGithubId,
	getBenchmark,
	hasReported,
	isAppointedModerator,
	knownSpellings,
	largestResult,
	listCategoryChoices,
	listModelNames,
	listModerators,
	listOwners,
	listReportedPosts,
	listScores,
	listSlugs,
	loadFeed,
	loadMorePosts,
	loadModels,
	loadPostsBy,
	MAX_SCORES_PER_BENCHMARK,
	metricName,
	peekCategory,
	removeModerator,
	reportBenchmark,
	resolveCategory,
	updateBenchmark,
	type Benchmark,
	type Score,
} from "./db";
import { escapeHtml, type Html } from "./html";
import { compareResults, MEASURES } from "./measures";
import { cardSvg, drawPicture, fingerprint, graphSvg, pictureAddress, pictureAlt } from "./picture";
import { postingRefusal, publishBenchmark } from "./publish";
import { CONFIRM_DAYS, confirmSubscriber, isSubscriber, readKey, removeSubscriber, requestUpdates, sendUpdates } from "./updates";
import {
	EMPTY_BENCHMARK,
	EMPTY_ROW,
	EMPTY_SCORE,
	extraSlots,
	firstScores,
	MAX_RESULT_ROWS,
	modelKey,
	namedExtras,
	readBenchmark,
	readEmail,
	readFirstResults,
	readScore,
	today,
	type BenchmarkInput,
	type Errors,
	type FirstResults,
	NO_RESULTS,
	type ScoreInput,
} from "./validate";
import {
	aboutBody,
	allowBody,
	benchmarkBody,
	benchmarkFormBody,
	connectBody,
	emailLinkBody,
	homeBody,
	layout,
	messageBody,
	mineBody,
	moderationBody,
	modelsBody,
	moreBody,
	previewBody,
	previewSigninBody,
	type Script,
	subscribeBody,
} from "./views";

const CANONICAL_HOST = "aviobench.com";
const MAX_FORM_BYTES = 64 * 1024;

/** Where Cloudflare's "are you a person?" check (Turnstile) is served from. */
const PERSON_CHECK_HOST = "https://challenges.cloudflare.com";

/**
 * What a page may load. Everything comes from the site itself. The one
 * exception is a page that offers the "are you a person?" check, which may
 * also run Cloudflare's script for it and show it in a frame.
 */
function contentPolicy(personCheck = false): string {
	const script = personCheck ? `'self' ${PERSON_CHECK_HOST}` : "'self'";
	const frame = personCheck ? ` frame-src ${PERSON_CHECK_HOST};` : "";
	return `default-src 'none'; script-src ${script};${frame} connect-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;
}

const SECURITY_HEADERS: Record<string, string> = {
	"Content-Security-Policy": contentPolicy(),
	"X-Content-Type-Options": "nosniff",
	"X-Frame-Options": "DENY",
	"Referrer-Policy": "strict-origin-when-cross-origin",
	"Permissions-Policy": "camera=(), microphone=(), geolocation=()",
	// Other websites may not open this one in a linked window, or load its pages as their own parts.
	"Cross-Origin-Opener-Policy": "same-origin",
	"Cross-Origin-Resource-Policy": "same-origin",
};

/** Tells browsers to use the secure (https) address for a year, whatever link they are given. */
const HTTPS_ONLY = "max-age=31536000; includeSubDomains";

function isLocal(url: URL): boolean {
	return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
}

/** What every handler needs to know about the request in hand. */
interface Ctx {
	request: Request;
	/** "GET" or "POST". A HEAD request is answered like a GET. */
	method: string;
	env: Env;
	url: URL;
	path: string;
	secure: boolean;
	user: User | null;
	/** For moderators: how many reported posts are waiting. Otherwise 0. */
	openReports: number;
}

function page(
	c: Ctx,
	options: {
		title: string;
		description?: string;
		body: Html;
		status?: number;
		noindex?: boolean;
		scripts?: Script[];
		/** The picture shown when the link of this page is shared. */
		picture?: { address: string; alt: string };
		/** The page shows the "are you a person?" check, so it may load Cloudflare's script for it. */
		personCheck?: boolean;
	},
): Response {
	const document = layout({
		title: options.title,
		description: options.description,
		path: c.path,
		origin: c.url.origin,
		user: c.user,
		openReports: c.openReports,
		body: options.body,
		noindex: options.noindex,
		scripts: options.scripts,
		picture: options.picture,
	});
	const headers: Record<string, string> = {
		"Content-Type": "text/html; charset=utf-8",
		"Cache-Control": "private, no-cache",
	};
	if (options.personCheck) headers["Content-Security-Policy"] = contentPolicy(true);
	return new Response(document.value, { status: options.status ?? 200, headers });
}

function message(
	c: Ctx,
	status: number,
	heading: string,
	text: string,
	action?: { href: string; label: string },
): Response {
	return page(c, { title: heading, body: messageBody(heading, text, action), status, noindex: true });
}

function redirect(location: string, cookies: string[] = []): Response {
	const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
	for (const cookie of cookies) headers.append("Set-Cookie", cookie);
	return new Response(null, { status: 303, headers });
}

/**
 * True when one visitor address is hammering the sign-in or the forms faster
 * than a person would. The address comes from Cloudflare and cannot be faked;
 * the local preview and the automatic checks have none, so they are not limited.
 */
async function tooFast(c: Ctx): Promise<boolean> {
	const address = c.request.headers.get("CF-Connecting-IP");
	if (!address) return false;
	const signingIn = c.path === "/signin" || c.path.startsWith("/auth/") || c.path.startsWith("/authorize");
	if (!signingIn && c.method !== "POST") return false;
	try {
		const limiter = signingIn ? c.env.SIGNIN_LIMIT : c.env.FORM_LIMIT;
		return !(await limiter.limit({ key: address })).success;
	} catch (error) {
		// A fault in the limiter must never lock everybody out.
		console.error(JSON.stringify({ message: "speed limit check failed", error: String(error) }));
		return false;
	}
}

function notFound(c: Ctx): Response {
	return message(c, 404, "Page not found", "There is nothing at this address. It may have been removed.");
}

function methodNotAllowed(c: Ctx): Response {
	return message(c, 405, "That did not work", "This page cannot be used that way.");
}

/**
 * Protects every form from being submitted by another website: the browser
 * tells us where a form was sent from, and it must be this site.
 */
function crossSite(request: Request, url: URL): boolean {
	const origin = request.headers.get("Origin");
	if (origin) return origin !== url.origin;
	return request.headers.get("Sec-Fetch-Site") !== "same-origin";
}

/**
 * Reads a submitted form, refusing anything larger than a form on this site
 * could ever be. The size is checked while reading, not trusted from a header.
 */
async function readForm(request: Request): Promise<URLSearchParams | null> {
	const type = request.headers.get("Content-Type") ?? "";
	if (!type.startsWith("application/x-www-form-urlencoded")) return null;
	const declared = request.headers.get("Content-Length");
	if (declared !== null && !(Number(declared) <= MAX_FORM_BYTES)) return null;
	if (!request.body) return null;

	const reader = request.body.getReader();
	const decoder = new TextDecoder();
	let received = 0;
	let text = "";
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		received += value.byteLength;
		if (received > MAX_FORM_BYTES) {
			await reader.cancel();
			return null;
		}
		text += decoder.decode(value, { stream: true });
	}
	text += decoder.decode();
	return new URLSearchParams(text);
}

const BAD_FORM = "The form could not be read. Go back and try again.";

/**
 * Changing a post (its details and results) is for its author alone. Not even
 * the owner can do it, so every result on the site comes from the developer
 * whose name is on the post.
 */
function canEdit(user: User | null, benchmark: Benchmark): boolean {
	return !!user && !user.blocked && user.id === benchmark.user_id;
}

/** Deleting a post is for its author, and for the owner and the moderators. */
function canRemove(user: User | null, benchmark: Benchmark): boolean {
	return !!user && !user.blocked && (user.id === benchmark.user_id || user.isModerator);
}

function ownerGithubIds(env: Env): number[] {
	return env.ADMIN_GITHUB_IDS.split(",")
		.map((id) => Number(id.trim()))
		.filter((id) => Number.isInteger(id) && id > 0);
}

/** Sends a signed-out visitor to sign in first, and tells an account that cannot post now why not. */
async function mustPost(c: Ctx): Promise<Response | null> {
	if (!c.user) return redirect(`/signin?next=${encodeURIComponent(c.path)}`);
	const refusal = await postingRefusal(c.env, c.user);
	return refusal ? message(c, refusal.status, refusal.heading, refusal.text) : null;
}

/**
 * Asks Cloudflare whether the "are you a person?" check on a form was passed
 * (Turnstile). Anything unclear counts as no: a missing answer, an answer made
 * for another form or another website, or Cloudflare not replying.
 */
async function passedPersonCheck(c: Ctx, form: URLSearchParams, action: string): Promise<boolean> {
	const token = form.get("cf-turnstile-response") ?? "";
	const secret = c.env.TURNSTILE_SECRET;
	const hostnames = new Set(
		(c.env.TURNSTILE_HOSTNAMES ?? "")
			.split(",")
			.map((hostname) => hostname.trim())
			.filter(Boolean),
	);
	if (!secret || hostnames.size === 0) {
		console.error(JSON.stringify({ message: "person check is not set up: secret or hostnames missing" }));
		return false;
	}
	if (!token || token.length > 2048) return false;
	const fields = new URLSearchParams({ secret, response: token });
	const address = c.request.headers.get("CF-Connecting-IP");
	if (address) fields.set("remoteip", address);
	try {
		const response = await fetch(`${PERSON_CHECK_HOST}/turnstile/v0/siteverify`, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			signal: AbortSignal.timeout(10_000),
			body: fields,
		});
		if (!response.ok) throw new Error(`siteverify answered ${response.status}`);
		const result = (await response.json()) as { success?: unknown; action?: unknown; hostname?: unknown };
		return (
			result.success === true &&
			result.action === action &&
			typeof result.hostname === "string" &&
			hostnames.has(result.hostname)
		);
	} catch (error) {
		console.error(JSON.stringify({ message: "person check could not be verified", error: String(error) }));
		return false;
	}
}

// ---------- Pages ----------

async function home(c: Ctx): Promise<Response> {
	const wantedCategory = c.url.searchParams.get("category");
	const category = wantedCategory && /^[a-z0-9-]{1,60}$/.test(wantedCategory) ? wantedCategory : null;
	const wantedBefore = c.url.searchParams.get("before");
	const before = wantedBefore && /^\d{1,12}$/.test(wantedBefore) ? Number(wantedBefore) : null;

	const data = await loadFeed(c.env, category, before);
	if (category && !data.current) return redirect("/");
	return page(c, {
		title: data.current ? `${data.current.name} benchmarks · AvioBench` : "AvioBench · Benchmarks for AI in aviation",
		body: homeBody(data, new Date(), before === null, c.user?.id ?? null, c.url.origin),
		noindex: before !== null,
		scripts: ["feed", "share"],
	});
}

/**
 * The next batch of the feed on its own, without the page around it. The feed's
 * script asks for it when the reader scrolls near the end of what is shown.
 */
async function more(c: Ctx): Promise<Response> {
	const category = c.url.searchParams.get("category");
	const before = c.url.searchParams.get("before") ?? "";
	if (!/^\d{1,12}$/.test(before) || (category !== null && !/^[a-z0-9-]{1,60}$/.test(category))) return notFound(c);
	const batch = await loadMorePosts(c.env, category, Number(before));
	return new Response(moreBody(batch, category, new Date(), c.user?.id ?? null, c.url.origin).value, {
		headers: {
			"Content-Type": "text/html; charset=utf-8",
			"Cache-Control": "private, no-cache",
			"X-Robots-Tag": "noindex",
		},
	});
}

async function models(c: Ctx): Promise<Response> {
	return page(c, {
		title: "Model scores",
		description:
			"A score card for each AI model, built from the aviation benchmark results developers post on AvioBench.",
		body: modelsBody(await loadModels(c.env)),
	});
}

async function mine(c: Ctx): Promise<Response> {
	if (!c.user) return redirect(`/signin?next=${encodeURIComponent("/mine")}`);
	const posts = await loadPostsBy(c.env, c.user.id);
	return page(c, {
		title: "My benchmarks",
		body: mineBody(c.user, posts, new Date(), c.url.searchParams.get("done") === "deleted" ? "Post deleted." : null, c.url.origin),
		noindex: true,
		scripts: ["share"],
	});
}

async function showBenchmark(
	c: Ctx,
	benchmark: Benchmark,
	extra: { scoreInput?: ScoreInput; scoreErrors?: Errors; status?: number } = {},
): Promise<Response> {
	const viewer = c.user;
	const own = viewer?.id === benchmark.user_id;
	const editable = canEdit(viewer, benchmark);
	const moderating = !!viewer?.isModerator && !own;
	const [scores, modelNames, reported, authorIsModerator] = await Promise.all([
		listScores(c.env, benchmark.id),
		editable ? listModelNames(c.env) : Promise.resolve([]),
		viewer && !own ? hasReported(c.env, benchmark.id, viewer.id) : Promise.resolve(false),
		moderating ? isAppointedModerator(c.env, benchmark.user_id) : Promise.resolve(false),
	]);
	// The owner cannot be blocked at all, and a moderator only by the owner.
	const canBlock =
		moderating && !isAdminId(c.env, benchmark.github_id) && (!authorIsModerator || !!viewer?.isAdmin);
	// A signed-in visitor who can report this post is shown the "are you a person?" check with it.
	const personCheck = viewer && !own && !reported && c.env.TURNSTILE_SITE_KEY ? c.env.TURNSTILE_SITE_KEY : null;
	const flag = c.url.searchParams.get("done");
	const notices: Record<string, string> = {
		posted:
			scores.length > 0
				? "Your post is live. The graph is drawn from your results. You can add more below."
				: "Your post is live. Add your results below and the graph is drawn from them.",
		saved: "Changes saved.",
		result: "Result added.",
		removed: "Result removed.",
	};
	const notice =
		flag === "reported"
			? viewer && reported
				? "Thank you. The moderators will look at this post."
				: null
			: editable && flag
				? (notices[flag] ?? null)
				: null;
	return page(c, {
		title: benchmark.name,
		description: benchmark.summary,
		status: extra.status,
		picture: { address: pictureAddress(benchmark, scores, scores.length, "card"), alt: pictureAlt(benchmark, scores) },
		scripts: personCheck ? ["share", "person-check"] : ["share"],
		personCheck: !!personCheck,
		body: benchmarkBody(benchmark, scores, {
			canEdit: editable,
			canRemove: canRemove(viewer, benchmark),
			canBlock,
			report: own ? "hidden" : reported ? "sent" : "offer",
			reportOpen: c.url.searchParams.get("report") === "1",
			personCheck,
			viewerId: viewer?.id ?? null,
			scoreInput: extra.scoreInput ?? EMPTY_SCORE,
			scoreErrors: extra.scoreErrors ?? {},
			notice,
			today: today(),
			atLimit: scores.length >= MAX_SCORES_PER_BENCHMARK,
			modelNames,
			now: new Date(),
			origin: c.url.origin,
		}),
	});
}

async function formPage(
	c: Ctx,
	mode: "new" | "edit",
	action: string,
	input: BenchmarkInput,
	errors: Errors,
	cancelHref: string,
	status = 200,
	results: FirstResults = NO_RESULTS,
	focusRow = 0,
): Promise<Response> {
	const [categories, modelNames] = await Promise.all([
		listCategoryChoices(c.env),
		mode === "new" ? listModelNames(c.env) : Promise.resolve([]),
	]);
	return page(c, {
		title: mode === "new" ? "Post your benchmark" : "Edit the details",
		body: benchmarkFormBody(mode, action, input, errors, cancelHref, categories, results, modelNames, focusRow, today()),
		status,
		noindex: true,
		scripts: ["post-form"],
	});
}

/** Shows a post exactly as it will look, built from the form and not yet saved. */
async function previewPage(
	c: Ctx,
	user: User,
	input: BenchmarkInput,
	results: FirstResults,
	category: { slug: string; name: string; hue: number },
): Promise<Response> {
	const filled = firstScores(results);
	// A model already on the site keeps the spelling in use there, as it will when saved.
	const spellings = await knownSpellings(
		c.env,
		filled.map((row) => modelKey(row.model)),
	);
	const better = compareResults(input.better);
	const scores: Score[] = filled
		.map((row, index) => {
			const key = modelKey(row.model);
			if (!spellings.has(key)) spellings.set(key, row.model);
			return {
				id: index,
				benchmark_id: 0,
				model: spellings.get(key) ?? row.model,
				setting: row.setting,
				score: Number(row.score),
				extras: extraValues(row.extras),
				runs: row.runs ? Number(row.runs) : null,
				low: row.low ? Number(row.low) : null,
				high: row.high ? Number(row.high) : null,
				run_date: row.run_date,
				source_url: null,
			};
		})
		.sort((a, b) => better(a.score, b.score) || a.id - b.id);
	const now = new Date();
	const stamp = `${now.toISOString().slice(0, 19)}Z`;
	const benchmark: Benchmark = {
		id: 0,
		slug: "",
		user_id: user.id,
		name: input.name,
		summary: input.summary,
		description: input.description,
		url: input.url,
		task_count: input.task_count ? Number(input.task_count) : null,
		metric: metricName(input),
		measure: input.measure,
		unit: input.unit,
		better: input.better,
		extras: namedExtras(input),
		chart: input.chart,
		method: input.method,
		timing: input.timing,
		created_at: stamp,
		updated_at: stamp,
		login: user.login,
		author_name: user.name,
		github_id: user.github_id,
		category_slug: category.slug,
		category_name: category.name,
		hue: category.hue,
	};
	return page(c, {
		title: "Check your post",
		body: previewBody(benchmark, scores, input, results, now),
		noindex: true,
	});
}

// ---------- Actions ----------

const NO_SUCH_CATEGORY = "That category is no longer there. Pick another, or create your own.";

async function createAction(c: Ctx): Promise<Response> {
	const refused = await mustPost(c);
	if (refused || !c.user) return refused ?? notFound(c);
	const form = await readForm(c.request);
	if (!form) return message(c, 400, "Something went wrong", BAD_FORM);
	const { input, errors: detailErrors } = readBenchmark(form);
	const { results, errors: resultErrors } = readFirstResults(form, today(), input);
	const { rows } = results;
	if (form.has("more")) {
		// "Add another model" was pressed: show the form again with one more row and
		// everything typed so far. Nothing is saved or checked yet.
		const grown = rows.length < MAX_RESULT_ROWS ? [...rows, EMPTY_ROW] : rows;
		const focusRow = grown.length > rows.length ? grown.length : 0;
		return formPage(c, "new", "/new", input, {}, "/", 200, { ...results, rows: grown }, focusRow);
	}
	const errors = { ...detailErrors, ...resultErrors };
	if (form.has("edit")) {
		// "Change something" was pressed on the check page: back to the form, everything kept.
		return formPage(c, "new", "/new", input, {}, "/", 200, results);
	}
	if (Object.keys(errors).length > 0) return formPage(c, "new", "/new", input, errors, "/", 422, results);
	const category = await peekCategory(c.env, input);
	if (!category) return formPage(c, "new", "/new", input, { category: NO_SUCH_CATEGORY }, "/", 422, results);

	// Nothing is saved until the author has seen the post and pressed "Post it now".
	if (form.get("confirm") !== "1") return previewPage(c, c.user, input, results, category);

	const published = await publishBenchmark(c.env, c.user, input, firstScores(results));
	if (published.ok) return redirect(`/b/${published.slug}?done=posted`);
	if (published.reason === "limit") {
		const refusal = await postingRefusal(c.env, c.user);
		if (refusal) return message(c, refusal.status, refusal.heading, refusal.text);
	}
	return published.reason === "no-category"
		? formPage(c, "new", "/new", input, { category: NO_SUCH_CATEGORY }, "/", 422, results)
		: message(c, 500, "Something went wrong", "Your post was not saved. Please go back and try again.");
}

async function updateAction(c: Ctx, benchmark: Benchmark): Promise<Response> {
	const action = `/b/${benchmark.slug}/edit`;
	const back = `/b/${benchmark.slug}`;
	const form = await readForm(c.request);
	if (!form) return message(c, 400, "Something went wrong", BAD_FORM);
	const { input, errors } = readBenchmark(form);
	if (input.measure === "score" && benchmark.measure !== "score" && (await largestResult(c.env, benchmark.id)) > 100) {
		errors.measure = "Some results on this post are above 100, so they cannot be scores from 0 to 100.";
	}
	if (Object.keys(errors).length > 0) return formPage(c, "edit", action, input, errors, back, 422);
	const categoryId = await resolveCategory(c.env, input);
	if (categoryId === null) return formPage(c, "edit", action, input, { category: NO_SUCH_CATEGORY }, back, 422);
	await updateBenchmark(c.env, benchmark.id, categoryId, input);
	return redirect(`${back}?done=saved`);
}

async function reportAction(c: Ctx, user: User, benchmark: Benchmark): Promise<Response> {
	const back = { href: `/b/${benchmark.slug}`, label: "Back to the post" };
	if (user.blocked) {
		return message(c, 403, "This account cannot report", "This account has been blocked on AvioBench.", back);
	}
	if (user.id === benchmark.user_id) {
		return message(c, 400, "That did not work", "You cannot report your own post. You can delete it instead.", back);
	}
	if (c.env.TURNSTILE_SITE_KEY) {
		const form = await readForm(c.request);
		if (!form || !(await passedPersonCheck(c, form, "report"))) {
			return message(
				c,
				403,
				"The check did not pass",
				"We could not confirm that a person sent this report, so it was not recorded. Please open the report box and try again.",
				{ href: `/b/${benchmark.slug}?report=1#report`, label: "Back to the report box" },
			);
		}
	}
	if ((await reportBenchmark(c.env, benchmark.id, user.id)) === "limit") {
		return message(
			c,
			429,
			"Too many reports today",
			"You have reported many posts today. Try again tomorrow, or write to the address on the About page.",
			back,
		);
	}
	return redirect(`/b/${benchmark.slug}?done=reported`);
}

// ---------- Email updates ----------

function subscribePage(
	c: Ctx,
	options: { email?: string; error?: string; sendWhenPassed?: boolean; status?: number } = {},
): Response {
	const personCheck = c.env.TURNSTILE_SITE_KEY || null;
	return page(c, {
		title: "Email updates",
		description: "Get an email when an aviation AI benchmark is posted on AvioBench, or gets new results.",
		status: options.status,
		scripts: personCheck ? ["person-check"] : undefined,
		personCheck: !!personCheck,
		body: subscribeBody({
			email: options.email ?? "",
			error: options.error,
			personCheck,
			sendWhenPassed: options.sendWhenPassed ?? false,
		}),
	});
}

async function subscribeAction(c: Ctx): Promise<Response> {
	const form = await readForm(c.request);
	if (!form) return message(c, 400, "Something went wrong", BAD_FORM);
	const typed = (form.get("email") ?? "").slice(0, 254);
	const email = readEmail(typed);
	if (!email) return subscribePage(c, { email: typed, error: "Type a full email address, like you@example.com.", status: 422 });
	if (c.env.TURNSTILE_SITE_KEY) {
		// The small form next to the feed has no check of its own: it is made here, on the way.
		if (!form.has("cf-turnstile-response")) return subscribePage(c, { email, sendWhenPassed: true });
		if (!(await passedPersonCheck(c, form, "subscribe"))) {
			const error = "We could not confirm that a person sent this. Please try again.";
			return subscribePage(c, { email, error, status: 403 });
		}
	}
	const result = await requestUpdates(c.env, email, c.url.origin);
	if (result !== "ok") {
		const error = "We could not send the email to confirm your address. Please try again in an hour.";
		return subscribePage(c, { email, error, status: 503 });
	}
	return redirect("/subscribe?done=sent");
}

/** The pages behind the links in the emails. The secret key in the link says whose address it is. */
async function emailLinkRoutes(c: Ctx, what: "confirm" | "unsubscribe"): Promise<Response> {
	const key = readKey(c.url);
	const again = { href: "/subscribe", label: "Sign up again" };
	if (what === "unsubscribe") {
		if (key && c.method === "GET" && (await isSubscriber(c.env, key))) {
			return page(c, {
				title: "Unsubscribe",
				noindex: true,
				body: emailLinkBody(
					"Stop the emails?",
					"You will get no more email updates from AvioBench, and your address is deleted.",
					`/unsubscribe?key=${key}`,
					"Unsubscribe",
				),
			});
		}
		if (key && c.method === "POST") await removeSubscriber(c.env, key);
		return message(c, 200, "You are unsubscribed", "Your address is not on our list. You will get no more email updates.");
	}
	const good = key && (c.method === "POST" ? await confirmSubscriber(c.env, key) : await isSubscriber(c.env, key));
	if (!good) {
		const text = `Links to confirm an address work for ${CONFIRM_DAYS} days, and stop working once you unsubscribe.`;
		return message(c, 404, "This link no longer works", text, again);
	}
	if (c.method === "POST") {
		return message(
			c,
			200,
			"You are subscribed",
			"We will email you when a benchmark is posted and when one gets new results. Every email has an unsubscribe link.",
		);
	}
	return page(c, {
		title: "Confirm your address",
		noindex: true,
		body: emailLinkBody(
			"Confirm your address",
			"Press the button to get an email when a benchmark is posted, and when one gets new results.",
			`/subscribe/confirm?key=${key}`,
			"Yes, send me updates",
		),
	});
}

// ---------- Moderation ----------

const MODERATION_NOTICES: Record<string, string> = {
	deleted: "Post deleted.",
	blocked: "Account blocked and its posts removed.",
	kept: "Reports closed. The post stays.",
	added: "Moderator added.",
	removed: "Moderator removed.",
};

const MODERATION_PROBLEMS: Record<string, string> = {
	name: "That does not look like a GitHub username.",
	unknown:
		"Nobody with that GitHub username has signed in to AvioBench yet. Ask them to sign in once, then add them here.",
	blocked: "That account is blocked, so it cannot be a moderator.",
};

async function moderationRoutes(c: Ctx, segments: string[]): Promise<Response> {
	if (!c.user) return redirect(`/signin?next=${encodeURIComponent("/moderation")}`);
	// People who are not moderators are not told this page exists.
	if (!c.user.isModerator) return notFound(c);
	const user = c.user;

	if (segments.length === 1) {
		if (c.method !== "GET") return methodNotAllowed(c);
		const owners = ownerGithubIds(c.env);
		const [reported, moderators, ownerPeople] = await Promise.all([
			listReportedPosts(c.env),
			listModerators(c.env),
			listOwners(c.env, owners),
		]);
		return page(c, {
			title: "Moderation",
			noindex: true,
			body: moderationBody({
				viewer: user,
				reported: reported.map((post) => ({
					...post,
					// The owner cannot be blocked at all, and a moderator only by the owner.
					blockable:
						post.user_id !== user.id &&
						!owners.includes(post.github_id) &&
						(post.author_moderator === 0 || user.isAdmin),
				})),
				owners: ownerPeople,
				moderators,
				notice: MODERATION_NOTICES[c.url.searchParams.get("done") ?? ""] ?? null,
				problem: MODERATION_PROBLEMS[c.url.searchParams.get("problem") ?? ""] ?? null,
				now: new Date(),
			}),
		});
	}
	if (c.method !== "POST") return methodNotAllowed(c);

	if (segments.length === 3 && segments[1] === "keep" && /^\d{1,12}$/.test(segments[2] ?? "")) {
		await dismissReports(c.env, Number(segments[2]));
		return redirect("/moderation?done=kept");
	}

	// Choosing who moderates is for the owner alone.
	if (segments[1] === "moderators" && user.isAdmin) {
		if (segments.length === 2) {
			const form = await readForm(c.request);
			if (!form) return message(c, 400, "Something went wrong", BAD_FORM);
			const login = (form.get("login") ?? "").trim().replace(/^@/, "");
			if (!/^[A-Za-z0-9-]{1,39}$/.test(login)) return redirect("/moderation?problem=name");
			const result = await addModerator(c.env, login, user.id);
			if (result !== "ok") return redirect(`/moderation?problem=${result}`);
			console.log(JSON.stringify({ message: "moderator added", login, by: user.id }));
			return redirect("/moderation?done=added");
		}
		if (segments.length === 4 && segments[3] === "remove" && /^\d{1,12}$/.test(segments[2] ?? "")) {
			await removeModerator(c.env, Number(segments[2]));
			console.log(JSON.stringify({ message: "moderator removed", userId: Number(segments[2]), by: user.id }));
			return redirect("/moderation?done=removed");
		}
	}
	return notFound(c);
}

async function addScoreAction(c: Ctx, benchmark: Benchmark): Promise<Response> {
	const form = await readForm(c.request);
	if (!form) return message(c, 400, "Something went wrong", BAD_FORM);
	const { input, errors } = readScore(form, today(), { measure: benchmark.measure, extras: extraSlots(benchmark.extras) });
	if (Object.keys(errors).length > 0) {
		return showBenchmark(c, benchmark, { scoreInput: input, scoreErrors: errors, status: 422 });
	}
	if ((await countScores(c.env, benchmark.id)) >= MAX_SCORES_PER_BENCHMARK) {
		return message(c, 429, "This post is full", "Remove a result before adding another.", {
			href: `/b/${benchmark.slug}`,
			label: "Back to the post",
		});
	}
	await addScore(c.env, benchmark.id, input);
	return redirect(`/b/${benchmark.slug}?done=result`);
}

/**
 * The graph of a post as a picture, or the preview card of its link. Drawing takes a moment
 * of computing time, so a finished picture is kept, under a name that depends only on what
 * it shows: asking for it again and again, with whatever address, draws it once.
 */
async function benchmarkPicture(c: Ctx, benchmark: Benchmark, file: "picture.png" | "card.png"): Promise<Response> {
	const scores = await listScores(c.env, benchmark.id);
	const svg = file === "card.png" ? cardSvg(benchmark, scores) : graphSvg(benchmark, scores);
	const name = `${c.url.origin}/b/${benchmark.slug}/${file}?drawn=${fingerprint(svg)}`;
	const kept = await caches.default.match(name);
	if (kept) return kept;
	const picture = await drawPicture(svg);
	const response = new Response(picture, {
		headers: {
			"Content-Type": "image/png",
			"Cache-Control": "public, max-age=86400",
			// Chat programs that run in a browser show the picture straight from here.
			"Cross-Origin-Resource-Policy": "cross-origin",
		},
	});
	await caches.default.put(name, response.clone());
	return response;
}

async function benchmarkRoutes(c: Ctx, segments: string[]): Promise<Response> {
	const [, slug, action, scoreId, scoreAction] = segments;
	if (!slug || !/^[a-z0-9-]{1,70}$/.test(slug)) return notFound(c);
	const benchmark = await getBenchmark(c.env, slug);
	if (!benchmark) return notFound(c);
	const method = c.method;

	if (segments.length === 2) {
		return method === "GET" ? showBenchmark(c, benchmark) : methodNotAllowed(c);
	}
	if (segments.length === 3 && (action === "picture.png" || action === "card.png")) {
		return method === "GET" ? benchmarkPicture(c, benchmark, action) : methodNotAllowed(c);
	}

	// Everything below needs a signed-in person. After signing in to report, the
	// visitor comes back to the post with the report box open.
	if (!c.user) {
		const back = action === "report" ? `/b/${slug}?report=1` : `/b/${slug}`;
		return redirect(`/signin?next=${encodeURIComponent(back)}`);
	}
	if (segments.length === 3 && action === "report") {
		return method === "POST" ? reportAction(c, c.user, benchmark) : methodNotAllowed(c);
	}
	if (segments.length === 3 && action === "delete" && method === "POST" && canRemove(c.user, benchmark)) {
		await deleteBenchmark(c.env, benchmark.id);
		if (c.user.id !== benchmark.user_id) {
			console.log(JSON.stringify({ message: "post removed by a moderator", slug, by: c.user.id }));
		}
		// Deleting from a list goes back to that list.
		const from = c.url.searchParams.get("from");
		return redirect(from === "mine" ? "/mine?done=deleted" : from === "moderation" ? "/moderation?done=deleted" : "/");
	}

	// Everything below changes the post, so it is for its author only.
	if (!canEdit(c.user, benchmark)) {
		return message(c, 403, "Not your post", "Only the developer who posted a benchmark can change it.", {
			href: `/b/${slug}`,
			label: "Back to the post",
		});
	}

	if (segments.length === 3 && action === "edit") {
		if (method === "POST") return updateAction(c, benchmark);
		const input: BenchmarkInput = {
			name: benchmark.name,
			summary: benchmark.summary,
			category: benchmark.category_slug,
			new_category: "",
			url: benchmark.url,
			task_count: benchmark.task_count ? String(benchmark.task_count) : "",
			metric: benchmark.metric === MEASURES[benchmark.measure].name ? "" : benchmark.metric,
			description: benchmark.description,
			measure: benchmark.measure,
			// The usual unit is not repeated, so that picking another kind of result brings its own.
			unit: benchmark.unit === MEASURES[benchmark.measure].unit ? "" : benchmark.unit,
			better: benchmark.better,
			extras: extraSlots(benchmark.extras),
			chart: benchmark.chart,
			method: benchmark.method,
			timing: benchmark.timing,
		};
		return formPage(c, "edit", `/b/${slug}/edit`, input, {}, `/b/${slug}`);
	}
	if (method !== "POST") return methodNotAllowed(c);

	if (segments.length === 3 && action === "results") return addScoreAction(c, benchmark);
	if (segments.length === 5 && action === "results" && scoreAction === "delete" && /^\d{1,12}$/.test(scoreId ?? "")) {
		if ((await countScores(c.env, benchmark.id)) <= 1) {
			return message(c, 409, "A post needs at least one result", "Add another result first, then remove this one.", {
				href: `/b/${slug}`,
				label: "Back to the post",
			});
		}
		await deleteScore(c.env, benchmark.id, Number(scoreId));
		return redirect(`/b/${slug}?done=removed`);
	}
	return notFound(c);
}

// ---------- Name and icons for phones ----------

/** Tells a phone what to call the site and which icon to use when someone adds it to their home screen. */
function webManifest(): Response {
	const manifest = {
		name: "AvioBench",
		short_name: "AvioBench",
		description: "How AI models perform on real aviation work.",
		start_url: "/",
		display: "browser",
		background_color: "#f5f3ec",
		theme_color: "#f5f3ec",
		icons: [
			{ src: asset("/icon-192.png"), sizes: "192x192", type: "image/png" },
			{ src: asset("/icon-512.png"), sizes: "512x512", type: "image/png" },
			{ src: asset("/icon-maskable-512.png"), sizes: "512x512", type: "image/png", purpose: "maskable" },
		],
	};
	return new Response(JSON.stringify(manifest), {
		headers: { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "public, max-age=3600" },
	});
}

// ---------- Profile pictures ----------

const AVATAR_COLOURS = ["#55d6ea", "#63e08c", "#ffb938", "#f277d9", "#ff7d45", "#7fa9ff", "#c9e552", "#b79bff"];

/** A plain coloured tile with the person's initial, used when there is no picture to show. */
function initialAvatar(login: string, seed: number): Response {
	const colour = AVATAR_COLOURS[Math.abs(seed) % AVATAR_COLOURS.length] ?? "#55d6ea";
	const letter = (login.match(/[a-z0-9]/i)?.[0] ?? "?").toUpperCase();
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="${colour}"/><text x="40" y="55" text-anchor="middle" font-family="Verdana, Arial, sans-serif" font-size="42" font-weight="700" fill="#15181b">${letter}</text></svg>`;
	return new Response(svg, {
		headers: { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=3600" },
	});
}

/**
 * Shows a developer's public GitHub picture. The picture is fetched by this
 * site and passed on, so a visitor's browser never contacts GitHub. Only
 * people who have signed in here have a picture at this address.
 */
async function avatarRoute(c: Ctx, segments: string[]): Promise<Response> {
	const raw = segments[1] ?? "";
	if (!/^-?\d{1,12}$/.test(raw)) return notFound(c);
	const githubId = Number(raw);
	const person = await findUserByGithubId(c.env, githubId);
	if (!person) return notFound(c);
	if (githubId > 0) {
		try {
			const picture = await fetch(`https://avatars.githubusercontent.com/u/${githubId}?s=160&v=4`, {
				cf: { cacheTtl: 86_400, cacheEverything: true },
			});
			const type = picture.headers.get("Content-Type") ?? "";
			if (picture.ok && /^image\/(png|jpeg|webp|gif)\b/.test(type)) {
				return new Response(picture.body, {
					headers: { "Content-Type": type, "Cache-Control": "public, max-age=86400" },
				});
			}
		} catch (error) {
			console.log(JSON.stringify({ message: "avatar fetch failed", error: String(error) }));
		}
	}
	return initialAvatar(person.login, githubId);
}

// ---------- Sign-in ----------

function signin(c: Ctx): Response {
	const next = safeNext(c.url.searchParams.get("next"));
	if (c.user) return redirect(next);
	if (devLoginAllowed(c.env, c.url)) {
		return page(c, { title: "Sign in", body: previewSigninBody(next), noindex: true });
	}
	if (!githubConfigured(c.env)) {
		return message(c, 503, "Sign-in is not switched on yet", "Posting will open soon. Please come back later.");
	}
	const state = randomToken(16);
	const cookie = setCookie("ab_oauth", `${state}.${encodeURIComponent(next)}`, 600, c.secure);
	return redirect(githubAuthorizeUrl(c.env, c.url.origin, state), [cookie]);
}

async function githubCallback(c: Ctx): Promise<Response> {
	const failed = (reason: string) => {
		console.log(JSON.stringify({ message: "sign-in failed", reason }));
		return message(c, 400, "Sign-in did not finish", "Nothing was changed. Please try signing in again.", {
			href: "/signin",
			label: "Try again",
		});
	};
	if (!githubConfigured(c.env)) return notFound(c);
	const code = c.url.searchParams.get("code");
	const state = c.url.searchParams.get("state");
	const saved = getCookie(c.request, "ab_oauth", c.secure) ?? "";
	const dot = saved.indexOf(".");
	const savedState = dot > 0 ? saved.slice(0, dot) : "";
	if (!code || !state || !savedState || !(await sameSecret(state, savedState))) return failed("state mismatch");

	let next = "/";
	try {
		next = safeNext(decodeURIComponent(saved.slice(dot + 1)));
	} catch {
		next = "/";
	}

	const profile = await fetchGithubProfile(c.env, c.url.origin, code);
	if (!profile) return failed("github refused");
	const userId = await upsertUser(c.env, profile.id, profile.login, profile.name, profile.created_at);
	const session = await startSession(c.env, userId, c.secure);
	return redirect(next, [session, setCookie("ab_oauth", "", 0, c.secure)]);
}

/**
 * Local preview only, never available on the real site. Stands in for GitHub:
 * the button on the preview sign-in page signs in as the site owner. The two
 * pretend developers (who get made-up, negative account numbers) exist so the
 * automatic checks can prove that one developer cannot change another's post.
 */
async function devSignin(c: Ctx): Promise<Response> {
	if (!devLoginAllowed(c.env, c.url)) return notFound(c);
	const form = await readForm(c.request);
	if (!form) return message(c, 400, "Something went wrong", BAD_FORM);
	const ownerId = Number(c.env.ADMIN_GITHUB_IDS.split(",")[0]?.trim()) || -3;
	const people: Record<string, [number, string, string]> = {
		owner: [ownerId, c.env.DEV_OWNER_LOGIN || "site-owner", c.env.DEV_OWNER_NAME || "Site Owner"],
		author: [-1, "test-developer", "Test Developer"],
		other: [-2, "another-developer", "Another Developer"],
	};
	const person = people[form.get("as") ?? "owner"];
	if (!person) return notFound(c);
	const userId = await upsertUser(c.env, person[0], person[1], person[2]);
	const session = await startSession(c.env, userId, c.secure);
	return redirect(safeNext(form.get("next")), [session]);
}

async function blockAction(c: Ctx, segments: string[]): Promise<Response> {
	if (!c.user?.isModerator) return notFound(c);
	if (!/^\d{1,12}$/.test(segments[2] ?? "")) return notFound(c);
	const userId = Number(segments[2]);
	if (userId <= 0) return notFound(c);
	if (userId === c.user.id) return message(c, 400, "That did not work", "You cannot block your own account.");
	const target = await c.env.DB.prepare("SELECT github_id FROM users WHERE id = ?1")
		.bind(userId)
		.first<{ github_id: number }>();
	if (!target) return notFound(c);
	if (isAdminId(c.env, target.github_id)) {
		return message(c, 400, "That did not work", "An owner account cannot be blocked.");
	}
	if (!c.user.isAdmin && (await isAppointedModerator(c.env, userId))) {
		return message(c, 403, "That did not work", "Only the owner can block a moderator.");
	}
	await blockUser(c.env, userId);
	console.log(JSON.stringify({ message: "account blocked", userId, by: c.user.id }));
	return redirect(c.url.searchParams.get("from") === "moderation" ? "/moderation?done=blocked" : "/");
}

async function sitemap(c: Ctx): Promise<Response> {
	const origin = c.url.origin;
	const slugs = await listSlugs(c.env);
	const urls = [
		`<url><loc>${origin}/</loc></url>`,
		`<url><loc>${origin}/models</loc></url>`,
		`<url><loc>${origin}/about</loc></url>`,
		`<url><loc>${origin}/connect</loc></url>`,
		...slugs.map(
			(s) => `<url><loc>${origin}/b/${escapeHtml(s.slug)}</loc><lastmod>${escapeHtml(s.updated_at)}</lastmod></url>`,
		),
	];
	const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
	return new Response(xml, {
		headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=600" },
	});
}

// ---------- Agents ----------

/** The page an agent opens in the developer's browser: "Allow this agent?" */
async function authorizeRoutes(c: Ctx, segments: string[]): Promise<Response> {
	const signIn = agentSignIn(c.env);
	try {
		if (segments.length === 1 && c.method === "POST") return await answerAgent(c);
		if (c.method !== "GET") return methodNotAllowed(c);
		if (segments.length === 1) {
			const request = await signIn.parseAuthRequest(c.request);
			if (!isProtected(request)) {
				return redirect(authorizationErrorRedirect(request, "invalid_request", "PKCE with S256 is required"));
			}
			if (c.user) return await askToAllow(c, c.user, request);
			// The agent's request is kept while the developer signs in, tied to this browser.
			const { state, headers } = await signIn.beginUpstream(request);
			const next = encodeURIComponent(`/authorize/resume?state=${state}`);
			return redirect(`/signin?next=${next}`, headers.getSetCookie());
		}
		if (segments.length === 2 && segments[1] === "resume") {
			if (!c.user) return redirect(`/signin?next=${encodeURIComponent(c.path + c.url.search)}`);
			const { request, headers } = await signIn.finishUpstream(c.request);
			return await askToAllow(c, c.user, request, headers.getSetCookie());
		}
		return notFound(c);
	} catch (error) {
		// The agent is told only when it is certain that the address to tell is really the agent's.
		if (error instanceof AuthorizationError && error.redirectTo) return redirect(error.redirectTo);
		if (error instanceof AuthorizationError) {
			console.log(JSON.stringify({ message: "agent not connected", reason: error.message }));
			return message(
				c,
				400,
				"Your agent was not connected",
				"The request was not complete, has expired or was already used. Nothing was changed. Start again from your agent.",
				{ href: "/connect", label: "How to connect an agent" },
			);
		}
		throw error;
	}
}

async function askToAllow(c: Ctx, user: User, request: AuthRequest, cookies: string[] = []): Promise<Response> {
	if (user.blocked) {
		return message(c, 403, "This account cannot post", "This account has been blocked from posting on AvioBench.");
	}
	const signIn = agentSignIn(c.env);
	const agent = await signIn.describeConsent(request);
	const { handle, headers } = await signIn.beginConsent(request);
	const response = page(c, { title: "Allow this agent?", body: allowBody(user, agent, handle), noindex: true });
	response.headers.set("Cache-Control", "no-store");
	for (const cookie of [...cookies, ...headers.getSetCookie()]) response.headers.append("Set-Cookie", cookie);
	return response;
}

async function answerAgent(c: Ctx): Promise<Response> {
	const form = await readForm(c.request);
	if (!form) return message(c, 400, "Something went wrong", BAD_FORM);
	const signIn = agentSignIn(c.env);
	const handle = form.get("handle") ?? "";
	if (form.get("decision") !== "allow") {
		const { redirectTo, headers } = await signIn.denyConsent(c.request, handle);
		return backToAgent(c, "Not allowed", "The agent was not connected. You can close this page.", redirectTo, headers);
	}
	// The page named an account. If somebody else has signed in since, it has to be asked again.
	if (!c.user || form.get("account") !== String(c.user.id)) {
		throw new AuthorizationError("access_denied", { description: "the signed-in account changed" });
	}
	if (c.user.blocked) {
		return message(c, 403, "This account cannot post", "This account has been blocked from posting on AvioBench.");
	}
	const { request, headers } = await signIn.approveConsent(c.request, handle);
	const redirectTo = await connectAgent(c.env, c.user, request);
	return backToAgent(c, "Connected", "Your agent is connected. Go back to it to carry on.", redirectTo, headers);
}

/**
 * Hands the answer to the agent through the browser. This is a page that moves on
 * by itself, not a redirect: a form on this site may not lead to another address
 * (form-action in the page rules), and an agent listens at an address of its own.
 */
function backToAgent(c: Ctx, heading: string, text: string, address: string, headers: Headers): Response {
	const response = message(c, 200, heading, text, { href: address, label: "Continue to your agent" });
	response.headers.set("Refresh", `0; url=${address}`);
	response.headers.set("Cache-Control", "no-store");
	for (const cookie of headers.getSetCookie()) response.headers.append("Set-Cookie", cookie);
	return response;
}

async function connectRoutes(c: Ctx, segments: string[]): Promise<Response> {
	if (segments.length === 1) {
		if (c.method !== "GET") return methodNotAllowed(c);
		return page(c, {
			title: "Connect your agent",
			description: "Post your aviation AI benchmark from Claude Code, Codex, Cursor or another AI agent.",
			body: connectBody({
				user: c.user,
				connections: c.user ? await listConnections(c.env, c.user.id) : [],
				address: `${c.env.PUBLIC_ORIGIN}/mcp`,
				notice: c.user && c.url.searchParams.get("done") === "disconnected" ? "Agent disconnected." : null,
				now: new Date(),
			}),
		});
	}
	const [, id, action] = segments;
	if (segments.length !== 3 || action !== "disconnect" || !/^[0-9a-f]{32}$/.test(id ?? "")) return notFound(c);
	if (c.method !== "POST") return methodNotAllowed(c);
	if (!c.user) return redirect(`/signin?next=${encodeURIComponent("/connect")}`);
	await disconnectAgent(c.env, c.user.id, id ?? "");
	return redirect("/connect?done=disconnected#connected");
}

// ---------- Router ----------

async function route(c: Ctx): Promise<Response> {
	const method = c.method;
	const segments = c.path.split("/").filter(Boolean);
	const first = segments[0] ?? "";

	if (method !== "GET" && method !== "POST") return methodNotAllowed(c);
	// Mail programs have their own "Unsubscribe" button, which sends its request from outside
	// the site. The secret key in the address is what allows it.
	if (c.path === "/unsubscribe") return emailLinkRoutes(c, "unsubscribe");
	if (method === "POST" && crossSite(c.request, c.url)) {
		return message(c, 403, "That did not work", "The form was not sent from this site. Go back and try again.");
	}
	if (await tooFast(c)) {
		const response = message(c, 429, "Slow down a little", "Too many tries in a short time. Wait a minute, then try again.");
		response.headers.set("Retry-After", "60");
		return response;
	}

	if (segments.length === 0) return method === "GET" ? home(c) : methodNotAllowed(c);
	if (first === "b") return benchmarkRoutes(c, segments);
	if (first === "moderation") return moderationRoutes(c, segments);
	if (first === "authorize") return authorizeRoutes(c, segments);
	if (first === "connect") return connectRoutes(c, segments);

	if (segments.length === 1) {
		if (first === "models" && method === "GET") return models(c);
		if (first === "more" && method === "GET") return more(c);
		if (first === "mine" && method === "GET") return mine(c);
		if (first === "about" && method === "GET") {
			return page(c, {
				title: "About and rules",
				description: "What AvioBench is, how to post a benchmark, the rules, and what the site stores about you.",
				body: aboutBody(c.env.CONTACT_EMAIL),
			});
		}
		if (first === "new") {
			if (method === "POST") return createAction(c);
			return (await mustPost(c)) ?? formPage(c, "new", "/new", EMPTY_BENCHMARK, {}, "/");
		}
		if (first === "subscribe") {
			if (method === "POST") return subscribeAction(c);
			if (c.url.searchParams.get("done") !== "sent") return subscribePage(c);
			return message(
				c,
				200,
				"Check your inbox",
				"We have sent you an email with a button to confirm your address. Look in the spam folder too. If you already get our updates, nothing changes and no email comes.",
			);
		}
		if (first === "signin" && method === "GET") return signin(c);
		if (first === "signout" && method === "POST") {
			return redirect("/", [await endSession(c.request, c.env, c.secure)]);
		}
		if (first === "sitemap.xml" && method === "GET") return sitemap(c);
		if (first === "site.webmanifest" && method === "GET") return webManifest();
	}
	if (segments.length === 2) {
		if (first === "subscribe" && segments[1] === "confirm") return emailLinkRoutes(c, "confirm");
		if (first === "avatar" && method === "GET") return avatarRoute(c, segments);
		if (first === "auth" && segments[1] === "callback" && method === "GET") return githubCallback(c);
		if (first === "auth" && segments[1] === "dev" && method === "POST") return devSignin(c);
	}
	if (segments.length === 3 && first === "admin" && segments[1] === "block" && method === "POST") {
		return blockAction(c, segments);
	}
	return notFound(c);
}

function withSecurityHeaders(response: Response, secure: boolean): Response {
	const headers = new Headers(response.headers);
	for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
		// A page that shows the "are you a person?" check has set its own, slightly wider, policy,
		// and the picture of a post may be shown on other sites.
		if (headers.has(name)) continue;
		headers.set(name, value);
	}
	if (secure) headers.set("Strict-Transport-Security", HTTPS_ONLY);
	return new Response(response.body, { status: response.status, headers });
}

export default {
	async fetch(request, env, ctx?: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		// The site lives at one secure address. The "www" form, a plain http link,
		// or any other name it might be reached by is sent there. Only the local
		// preview on the developer's own machine is exempt.
		if (!isLocal(url) && (url.hostname !== CANONICAL_HOST || url.protocol !== "https:")) {
			return new Response(null, {
				status: 301,
				headers: {
					Location: `https://${CANONICAL_HOST}${url.pathname}${url.search}`,
					"Strict-Transport-Security": HTTPS_ONLY,
				},
			});
		}
		const secure = url.protocol === "https:";
		const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") || "/" : "/";
		const method = request.method === "HEAD" ? "GET" : request.method;
		const base: Ctx = { request, method, env, url, path, secure, user: null, openReports: 0 };
		try {
			if (ctx && isAgentAddress(url.pathname)) return withSecurityHeaders(await agentRoutes(request, env, ctx), secure);
			const user = await currentUser(request, env, secure);
			const openReports = user?.isModerator ? await countReportedPosts(env) : 0;
			return withSecurityHeaders(await route({ ...base, user, openReports }), secure);
		} catch (error) {
			console.error(
				JSON.stringify({
					message: "unhandled error",
					error: error instanceof Error ? error.message : String(error),
					method: request.method,
					path,
				}),
			);
			return withSecurityHeaders(
				message(base, 500, "Something went wrong", "The site hit a problem. Please try again in a moment."),
				secure,
			);
		}
	},

	/** Runs every five minutes on the real site ("triggers" in wrangler.jsonc). */
	async scheduled(_controller, env): Promise<void> {
		// One job failing must not stop the other.
		const jobs = await Promise.allSettled([sendUpdates(env, `https://${CANONICAL_HOST}`), clearAgentRecords(env)]);
		const failed = jobs.find((job) => job.status === "rejected");
		if (failed) throw failed.reason;
	},
} satisfies ExportedHandler<Env>;
