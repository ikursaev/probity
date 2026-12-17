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

import type { ModelReasoningEffort, ThreadOptions } from '@openai/codex-sdk'

import type { Agent } from '../../types.js'
import { type FindCli, resolveExecutable } from '../find-system-cli.js'
import { toVerdict } from '../to-verdict.js'

type CodexLike = {
  startThread(options?: ThreadOptions): {
    run(input: string): Promise<{
      finalResponse: string
      usage?: CodexUsage | null
    }>
  }
}

/**
 * How the Codex validator runs. With nothing set it runs on the CLI
 * the Codex SDK bundles.
 *
 * - `executable` — the `codex` CLI to run instead of the bundled one:
 *   a path, or `'system'` for the one installed on PATH (a copy in the
 *   project's `node_modules` does not count). A missing system CLI
 *   blocks the action rather than falling back to the bundled one.
 * - `model` — the model to ask, as `codex --model` takes it. Left out,
 *   it is the CLI's configured default.
 * - `reasoningEffort` — the reasoning effort, as the CLI's
 *   `model_reasoning_effort` setting takes it. Left out, it is
 *   `'low'`, whatever the user's Codex config sets for their own
 *   sessions: the validator answers one short question per checked
 *   action, and the Claude Code validator runs with thinking off for
 *   the same latency reason. Not `'minimal'`: newer models such as
 *   gpt-6.1-sol reject it, and a rejected request blocks the action.
 * - `config` — Codex config overrides, a nested object the SDK flattens
 *   into `--config key=value` flags. Left out, the validator runs a
 *   minimal profile (`MINIMAL_PROFILE` plus the instructions file):
 *   Codex's base instructions, the project's AGENTS.md and developer
 *   text, the multi-agent, environment, permissions and collaboration
 *   messages, the apps listing and the skills block are left out of the
 *   prompt, because a validator run answers one short question and none
 *   of them reaches the verdict. A configured key wins over the profile;
 *   nested objects merge key by key.
 */
export type CodexOptions = {
  executable?: string
  model?: string
  reasoningEffort?: ModelReasoningEffort
  config?: CodexConfig
}

type CodexDeps = {
  codex?: CodexLike
  findCli?: FindCli
  createCodex?: (options: {
    codexPathOverride?: string
    config?: CodexConfig
  }) => CodexLike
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
  return {
    reason: (prompt) =>
      toVerdict(async () => {
        const instance = deps.codex ?? (await createInstance(deps))
        const thread = instance.startThread({
          skipGitRepoCheck: true,
          sandboxMode: 'read-only',
          approvalPolicy: 'never',
          networkAccessEnabled: false,
          webSearchEnabled: false,
          ...(deps.model === undefined ? {} : { model: deps.model }),
          modelReasoningEffort: deps.reasoningEffort ?? 'low',
        })
        const turn = await thread.run(prompt)
        const meta = buildMeta(turn.usage)
        return meta
          ? { text: turn.finalResponse, meta }
          : { text: turn.finalResponse }
      }),
  }
}

function minimalProfile(tmpDir: string): CodexConfig {
  return {
    ...MINIMAL_PROFILE,
    model_instructions_file: materializeInstructions(tmpDir),
  }
}

/**
 * The Codex config the validator runs with when `config` is not set:
 * `MINIMAL_PROFILE` plus `model_instructions_file`, with the file
 * written. For a consumer that wants to check the profile against its
 * own Codex setup.
 */
export function codexMinimalProfile(): Record<string, unknown> {
  return minimalProfile(tmpdir())
}

async function createInstance(
  deps: CodexDeps & CodexOptions,
): Promise<CodexLike> {
  const executable = resolveExecutable('codex', deps)
  const config = mergeConfig(
    minimalProfile(deps.tmpDir ?? tmpdir()),
    deps.config ?? {},
  )
  const options =
    executable === undefined
      ? { config }
      : { codexPathOverride: executable, config }
  if (deps.createCodex) return deps.createCodex(options)
  const mod = await import('@openai/codex-sdk')
  return new mod.Codex(options)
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
