import { ASSET_VERSIONS } from "./asset-versions";

export type AssetPath = keyof typeof ASSET_VERSIONS;

/**
 * The address of a file in public/, with a fingerprint of its contents on the
 * end. A changed file gets a new address, so browsers and link-preview
 * services never keep showing the old one.
 */
export function asset(path: AssetPath): string {
	return `${path}?v=${ASSET_VERSIONS[path]}`;
}
