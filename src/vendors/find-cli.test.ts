import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import { describe, it, expect } from 'vitest'

import { findCli } from './find-cli.js'

describe('findCli', () => {
  it('returns the first installed CLI with that name on the search path', () => {
    const { root, project } = layout()
    const first = executable(dir(root, 'first'), 'claude')
    executable(dir(root, 'second'), 'claude')

    const found = findCli('claude', undefined, {
      searchPath: [
        dir(root, 'empty'),
        join(root, 'first'),
        join(root, 'second'),
      ].join(delimiter),
      projectRoot: project,
    })

    expect(found).toBe(first)
  })

  it('prefers the installed CLI over a project copy that npm put first on PATH', () => {
    const { root, project } = layout()
    const local = executable(binOf(project), 'codex')
    const installed = executable(dir(root, 'bin'), 'codex')
    const options = {
      searchPath: [binOf(project), join(root, 'bin')].join(delimiter),
      projectRoot: project,
    }

    expect(findCli('codex', undefined, options)).toBe(installed)
    expect(findCli('codex', 'system', options)).toBe(installed)
    expect(findCli('codex', 'project', options)).toBe(local)
  })

  it('uses the project copy when no CLI is installed', () => {
    const { root, project } = layout()
    const local = executable(binOf(project), 'codex')

    const found = findCli('codex', undefined, {
      searchPath: dir(root, 'empty'),
      projectRoot: project,
    })

    expect(found).toBe(local)
  })

  it('finds the project copy from a folder inside the project', () => {
    const { root, project } = layout()
    const local = executable(binOf(project), 'codex')

    const found = findCli('codex', 'project', {
      searchPath: dir(root, 'empty'),
      projectRoot: dir(project, join('packages', 'app')),
    })

    expect(found).toBe(local)
  })

  it('takes any other value as the path to run', () => {
    expect(findCli('claude', '/opt/claude/bin/claude')).toBe(
      '/opt/claude/bin/claude',
    )
  })

  it('says how to get a CLI when there is neither an installed one nor a project copy', () => {
    const { root, project } = layout()

    const find = () =>
      findCli('codex', undefined, {
        searchPath: dir(root, 'empty'),
        projectRoot: project,
      })

    expect(find).toThrow(
      /no `codex` CLI found.*install it.*npm install -D @openai\/codex/s,
    )
  })

  it("does not fall back to the project copy for 'system'", () => {
    const { project } = layout()
    executable(binOf(project), 'claude')

    const find = () =>
      findCli('claude', 'system', {
        searchPath: binOf(project),
        projectRoot: project,
      })

    expect(find).toThrow(/no installed `claude` CLI on PATH/)
  })

  it("does not fall back to the installed CLI for 'project'", () => {
    const { root, project } = layout()
    executable(dir(root, 'bin'), 'claude')

    const find = () =>
      findCli('claude', 'project', {
        searchPath: join(root, 'bin'),
        projectRoot: project,
      })

    expect(find).toThrow(
      /no `claude` CLI in the project's node_modules.*npm install -D @anthropic-ai\/claude-code/s,
    )
  })
})

function layout(): { root: string; project: string } {
  const root = mkdtempSync(join(tmpdir(), 'probity-cli-'))
  return { root, project: dir(root, 'project') }
}

function binOf(project: string): string {
  return dir(project, join('node_modules', '.bin'))
}

function dir(root: string, name: string): string {
  const path = join(root, name)
  mkdirSync(path, { recursive: true })
  return path
}

function executable(directory: string, name: string): string {
  const path = join(directory, name)
  writeFileSync(path, '#!/bin/sh\n')
  chmodSync(path, 0o755)
  return path
}
