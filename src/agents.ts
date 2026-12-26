// Letting a developer's own AI agent (Claude Code, Codex, Cursor and others) post
// in their name. The agent opens the developer's browser once; they sign in with
// GitHub as usual and press "Allow". After that the agent has its own key, which
// works only for /mcp, and only while the connection is listed on /connect.
//
// The rules of that exchange (OAuth 2.1, as the Model Context Protocol asks for)
// are handled by @cloudflare/workers-oauth-provider.

import {
	type AuthRequest,
	insufficientScope,
	OAuthAuthorizationServer,
	type OAuthHelpers,
	OAuthResourceServer,
} from "@cloudflare/workers-oauth-provider";
import { findUser, randomToken, type User } from "./auth";
import { serveTools } from "./mcp";
import { clearExpired, oauthStore } from "./oauth-store";
import { cleanLine } from "./validate";

/** The one thing an agent can be allowed to do: post, and change the developer's own posts. */
const SCOPE = "post";

const HOUR = 60 * 60;
const DAY = 24 * HOUR;
/** An agent that is not used for this long has to be allowed again. */
export const IDLE_DAYS = 30;
/** More than any sign-in or registration message needs. */
const MAX_SIGN_IN_BYTES = 16 * 1024;

type StoreEnv = { OAUTH_KV: KVNamespace };

/** What an agent's key stands for: the connection it was made for. Nothing else is kept in it. */
interface KeyContents {
	connection: string;
}

/** Who a request from an agent comes from. */
export interface Agent {
	user: User;
	connection: string;
}

export interface Connection {
	id: string;
	client_name: string;
	created_at: string;
	last_used_at: string | null;
}

interface Doors {
	origin: string;
	signIn: OAuthAuthorizationServer<StoreEnv>;
	mcp: OAuthResourceServer<Env, Agent>;
}

function storeEnv(env: Env): StoreEnv {
	return { OAUTH_KV: oauthStore(env.DB) };
}

let doors: Doors | undefined;

/** The address in the site's settings is used, never the one a request claims to be for. */
function open(env: Env): Doors {
	const origin = env.PUBLIC_ORIGIN;
	if (doors?.origin === origin) return doors;
	const resource = `${origin}/mcp`;
	const signIn = new OAuthAuthorizationServer<StoreEnv>({
		issuer: origin,
		resources: [resource],
		scopesSupported: [SCOPE],
		// Agents introduce themselves by registering first. In the newer way the site looks
		// the agent up on a page of its maker (clientIdMetadataDocumentEnabled). That stays
		// off: chatgpt.com, where Codex has that page, refuses every site that runs on
		// Cloudflare Workers (seen on 2026-12-26), and Codex would then not connect at all.
		clientRegistrationEndpoint: "/oauth/register",
		clientRegistrationTTL: IDLE_DAYS * DAY,
		accessTokenTTL: HOUR,
		refreshTokenTTL: IDLE_DAYS * DAY,
		refreshTokenIdleTTL: IDLE_DAYS * DAY,
		onError: ({ code, status, internal }) => {
			console.warn(JSON.stringify({ message: "agent sign-in refused", code, status, reason: internal?.reason }));
		},
	});
	const mcp = new OAuthResourceServer<Env, Agent>({
		resourceMetadata: { resource, authorization_servers: [origin], resource_name: "AvioBench" },
		requiredScopes: [SCOPE],
		validateToken: (env) => async (wanted, token) => {
			const valid = await signIn.validateToken<KeyContents>(wanted, token, storeEnv(env));
			if (!valid) return null;
			// The key alone is not enough: the connection must still be there and the account not blocked.
			const agent = await findAgent(env, valid.props.connection, Number(valid.userId));
			return agent ? { ...valid, props: agent } : null;
		},
		handler: {
			async fetch(request, env, ctx) {
				if (!ctx.auth.scope.includes(SCOPE)) return insufficientScope(ctx.auth, [SCOPE]);
				const { success } = await env.AGENT_LIMIT.limit({ key: String(ctx.props.user.id) });
				if (!success) return refuse(429, "Too many requests. Wait a minute, then try again.", { "Retry-After": "60" });
				return serveTools(request, env, ctx.props);
			},
		},
	});
	doors = { origin, signIn, mcp };
	return doors;
}

function refuse(status: number, error: string, headers: Record<string, string> = {}): Response {
	return Response.json({ error }, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

const RESOURCE_CARD = "/.well-known/oauth-protected-resource";
const SIGN_IN_CARD = "/.well-known/oauth-authorization-server";

/** The addresses programs use. They have their own rules, so they never reach the site's pages and forms. */
export function isAgentAddress(path: string): boolean {
	return (
		path === "/mcp" ||
		path === "/oauth/token" ||
		path === "/oauth/register" ||
		path === SIGN_IN_CARD ||
		path === RESOURCE_CARD ||
		path.startsWith(`${RESOURCE_CARD}/`)
	);
}

export async function agentRoutes(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
	const { origin, signIn, mcp } = open(env);
	const { pathname } = new URL(request.url);

	if (pathname === "/mcp") {
		// A person who opens the address in a browser is shown how to use it.
		if (request.method === "GET" && request.headers.get("Accept")?.includes("text/html")) {
			return new Response(null, { status: 303, headers: { Location: "/connect", "Cache-Control": "no-store" } });
		}
		// Programs send no Origin. A browser does, and other websites have no business here.
		const from = request.headers.get("Origin");
		if (from !== null && from !== origin) return refuse(403, "Requests from other websites are not accepted.");
		return mcp.fetch(request, env, ctx);
	}
	if (pathname.startsWith(RESOURCE_CARD)) return mcp.fetch(request, env, ctx);

	if (request.method === "POST") {
		const address = request.headers.get("CF-Connecting-IP");
		const limiter = pathname === "/oauth/register" ? env.REGISTER_LIMIT : env.FORM_LIMIT;
		if (address && !(await limiter.limit({ key: address })).success) {
			return refuse(429, "Too many tries in a short time. Wait a minute, then try again.", { "Retry-After": "60" });
		}
		const small = await withinLimit(request);
		return small ? signIn.fetch(small, storeEnv(env), ctx) : refuse(413, "That is too large.");
	}
	return signIn.fetch(request, storeEnv(env), ctx);
}

/** The same request with its contents read, or null when they are larger than they could ever need to be. */
async function withinLimit(request: Request): Promise<Request | null> {
	const parts: Uint8Array[] = [];
	let received = 0;
	const reader = request.body?.getReader();
	while (reader) {
		const { done, value } = await reader.read();
		if (done) break;
		received += value.byteLength;
		if (received > MAX_SIGN_IN_BYTES) {
			await reader.cancel();
			return null;
		}
		parts.push(value);
	}
	return new Request(request.url, { method: request.method, headers: request.headers, body: new Blob(parts) });
}

/** The library's tools for the "Allow this agent?" page. */
export function agentSignIn(env: Env): OAuthHelpers {
	return open(env).signIn.getOAuthApi(storeEnv(env));
}

/** Every agent must prove that the one who started the sign-in is the one who finishes it (PKCE). */
export function isProtected(request: AuthRequest): boolean {
	return !!request.codeChallenge && request.codeChallengeMethod === "S256";
}

// ---------- Connections ----------

/** Records that the developer pressed "Allow", and returns the address that hands the agent its key. */
export async function connectAgent(env: Env, user: User, request: AuthRequest): Promise<string> {
	const signIn = agentSignIn(env);
	const client = await signIn.describeConsent(request);
	const connection = randomToken(16);
	await env.DB.prepare("INSERT INTO connections (id, user_id, client_name) VALUES (?1, ?2, ?3)")
		.bind(connection, user.id, agentName(client.clientName))
		.run();
	const { redirectTo } = await signIn.completeAuthorization({
		request,
		userId: String(user.id),
		scope: [SCOPE],
		metadata: { connection },
		props: { connection } satisfies KeyContents,
		// The same agent on another computer stays connected.
		revokeExistingGrants: false,
	});
	return redirectTo;
}

/** Agents choose their own name, so it is cleaned and kept short like any other text from outside. */
export function agentName(name: string): string {
	return cleanLine(name).slice(0, 60) || "Unnamed agent";
}

/** The developer behind a connection, or null when it has been disconnected or the account is blocked. */
async function findAgent(env: Env, connection: string, userId: number): Promise<Agent | null> {
	if (typeof connection !== "string" || !Number.isInteger(userId)) return null;
	const row = await env.DB.prepare("SELECT last_used_at FROM connections WHERE id = ?1 AND user_id = ?2")
		.bind(connection, userId)
		.first<{ last_used_at: string | null }>();
	if (!row) return null;
	const user = await findUser(env, userId);
	if (!user || user.blocked) return null;
	// "Last used" is for people to read, so once an hour is often enough.
	if (!row.last_used_at || Date.parse(row.last_used_at) < Date.now() - HOUR * 1000) {
		await env.DB.prepare("UPDATE connections SET last_used_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?1")
			.bind(connection)
			.run();
	}
	return { user, connection };
}

export async function listConnections(env: Env, userId: number): Promise<Connection[]> {
	const { results } = await env.DB.prepare(
		`SELECT id, client_name, created_at, last_used_at
		   FROM connections WHERE user_id = ?1 ORDER BY created_at DESC, id LIMIT 100`,
	)
		.bind(userId)
		.all<Connection>();
	return results;
}

/** The agent is out as soon as its row is gone. Its keys are then thrown away as well. */
export async function disconnectAgent(env: Env, userId: number, connection: string): Promise<void> {
	await env.DB.prepare("DELETE FROM connections WHERE id = ?1 AND user_id = ?2").bind(connection, userId).run();
	const signIn = agentSignIn(env);
	let cursor: string | undefined;
	do {
		const page = await signIn.listUserGrants(String(userId), { cursor });
		for (const grant of page.items) {
			if ((grant.metadata as KeyContents | null)?.connection === connection) {
				await signIn.revokeGrant(grant.id, String(userId));
			}
		}
		cursor = page.cursor;
	} while (cursor);
}

/** Housekeeping: expired sign-in records, and connections whose key can no longer be in use. */
export async function clearAgentRecords(env: Env): Promise<void> {
	await env.DB.batch([
		clearExpired(env.DB),
		env.DB.prepare(
			`DELETE FROM connections
			  WHERE COALESCE(last_used_at, created_at) < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?1)`,
		).bind(`-${IDLE_DAYS + 1} days`),
		env.DB.prepare("DELETE FROM drafts WHERE created_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-1 day')"),
	]);
}
