// Email updates. A visitor leaves an address, confirms it from their own inbox,
// and is then told when a benchmark is posted and when one gets new results.
// Every five minutes `sendUpdates` looks for news and sends it.

import { randomToken } from "./auth";
import { bestFirst, getBenchmark } from "./db";
import { confirmEmail, updateEmail, type EmailText, type Result } from "./emails";

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

/** News waits this long, so an author can finish and correct a post, and spam can be removed first. */
const QUIET_TIME = 30 * MINUTE;
/** New results on one benchmark are gathered into at most one email in this time. */
const UPDATE_EVERY = DAY;
/** How many emails one run may send. The next run carries on where this one stopped. */
const MAX_SENDS_PER_RUN = 300;

/** An address that is not confirmed in this time is deleted. */
export const CONFIRM_DAYS = 7;
// The sign-up form can be filled in with somebody else's address, so it can only
// ever cause a few emails to one address, and not many in total.
const MAX_LINKS_PER_ADDRESS = 3;
const LINK_AGAIN_AFTER = 5 * MINUTE;
const MAX_LINKS_PER_HOUR = 100;

/** A post with an open spam report is not sent out until a moderator has decided to keep it. */
const NOT_REPORTED = "NOT EXISTS (SELECT 1 FROM reports r WHERE r.benchmark_id = b.id AND r.dismissed = 0)";

function stamp(time: number): string {
	return `${new Date(time).toISOString().slice(0, 19)}Z`;
}

function unsubscribeLink(origin: string, key: string): string {
	return `${origin}/unsubscribe?key=${key}`;
}

/** The secret part of an emailed link, or null when it cannot be one of ours. */
export function readKey(url: URL): string | null {
	const key = url.searchParams.get("key") ?? "";
	return /^[0-9a-f]{48}$/.test(key) ? key : null;
}

/** Sends one email. The errors Cloudflare gives carry a code that says what went wrong. */
async function send(env: Env, to: string, message: EmailText, headers?: Record<string, string>): Promise<void> {
	await env.EMAIL.send({
		from: { email: env.EMAIL_FROM, name: "AvioBench" },
		replyTo: env.CONTACT_EMAIL,
		to,
		subject: message.subject,
		html: message.html,
		text: message.text,
		headers,
	});
}

function errorCode(error: unknown): string {
	return error instanceof Error && "code" in error ? String(error.code) : "";
}

// ---------- Signing up ----------

/**
 * Sends the "confirm your address" email. "ok" does not say whether one was
 * sent: telling a visitor that an address is already on the list would let
 * anyone find out who gets these emails.
 */
export async function requestUpdates(env: Env, email: string, origin: string): Promise<"ok" | "busy" | "failed"> {
	const now = Date.now();
	const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM subscribers WHERE link_sent_at > ?1")
		.bind(stamp(now - 60 * MINUTE))
		.first<{ n: number }>();
	if ((recent?.n ?? 0) >= MAX_LINKS_PER_HOUR) return "busy";

	const person = await env.DB.prepare(
		`INSERT INTO subscribers (email, key) VALUES (?1, ?2)
		 ON CONFLICT(email) DO UPDATE SET email = excluded.email
		 RETURNING id, key, links_sent, link_sent_at, confirmed_at`,
	)
		.bind(email, randomToken(24))
		.first<{ id: number; key: string; links_sent: number; link_sent_at: string | null; confirmed_at: string | null }>();
	if (!person) throw new Error("could not save the address");
	if (person.confirmed_at || person.links_sent >= MAX_LINKS_PER_ADDRESS) return "ok";
	if (person.link_sent_at && person.link_sent_at > stamp(now - LINK_AGAIN_AFTER)) return "ok";

	// Counted before sending, so pressing the button twice at once sends one email.
	const counted = await env.DB.prepare(
		"UPDATE subscribers SET links_sent = links_sent + 1, link_sent_at = ?3 WHERE id = ?1 AND links_sent = ?2",
	)
		.bind(person.id, person.links_sent, stamp(now))
		.run();
	if (counted.meta.changes === 0) return "ok";
	try {
		await send(env, email, confirmEmail(origin, `${origin}/subscribe/confirm?key=${person.key}`, env.CONTACT_EMAIL));
		return "ok";
	} catch (error) {
		console.error(JSON.stringify({ message: "confirmation email not sent", code: errorCode(error) }));
		await env.DB.prepare("UPDATE subscribers SET links_sent = ?2, link_sent_at = ?3 WHERE id = ?1")
			.bind(person.id, person.links_sent, person.link_sent_at)
			.run();
		return "failed";
	}
}

export async function isSubscriber(env: Env, key: string): Promise<boolean> {
	return !!(await env.DB.prepare("SELECT 1 AS yes FROM subscribers WHERE key = ?1").bind(key).first());
}

/** Puts a confirmed address on the list. False when the link is no longer good. */
export async function confirmSubscriber(env: Env, key: string): Promise<boolean> {
	const result = await env.DB.prepare(
		"UPDATE subscribers SET confirmed_at = COALESCE(confirmed_at, ?2) WHERE key = ?1",
	)
		.bind(key, stamp(Date.now()))
		.run();
	return result.meta.changes > 0;
}

/** Takes someone off the list by deleting their address. */
export async function removeSubscriber(env: Env, key: string): Promise<void> {
	await env.DB.prepare("DELETE FROM subscribers WHERE key = ?1").bind(key).run();
}

// ---------- Sending ----------

interface Notice {
	id: number;
	kind: "new" | "update";
	benchmark_id: number;
	slug: string;
	since: string;
	seen_until: string;
	created_at: string;
	last_subscriber: number;
}

/** Problems with one address. That person is passed over; anything else stops the run, to be tried again. */
const ADDRESS_PROBLEMS = ["E_VALIDATION_ERROR", "E_RECIPIENT_NOT_ALLOWED", "E_DELIVERY_FAILED"];

/** Deletes addresses never confirmed, notes what is new since last time, then sends it. */
export async function sendUpdates(env: Env, origin: string, now = Date.now()): Promise<void> {
	await env.DB.batch([
		env.DB.prepare(
			"DELETE FROM subscribers WHERE confirmed_at IS NULL AND COALESCE(link_sent_at, created_at) < ?1",
		).bind(stamp(now - CONFIRM_DAYS * DAY)),
		// Benchmarks nobody has been told about.
		env.DB.prepare(
			`INSERT INTO notices (benchmark_id, kind, since, seen_until, created_at)
			 SELECT b.id, 'new', '', MAX(s.created_at), ?1
			   FROM benchmarks b JOIN scores s ON s.benchmark_id = b.id
			  WHERE b.created_at <= ?2 AND ${NOT_REPORTED}
			    AND NOT EXISTS (SELECT 1 FROM notices n WHERE n.benchmark_id = b.id)
			  GROUP BY b.id`,
		).bind(stamp(now), stamp(now - QUIET_TIME)),
		// Results added since people were last told about that benchmark.
		env.DB.prepare(
			`INSERT INTO notices (benchmark_id, kind, since, seen_until, created_at)
			 SELECT b.id, 'update', last.seen_until, MAX(s.created_at), ?1
			   FROM benchmarks b
			   JOIN (SELECT benchmark_id, MAX(seen_until) AS seen_until, MAX(created_at) AS created_at,
			                SUM(finished_at IS NULL) AS unfinished
			           FROM notices GROUP BY benchmark_id) last ON last.benchmark_id = b.id
			   JOIN scores s ON s.benchmark_id = b.id AND s.created_at > last.seen_until
			  WHERE last.unfinished = 0 AND last.created_at <= ?3 AND ${NOT_REPORTED}
			    -- Adding a result also moves this date, so posts nobody touched are passed over without reading their results.
			    AND b.updated_at > last.seen_until
			  GROUP BY b.id
			 HAVING MAX(s.created_at) <= ?2`,
		).bind(stamp(now), stamp(now - QUIET_TIME), stamp(now - UPDATE_EVERY)),
	]);

	const { results: notices } = await env.DB.prepare(
		`SELECT n.id, n.kind, n.benchmark_id, b.slug, n.since, n.seen_until, n.created_at, n.last_subscriber
		   FROM notices n JOIN benchmarks b ON b.id = n.benchmark_id
		  WHERE n.finished_at IS NULL AND ${NOT_REPORTED}
		  ORDER BY n.id`,
	).all<Notice>();
	let left = MAX_SENDS_PER_RUN;
	for (const notice of notices) {
		const sent = await sendNotice(env, origin, notice, left);
		if (sent === null) return;
		left -= sent;
		await env.DB.prepare("UPDATE notices SET finished_at = ?2 WHERE id = ?1").bind(notice.id, stamp(now)).run();
	}
}

/** Sends one notice to everyone still to get it. Returns how many were sent, or null when the run has to stop. */
async function sendNotice(env: Env, origin: string, notice: Notice, limit: number): Promise<number | null> {
	const [benchmark, { results }] = await Promise.all([
		getBenchmark(env, notice.slug),
		env.DB.prepare(
			`SELECT s.model, s.setting, s.score FROM scores s JOIN benchmarks b ON b.id = s.benchmark_id
			  WHERE s.benchmark_id = ?1 AND s.created_at > ?2 AND s.created_at <= ?3
			  ORDER BY ${bestFirst("b")}`,
		)
			.bind(notice.benchmark_id, notice.since, notice.seen_until)
			.all<Result>(),
	]);
	// The author has taken the news back in the meantime.
	if (!benchmark || results.length === 0) return 0;

	let last = notice.last_subscriber;
	for (let sent = 0; ; sent++) {
		const person = await env.DB.prepare(
			"SELECT id, email, key FROM subscribers WHERE id > ?1 AND confirmed_at <= ?2 ORDER BY id LIMIT 1",
		)
			.bind(last, notice.created_at)
			.first<{ id: number; email: string; key: string }>();
		if (!person) return sent;
		if (sent >= limit) return null;

		// Marked as done before sending: after a crash one person may miss an email, but nobody gets it twice.
		const claimed = await env.DB.prepare(
			"UPDATE notices SET last_subscriber = ?3 WHERE id = ?1 AND last_subscriber = ?2",
		)
			.bind(notice.id, last, person.id)
			.run();
		// Another run is already sending this one, or the post has just been deleted.
		if (claimed.meta.changes === 0) return null;

		const stop = unsubscribeLink(origin, person.key);
		try {
			await send(env, person.email, updateEmail(origin, notice.kind, benchmark, results, stop, env.CONTACT_EMAIL), {
				// Makes mail programs show their own "Unsubscribe" button.
				"List-Unsubscribe": `<${stop}>`,
				"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
			});
		} catch (error) {
			const code = errorCode(error);
			console.error(JSON.stringify({ message: "update email not sent", notice: notice.id, code, error: code ? undefined : String(error) }));
			if (code === "E_RECIPIENT_SUPPRESSED") {
				// The mailbox no longer exists, or its owner marked our email as spam.
				await removeSubscriber(env, person.key);
			} else if (!ADDRESS_PROBLEMS.includes(code)) {
				await env.DB.prepare("UPDATE notices SET last_subscriber = ?2 WHERE id = ?1 AND last_subscriber = ?3")
					.bind(notice.id, last, person.id)
					.run();
				return null;
			}
		}
		last = person.id;
	}
}
