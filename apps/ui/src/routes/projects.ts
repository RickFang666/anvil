/**
 * The projects the UI knows and the workspace it is pointed at right now. A project is one directory
 * with a name, remembered in `<home>/.anvil/projects.json`; opening or selecting one moves the whole
 * server (its workspace, session directory and runs) onto that directory, unless a run is still at
 * work, in which case the switch is refused until the run stops.
 */

import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, dirname, join, resolve } from "node:path";
import { createWorkspace } from "@anvil-agent/tools";
import { runCommand } from "@anvil-agent/worktrees";
import { decodeId, HttpError, json, readJson } from "../http.ts";
import { RunRegistry } from "../registry.ts";
import type { ApiContext } from "./context.ts";

/** One project as the registry file keeps it. `path` is absolute. */
export interface ProjectRecord {
	id: string;
	name: string;
	path: string;
	lastOpenedAt: number;
}

/** One project as a client sees it: whether it is the workspace the server is pointed at right now. */
export interface ProjectView {
	id: string;
	name: string;
	path: string;
	lastOpenedAt: number;
	isCurrent: boolean;
}

/** What `GET /api/projects` answers. */
export interface ProjectsView {
	current: ProjectView;
	projects: ProjectView[];
}

/** What opening or selecting a project answers: the project now active, and the whole list. */
export interface ProjectSelection {
	project: ProjectView;
	projects: ProjectView[];
}

/** What `DELETE /api/projects/:id` answers. */
export interface ProjectRemoval {
	ok: true;
	projects: ProjectView[];
}

/** The shape of `<home>/.anvil/projects.json`. */
export interface ProjectsFile {
	projects: ProjectRecord[];
	current?: string;
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The stable id of a project: a short hash of its absolute path. */
export function projectId(path: string): string {
	const resolved = resolve(path);
	const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
	return createHash("sha1").update(key).digest("hex").slice(0, 12);
}

/** Where a home directory keeps its project registry. */
export function projectsFileFor(home: string): string {
	return join(home, ".anvil", "projects.json");
}

/** Replaces a file in one step: a temp file beside it is written first, then renamed over it. */
export async function writeFileAtomic(file: string, content: string): Promise<void> {
	await mkdir(dirname(file), { recursive: true });
	const temp = `${file}.tmp-${randomBytes(6).toString("hex")}`;
	try {
		await writeFile(temp, content, "utf8");
		await rename(temp, file);
	} catch (error) {
		await rm(temp, { force: true }).catch(() => {});
		throw error;
	}
}

function viewOf(record: ProjectRecord, current: boolean): ProjectView {
	return {
		id: record.id,
		name: record.name,
		path: record.path,
		lastOpenedAt: record.lastOpenedAt,
		isCurrent: current,
	};
}

/**
 * The registry file: a list of projects and which one was active last. With `persist` false it keeps
 * the same state in memory only, so a UI started without a home never writes to a real home folder.
 */
export class ProjectStore {
	readonly file: string;
	readonly #persist: boolean;
	readonly #logger: ((message: string) => void) | undefined;
	readonly #projects = new Map<string, ProjectRecord>();
	#current: string | undefined;

	constructor(file: string, persist: boolean, logger?: (message: string) => void) {
		this.file = file;
		this.#persist = persist;
		this.#logger = logger;
	}

	async load(): Promise<void> {
		if (!this.#persist) return;
		let text: string;
		try {
			text = await readFile(this.file, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
			this.#logger?.(`projects: cannot read ${this.file}: ${messageOf(error)}`);
			return;
		}
		try {
			const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
			const parsed: unknown = JSON.parse(body);
			if (!isRecord(parsed) || !Array.isArray(parsed.projects)) return;
			for (const entry of parsed.projects) {
				if (!isRecord(entry)) continue;
				const { id, name, path, lastOpenedAt } = entry;
				if (typeof id !== "string" || id.length === 0 || typeof path !== "string" || path.length === 0) continue;
				const record: ProjectRecord = {
					id,
					name: typeof name === "string" && name.length > 0 ? name : basename(path),
					path,
					lastOpenedAt: typeof lastOpenedAt === "number" && Number.isFinite(lastOpenedAt) ? lastOpenedAt : 0,
				};
				this.#projects.set(record.id, record);
			}
			if (typeof parsed.current === "string" && this.#projects.has(parsed.current)) this.#current = parsed.current;
		} catch (error) {
			this.#logger?.(`projects: ${this.file} is not valid JSON: ${messageOf(error)}`);
		}
	}

	/** The registered projects, oldest id first; callers that show them sort by `lastOpenedAt`. */
	list(): ProjectRecord[] {
		return [...this.#projects.values()];
	}

	current(): ProjectRecord | undefined {
		return this.#current === undefined ? undefined : this.#projects.get(this.#current);
	}

	get(id: string): ProjectRecord | undefined {
		return this.#projects.get(id);
	}

	/** Adds a project, or refreshes the one at the same path, and makes it current. */
	async touchCurrent(path: string, at = Date.now()): Promise<ProjectRecord> {
		const resolved = resolve(path);
		const id = projectId(resolved);
		const record: ProjectRecord = {
			id,
			name: basename(resolved) || resolved,
			path: resolved,
			lastOpenedAt: at,
		};
		this.#projects.set(id, record);
		this.#current = id;
		await this.#save();
		return record;
	}

	async remove(id: string): Promise<boolean> {
		if (!this.#projects.delete(id)) return false;
		if (this.#current === id) this.#current = undefined;
		await this.#save();
		return true;
	}

	async #save(): Promise<void> {
		if (!this.#persist) return;
		const data: ProjectsFile = {
			projects: [...this.#projects.values()],
			...(this.#current === undefined ? {} : { current: this.#current }),
		};
		try {
			await writeFileAtomic(this.file, `${JSON.stringify(data, null, 2)}\n`);
		} catch (error) {
			this.#logger?.(`projects: cannot write ${this.file}: ${messageOf(error)}`);
		}
	}
}

export interface ProjectsOptions {
	/** The home directory whose `.anvil/projects.json` remembers the projects. */
	home: string;
	/** False keeps the registry in memory only. */
	persist: boolean;
	/** True when the server was started with an explicit `run.sessionDir`: switching keeps that directory. */
	fixedSessionDir: boolean;
	hooks?: {
		/** Runs after the active workspace moved, so the server can move its in-process gateway along. */
		switched?: (cwd: string) => Promise<void>;
	};
}

/**
 * The active project of a running UI: the registry, the switch that moves `ctx` onto another
 * directory, and the routes that list, open, select and remove projects.
 */
export class Projects {
	readonly store: ProjectStore;
	readonly #ctx: ApiContext;
	readonly #fixedSessionDir: boolean;
	readonly #hooks: ProjectsOptions["hooks"];

	constructor(ctx: ApiContext, options: ProjectsOptions) {
		this.#ctx = ctx;
		this.store = new ProjectStore(projectsFileFor(options.home), options.persist, ctx.logger);
		this.#fixedSessionDir = options.fixedSessionDir;
		this.#hooks = options.hooks;
	}

	/** Reads the registry, registers the directory the server started in, and makes it current. */
	async init(initialCwd: string): Promise<void> {
		await this.store.load();
		await this.store.touchCurrent(resolve(initialCwd));
	}

	currentView(): ProjectView {
		const current = this.store.current();
		if (current !== undefined) return viewOf(current, true);
		const path = this.#ctx.cwd;
		return { id: projectId(path), name: basename(path) || path, path, lastOpenedAt: 0, isCurrent: true };
	}

	listViews(): ProjectView[] {
		const currentId = this.store.current()?.id;
		return this.store
			.list()
			.map((record) => viewOf(record, record.id === currentId))
			.sort((left, right) => right.lastOpenedAt - left.lastOpenedAt || left.name.localeCompare(right.name));
	}

	view(): ProjectsView {
		return { current: this.currentView(), projects: this.listViews() };
	}

	/** Registers the directory and switches the workspace to it. A relative path resolves against the current one. */
	async open(requested: string): Promise<ProjectSelection> {
		const path = resolve(this.#ctx.cwd, requested);
		let info;
		try {
			info = await stat(path);
		} catch {
			throw new HttpError(400, `${requested} is not an existing directory`);
		}
		if (!info.isDirectory()) throw new HttpError(400, `${requested} is not a directory`);
		await this.#activate(path);
		const record = await this.store.touchCurrent(path);
		return { project: viewOf(record, true), projects: this.listViews() };
	}

	/**
	 * Makes a new directory under an existing parent folder, initializes a git repository in it when
	 * asked (the default), and opens it as the active project. A name that is a path or already taken
	 * is refused, so a typo never lands a project somewhere unexpected.
	 */
	async create(request: { parent: string; name: string; git?: boolean }): Promise<ProjectSelection & { gitInitialized: boolean }> {
		const name = request.name.trim();
		if (name === "") throw new HttpError(400, "a project name is required");
		if (name === "." || name === ".." || /[\\/]/.test(name)) {
			throw new HttpError(400, `invalid project name "${name}": use a single folder name, not a path`);
		}
		const parentText = request.parent.trim();
		if (parentText === "") throw new HttpError(400, "a parent folder is required");
		const parent = resolve(this.#ctx.cwd, parentText);
		const parentInfo = await stat(parent).catch(() => undefined);
		if (parentInfo === undefined || !parentInfo.isDirectory()) {
			throw new HttpError(400, `parent folder does not exist: ${parent}`);
		}
		const target = join(parent, name);
		const existing = await stat(target).catch(() => undefined);
		if (existing !== undefined) throw new HttpError(409, `${target} already exists; open it instead`);
		await mkdir(target);
		let gitInitialized = false;
		if (request.git !== false) {
			const result = await runCommand("git", ["init", "-q"], { cwd: target }).catch(() => undefined);
			gitInitialized = result?.code === 0;
		}
		await this.#activate(target);
		const record = await this.store.touchCurrent(target);
		return { project: viewOf(record, true), projects: this.listViews(), gitInitialized };
	}

	/** Switches the workspace to a project already in the registry. */
	async select(id: string): Promise<ProjectSelection> {
		const record = this.store.get(id);
		if (record === undefined) throw new HttpError(404, `no project ${id}`);
		const info = await stat(record.path).catch(() => undefined);
		if (info === undefined || !info.isDirectory()) {
			throw new HttpError(400, `project directory no longer exists: ${record.path}`);
		}
		await this.#activate(record.path);
		const updated = await this.store.touchCurrent(record.path);
		return { project: viewOf(updated, true), projects: this.listViews() };
	}

	/** Forgets a project that is not the active one. */
	async remove(id: string): Promise<ProjectRemoval> {
		const record = this.store.get(id);
		if (record === undefined) throw new HttpError(404, `no project ${id}`);
		if (this.store.current()?.id === id) throw new HttpError(400, "cannot remove the current project");
		await this.store.remove(id);
		return { ok: true, projects: this.listViews() };
	}

	async #activate(path: string): Promise<void> {
		const ctx = this.#ctx;
		if (ctx.registry.list().some((run) => run.status === "running")) {
			throw new HttpError(409, "a run is still active; stop it before switching projects");
		}
		ctx.cwd = path;
		if (!this.#fixedSessionDir) {
			ctx.sessionDir = join(path, ".anvil", "sessions");
			delete ctx.run.sessionDir;
		}
		ctx.workspace = createWorkspace(path);
		ctx.run.cwd = path;
		ctx.sessionApprovals.clear();
		// Runs of the old project are not this project's history: a fresh registry holds the new ones.
		const previous = ctx.registry;
		ctx.registry = new RunRegistry({ historyDir: () => ctx.sessionDir });
		previous.close();
		try {
			await this.#hooks?.switched?.(path);
		} catch (error) {
			ctx.logger?.(`switching project: ${messageOf(error)}`);
		}
	}
}

export async function handleProjects(ctx: ApiContext, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
	const projects = ctx.projects;
	if (projects === undefined) return false;
	const path = url.pathname;

	if (path === "/api/projects") {
		if (req.method === "GET") {
			json(res, 200, projects.view());
			return true;
		}
		if (req.method === "POST") {
			const body = await readJson(req);
			const target = body.path;
			if (typeof target !== "string" || target.trim().length === 0) throw new HttpError(400, "path is required");
			json(res, 200, await projects.open(target));
			return true;
		}
		return false;
	}

	if (path === "/api/projects/create" && req.method === "POST") {
		const body = await readJson(req);
		const parent = body.parent;
		const name = body.name;
		if (typeof parent !== "string") throw new HttpError(400, "parent must be a folder path");
		if (typeof name !== "string" || name.trim().length === 0) throw new HttpError(400, "a project name is required");
		const git = body.git;
		if (git !== undefined && typeof git !== "boolean") throw new HttpError(400, "git must be true or false");
		json(res, 200, await projects.create({ parent, name, ...(git === undefined ? {} : { git }) }));
		return true;
	}

	if (path === "/api/projects/select" && req.method === "POST") {
		const body = await readJson(req);
		const id = body.id;
		if (typeof id !== "string" || id.length === 0) throw new HttpError(400, "id is required");
		json(res, 200, await projects.select(id));
		return true;
	}

	const match = /^\/api\/projects\/([^/]+)$/.exec(path);
	if (match !== null && req.method === "DELETE") {
		const id = decodeId(match[1] ?? "");
		json(res, 200, await projects.remove(id));
		return true;
	}
	return false;
}
