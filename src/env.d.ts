// Secrets (set with `wrangler secret put` on the real site, .dev.vars locally)
// and the local-preview-only settings, which are absent on the real site.
declare namespace Cloudflare {
	interface Env {
		GITHUB_CLIENT_ID?: string;
		GITHUB_CLIENT_SECRET?: string;
		TURNSTILE_SECRET?: string;
		DEV_LOGIN?: string;
		DEV_OWNER_LOGIN?: string;
		DEV_OWNER_NAME?: string;
	}
}
interface Env {
	GITHUB_CLIENT_ID?: string;
	GITHUB_CLIENT_SECRET?: string;
	TURNSTILE_SECRET?: string;
	DEV_LOGIN?: string;
	DEV_OWNER_LOGIN?: string;
	DEV_OWNER_NAME?: string;
}
