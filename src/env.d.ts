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

// Packed into the Worker: the program that turns a drawing into a PNG (src/picture.ts).
declare module "*.wasm" {
	const module: WebAssembly.Module;
	export default module;
}
