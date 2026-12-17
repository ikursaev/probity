import { execFileSync } from 'node:child_process'

import { describe, expect, it } from 'vitest'

import { codexMinimalProfile } from '../../src/index.js'
import { findSystemCli } from '../../src/vendors/find-system-cli.js'
import { createSandbox } from '../helpers/sandbox.js'

/**
 * Runs `codex debug prompt-input`, which renders the model-visible input
 * of a session without calling a model, and checks what the validator's
 * minimal profile leaves out of it. It runs on the installed CLI, not
 * the copy under `node_modules/.bin` that npm puts first on PATH, and is
 * skipped when none is installed. The bundled CLI's `prompt-input` does
 * not list its base instructions, so it cannot show the difference.
 *
 * Both runs use an empty `CODEX_HOME`, so the user's own Codex config
 * (skills, plugins, profiles) cannot change what the comparison sees,
 * and the test skips itself when the plain output does not list
 * "You are Codex" (older CLIs leave the base instructions out).
 */
const codexPath = findInstalledCodex()

describe.skipIf(codexPath === undefined)(
  'codex minimal profile (integration)',
  () => {
    it('drops Codex base instructions, AGENTS.md, multi-agent text and the shell tool from the prompt', async (context) => {
      const sandbox = await createSandbox({
        project: {
          'AGENTS.md':
            '# Project rules\nFIXTURE-AGENTS-MARKER: always be polite.\n',
        },
        'codex-home': {},
      })
      const cwd = sandbox.getPath('project')
      const env = { ...process.env, CODEX_HOME: sandbox.getPath('codex-home') }

      const plain = promptInput(cwd, env, [])
      if (!plain.includes('You are Codex')) {
        context.skip(
          'this Codex CLI does not list its base instructions in prompt-input',
        )
      }
      const slim = promptInput(cwd, env, flattenConfig(codexMinimalProfile()))

      // the fixture and the check mean something only if the plain run shows them
      expect(plain).toContain('You are Codex')
      expect(plain).toContain('# AGENTS.md instructions')
      expect(plain).toContain('FIXTURE-AGENTS-MARKER')
      expect(plain).toContain('<multi_agent_role>')
      expect(slim).not.toContain('You are Codex')
      expect(slim).not.toContain('# AGENTS.md instructions')
      expect(slim).not.toContain('FIXTURE-AGENTS-MARKER')
      expect(slim).not.toContain('<multi_agent_role>')
      expect(slim).toContain('You judge one pending code change')
      // the shell and image tools are in the plain input if this CLI lists tool declarations at all
      for (const tool of ['write_stdin', 'view_image']) {
        if (plain.includes(tool)) expect(slim).not.toContain(tool)
      }
      expect(slim.length).toBeLessThan(plain.length / 2)
    })
  },
)

function findInstalledCodex(): string | undefined {
  try {
    return findSystemCli('codex', {
      searchPath: process.env.PATH,
      projectRoot: process.cwd(),
    })
  } catch {
    return undefined
  }
}

function promptInput(
  cwd: string,
  env: NodeJS.ProcessEnv,
  flags: string[],
): string {
  return execFileSync(
    codexPath ?? 'codex',
    ['debug', 'prompt-input', ...flags, 'x'],
    {
      cwd,
      env,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
}

/**
 * Flattens a nested config into `--config key=value` flags the way
 * `@openai/codex-sdk` does: dotted paths, TOML values.
 */
function flattenConfig(config: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(config).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key
    if (typeof value === 'object' && value !== null) {
      return flattenConfig(value as Record<string, unknown>, path)
    }
    return ['--config', `${path}=${JSON.stringify(value)}`]
  })
}
