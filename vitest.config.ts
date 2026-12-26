import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
	const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));
	return {
		plugins: [
			cloudflareTest({
				wrangler: { configPath: "./wrangler.jsonc" },
				miniflare: {
					// Fixed values, so the tests never depend on a local .dev.vars file.
					bindings: {
						TEST_MIGRATIONS: migrations,
						DEV_LOGIN: "1",
						PUBLIC_ORIGIN: "http://localhost",
						ADMIN_GITHUB_IDS: "9000003",
						GITHUB_CLIENT_ID: "test-client-id",
						GITHUB_CLIENT_SECRET: "test-client-secret",
						TURNSTILE_SITE_KEY: "test-site-key",
						TURNSTILE_SECRET: "test-person-check-secret",
						TURNSTILE_HOSTNAMES: "localhost",
					},
				},
			}),
		],
		test: { setupFiles: ["./test/apply-migrations.ts"] },
	};
});
