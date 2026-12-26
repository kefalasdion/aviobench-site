// Sign-in. People sign in with GitHub; the site keeps only their public
// GitHub id, username and display name, plus one sign-in cookie.

import { cleanLine } from "./validate";

export interface User {
	id: number;
	github_id: number;
	login: string;
	name: string | null;
	blocked: number;
	/** When the person's GitHub account was made, if GitHub said so at sign-in. */
	github_created_at: string | null;
	/** The site's owner, set in the site's settings. */
	isAdmin: boolean;
	/** The owner, or someone the owner has made a moderator. */
	isModerator: boolean;
}

const SESSION_DAYS = 30;
const SESSION_SECONDS = SESSION_DAYS * 24 * 60 * 60;

function now(): number {
	return Math.floor(Date.now() / 1000);
}

export function randomToken(bytes = 32): string {
	const buffer = new Uint8Array(bytes);
	crypto.getRandomValues(buffer);
	return Array.from(buffer, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256(text: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time comparison. Both values are hashed first so length does not leak. */
export async function sameSecret(a: string, b: string): Promise<boolean> {
	const encoder = new TextEncoder();
	const [hashA, hashB] = await Promise.all([
		crypto.subtle.digest("SHA-256", encoder.encode(a)),
		crypto.subtle.digest("SHA-256", encoder.encode(b)),
	]);
	return crypto.subtle.timingSafeEqual(hashA, hashB);
}

export function readCookies(request: Request): Record<string, string> {
	const cookies: Record<string, string> = {};
	const header = request.headers.get("Cookie");
	if (!header) return cookies;
	for (const pair of header.split(";")) {
		const index = pair.indexOf("=");
		if (index < 0) continue;
		cookies[pair.slice(0, index).trim()] = pair.slice(index + 1).trim();
	}
	return cookies;
}

/** On the real site (https) cookies get the strict "__Host-" form; on localhost a plain one. */
function cookieName(base: string, secure: boolean): string {
	return secure ? `__Host-${base}` : base;
}

export function setCookie(base: string, value: string, maxAge: number, secure: boolean): string {
	const parts = [`${cookieName(base, secure)}=${value}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAge}`];
	if (secure) parts.push("Secure");
	return parts.join("; ");
}

export function getCookie(request: Request, base: string, secure: boolean): string | undefined {
	return readCookies(request)[cookieName(base, secure)];
}

export function isAdminId(env: Env, githubId: number): boolean {
	return env.ADMIN_GITHUB_IDS.split(",")
		.map((id) => id.trim())
		.filter(Boolean)
		.includes(String(githubId));
}

type UserRow = Omit<User, "isAdmin" | "isModerator"> & { appointed: number };

const USER_COLUMNS = `u.id, u.github_id, u.login, u.name, u.blocked, u.github_created_at,
	EXISTS (SELECT 1 FROM moderators m WHERE m.user_id = u.id) AS appointed`;

function toUser(env: Env, { appointed, ...user }: UserRow): User {
	const isAdmin = isAdminId(env, user.github_id);
	return { ...user, isAdmin, isModerator: !user.blocked && (isAdmin || appointed === 1) };
}

export async function currentUser(request: Request, env: Env, secure: boolean): Promise<User | null> {
	const token = getCookie(request, "ab_session", secure);
	if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
	const row = await env.DB.prepare(
		`SELECT ${USER_COLUMNS} FROM sessions s JOIN users u ON u.id = s.user_id
		  WHERE s.token_hash = ?1 AND s.expires_at > ?2`,
	)
		.bind(await sha256(token), now())
		.first<UserRow>();
	return row && toUser(env, row);
}

/** The person with this row id, as they are right now. */
export async function findUser(env: Env, id: number): Promise<User | null> {
	const row = await env.DB.prepare(`SELECT ${USER_COLUMNS} FROM users u WHERE u.id = ?1`).bind(id).first<UserRow>();
	return row && toUser(env, row);
}

/** Saves (or refreshes) the person and returns their row id. */
export async function upsertUser(
	env: Env,
	githubId: number,
	login: string,
	name: string | null,
	githubCreatedAt: string | null = null,
): Promise<number> {
	const row = await env.DB.prepare(
		`INSERT INTO users (github_id, login, name, github_created_at) VALUES (?1, ?2, ?3, ?4)
		 ON CONFLICT(github_id) DO UPDATE SET login = excluded.login, name = excluded.name,
		        github_created_at = COALESCE(excluded.github_created_at, users.github_created_at)
		 RETURNING id`,
	)
		.bind(githubId, login, name, githubCreatedAt)
		.first<{ id: number }>();
	if (!row) throw new Error("could not save user");
	return row.id;
}

/** Starts a signed-in session and returns the cookie to send back. */
export async function startSession(env: Env, userId: number, secure: boolean): Promise<string> {
	const token = randomToken(32);
	await env.DB.batch([
		env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?1").bind(now()),
		env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?1, ?2, ?3)").bind(
			await sha256(token),
			userId,
			now() + SESSION_SECONDS,
		),
	]);
	return setCookie("ab_session", token, SESSION_SECONDS, secure);
}

export async function endSession(request: Request, env: Env, secure: boolean): Promise<string> {
	const token = getCookie(request, "ab_session", secure);
	if (token) {
		await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?1").bind(await sha256(token)).run();
	}
	return setCookie("ab_session", "", 0, secure);
}

/** Only ever send people back to a page on this site. */
export function safeNext(value: string | null | undefined): string {
	if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
	if (/[\u0000-\u001f]/.test(value) || value.length > 200) return "/";
	return value;
}

/** The local test sign-in works only on a developer's own machine. */
export function devLoginAllowed(env: Env, url: URL): boolean {
	return env.DEV_LOGIN === "1" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
}

export function githubConfigured(env: Env): boolean {
	return Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
}

export function githubAuthorizeUrl(env: Env, origin: string, state: string): string {
	const target = new URL("https://github.com/login/oauth/authorize");
	target.searchParams.set("client_id", env.GITHUB_CLIENT_ID ?? "");
	target.searchParams.set("redirect_uri", `${origin}/auth/callback`);
	target.searchParams.set("state", state);
	// No "scope": the site asks GitHub only for the public profile.
	return target.href;
}

export interface GithubProfile {
	id: number;
	login: string;
	name: string | null;
	/** When the GitHub account was made, e.g. "2019-03-04T10:11:12Z". */
	created_at: string | null;
}

/** Swaps GitHub's one-time code for the person's public profile. Returns null if GitHub says no. */
export async function fetchGithubProfile(env: Env, origin: string, code: string): Promise<GithubProfile | null> {
	const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
		method: "POST",
		headers: { Accept: "application/json", "Content-Type": "application/json" },
		body: JSON.stringify({
			client_id: env.GITHUB_CLIENT_ID,
			client_secret: env.GITHUB_CLIENT_SECRET,
			code,
			redirect_uri: `${origin}/auth/callback`,
		}),
	});
	if (!tokenResponse.ok) return null;
	const tokenBody = (await tokenResponse.json()) as { access_token?: unknown };
	if (typeof tokenBody.access_token !== "string" || !tokenBody.access_token) return null;

	const profileResponse = await fetch("https://api.github.com/user", {
		headers: {
			Authorization: `Bearer ${tokenBody.access_token}`,
			Accept: "application/vnd.github+json",
			"User-Agent": "aviobench.com",
		},
	});
	if (!profileResponse.ok) return null;
	const profile = (await profileResponse.json()) as {
		id?: unknown;
		login?: unknown;
		name?: unknown;
		created_at?: unknown;
	};
	if (typeof profile.id !== "number" || typeof profile.login !== "string") return null;
	if (!/^[A-Za-z0-9-]{1,39}$/.test(profile.login)) return null;
	const name = typeof profile.name === "string" ? cleanLine(profile.name).slice(0, 80) : "";
	const createdAt =
		typeof profile.created_at === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(profile.created_at)
			? profile.created_at
			: null;
	return { id: profile.id, login: profile.login, name: name || null, created_at: createdAt };
}
