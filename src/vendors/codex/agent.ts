import { createHash, randomUUID } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Agent } from '../../types.js'
import { type FindCli, findCli } from '../find-cli.js'
import { type CliResult, type RunCli, runCli } from '../run-cli.js'
import { toVerdict } from '../to-verdict.js'

/**
 * How the Codex validator runs. With nothing set it runs on the `codex`
 * CLI installed on the machine.
 *
 * - `executable` — which `codex` CLI to run: `'system'` for the one
 *   installed on PATH, `'project'` for a copy in the project's
 *   `node_modules`, or a path. Left out, it is the installed one, or
 *   the project's copy when none is installed. With no CLI to run, the
 *   action is blocked.
 * - `model` — the model to ask, as `codex --model` takes it. Left out,
 *   it is the CLI's configured default.
 * - `reasoningEffort` — the reasoning effort, as the CLI's
 *   `model_reasoning_effort` setting takes it. Left out, it is
 *   `'low'`, whatever the user's Codex config sets for their own
 *   sessions: the validator answers one short question per checked
 *   action, and the Claude Code validator runs with thinking off for
 *   the same latency reason. Not `'minimal'`: newer models such as
 *   gpt-6.1-sol reject it, and a rejected request blocks the action.
 * - `config` — Codex config overrides, a nested object flattened into
 *   `--config key=value` flags. Left out, the validator runs a minimal
 *   profile (`MINIMAL_PROFILE` plus the instructions file): Codex's base instructions, the project's AGENTS.md and developer
 *   text, the multi-agent, environment, permissions and collaboration
 *   messages, the apps listing and the skills block are left out of the
 *   prompt, because a validator run answers one short question and none
 *   of them reaches the verdict. The shell and image-viewing tools are
 *   off too: no recorded validator run called a tool. A configured key
 *   wins over the profile; nested objects merge key by key. When Codex
 *   rejects a profile key ("unknown configuration field"), the run is
 *   repeated once with only this `config`, and the verdict's `meta`
 *   carries `minimalProfileRejected: true`.
 */
export type CodexOptions = {
  executable?: string
  model?: string
  reasoningEffort?:
    | 'minimal'
    | 'low'
    | 'medium'
    | 'high'
    | 'xhigh'
    | 'max'
    | 'ultra'
    | 'persistent'
  config?: CodexConfig
}

type CodexDeps = {
  findCli?: FindCli
  runCli?: RunCli
  tmpDir?: string
}

export type CodexConfigValue =
  string | number | boolean | CodexConfigValue[] | CodexConfig

export type CodexConfig = { [key: string]: CodexConfigValue }

const INSTRUCTIONS =
  'You judge one pending code change against the rules in the user message. Reply only in the response format that message specifies.'

export const MINIMAL_PROFILE: CodexConfig = {
  project_doc_max_bytes: 0,
  developer_instructions: '',
  agents: { enabled: false },
  include_environment_context: false,
  include_permissions_instructions: false,
  include_apps_instructions: false,
  include_collaboration_mode_instructions: false,
  features: {
    apps: false,
    sleep_tool: false,
    deferred_tool_world_state: false,
    shell_tool: false,
    view_image: false,
  },
  skills: { include_instructions: false },
}

function isConfigObject(
  value: CodexConfigValue | undefined,
): value is CodexConfig {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function mergeConfig(base: CodexConfig, override: CodexConfig): CodexConfig {
  const merged: CodexConfig = { ...base }
  for (const [key, value] of Object.entries(override)) {
    const current = merged[key]
    merged[key] =
      isConfigObject(current) && isConfigObject(value)
        ? mergeConfig(current, value)
        : value
  }
  return merged
}

/**
 * The folder the instructions file lives in: `<tmpDir>/probity-<uid>`,
 * created with mode 0700. A folder already at that path is used only if
 * it is a real directory owned by this user that group and others
 * cannot touch; any other occupant (a symlink, a folder someone else
 * made) is left alone and a fresh `mkdtemp` folder is used instead.
 */
function privateFolder(tmpDir: string): string {
  const uid = process.getuid?.()
  const name = `probity-${uid ?? 'user'}`
  const dir = join(tmpDir, name)
  try {
    mkdirSync(dir, { mode: 0o700 })
    return dir
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const found = lstatSync(dir)
  const trusted =
    found.isDirectory() &&
    (uid === undefined || (found.uid === uid && (found.mode & 0o077) === 0))
  return trusted ? dir : mkdtempSync(join(tmpDir, `${name}-`))
}

/**
 * Puts the validator's instructions where Codex can read them and
 * returns the path. A file already there is used only when its contents
 * equal the text; otherwise it is written to a temporary file in the
 * same folder and renamed over the final name, so a reader sees the old
 * file or the whole new one and never a partial write.
 */
function materializeInstructions(tmpDir: string): string {
  const dir = privateFolder(tmpDir)
  const hash = createHash('sha256').update(INSTRUCTIONS).digest('hex')
  const name = `codex-validator-${hash.slice(0, 12)}.md`
  const file = join(dir, name)
  if (holdsInstructions(file)) return file
  const temp = join(dir, `.${name}.${process.pid}.${randomUUID()}.tmp`)
  writeFileSync(temp, INSTRUCTIONS, { flag: 'wx', mode: 0o600 })
  renameSync(temp, file)
  return file
}

function holdsInstructions(file: string): boolean {
  try {
    return readFileSync(file, 'utf8') === INSTRUCTIONS
  } catch {
    return false
  }
}

export function codex(deps: CodexDeps & CodexOptions = {}): Agent {
  const find = deps.findCli ?? findCli
  const run = deps.runCli ?? runCli
  return {
    reason: (prompt) =>
      toVerdict(async () => {
        const executable = find('codex', deps.executable)
        const ask = (config: CodexConfig) =>
          run({ executable, args: cliArgs(deps, config), input: prompt })
        const own = deps.config ?? {}
        const profile = minimalProfile(deps.tmpDir ?? tmpdir())

        const first = await ask(mergeConfig(profile, own))
        if (!rejectsConfigKey(first)) return readResponse(first)
        const second = readResponse(await ask(own))
        return {
          text: second.text,
          meta: { ...second.meta, minimalProfileRejected: true },
        }
      }),
  }
}

/**
 * The limits on the run (sandbox, approval, network, web search) come
 * after `config`: Codex takes the last value of a repeated key, so a
 * config cannot loosen them.
 */
function cliArgs(options: CodexOptions, config: CodexConfig): string[] {
  const effort = options.reasoningEffort ?? 'low'
  return [
    ...['exec', '--json'],
    ...flattenConfig(config).flatMap((pair) => ['--config', pair]),
    ...(options.model === undefined ? [] : ['--model', options.model]),
    ...['--sandbox', 'read-only'],
    '--skip-git-repo-check',
    ...['--config', `model_reasoning_effort=${toToml(effort)}`],
    ...['--config', 'sandbox_workspace_write.network_access=false'],
    ...['--config', 'web_search="disabled"'],
    ...['--config', 'approval_policy="never"'],
  ]
}

/** `{ a: { b: 1 } }` becomes `a.b=1`, the form `--config` takes. */
function flattenConfig(config: CodexConfig, prefix = ''): string[] {
  return Object.entries(config).flatMap(([key, value]) => {
    const path = prefix + key
    return isConfigObject(value) && Object.keys(value).length > 0
      ? flattenConfig(value, `${path}.`)
      : [`${path}=${toToml(value)}`]
  })
}

function toToml(value: CodexConfigValue): string {
  if (Array.isArray(value)) return `[${value.map(toToml).join(', ')}]`
  if (!isConfigObject(value)) return JSON.stringify(value)
  const pairs = Object.entries(value).map(([key, item]) => {
    const name = /^[\w-]+$/.test(key) ? key : JSON.stringify(key)
    return `${name} = ${toToml(item)}`
  })
  return `{${pairs.join(', ')}}`
}

/**
 * Codex 0.177 and later reject a `--config` key they do not know before
 * any model call ("unknown configuration field ..."). That is the only
 * error the validator answers by running once more without the profile.
 */
function rejectsConfigKey(cli: CliResult): boolean {
  return (
    cli.exit !== undefined && cli.stderr.includes('unknown configuration field')
  )
}

type CodexEvent = {
  type?: unknown
  item?: { type?: unknown; text?: unknown }
  usage?: CodexUsage | null
  error?: { message?: unknown }
}

function readResponse(cli: CliResult): { text: string; meta?: CodexMeta } {
  const events = parseEvents(cli.stdout)
  const failed = events.find((event) => event.type === 'turn.failed')
  if (failed) {
    throw new Error(`the codex CLI failed: ${String(failed.error?.message)}`)
  }
  if (cli.exit) {
    throw new Error(`the codex CLI exited with ${cli.exit}: ${cli.stderr}`)
  }
  const messages = events.filter(
    (event) =>
      event.type === 'item.completed' && event.item?.type === 'agent_message',
  )
  const text = messages.at(-1)?.item?.text
  if (typeof text !== 'string') {
    throw new Error(`the codex CLI printed no response: ${cli.stderr}`)
  }
  const turn = events.find((event) => event.type === 'turn.completed')
  const meta = buildMeta(turn?.usage)
  return meta ? { text, meta } : { text }
}

function parseEvents(stdout: string): CodexEvent[] {
  return stdout.split('\n').flatMap((line) => {
    try {
      const event: unknown = JSON.parse(line)
      return typeof event === 'object' && event !== null ? [event] : []
    } catch {
      return []
    }
  })
}

function minimalProfile(tmpDir: string): CodexConfig {
  return {
    ...structuredClone(MINIMAL_PROFILE),
    model_instructions_file: materializeInstructions(tmpDir),
  }
}

/**
 * The Codex config the validator runs with when `config` is not set:
 * `MINIMAL_PROFILE` plus `model_instructions_file`, with the file
 * written. For a consumer that wants to check the profile against its
 * own Codex setup. The result is a deep copy: changing it leaves the
 * default alone.
 */
export function codexMinimalProfile(): Record<string, unknown> {
  return minimalProfile(tmpdir())
}

type CodexUsage = {
  input_tokens?: number
  cached_input_tokens?: number
  output_tokens?: number
}

type CodexMeta = {
  inputTokens?: number
  cachedInputTokens?: number
  outputTokens?: number
  minimalProfileRejected?: boolean
}

function buildMeta(
  usage: CodexUsage | null | undefined,
): CodexMeta | undefined {
  const meta: CodexMeta = {}
  if (usage && typeof usage.input_tokens === 'number') {
    meta.inputTokens = usage.input_tokens
  }
  if (usage && typeof usage.cached_input_tokens === 'number') {
    meta.cachedInputTokens = usage.cached_input_tokens
  }
  if (usage && typeof usage.output_tokens === 'number') {
    meta.outputTokens = usage.output_tokens
  }
  return Object.keys(meta).length > 0 ? meta : undefined
}
