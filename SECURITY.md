# Security policy

English | [简体中文](SECURITY.zh-CN.md)

## Reporting a vulnerability

Do not open a public issue for a security problem. Use GitHub's private vulnerability reporting if
the repository offers it (**Security** → **Report a vulnerability**), or write to
rickfang0123@gmail.com.

Say what you found, how to reproduce it, and which commit you saw it on. You will get an
acknowledgement within a week, and a fix or a plan for it once the report is confirmed.

## What counts as a vulnerability here

- Anything that lets a run read or write a path it was not allowed to, or run a command the
  permission mode or the permission rules would have refused.
- A key, a token or a transcript leaking into a log, an error body, a session file or a file git
  tracks.
- A request to the gateway or to the local web UI that reaches something it should not: both bind to
  the loopback interface, and a request from another host must not be served.
- A hook, a skill, an extension or an MCP server doing more than the configuration asked for.

## What is not one

An agent that runs tools on your machine is powerful on purpose. `full-access` mode, `--sandbox
off`, a `beforeTool` hook you configured and an MCP server you started all do what they say. A
report that needs one of those to be on is not a vulnerability — a report that shows a way around
one of them is.

## Supported versions

Anvil has no published version yet, so `main` is what is supported. Once the packages are on npm,
the latest published version is the one that gets fixes.
