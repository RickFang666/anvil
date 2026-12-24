import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

interface Manifest {
	name: string;
	private?: boolean;
	bin?: Record<string, string>;
	exports: Record<string, { types: string; default: string }>;
	files?: string[];
	publishConfig?: {
		access?: string;
		bin?: Record<string, string>;
		exports?: Record<string, { types: string; default: string }>;
	};
}

const root = process.cwd();

function manifests(): { dir: string; manifest: Manifest }[] {
	return ["packages", "apps"]
		.flatMap((group) =>
			readdirSync(join(root, group), { withFileTypes: true })
				.filter((entry) => entry.isDirectory())
				.map((entry) => join(root, group, entry.name)),
		)
		.map((dir) => ({ dir, manifest: JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest }));
}

/** What the build emits for a source path: `./src/index.ts` becomes `./dist/src/index.js`. */
function built(target: string, extension: string): string {
	return target.replace(/^\.\//, "./dist/").replace(/\.ts$/, extension);
}

describe("packaging", () => {
	const packages = manifests();

	it("publishes every package from its own dist", () => {
		expect(packages.length).toBeGreaterThan(0);
		for (const { manifest } of packages) {
			expect(manifest.private, manifest.name).toBeUndefined();
			expect(manifest.files, manifest.name).toContain("dist");
			expect(manifest.publishConfig?.access, manifest.name).toBe("public");
			for (const [subpath, conditions] of Object.entries(manifest.exports)) {
				// Development imports the sources; a published package imports what the build emits.
				expect(conditions.default, manifest.name).toMatch(/^\.\/src\/.+\.ts$/);
				expect(manifest.publishConfig?.exports?.[subpath], `${manifest.name} ${subpath}`).toEqual({
					types: built(conditions.types, ".d.ts"),
					default: built(conditions.default, ".js"),
				});
			}
		}
	});

	it("points the installed command at built JavaScript", () => {
		const cli = packages.find(({ manifest }) => manifest.bin !== undefined);
		expect(cli?.manifest.bin).toEqual({ anvil: "./bin/anvil.ts" });
		expect(cli?.manifest.publishConfig?.bin).toEqual({ anvil: "./dist/bin/anvil.js" });
	});
});
