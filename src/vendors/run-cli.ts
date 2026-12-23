import { spawn } from 'node:child_process'
import { text } from 'node:stream/consumers'

export type CliCall = {
  executable: string
  args: readonly string[]
  input: string
  /** Variables set on top of this process's environment. */
  env?: Record<string, string>
}

export type CliResult = {
  stdout: string
  stderr: string
  /** What went wrong at exit (`code 1`, `signal SIGTERM`); unset for a clean run. */
  exit?: string | undefined
}

export type RunCli = (call: CliCall) => Promise<CliResult>

/**
 * Runs a vendor CLI once: the input goes to its stdin (a prompt can be
 * longer than an argument may be), and its whole output comes back when
 * it exits. The environment carries the login the CLI runs on. Rejects
 * only when the CLI cannot be started; what a failed exit means is the
 * vendor's to decide.
 */
export const runCli: RunCli = async ({ executable, args, input, env }) => {
  const child = spawn(executable, args, { env: { ...process.env, ...env } })
  const exited = new Promise<string | undefined>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => {
      if (signal) resolve(`signal ${signal}`)
      else resolve(code === 0 ? undefined : `code ${code}`)
    })
  })
  // A CLI that quits early closes its stdin; its exit code tells why.
  child.stdin.on('error', () => {})
  child.stdin.end(input)
  const [exit, stdout, stderr] = await Promise.all([
    exited,
    text(child.stdout),
    text(child.stderr),
  ])
  return { stdout, stderr, exit }
}
