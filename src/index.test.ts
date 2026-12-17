import { existsSync, readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { codexMinimalProfile } from './index.js'

describe('package entry', () => {
  it('exports the Codex validator profile with its instructions file in place', () => {
    const profile = codexMinimalProfile()

    expect(profile).toMatchObject({
      project_doc_max_bytes: 0,
      developer_instructions: '',
      agents: { enabled: false },
      include_environment_context: false,
      include_permissions_instructions: false,
      include_apps_instructions: false,
      include_collaboration_mode_instructions: false,
      features: { apps: false },
    })
    const file = profile.model_instructions_file
    expect(typeof file === 'string' && existsSync(file)).toBe(true)
    expect(readFileSync(String(file), 'utf8')).toMatch(
      /^You judge one pending code change/,
    )
  })
})
