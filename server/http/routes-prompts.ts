import type { IncomingMessage, ServerResponse } from 'node:http'
import { listDomainSkills, listPromptTemplates } from '../pi/prompt-loader.ts'
import { API_PREFIX, sendJson } from './http-utils.ts'

export function handlePromptAndSkillRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): boolean {
  if (req.method === 'GET' && pathname === `${API_PREFIX}/prompts`) {
    const prompts = listPromptTemplates().map(({ name, description, body }) => ({
      name,
      description,
      body,
    }))
    sendJson(res, 200, { prompts })
    return true
  }

  if (req.method === 'GET' && pathname === `${API_PREFIX}/skills`) {
    const skills = listDomainSkills().map(({ name, description, references }) => ({
      name,
      description,
      references,
    }))
    sendJson(res, 200, { skills })
    return true
  }

  return false
}
