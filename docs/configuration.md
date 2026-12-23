# Configuration

Probity loads its config from a `probity.config` file in your project. The file declares the active rules and, optionally, overrides the AI validator.

## File location

Probity looks for a `probity.config` file at your project root, walking up from the current directory. Supported extensions are `.ts`, `.mts`, `.js`, and `.mjs`. If none is found, probity fails closed and the action is blocked.

```ts
// probity.config.ts
import { defineConfig, enforceTdd } from '@nizos/probity'

export default defineConfig({
  rules: [
    {
      files: ['src/**', 'test/**'],
      rules: [enforceTdd()],
    },
  ],
})
```

Globs inside a `files` array are anchored against the config file's directory, so `'src/**'` matches files under `<config-dir>/src/` regardless of where the agent's session is rooted. Two patterns are kept as-authored:

- `**`-prefixed globs (`'**/*.ts'`) are intentional "match anywhere" patterns and skip anchoring.
- Negations (`!src/legacy/**`) anchor the path inside the `!`; the leading `!` is preserved.

See [Rules](rules.md) for the built-in catalog.

## The `ai` override

Probity's default AI validator pairs with the agent selected by `--agent` (e.g. the `claude` CLI for `claude-code`) and piggybacks on the user's logged-in session. To use a different model or provider, set `ai` on the config; the value must implement `{ reason: (prompt: string) => Promise<Verdict> }`.

The host coding agent itself is selected by the `--agent` CLI flag, not by the config — that keeps the same config portable across vendors.

## Validator settings

`validators` adjusts the default validators without replacing them. It is keyed by `--agent` vendor, and only the entry of the vendor in use applies, so one config serves every agent that works in the project. It is ignored when `ai` is set.

```ts
export default defineConfig({
  validators: {
    'claude-code': {
      model: 'opus',
      effort: 'high',
      promptCaching: false,
    },
    codex: {
      model: 'gpt-6.1-sol',
    },
  },
  rules: [/* ... */],
})
```

- `executable` (`claude-code`, `codex`): which CLI the validator runs on; see [Which CLI the validator runs on](#which-cli-the-validator-runs-on).
- `model` (`claude-code`, `codex`): the model to ask, as `claude --model` or `codex --model` takes it: for Claude Code an alias such as `'opus'` or a full model ID. Left out, it is the CLI's default.
- `effort` (`claude-code`): the effort level, as `claude --effort` takes it (`'low'` to `'max'`). Left out, it is the CLI's default for the model.
- `reasoningEffort` (`codex`): the reasoning effort, as Codex's `model_reasoning_effort` setting takes it (`'high'`, `'xhigh'`, ...). Left out, it is `'low'`, whatever the Codex config sets for interactive sessions: a validator run answers one short question per checked action, and the Claude Code validator runs with thinking off for the same latency reason. It is not `'minimal'` because newer models such as `gpt-6.1-sol` reject that value, and a rejected request blocks the action.
- `config` (`codex`): Codex config overrides as a nested object; Probity flattens it into `--config key=value` flags (`{ agents: { enabled: true } }` is `agents.enabled=true`). Left out, the validator runs with a minimal profile that keeps the rest of a Codex session's prompt out of the request: Codex's base instructions (replaced by one sentence in a file Probity writes into a private per-user folder under the system temp folder), the project's `AGENTS.md` and developer text, the multi-agent role and mode messages, the environment, permissions and collaboration-mode context, the apps listing, the skills block, the sleep tool, the deferred-tool notice and the shell and image-viewing tools (`features.shell_tool` and `features.view_image`; no recorded validator run called a tool, because the prompt carries everything the verdict needs). A validator run answers one short question, and Probity's own prompt carries the rules and the response format, so none of it reaches the verdict. On a typical setup this cuts the model-visible input by about two thirds (the code-mode tool definitions stay: their mode comes from the model's metadata, not from a config key). A configured key wins over the profile, and nested objects merge key by key, so `{ features: { goals: false } }` adds a key and leaves `features.apps` off. There is no switch for the whole profile: set a key to put its part back. The overrides go through `--config`, which Codex's help marks deprecated, so a Codex release that drops or renames one shows up as a failing run; newer Codex releases reject a key they no longer know. `codexMinimalProfile()`, exported from the package entry, returns the effective default so a script can check it against a Codex setup. Its result is a copy: changing it leaves the default alone. A Codex release that rejects a profile key (it fails before any model call with "unknown configuration field ...") does not block your writes: on exactly that error the validator runs once more with only your own `config` (none, if you set none), on the same sandbox, approval, network and web-search settings, and a verdict from that second run carries `minimalProfileRejected: true` in its `meta`, so a `--debug` log shows that the profile was dropped. Any other error, and a second failure, blocks the action as before. In the `meta` of a Codex run, `inputTokens` includes `cachedInputTokens` (Claude Code's `inputTokens` excludes cache reads), so the cached share is `cachedInputTokens / inputTokens` for Codex.
- `promptCaching` (`claude-code`): `false` runs the CLI with prompt caching off (`DISABLE_PROMPT_CACHING=1` in its environment). A validator run is one question whose prompt differs every time, so a cache entry it writes is never read back, while writing it is billed above the plain input rate.

### Which CLI the validator runs on

Probity installs no agent CLI. The validator runs on the one you already have, so there is nothing to set up:

| `executable` | Runs                                                                                 |
| ------------ | ------------------------------------------------------------------------------------ |
| left out     | the installed CLI, or the project's copy when none is installed                      |
| `'system'`   | the installed CLI only: the first one on `PATH` outside the project's `node_modules` |
| `'project'`  | the project's copy only: `node_modules/.bin`, here or in a folder above              |
| a path       | that file                                                                            |

To pin the validator to one CLI version, or to run where no CLI is installed (a CI container, an IDE extension without the CLI), add a copy to the project. It takes 250 to 330 MB:

```bash
npm install -D @anthropic-ai/claude-code   # for claude-code
npm install -D @openai/codex               # for codex
```

With an installed CLI present as well, also set `executable: 'project'`; otherwise the installed one is used.

When there is no CLI to run, the action is blocked with a message that names the command to run. On Windows, set `executable` to the full path of the CLI's `.exe`; the lookup does not know Windows file extensions.

GitHub Copilot has no `executable` option. Its validator needs the Copilot SDK, which brings its own copy of the CLI (about 280 MB): `npm install -D @github/copilot-sdk`. Rules without AI validation work without it.

## Overriding the file location

Pass `--config` to point probity at a specific file instead of using walk-up resolution:

```
probity --agent claude-code --config ./tooling/probity.config.ts < payload.json
```

The path is resolved against the current working directory.

## Custom rules

A rule is a function from action and context to result. Listed flat in `rules`, it runs against every action (writes and commands) and self-filters; wrapped in a `{ files, rules }` block, the `files` glob narrows writes by path.

```ts
// probity.config.ts
import { defineConfig, type Rule } from '@nizos/probity'

const noTodoComments: Rule = (action) => {
  if (action.kind !== 'write') return { kind: 'pass' }
  if (!action.content.includes('TODO')) return { kind: 'pass' }
  return {
    kind: 'violation',
    reason: 'Open a tracking issue instead of leaving a TODO.',
  }
}

export default defineConfig({
  rules: [noTodoComments],
})
```

Action shapes:

- `{ kind: 'write'; path: string; content: string }` — `path` is absolute POSIX.
- `{ kind: 'command'; command: string }` — shell command text.

Return shapes:

- `{ kind: 'pass' }` to allow the action.
- `{ kind: 'violation'; reason: string }` to block. The reason is surfaced back to the agent.

The optional second argument carries the engine's context:

- `ctx.agent?.reason(prompt)` — the AI validator the engine wired up (the `ai` override or the vendor's default). Use this for LLM-judged rules. Returns `Promise<Verdict>`.
- `ctx.history?()` — an async function returning the recent session as a list of canonical `SessionEvent`s (`prompt`, `command`, `write`, or `other`). May be undefined when the vendor adapter doesn't supply transcript access. Call it on demand, since reading the transcript can be slow.
- `ctx.rawHistory?()` — same shape but vendor-faithful: `RawSessionEvent`s preserve the original tool name and input. Use this when a rule needs vendor fidelity (e.g. AI-judged rules that build a transcript-like prompt).
- `ctx.readFile?(path)` — an async function returning a `FileContent`: `present` with content, `absent` for missing files, or `unknown` when the engine couldn't safely read (symlink, oversize, or I/O error).

Rules can be sync or async; the engine awaits the result either way.
