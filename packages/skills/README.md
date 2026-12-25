# @anvil-agent/skills

Skills are directories holding a `SKILL.md`: each one becomes a line in the system prompt, and its body is loaded on demand by the `skill` tool, so a large skill costs nothing until it is used.

## Install

npm install @anvil-agent/skills

## Use

```ts
import { createSkillTool, discoverSkills, renderSkillCatalog } from "@anvil-agent/skills";

const skills = await discoverSkills({ cwd: process.cwd() });

const catalog = renderSkillCatalog(skills); // "" when there are none
if (catalog !== "") console.log(catalog);

const skill = createSkillTool(skills);
const result = await skill.execute("call-1", { name: "release-notes" });
console.log(result.content);
```

- `discoverSkills({ cwd, home?, roots?, maxBodyBytes? })` scans `<project root>/.anvil/skills` and then `~/.anvil/skills` for `<name>/SKILL.md`, most specific first, so an earlier root wins a name clash. It returns one `Skill` per directory (`name`, `description`, `file`, `dir`, `body`), sorted by name, with the body capped at 65536 bytes.
- `parseFrontmatter(text)` reads the leading `---` block as flat `key: value` lines and returns `{ values, body }`; a file without one is all body.
- `renderSkillCatalog(skills)` is the one-line-per-skill listing that goes into the system prompt.
- `createSkillTool(skills)` is the `skill` tool: it returns the body of the named skill and the directory holding the files it bundles, and a name nobody defined comes back as an error that lists the ones that exist.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
