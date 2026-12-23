import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join, resolve, sep } from 'node:path'

/** The CLIs a validator can run on, and the npm package of each. */
const PACKAGES = {
  claude: '@anthropic-ai/claude-code',
  codex: '@openai/codex',
} as const

export type CliName = keyof typeof PACKAGES

type SearchOptions = {
  searchPath?: string | undefined
  projectRoot?: string
}

export type FindCli = (name: CliName, executable: string | undefined) => string

/**
 * Turns a validator's `executable` option into the path to run.
 * Probity ships no CLI of its own; it runs on one the user already has.
 *
 * - `undefined`: the installed CLI, or the project's copy when none is
 *   installed.
 * - `'system'`: the installed CLI only.
 * - `'project'`: the project's copy only, for a pinned version.
 * - anything else: a path, taken as given.
 *
 * Throws, saying what to install, when there is nothing to run; the
 * validator turns that into a block.
 */
export function findCli(
  name: CliName,
  executable: string | undefined,
  options: SearchOptions = {},
): string {
  const searchPath = options.searchPath ?? process.env.PATH ?? ''
  const projectRoot = options.projectRoot ?? process.cwd()
  const addCopy = `npm install -D ${PACKAGES[name]}`

  if (executable === undefined) {
    return (
      findInstalled(name, searchPath, projectRoot) ??
      findProjectCopy(name, projectRoot) ??
      fail(
        `no \`${name}\` CLI found for the validator: install it so that ` +
          `it is on PATH, or add a copy to the project with \`${addCopy}\``,
      )
    )
  }
  if (executable === 'system') {
    return (
      findInstalled(name, searchPath, projectRoot) ??
      fail(
        `no installed \`${name}\` CLI on PATH outside the project's ` +
          "node_modules: install it, or set `executable: 'project'` and " +
          `run \`${addCopy}\``,
      )
    )
  }
  if (executable === 'project') {
    return (
      findProjectCopy(name, projectRoot) ??
      fail(
        `no \`${name}\` CLI in the project's node_modules: run ` +
          `\`${addCopy}\`, or drop the \`executable\` option to use the ` +
          'installed one',
      )
    )
  }
  return executable
}

/**
 * Walks the search path the way a shell would. A copy under the
 * project's own `node_modules` is not an installed CLI (package
 * managers put `node_modules/.bin` on the path of the scripts they
 * run), so it is skipped; links are resolved first, because `.bin`
 * entries are links into the package.
 */
function findInstalled(
  name: string,
  searchPath: string,
  projectRoot: string,
): string | undefined {
  const local = realPath(join(projectRoot, 'node_modules'))
  for (const directory of searchPath.split(delimiter)) {
    if (!isAbsolute(directory)) continue
    const candidate = resolve(directory, name)
    if (!isExecutableFile(candidate)) continue
    const target = realPath(candidate)
    if (target === local || target.startsWith(local + sep)) continue
    return candidate
  }
  return undefined
}

/** Looks in `node_modules/.bin` of the folder and of each one above it. */
function findProjectCopy(name: string, start: string): string | undefined {
  let directory = resolve(start)
  while (true) {
    const candidate = join(directory, 'node_modules', '.bin', name)
    if (isExecutableFile(candidate)) return candidate
    const parent = dirname(directory)
    if (parent === directory) return undefined
    directory = parent
  }
}

function fail(message: string): never {
  throw new Error(message)
}

function realPath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}
