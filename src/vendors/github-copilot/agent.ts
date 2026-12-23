import type { PermissionHandler } from '@github/copilot-sdk'

import type { Agent } from '../../types.js'
import { toVerdict } from '../to-verdict.js'

type SessionConfig = {
  availableTools?: string[]
  onPermissionRequest?: PermissionHandler
}

type CopilotClientLike = {
  start(): Promise<void>
  createSession(config: SessionConfig): Promise<{
    sendAndWait(args: { prompt: string }): Promise<
      | {
          data: {
            content: string
            outputTokens?: number
          }
        }
      | undefined
    >
  }>
  stop(): Promise<unknown>
}

export function githubCopilot(
  deps: {
    client?: CopilotClientLike
    onPermissionRequest?: PermissionHandler
    loadSdk?: () => Promise<CopilotSdk>
  } = {},
): Agent {
  return {
    reason: (prompt) =>
      toVerdict(async () => {
        const { client, onPermissionRequest } = await resolveClient(deps)
        await client.start()
        const session = await client.createSession({
          availableTools: [],
          ...(onPermissionRequest && { onPermissionRequest }),
        })
        const event = await session.sendAndWait({ prompt })
        await client.stop()
        if (!event) {
          throw new Error(
            'no response from copilot: sendAndWait returned undefined',
          )
        }
        const meta = buildMeta(event.data.outputTokens)
        return meta
          ? { text: event.data.content, meta }
          : { text: event.data.content }
      }),
  }
}

type CopilotMeta = {
  outputTokens?: number
}

function buildMeta(outputTokens: number | undefined): CopilotMeta | undefined {
  if (typeof outputTokens !== 'number') return undefined
  return { outputTokens }
}

async function resolveClient(deps: {
  client?: CopilotClientLike
  onPermissionRequest?: PermissionHandler
  loadSdk?: () => Promise<CopilotSdk>
}): Promise<{
  client: CopilotClientLike
  onPermissionRequest?: PermissionHandler
}> {
  if (deps.client) {
    return {
      client: deps.client,
      ...(deps.onPermissionRequest && {
        onPermissionRequest: deps.onPermissionRequest,
      }),
    }
  }
  const mod = await loadInstalledSdk(deps.loadSdk ?? importSdk)
  return {
    client: new mod.CopilotClient({}),
    onPermissionRequest: deps.onPermissionRequest ?? mod.approveAll,
  }
}

type CopilotSdk = typeof import('@github/copilot-sdk')

const importSdk = (): Promise<CopilotSdk> => import('@github/copilot-sdk')

/**
 * The SDK is an optional peer dependency: it brings its own copy of the
 * Copilot CLI (about 280 MB), which only Copilot users need.
 */
async function loadInstalledSdk(
  load: () => Promise<CopilotSdk>,
): Promise<CopilotSdk> {
  try {
    return await load()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ERR_MODULE_NOT_FOUND') {
      throw error
    }
    throw new Error(
      'the GitHub Copilot validator needs `@github/copilot-sdk`, which ' +
        'Probity does not install by itself: run ' +
        '`npm install -D @github/copilot-sdk` (with `-g` instead of `-D` ' +
        'if Probity is installed globally)',
      { cause: error },
    )
  }
}
