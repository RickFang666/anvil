# @anvil-agent/sandbox

An OS-level boundary for the shell commands a run executes: the permission gate decides which calls may happen, this decides what a command that was allowed can still reach. Seatbelt through `sandbox-exec` on macOS and bubblewrap on Linux are built; Windows has neither available to a Node process, so a plan there is `none` and says why.

## Install

npm install @anvil-agent/sandbox

## Use

```ts
import { findSandbox, planSandbox, probeSandbox, sandboxPolicy, sandboxedShell } from "@anvil-agent/sandbox";
import { spawn } from "node:child_process";

const cwd = process.cwd();
const plan = planSandbox(
  { mode: "auto", cwd, policy: sandboxPolicy({ workspace: cwd, writeWorkspace: true, network: false }) },
  await probeSandbox(findSandbox()),
);
console.log(plan.kind === "none" ? `not sandboxed: ${plan.reason}` : `sandboxed with ${plan.program}`);

const { file, args } = sandboxedShell(plan, "/bin/sh", "npm test");
spawn(file, args, { cwd, stdio: "inherit" });
```

- `findSandbox()` reports what this machine can enforce (`seatbelt`, `bwrap`, or `none` with the reason), and `probeSandbox(availability)` asks an installed sandbox to run nothing before a run trusts it, because bubblewrap needs unprivileged user namespaces that some kernels turn off.
- `sandboxPolicy({ workspace, writeWorkspace, network, extraWritable?, tempDirs? })` keeps the temporary directories writable even when the workspace is not, and adds the workspace and any extra paths only when the run may write.
- `planSandbox(request, availability)` turns the mode (`off`, `auto`, `required`) into a `SandboxPlan` and throws `SandboxUnavailableError` when `required` cannot be met; `sandboxedShell(plan, shell, command)` returns the program and arguments that run one command under it, the plain shell when the plan is `none`.
- `seatbeltProfile(policy)` and `bwrapArguments(policy, cwd)` are the two profiles a plan is built from: reads stay open, writes reach only the paths the policy names, and the network is closed unless the policy allows it.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
