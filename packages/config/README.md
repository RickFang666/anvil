# @anvil-agent/config

Project and user configuration for a run: `.anvil/config.json` in the home directory and in the workspace, validated setting by setting, so what does not change between runs does not have to be typed as flags.

## Install

npm install @anvil-agent/config

## Use

```ts
import { formatChecks, hasFailure, loadCommands, loadConfig, renderCommand, runDoctor } from "@anvil-agent/config";

const cwd = process.cwd();
const { config, sources } = await loadConfig(cwd);

const checks = await runDoctor({ cwd });
console.log(formatChecks(checks));
if (hasFailure(checks)) process.exitCode = 1;

for (const command of await loadCommands(cwd)) {
  console.log(`/${command.name}: ${renderCommand(command, ["src/index.ts"])}`);
}
```

- `loadConfig(cwd, options?)` lays the project file over the user file and returns the files it read; `parseConfig(text, source)` validates one file and throws a `ConfigError` that names the file and the setting.
- `loadCommands(cwd)` and `renderCommand(command, args)` read the Markdown files in `.anvil/commands` and put `$ARGUMENTS`, `$1` to `$9` into the prompt.
- `runDoctor(options)` checks Node, the workspace, the configuration, the gateway (at `options.gatewayUrl`, `config.gatewayUrl` or `http://127.0.0.1:8787`), model access, agent routes, git, the sandbox and the MCP servers; `initProject(cwd)` writes the starter files and overwrites nothing.
- `routeAgent(name, options)` and `restoreAgent(name, options)` point an installed agent at the gateway and put its configuration back; `routableAgent(name)` looks one up, and `agentRouteStatus(name, { home?, url? })` says whether an agent is currently routed to Anvil.
- `priceTableFile`, `readPriceTable`, `writePriceTable` and `fetchPriceSource` keep the price table in `.anvil/prices.json`; `setOutsideAgent(cwd, name, agent)` adds one outside agent to a project file.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
