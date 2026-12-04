import type { IncomingMessage, Server, ServerResponse } from 'node:http'

export declare const workspaceStorageRoots: string[]

export declare function createApiMiddleware(options?: {
  staticRoot?: string | null
}): (req: IncomingMessage, res: ServerResponse, next?: () => void) => Promise<void>

export declare function lockDocumentWorkspace(): () => void

export declare function startServer(options?: {
  port?: number
  staticRoot?: string | null
}): Server
