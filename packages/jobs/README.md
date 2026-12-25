# @anvil-agent/jobs

The runs a workspace started and left to work on their own: one record and one log per job under `.anvil/jobs`. A job is a detached process, so a run can outlive the terminal that started it.

## Install

npm install @anvil-agent/jobs

## Use

```ts
import { listJobs, readJobLog, startJob } from "@anvil-agent/jobs";

const cwd = process.cwd();
const job = await startJob({
  cwd,
  prompt: "Summarize yesterday's commits",
  command: process.execPath,
  args: ["scripts/summarize.mjs"],
});

for (const view of await listJobs(cwd)) {
  console.log(view.id, view.status, view.alive ? "alive" : "gone");
}

console.log(await readJobLog(cwd, job.id));
```

- `startJob(input)` starts a detached process, sends its output to `<id>.log` and writes the record; ids look like `job-20261224-083512-9f3a` and sort by the time they were minted.
- `listJobs(cwd)` returns every job newest first as a `JobView`: a record that still says `running` while its process is gone reads as `lost`.
- The job itself reports how it ended with `finishJob(jobFile(cwd, id), { status: "done", exitCode: 0 })`; `cancelJob(cwd, id)` ends a running job and everything it started.
- `readJob(cwd, id)`, `jobsDir(cwd)`, `jobFile(cwd, id)`, `jobLog(cwd, id)`, `newJobId()`, `viewOf(record, cwd)`, `isAlive(pid)` and `killTree(pid)` complete the surface.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
