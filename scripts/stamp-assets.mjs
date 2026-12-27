// Gives every file in public/ that a page links to a short fingerprint of its
// contents, and writes the list to src/asset-versions.ts. Pages put the
// fingerprint on the end of the file's address (styles.css?v=3fa9c2d1b0), so
// the moment a file changes its address changes too and every browser fetches
// the new one instead of reusing a copy it saved earlier.
//
// Runs by itself before the preview starts, whenever a file in public/ changes
// while the preview is running, and before a deploy (see "build" in
// wrangler.jsonc). `npm run stamp` runs it by hand.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");
const FILES = [
	"styles.css",
	"feed.js",
	"person-check.js",
	"post-form.js",
	"share.js",
	"favicon.svg",
	"favicon.ico",
	"favicon-48.png",
	"apple-touch-icon.png",
	"icon-192.png",
	"icon-512.png",
	"icon-maskable-512.png",
	"share.png",
];

const lines = FILES.map((file) => {
	const hash = createHash("sha256").update(readFileSync(path.join(root, "public", file))).digest("hex");
	return `\t"/${file}": "${hash.slice(0, 10)}",`;
});
const text = `// Written by scripts/stamp-assets.mjs. Do not edit by hand: run \`npm run stamp\`.
export const ASSET_VERSIONS = {
${lines.join("\n")}
} as const;
`;

const target = path.join(root, "src", "asset-versions.ts");
let current = "";
try {
	current = readFileSync(target, "utf8");
} catch {
	// First run: the file does not exist yet.
}
// Only write when something changed, so the preview is not restarted for nothing.
if (current !== text) {
	writeFileSync(target, text);
	console.log("asset fingerprints updated");
}
