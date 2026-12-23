# ADR-0011: Run validators on the installed CLI; ship no agent CLI

- **Status:** Accepted
- **Date:** 2026-12-23

## Context

The Claude Code and Codex validators went through the vendors' SDKs, and the Copilot validator still does. Each SDK depends on a complete copy of its vendor's CLI, so installing Probity put about 660 MB of agent programs into `node_modules`, for three vendors at once, whichever one the project used.

Those copies are redundant. Probity is a hook inside an agent, so the machine running it nearly always has that agent's CLI. The copies also lagged behind the installed CLI and did not know newer models, which is why the `executable: 'system'` setting was added. With that setting the SDK did one thing for the Claude Code and Codex validators: start the installed CLI with a list of flags and read back its JSON.

## Decision

The Claude Code and Codex validators start the CLI themselves, through the non-interactive modes the vendors document (`claude -p`, `codex exec --json`). Neither SDK is a dependency any more. By default the validator runs on the installed CLI, and on a copy in the project's `node_modules` when none is installed. The `executable` setting picks one of the two, or a path.

`@github/copilot-sdk` becomes an optional peer dependency, as the language packs did in [ADR-0006](0006-optional-peer-deps-for-tdd-fast-path.md). Unlike a missing language pack, a missing CLI or SDK fails closed: the action is blocked, and the reason names the command that installs what is missing.

## Consequences

A default install carries no agent CLI. A project that wants a pinned validator version adds one CLI package, for the one vendor it uses. The validator follows the installed CLI's updates, so a CLI release that drops a flag shows up as blocked actions with the CLI's own error message.

Probity now owns the flag lists and the reading of each CLI's output, which the SDKs used to cover.

## Considered alternatives

**Make all three SDKs optional peer dependencies.** Every user would have to install one, with its CLI copy, before the first AI-validated rule could run, although they already have the CLI.

**Bundle the SDKs' JavaScript into the package without the CLIs.** This keeps the vendors' argument handling, but the Claude Agent SDK's license does not clearly allow redistribution.

**Prefer the project's copy over the installed CLI.** This is how project tools usually resolve, but a copy can arrive as another package's dependency, and an old one would then silently replace the installed CLI. Pinning is a choice, so it takes one setting.

**Move the Copilot validator to its CLI as well.** The same approach should work, but it needs a Copilot login to verify, and the optional SDK already keeps it out of a default install.
