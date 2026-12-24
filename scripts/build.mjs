/**
 * Builds every workspace package into its own `dist`: JavaScript and type declarations for the
 * sources under `src` and `bin`, plus whatever non-TypeScript file a package ships beside them.
 * Development keeps importing `src`; a published package imports `dist`, which `publishConfig`
 * points at. Each package is checked against the declarations of the packages it depends on, so
 * the build order follows the workspace dependencies.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const parsed = ts.getParsedCommandLineOfConfigFile(join(root, "tsconfig.base.json"), {}, {
	...ts.sys,
	onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
		throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
	},
});
if (parsed === undefined) throw new Error("tsconfig.base.json could not be read");
const base = parsed.options;

function walk(dir) {
	if (!existsSync(dir)) return [];
	const files = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) files.push(...walk(path));
		else files.push(path);
	}
	return files;
}

function readPackages() {
	return ["packages", "apps"]
		.flatMap((group) =>
			readdirSync(join(root, group), { withFileTypes: true })
				.filter((entry) => entry.isDirectory())
				.map((entry) => join(root, group, entry.name)),
		)
		.filter((dir) => existsSync(join(dir, "package.json")))
		.map((dir) => ({ dir, manifest: JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) }));
}

/** The declaration file each specifier of a built package resolves to. */
function declarationsOf({ dir, manifest }) {
	const entries = {};
	for (const [subpath, conditions] of Object.entries(manifest.exports)) {
		const declaration = join(dir, "dist", conditions.types.slice(2).replace(/\.ts$/, ".d.ts"));
		entries[subpath === "." ? manifest.name : `${manifest.name}/${subpath.slice(2)}`] = [declaration];
	}
	return entries;
}

/** Dependencies first, so every package is checked against declarations that already exist. */
function buildOrder(packages) {
	const byName = new Map(packages.map((pkg) => [pkg.manifest.name, pkg]));
	const ordered = [];
	const done = new Set();
	const visiting = new Set();
	const visit = (pkg) => {
		if (done.has(pkg.manifest.name)) return;
		if (visiting.has(pkg.manifest.name)) throw new Error(`workspace dependency cycle at ${pkg.manifest.name}`);
		visiting.add(pkg.manifest.name);
		for (const dependency of Object.keys(pkg.manifest.dependencies ?? {})) {
			const next = byName.get(dependency);
			if (next !== undefined) visit(next);
		}
		visiting.delete(pkg.manifest.name);
		done.add(pkg.manifest.name);
		ordered.push(pkg);
	};
	for (const pkg of packages) visit(pkg);
	return ordered;
}

const packages = readPackages();
const paths = {};
for (const pkg of packages) Object.assign(paths, declarationsOf(pkg));

for (const pkg of buildOrder(packages)) {
	const outDir = join(pkg.dir, "dist");
	const own = [...walk(join(pkg.dir, "src")), ...walk(join(pkg.dir, "bin"))];
	const sources = own.filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"));
	rmSync(outDir, { recursive: true, force: true });

	const program = ts.createProgram(sources, {
		...base,
		baseUrl: root,
		paths,
		typeRoots: [join(root, "node_modules", "@types")],
		rootDir: pkg.dir,
		outDir,
		noEmit: false,
		declarationMap: false,
		sourceMap: false,
		inlineSources: false,
	});
	const emitted = program.emit();
	const diagnostics = [...ts.getPreEmitDiagnostics(program), ...emitted.diagnostics];
	if (diagnostics.length > 0) {
		process.stderr.write(
			ts.formatDiagnostics(diagnostics, {
				getCanonicalFileName: (file) => file,
				getCurrentDirectory: () => root,
				getNewLine: () => "\n",
			}),
		);
		process.exit(1);
	}

	// A file the sources need at runtime but the compiler does not emit travels with them.
	for (const file of own.filter((entry) => !entry.endsWith(".ts"))) {
		const target = join(outDir, relative(pkg.dir, file));
		mkdirSync(dirname(target), { recursive: true });
		copyFileSync(file, target);
	}

	// Declaration emit keeps the `.ts` specifiers the sources use, and a package ships `.d.ts`.
	for (const file of walk(outDir).filter((entry) => entry.endsWith(".d.ts"))) {
		const text = readFileSync(file, "utf8");
		const rewritten = text.replace(/(["'])(\.{1,2}\/[^"']+)\.ts\1/g, "$1$2.js$1");
		if (rewritten !== text) writeFileSync(file, rewritten);
	}

	process.stdout.write(`built ${pkg.manifest.name}\n`);
}
