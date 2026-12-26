# GitHub repository metadata and settings

A checklist for the repository's About box, features, Discussions, the open issue #1 and the
rename/org decision. Everything here is a settings change or a `gh` command for the maintainer —
nothing in this file is run automatically.

Snapshot on 2026-12-26 (read with `gh repo view RickFang666/anvil`):

| Field | Today | Target |
| --- | --- | --- |
| Name | `RickFang666/anvil` (personal account) | `anvil-agent/anvil` (org) — see §8 |
| Description | "An open-source coding agent that runs on any model: a protocol-translating gateway with pooled accounts, a permissioned agent loop with worktree delegation, MCP and ACP in both directions, and sessions you can resume, fork, search and export." | §1 below (category-first) |
| Homepage | empty | §3 below |
| Topics | acp, agent, ai, cli, coding-agent, gateway, llm, mcp, typescript | §2 below |
| Wiki | **on** (empty) | **off** |
| Discussions | on | on, with categories + pinned welcome post (§5–§6) |
| Social preview | none | `docs/assets/social-preview.png` (§4) |
| Issues | on; #1 open ("Add the client dependencies the rewritten chat surface needs") | #1 answered and closed (§7) |

---

## 1. Description (category-first, English)

GitHub shows the description in search results, on the repository page and in link unfurls. Put
the category first ("open-source control plane for coding agents"), then the concrete things, and
keep it under 350 characters (GitHub's limit).

**Recommended (297 characters):**

> Open-source control plane for coding agents: host Claude Code, Codex, Gemini CLI and OpenCode beside Anvil's own MIT agent — one workspace, checkpoints and undo, permission rules, web/desktop/mobile clients, and a built-in local gateway that pools keys, fails over on 429 and meters every request.

**Shorter alternative (199 characters), for places that truncate:**

> Control plane for coding agents with a built-in local gateway: host Claude Code, Codex, Gemini CLI and OpenCode beside Anvil's own MIT agent; sessions, checkpoints, rules, web/desktop/mobile clients.

Why this order: it says what category the project is in before naming any one module, it names the
agents people search for, and the gateway comes last as one capability ("built-in"), not as the
whole product. Do not use "coding agent that runs on any model" (the old description): it invites
the "another wrapper" reading and hides the control plane.

```bash
gh repo edit RickFang666/anvil --description "Open-source control plane for coding agents: host Claude Code, Codex, Gemini CLI and OpenCode beside Anvil's own MIT agent — one workspace, checkpoints and undo, permission rules, web/desktop/mobile clients, and a built-in local gateway that pools keys, fails over on 429 and meters every request."
```

## 2. Topics

GitHub allows up to 20 topics; lowercase letters, digits and hyphens; 50 characters max. The
recommended set (12) covers the agents people search for, the category, the protocols and the
properties that differentiate Anvil:

```
claude-code  codex-cli  opencode  gemini-cli  llm-gateway  ai-agents
coding-agent  mcp  acp  self-hosted  privacy  typescript
```

Optional extras only if you want more reach (still true of the repo): `agent-orchestration`,
`developer-tools`, `openai-compatible`, `anthropic`, `cli`, `nodejs`. Drop `agent`, `ai`, `gateway`
and `llm` from the current list — they are too broad to rank and `llm-gateway` already says it.

```bash
gh repo edit RickFang666/anvil \
  --add-topic claude-code --add-topic codex-cli --add-topic opencode --add-topic gemini-cli \
  --add-topic llm-gateway --add-topic ai-agents --add-topic coding-agent --add-topic mcp \
  --add-topic acp --add-topic self-hosted --add-topic privacy --add-topic typescript \
  --remove-topic agent --remove-topic ai --remove-topic gateway --remove-topic llm --remove-topic cli
```

## 3. Homepage

There is no separate landing page yet (the roadmap puts a one-page GitHub Pages site at W11). Until
then the homepage field should point at the README so the About box has a link that works:

- **Now:** `https://github.com/RickFang666/anvil#readme` (or the org URL after §8).
- **After W11:** the GitHub Pages URL, once it exists and is checked on a phone.

```bash
gh repo edit RickFang666/anvil --homepage "https://github.com/RickFang666/anvil#readme"
```

Do not point it at an npm page or a placeholder domain; a dead homepage is worse than an empty one.

## 4. Social preview

- File: `docs/assets/social-preview.png` (1280×640, 327 KB — under GitHub's 1 MB limit; the source
  is `docs/assets/social-preview.svg`).
- Steps: **Settings → General → Social preview → Edit → Upload an image…** → choose
  `docs/assets/social-preview.png` → **Set social preview**.
- The image carries the repository URL `github.com/RickFang666/anvil`. If the repository moves to
  the `anvil-agent` org (§8), edit the `<text>` in `docs/assets/social-preview.svg`, re-render it
  (see below) and upload again.
- Re-render after an edit (headless Edge, no dependencies):

  ```bash
  msedge --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
    --window-size=1280,640 --screenshot=docs/assets/social-preview.png \
    "file:///<repo>/docs/assets/social-preview.svg"
  ```

- Verify: open the repository in a private window and check the preview in a link unfurl (Slack,
  X, Discord, or `https://opengraph.githubassets.com/1/<owner>/<repo>`).

## 5. Features to toggle

**Settings → General → Features:**

| Feature | Setting | Why |
| --- | --- | --- |
| Wikis | **off** | The wiki is empty; docs live in `docs/` and Discussions covers questions. An empty wiki reads as abandoned. |
| Issues | on | Bug and feature templates are in `.github/ISSUE_TEMPLATE/`. |
| Discussions | on | Already on. Categories in §6. |
| Projects | off | Not used; keep the tab bar short. |
| Sponsorships | off | No funding setup yet. |
| Preserve this repository | off | Not in an archive program. |

`gh repo edit` has flags for some of these (`--enable-discussions`, `--enable-issues`,
`--enable-wiki=false` on recent `gh`); run `gh repo edit --help` and use the UI for anything the
installed version does not list.

## 6. Discussions categories and the welcome post

**Discussions → Categories** (the ⚙ icon beside the category list; edit the defaults rather than
adding duplicates):

| Category | Format | Who can post | Purpose |
| --- | --- | --- | --- |
| 📣 Announcements | Announcement | Maintainers only | Releases, launch notes, breaking changes. Pin the welcome post here. |
| 🙏 Q&A | Question | Everyone | How do I… / it did not work on my machine. Mark answers so accepted ones surface. |
| 💡 Ideas | Open-ended | Everyone | Feature requests and direction; say what you are trying to do first. |
| 🙌 Show and tell | Open-ended | Everyone | Setups, guides, scripts, screenshots. |
| 💬 General | Open-ended | Everyone | Everything else. |
| Polls | Poll | Everyone | Optional; delete if unused. |

Then:

1. Post `docs/launch/DISCUSSIONS-WELCOME.md` → English block in **Announcements**; post the 中文
   block either as a second Announcement or as the first reply under the English post.
2. Pin the English post (and the Chinese one if posted separately).
3. In `.github/ISSUE_TEMPLATE/config.yml` the "Question" contact link already points at
   `https://github.com/RickFang666/anvil/discussions` — update the URL if the repository moves (§8).

## 7. Issue #1 — handling

Current state: **#1 "Add the client dependencies the rewritten chat surface needs"** (opened
2026-12-26 by the maintainer; asks for `zustand`, `react-markdown` + `remark-gfm`, `highlight.js`
and `@tanstack/react-virtual` as client-only dependencies).

All four are now in `clients/web/package.json` (`zustand ^5.1.1`, `react-markdown ^10.1.0`,
`remark-gfm ^4.0.1`, `highlight.js ^11.13.0`, `@tanstack/react-virtual ^3.15.4`), and no package
under `packages/` depends on them — the constraint in the issue was respected.

Steps:

1. Confirm on the pushed `main` that the five packages are in `clients/web/package.json` and that
   `git grep -n "zustand\|highlight.js\|react-markdown\|react-virtual" -- packages apps` prints
   nothing.
2. Reply on the issue with the commit that added them (the client rewrite commits that land with
   0.2.0) and a one-line note that they stay client-only; e.g. "Done in `<commit>` — all five are
   in `clients/web/package.json`, and nothing under `packages/` or `apps/` imports them."
3. Close it as completed (`gh issue close 1 --repo <owner>/<repo> --reason completed --comment "..."`).
4. Do not delete it: a closed issue with a real answer is a better first impression than an empty
   issue list. If a "feedback" issue is wanted for the launch, open a fresh one titled
   "Launch feedback: what broke when you tried Anvil?" with `feedback` + `needs-triage` labels, and
   pin it for launch week only.

After closing #1, open the eight issues from `docs/launch/GOOD-FIRST-ISSUES.md` with the
`good first issue` label.

## 8. Rename / org: keep the Anvil wordmark, move to the `anvil-agent` org

`ROADMAP-V2.md` §6 records the naming problem: "anvil" is taken by Foundry's local Ethereum node,
Square's Kotlin DI library, npm `anvil`, PyPI `anvil`, and several coding-agent repositories with
the same name. **Option A (recommended, lowest cost):** keep the Anvil wordmark, move the
repository to an `anvil-agent` organization and use a unique slug there; stop chasing "anvil"
search traffic and grow through direct links and content. **Option B** (rename the product
everywhere, ~1 day plus republishing the 32 `@anvil-agent/*` packages) is only worth it if you are
willing to give up the wordmark; the roadmap does not recommend it. Decide within 48 hours of the
0.2.0 push, before launch copy and the social preview are finalized.

### Option A — exact steps

1. **Check the name is free.** On GitHub, open `https://github.com/anvil-agent` in a private window
   (404 = free; a user or org with that name = taken). Also check `gh api orgs/anvil-agent` (404 =
   free). If `anvil-agent` is taken, choose a unique variant (`anvil-agent-dev`, `anvil-agents`,
   `getanvil`) and use it consistently everywhere below. The npm scope `@anvil-agent` is already
   Anvil's, so `anvil-agent` is the natural org name.
2. **Create the organization.** GitHub → **+ → New organization → Free**. Use the Anvil mark as the
   avatar (the amber hammer square from `docs/assets/social-preview.svg`), set the org name
   "Anvil" and a short bio: "Control plane for coding agents with a built-in local gateway."
   Require 2FA for members; there is one member for now.
3. **Transfer the repository.** Repo → **Settings → General → Danger Zone → Transfer ownership →
   Change owner** → `anvil-agent` → type the repository name to confirm. You need admin rights on
   both the repository and the org. GitHub keeps redirects from `RickFang666/anvil` to the new
   location.
4. **Keep the repository name `anvil`** (`github.com/anvil-agent/anvil`) unless the org name had
   to be a variant — the org already makes it unique. If you also rename the repo (Settings →
   General → Repository name), GitHub redirects the old path too.
5. **Re-run the About box on the new URL:** description (§1), topics (§2), homepage
   `https://github.com/anvil-agent/anvil#readme` (§3).
6. **Update the social preview:** change `github.com/RickFang666/anvil` to
   `github.com/anvil-agent/anvil` in `docs/assets/social-preview.svg`, re-render, re-upload (§4).
7. **Update the references in the repository** (one PR; `git grep -l "RickFang666"` lists every
   file — about 80 at the time of writing, mostly package manifests and READMEs):

   - `README.md` and `README.zh-CN.md`: CI badge URL and any `github.com/RickFang666/anvil/...` links.
   - `docs/launch/*.md` (this kit): every URL.
   - `.github/ISSUE_TEMPLATE/config.yml`: the Discussions and security-policy links.
   - `SECURITY.md`, `SECURITY.zh-CN.md`, `CODE_OF_CONDUCT*.md`, `CONTRIBUTING*.md` if they carry a URL.
   - `repository`, `homepage` and `bugs` in every `package.json` (`packages/*/package.json`,
     `apps/*/package.json`, the root), so `npm view @anvil-agent/cli repository.url` shows the new
     home on the next publish.
   - The repository URL in each package's `README.md`, `clients/*/README.md`, `apps/cli/README.md`,
     `docs/RELEASING.md` (its "Organization or user" line and Docker image names —
     `ghcr.io/anvil-agent/anvil`), `Dockerfile` comments and `llms.txt` (the "repository" fact line).
8. **Git remote:** `git remote set-url origin git@github.com:anvil-agent/anvil.git` (or https).
9. **npm trusted publishing:** if OIDC trusted publishing is configured on npmjs.com for
   `@anvil-agent/cli` (or any package), open the package → Settings → Trusted publishing and change
   the repository from `RickFang666/anvil` to `anvil-agent/anvil`. A trusted publisher bound to the
   old repository name will refuse publishes from the new one.
10. **CI and Actions:** push a commit and confirm the `CI` workflow runs under `anvil-agent/anvil`;
    check **Settings → Actions → General** for fork PR approval settings and that Actions are
    enabled on the org.
11. **Discussions and issue links:** open Discussions on the new URL; post the welcome post there
    (§6) rather than relying on the redirect.
12. **Verify (all of these should pass):**

    ```bash
    gh repo view anvil-agent/anvil --json nameWithOwner,description,homepageUrl,repositoryTopics,hasWikiEnabled,hasDiscussionsEnabled
    curl -sI https://github.com/RickFang666/anvil | grep -i "^location"   # old URL redirects
    git grep -n "RickFang666"                                             # only intentional historical links remain
    curl -sI https://github.com/anvil-agent/anvil/actions/workflows/ci.yml/badge.svg | head -1
    npm view @anvil-agent/cli repository.url homepage                     # after the next publish
    ```

### Option B — full rename (not recommended)

Only if the Anvil wordmark is dropped: pick a name that is free on GitHub, npm and PyPI; rename
the org, the repo, the npm scope (32 packages), the CLI binary, the `@anvil-agent/*` imports,
Docker image, docs, the social preview and every launch asset; republish every package. Budget a
day plus a re-release, and expect stale links from the first days. The roadmap recommends against
it at 0 stars.

## 9. One-screen checklist

- [ ] Description replaced with the category-first text (§1)
- [ ] Topics set to the 12 recommended; broad ones removed (§2)
- [ ] Homepage set to the README anchor (§3)
- [ ] `docs/assets/social-preview.png` uploaded as the social preview (§4)
- [ ] Wiki off; Projects off; Issues and Discussions on (§5)
- [ ] Discussions categories created; welcome post published and pinned in EN + 中文 (§6)
- [ ] Issue #1 answered with the commit and closed as completed (§7)
- [ ] Eight `good first issue`s opened from `GOOD-FIRST-ISSUES.md`, labels created (§7)
- [ ] Org `anvil-agent` created, repo transferred, references and social preview updated, npm
      trusted publisher and remote checked (§8)
- [ ] About box, unfurl and CI badge re-checked on the final URL
