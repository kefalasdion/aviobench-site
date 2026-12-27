import { applyD1Migrations, reset } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Benchmark, Score } from "../src/db";
import { scaleFor } from "../src/dots";
import worker from "../src/index";
import { cardSvg, graphSvg } from "../src/picture";
import { sendUpdates } from "../src/updates";

const BASE = "http://localhost";

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** What Cloudflare's "are you a person?" service says about each answer a test may send. */
const PERSON_CHECK_ANSWERS: Record<string, object> = {
	"a-person": { success: true, action: "report", hostname: "localhost" },
	"not-a-person": { success: false, "error-codes": ["invalid-input-response"] },
	"a-subscriber": { success: true, action: "subscribe", hostname: "localhost" },
	"made-for-another-form": { success: true, action: "signup", hostname: "localhost" },
	"made-on-another-site": { success: true, action: "report", hostname: "evil.example" },
};

/** Stands in for Cloudflare's service. Any other address a test did not expect is an error. */
async function personCheckService(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	const url = input instanceof Request ? input.url : String(input);
	if (url !== SITEVERIFY) throw new Error(`unexpected request to ${url}`);
	const fields = new URLSearchParams(String(init?.body ?? ""));
	if (fields.get("secret") !== "test-person-check-secret") return Response.json({ success: false });
	const token = fields.get("response") ?? "";
	if (token === "service-is-down") return new Response("no", { status: 503 });
	return Response.json(PERSON_CHECK_ANSWERS[token] ?? { success: false });
}

// Every test starts from an empty site.
beforeEach(async () => {
	await reset();
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
	vi.spyOn(globalThis, "fetch").mockImplementation(personCheckService);
});

/** Sends "Report as spam" the way the page does once the check has been passed. */
function report(path: string, cookie = "", answer = "a-person"): Promise<Response> {
	return post(`${path}/report`, answer ? { "cf-turnstile-response": answer } : {}, cookie);
}

afterEach(() => {
	vi.restoreAllMocks();
});

function get(path: string, cookie = "", base = BASE): Promise<Response> {
	return exports.default.fetch(
		new Request(base + path, { headers: cookie ? { Cookie: cookie } : {}, redirect: "manual" }),
	);
}

function post(
	path: string,
	fields: Record<string, string>,
	cookie = "",
	options: { origin?: string; base?: string } = {},
): Promise<Response> {
	const base = options.base ?? BASE;
	const headers: Record<string, string> = {
		"Content-Type": "application/x-www-form-urlencoded",
		Origin: options.origin ?? base,
	};
	if (cookie) headers.Cookie = cookie;
	return exports.default.fetch(
		new Request(base + path, {
			method: "POST",
			headers,
			body: new URLSearchParams(fields).toString(),
			redirect: "manual",
		}),
	);
}

function cookieFrom(response: Response, name: string): string {
	const found = response.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
	if (!found) throw new Error(`no ${name} cookie was set`);
	return found.split(";")[0] ?? "";
}

async function signIn(as: "author" | "other" | "owner"): Promise<string> {
	const response = await post("/auth/dev", { as, next: "/" });
	expect(response.status).toBe(303);
	return cookieFrom(response, "ab_session");
}

const GOOD = {
	name: "Part-145 Regulation Q&A",
	summary: "Checks whether a model cites the right EASA paragraph.",
	category: "regulations",
	new_category: "",
	url: "https://github.com/example/part145-bench",
	task_count: "250",
	metric: "% correct",
	description: "First paragraph.\n\nSecond paragraph.",
	rows: "3",
	model_1: "Model A",
	score_1: "87,5",
	test_date: "2025-06-01",
};

/** Fills in the form and presses "Post it now" on the check page. */
async function postBenchmark(cookie: string, overrides: Record<string, string> = {}): Promise<string> {
	const response = await post("/new", { ...GOOD, ...overrides, confirm: "1" }, cookie);
	expect(response.status).toBe(303);
	return (response.headers.get("Location") ?? "").replace("?done=posted", "");
}

async function addResult(cookie: string, path: string, model: string, score: string): Promise<void> {
	const response = await post(`${path}/results`, { model, score, run_date: "2025-06-02", source_url: "" }, cookie);
	expect(response.status).toBe(303);
}

/** The pretend accounts of the test sign-in, by their GitHub account number. */
const PEOPLE = { author: -1, other: -2, owner: 9000003 } as const;

async function person(who: keyof typeof PEOPLE): Promise<{ id: number; login: string }> {
	const row = await env.DB.prepare("SELECT id, login FROM users WHERE github_id = ?1")
		.bind(PEOPLE[who])
		.first<{ id: number; login: string }>();
	if (!row) throw new Error(`${who} has not signed in yet`);
	return row;
}

async function count(table: "benchmarks" | "scores" | "categories" | "reports" | "moderators"): Promise<number> {
	const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
	return row?.n ?? -1;
}

describe("reading the site", () => {
	it("shows an empty feed with strict security headers", async () => {
		const response = await get("/");
		expect(response.status).toBe(200);
		const text = await response.text();
		expect(text).toContain("Benchmarks for AI in aviation.");
		expect(text).toContain("No benchmarks posted yet");
		const policy = response.headers.get("Content-Security-Policy") ?? "";
		expect(policy).toContain("default-src 'none'");
		// Scripts may only come from the site's own files, never from text on a page.
		expect(policy).toContain("script-src 'self';");
		expect(policy).not.toContain("unsafe");
		expect(response.headers.get("X-Frame-Options")).toBe("DENY");
	});

	it("says it is maintained by the community, not a company, and names no person", async () => {
		for (const address of ["/", "/about"]) {
			const text = await (await get(address)).text();
			expect(text).toContain("independent project maintained by the community");
			// The contact address is on the About page; the footer of every page links to it.
			if (address === "/about") expect(text).toContain("dennis@aviobench.com");
			expect(text).not.toContain("Kefalas");
			expect(text).not.toContain("Set in B612");
		}
	});

	it("gives shared links a preview picture, and files an address that changes when they do", async () => {
		const text = await (await get("/about")).text();
		// The picture shown when a link is pasted into a chat or a social network.
		expect(text).toMatch(/<meta property="og:image" content="http:\/\/localhost\/share\.png\?v=[0-9a-f]{10}">/);
		expect(text).toContain('<meta property="og:image:width" content="1200">');
		expect(text).toContain('<meta name="twitter:card" content="summary_large_image">');
		expect(text).toContain('<meta property="og:url" content="http://localhost/about">');
		// Every linked file carries a fingerprint, so a browser never shows an old copy.
		expect(text).toMatch(/<link rel="stylesheet" href="\/styles\.css\?v=[0-9a-f]{10}">/);
		expect(text).toMatch(/<link rel="icon" href="\/favicon\.svg\?v=[0-9a-f]{10}" type="image\/svg\+xml">/);
		expect(text).toMatch(/<link rel="apple-touch-icon" href="\/apple-touch-icon\.png\?v=[0-9a-f]{10}">/);
		expect(text).not.toContain("?v=undefined");
		// Pages themselves are never reused from a saved copy.
		expect((await get("/about")).headers.get("Cache-Control")).toBe("private, no-cache");
		const feed = await (await get("/")).text();
		expect(feed).toMatch(/<script src="\/feed\.js\?v=[0-9a-f]{10}" defer><\/script>/);
		expect(feed).toMatch(/<script src="\/share\.js\?v=[0-9a-f]{10}" defer><\/script>/);
	});

	it("tells phones the site's name and icon", async () => {
		const page = await get("/");
		expect(await page.text()).toContain('<link rel="manifest" href="/site.webmanifest">');
		expect(page.headers.get("Content-Security-Policy")).toContain("manifest-src 'self';");
		const response = await get("/site.webmanifest");
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toContain("application/manifest+json");
		const manifest = await response.json<{ name: string; icons: { src: string; sizes: string }[] }>();
		expect(manifest.name).toBe("AvioBench");
		expect(manifest.icons.map((icon) => icon.sizes)).toEqual(["192x192", "512x512", "512x512"]);
		for (const icon of manifest.icons) expect(icon.src).toMatch(/^\/icon-[a-z0-9-]+\.png\?v=[0-9a-f]{10}$/);
	});

	it("answers unknown addresses with a friendly 404", async () => {
		const response = await get("/b/does-not-exist");
		expect(response.status).toBe(404);
		expect(await response.text()).toContain("Page not found");
	});

	it("sends www visitors to the main address", async () => {
		const response = await get("/about?x=1", "", "https://www.aviobench.com");
		expect(response.status).toBe(301);
		expect(response.headers.get("Location")).toBe("https://aviobench.com/about?x=1");
	});
});

describe("protection", () => {
	it("moves plain http links and unknown addresses to the one secure address", async () => {
		const plain = await get("/about?x=1", "", "http://aviobench.com");
		expect(plain.status).toBe(301);
		expect(plain.headers.get("Location")).toBe("https://aviobench.com/about?x=1");
		expect(plain.headers.get("Strict-Transport-Security")).toContain("max-age=31536000");
		const other = await get("/new", "", "https://aviobench.example.net");
		expect(other.status).toBe(301);
		expect(other.headers.get("Location")).toBe("https://aviobench.com/new");
	});

	it("tells browsers to keep using the secure address, and keeps other websites out", async () => {
		const real = await get("/about", "", "https://aviobench.com");
		expect(real.status).toBe(200);
		expect(real.headers.get("Strict-Transport-Security")).toBe("max-age=31536000; includeSubDomains");
		expect(real.headers.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
		expect(real.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
		expect(real.headers.get("X-Content-Type-Options")).toBe("nosniff");
		// The local preview has no secure address to insist on.
		expect((await get("/about")).headers.get("Strict-Transport-Security")).toBeNull();
	});

	it("slows down a visitor who hammers the sign-in, without touching ordinary reading", async () => {
		const from = (path: string, address: string) =>
			exports.default.fetch(
				new Request(`https://aviobench.com${path}`, { headers: { "CF-Connecting-IP": address }, redirect: "manual" }),
			);
		const answers: number[] = [];
		for (let n = 0; n < 30; n++) answers.push((await from("/signin", "203.0.113.7")).status);
		expect(answers[0]).toBe(303);
		expect(answers).toContain(429);
		const refused = await from("/signin", "203.0.113.7");
		expect(refused.status).toBe(429);
		expect(refused.headers.get("Retry-After")).toBe("60");
		expect(await refused.text()).toContain("Slow down a little");
		// Reading pages is not limited, and another visitor is not affected.
		expect((await from("/about", "203.0.113.7")).status).toBe(200);
		expect((await from("/signin", "198.51.100.20")).status).toBe(303);
	});

	it("removes invisible and direction-flipping characters from what people type", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie, {
			name: "Hidden\u200b \u202eTricks\u202c Bench",
			summary: "Checks that nothing unseen\u2066 survives\u2069 in a post.\ufeff",
			model_1: "Model\u200e A\u00ad",
		});
		const row = await env.DB.prepare("SELECT name, summary FROM benchmarks").first<{ name: string; summary: string }>();
		expect(row?.name).toBe("Hidden Tricks Bench");
		expect(row?.summary).toBe("Checks that nothing unseen survives in a post.");
		const score = await env.DB.prepare("SELECT model FROM scores").first<{ model: string }>();
		expect(score?.model).toBe("Model A");
		expect(path).toBe("/b/hidden-tricks-bench");
	});

	it("ignores account numbers written in odd ways when blocking", async () => {
		const owner = await signIn("owner");
		await signIn("author");
		const author = await person("author");
		for (const odd of [`0x${author.id.toString(16)}`, `${author.id}e0`, `${author.id}.0`]) {
			expect((await post(`/admin/block/${odd}`, {}, owner)).status).toBe(404);
		}
		expect((await env.DB.prepare("SELECT blocked FROM users WHERE id = ?1").bind(author.id).first<{ blocked: number }>())?.blocked).toBe(0);
	});
});

describe("the feed", () => {
	const title = (n: number) => `Post ${String(n).padStart(2, "0")} of the feed`;
	const cards = (text: string) => text.match(/<article class="post /g)?.length ?? 0;

	async function postMany(cookie: string, from: number, to: number, category = "regulations"): Promise<void> {
		for (let n = from; n <= to; n++) {
			await postBenchmark(cookie, { name: title(n), category });
			// As if posted over many days: one account may post only a few in a day.
			await env.DB.prepare("UPDATE benchmarks SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-2 days')").run();
		}
	}

	it("shows ten posts at a time, and hands out the older ones batch by batch", async () => {
		const cookie = await signIn("author");
		await postMany(cookie, 1, 23);

		// The page: the newest ten, the script that loads more on scrolling, and a link for the next ten.
		const page = await (await get("/")).text();
		expect(cards(page)).toBe(10);
		expect(page).toContain(title(23));
		expect(page).toContain(title(14));
		expect(page).not.toContain(title(13));
		expect(page).toMatch(/<script src="\/feed\.js\?v=[0-9a-f]{10}" defer><\/script>/);
		expect(page).toContain('<a class="btn btn-ghost" href="/?before=14" data-more="/more?before=14">Show older posts</a>');

		// The next batch comes on its own, without a page around it.
		const second = await get("/more?before=14");
		expect(second.status).toBe(200);
		expect(second.headers.get("X-Robots-Tag")).toBe("noindex");
		const secondText = await second.text();
		expect(secondText).not.toContain("<html");
		expect(secondText).not.toContain("<main");
		expect(cards(secondText)).toBe(10);
		expect(secondText).toContain(title(13));
		expect(secondText).toContain(title(4));
		expect(secondText).toContain('data-more="/more?before=4"');

		// The last batch says so and offers nothing further.
		const last = await (await get("/more?before=4")).text();
		expect(cards(last)).toBe(3);
		expect(last).toContain(title(1));
		expect(last).toContain("That is every post.");
		expect(last).not.toContain("data-more");
		expect(cards(await (await get("/more?before=1")).text())).toBe(0);
	});

	it("still works as plain pages for a browser without scripts", async () => {
		const cookie = await signIn("author");
		await postMany(cookie, 1, 12);
		const older = await (await get("/?before=3")).text();
		expect(older).toContain("<html");
		expect(older).toContain("Older posts");
		expect(cards(older)).toBe(2);
		expect(older).toContain("That is every post.");
		// A feed that fits in one batch has no link and no end note.
		const few = await (await get("/?category=safety")).text();
		expect(few).not.toContain("data-more");
		const all = await (await get("/")).text();
		expect(all).toContain('href="/?before=3"');
		expect(all).not.toContain("That is every post.");
	});

	it("keeps to the picked category while loading more", async () => {
		const cookie = await signIn("author");
		await postMany(cookie, 1, 3, "safety");
		await postMany(cookie, 4, 15, "regulations");

		const page = await (await get("/?category=regulations")).text();
		expect(cards(page)).toBe(10);
		expect(page).toContain('href="/?category=regulations&amp;before=6" data-more="/more?category=regulations&amp;before=6"');

		const rest = await (await get("/more?category=regulations&before=6")).text();
		expect(cards(rest)).toBe(2);
		expect(rest).not.toContain(title(3));
		expect(cards(await (await get("/more?before=6")).text())).toBe(5);
	});

	it("answers a nonsense request for more posts with a 404, and loads the script on the feed only", async () => {
		for (const path of ["/more", "/more?before=abc", "/more?before=-3", "/more?before=5&category=Not%20A%20Slug"]) {
			expect((await get(path)).status).toBe(404);
		}
		expect(await (await get("/models")).text()).not.toContain("<script");
		expect(await (await get("/about")).text()).not.toContain("<script");
	});
});

describe("posting a benchmark", () => {
	it("asks a signed-out visitor to sign in first", async () => {
		const response = await get("/new");
		expect(response.status).toBe(303);
		expect(response.headers.get("Location")).toBe("/signin?next=%2Fnew");
		const direct = await post("/new", GOOD);
		expect(direct.status).toBe(303);
		expect(direct.headers.get("Location")).toContain("/signin");
	});

	it("puts a posted benchmark in the feed at once", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie);
		expect(path).toBe("/b/part-145-regulation-q-a");

		const page = await (await get(path)).text();
		expect(page).toContain("Part-145 Regulation Q&amp;A");
		expect(page).toContain("AB-0001");
		expect(page).toContain("@test-developer");
		expect(page).toContain("<p>First paragraph.</p><p>Second paragraph.</p>");
		expect(page).toContain('<span class="result-val">87.5</span>');

		const home = await (await get("/")).text();
		expect(home).toContain('href="/b/part-145-regulation-q-a"');
		expect(home).toContain("250 tasks");
		expect(home).toContain('href="/?category=regulations"');
	});

	it("shows the post for checking first and saves nothing until it is confirmed", async () => {
		const cookie = await signIn("author");
		const typed = { ...GOOD, category: "", new_category: "Ground handling", model_2: "Model B", score_2: "91" };
		const response = await post("/new", typed, cookie);
		expect(response.status).toBe(200);
		const text = await response.text();
		expect(text).toContain("Check your post");
		expect(text).toContain("Nothing is posted yet.");
		expect(text).toContain("Part-145 Regulation Q&amp;A");
		expect(text).toContain("Ground handling");
		expect(text).toContain("<p>First paragraph.</p><p>Second paragraph.</p>");
		// The graph is drawn best first, as it will be on the post.
		expect(text).toContain('<span class="result-val">91</span>');
		expect(text.indexOf("Model B")).toBeLessThan(text.indexOf("Model A"));
		// Everything typed travels on to the two buttons.
		expect(text).toContain('name="confirm" value="1"');
		expect(text).toContain('name="edit" value="1"');
		expect(text).toContain('<input type="hidden" name="score_1" value="87.5">');
		expect(text).toContain('<input type="hidden" name="new_category" value="Ground handling">');
		// The test date is shown with each result, and travels on too.
		expect(text.match(/<span>Tested 2025-06-01<\/span>/g)).toHaveLength(2);
		expect(text).toContain('<input type="hidden" name="test_date" value="2025-06-01">');

		expect(await count("benchmarks")).toBe(0);
		expect(await count("scores")).toBe(0);
		expect(await count("categories")).toBe(6);
		expect(await (await get("/")).text()).toContain("No benchmarks posted yet");

		// Pressing "Post it now" sends the same values again, and only then is it saved.
		const posted = await post("/new", { ...typed, confirm: "1" }, cookie);
		expect(posted.status).toBe(303);
		expect(await count("benchmarks")).toBe(1);
		expect(await count("scores")).toBe(2);
		expect(await count("categories")).toBe(7);
	});

	it("goes back to the form from the check page with everything kept", async () => {
		const cookie = await signIn("author");
		const response = await post("/new", { ...GOOD, edit: "1" }, cookie);
		expect(response.status).toBe(200);
		const text = await response.text();
		expect(text).toContain("Post your benchmark");
		expect(text).toContain('value="Part-145 Regulation Q&amp;A"');
		expect(text).toContain('value="regulations" checked');
		expect(text).toContain('name="score_1" inputmode="decimal" maxlength="19" value="87.5"');
		expect(text).toMatch(/name="test_date" type="date" required[^>]* value="2025-06-01"/);
		expect(text).not.toContain("fixing below");
		expect(await count("benchmarks")).toBe(0);
	});

	it("asks for the test date, and saves it with every result typed on the form", async () => {
		const cookie = await signIn("author");
		const form = await (await get("/new", cookie)).text();
		expect(form).toContain('<label for="f-test_date">Test date');
		expect(form).toMatch(/name="test_date" type="date" required min="2015-01-01" max="\d{4}-\d{2}-\d{2}" value=""/);

		// Left out, not a date, in the future, far too old: each is refused in plain words.
		const refused: [string, string][] = [
			["", "Pick the day the test was run."],
			["last week", "Use a real date."],
			["2025-02-30", "Use a real date."],
			["2999-01-01", "The test date cannot be in the future."],
			["1999-01-01", "That date looks too old. Check the year."],
		];
		for (const [test_date, reason] of refused) {
			const response = await post("/new", { ...GOOD, test_date, confirm: "1" }, cookie);
			expect(response.status).toBe(422);
			const text = await response.text();
			expect(text).toContain("One thing needs fixing below.");
			expect(text).toContain('<li><a href="#f-test_date">Test date</a></li>');
			expect(text).toContain(reason);
			// What was typed is kept.
			expect(text).toContain('name="model_1" maxlength="80" value="Model A"');
		}
		expect(await count("benchmarks")).toBe(0);

		const path = await postBenchmark(cookie, { model_2: "Model B", score_2: "70", test_date: "2025-11-30" });
		const { results } = await env.DB.prepare("SELECT run_date FROM scores").all<{ run_date: string }>();
		expect(results.map((row) => row.run_date)).toEqual(["2025-11-30", "2025-11-30"]);
		expect((await (await get(path)).text()).match(/<span>Tested 2025-11-30<\/span>/g)).toHaveLength(2);
	});

	it("marks what is still to fill in, and lists what is missing with a link to each", async () => {
		const cookie = await signIn("author");
		const empty = await (await get("/new", cookie)).text();
		expect(empty).toContain("Still to fill in:");
		expect(empty.match(/class="need"/g)).toHaveLength(5); // name, sentence, category, results, test date
		expect(empty).toContain('<a class="todo-date" href="#f-test_date">Test date</a>');

		const response = await post("/new", { ...GOOD, summary: "", url: "", model_1: "", score_1: "" }, cookie);
		expect(response.status).toBe(422);
		const text = await response.text();
		// The link is optional, so leaving it out is not one of them.
		expect(text).toContain("2 things need fixing below.");
		expect(text).toContain('<li><a href="#f-summary">');
		expect(text).not.toContain('<li><a href="#f-url">');
		expect(text).toContain('<li><a href="#g-results">');
		expect(text).not.toContain('<li><a href="#f-name">');
		expect(await count("benchmarks")).toBe(0);
	});

	it("draws the graph from the results typed on the same form", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie, {
			model_1: "Model A",
			score_1: "87,5 %",
			model_2: "",
			score_2: "",
			model_3: "Model B",
			score_3: "71",
		});
		expect(await count("scores")).toBe(2);

		const page = await (await get(`${path}?done=posted`, cookie)).text();
		expect(page).toContain("The graph is drawn from your results.");
		expect(page).toContain('<span class="result-val">87.5</span>');
		expect(page.indexOf("Model A")).toBeLessThan(page.indexOf("Model B"));

		const home = await (await get("/")).text();
		expect(home).toContain("<b>87.5</b><span>Best score</span>");
		expect(home).toContain("bar-fill w71");
	});

	it("saves nothing when a result row is only half filled in, and keeps what was typed", async () => {
		const cookie = await signIn("author");
		const response = await post(
			"/new",
			{ ...GOOD, model_1: "Model A", score_1: "", model_2: "", score_2: "55", model_3: "Model C", score_3: "140" },
			cookie,
		);
		expect(response.status).toBe(422);
		const text = await response.text();
		expect(text).toContain("3 things need fixing below.");
		expect(text).toContain("Name the AI model that was tested.");
		expect(text).toContain("Enter the score as a number from 0 to 100");
		expect(text).toContain('name="model_1" maxlength="80" value="Model A"');
		expect(text).toContain('name="score_3" inputmode="decimal" maxlength="19" value="140"');
		expect(await count("benchmarks")).toBe(0);
		expect(await count("scores")).toBe(0);
	});

	it("asks for at least one result", async () => {
		const cookie = await signIn("author");
		const response = await post("/new", { ...GOOD, model_1: "", score_1: "" }, cookie);
		expect(response.status).toBe(422);
		const text = await response.text();
		expect(text).toContain("One thing needs fixing below.");
		expect(text).toContain("Add at least one result: an AI model and what it got.");
		expect(await count("benchmarks")).toBe(0);
	});

	it("adds another row on request, keeping what was typed and posting nothing", async () => {
		const cookie = await signIn("author");
		const first = await (await get("/new", cookie)).text();
		expect(first).toContain('name="model_3"');
		expect(first).not.toContain('name="model_4"');

		// Half-finished form: adding a row must not complain about it.
		const response = await post("/new", { ...GOOD, url: "", more: "1" }, cookie);
		expect(response.status).toBe(200);
		const text = await response.text();
		expect(text).toContain('name="rows" value="4"');
		expect(text).toContain('name="model_4"');
		expect(text).not.toContain('name="model_5"');
		expect(text).toContain('value="Part-145 Regulation Q&amp;A"');
		expect(text).toContain('name="model_1" maxlength="80" value="Model A"');
		expect(text).toMatch(/name="test_date" type="date" required[^>]* value="2025-06-01"/);
		expect(text).not.toContain("fixing below");
		expect(await count("benchmarks")).toBe(0);

		// A model typed into the added row is saved with the post.
		const path = await postBenchmark(cookie, { rows: "4", model_4: "Model Z", score_4: "40" });
		expect(await count("scores")).toBe(2);
		expect(await (await get(path)).text()).toContain("Model Z");
	});

	it("stops growing the form at twenty rows", async () => {
		const cookie = await signIn("author");
		const text = await (await post("/new", { ...GOOD, rows: "20", more: "1" }, cookie)).text();
		expect(text).toContain('name="model_20"');
		expect(text).not.toContain('name="model_21"');
		expect(text).not.toContain("Add another model");
		// A made-up row count cannot make the form bigger either.
		const huge = await (await post("/new", { ...GOOD, rows: "5000", more: "1" }, cookie)).text();
		expect(huge).not.toContain('name="model_21"');
	});

	it("offers the result rows when posting, not when editing the details", async () => {
		const cookie = await signIn("author");
		expect(await (await get("/new", cookie)).text()).toContain('name="score_1"');
		const path = await postBenchmark(cookie);
		expect(await (await get(`${path}/edit`, cookie)).text()).not.toContain('name="score_1"');
	});

	it("never lets posted text become page code", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie, {
			name: '<script>alert("x")</script>',
			summary: "A summary with <img src=x onerror=alert(1)> inside it.",
			new_category: "<b>Bold</b> & co",
			description: "</section><script>bad()</script>",
		});
		const risky = {
			...GOOD,
			name: '<script>alert("x")</script>',
			summary: "A summary with <img src=x onerror=alert(1)> inside it.",
			new_category: "<b>Bold</b> & co",
			description: "</section><script>bad()</script>",
			model_1: '"><script>alert(2)</script>',
		};
		const pages = [
			await (await post("/new", risky, cookie)).text(), // the check page
			await (await post("/new", { ...risky, edit: "1" }, cookie)).text(), // back on the form
		];
		for (const address of [path, "/", "/new"]) pages.push(await (await get(address, cookie)).text());
		for (const text of pages) {
			expect(text).not.toContain("<script>");
			expect(text).not.toContain("<img src=x");
			expect(text).not.toContain("<b>Bold</b>");
		}
		expect(await (await get(path)).text()).toContain("&lt;script&gt;");
	});

	it("rejects unsafe links and missing fields with plain messages", async () => {
		const cookie = await signIn("author");
		const response = await post("/new", { ...GOOD, name: "", url: "javascript:alert(1)", category: "" }, cookie);
		expect(response.status).toBe(422);
		const text = await response.text();
		expect(text).toContain("3 things need fixing below.");
		expect(text).toContain("That link does not look right.");
		expect(text).toContain("Pick a category, or create your own.");
		expect(await count("benchmarks")).toBe(0);
	});

	it("gives two benchmarks with the same name different addresses", async () => {
		const cookie = await signIn("author");
		expect(await postBenchmark(cookie)).toBe("/b/part-145-regulation-q-a");
		expect(await postBenchmark(cookie)).toBe("/b/part-145-regulation-q-a-2");
	});

	it("refuses a form sent from another website", async () => {
		const cookie = await signIn("author");
		const response = await post("/new", GOOD, cookie, { origin: "https://evil.example" });
		expect(response.status).toBe(403);
		expect(await count("benchmarks")).toBe(0);
	});
});

describe("categories", () => {
	it("lets a developer create their own category", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie, { category: "", new_category: "Ground handling" });
		expect(await (await get(path)).text()).toContain("Ground handling");

		const home = await (await get("/")).text();
		expect(home).toContain('href="/?category=ground-handling"');
		// The new category is offered to the next developer.
		const other = await signIn("other");
		expect(await (await get("/new", other)).text()).toContain('value="ground-handling"');
	});

	it("reuses a category instead of making a second one with the same name", async () => {
		const cookie = await signIn("author");
		await postBenchmark(cookie, { category: "", new_category: "Ground handling" });
		await postBenchmark(cookie, { name: "Second", category: "", new_category: "  ground   HANDLING " });
		await postBenchmark(cookie, { name: "Third", category: "", new_category: "regulations" });
		expect(await count("categories")).toBe(7); // six starters plus one
	});

	it("shows only one category's posts when a category is picked", async () => {
		const cookie = await signIn("author");
		await postBenchmark(cookie, { name: "Rules benchmark" });
		await postBenchmark(cookie, { name: "Safety benchmark", category: "safety" });
		const filtered = await (await get("/?category=safety")).text();
		expect(filtered).toContain("Safety benchmark");
		expect(filtered).not.toContain("Rules benchmark");
		// A category nobody uses is not a page.
		expect((await get("/?category=training")).status).toBe(303);
	});

	it("drops a developer-made category when its last post goes, but keeps the starters", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie, { category: "", new_category: "Ground handling" });
		expect(await count("categories")).toBe(7);
		await post(`${path}/delete`, {}, cookie);
		expect(await count("categories")).toBe(6);
		expect(await (await get("/new", cookie)).text()).not.toContain("ground-handling");
	});

	it("rejects a category that does not exist", async () => {
		const cookie = await signIn("author");
		const response = await post("/new", { ...GOOD, category: "made-up" }, cookie);
		expect(response.status).toBe(422);
		expect(await count("benchmarks")).toBe(0);
	});
});

describe("results", () => {
	it("draws results best first and shows the best ones on the post in the feed", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie);
		await addResult(cookie, path, "Model B", "71.25");
		await addResult(cookie, path, "Model C", "64");
		await addResult(cookie, path, "Model D", "50");

		const page = await (await get(path)).text();
		expect(page.indexOf("Model A")).toBeLessThan(page.indexOf("Model B"));
		expect(page.indexOf("Model B")).toBeLessThan(page.indexOf("Model C"));
		expect(page).toContain('<span class="result-val">87.5</span>');
		expect(page).toContain("bar-fill w88");

		// The post in the feed shows the best three; the fourth is only counted.
		const home = await (await get("/")).text();
		const card = home.slice(home.indexOf('<article class="post'), home.indexOf("</article>"));
		expect(card).toContain("<b>87.5</b><span>Best score</span>");
		expect(card).toContain('<span class="bar-name">Model C</span>');
		expect(card).not.toContain('<span class="bar-name">Model D</span>');
		expect(card).toContain("+ 1 more result");
		expect(card).toContain("4 results");
	});

	it("accepts only scores from 0 to 100 and no future dates", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie);
		for (const score of ["very good", "101", "-5", "0.913x"]) {
			const response = await post(`${path}/results`, { model: "Model A", score, run_date: "2999-01-01" }, cookie);
			expect(response.status).toBe(422);
			const text = await response.text();
			expect(text).toContain("Enter the score as a number from 0 to 100");
			expect(text).toContain("The test date cannot be in the future.");
		}
		// A result added later needs its test date as well.
		const undated = await post(`${path}/results`, { model: "Model B", score: "50", run_date: "" }, cookie);
		expect(undated.status).toBe(422);
		expect(await undated.text()).toContain("Pick the day the test was run.");
		expect(await count("scores")).toBe(1); // only the one that came with the post
		await addResult(cookie, path, "Model B", "100");
		await addResult(cookie, path, "Model C", "0");
		expect(await count("scores")).toBe(3);
	});

	it("lets the author remove a result, but never the last one", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie);
		// With one result there is nothing to remove.
		expect(await (await get(path, cookie)).text()).not.toContain(">Remove</button>");
		const only = await env.DB.prepare("SELECT id FROM scores").first<{ id: number }>();
		expect((await post(`${path}/results/${only?.id}/delete`, {}, cookie)).status).toBe(409);
		expect(await count("scores")).toBe(1);

		await addResult(cookie, path, "Model B", "60");
		expect(await (await get(path, cookie)).text()).toContain(">Remove</button>");
		expect((await post(`${path}/results/${only?.id}/delete`, {}, cookie)).status).toBe(303);
		expect(await count("scores")).toBe(1);
		const page = await (await get(path)).text();
		expect(page).toContain("Model B");
		expect(page).not.toContain("Model A");
	});

	it("removes a benchmark's results when the benchmark is deleted", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie);
		await addResult(cookie, path, "Model A", "90");
		const deleted = await post(`${path}/delete`, {}, cookie);
		expect(deleted.status).toBe(303);
		expect((await get(path)).status).toBe(404);
		expect(await count("scores")).toBe(0);
	});
});

/** Typed on the form: three models with a score and one extra number, drawn as dots. */
const DOTS = {
	chart: "dots",
	extra1_name: "Cost per task",
	extra1_unit: "$",
	model_1: "Model A",
	score_1: "87,5",
	extra1_1: "0,9",
	model_2: "Model B",
	score_2: "81",
	extra1_2: "0.35",
	model_3: "Model C",
	score_3: "74",
	extra1_3: "0.12",
};

/** The details of a post without its results, as the edit form sends them. */
function detailsOf(fields: Record<string, string>): Record<string, string> {
	return Object.fromEntries(Object.entries(fields).filter(([key]) => !/_\d+$/.test(key) && key !== "rows" && key !== "test_date"));
}

describe("dot graphs", () => {
	it("draws each result as a dot, placed by its score and its extra number", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie, DOTS);
		const page = await (await get(path)).text();
		expect(page).toContain('class="plot plot-full"');
		// Best result: 87.5 up, 0.9 of 1 across. The others follow their own numbers.
		expect(page).toContain('<span class="dot dot-best px90 py88">1</span>');
		expect(page).toContain('<span class="dot px35 py81">2</span>');
		expect(page).toContain('<span class="dot px12 py74">3</span>');
		expect(page).toContain("Cost per task ($) →");
		expect(page).toContain("Graph: score against <b>Cost per task</b>");
		expect(page).toContain("<span>Cost per task</span><b>$0.9</b>");
		const feed = await (await get("/")).text();
		expect(feed).toContain('class="plot"');
		expect(feed).toContain('<span class="legend">');
	});

	it("shows the dot graph on the check page before anything is saved", async () => {
		const cookie = await signIn("author");
		const check = await post("/new", { ...GOOD, ...DOTS }, cookie);
		expect(check.status).toBe(200);
		const text = await check.text();
		expect(text).toContain("Check your post");
		expect(text).toContain('<span class="dot dot-best px90 py88">1</span>');
		expect(text).toContain('<input type="hidden" name="chart" value="dots">');
		expect(text).toContain('<input type="hidden" name="extra1_1" value="0.9">');
		expect(await count("benchmarks")).toBe(0);
	});

	it("needs a named extra number, and its value for at least one model", async () => {
		const cookie = await signIn("author");
		const unnamed = await post("/new", { ...GOOD, ...DOTS, extra1_name: "", confirm: "1" }, cookie);
		expect(unnamed.status).toBe(422);
		expect(await unnamed.text()).toContain("A dot graph needs an extra number to go along the bottom.");
		const empty = await post("/new", { ...GOOD, ...DOTS, extra1_1: "", extra1_2: "", extra1_3: "", confirm: "1" }, cookie);
		expect(empty.status).toBe(422);
		expect(await empty.text()).toContain("The dot graph needs “Cost per task” for at least one model.");
		expect(await count("benchmarks")).toBe(0);
	});

	it("lists a result without that number, but does not draw it", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie, { ...DOTS, extra1_2: "" });
		const page = await (await get(path)).text();
		expect(page).toContain("Not on the graph: no Cost per task");
		expect(page).toContain('<span class="dot px12 py74">3</span>');
		expect(page).not.toContain("py81");
	});

	it("can be switched on later: bars are shown until a result has the number", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie);
		const saved = await post(`${path}/edit`, { ...detailsOf(GOOD), chart: "dots", extra1_name: "Time per task" }, cookie);
		expect(saved.status).toBe(303);
		const page = await (await get(path)).text();
		expect(page).toContain("Not on the graph: no Time per task");
		expect(page).not.toContain('class="plot');
		await post(`${path}/results`, { model: "Model D", score: "60", extra1: "30", run_date: "2025-06-02" }, cookie);
		const after = await (await get(path)).text();
		expect(after).toContain('class="plot plot-full"');
		expect(after).toContain('<span class="dot px75 py60">2</span>');
	});

	it("fits the scale up the side to results that are not scores", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie, { ...DOTS, measure: "time", score_1: "250", score_2: "400", score_3: "900" });
		const page = await (await get(path)).text();
		expect(page).toContain('class="plot plot-wide plot-full"');
		expect(page).toContain("Time (s) ↑ lower is better");
		expect(page).toContain('<span class="dot dot-best px90 py25">1</span>');
	});

	it("chooses a scale that fits the numbers", () => {
		const even = scaleFor([0.9, 0.35, 0.12]);
		expect(even.ticks.map((tick) => tick.label)).toEqual(["0", "0.25", "0.5", "0.75", "1"]);
		expect(even.place(0.5)).toBeCloseTo(50);
		// A wide range is spread out by size, so small numbers do not pile up in a corner.
		const wide = scaleFor([0.02, 1, 40]);
		expect(wide.ticks.map((tick) => tick.label)).toEqual(["0.02", "0.1", "1", "10", "50"]);
		expect(wide.place(1)).toBeCloseTo(50);
		expect(wide.place(0.02)).toBeCloseTo(0);
		expect(scaleFor([0.03, 0.12, 1.45]).ticks.map((tick) => tick.label)).toEqual(["0.02", "0.1", "1", "2"]);
		// Over a huge range only some of the numbers are printed, so they never run into each other.
		const huge = scaleFor([0.001, 900000]).ticks.map((tick) => tick.at);
		expect(huge.every((at, i) => i === 0 || at - (huge[i - 1] ?? 0) >= 15)).toBe(true);
		expect(scaleFor([0]).place(0)).toBe(0);
		expect(scaleFor([250000, 1200000]).ticks.map((tick) => tick.label)).toEqual(["0", "500k", "1M", "1.5M", "2M"]);
	});
});

describe("measuring something other than a score", () => {
	const TIMES = {
		measure: "time",
		metric: "",
		model_1: "Slow model",
		score_1: "120",
		model_2: "Quick model",
		score_2: "12,5",
		model_3: "Middle model",
		score_3: "60",
	};

	it("ranks a time with the lowest first, in seconds unless another unit is given", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie, TIMES);
		const page = await (await get(path)).text();
		const order = ["Quick model", "Middle model", "Slow model"].map((name) => page.indexOf(`<span class="result-name">${name}`));
		expect(order.every((at, i) => at > 0 && (i === 0 || at > (order[i - 1] ?? 0)))).toBe(true);
		expect(page).toContain("Time · lower is better");
		expect(page).toContain('<span class="result-val">12.5 s</span>');
		expect(page).toContain("<b>12.5 s</b><span>Best result</span>");
		// The longest bar is the largest number, so lengths can be compared by eye.
		expect(page).toContain('class="bar-fill w100"');
		expect(page).toContain('class="bar-fill w50"');
		expect(page).toContain('class="bar-fill w10"');
		const feed = await (await get("/")).text();
		expect(feed.indexOf("Quick model")).toBeLessThan(feed.indexOf("Slow model"));
		expect(feed).toContain('<span class="bar-val">12.5 s</span>');
		const minutes = await postBenchmark(cookie, { ...TIMES, unit: "min" });
		expect(await (await get(minutes)).text()).toContain('<span class="result-val">12.5 min</span>');
	});

	it("shows the same order and units on the check page", async () => {
		const cookie = await signIn("author");
		const text = await (await post("/new", { ...GOOD, ...TIMES, measure: "cost" }, cookie)).text();
		expect(text).toContain("Check your post");
		expect(text.indexOf("Quick model")).toBeLessThan(text.indexOf("Slow model"));
		expect(text).toContain('<span class="result-val">$12.5</span>');
		expect(text).toContain('<input type="hidden" name="measure" value="cost">');
	});

	it("takes numbers above 100, and asks which way is better only for something else", async () => {
		const cookie = await signIn("author");
		const money = { measure: "other", unit: "$", metric: "Money left", model_1: "Poor", score_1: "500", model_2: "Rich", score_2: "16484.21" };
		const page = await (await get(await postBenchmark(cookie, money))).text();
		expect(page).toContain('<span class="result-val">$16,484.21</span>');
		expect(page.indexOf('result-name">Rich')).toBeLessThan(page.indexOf('result-name">Poor'));
		const lower = await (await get(await postBenchmark(cookie, { ...money, better: "lower" }))).text();
		expect(lower.indexOf('result-name">Poor')).toBeLessThan(lower.indexOf('result-name">Rich'));
		// A time cannot be declared better when it is longer.
		await postBenchmark(cookie, { ...TIMES, better: "higher" });
		const stored = await env.DB.prepare("SELECT better FROM benchmarks ORDER BY id DESC LIMIT 1").first<{ better: string }>();
		expect(stored?.better).toBe("lower");
	});

	it("refuses numbers it could misread, and still holds a score to 0 to 100", async () => {
		const cookie = await signIn("author");
		for (const score_1 of ["1,200", "12 s", "-3", "fast"]) {
			const response = await post("/new", { ...GOOD, ...TIMES, score_1, confirm: "1" }, cookie);
			expect(response.status).toBe(422);
			expect(await response.text()).toContain("Enter the result as a plain number");
		}
		const score = await post("/new", { ...GOOD, score_1: "120", confirm: "1" }, cookie);
		expect(score.status).toBe(422);
		expect(await count("benchmarks")).toBe(0);
	});

	it("keeps times and costs out of the model scores", async () => {
		const cookie = await signIn("author");
		await postBenchmark(cookie, TIMES);
		expect(await (await get("/models")).text()).toContain("No results have been posted yet");
		await postBenchmark(cookie, { model_1: "Quick model", score_1: "80" });
		const page = await (await get("/models")).text();
		expect(page).toContain("Quick model");
		expect(page).not.toContain("Slow model");
		expect(page).toContain("<b>80</b><span>Total</span>");
		expect(page).toContain("Based on 1 benchmark from 1 developer");
	});

	it("can be changed later, but not to a score when results are above 100", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie, TIMES);
		const refused = await post(`${path}/edit`, { ...detailsOf(GOOD), measure: "score" }, cookie);
		expect(refused.status).toBe(422);
		expect(await refused.text()).toContain("Some results on this post are above 100");
		expect((await post(`${path}/edit`, { ...detailsOf(GOOD), metric: "", measure: "cost" }, cookie)).status).toBe(303);
		const page = await (await get(path)).text();
		expect(page).toContain("Cost · lower is better");
		expect(page).toContain('<span class="result-val">$12.5</span>');
	});
});

describe("the optional extras of a post", () => {
	it("needs none of them: name, sentence, category, one result and a test date are enough", async () => {
		const cookie = await signIn("author");
		const { name, summary, category, model_1, score_1, test_date } = GOOD;
		const response = await post("/new", { name, summary, category, model_1, score_1, test_date, confirm: "1" }, cookie);
		expect(response.status).toBe(303);
		const page = await (await get("/b/part-145-regulation-q-a")).text();
		expect(page).toContain("The author gave no link to the benchmark itself.");
		expect(page).not.toContain("Open the benchmark");
		expect(await (await get("/")).text()).not.toContain("Open benchmark");
		const form = await (await get("/new", cookie)).text();
		expect(form).toContain('Link to the benchmark <span class="opt">optional</span>');
		expect(form).toContain('Main result <span class="opt">optional</span>');
		expect(form).toContain('Extra numbers <span class="opt">optional</span>');
		expect(form).not.toContain("todo-url");
	});

	it("shows up to four extra numbers with their units, and a dash where one is missing", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie, {
			extra1_name: "Time per task",
			extra2_name: "Cost per task",
			extra3_name: "Same answer when repeated",
			extra4_name: "Words read",
			extra1_1: "29.4",
			extra2_1: "0,13",
			extra4_1: "11017",
		});
		const page = await (await get(path)).text();
		expect(page).toContain('class="extras extras-4"');
		// The ready-made ones bring their usual unit.
		expect(page).toContain("<span>Time per task</span><b>29.4 s</b>");
		expect(page).toContain("<span>Cost per task</span><b>$0.13</b>");
		expect(page).toContain("<span>Same answer when repeated</span><b>–</b>");
		expect(page).toContain("<span>Words read</span><b>11,017</b>");
		const odd = await post(`${path}/results`, { model: "B", score: "5", extra2: "$1", run_date: "2025-06-02" }, cookie);
		expect(odd.status).toBe(422);
		expect(await odd.text()).toContain("Enter “Cost per task” as a plain number");
	});

	it("drops numbers typed for a slot without a name, and removes them when a name is emptied", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie, { extra1_name: "Time per task", extra2_name: "Cost per task", extra1_1: "5", extra2_1: "0.2", extra3_1: "9" });
		const values = async () => (await env.DB.prepare("SELECT extras FROM scores").first<{ extras: string }>())?.extras;
		expect(JSON.parse((await values()) ?? "")).toEqual({ "1": 5, "2": 0.2 });
		await post(`${path}/edit`, { ...detailsOf(GOOD), extra2_name: "Price", extra2_unit: "$" }, cookie);
		expect(JSON.parse((await values()) ?? "")).toEqual({ "2": 0.2 });
		const page = await (await get(path)).text();
		expect(page).toContain("<span>Price</span><b>$0.2</b>");
		expect(page).not.toContain("Time per task");
	});

	it("shows the setting and the runs behind a result", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie, {
			model_1: "Model A", score_1: "89.7", setting_1: "high thinking", runs_1: "3", low_1: "84,6", high_1: "92.3",
			model_2: "Model A", score_2: "80", setting_2: "low thinking",
		});
		const page = await (await get(path)).text();
		expect(page).toContain('Model A <span class="result-setting">high thinking</span>');
		expect(page).toContain("3 runs, from 84.6 to 92.3");
		expect(page).toContain('<span class="bar-end px85"></span><span class="bar-end px92"></span>');
		// In the feed the setting tells the two results of one model apart.
		const feed = await (await get("/")).text();
		expect(feed).toContain("Model A · high thinking");
		expect(feed).toContain("Model A · low thinking");
		// Where every model is there once, the feed keeps the names short.
		await postBenchmark(cookie, { model_1: "Model Q", setting_1: "medium thinking", runs_1: "3", low_1: "87.5", high_1: "87.5" });
		expect(await (await get("/")).text()).not.toContain("Model Q · medium thinking");
		expect(await (await get("/b/part-145-regulation-q-a-2")).text()).toContain("3 runs, all 87.5");
	});

	it("checks the runs: whole numbers, both ends or neither, and the result in between", async () => {
		const cookie = await signIn("author");
		const attempts: [Record<string, string>, string][] = [
			[{ runs_1: "2.5" }, "whole number"],
			[{ low_1: "80" }, "Give both the lowest and the highest result"],
			[{ low_1: "90", high_1: "95" }, "should lie between"],
			[{ low_1: "80", high_1: "101" }, "as plain numbers"],
		];
		for (const [fields, problem] of attempts) {
			const response = await post("/new", { ...GOOD, ...fields, confirm: "1" }, cookie);
			expect(response.status).toBe(422);
			expect(await response.text()).toContain(problem);
		}
		expect(await count("benchmarks")).toBe(0);
	});

	it("says how the test was run and what was timed", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie, { method: "Database with embeddings", timing: "One task, one at a time" });
		const page = await (await get(path)).text();
		expect(page).toContain("<dt>How it was run</dt><dd>Database with embeddings</dd>");
		expect(page).toContain("<dt>What was timed</dt><dd>One task, one at a time</dd>");
		expect(await (await get(await postBenchmark(cookie))).text()).not.toContain("How it was run");
	});

	it("keeps everything on the way back from the check page, and on the edit form", async () => {
		const cookie = await signIn("author");
		const typed = {
			...GOOD, measure: "other", unit: "points", better: "lower", extra1_name: "Words read", extra1_unit: "k",
			method: "Agent with tools", timing: "The whole run, one at a time",
			extra1_1: "11", setting_1: "high thinking", runs_1: "3", low_1: "80", high_1: "90",
		};
		const back = await (await post("/new", { ...typed, edit: "1" }, cookie)).text();
		for (const [name, value] of Object.entries({ unit: "points", extra1_name: "Words read", extra1_unit: "k", method: "Agent with tools",
			timing: "The whole run, one at a time", extra1_1: "11", setting_1: "high thinking", runs_1: "3", low_1: "80", high_1: "90" })) {
			expect(back).toMatch(new RegExp(`name="${name}"[^>]*value="${value}"`));
		}
		expect(back).toContain('value="other" id="f-measure-other" checked');
		expect(back).toContain('name="better" value="lower" checked');
		expect(back).toContain('<span data-extra-label="1">Words read</span>');
		const path = await postBenchmark(cookie, typed);
		const edit = await (await get(`${path}/edit`, cookie)).text();
		expect(edit).toContain('value="other" id="f-measure-other" checked');
		expect(edit).toMatch(/name="extra1_name"[^>]*value="Words read"/);
		expect(edit).toMatch(/name="method"[^>]*value="Agent with tools"/);
	});

	it("shows what people type here as text, never as page code", async () => {
		const cookie = await signIn("author");
		const nasty = "<script>x</script>";
		const path = await postBenchmark(cookie, { extra1_name: nasty, extra1_unit: "<b>", extra1_1: "1", setting_1: nasty, method: nasty, timing: nasty });
		for (const page of [path, "/", `${path}/edit`]) expect(await (await get(page, cookie)).text()).not.toContain("<script>x");
	});
});

describe("model scores", () => {
	it("gives each model a score per category and a total", async () => {
		const author = await signIn("author");
		const other = await signIn("other");
		// Alpha: regulations = average of 80 and 60 = 70; safety = 90; total = average of 70 and 90 = 80.
		const rules1 = await postBenchmark(author, { name: "Rules one", model_1: "Alpha 1", score_1: "80" });
		const rules2 = await postBenchmark(other, { name: "Rules two", model_1: "ALPHA 1", score_1: "60" });
		const safety = await postBenchmark(author, {
			name: "Safety one",
			category: "safety",
			model_1: "Alpha 1",
			score_1: "90",
		});
		expect(safety).toBe("/b/safety-one");
		await addResult(author, rules1, "alpha-1", "50"); // same model, worse run: the best one counts
		// Bravo: tested on one benchmark only.
		await addResult(author, rules1, "Bravo", "75");

		const text = await (await get("/models")).text();
		const alpha = text.slice(text.indexOf("<h2>Alpha 1</h2>"), text.indexOf("<h2>Bravo</h2>"));
		expect(alpha).toContain("<b>80</b><span>Total</span>");
		expect(alpha).toMatch(/Regulations<\/span>[\s\S]*?<span class="bar-val">70<\/span>/);
		expect(alpha).toMatch(/Safety<\/span>[\s\S]*?<span class="bar-val">90<\/span>/);
		expect(alpha).toContain("Based on 3 benchmarks from 2 developers");

		const bravo = text.slice(text.indexOf("<h2>Bravo</h2>"));
		expect(bravo).toContain("<b>75</b><span>Total</span>");
		expect(bravo).toContain("Based on 1 benchmark from 1 developer");
		// Different spellings of one model do not become separate cards,
		// and the first spelling is the one shown everywhere.
		expect(text).not.toContain("<h2>alpha-1</h2>");
		expect(text).not.toContain("<h2>ALPHA 1</h2>");
		const second = await (await get(rules2)).text();
		expect(second).toContain('<span class="result-name">Alpha 1</span>');
		expect(second).not.toContain("ALPHA 1");

		// The front page shows the leaders.
		const home = await (await get("/")).text();
		expect(home).toMatch(/mini-name">Alpha 1<\/span>\s*<b class="mini-score">80<\/b>/);
	});

	it("shows a plain message when nothing has been posted", async () => {
		const response = await get("/models");
		expect(response.status).toBe(200);
		expect(await response.text()).toContain("there are no model scores to show");
	});
});

describe("who may change what", () => {
	it("stops another developer from changing someone else's post", async () => {
		const author = await signIn("author");
		const other = await signIn("other");
		const path = await postBenchmark(author);

		expect((await get(`${path}/edit`, other)).status).toBe(403);
		expect((await post(`${path}/edit`, { ...GOOD, name: "Hijacked name" }, other)).status).toBe(403);
		expect((await post(`${path}/results`, { model: "Fake", score: "100" }, other)).status).toBe(403);
		expect((await post(`${path}/delete`, {}, other)).status).toBe(403);

		const page = await (await get(path, other)).text();
		expect(page).toContain("Part-145 Regulation Q&amp;A");
		expect(page).not.toContain("Add a result");
		expect(page).not.toContain("Fake");
	});

	it("sends a signed-out visitor to sign in before any change", async () => {
		const author = await signIn("author");
		const path = await postBenchmark(author);
		const response = await post(`${path}/delete`, {});
		expect(response.status).toBe(303);
		expect(response.headers.get("Location")).toContain("/signin");
		expect((await get(path)).status).toBe(200);
	});

	it("lets the author edit their own post, including its category", async () => {
		const author = await signIn("author");
		const path = await postBenchmark(author);
		const saved = await post(`${path}/edit`, { ...GOOD, name: "Renamed benchmark", category: "safety" }, author);
		expect(saved.status).toBe(303);
		const page = await (await get(path)).text();
		expect(page).toContain("Renamed benchmark");
		expect(page).toContain('href="/?category=safety"');
	});

	it("does not let even the owner change someone else's post or add results to it", async () => {
		const author = await signIn("author");
		const owner = await signIn("owner");
		const path = await postBenchmark(author);

		const page = await (await get(path, owner)).text();
		expect(page).toContain("Moderator tools");
		expect(page).toContain("Delete this post");
		expect(page).not.toContain("Add a result");
		expect(page).not.toContain("Edit details");
		expect(page).not.toContain(">Remove</button>");

		expect((await get(`${path}/edit`, owner)).status).toBe(403);
		expect((await post(`${path}/edit`, { ...GOOD, name: "Changed by the owner" }, owner)).status).toBe(403);
		expect((await post(`${path}/results`, { model: "Owner's model", score: "100" }, owner)).status).toBe(403);
		const result = await env.DB.prepare("SELECT id FROM scores").first<{ id: number }>();
		expect((await post(`${path}/results/${result?.id}/delete`, {}, owner)).status).toBe(403);

		const after = await (await get(path)).text();
		expect(after).toContain("Part-145 Regulation Q&amp;A");
		expect(after).not.toContain("Owner's model");
		expect(await count("scores")).toBe(1);
	});

	it("lets the owner remove any post and block an account", async () => {
		const author = await signIn("author");
		const owner = await signIn("owner");
		const first = await postBenchmark(author);
		await postBenchmark(author, { name: "Second benchmark" });

		expect((await post(`${first}/delete`, {}, owner)).status).toBe(303);
		expect((await get(first)).status).toBe(404);

		const authorRow = await env.DB.prepare("SELECT id FROM users WHERE login = 'test-developer'").first<{ id: number }>();
		// An ordinary developer cannot block anyone.
		const other = await signIn("other");
		expect((await post(`/admin/block/${authorRow?.id}`, {}, other)).status).toBe(404);

		expect((await post(`/admin/block/${authorRow?.id}`, {}, owner)).status).toBe(303);
		expect(await count("benchmarks")).toBe(0);

		// The old sign-in no longer works, and a fresh one cannot post.
		expect((await get("/new", author)).status).toBe(303);
		const again = await signIn("author");
		expect((await get("/new", again)).status).toBe(403);
		expect((await post("/new", GOOD, again)).status).toBe(403);
	});
});

describe("my benchmarks", () => {
	it("asks a signed-out visitor to sign in, and is only in the menu when signed in", async () => {
		const response = await get("/mine");
		expect(response.status).toBe(303);
		expect(response.headers.get("Location")).toBe("/signin?next=%2Fmine");
		expect(await (await get("/")).text()).not.toContain('href="/mine"');
		const cookie = await signIn("author");
		expect(await (await get("/", cookie)).text()).toContain('<a href="/mine">My benchmarks</a>');
	});

	it("lists only the developer's own posts, with edit and delete for each", async () => {
		const author = await signIn("author");
		const other = await signIn("other");
		expect(await (await get("/mine", author)).text()).toContain("You have not posted a benchmark yet.");

		await postBenchmark(author, { name: "Mine one" });
		await postBenchmark(author, { name: "Mine two", model_2: "Model B", score_2: "95" });
		await postBenchmark(other, { name: "Somebody else's" });

		const text = await (await get("/mine", author)).text();
		expect(text).toContain("Mine one");
		expect(text).toContain("Mine two");
		expect(text).not.toContain("Somebody else");
		expect(text.indexOf("Mine two")).toBeLessThan(text.indexOf("Mine one")); // newest first
		expect(text).toContain("<b>95</b><span>Best score</span>");
		expect(text).toContain('href="/b/mine-one/edit"');
		expect(text).toContain('href="/b/mine-one#add-result"');
		expect(text).toContain('action="/b/mine-one/delete?from=mine"');
	});

	it("goes back to the list after deleting a post from it", async () => {
		const author = await signIn("author");
		await postBenchmark(author, { name: "Mine one" });
		await postBenchmark(author, { name: "Mine two" });
		const deleted = await post("/b/mine-one/delete?from=mine", {}, author);
		expect(deleted.status).toBe(303);
		expect(deleted.headers.get("Location")).toBe("/mine?done=deleted");
		const text = await (await get("/mine?done=deleted", author)).text();
		expect(text).toContain("Post deleted.");
		expect(text).toContain("Mine two");
		expect(text).not.toContain("Mine one");
		expect(await count("benchmarks")).toBe(1);
		// Another developer cannot delete it this way either.
		const other = await signIn("other");
		expect((await post("/b/mine-two/delete?from=mine", {}, other)).status).toBe(403);
		expect(await count("benchmarks")).toBe(1);
	});
});

describe("limits on posting", () => {
	it("lets one account post five benchmarks in a day, then asks it to come back tomorrow", async () => {
		const cookie = await signIn("author");
		for (let n = 1; n <= 5; n++) await postBenchmark(cookie, { name: `Benchmark number ${n}` });

		const sixth = await post("/new", { ...GOOD, name: "Benchmark number 6", confirm: "1" }, cookie);
		expect(sixth.status).toBe(429);
		expect(await sixth.text()).toContain("one account can post up to 5 benchmarks in 24 hours");
		// The form itself says so too, before anything is typed.
		expect((await get("/new", cookie)).status).toBe(429);
		expect(await count("benchmarks")).toBe(5);

		// A day later the account can post again.
		await env.DB.prepare("UPDATE benchmarks SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-25 hours')").run();
		expect((await get("/new", cookie)).status).toBe(200);
		await postBenchmark(cookie, { name: "Benchmark number 6" });

		// Other accounts were never affected, and the owner is not limited.
		const owner = await signIn("owner");
		for (let n = 1; n <= 6; n++) await postBenchmark(owner, { name: `Owner benchmark ${n}` });
		expect(await count("benchmarks")).toBe(12);
	});

	it("holds back a GitHub account that is only a few days old", async () => {
		const cookie = await signIn("author");
		const made = (daysAgo: number) =>
			env.DB.prepare(
				"UPDATE users SET github_created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?1) WHERE login = 'test-developer'",
			)
				.bind(`-${daysAgo * 24} hours`)
				.run();

		await made(1);
		const form = await get("/new", cookie);
		expect(form.status).toBe(403);
		const text = await form.text();
		expect(text).toContain("Your GitHub account is new");
		expect(text).toContain("once it is 3 days old");
		expect((await post("/new", { ...GOOD, confirm: "1" }, cookie)).status).toBe(403);
		expect(await count("benchmarks")).toBe(0);

		await made(4);
		expect((await get("/new", cookie)).status).toBe(200);
		await postBenchmark(cookie);
		expect(await count("benchmarks")).toBe(1);
	});
});

describe("the check that a person is reporting", () => {
	it("shows the check to a signed-in visitor who can report, and lets that page load it", async () => {
		const author = await signIn("author");
		const other = await signIn("other");
		const path = await postBenchmark(author);

		const page = await get(path, other);
		const text = await page.text();
		expect(text).toContain('data-person-check data-sitekey="test-site-key" data-action="report"');
		expect(text).toMatch(/<script src="\/person-check\.js\?v=[0-9a-f]{10}" defer><\/script>/);
		const policy = page.headers.get("Content-Security-Policy") ?? "";
		expect(policy).toContain("script-src 'self' https://challenges.cloudflare.com;");
		expect(policy).toContain("frame-src https://challenges.cloudflare.com;");

		// Nobody else is given the check or the wider permission: not a signed-out visitor, not the author.
		for (const cookie of ["", author]) {
			const plain = await get(path, cookie);
			expect(await plain.text()).not.toContain("data-person-check");
			const plainPolicy = plain.headers.get("Content-Security-Policy") ?? "";
			expect(plainPolicy).toContain("script-src 'self';");
			expect(plainPolicy).not.toContain("challenges.cloudflare.com");
		}
		expect((await get("/")).headers.get("Content-Security-Policy")).not.toContain("challenges.cloudflare.com");
	});

	it("records a report only when Cloudflare confirms the check was passed here, for this button", async () => {
		const author = await signIn("author");
		const other = await signIn("other");
		const path = await postBenchmark(author);

		for (const answer of ["", "not-a-person", "made-for-another-form", "made-on-another-site", "service-is-down"]) {
			const refused = await report(path, other, answer);
			expect(refused.status, answer || "no answer").toBe(403);
			expect(await refused.text()).toContain("The check did not pass");
		}
		expect(await count("reports")).toBe(0);

		const sent = await report(path, other, "a-person");
		expect(sent.status).toBe(303);
		expect(await count("reports")).toBe(1);
	});

	it("sends Cloudflare the secret and the answer, and nothing when there is no answer", async () => {
		const author = await signIn("author");
		const other = await signIn("other");
		const path = await postBenchmark(author);
		const calls: URLSearchParams[] = [];
		vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
			calls.push(new URLSearchParams(String(init?.body ?? "")));
			return personCheckService(input, init);
		});

		await report(path, other, "");
		expect(calls).toHaveLength(0);
		await report(path, other, "a-person");
		expect(calls).toHaveLength(1);
		expect(calls[0]?.get("secret")).toBe("test-person-check-secret");
		expect(calls[0]?.get("response")).toBe("a-person");
	});
});

describe("reporting spam", () => {
	it("asks a signed-out visitor to sign in, then brings them back to the report box", async () => {
		const author = await signIn("author");
		const path = await postBenchmark(author);
		const page = await (await get(path)).text();
		expect(page).toContain("Report as spam");
		expect(page).toContain(`action="${path}/report"`);

		const response = await report(path);
		expect(response.status).toBe(303);
		expect(response.headers.get("Location")).toBe(`/signin?next=${encodeURIComponent(`${path}?report=1`)}`);
		expect(await count("reports")).toBe(0);

		// Every post in the feed links to the same box, which is open on arrival.
		expect(await (await get("/")).text()).toContain(`href="${path}?report=1#report"`);
		expect(await (await get(`${path}?report=1`)).text()).toContain('id="report" open');
	});

	it("records one report per person and thanks them", async () => {
		const author = await signIn("author");
		const other = await signIn("other");
		const path = await postBenchmark(author);

		const sent = await report(path, other);
		expect(sent.status).toBe(303);
		expect(sent.headers.get("Location")).toBe(`${path}?done=reported`);
		await report(path, other);
		expect(await count("reports")).toBe(1);

		const page = await (await get(`${path}?done=reported`, other)).text();
		expect(page).toContain("Thank you. The moderators will look at this post.");
		expect(page).toContain("You reported this post.");
		expect(page).not.toContain(`action="${path}/report"`);
		// Nobody else is told, and the post stays up.
		const publicPage = await (await get(`${path}?done=reported`)).text();
		expect(publicPage).not.toContain("Thank you.");
		expect(publicPage).toContain("Part-145 Regulation Q&amp;A");
	});

	it("does not let authors report their own post", async () => {
		const author = await signIn("author");
		const path = await postBenchmark(author);
		expect(await (await get(path, author)).text()).not.toContain("Report as spam");
		expect(await (await get("/", author)).text()).not.toContain("Report spam");
		expect((await report(path, author)).status).toBe(400);
		expect(await count("reports")).toBe(0);
	});
});

describe("moderation", () => {
	it("is hidden from people who are not moderators", async () => {
		expect((await get("/moderation")).status).toBe(303);
		const author = await signIn("author");
		expect((await get("/moderation", author)).status).toBe(404);
		expect(await (await get("/", author)).text()).not.toContain('href="/moderation"');
		expect((await post("/moderation/moderators", { login: "test-developer" }, author)).status).toBe(404);
		expect((await post("/moderation/keep/1", {}, author)).status).toBe(404);
		expect(await count("moderators")).toBe(0);
	});

	it("shows the owner the reported posts and lets them keep or delete each", async () => {
		const author = await signIn("author");
		const other = await signIn("other");
		const owner = await signIn("owner");
		const spam = await postBenchmark(author, { name: "Buy cheap watches" });
		const fine = await postBenchmark(author, { name: "Honest benchmark" });
		await report(spam, other);
		await report(fine, other);

		// The menu shows how many posts are waiting.
		const home = await (await get("/", owner)).text();
		expect(home).toMatch(/<a href="\/moderation">Moderation <span class="count"[^>]*>2<\/span><\/a>/);

		let text = await (await get("/moderation", owner)).text();
		expect(text).toContain("Buy cheap watches");
		expect(text).toContain("Honest benchmark");
		expect(text).toContain("Reported by: another-developer.");

		// Keep one: it leaves the list, stays on the site, and the same person cannot raise it again.
		const kept = await env.DB.prepare("SELECT id FROM benchmarks WHERE slug = 'honest-benchmark'").first<{ id: number }>();
		const keep = await post(`/moderation/keep/${kept?.id}`, {}, owner);
		expect(keep.headers.get("Location")).toBe("/moderation?done=kept");
		await report(fine, other);
		text = await (await get("/moderation", owner)).text();
		expect(text).not.toContain("Honest benchmark");
		expect((await get(fine)).status).toBe(200);

		// Delete the other one from the list.
		const deleted = await post(`${spam}/delete?from=moderation`, {}, owner);
		expect(deleted.headers.get("Location")).toBe("/moderation?done=deleted");
		expect((await get(spam)).status).toBe(404);
		text = await (await get("/moderation?done=deleted", owner)).text();
		expect(text).toContain("Post deleted.");
		expect(text).toContain("Nothing is waiting.");
		expect(await (await get("/", owner)).text()).not.toContain('class="count"');
	});

	it("lets the owner make someone a moderator, and take it back", async () => {
		const owner = await signIn("owner");
		// Someone who has never signed in cannot be added.
		let response = await post("/moderation/moderators", { login: "test-developer" }, owner);
		expect(response.headers.get("Location")).toBe("/moderation?problem=unknown");
		expect(await (await get("/moderation?problem=unknown", owner)).text()).toContain("has signed in to AvioBench yet");
		response = await post("/moderation/moderators", { login: "not a name!" }, owner);
		expect(response.headers.get("Location")).toBe("/moderation?problem=name");

		const author = await signIn("author");
		response = await post("/moderation/moderators", { login: "@Test-Developer" }, owner);
		expect(response.headers.get("Location")).toBe("/moderation?done=added");
		expect(await count("moderators")).toBe(1);

		const page = await (await get("/moderation", owner)).text();
		expect(page).toContain("@test-developer");
		expect(page).toContain(`@${(await person("owner")).login}`);
		expect(page).toContain(">Owner</span>");
		expect(page).toContain("Add a moderator");

		// The new moderator sees the page and the menu link, but cannot choose moderators.
		const theirs = await (await get("/moderation", author)).text();
		expect(theirs).toContain("Who moderates");
		expect(theirs).not.toContain("Add a moderator");
		expect(await (await get("/", author)).text()).toContain('href="/moderation"');

		const { id } = await person("author");
		response = await post(`/moderation/moderators/${id}/remove`, {}, owner);
		expect(response.headers.get("Location")).toBe("/moderation?done=removed");
		expect((await get("/moderation", author)).status).toBe(404);
	});

	it("lets a moderator delete posts and block accounts, but no more than that", async () => {
		const owner = await signIn("owner");
		const moderator = await signIn("author");
		const other = await signIn("other");
		await post("/moderation/moderators", { login: "test-developer" }, owner);
		const theirs = await postBenchmark(other, { name: "Somebody's post" });
		const ownersPost = await postBenchmark(owner, { name: "Owner's post" });

		// Moderator tools, not the author's tools.
		const page = await (await get(theirs, moderator)).text();
		expect(page).toContain("Moderator tools");
		expect(page).toContain("Block @another-developer");
		expect(page).not.toContain("Add a result");
		expect((await get(`${theirs}/edit`, moderator)).status).toBe(403);
		expect((await post(`${theirs}/results`, { model: "Fake", score: "1" }, moderator)).status).toBe(403);

		// Cannot choose moderators, and cannot block the owner.
		expect((await post("/moderation/moderators", { login: "another-developer" }, moderator)).status).toBe(404);
		expect((await post(`/admin/block/${(await person("owner")).id}`, {}, moderator)).status).toBe(400);
		expect(await (await get(ownersPost, moderator)).text()).not.toContain(">Block @");

		// Can delete a post, and block an ordinary account.
		expect((await post(`${theirs}/delete`, {}, moderator)).status).toBe(303);
		expect((await get(theirs)).status).toBe(404);
		await postBenchmark(other, { name: "More spam" });
		const blocked = await post(`/admin/block/${(await person("other")).id}?from=moderation`, {}, moderator);
		expect(blocked.headers.get("Location")).toBe("/moderation?done=blocked");
		expect(await count("benchmarks")).toBe(1); // only the owner's post is left

		// The owner can block a moderator, which also ends their role.
		expect((await post(`/admin/block/${(await person("author")).id}`, {}, owner)).status).toBe(303);
		expect(await count("moderators")).toBe(0);
	});

	it("does not let one moderator block another", async () => {
		const owner = await signIn("owner");
		const first = await signIn("author");
		const second = await signIn("other");
		await post("/moderation/moderators", { login: "test-developer" }, owner);
		await post("/moderation/moderators", { login: "another-developer" }, owner);
		const path = await postBenchmark(second);
		expect(await (await get(path, first)).text()).not.toContain(">Block @");
		expect((await post(`/admin/block/${(await person("other")).id}`, {}, first)).status).toBe(403);
		expect(await count("benchmarks")).toBe(1);
		expect(await count("moderators")).toBe(2);
	});
});

describe("profile pictures", () => {
	it("passes on a developer's GitHub picture without the visitor contacting GitHub", async () => {
		await signIn("owner"); // the owner in the tests has GitHub account number 9000003
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
			const url = input instanceof Request ? input.url : String(input);
			expect(url).toBe("https://avatars.githubusercontent.com/u/9000003?s=160&v=4");
			return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "Content-Type": "image/png" } });
		});
		const response = await get("/avatar/9000003");
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe("image/png");
		expect(fetchSpy).toHaveBeenCalledOnce();
		// Pages only ever point at this site for pictures.
		expect(await (await get("/")).text()).not.toContain("githubusercontent");
	});

	it("draws a letter tile when there is no picture, and nothing for strangers", async () => {
		await signIn("author");
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		const tile = await get("/avatar/-1");
		expect(tile.headers.get("Content-Type")).toBe("image/svg+xml");
		expect(await tile.text()).toContain(">T</text>");
		expect((await get("/avatar/12345")).status).toBe(404);
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});

describe("sign-in", () => {
	it("offers exactly one way to sign in", async () => {
		const text = await (await get("/signin")).text();
		expect(text.match(/<button class="btn"/g)).toHaveLength(1);
		expect(text).toContain("Sign in with GitHub");
	});

	it("keeps the preview sign-in off the real address", async () => {
		const response = await post("/auth/dev", { as: "owner", next: "/" }, "", { base: "https://aviobench.com" });
		expect(response.status).toBe(404);
		expect(response.headers.getSetCookie()).toHaveLength(0);
	});

	it("sends real visitors to GitHub, asking for the public profile only", async () => {
		const response = await get("/signin?next=/new", "", "https://aviobench.com");
		expect(response.status).toBe(303);
		const target = new URL(response.headers.get("Location") ?? "");
		expect(target.origin + target.pathname).toBe("https://github.com/login/oauth/authorize");
		expect(target.searchParams.get("client_id")).toBe("test-client-id");
		expect(target.searchParams.get("redirect_uri")).toBe("https://aviobench.com/auth/callback");
		expect(target.searchParams.has("scope")).toBe(false);
		const cookie = response.headers.getSetCookie()[0] ?? "";
		expect(cookie).toContain("__Host-ab_oauth=");
		expect(cookie).toContain("Secure");
		expect(cookie).toContain("HttpOnly");
	});

	it("refuses a GitHub reply that does not match the visitor who started it", async () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		const response = await get("/auth/callback?code=abc&state=wrong", "__Host-ab_oauth=right.%2Fnew", "https://aviobench.com");
		expect(response.status).toBe(400);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it("signs a visitor in after GitHub confirms who they are", async () => {
		const start = await get("/signin?next=/new", "", "https://aviobench.com");
		const state = new URL(start.headers.get("Location") ?? "").searchParams.get("state") ?? "";
		const oauthCookie = cookieFrom(start, "__Host-ab_oauth");

		vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
			const url = input instanceof Request ? input.url : String(input);
			if (url === "https://github.com/login/oauth/access_token") return Response.json({ access_token: "gho_test" });
			if (url === "https://api.github.com/user") {
				return Response.json({ id: 424242, login: "real-dev", name: "Real Dev", created_at: "2019-03-04T10:11:12Z" });
			}
			throw new Error(`unexpected request to ${url}`);
		});

		const done = await get(`/auth/callback?code=abc&state=${state}`, oauthCookie, "https://aviobench.com");
		expect(done.status).toBe(303);
		expect(done.headers.get("Location")).toBe("/new");
		const session = cookieFrom(done, "__Host-ab_session");
		// The age of the GitHub account is kept: very new accounts cannot post yet.
		const saved = await env.DB.prepare("SELECT github_created_at FROM users WHERE login = 'real-dev'").first<{ github_created_at: string }>();
		expect(saved?.github_created_at).toBe("2019-03-04T10:11:12Z");

		const form = await get("/new", session, "https://aviobench.com");
		expect(form.status).toBe(200);
		expect(await form.text()).toContain("@real-dev");

		// Signing out ends the session for good.
		const out = await post("/signout", {}, session, { base: "https://aviobench.com" });
		expect(out.status).toBe(303);
		expect((await get("/new", session, "https://aviobench.com")).status).toBe(303);
	});

	it("only ever sends people back to a page on this site", async () => {
		const response = await post("/auth/dev", { as: "author", next: "//evil.example/x" });
		expect(response.headers.get("Location")).toBe("/");
	});
});

describe("email updates", () => {
	const MINUTE = 60 * 1000;
	const DAY = 24 * 60 * MINUTE;

	interface Sent {
		to: string;
		subject: string;
		html: string;
		text: string;
		headers?: Record<string, string>;
	}
	let outbox: Sent[] = [];
	/** Addresses the mail service refuses, with the code it gives. "*" refuses everything. */
	let refused: Record<string, string> = {};
	let mailEnv: Env;

	beforeEach(() => {
		outbox = [];
		refused = {};
		mailEnv = {
			...env,
			EMAIL: {
				async send(message: Sent) {
					const code = refused["*"] ?? refused[message.to];
					if (code) throw Object.assign(new Error("refused"), { code });
					outbox.push(message);
					return { messageId: "test" };
				},
			},
		} as unknown as Env;
	});

	function signUp(email: string, answer = "a-subscriber"): Promise<Response> {
		const fields: Record<string, string> = { email };
		if (answer) fields["cf-turnstile-response"] = answer;
		const request = new Request(`${BASE}/subscribe`, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: BASE },
			body: new URLSearchParams(fields).toString(),
		});
		return worker.fetch(request as Parameters<typeof worker.fetch>[0], mailEnv);
	}

	function linkIn(message: Sent | undefined, path: string): string {
		const link = message?.text.match(new RegExp(`https?://[^/]+(${path}\\?key=[0-9a-f]{48})\\b`))?.[1];
		if (!link) throw new Error(`no ${path} link in the email`);
		return link;
	}

	/** Signs up and presses the button in the email. */
	async function subscribe(email: string): Promise<void> {
		await signUp(email);
		const confirmed = await post(linkIn(outbox.pop(), "/subscribe/confirm"), {});
		expect(await confirmed.text()).toContain("You are subscribed");
	}

	/** What the site does every five minutes, as if this much time had passed. */
	const run = (later: number) => sendUpdates(mailEnv, "https://aviobench.com", Date.now() + later);

	async function subscribers(): Promise<{ email: string; confirmed_at: string | null }[]> {
		return (await env.DB.prepare("SELECT email, confirmed_at FROM subscribers ORDER BY id").all<{ email: string; confirmed_at: string | null }>()).results;
	}

	it("takes an address from the feed, checks for a person, and sends one email to confirm it", async () => {
		expect(await (await get("/")).text()).toContain('<form method="post" action="/subscribe" class="rail-form">');

		// The form next to the feed has no check, so the visitor is shown it with the address kept.
		const check = await signUp(" Reader@Example.com ", "");
		const text = await check.text();
		expect(text).toContain('value="reader@example.com"');
		expect(text).toContain("data-send-when-passed");
		expect(check.headers.get("Content-Security-Policy")).toContain("frame-src https://challenges.cloudflare.com;");
		// An answer made for the report button does not count here.
		expect((await signUp("reader@example.com", "a-person")).status).toBe(403);
		expect(await subscribers()).toEqual([]);
		expect(outbox).toHaveLength(0);

		const sent = await signUp("reader@example.com");
		expect(sent.status).toBe(303);
		expect(sent.headers.get("Location")).toBe("/subscribe?done=sent");
		expect(outbox.map((m) => m.to)).toEqual(["reader@example.com"]);

		// Opening the link changes nothing: mail scanners do that by themselves. The button does.
		const link = linkIn(outbox[0], "/subscribe/confirm");
		expect(await (await get(link)).text()).toContain("Yes, send me updates");
		expect((await subscribers())[0]?.confirmed_at).toBeNull();
		await post(link, {});
		expect((await subscribers())[0]?.confirmed_at).not.toBeNull();
	});

	it("refuses anything that is not a plain email address", async () => {
		for (const email of ["", "reader", "a@b", "Reader <reader@example.com>", "a@example.com,b@example.com", "a b@example.com"]) {
			expect((await signUp(email)).status, email).toBe(422);
		}
		expect(outbox).toHaveLength(0);
	});

	it("cannot be used to flood somebody's inbox, or to find out who is on the list", async () => {
		await signUp("reader@example.com");
		const again = await signUp("reader@example.com");
		expect(again.headers.get("Location")).toBe("/subscribe?done=sent");
		expect(outbox).toHaveLength(1);

		// Later tries send the link again, three times at most.
		for (let i = 0; i < 5; i++) {
			await env.DB.prepare("UPDATE subscribers SET link_sent_at = '2020-01-01T00:00:00Z'").run();
			await signUp("reader@example.com");
		}
		expect(outbox).toHaveLength(3);

		await post(linkIn(outbox[0], "/subscribe/confirm"), {});
		const known = await signUp("reader@example.com");
		expect(known.headers.get("Location")).toBe("/subscribe?done=sent");
		expect(outbox).toHaveLength(3);
	});

	it("says so when the first email cannot be sent, and lets the visitor try again", async () => {
		refused = { "*": "E_DAILY_LIMIT_EXCEEDED" };
		expect((await signUp("reader@example.com")).status).toBe(503);
		refused = {};
		expect((await signUp("reader@example.com")).status).toBe(303);
		expect(outbox).toHaveLength(1);
	});

	it("tells confirmed subscribers about a new benchmark, once, half an hour after it is posted", async () => {
		await subscribe("one@example.com");
		await subscribe("two@example.com");
		await signUp("never-confirmed@example.com");
		outbox = [];
		const path = await postBenchmark(await signIn("author"), { name: "Snag <b>desk</b>", model_2: "Model B", score_2: "91" });

		await run(20 * MINUTE);
		expect(outbox).toHaveLength(0);
		await run(31 * MINUTE);
		await run(36 * MINUTE);
		expect(outbox.map((m) => m.to)).toEqual(["one@example.com", "two@example.com"]);

		const [message] = outbox;
		expect(message?.subject).toBe("New benchmark: Snag <b>desk</b>");
		expect(message?.html).toContain("Snag &lt;b&gt;desk&lt;/b&gt;");
		expect(message?.html).not.toContain("<b>desk</b>");
		expect(message?.text).toContain(`https://aviobench.com${path}`);
		expect(message?.text).toMatch(/- Model B: 91\n- Model A: 87\.5/);
		// Each person has their own link to stop the emails.
		expect(linkIn(outbox[0], "/unsubscribe")).not.toBe(linkIn(outbox[1], "/unsubscribe"));
		expect(message?.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
		expect(message?.headers?.["List-Unsubscribe"]).toBe(`<https://aviobench.com${linkIn(message, "/unsubscribe")}>`);
	});

	it("ranks and writes a time the way the post does", async () => {
		await subscribe("ann@example.com");
		const cookie = await signIn("author");
		await postBenchmark(cookie, { measure: "time", metric: "", model_1: "Slow", score_1: "120", model_2: "Quick", score_2: "12.5", setting_2: "low thinking" });
		await run(31 * MINUTE);
		const message = outbox.at(-1);
		expect(message?.text).toContain("Best results (Time, lower is better):\n- Quick · low thinking: 12.5 s\n- Slow: 120 s");
		expect(message?.html).toContain("lower is better");
	});

	it("holds back a reported post until a moderator keeps it, and never sends a deleted one", async () => {
		await subscribe("reader@example.com");
		const author = await signIn("author");
		const kept = await postBenchmark(author, { name: "Kept" });
		const spam = await postBenchmark(author, { name: "Spam" });
		const other = await signIn("other");
		await report(kept, other);
		await report(spam, other);
		await run(31 * MINUTE);
		expect(outbox).toHaveLength(0);

		const owner = await signIn("owner");
		const row = await env.DB.prepare("SELECT id FROM benchmarks WHERE name = 'Kept'").first<{ id: number }>();
		await post(`/moderation/keep/${row?.id}`, {}, owner);
		await post(`${spam}/delete`, {}, owner);
		await run(36 * MINUTE);
		expect(outbox.map((m) => m.subject)).toEqual(["New benchmark: Kept"]);
	});

	it("gathers new results on a benchmark into one email a day, and is silent about other edits", async () => {
		await subscribe("reader@example.com");
		const author = await signIn("author");
		const path = await postBenchmark(author);
		await run(31 * MINUTE);
		outbox = [];

		await post(`${path}/edit`, { ...GOOD, summary: "A corrected sentence." }, author);
		await run(2 * DAY);
		expect(outbox).toHaveLength(0);

		await addResult(author, path, "Model B", "64");
		await addResult(author, path, "Model C", "93");
		const at = (time: number) => `${new Date(time).toISOString().slice(0, 19)}Z`;
		const added = at(Date.now() + 2 * 60 * MINUTE);
		await env.DB.batch([
			env.DB.prepare("UPDATE scores SET created_at = ?1 WHERE model <> 'Model A'").bind(added),
			env.DB.prepare("UPDATE benchmarks SET updated_at = ?1").bind(added),
		]);
		// Not within a day of the last email about this benchmark, nor while results are still coming in.
		await run(3 * 60 * MINUTE);
		await run(2 * 60 * MINUTE + 10 * MINUTE);
		expect(outbox).toHaveLength(0);

		await run(DAY + 60 * MINUTE);
		await run(3 * DAY);
		expect(outbox.map((m) => m.subject)).toEqual([`New results: ${GOOD.name}`]);
		expect(outbox[0]?.text).toContain("added 2 new results");
		expect(outbox[0]?.text).toMatch(/- Model C: 93\n- Model B: 64/);
		expect(outbox[0]?.text).not.toContain("Model A");
	});

	it("carries on where it stopped when the mail service says wait, without sending anyone two", async () => {
		for (const name of ["one", "two", "three", "four"]) await subscribe(`${name}@example.com`);
		await postBenchmark(await signIn("author"));
		// The second mailbox is gone for good, and the third time the daily limit is reached.
		refused = { "two@example.com": "E_RECIPIENT_SUPPRESSED", "three@example.com": "E_DAILY_LIMIT_EXCEEDED" };
		await run(31 * MINUTE);
		expect(outbox.map((m) => m.to)).toEqual(["one@example.com"]);
		expect((await subscribers()).map((s) => s.email)).not.toContain("two@example.com");

		refused = {};
		await run(36 * MINUTE);
		await run(41 * MINUTE);
		expect(outbox.map((m) => m.to)).toEqual(["one@example.com", "three@example.com", "four@example.com"]);
	});

	it("sends each person one email even when two runs overlap", async () => {
		for (const name of ["one", "two", "three"]) await subscribe(`${name}@example.com`);
		await postBenchmark(await signIn("author"));
		await Promise.all([run(31 * MINUTE), run(31 * MINUTE)]);
		await run(36 * MINUTE);
		expect(outbox.map((m) => m.to).sort()).toEqual(["one@example.com", "three@example.com", "two@example.com"]);
	});

	it("deletes the address on unsubscribing, also from a mail program's own button", async () => {
		await subscribe("one@example.com");
		await subscribe("two@example.com");
		await postBenchmark(await signIn("author"));
		await run(31 * MINUTE);
		const first = linkIn(outbox[0], "/unsubscribe");

		// Opening the link only asks.
		expect(await (await get(first)).text()).toContain("Stop the emails?");
		expect(await subscribers()).toHaveLength(2);
		expect(await (await post(first, {})).text()).toContain("You are unsubscribed");
		expect((await subscribers()).map((s) => s.email)).toEqual(["two@example.com"]);

		// Mail programs send this from their own servers, not from a page of the site.
		const oneClick = await exports.default.fetch(
			new Request(BASE + linkIn(outbox[1], "/unsubscribe"), {
				method: "POST",
				headers: { "Content-Type": "application/x-www-form-urlencoded" },
				body: "List-Unsubscribe=One-Click",
			}),
		);
		expect(oneClick.status).toBe(200);
		expect(await subscribers()).toEqual([]);
	});

	it("deletes an address that is not confirmed within a week", async () => {
		await signUp("reader@example.com");
		await run(6 * DAY);
		expect(await subscribers()).toHaveLength(1);
		await run(8 * DAY);
		expect(await subscribers()).toEqual([]);
		expect((await get(linkIn(outbox[0], "/subscribe/confirm"))).status).toBe(404);
	});
});

describe("sharing", () => {
	/** The address of the first picture on a page, as the "Share" box gives it. */
	function pictureOn(text: string): string {
		const found = text.match(/data-picture="([^"]+)"/)?.[1];
		if (!found) throw new Error("no picture on the page");
		return found;
	}

	it("gives every post a share button with its own picture, in the feed, on the post and under My benchmarks", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie);
		const onPost = await (await get(path)).text();
		const picture = pictureOn(onPost);
		expect(picture).toMatch(new RegExp(`^${path}/picture\\.png\\?v=[0-9a-f]{16}$`));
		// Wherever the post is shown, it is the same picture.
		for (const page of ["/", "/mine", "/?category=regulations"]) {
			const text = await (await get(page, cookie)).text();
			expect(pictureOn(text)).toBe(picture);
			expect(text).toMatch(/<script src="\/share\.js\?v=[0-9a-f]{10}" defer><\/script>/);
		}
		expect(onPost).toContain('alt="Part-145 Regulation Q&amp;A. Best results: Model A 87.5."');
		expect(onPost).toContain('download="aviobench-ab-0001.png"');
		const link = encodeURIComponent(`http://localhost${path}`);
		expect(onPost).toContain(`https://www.linkedin.com/sharing/share-offsite/?url=${link}`);
		expect(onPost).toContain(`https://x.com/intent/post?text=Part-145%20Regulation%20Q%26A&amp;url=${link}`);
		// The check page before posting has nothing to share yet.
		expect(await (await post("/new", GOOD, cookie)).text()).not.toContain("data-share");
	});

	it("names a preview card of its own, not the site's, for when a post's link is pasted somewhere", async () => {
		const path = await postBenchmark(await signIn("author"));
		const text = await (await get(path)).text();
		expect(text).toMatch(new RegExp(`<meta property="og:image" content="http://localhost${path}/card\\.png\\?v=[0-9a-f]{16}">`));
		expect(text).toContain('<meta property="og:image:alt" content="Part-145 Regulation Q&amp;A. Best results: Model A 87.5.">');
		expect(await (await get("/")).text()).toMatch(/og:image" content="http:\/\/localhost\/share\.png/);
	});

	it("draws the graph and the preview card as PNGs that other sites may show", async () => {
		const path = await postBenchmark(await signIn("author"));
		// Read by anyone, whatever fingerprint is on the end of the address.
		for (const [address, width, height] of [
			[pictureOn(await (await get(path)).text()), 1080, 810],
			[`${path}/picture.png?v=old`, 1080, 810],
			[`${path}/card.png`, 1200, 630],
		] as const) {
			const response = await get(address);
			expect(response.status).toBe(200);
			expect(response.headers.get("Content-Type")).toBe("image/png");
			expect(response.headers.get("Cross-Origin-Resource-Policy")).toBe("cross-origin");
			expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
			const file = new DataView(await response.arrayBuffer());
			expect(file.getUint32(0)).toBe(0x89504e47);
			expect([file.getUint32(16), file.getUint32(20)]).toEqual([width, height]);
		}
		expect((await get("/b/no-such-post/picture.png")).status).toBe(404);
		expect((await post(`${path}/picture.png`, {})).status).toBe(405);
	});

	it("changes the picture's address when a result is added or removed", async () => {
		const cookie = await signIn("author");
		const path = await postBenchmark(cookie);
		const before = pictureOn(await (await get(path)).text());
		await addResult(cookie, path, "Model B", "91");
		const after = await (await get(path, cookie)).text();
		expect(pictureOn(after)).not.toBe(before);
		const remove = after.match(/action="([^"]+\/results\/\d+\/delete)"/)?.[1];
		expect((await post(remove ?? "", {}, cookie)).status).toBe(303);
		expect(pictureOn(await (await get(path)).text())).not.toBe(pictureOn(after));
	});

	const POST: Benchmark = {
		id: 7,
		slug: "a-post",
		user_id: 1,
		name: "A post",
		summary: "One sentence.",
		description: "",
		url: "",
		task_count: 12,
		metric: "% correct",
		measure: "score",
		unit: "",
		better: "higher",
		extras: [],
		chart: "bars",
		method: "",
		timing: "",
		created_at: "2026-01-01T00:00:00Z",
		updated_at: "2026-01-01T00:00:00Z",
		login: "someone",
		author_name: null,
		github_id: 1,
		category_slug: "safety",
		category_name: "Safety",
		hue: 4,
	};
	const result = (model: string, score: number, more: Partial<Score> = {}): Score => ({
		id: 0,
		benchmark_id: 7,
		model,
		setting: "",
		score,
		extras: {},
		runs: null,
		low: null,
		high: null,
		run_date: null,
		source_url: null,
		...more,
	});
	const models = (scores: number[]) => scores.map((score, index) => result(`Model ${index + 1}`, score));
	/** The words in a picture, without the drawing around them. */
	const words = (svg: string) => svg.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

	it("puts everything the graph of a post says into the picture", () => {
		const post: Benchmark = {
			...POST,
			method: "The complete list in the message.",
			timing: "All tasks together.",
			extras: [
				{ slot: 1, name: "Faulty, found", unit: "of 24" },
				{ slot: 3, name: "Time", unit: "s" },
			],
		};
		const day = { run_date: "2026-01-02" };
		const twelve = models([100, 99, 98, 97, 96, 95, 94, 93, 92, 91, 90, 89]);
		twelve[1] = result("Model 2", 99, { setting: "high thinking", extras: { "1": 23, "3": 30.5 }, ...day });
		twelve[5] = result("Model 6", 95, { run_date: "2026-01-01" });
		const text = words(graphSvg(post, twelve));
		// All twelve models, not only the best few.
		for (let n = 1; n <= 12; n++) expect(text).toContain(`Model ${n} `);
		for (const said of ["One sentence.", "How it was run: The complete list in the message.", "What was timed: All tasks together."]) {
			expect(text).toContain(said);
		}
		expect(text).toContain("Model 2 high thinking 99 23 of 24 30.5 s");
		expect(text).toContain("Faulty, found Time");
		expect(text).toContain("12 tasks · tested 2026-01-01 to 2026-01-02 · posted by @someone");
		expect(text).not.toContain("more result");
		// It stops at twenty, and says so.
		expect(words(graphSvg(post, models(Array(23).fill(50))))).toContain("+ 3 more results · 12 tasks · posted by @someone");
	});

	it("draws the dots in the picture when the post shows a dot graph", () => {
		const post: Benchmark = { ...POST, chart: "dots", extras: [{ slot: 1, name: "Cost per task", unit: "$" }] };
		const scores = [result("Model A", 88, { extras: { "1": 0.9 } }), result("Model B", 81, { extras: { "1": 0.35 } }), result("Model C", 74)];
		const svg = graphSvg(post, scores);
		// Model C has no cost, so it is in the list only.
		expect(svg.match(/<circle/g)).toHaveLength(2);
		expect(words(svg)).toContain("Cost per task ($)");
		expect(graphSvg({ ...post, chart: "bars" }, scores)).not.toContain("<circle");
	});

	it("says on the preview card how the test was run, and when results left out share first place", () => {
		const card = (scores: number[]) => words(cardSvg({ ...POST, method: "Without the regulation." }, models(scores)));
		expect(card([100])).toContain("Without the regulation.");
		expect(card([100, 100, 100, 100, 100, 100, 100, 90])).toContain("+ 3 more results, 2 of them also 100 · 12 tasks");
		expect(card([100, 90, 80, 70, 60, 50])).toContain("+ 1 more result · 12 tasks");
		expect(card([100, 100, 100, 100, 100, 100])).toContain("+ 1 more result, also 100");
		expect(card([100, 90])).not.toContain("more result");
	});

	it("keeps what people typed as text, and cuts what does not fit", () => {
		const name = `<image href="https://evil.example/x.png"/> ${"Wide ".repeat(40)}`;
		for (const draw of [graphSvg, cardSvg]) {
			const svg = draw({ ...POST, name }, [result("<image/>", 50, { setting: "<image/>" })]);
			expect(svg).not.toContain("<image");
			expect(svg).toContain("&lt;image");
			expect(svg).toContain("…</text>");
			// Letters the font does not have are left out rather than drawn as empty boxes.
			expect(draw({ ...POST, name: "Größe Őr ✈ 日本 test" }, [result("A", 50)])).toContain(">Größe Or test</text>");
		}
		// Two long names that differ only in their setting can still be told apart on the card.
		const model = "A model with a very long name indeed 5.6 Preview";
		const twice = cardSvg(POST, ["high", "low"].map((setting) => result(model, 50, { setting })));
		expect(twice).toMatch(/>A model [^<]*… · high<\/text>/);
		expect(twice).toMatch(/>A model [^<]*… · low<\/text>/);
		const long = "A model with a very long name that goes on and on until nothing else fits beside it";
		expect(words(graphSvg(POST, [result(long, 50, { setting: "high thinking" })]))).toMatch(/A model with [^·]*… high thinking 50/);
	});
});
