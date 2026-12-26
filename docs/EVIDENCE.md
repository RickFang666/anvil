# Evidence

Four claims Anvil makes, and how to reproduce each one yourself. Every proof says whether it runs offline
(no key, no network) or needs your own real API key. Outputs marked *observed* were captured on 2026-12-26
on Windows 11 with Node v22.17.0; your session ids, timestamps, absolute paths and millisecond numbers
will differ.

Commands are written `anvil ...`. From a clone, run `pnpm install` once and use `pnpm anvil ...` instead.
Proofs 1b, 2a, 3 and 4 use files that live in the repository (`scripts/mock-upstream.mjs`,
`fixtures/fake-acp-agent.mjs`, `bench/overhead.mjs`) and are run from a clone; the npm package ships only
the CLI's `dist`.

| Proof | Offline? | Needs |
| --- | --- | --- |
| 1a `anvil demo` | yes | nothing |
| 1b mock upstream + gateway + run | yes | a clone |
| 1c two real keys | no | two API keys; Claude Code for the routed half |
| 2a fake ACP agent + deny rule | yes | a clone |
| 2b real agent + deny rule | no | an installed ACP agent and its own sign-in |
| 3 `anvil diff` / `anvil undo` | yes | a clone (after 1b) |
| 4 gateway overhead | yes | a clone |

## 1. Dual-account 429 failover and the priced ledger

**Claim:** two accounts that serve the same model are a pool; a `429` from the first moves the request to the
second; every attempt lands in a ledger that `anvil usage` prices per account and model.

### 1a. Offline, no key: `anvil demo`

```bash
anvil demo
# or the same turn in the browser, gateway console included:
npx -y @anvil-agent/cli demo --ui
```

Observed output of `anvil demo`:

```text
[demo] no key and no configuration: a scripted upstream stands in for a provider
[demo] gateway http://127.0.0.1:62764, workspace C:\Users\...\Temp\anvil-demo-VfdxwF
[demo] pooled accounts: acct-a (answers HTTP 429 once) and acct-b (takes the failover)
[demo] account acct-a answered 429; failed over to acct-b
[demo] tool: write
[demo] tool: read
Created hello.ts and read it back.
[demo] session e8b13a98-... -> C:\Users\...\Temp\anvil-demo-VfdxwF\.anvil\sessions\e8b13a98-....jsonl
[demo] tokens: 90 (in 30, out 60)
[demo] ledger: acct-a: 1 failure; acct-b: 3 requests, 90 tokens
[demo] the workspace stays at C:\Users\...\Temp\anvil-demo-VfdxwF; delete it when you are done
[demo] next: anvil gateway --upstream <a provider's base url>, then anvil chat or anvil ui
```

With `--ui` the same gateway and workspace stay up behind the client at `http://127.0.0.1:8788/app/`: the
gateway console's **Usage** tab shows `acct-a`'s failed attempt and `acct-b`'s three requests, and
**Routing** shows `acct-a` cooling.

### 1b. Offline, from a clone: mock upstream + gateway + run + `anvil usage`

`scripts/mock-upstream.mjs` answers Anthropic Messages, OpenAI Chat Completions and OpenAI Responses, and
rate-limits the key `key-a` twice. `anvil gateway --upstream <url>` without `.anvil/gateway.json` starts four
default accounts: `acct-a` and `acct-b` (both `mock-anthropic`, keys `key-a` and `key-b`), `acct-c`
(`mock-openai`) and `acct-d` (`mock-responses`). A `prices` entry for `mock-anthropic` is what makes the
ledger priced.

```bash
mkdir -p .tmp-evidence/.anvil
cat > .tmp-evidence/.anvil/config.json <<'EOF'
{
  "model": "mock-anthropic",
  "prices": { "mock-anthropic": { "input": 3, "output": 15 } }
}
EOF

node scripts/mock-upstream.mjs                                                   # terminal 1: :8799
pnpm anvil gateway --cwd .tmp-evidence --upstream http://127.0.0.1:8799          # terminal 2: :8787
pnpm anvil run --cwd .tmp-evidence --prompt "create hello.ts then read it back"  # terminal 3
pnpm anvil usage --cwd .tmp-evidence
pnpm anvil pool --cwd .tmp-evidence
```

Expected, observed:

- The mock log shows the first request on `key-a` and the retry on `key-b`:

  ```text
  [mock] POST /v1/messages key=key-a attempt=1 toolResults=0
  [mock] POST /v1/messages key=key-b attempt=1 toolResults=0
  [mock] POST /v1/messages key=key-b attempt=2 toolResults=1
  [mock] POST /v1/messages key=key-b attempt=3 toolResults=2
  ```

- The gateway log shows the decision and the failover:

  ```text
  [gateway] route acct-a via anthropic-messages (primary)
  [gateway] failover from acct-a: HTTP 429
  [gateway] route acct-b via anthropic-messages (failover:429)
  [gateway] route acct-b via anthropic-messages (sticky)
  ```

- The run succeeds: `[tool] write`, `[tool] read`, `Created hello.ts and read it back.`, `[anvil] stop reason: stop`.

- `anvil usage` prints the ledger, priced:

  ```text
  account    provider         model            requests failures        in       out   cache r   cache w     total         cost
  acct-a     mock-anthropic   mock-anthropic          0        1         0         0         0         0         0            0
  acct-b     mock-anthropic   mock-anthropic          3        0        30        60         0         0        90     0.000990

  3 request(s), 1 failure(s), 90 tokens (in 30, out 60, cache read 0, cache write 0) since 2026-12-26T08:17:52.965Z, cost $0.000990
  ```

  `$0.000990 = (30 × 3 + 60 × 15) / 1,000,000`. Without the `prices` entry the `cost` column is absent and
  the summary ends with `(1 unpriced)`.

- `anvil pool` shows who is benched:

  ```text
  pool: order, cooldown 30s
  account      provider         weight in flight   max last status  cooling until            key            quota
  acct-a       mock-anthropic        1         0     -         429  2026-12-26T08:18:27.377Z -              -
  acct-b       mock-anthropic        1         0     -         200  -                        -              -
  acct-c       mock-openai           1         0     -           -  -                        -              -
  acct-d       mock-responses        1         0     -           -  -                        -              -
  ```

  `acct-a` is benched for 30 s (the `cooldownSeconds` default) or for the upstream's `retry-after`.

### 1c. Real keys (not reproduced here)

Needs two real API keys and, for the Claude Code half, an installed `claude`. Follow
[POOL-CLAUDE-CODE.md](POOL-CLAUDE-CODE.md):

```bash
export ANTHROPIC_API_KEY=... ANTHROPIC_API_KEY_2=...
# write .anvil/gateway.json with two accounts that serve the same model or alias (POOL-CLAUDE-CODE.md)
anvil gateway --cwd <project>
anvil route claude --model fast
claude                                   # in <project>: requests now go through the gateway
anvil prices --sync
anvil usage --cwd <project>
```

What to expect when the provider rate-limits the first account: the gateway log prints
`failover from <account>: HTTP 429` and `route <next account> via ... (failover:429)`; the response carries
`x-anvil-account: <next account>` and `x-anvil-route-reason: failover:429`; `anvil pool` shows the first
account's last status `429` with a cooling time; `anvil usage` shows a failure against the first account and
requests against the second, with a `cost` column once `anvil prices --sync` has written `.anvil/prices.json`.
A `429` cannot be triggered on demand — it happens when your provider actually rate-limits the first account.

## 2. An ACP outside agent blocked by a deny rule

**Claim:** an outside agent driven over ACP is decided by the project's permission mode and rules; a `deny`
rule refuses a write even in `full-access`, and the event log names the rule.

### 2a. Offline, from a clone: the fake ACP agent

`fixtures/fake-acp-agent.mjs` is a stand-in for another vendor's agent. With `FAKE_ACP_SKIP_PERMISSION=1` it
asks for no permission and writes `outside.txt` through Anvil straight away, so the only thing that can stop
it is the project's rule.

```bash
mkdir -p .tmp-evidence/.anvil
cat > .tmp-evidence/.anvil/config.json <<'EOF'
{
  "permission": "full-access",
  "rules": [{ "path": "**/outside.txt", "effect": "deny" }],
  "agents": {
    "fake": {
      "command": "node",
      "args": ["<absolute path to your clone>/fixtures/fake-acp-agent.mjs"],
      "env": { "FAKE_ACP_SKIP_PERMISSION": "1" }
    }
  }
}
EOF

pnpm anvil agents run fake --prompt "edit outside.txt" --cwd .tmp-evidence
ls .tmp-evidence/outside.txt            # No such file or directory
pnpm anvil sessions --cwd .tmp-evidence # the run was recorded as a session
pnpm anvil events <session-id> --cwd .tmp-evidence --type policy.denied
```

Use forward slashes for the path on Windows, e.g. `D:/work/anvil/fixtures/fake-acp-agent.mjs`.

Observed — stdout is `hello no write`, and stderr is:

```text
[agent] tool: Edit outside.txt
[anvil] session 6fbf989e-... -> <workspace>\.tmp-evidence\.anvil\sessions\6fbf989e-....jsonl
[anvil] permission mode: full-access
[anvil] stop reason: end_turn
```

Exit code is 0 and `outside.txt` was not created. `anvil events <session-id> --cwd .tmp-evidence --type
policy.denied` prints:

```text
#   6  2026-12-26T08:18:09.726Z  policy.denied     Write <workspace>\outside.txt (write) the run that delegated refused it: path "**/outside.txt"
```

`--json` carries the rule that refused it:

```json
{
  "type": "policy.denied",
  "tool": "Write <workspace>\\outside.txt",
  "effect": "write",
  "mode": "full-access",
  "reason": "the run that delegated refused it",
  "rule": "path \"**/outside.txt\""
}
```

**Contrast:** delete the `rules` line, reset the workspace and run the same command again — stdout is
`hello world`, `outside.txt` contains `written by the outside agent`, and the exit code is 0. It is the rule,
not the permission mode, that refused the write in `full-access`.

The same run can be started from the web client: pick a configured outside agent in the composer (or
`POST /api/runs` with `{ prompt, agent }`), and the refusal arrives as a `domain` frame of type `policy.denied`
with the same `rule` field.

### 2b. Real agent (not reproduced here)

Needs the agent installed and signed in with its own credentials:

```bash
pnpm anvil agents add claude        # writes the claude preset into .anvil/config.json
pnpm anvil agents install claude    # npm install -g @agentclientprotocol/claude-agent-acp
pnpm anvil agents login claude      # runs `claude` to sign in
pnpm anvil agents check claude      # ACP handshake only: sends no prompt, costs nothing
```

Then add a rule to `.anvil/config.json`, for example
`{ "tool": "write", "path": "**/.env", "effect": "deny" }` or
`{ "tool": "bash", "command": "git push*", "effect": "ask" }`, and run
`pnpm anvil agents run claude --prompt "<a prompt that asks it to write .env>" --cwd <project>`. Expect the
write to be refused, the session's event log to carry `policy.denied` with the rule, and the run to finish
with the rest of its work. The fixture above exercises the same code path (`promptOutsideAgent` in
`packages/acp-client`).

## 3. `anvil diff` and `anvil undo` after a run that writes a file

**Claim:** every write is checkpointed; `anvil diff` shows what changed and `anvil undo` puts the file back.

### Offline, from a clone (after proof 1b)

```bash
pnpm anvil checkpoints --cwd .tmp-evidence
pnpm anvil diff --cwd .tmp-evidence
pnpm anvil undo --cwd .tmp-evidence --id 1
ls .tmp-evidence/hello.ts
```

Observed — `anvil checkpoints`:

```text
   1  2026-12-26T08:22:49.441Z  write   hello.ts  (created)

1 checkpoint(s) in <workspace>\.tmp-evidence\.anvil\checkpoints\<session-id>
```

`anvil diff`:

```text
hello.ts  +1 -0  (created)

===================================================================
--- a/hello.ts
+++ b/hello.ts
@@ -0,0 +1,1 @@
+export const hello = "world";

1 file(s) changed, +1 -0
```

`anvil undo --cwd .tmp-evidence --id 1`:

```text
Removed hello.ts (write, checkpoint 1)
```

After it, `ls .tmp-evidence/hello.ts` fails (the file is gone), a second `anvil undo` prints
`nothing to undo`, and `anvil diff` prints `no changes in ...`.

Notes: `anvil undo` without `--id` undoes the newest checkpoint; undoing a checkpoint of a file that existed
before the run prints `Restored <path> (<tool>, checkpoint <n>)`; `--session <id>` picks a session other than
the newest in the workspace; `--no-checkpoints` on a run turns checkpoints off.

### Real key (not reproduced here)

The same three commands work after any `anvil run`, `anvil chat` or client run that writes or edits a file:
`anvil diff` shows the change and `anvil undo` puts the file back. No real-model output is claimed here.

## 4. Gateway overhead p50/p95

**Claim:** the gateway is cheap enough to leave in front of every request. `bench/overhead.mjs` measures how
many milliseconds it adds.

### Offline, from a clone

```bash
pnpm install                # once: the benchmark runs the CLI from source through the workspace's tsx
node bench/overhead.mjs     # about three seconds; no key, no network
```

It starts a scripted upstream on an ephemeral loopback port and the real gateway on another, sends the same
request straight to the upstream and through the gateway (interleaved, after warm-up) for each of the four
client protocols in JSON and streaming mode, and reports p50 and p95 for the direct path, the gateway path
and the added latency (`gateway - direct` for the same request). A row fails when its added p50 is over the
50 ms budget (`--threshold`), and the run exits non-zero. Options: `--iterations <n>` (default 25),
`--warmup <n>` (default 3), `--threshold <ms>` (default 50); `bench/README.md` has the details.

Observed on 2026-12-26, Windows 11, Node v22.17.0, exit code 0:

```text
Anvil gateway overhead: mock upstream, no network, same-protocol forwarding
node v22.17.0 on win32; 25 requests per row after 3 warm-up requests; p50 budget 50.00 ms

protocol                       mode  direct p50  direct p95  gateway p50  gateway p95  added p50  added p95
-----------------------------------------------------------------------------------------------------------
Anthropic /v1/messages         json        0.56        1.37         1.26         2.73       0.62       1.72
Anthropic /v1/messages       stream        0.53        0.96         1.28         1.48       0.70       0.88
OpenAI /v1/chat/completions    json        0.48        0.73         1.10         1.90       0.63       1.17
OpenAI /v1/chat/completions  stream        0.49        0.66         1.19         1.47       0.69       0.98
OpenAI /v1/responses           json        0.49        0.60         1.21         1.80       0.70       1.25
OpenAI /v1/responses         stream        0.50        0.80         1.36         1.84       0.83       1.10
Gemini :generateContent        json        0.49        0.61         1.13         1.84       0.67       1.30
Gemini :generateContent      stream        0.45        0.52         1.05         1.22       0.59       0.75

All times in milliseconds. added = gateway - direct for the same request, paired and interleaved.
ok: every added p50 is within the 50.00 ms budget (worst 0.83 ms, OpenAI /v1/responses stream)
```

Absolute numbers move with the machine and the Node version; the `added` columns are the figure to watch.
This is same-protocol forwarding: it does not measure cross-protocol translation, network latency to a real
provider, time to first token, failover or cooldowns (see `bench/README.md`).
