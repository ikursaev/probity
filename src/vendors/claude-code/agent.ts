import type { Agent } from '../../types.js'
import { type FindCli, findCli } from '../find-cli.js'
import { type CliResult, type RunCli, runCli } from '../run-cli.js'
import { toVerdict } from '../to-verdict.js'

/**
 * How the Claude Code validator runs. Every field is optional; with
 * none set it runs on the `claude` CLI installed on the machine, with
 * that CLI's default model.
 *
 * - `executable` — which `claude` CLI to run: `'system'` for the one
 *   installed on PATH, `'project'` for a copy in the project's
 *   `node_modules`, or a path. Left out, it is the installed one, or
 *   the project's copy when none is installed. With no CLI to run, the
 *   action is blocked.
 * - `model` — the model to ask, as the CLI's `--model` takes it (an
 *   alias such as `'opus'`, or a full model ID).
 * - `effort` — the effort level, as the CLI's `--effort` takes it.
 *   Left out, it is the CLI's default for the model.
 * - `promptCaching` — `false` runs the CLI with prompt caching off.
 *   The validator asks one question per run and its prompt differs
 *   every time, so a cache entry it writes is never read back, while
 *   writing it is billed above the plain input rate.
 */
export type ClaudeCodeOptions = {
  executable?: string
  model?: string
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  promptCaching?: boolean
}

type ClaudeCodeDeps = {
  findCli?: FindCli
  runCli?: RunCli
}

export function claudeCode(
  deps: ClaudeCodeDeps & ClaudeCodeOptions = {},
): Agent {
  const find = deps.findCli ?? findCli
  const run = deps.runCli ?? runCli
  return {
    reason: (prompt) =>
      toVerdict(async () =>
        readResult(
          await run({
            executable: find('claude', deps.executable),
            args: cliArgs(deps),
            input: prompt,
            ...(deps.promptCaching === false && {
              env: { DISABLE_PROMPT_CACHING: '1' },
            }),
          }),
        ),
      ),
  }
}

function cliArgs(options: ClaudeCodeOptions): string[] {
  return [
    ...['-p', '--output-format', 'json'],
    ...['--max-turns', '1'],
    ...['--thinking', 'disabled'],
    // The CLI's own system prompt is about working in a session; the
    // rule's prompt carries everything a verdict needs.
    ...['--system-prompt', ''],
    ...['--tools', ''],
    ...['--permission-mode', 'dontAsk'],
    '--setting-sources=',
    // The CLI otherwise loads the logged-in account's claude.ai
    // connectors even without tools; measured at about 17k input tokens
    // per run, none of which a verdict uses.
    '--strict-mcp-config',
    '--no-session-persistence',
    // Non-essential traffic includes a side Haiku call about as large
    // as the prompt.
    '--settings',
    JSON.stringify({
      autoMemoryEnabled: false,
      env: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
    }),
    ...(options.model === undefined ? [] : ['--model', options.model]),
    ...(options.effort === undefined ? [] : ['--effort', options.effort]),
  ]
}

type ResultMessage = {
  subtype?: unknown
  is_error?: unknown
  result?: unknown
  modelUsage?: unknown
}

function readResult(cli: CliResult): { text: string; meta?: ClaudeCodeMeta } {
  const message = findResultMessage(cli.stdout)
  if (!message) {
    const how = cli.exit ? `exited with ${cli.exit}` : 'printed no result'
    throw new Error(`the claude CLI ${how}: ${cli.stderr || cli.stdout}`)
  }
  if (message.is_error === true || message.subtype !== 'success') {
    const detail =
      typeof message.result === 'string'
        ? message.result
        : String(message.subtype)
    throw new Error(`the claude CLI failed: ${detail}`)
  }
  if (typeof message.result !== 'string') {
    throw new Error(
      `expected string result from validator, got ${typeof message.result}`,
    )
  }
  const meta = extractMeta(message)
  return meta ? { text: message.result, meta } : { text: message.result }
}

/** Reads line by line, so a notice printed next to the result does no harm. */
function findResultMessage(stdout: string): ResultMessage | undefined {
  for (const line of stdout.split('\n')) {
    try {
      const message: unknown = JSON.parse(line)
      if (isObject(message) && message.type === 'result') return message
    } catch {
      continue
    }
  }
  return undefined
}

type ClaudeCodeMeta = {
  models: readonly ModelUsageRow[]
}

type ModelUsageRow = {
  model: string
  inputTokens?: number
  outputTokens?: number
  cacheReadInputTokens?: number
  cacheCreationInputTokens?: number
}

/**
 * modelUsage includes auxiliary harness calls (routing, classification)
 * alongside the verdict author, and nothing in it marks which is which,
 * so no single model is attributed.
 */
function extractMeta(message: ResultMessage): ClaudeCodeMeta | undefined {
  if (!isObject(message.modelUsage)) return undefined
  const models = Object.entries(message.modelUsage).map(([model, usage]) =>
    usageRow(model, usage),
  )
  return models.length > 0 ? { models } : undefined
}

function usageRow(model: string, usage: unknown): ModelUsageRow {
  if (!isObject(usage)) return { model }
  return {
    model,
    ...(typeof usage.inputTokens === 'number' && {
      inputTokens: usage.inputTokens,
    }),
    ...(typeof usage.outputTokens === 'number' && {
      outputTokens: usage.outputTokens,
    }),
    ...(typeof usage.cacheReadInputTokens === 'number' && {
      cacheReadInputTokens: usage.cacheReadInputTokens,
    }),
    ...(typeof usage.cacheCreationInputTokens === 'number' && {
      cacheCreationInputTokens: usage.cacheCreationInputTokens,
    }),
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null
}
