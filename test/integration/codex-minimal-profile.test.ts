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
 */
const codexPath = findInstalledCodex()

describe.skipIf(codexPath === undefined)(
  'codex minimal profile (integration)',
  () => {
    it('drops Codex base instructions, AGENTS.md and multi-agent text from the prompt', async () => {
      const sandbox = await createSandbox({
        'AGENTS.md':
          '# Project rules\nFIXTURE-AGENTS-MARKER: always be polite.\n',
      })

      const plain = promptInput(sandbox.path, [])
      const slim = promptInput(
        sandbox.path,
        flattenConfig(codexMinimalProfile()),
      )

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

function promptInput(cwd: string, flags: string[]): string {
  return execFileSync(
    codexPath ?? 'codex',
    ['debug', 'prompt-input', ...flags, 'x'],
    { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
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
