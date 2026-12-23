import { describe, it, expect } from 'vitest'

import type { CliCall } from '../run-cli.js'
import { claudeCode } from './agent.js'

describe('claudeCode', () => {
  it.each([
    { kind: 'violation', reason: 'no test' },
    { kind: 'pass', reason: 'looks fine' },
  ])('returns the $kind verdict in the CLI result', async (expected) => {
    const client = claudeCode(fakeCli({ result: JSON.stringify(expected) }))

    const verdict = await client.reason('some prompt')

    expect(verdict).toEqual(expected)
  })

  it('sends the prompt on stdin to the claude CLI in print mode', async () => {
    const cli = captureCli()

    await claudeCode(cli.deps).reason('the rule prompt')

    expect(cli.last.executable).toBe('/found/claude')
    expect(cli.last.input).toBe('the rule prompt')
    expect(cli.last.args.slice(0, 3)).toEqual(['-p', '--output-format', 'json'])
  })

  it.each([
    ['answers in a single turn', '--max-turns', '1'],
    ['runs with extended thinking off for speed', '--thinking', 'disabled'],
    ["leaves Claude Code's own system prompt out", '--system-prompt', ''],
    ['has no built-in tools', '--tools', ''],
    ['is denied any tool call', '--permission-mode', 'dontAsk'],
  ])('%s', async (_, flag, value) => {
    const cli = captureCli()

    await claudeCode(cli.deps).reason('prompt')

    expect(valueOf(cli.last.args, flag)).toBe(value)
  })

  it.each([
    ['does not inherit user or project settings', '--setting-sources='],
    ['loads no MCP servers or account connectors', '--strict-mcp-config'],
    ['leaves no session in the project history', '--no-session-persistence'],
  ])('%s', async (_, flag) => {
    const cli = captureCli()

    await claudeCode(cli.deps).reason('prompt')

    expect(cli.last.args).toContain(flag)
  })

  it('turns off side calls, and auto-memory so the supervised agent cannot steer its validator', async () => {
    const cli = captureCli()

    await claudeCode(cli.deps).reason('prompt')

    expect(JSON.parse(valueOf(cli.last.args, '--settings') ?? '')).toEqual({
      autoMemoryEnabled: false,
      env: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
    })
  })

  it('parses a verdict from a fenced code block', async () => {
    const client = claudeCode(
      fakeCli({ result: '```json\n{"kind":"pass","reason":"fine"}\n```' }),
    )

    const verdict = await client.reason('prompt')

    expect(verdict).toEqual({ kind: 'pass', reason: 'fine' })
  })

  it.each([
    ['is not valid JSON', 'not valid json at all', /could not parse/],
    [
      'is neither pass nor violation',
      '{"kind":"maybe","reason":"unsure"}',
      /unexpected shape/,
    ],
    ['is not a string', { oops: 'an object' }, /expected string result/],
  ])('blocks when the response %s', async (_, result, reason) => {
    const verdict = await claudeCode(fakeCli({ result })).reason('prompt')

    expect(verdict.kind).toBe('violation')
    expect(verdict.reason).toMatch(reason)
  })

  it('blocks with the message of a run the CLI marks as an error', async () => {
    const client = claudeCode(
      fakeCli({ result: 'Not logged in', is_error: true }, 'code 1'),
    )

    const verdict = await client.reason('prompt')

    expect(verdict).toEqual({
      kind: 'violation',
      reason: 'the claude CLI failed: Not logged in',
    })
  })

  it('names the kind of error when the CLI gives no message', async () => {
    const client = claudeCode(
      fakeCli({ subtype: 'error_max_turns', result: undefined }, 'code 1'),
    )

    const verdict = await client.reason('prompt')

    expect(verdict).toEqual({
      kind: 'violation',
      reason: 'the claude CLI failed: error_max_turns',
    })
  })

  it('blocks with the exit code and stderr when the CLI prints no result', async () => {
    const client = claudeCode({
      findCli: () => '/found/claude',
      runCli: () =>
        Promise.resolve({
          stdout: 'plain text\n',
          stderr: "error: unknown option '--thinking'",
          exit: 'code 1',
        }),
    })

    const verdict = await client.reason('prompt')

    expect(verdict).toEqual({
      kind: 'violation',
      reason:
        "the claude CLI exited with code 1: error: unknown option '--thinking'",
    })
  })

  it('finds the result among other lines the CLI prints', async () => {
    const { stdout } = printed({ result: '{"kind":"pass","reason":"ok"}' })
    const client = claudeCode({
      findCli: () => '/found/claude',
      runCli: () =>
        Promise.resolve({
          stdout: `[notice] {"model":"x"}\n{"type":"system"}\n${stdout}`,
          stderr: '',
        }),
    })

    const verdict = await client.reason('prompt')

    expect(verdict).toEqual({ kind: 'pass', reason: 'ok' })
  })

  it('looks up the CLI its `executable` option names', async () => {
    const cli = captureCli()
    const client = claudeCode({
      ...cli.deps,
      executable: 'project',
      findCli: (name, executable) => `/${executable}/${name}`,
    })

    await client.reason('prompt')

    expect(cli.last.executable).toBe('/project/claude')
  })

  it('blocks the action when there is no claude CLI to run', async () => {
    const client = claudeCode({
      ...fakeCli({}),
      findCli: () => {
        throw new Error('no `claude` CLI found')
      },
    })

    const verdict = await client.reason('prompt')

    expect(verdict).toEqual({
      kind: 'violation',
      reason: 'no `claude` CLI found',
    })
  })

  it('asks for the configured model at the configured effort', async () => {
    const cli = captureCli()
    const client = claudeCode({ ...cli.deps, model: 'opus', effort: 'xhigh' })

    await client.reason('prompt')

    expect(valueOf(cli.last.args, '--model')).toBe('opus')
    expect(valueOf(cli.last.args, '--effort')).toBe('xhigh')
  })

  it("keeps the CLI's own model, effort and prompt caching when none is configured", async () => {
    const cli = captureCli()

    await claudeCode(cli.deps).reason('prompt')

    expect(cli.last.args).not.toContain('--model')
    expect(cli.last.args).not.toContain('--effort')
    expect(cli.last.env).toBeUndefined()
  })

  it('turns prompt caching off in the CLI environment', async () => {
    const cli = captureCli()

    await claudeCode({ ...cli.deps, promptCaching: false }).reason('prompt')

    expect(cli.last.env).toEqual({ DISABLE_PROMPT_CACHING: '1' })
  })

  it('records no meta when the result carries no modelUsage ledger', async () => {
    const client = claudeCode(
      fakeCli({ usage: { input_tokens: 204, output_tokens: 19 } }),
    )

    const verdict = await client.reason('prompt')

    expect(verdict.meta).toBeUndefined()
  })

  it('records one usage row per model from the modelUsage ledger', async () => {
    // real results carry aggregate `usage` alongside `modelUsage`
    const client = claudeCode(
      fakeCli({
        usage: { input_tokens: 204, output_tokens: 19 },
        modelUsage: {
          'claude-haiku-4-5-20251001': {
            inputTokens: 542,
            outputTokens: 14,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            webSearchRequests: 0,
            costUSD: 0.000612,
            contextWindow: 200000,
            maxOutputTokens: 32000,
          },
          'claude-opus-4-8': {
            inputTokens: 204,
            outputTokens: 19,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 4161,
            webSearchRequests: 0,
            costUSD: 0.001495,
            contextWindow: 1000000,
            maxOutputTokens: 64000,
          },
        },
      }),
    )

    const verdict = await client.reason('prompt')

    expect(verdict.meta).toEqual({
      models: [
        {
          model: 'claude-haiku-4-5-20251001',
          inputTokens: 542,
          outputTokens: 14,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        },
        {
          model: 'claude-opus-4-8',
          inputTokens: 204,
          outputTokens: 19,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 4161,
        },
      ],
    })
  })
})

function valueOf(args: readonly string[], flag: string): string | undefined {
  const at = args.indexOf(flag)
  return at === -1 ? undefined : args[at + 1]
}

function captureCli() {
  const calls: CliCall[] = []
  return {
    deps: {
      findCli: () => '/found/claude',
      runCli: (call: CliCall) => {
        calls.push(call)
        return Promise.resolve(printed({}))
      },
    },
    get last(): CliCall {
      const call = calls.at(-1)
      if (!call) throw new Error('the CLI was not run')
      return call
    },
  }
}

/** Dependencies whose CLI prints one result message with these fields. */
function fakeCli(message: Record<string, unknown>, exit?: string) {
  return {
    findCli: () => '/found/claude',
    runCli: () => Promise.resolve({ ...printed(message), exit }),
  }
}

function printed(message: Record<string, unknown>) {
  const result = {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: '{"kind":"pass","reason":""}',
    ...message,
  }
  return { stdout: JSON.stringify(result) + '\n', stderr: '' }
}
