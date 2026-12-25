# @anvil-agent/schema

JSON Schema validation without eval: `compile()` builds a schema into plain closures once, and the builders return ordinary JSON Schema objects that carry the type of the values they accept.

## Install

npm install @anvil-agent/schema

## Use

```ts
import { arr, compile, int, obj, opt, str, type Static } from "@anvil-agent/schema";

const searchTool = obj({
  name: str({ minLength: 1 }),
  retries: opt(int({ minimum: 0 })),
  tags: arr(str()),
});

type SearchTool = Static<typeof searchTool>;

const validator = compile(searchTool);
const input: SearchTool = { name: "search", tags: ["docs"] };
const result = validator.validate(input);
if (!result.ok) console.error(result.errors);
```

- The builders (`obj`, `str`, `int`, `num`, `bool`, `arr`, `opt`, `map`, `tuple`, `union`, `oneOf`, `lit`, `nullable`, `recursive` and the rest) return plain JSON Schema, so a schema serializes with `JSON.stringify` and compiles like any other; `Static<typeof schema>` is the type a valid value has, and `opt()` marks an optional property.
- `compile(schema, options?)` returns a `Validator` whose `check` is a plain boolean function, whose `errors(value)` says why a value failed (one error per failing keyword, with a JSON Pointer path) and whose `validate(value)` gives both in one result. It reads drafts 2020-12 and 7 (`draft`), and `schemas` registers other documents for `$ref`.
- With `coerce: true` it returns a `CoercingValidator`, which adds `coerce(value)` and `parse(value)` for loosely typed input.
- `format` stays an annotation until a check is named: `formats` from `@anvil-agent/schema/formats` carries every format JSON Schema 2020-12 defines.

## Part of Anvil

Anvil is an agent kernel with a protocol-translating model gateway. This package is one piece of it; the [repository](https://github.com/RickFang666/anvil) has the full documentation ([简体中文](https://github.com/RickFang666/anvil/blob/main/README.zh-CN.md)).

MIT
