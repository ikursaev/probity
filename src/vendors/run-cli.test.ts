import { describe, it, expect } from 'vitest'

import { runCli } from './run-cli.js'

describe('runCli', () => {
  it('feeds the input on stdin and returns what the CLI wrote and its exit code', async () => {
    const result = await runCli({
      executable: process.execPath,
      args: [
        '-e',
        'process.stdin.on("data", (d) => process.stdout.write("got " + d));' +
          'process.stderr.write("note"); process.exitCode = 3',
      ],
      input: 'the prompt',
    })

    expect(result).toEqual({
      stdout: 'got the prompt',
      stderr: 'note',
      exit: 'code 3',
    })
  })

  it('reports no exit problem for a clean run', async () => {
    const result = await runCli({
      executable: process.execPath,
      args: ['-e', ''],
      input: '',
    })

    expect(result.exit).toBeUndefined()
  })

  it('names the signal that ended the CLI', async () => {
    const result = await runCli({
      executable: process.execPath,
      args: [
        '-e',
        'process.kill(process.pid, "SIGKILL"); setTimeout(() => {}, 1e4)',
      ],
      input: '',
    })

    expect(result.exit).toBe('signal SIGKILL')
  })

  it('returns the exit code of a CLI that quits without reading a large input', async () => {
    const result = await runCli({
      executable: process.execPath,
      args: ['-e', 'process.stdin.destroy(); process.exit(4)'],
      input: 'x'.repeat(4 * 1024 * 1024),
    })

    expect(result.exit).toBe('code 4')
  })

  it('adds the given variables to the environment and keeps the rest', async () => {
    const result = await runCli({
      executable: process.execPath,
      args: ['-e', 'console.log(process.env.ADDED, "PATH" in process.env)'],
      input: '',
      env: { ADDED: '1' },
    })

    expect(result.stdout.trim()).toBe('1 true')
  })

  it('rejects when the executable cannot be started', async () => {
    const run = runCli({ executable: '/no/such/cli', args: [], input: 'x' })

    await expect(run).rejects.toThrow(/\/no\/such\/cli/)
  })
})
