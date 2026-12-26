# Benchmarks

## Gateway overhead

`bench/overhead.mjs` answers one question: how many milliseconds does Anvil's gateway add when it sits
between a client and an upstream model? It is the number behind the claim that the gateway is cheap
enough to leave in front of every request.

```bash
pnpm install            # once: the benchmark runs the CLI from source through the workspace's tsx
node bench/overhead.mjs
```

The run is offline and deterministic: no real provider, no API key, no network. It takes about three
seconds.

### What it does

- Starts a scripted upstream on an ephemeral loopback port. It answers all four client protocols in the
  same protocol it is asked in: Anthropic `/v1/messages`, OpenAI `/v1/chat/completions`, OpenAI
  `/v1/responses` and Gemini `/v1beta/models/<model>:generateContent` (and `:streamGenerateContent`).
  Each answer is a fixed short text with fixed usage, sent in one write.
- Starts the real gateway (`anvil gateway`, from `apps/cli/bin/anvil.ts` through `tsx`) on an ephemeral
  port, with one account per protocol that points at the scripted upstream. Every request therefore
  takes the gateway's whole path - parse the client request, pick the account, translate to the
  canonical shape and back, forward, pipe the answer, record usage - without cross-protocol
  translation, real network latency or a rate-limit retry.
- For each protocol and mode (non-streaming and streaming) sends the same request straight to the
  upstream and through the gateway, interleaved, after a few warm-up requests to each path. The
  request is read to the end before the clock stops, so streaming rows include draining the stream.
- Reports p50 and p95 in milliseconds for the direct path, the gateway path and the added latency
  (`gateway - direct` for the same request, paired and interleaved).

### Output

```
Anvil gateway overhead: mock upstream, no network, same-protocol forwarding
node v22.17.0 on win32; 25 requests per row after 3 warm-up requests; p50 budget 50.00 ms

protocol                       mode  direct p50  direct p95  gateway p50  gateway p95  added p50  added p95
-----------------------------------------------------------------------------------------------------------
Anthropic /v1/messages         json        1.62        3.56         3.99         7.43       2.42       5.09
Anthropic /v1/messages       stream        1.45        2.59         3.89         4.89       2.33       3.09
OpenAI /v1/chat/completions    json        1.38        1.72         3.24         3.74       1.86       2.36
OpenAI /v1/chat/completions  stream        1.34        1.55         3.57         4.33       2.22       2.94
OpenAI /v1/responses           json        1.44        1.90         3.61         4.23       2.07       2.83
OpenAI /v1/responses         stream        1.27        1.87         3.52         5.96       2.15       4.15
Gemini :generateContent        json        1.32        1.85         3.27         3.80       2.02       2.34
Gemini :generateContent      stream        1.49        1.83         3.66         3.89       2.14       2.50

All times in milliseconds. added = gateway - direct for the same request, paired and interleaved.
ok: every added p50 is within the 50.00 ms budget (worst 2.42 ms, Anthropic /v1/messages json)
```

(A sample run on one Windows machine; absolute numbers move with the machine and the Node version,
the added latency is the figure to watch.)

### The budget

**A row fails when its added p50 is over 50 ms.** The benchmark prints `FAIL ...` for every row over
budget and exits `1`; a run where every row is within budget exits `0`. Any failed request, a
response without the scripted text, or a gateway that does not start within 20 seconds also exits `1`.
50 ms is roughly fifty times the overhead measured on a laptop; a gateway that crosses it has a real
regression (an accidental synchronous wait, a buffered stream, a retry loop), not measurement noise.

### Options

| Flag | Environment variable | Default | Meaning |
| --- | --- | --- | --- |
| `--iterations <n>` | `BENCH_ITERATIONS` | `25` | Measured requests per protocol and mode. |
| `--warmup <n>` | `BENCH_WARMUP` | `3` | Warm-up requests to each path before measuring. |
| `--threshold <ms>` | `BENCH_THRESHOLD_MS` | `50` | Added-p50 budget; over it the run exits `1`. |
| `--help` | | | Print the options. |

### What it does not measure

- Cross-protocol translation (for example a Gemini client on an Anthropic account). The scripted
  upstream speaks the same protocol the client does, so the gateway's translation cost is isolated
  from its proxy cost.
- Network latency to a real provider, time to first token of a real model, failover, cooldowns,
  quotas or concurrency. Those depend on the provider and belong in an evidence run, not here.
