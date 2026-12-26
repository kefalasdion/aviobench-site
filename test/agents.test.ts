// Posting from an AI agent: connecting it, what it may do, and disconnecting it.
import { applyD1Migrations, reset } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAgentRecords } from "../src/agents";
import { oauthStore } from "../src/oauth-store";
import { sendUpdates } from "../src/updates";

const BASE = "http://localhost";
const MCP = `${BASE}/mcp`;
const CALLBACK = "http://127.0.0.1:43117/callback";

beforeEach(async () => {
	await reset();
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
	// Nothing here may reach the internet.
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
		throw new Error(`unexpected request to ${input instanceof Request ? input.url : String(input)}`);
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

// ---------- A small browser and a small agent ----------

/** Keeps cookies between pages, as a browser does. */
class Browser {
	readonly cookies = new Map<string, string>();

	async open(path: string, form?: Record<string, string>, origin = BASE): Promise<Response> {
		const headers: Record<string, string> = {};
		if (this.cookies.size > 0) headers.Cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
		if (form) {
			headers["Content-Type"] = "application/x-www-form-urlencoded";
			headers.Origin = origin;
		}
		const response = await exports.default.fetch(
			new Request(new URL(path, BASE), {
				method: form ? "POST" : "GET",
				headers,
				body: form ? new URLSearchParams(form).toString() : undefined,
				redirect: "manual",
			}),
		);
		for (const cookie of response.headers.getSetCookie()) {
			const [, name = "", value = ""] = cookie.match(/^([^=]+)=([^;]*)/) ?? [];
			if (/Max-Age=0\b/.test(cookie)) this.cookies.delete(name);
			else this.cookies.set(name, value);
		}
		return response;
	}

	async signIn(as: "author" | "other" | "owner", next = "/"): Promise<Response> {
		return this.open("/auth/dev", { as, next });
	}
}

const send = (path: string, init: RequestInit = {}) => exports.default.fetch(new Request(new URL(path, BASE), init));

async function register(redirect = CALLBACK, name = "Test Agent"): Promise<string> {
	const response = await send("/oauth/register", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			client_name: name,
			redirect_uris: [redirect],
			token_endpoint_auth_method: "none",
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
		}),
	});
	expect(response.status).toBe(201);
	return ((await response.json()) as { client_id: string }).client_id;
}

const VERIFIER = "a-secret-that-only-the-agent-knows-0123456789-abcdefgh";

async function challenge(): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(VERIFIER));
	return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function authorizeAddress(client: string, changes: Record<string, string | null> = {}): Promise<string> {
	const query = new URLSearchParams({
		response_type: "code",
		client_id: client,
		redirect_uri: CALLBACK,
		scope: "post",
		state: "the-agents-own-state",
		resource: MCP,
		code_challenge: await challenge(),
		code_challenge_method: "S256",
	});
	for (const [name, value] of Object.entries(changes)) {
		if (value === null) query.delete(name);
		else query.set(name, value);
	}
	return `/authorize?${query}`;
}

/** The hidden fields of the "Allow this agent?" page. */
function fields(html: string): { handle: string; account: string } {
	const value = (name: string) => html.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1] ?? "";
	return { handle: value("handle"), account: value("account") };
}

/** Where the last page sends the browser on to: the agent's own address. */
function handedBack(response: Response): URL {
	return new URL((response.headers.get("Refresh") ?? "").replace(/^0; url=/, ""));
}

async function exchange(form: Record<string, string>): Promise<{ status: number; body: Record<string, string> }> {
	const response = await send("/oauth/token", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams(form).toString(),
	});
	const text = await response.text();
	return { status: response.status, body: text ? (JSON.parse(text) as Record<string, string>) : {} };
}

interface Keys {
	client: string;
	access: string;
	refresh: string;
}

/** The whole way: the agent registers, the developer presses "Allow", the agent gets its key. */
async function connect(browser: Browser, client?: string): Promise<Keys> {
	const id = client ?? (await register());
	const page = await browser.open(await authorizeAddress(id));
	expect(page.status).toBe(200);
	const allowed = await browser.open("/authorize", { ...fields(await page.text()), decision: "allow" });
	expect(allowed.status).toBe(200);
	const back = handedBack(allowed);
	expect(back.origin + back.pathname).toBe(CALLBACK);
	expect(back.searchParams.get("state")).toBe("the-agents-own-state");
	const { status, body } = await exchange({
		grant_type: "authorization_code",
		code: back.searchParams.get("code") ?? "",
		redirect_uri: CALLBACK,
		client_id: id,
		code_verifier: VERIFIER,
	});
	expect(status).toBe(200);
	return { client: id, access: body.access_token ?? "", refresh: body.refresh_token ?? "" };
}

function ask(access: string, method: string, params: object = {}, headers: Record<string, string> = {}): Promise<Response> {
	return send("/mcp", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			"MCP-Protocol-Version": "2025-06-18",
			...(access ? { Authorization: `Bearer ${access}` } : {}),
			...headers,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
}

/** Reads an answer, whether it comes as plain JSON or as a stream with one message. */
async function read(response: Response): Promise<any> {
	const text = await response.text();
	const data = text.startsWith("{") ? text : (text.match(/^data: (.+)$/m)?.[1] ?? "null");
	return JSON.parse(data);
}

async function use(access: string, name: string, args: object = {}): Promise<any> {
	const response = await ask(access, "tools/call", { name, arguments: args });
	expect(response.status).toBe(200);
	return (await read(response)).result;
}

async function signedIn(as: "author" | "other" | "owner" = "author"): Promise<Browser> {
	const browser = new Browser();
	await browser.signIn(as);
	return browser;
}

// ---------- The checks ----------

describe("finding the way in", () => {
	it("tells an agent without a key where to sign in", async () => {
		const refused = await ask("", "tools/list");
		expect(refused.status).toBe(401);
		const card = refused.headers.get("WWW-Authenticate")?.match(/resource_metadata="([^"]+)"/)?.[1] ?? "";
		expect(card).toBe(`${BASE}/.well-known/oauth-protected-resource/mcp`);

		const resource = (await (await send(card)).json()) as Record<string, unknown>;
		expect(resource).toMatchObject({ resource: MCP, authorization_servers: [BASE], scopes_supported: ["post"] });
		const server = (await (await send("/.well-known/oauth-authorization-server")).json()) as Record<string, unknown>;
		expect(server).toMatchObject({
			issuer: BASE,
			authorization_endpoint: `${BASE}/authorize`,
			token_endpoint: `${BASE}/oauth/token`,
			registration_endpoint: `${BASE}/oauth/register`,
			code_challenge_methods_supported: ["S256"],
		});
		// Not offered while chatgpt.com refuses to show Codex's page to sites on Cloudflare Workers.
		expect(server.client_id_metadata_document_supported).not.toBe(true);
	});

	it("shows a person who opens the address how to connect", async () => {
		const response = await send("/mcp", { headers: { Accept: "text/html" }, redirect: "manual" });
		expect(response.status).toBe(303);
		expect(response.headers.get("Location")).toBe("/connect");
		const page = await (await send("/connect")).text();
		expect(page).toContain(`claude mcp add --transport http aviobench ${MCP}`);
	});

	it("refuses other websites, made-up keys and oversized registrations", async () => {
		const { access } = await connect(await signedIn());
		expect((await ask(access, "tools/list", {}, { Origin: "https://evil.example" })).status).toBe(403);
		expect((await ask(access, "tools/list", {}, { Origin: BASE })).status).toBe(200);
		expect((await ask("1:made:up", "tools/list")).status).toBe(401);
		const huge = await send("/oauth/register", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ client_name: "x".repeat(20_000), redirect_uris: [CALLBACK] }),
		});
		expect(huge.status).toBe(413);
	});
});

describe("allowing an agent", () => {
	it("works from the first request to the first tool, and shows the agent on the connect page", async () => {
		const browser = await signedIn();
		const { access } = await connect(browser);
		const started = await read(
			await ask(access, "initialize", {
				protocolVersion: "2025-06-18",
				capabilities: {},
				clientInfo: { name: "test", version: "1" },
			}),
		);
		expect(started.result.serverInfo.name).toBe("aviobench");
		const { result } = await read(await ask(access, "tools/list"));
		expect(result.tools.map((tool: { name: string }) => tool.name)).toContain("get_posting_options");
		const options = await use(access, "get_posting_options");
		expect(options.structuredContent.signed_in_as).toBe("test-developer");
		expect(options.structuredContent.categories.map((c: { slug: string }) => c.slug)).toContain("regulations");

		const page = await (await browser.open("/connect")).text();
		expect(page).toContain("Test Agent");
		expect(page).toContain("last used");
	});

	it("carries on after signing in, through a short link that works once and in that browser only", async () => {
		const browser = new Browser();
		const first = await browser.open(await authorizeAddress(await register()));
		expect(first.status).toBe(303);
		const next = new URL(first.headers.get("Location") ?? "", BASE).searchParams.get("next") ?? "";
		expect(next).toMatch(/^\/authorize\/resume\?state=/);
		expect(next.length).toBeLessThan(200);

		const stranger = await signedIn("other");
		expect((await stranger.open(next)).status).toBe(400);

		const landed = await browser.signIn("author", next);
		expect(landed.headers.get("Location")).toBe(next);
		const page = await browser.open(next);
		expect(page.status).toBe(200);
		expect(page.headers.get("Cache-Control")).toBe("no-store");
		expect(await page.text()).toContain("Let Test Agent post for you?");
		expect((await browser.open(next)).status).toBe(400);
	});

	it("keeps the page rules strict and never shows an agent's name as page code", async () => {
		const browser = await signedIn();
		const client = await register(CALLBACK, "<script>alert(1)</script>");
		const page = await browser.open(await authorizeAddress(client));
		const policy = page.headers.get("Content-Security-Policy") ?? "";
		expect(policy).toContain("form-action 'self'");
		expect(policy).toContain("frame-ancestors 'none'");
		const text = await page.text();
		expect(text).not.toContain("<script>alert");
		expect(text).toContain("cannot confirm it");
		expect(text).toContain("on your own computer");
	});

	it("gives nothing when the developer says no", async () => {
		const browser = await signedIn();
		const page = await browser.open(await authorizeAddress(await register()));
		const denied = await browser.open("/authorize", { ...fields(await page.text()), decision: "deny" });
		expect(handedBack(denied).searchParams.get("error")).toBe("access_denied");
		expect(handedBack(denied).searchParams.get("code")).toBeNull();
		expect(await (await browser.open("/connect")).text()).toContain("No agent is connected");
	});

	it("cannot be pressed twice, from another site, from another browser, or for another account", async () => {
		const browser = await signedIn();
		const client = await register();
		const form = { ...fields(await (await browser.open(await authorizeAddress(client))).text()), decision: "allow" };
		expect((await browser.open("/authorize", form, "https://evil.example")).status).toBe(403);
		expect((await (await signedIn("other")).open("/authorize", form)).status).toBe(400);

		// Somebody else signs in, in the same browser, while the page is open.
		await browser.signIn("other");
		expect((await browser.open("/authorize", form)).status).toBe(400);
		await browser.signIn("author");
		expect((await browser.open("/authorize", form)).status).toBe(200);
		expect((await browser.open("/authorize", form)).status).toBe(400);
	});

	it("refuses an agent that does not protect its sign-in, and never sends anyone to an unknown address", async () => {
		const browser = await signedIn();
		const client = await register();
		const open = await browser.open(await authorizeAddress(client, { code_challenge: null, code_challenge_method: null }));
		expect(open.status).toBe(303);
		expect(new URL(open.headers.get("Location") ?? "").searchParams.get("error")).toBe("invalid_request");

		const unknown: Record<string, string>[] = [{ redirect_uri: "https://evil.example/callback" }, { client_id: "nobody" }];
		for (const changes of unknown) {
			const refused = await browser.open(await authorizeAddress(client, changes));
			expect(refused.status).toBe(400);
			expect(refused.headers.get("Location")).toBeNull();
		}
	});
});

describe("keeping and losing access", () => {
	it("renews a key, and refuses a wrong secret", async () => {
		const { client, refresh } = await connect(await signedIn());
		const renewed = await exchange({ grant_type: "refresh_token", refresh_token: refresh, client_id: client });
		expect(renewed.status).toBe(200);
		expect((await ask(renewed.body.access_token ?? "", "tools/list")).status).toBe(200);

		const browser = await signedIn("other");
		const page = await browser.open(await authorizeAddress(client));
		const back = handedBack(await browser.open("/authorize", { ...fields(await page.text()), decision: "allow" }));
		const stolen = await exchange({
			grant_type: "authorization_code",
			code: back.searchParams.get("code") ?? "",
			redirect_uri: CALLBACK,
			client_id: client,
			code_verifier: "a-guess-that-is-long-enough-to-be-allowed-0123456789",
		});
		expect(stolen.status).toBe(400);
	});

	it("disconnects one agent at once and leaves the others alone", async () => {
		const browser = await signedIn();
		const laptop = await connect(browser);
		const desktop = await connect(browser, laptop.client);
		await use(laptop.access, "get_posting_options");
		const { results } = await env.DB.prepare("SELECT id, last_used_at FROM connections").all<{ id: string; last_used_at: string | null }>();
		expect(results).toHaveLength(2);
		const used = results.find((row) => row.last_used_at)?.id ?? "";

		// Another developer cannot disconnect it.
		await (await signedIn("other")).open(`/connect/${used}/disconnect`, {});
		expect((await ask(laptop.access, "tools/list")).status).toBe(200);

		const done = await browser.open(`/connect/${used}/disconnect`, {});
		expect(done.status).toBe(303);
		expect((await ask(laptop.access, "tools/list")).status).toBe(401);
		const again = await exchange({ grant_type: "refresh_token", refresh_token: laptop.refresh, client_id: laptop.client });
		expect(again.status).toBe(400);
		expect((await ask(desktop.access, "tools/list")).status).toBe(200);
	});

	it("shuts out the agent of a blocked account", async () => {
		const browser = await signedIn();
		const { access } = await connect(browser);
		await env.DB.prepare("UPDATE users SET blocked = 1 WHERE github_id = -1").run();
		expect((await ask(access, "tools/list")).status).toBe(401);
		expect((await browser.open(await authorizeAddress(await register()))).status).toBe(403);
	});

	it("clears away what has expired and what is no longer used, and nothing else", async () => {
		const { access } = await connect(await signedIn());
		await env.DB.prepare("INSERT INTO oauth_store (key, value, expires_at) VALUES ('old', 'x', 1)").run();
		await clearAgentRecords(env);
		expect(await env.DB.prepare("SELECT 1 FROM oauth_store WHERE key = 'old'").first()).toBeNull();
		expect((await ask(access, "tools/list")).status).toBe(200);

		await env.DB.prepare("UPDATE connections SET last_used_at = '2026-01-01T00:00:00Z'").run();
		await clearAgentRecords(env);
		expect((await ask(access, "tools/list")).status).toBe(401);
	});
});

describe("the sign-in library's storage", () => {
	it("keeps text and data, and forgets them on time", async () => {
		const store = oauthStore(env.DB);
		const now = Math.floor(Date.now() / 1000);
		await store.put("a", '{"n":1}', { expirationTtl: 60, metadata: { who: "me" } });
		expect(await store.get("a")).toBe('{"n":1}');
		expect(await store.get("a", { type: "json" })).toEqual({ n: 1 });
		expect((await store.list({ prefix: "a" })).keys).toMatchObject([{ name: "a", metadata: { who: "me" } }]);

		// Replacing a record replaces its end date and its notes too.
		await store.put("a", "plain");
		expect((await store.list({ prefix: "a" })).keys).toEqual([{ name: "a" }]);
		await store.put("a", "gone", { expiration: now - 1 });
		expect(await store.get("a")).toBeNull();
		expect((await store.list({ prefix: "a" })).keys).toEqual([]);
		expect(await store.get("never")).toBeNull();
		await store.delete("never");
	});

	it("lists by the exact beginning of a key, and skips nothing when records are deleted on the way", async () => {
		const store = oauthStore(env.DB);
		for (const key of ["t:1:a", "t:1:b", "t:1:c", "t:1:d", "t:10:a", "T:1:a", "t%1:a", "t:2:a"]) await store.put(key, "x");
		const seen: string[] = [];
		let cursor: string | undefined;
		do {
			const page: KVNamespaceListResult<unknown> = await store.list({ prefix: "t:1:", limit: 2, cursor });
			for (const { name } of page.keys) {
				seen.push(name);
				await store.delete(name);
			}
			cursor = page.list_complete ? undefined : page.cursor;
		} while (cursor);
		expect(seen).toEqual(["t:1:a", "t:1:b", "t:1:c", "t:1:d"]);
		expect((await store.list()).keys).toHaveLength(4);
	});
});

describe("posting from an agent", () => {
	const NEW = {
		name: "Snag desk",
		summary: "Sorts real defect reports by urgency.",
		category: "Regulations",
		description: "First line.\n\nSecond line.",
		task_count: 120,
		metric: "% correct",
		extra_numbers: [{ name: "Cost per task", unit: "$" }],
	};
	const RESULTS = [
		{ model: "Model A", result: 71.5, test_date: "2026-10-01", extra_numbers: { "Cost per task": 0.42 } },
		{
			model: "Model B",
			result: 88,
			test_date: "2026-10-02",
			setting: "high thinking",
			runs: 3,
			lowest: 85,
			highest: 90,
			evidence_url: "https://example.com/run",
		},
	];

	async function agentOf(as: "author" | "other" | "owner" = "author"): Promise<string> {
		return (await connect(await signedIn(as))).access;
	}

	async function preview(access: string, changes: object = {}, results: object[] = RESULTS): Promise<any> {
		return use(access, "preview_benchmark", { benchmark: { ...NEW, ...changes }, results });
	}

	/** Previews and publishes, and returns the new post's slug. */
	async function publish(access: string, changes: object = {}, results: object[] = RESULTS): Promise<string> {
		const { preview_id } = (await preview(access, changes, results)).structuredContent;
		const done = await use(access, "publish_benchmark", { preview_id, benchmark: { ...NEW, ...changes }, results });
		expect(done.isError, done.content[0].text).toBeFalsy();
		return done.structuredContent.slug;
	}

	async function count(table: "benchmarks" | "scores" | "categories" | "drafts"): Promise<number> {
		return (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())?.n ?? -1;
	}

	it("offers these tools, says honestly what each one does, and has none that deletes", async () => {
		const { result } = await read(await ask(await agentOf(), "tools/list"));
		const tools = new Map<string, any>(result.tools.map((tool: any) => [tool.name, tool.annotations]));
		expect([...tools.keys()].sort()).toEqual([
			"add_results",
			"edit_benchmark",
			"get_my_benchmark",
			"get_posting_options",
			"list_my_benchmarks",
			"preview_benchmark",
			"publish_benchmark",
		]);
		const readOnly = [...tools].filter(([, hints]) => hints.readOnlyHint).map(([name]) => name);
		expect(readOnly.sort()).toEqual(["get_my_benchmark", "get_posting_options", "list_my_benchmarks"]);
		expect(tools.get("edit_benchmark").destructiveHint).toBe(true);
	});

	it("shows the post first, and puts it on the site only when it is published", async () => {
		const access = await agentOf();
		const shown = await preview(access);
		const text: string = shown.structuredContent.post;
		expect(text).toContain("Category: Regulations");
		expect(text).toContain("Main result: % correct, higher is better");
		expect(text).toMatch(/1\. Model B \(high thinking\): 88, from 85 to 90, 3 runs, tested 2026-10-02, https:\/\/example\.com\/run/);
		expect(text).toContain("2. Model A: 71.5, Cost per task $0.42, tested 2026-10-01");
		expect(text).toContain("First line.\n\nSecond line.");
		expect(shown.content[0].text).toContain(text);
		expect(await count("benchmarks")).toBe(0);
		expect(await (await send("/")).text()).not.toContain("Snag desk");

		const { preview_id } = shown.structuredContent;
		const done = await use(access, "publish_benchmark", { preview_id, benchmark: NEW, results: RESULTS });
		expect(done.structuredContent).toMatchObject({
			status: "published",
			already_published: false,
			slug: "snag-desk",
			post_url: `${BASE}/b/snag-desk`,
			results: 2,
		});
		const page = await (await send("/b/snag-desk")).text();
		for (const words of ["Snag desk", "Model A", "Model B", "high thinking", "Cost per task", "https://example.com/run"]) {
			expect(page, words).toContain(words);
		}
	});

	it("posts once, however often and however quickly the agent asks", async () => {
		const access = await agentOf();
		const { preview_id } = (await preview(access)).structuredContent;
		const args = { preview_id, benchmark: NEW, results: RESULTS };
		const answers = await Promise.all([1, 2, 3, 4].map(() => use(access, "publish_benchmark", args)));
		answers.push(await use(access, "publish_benchmark", args));
		for (const answer of answers) expect(answer.structuredContent.slug, answer.content[0].text).toBe("snag-desk");
		expect(answers.filter((answer) => !answer.structuredContent.already_published)).toHaveLength(1);
		expect(await count("benchmarks")).toBe(1);
		expect(await count("scores")).toBe(2);

		// Once the developer has deleted the post, the old preview does not bring it back.
		await env.DB.prepare("DELETE FROM benchmarks").run();
		expect((await use(access, "publish_benchmark", args)).isError).toBe(true);
		expect(await count("benchmarks")).toBe(0);
	});

	it("publishes only what was shown, to the developer it was shown to, within a day", async () => {
		const access = await agentOf();
		const { preview_id } = (await preview(access)).structuredContent;
		const args = { preview_id, benchmark: NEW, results: RESULTS };
		const other = [{ ...RESULTS[0], result: 99 }, RESULTS[1]];
		const changed = await use(access, "publish_benchmark", { ...args, results: other });
		expect(changed.isError).toBe(true);
		expect(changed.content[0].text).toContain("not the same as the preview");
		expect((await use(await agentOf("other"), "publish_benchmark", args)).isError).toBe(true);
		expect((await use(access, "publish_benchmark", { ...args, preview_id: "made-up" })).isError).toBe(true);

		await env.DB.prepare("UPDATE drafts SET created_at = '2020-01-01T00:00:00Z'").run();
		await clearAgentRecords(env);
		expect(await count("drafts")).toBe(0);
		expect((await use(access, "publish_benchmark", args)).isError).toBe(true);
		expect(await count("benchmarks")).toBe(0);
	});

	it("says what is wrong and where, and saves nothing", async () => {
		const access = await agentOf();
		const wrong = await preview(access, { name: "X", category: "No such thing" }, [
			{ model: "Model A", result: 140, test_date: "2999-01-01", extra_numbers: { Speed: 3 } },
			{ model: "Model B", result: 80, test_date: "2026-10-01", lowest: 85, highest: 90 },
		]);
		expect(wrong.isError).toBe(true);
		const where = wrong.structuredContent.problems.map((problem: { where: string }) => problem.where);
		expect(where.sort()).toEqual([
			"category",
			"name",
			"results[0].extra_numbers",
			"results[0].result",
			"results[0].test_date",
			"results[1].lowest, highest",
		]);
		const dots = await preview(access, { chart: "dots" }, [RESULTS[1] as object]);
		expect(dots.content[0].text).toContain("Cost per task");
		// A field that does not exist is refused, not silently dropped.
		expect(JSON.stringify(await use(access, "preview_benchmark", { benchmark: { ...NEW, stars: 5 }, results: RESULTS }))).toContain("stars");
		expect((await preview(access, {}, [])).isError).toBe(true);
		expect(await count("drafts")).toBe(0);
	});

	it("keeps to the limits of the website, also when two agents post at the same moment", async () => {
		const browser = await signedIn();
		const agents = [(await connect(browser)).access, (await connect(browser)).access];
		for (let n = 1; n <= 4; n++) await publish(agents[0] ?? "", { name: `Post ${n}` });

		// One place is left for today, and both go for it, each with a category of its own.
		const ready = await Promise.all(
			agents.map(async (access, n) => {
				const benchmark = { ...NEW, name: `Last ${n}`, category: undefined, new_category: `Fresh ${n}` };
				const shown = await use(access, "preview_benchmark", { benchmark, results: RESULTS });
				return { access, args: { preview_id: shown.structuredContent.preview_id, benchmark, results: RESULTS } };
			}),
		);
		const answers = await Promise.all(ready.map(({ access, args }) => use(access, "publish_benchmark", args)));
		expect(answers.filter((answer) => answer.isError)).toHaveLength(1);
		expect(answers.find((answer) => answer.isError).content[0].text).toContain("5 benchmarks in 24 hours");
		expect(await count("benchmarks")).toBe(5);
		expect(await count("scores")).toBe(10);
		const fresh = await env.DB.prepare("SELECT COUNT(*) AS n FROM categories WHERE slug LIKE 'fresh-%'").first<{ n: number }>();
		expect(fresh?.n).toBe(1);
		expect((await preview(agents[0] ?? "")).isError).toBe(true);
	});

	it("does not let a new GitHub account post, and says from which day it can", async () => {
		const access = await agentOf();
		await env.DB.prepare("UPDATE users SET github_created_at = ?1").bind(new Date().toISOString()).run();
		const refused = await preview(access);
		expect(refused.isError).toBe(true);
		expect(refused.content[0].text).toContain("Yours can post from");
		expect((await use(access, "get_posting_options")).structuredContent.can_post_now).toBe(false);
	});

	it("takes other measures than a score, and shows model names as the site spells them", async () => {
		await publish(await agentOf("other"), { name: "First" }, [{ model: "GPT-9 Mini", result: 50, test_date: "2026-10-01" }]);
		const access = await agentOf();
		const timed = { name: "Turnaround", measure: "time", metric: undefined, extra_numbers: undefined };
		const results = [
			{ model: "gpt 9 mini", result: 1200.5, test_date: "2026-10-01" },
			{ model: "Model C", result: 3, test_date: "2026-10-01" },
		];
		const text = (await preview(access, timed, results)).structuredContent.post;
		expect(text).toContain("lower is better");
		expect(text).toMatch(/1\. Model C: 3 s.*\n2\. GPT-9 Mini: 1,200\.5 s/);
		const slug = await publish(access, timed, results);
		expect((await use(access, "get_my_benchmark", { slug })).structuredContent.results[1]).toMatchObject({
			model: "GPT-9 Mini",
			result: 1200.5,
		});
	});

	it("adds results to a post, once", async () => {
		const access = await agentOf();
		const slug = await publish(access);
		const more = [
			{ ...RESULTS[0] },
			{ model: "Model C", result: 64, test_date: "2026-10-03", extra_numbers: { "cost per task": 0.1 } },
		];
		const first = await use(access, "add_results", { slug, results: more });
		expect(first.structuredContent).toMatchObject({ added: 1, already_there: 1 });
		const again = await use(access, "add_results", { slug, results: more });
		expect(again.structuredContent).toMatchObject({ added: 0, already_there: 2 });
		expect(await count("scores")).toBe(3);
		const { results } = (await use(access, "get_my_benchmark", { slug })).structuredContent;
		expect(results[2]).toMatchObject({ model: "Model C", result: 64, extra_numbers: { "Cost per task": 0.1 } });

		const wrong = await use(access, "add_results", { slug, results: [{ model: "Model D", result: 101, test_date: "2026-10-03" }] });
		expect(wrong.structuredContent.problems[0].where).toBe("results[0].result");
		expect(await count("scores")).toBe(3);
	});

	it("changes only what the agent names", async () => {
		const access = await agentOf();
		const slug = await publish(access, { url: "https://example.com/bench", method: "Everything in the prompt" });
		const before = (await use(access, "get_my_benchmark", { slug })).structuredContent;
		const saved = await use(access, "edit_benchmark", {
			slug,
			changes: { summary: "Sorts defect reports by how urgent they are.", add_extra_numbers: [{ name: "Time per task", unit: "s" }] },
		});
		expect(saved.isError, saved.content[0].text).toBeFalsy();
		const after = (await use(access, "get_my_benchmark", { slug })).structuredContent;
		expect(after).toEqual({
			...before,
			summary: "Sorts defect reports by how urgent they are.",
			extra_numbers: [...before.extra_numbers, { name: "Time per task", unit: "s" }],
		});
		expect((await use(access, "edit_benchmark", { slug, changes: {} })).isError).toBe(true);
		expect((await use(access, "edit_benchmark", { slug, changes: { measure: "time" } })).isError).toBe(true);
	});

	it("never touches somebody else's post, not even for the owner of the site", async () => {
		const slug = await publish(await agentOf());
		const before = await (await send(`/b/${slug}`)).text();
		for (const access of [await agentOf("other"), await agentOf("owner")]) {
			for (const [tool, args] of [
				["get_my_benchmark", { slug }],
				["add_results", { slug, results: RESULTS }],
				["edit_benchmark", { slug, changes: { name: "Taken over" } }],
			] as const) {
				const refused = await use(access, tool, args);
				expect(refused.isError, tool).toBe(true);
				expect(refused.content[0].text).toContain("You have no benchmark with that slug");
			}
			expect((await use(access, "list_my_benchmarks")).structuredContent.benchmarks).toEqual([]);
		}
		expect(await (await send(`/b/${slug}`)).text()).toBe(before);
	});

	it("tells subscribers about a post from an agent as about any other", async () => {
		await env.DB.prepare(
			"INSERT INTO subscribers (email, key, confirmed_at) VALUES ('reader@example.com', 'k', '2026-01-01T00:00:00Z')",
		).run();
		await publish(await agentOf());
		const sent: { subject: string }[] = [];
		const mailEnv = { ...env, EMAIL: { send: async (m: { subject: string }) => (sent.push(m), { messageId: "test" }) } };
		await sendUpdates(mailEnv as unknown as Env, "https://aviobench.com", Date.now() + 31 * 60 * 1000);
		expect(sent.map((message) => message.subject)).toEqual(["New benchmark: Snag desk"]);
	});
});
