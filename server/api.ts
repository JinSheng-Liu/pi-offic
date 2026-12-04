import { createStudioServerRuntime } from './http/workspace.ts'

export const {
  workspaceStorageRoots,
  createApiMiddleware,
  lockDocumentWorkspace,
  startServer,
} = createStudioServerRuntime()
