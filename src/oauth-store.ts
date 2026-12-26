// Where the sign-in library for agents (@cloudflare/workers-oauth-provider)
// keeps its records. The library is written for Cloudflare's KV storage. This
// gives it the few KV functions it uses on top of the site's own database, so
// that everything stays in one place (the live database is in the EU) and a
// disconnected agent is out at once: KV can take a minute to notice.
//
// The library does not promise which KV functions it uses. Its version is fixed
// in package.json; check this file against it before changing that version.

function now(): number {
	return Math.floor(Date.now() / 1000);
}

/** Sorts after every key that starts with the same text. */
const LAST = "\u{10ffff}";
const LIST_LIMIT = 1000;

interface Row {
	key: string;
	metadata: string | null;
	expires_at: number | null;
}

export function oauthStore(db: D1Database): KVNamespace {
	const store = {
		async get(key: string, options?: string | { type?: string }): Promise<unknown> {
			const type = (typeof options === "string" ? options : options?.type) ?? "text";
			if (type !== "text" && type !== "json") throw new TypeError(`oauth store cannot read "${type}"`);
			const row = await db
				.prepare("SELECT value FROM oauth_store WHERE key = ?1 AND (expires_at IS NULL OR expires_at > ?2)")
				.bind(key, now())
				.first<{ value: string }>();
			if (!row) return null;
			return type === "json" ? JSON.parse(row.value) : row.value;
		},

		async put(key: string, value: unknown, options: KVNamespacePutOptions = {}): Promise<void> {
			if (typeof value !== "string") throw new TypeError("oauth store only keeps text");
			const expires =
				options.expiration ?? (options.expirationTtl === undefined ? null : now() + options.expirationTtl);
			const metadata = options.metadata === undefined || options.metadata === null ? null : JSON.stringify(options.metadata);
			await db
				.prepare(
					`INSERT INTO oauth_store (key, value, metadata, expires_at) VALUES (?1, ?2, ?3, ?4)
					 ON CONFLICT(key) DO UPDATE SET value = excluded.value, metadata = excluded.metadata,
					        expires_at = excluded.expires_at`,
				)
				.bind(key, value, metadata, expires)
				.run();
		},

		async delete(key: string): Promise<void> {
			await db.prepare("DELETE FROM oauth_store WHERE key = ?1").bind(key).run();
		},

		/** In order of key. The cursor is the last key given out, so deleting along the way skips nothing. */
		async list(options: KVNamespaceListOptions = {}): Promise<KVNamespaceListResult<unknown>> {
			const prefix = options.prefix ?? "";
			const limit = Math.min(Math.max(options.limit ?? LIST_LIMIT, 1), LIST_LIMIT);
			const { results } = await db
				.prepare(
					`SELECT key, metadata, expires_at FROM oauth_store
					  WHERE key >= ?1 AND key < ?2 AND key > ?3 AND (expires_at IS NULL OR expires_at > ?4)
					  ORDER BY key LIMIT ?5`,
				)
				.bind(prefix, prefix + LAST, options.cursor ?? "", now(), limit + 1)
				.all<Row>();
			const keys = results.slice(0, limit).map((row) => ({
				name: row.key,
				...(row.expires_at === null ? {} : { expiration: row.expires_at }),
				...(row.metadata === null ? {} : { metadata: JSON.parse(row.metadata) as unknown }),
			}));
			const last = keys[keys.length - 1];
			return results.length > limit && last
				? { keys, list_complete: false, cursor: last.name, cacheStatus: null }
				: { keys, list_complete: true, cacheStatus: null };
		},
	};
	return store as unknown as KVNamespace;
}

/** Records past their end date are already ignored; this removes them. */
export function clearExpired(db: D1Database): D1PreparedStatement {
	return db.prepare("DELETE FROM oauth_store WHERE expires_at <= ?1").bind(now());
}
