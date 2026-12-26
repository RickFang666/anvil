# @anvil-agent/schedule

The runs a project wants to happen on their own: one entry per scheduled prompt in `.anvil/schedule.json`, and when each of them last started in `.anvil/schedule-state.json`. `anvil schedule run` starts the entries that are due.

## Install

npm install @anvil-agent/schedule

## Use

```ts
import { addScheduleEntry, isDue, isEnabled, nextRunAt, readSchedule, readScheduleState, recordScheduleRun } from "@anvil-agent/schedule";

const cwd = process.cwd();
await addScheduleEntry(cwd, { id: "nightly-tests", prompt: "Run the test suite and report what fails.", every: "1d" });

const now = new Date();
const state = await readScheduleState(cwd);
for (const entry of await readSchedule(cwd)) {
	if (!isEnabled(entry) || !isDue(entry, state[entry.id], now)) continue;
	await recordScheduleRun(cwd, entry.id, now);
	console.log(`${entry.id} started; next at ${nextRunAt(entry, { at: now.toISOString() }, now).toISOString()}`);
}
```

- An entry is `{ id, prompt, every, model?, permission?, enabled? }`. `every` is `30s`, `15m`, `2h` or `1d`, and `parseEvery(text)` turns one into milliseconds. `permission` is one of `read-only`, `plan`, `approval-required`, `auto-edit` and `full-access`, and an entry with `enabled: false` stays in the file and never starts.
- `readSchedule(cwd)`, `writeSchedule(cwd, entries)`, `addScheduleEntry(cwd, entry)` and `removeScheduleEntry(cwd, id)` read and edit the schedule file. A workspace without the file has no entries; a file that cannot be read, or an entry that is wrong, throws a `ScheduleError` that names the file and the entry.
- `readScheduleState(cwd)` and `recordScheduleRun(cwd, id, at, jobId?)` keep the state file: when an entry last started and which job ran it.
- `isEnabled(entry)`, `isDue(entry, last, now)` and `nextRunAt(entry, last, now)` decide one pass; `scheduleFile(cwd)` and `scheduleStateFile(cwd)` are where the two files live.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
