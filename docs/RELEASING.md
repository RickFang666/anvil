# Releasing Anvil

One release of Anvil is: the 33 public workspace packages on npm at the same version, a GitHub
Release for the tag with assets and notes from `CHANGELOG.md`, and the Docker image built from the
tag. This page is the maintainer's checklist and the one-time npm setup that lets the publish
workflow run without a stored token.

## Versioning

- One version for the whole workspace. Bump the `"version"` of the root `package.json`, every
  `packages/*/package.json`, `apps/*/package.json`, `clients/web/package.json` and
  `clients/mobile/package.json` together; the tag is `v<version>`.
- `apps/cli/bin/anvil.ts` carries the version the CLI prints (`VERSION`); it must equal the manifests.
- `pnpm-lock.yaml` records workspace dependencies as links, not versions, so a version bump alone
  does not change it. Run `pnpm install --offline` after adding or removing a dependency (it records
  the new link) and commit the lockfile with the change.
- `clients/web` (`@anvil-agent/web-client`), `clients/mobile` (`@anvil-agent/mobile`) and the root
  `anvil` are private and are never published.
- Versions are plain semver without a leading `v` in manifests, and `v` in the git tag.

## One-time setup: npm trusted publishing (OIDC)

`publish.yml` publishes with npm's OIDC trusted publishing: GitHub mints a short-lived identity token
for the workflow run (`id-token: write`), npm exchanges it for a publish token scoped to the package,
and the provenance attestation is signed through Sigstore. There is no `NPM_TOKEN` secret to store or
rotate, and nothing breaks when npm retires bypass-2FA granular tokens in January 2027.

Each package needs its own trusted-publisher entry, once:

1. Open the package on npmjs.com → **Settings** → **Trusted publishing** → **GitHub Actions**.
2. Fill in:
   - **Organization or user**: the GitHub owner that hosts the repository (currently `RickFang666`;
     after the move to the `anvil-agent` org, `anvil-agent`).
   - **Repository**: the repository name (`anvil`).
   - **Workflow filename**: `publish.yml` (exactly, with the extension; it must match
     `.github/workflows/publish.yml`).
   - **Environment**: leave empty.
3. Save. Repeat for all 33 public packages: the 31 under `packages/*` and the two under `apps/*`
   (`@anvil-agent/cli`, `@anvil-agent/ui`).

Notes:

- **A package must exist on npm before it can have a trusted publisher.** 32 of the 33 packages are
  already at 0.1.1. `@anvil-agent/client-api` is new in 0.2.0: publish it once by hand from the
  packed tarball (`pnpm --filter @anvil-agent/client-api pack --pack-destination .tmp-pack` then
  `npm publish .tmp-pack/anvil-agent-client-api-0.2.0.tgz --access public` with a granular token and
  2FA), then add its trusted publisher as above. Until that is done, `publish.yml` will fail on that
  one package.
- **The trusted publisher names the repository owner.** If the repository moves to another org or is
  renamed, update the owner/repository on every package's trusted-publisher entry before tagging the
  next release. A moved repository with stale entries fails with a 404/401 from the registry.
- **The workflow file name is part of the trust.** Renaming `publish.yml` or publishing from another
  workflow requires updating the entry on npm.
- The npm CLI used in CI is the one bundled with Node 24 (npm 11.5.1 or newer, the first with OIDC
  trusted publishing); `pnpm` 12.21.0 (pinned in `packageManager`) speaks the same OIDC flow and
  rewrites `workspace:*` and `publishConfig` while publishing.
- Newer npm CLIs also ship an `npm trust` command for managing trusted publishers from a terminal
  (`npm trust --help`); the npmjs.com page above is the source of truth for the fields.

## Release checklist

Run from a clean checkout of `main` with `pnpm install` done.

### 1. Prepare the version

1. Complete the release's section in `CHANGELOG.md` as `## [<version>] - <YYYY-MM-DD>` (the 0.2.0
   section is already written; leave an empty `## [Unreleased]` above it) and add its compare link
   at the bottom.
2. Bump the version in every manifest listed under [Versioning](#versioning), and set `VERSION` in
   `apps/cli/bin/anvil.ts` to the same version.
3. If dependencies changed, run `pnpm install --offline` and commit `pnpm-lock.yaml`.

### 2. Verify

```bash
pnpm install --frozen-lockfile --filter "!@anvil-agent/mobile"
pnpm typecheck
pnpm -C clients/mobile typecheck
pnpm test
pnpm build
node scripts/smoke-installed.mjs   # packs packages/* and apps/*, npm-installs the tarballs, runs `anvil demo --ui --port 0`, checks /app/ and /api/state
node bench/overhead.mjs            # fails when a protocol's added p50 is over 50 ms
```

`pnpm smoke` is the same as `node scripts/smoke-installed.mjs`. CI runs the build, the installed-CLI
smoke and the overhead budget on every push, so a green `main` is the baseline.

Optional, if Docker is available: build and try both entry points (see [Docker](#docker-image)).

### 3. Commit and tag

```bash
git add -A
git commit -m "Release v<version>"
git push origin main
git tag -a v<version> -m "v<version>"
git push origin v<version>
```

Pushing the tag starts `.github/workflows/publish.yml`. It checks that the tag equals the version in
every workspace manifest, installs, builds, runs the installed-CLI smoke, then publishes with:

```bash
pnpm -r --filter "./packages/*" --filter "./apps/*" --sort --workspace-concurrency=1 \
  publish --provenance --access public --no-git-checks --publish-wait-timeout 60000
```

`--sort` with one worker publishes strictly in dependency order (topological): `protocol`, `llm`,
`gateway`, `server` before `ui`, and `cli` last; `client-api` has no workspace dependencies and goes
out early. `pnpm publish` packs each package from its `dist`, rewrites `workspace:*` to the release
version and applies `publishConfig` (so installed packages import `dist`, and `@anvil-agent/ui`
ships `client/` beside `dist/`). `--publish-wait-timeout` waits for each package to be visible in
the registry before its dependents are published. Private packages are excluded by the filters.

Watch the run under **Actions → Publish**. If a package fails midway, fix the cause and re-run the
workflow (or push the tag again after deleting it); packages already published at that version are
skipped and the rest continue.

### 4. Verify on npm

```bash
npm view @anvil-agent/cli version
npm view @anvil-agent/ui version
npm view @anvil-agent/client-api version
```

And on a clean machine or a fresh container with no checkout:

```bash
npx -y @anvil-agent/cli@<version> demo --ui        # http://127.0.0.1:8788/app/ shows the client
npm install -g @anvil-agent/cli@<version> && anvil demo --ui
```

If `/app/` serves the built-in fallback page instead of the client, `@anvil-agent/ui` was packed
without `client/`: check that `pnpm build` ran before `pnpm publish` and that `apps/ui/client/index.html`
exists.

### 5. GitHub Release

Create the release from the tag (`gh release create v<version> --title v<version> --notes-file ...`),
paste the `CHANGELOG.md` section for the version as the body, and attach assets:

- the packed npm tarballs, so a release page holds exactly what was published:

  ```bash
  pnpm -r --filter "./packages/*" --filter "./apps/*" pack --pack-destination .tmp-pack
  tar -czf anvil-agent-<version>-packages.tar.gz -C .tmp-pack .
  ```

- the benchmark output of this release (`node bench/overhead.mjs > bench-overhead.txt`), so the
  p50/p95 numbers quoted in the release notes can be checked.

Publishing the Docker image is manual (the publish workflow does not need Docker):

```bash
docker build -t ghcr.io/<org>/anvil:<version> -t ghcr.io/<org>/anvil:latest .
docker push ghcr.io/<org>/anvil:<version>
docker push ghcr.io/<org>/anvil:latest
```

### 6. After

- Confirm `CHANGELOG.md` has an `Unreleased` section again for the next change.
- Update the README install lines only after the version is on npm and the clean-machine check in
  step 4 passed.

## Docker image

The `Dockerfile` builds the workspace, packs the publishable packages, installs those tarballs with
npm into a production-only `/app`, and runs as the unprivileged `node` user with `/data` as the
working directory (mount a volume there to keep `.anvil/gateway.json`, the usage ledger and the token
file). Ports 8787 (gateway) and 8788 (UI) are exposed; the entrypoint runs the published CLI.

```bash
# gateway on 8787: accounts come from /data/.anvil/gateway.json, or the default mock accounts
docker run --rm -p 8787:8787 -v anvil-data:/data ghcr.io/<org>/anvil:<version> \
  gateway --host 0.0.0.0 --upstream https://api.anthropic.com

# zero-key demo with the client on 8788
docker run --rm -p 8788:8788 ghcr.io/<org>/anvil:<version> \
  demo --ui --host 0.0.0.0 --port 8788
```

`anvil ui` and `anvil demo --ui` refuse a non-loopback `--host` without a `--token`; inside a
container every published port is non-loopback. When no `--token` is given, the image's entrypoint
generates one for the run and prints the URL to open (`http://localhost:8788/app/?token=<token>`);
pass `--token <secret>` to choose your own. The client files under `/app/` load without a token; the
API under `/api/` wants it as `Authorization: Bearer <token>` or `?token=<token>`.

## Manual publish (fallback)

If OIDC trusted publishing is unavailable (a new package, a moved repository, an npm incident),
publish the packed tarballs by hand with a granular token in dependency order:

```bash
pnpm build
pnpm -r --filter "./packages/*" --filter "./apps/*" --sort --workspace-concurrency=1 \
  pack --pack-destination .tmp-pack
# then, for each tarball in .tmp-pack in the order printed by:
#   pnpm -r --filter "./packages/*" --filter "./apps/*" --sort exec -- node -p "require('./package.json').name"
npm publish .tmp-pack/anvil-agent-<name>-<version>.tgz --access public --provenance
```

Publishing from a laptop cannot produce GitHub Actions provenance (`--provenance` needs the OIDC
token of a supported CI); drop `--provenance` for a manual publish, or run the same command inside
`publish.yml` through **Re-run jobs**.

## Desktop installer

The desktop client (`clients/desktop`) is a Tauri 2 window around `anvil ui`. Its installer carries
everything it needs — the packed CLI and a Node runtime — so a person installs it and opens it with
no Node, npm or terminal on the machine.

What gets bundled, generated and never committed (`clients/desktop/src-tauri/resources/` is
gitignored):

- `resources/cli/` — the same packed tarballs the Docker image and the installed-CLI smoke use
  (`pnpm -r --filter './packages/*' --filter './apps/*' pack`, then `npm install --omit=dev` into a
  clean tree), plus `anvil.cmd` (Windows) and `anvil` (macOS/Linux) wrappers that run
  `node_modules/@anvil-agent/cli/dist/bin/anvil.js` with the bundled Node, never the system's.
- `resources/node/` — the official Node v22.17.0 runtime (`node.exe` on Windows, `bin/node`
  elsewhere), downloaded from nodejs.org and checked against `SHASUMS256.txt`. When the download
  fails (offline), the local `node` running the script (it must be >= 22.17) is copied in its place
  and the script says so.

Steps (Windows, from the repository root after `pnpm install` and `pnpm build`):

```bash
node scripts/desktop-bundle.mjs                 # pack the CLI, install it, fetch Node (~50 s the first time)
node scripts/desktop-bundle.mjs --skip-node     # reuse the Node runtime already in resources/node
cd clients/desktop/src-tauri && pnpm dlx @tauri-apps/cli@2 build
```

`scripts/desktop-bundle.mjs` is idempotent: it reinstalls the CLI tree only when the packed tarballs
or the wrappers changed, and leaves an existing Node runtime alone (no network on a re-run).
`--skip-cli` keeps the CLI tree as it is; `--force-node` fetches the runtime again.

The Tauri build compiles the release binary, copies `bundle.resources` beside it, and runs NSIS
(downloaded on first use), writing the installer to:

```
clients/desktop/src-tauri/target/release/bundle/nsis/Anvil_<version>_x64-setup.exe
```

The NSIS installer installs per user (`%LOCALAPPDATA%\Anvil`) with `anvil-desktop.exe` beside
`resources\cli` and `resources\node`. Cargo's `target/<profile>` gets the same layout from
`tauri-build`, so a debug `cargo run` also starts the bundled CLI; a debug `cargo build` without
`resources/` keeps working and falls back to `anvil` on PATH, while a release build without the
bundle fails in `build.rs` with a pointer to the script.

At start the app looks for the server it remembers, else a local one at `http://127.0.0.1:8788`;
when nothing answers it starts `resources/cli/anvil.cmd ui --cwd <home> --port 8788` itself and
stops it (with the Node process under it) when the window closes. `ANVIL_CLI` overrides the command
it runs; `anvil` on PATH is the last fallback.

Still to do before the installer is a public download:

- **Code signing on Windows** (Authenticode certificate; SmartScreen otherwise warns about an
  unknown publisher) and **signing and notarization on macOS** — no certificate is configured yet.
- **macOS and Linux installers**: `tauri.macos.conf.json` and `tauri.linux.conf.json` map the
  resources to `Contents/Resources/cli` and `/usr/lib/<app>/cli`, and `main.rs` looks there, but
  neither has been built or tested; `scripts/desktop-bundle.mjs` fetches the matching Node archive
  for those platforms.
- **Auto-update**: no Tauri updater plugin or signing keys yet; a new version is a manual download.
- **Release attachment**: no workflow uploads the installer to the GitHub Release yet (step 5).

