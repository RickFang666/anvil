/**
 * A unified patch, as a client shows it: one entry per file, with the lines of every hunk and the
 * numbers they carry on each side.
 */

export interface PatchLine {
	kind: "context" | "add" | "del" | "hunk" | "meta";
	text: string;
	oldLine?: number;
	newLine?: number;
}

export interface PatchFile {
	path: string;
	lines: PatchLine[];
	added: number;
	removed: number;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

function fileName(header: string): string {
	const name = header.replace(/\t.*$/, "").trim();
	return name === "/dev/null" ? "" : name.replace(/^[ab]\//, "");
}

/** Reads a unified patch. Text that belongs to no file is dropped. */
export function parsePatch(patch: string): PatchFile[] {
	const files: PatchFile[] = [];
	let file: PatchFile | undefined;
	let oldLine = 0;
	let newLine = 0;
	const open = (path: string): PatchFile => {
		const next: PatchFile = { path, lines: [], added: 0, removed: 0 };
		files.push(next);
		return next;
	};

	for (const raw of patch.split("\n")) {
		if (raw.startsWith("--- ")) {
			file = open(fileName(raw.slice(4)));
			continue;
		}
		if (raw.startsWith("+++ ")) {
			const path = fileName(raw.slice(4));
			if (file === undefined || file.lines.length > 0) file = open(path);
			else file.path = path === "" ? file.path : path;
			continue;
		}
		if (raw.startsWith("diff --git ") || raw.startsWith("index ")) continue;
		const hunk = HUNK.exec(raw);
		if (hunk !== null) {
			file ??= open("");
			oldLine = Number(hunk[1]);
			newLine = Number(hunk[2]);
			file.lines.push({ kind: "hunk", text: raw });
			continue;
		}
		if (file === undefined || file.lines.length === 0) continue;
		if (raw.startsWith("+")) {
			file.lines.push({ kind: "add", text: raw.slice(1), newLine: newLine++ });
			file.added++;
			continue;
		}
		if (raw.startsWith("-")) {
			file.lines.push({ kind: "del", text: raw.slice(1), oldLine: oldLine++ });
			file.removed++;
			continue;
		}
		if (raw.startsWith("\\")) {
			file.lines.push({ kind: "meta", text: raw });
			continue;
		}
		if (raw === "") continue;
		file.lines.push({
			kind: "context",
			text: raw.startsWith(" ") ? raw.slice(1) : raw,
			oldLine: oldLine++,
			newLine: newLine++,
		});
	}
	return files;
}
