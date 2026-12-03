import { readFile } from 'node:fs/promises'
import { problem } from '../package.mjs'

export const formatProfiles = ['thesis', 'contract', 'official-document', 'report', 'technical-document']

export async function readFormatProfile(profile) {
  if (!formatProfiles.includes(profile)) throw problem('未知文档模板', 422)
  const url = new URL('../../../docs/skills/docx-formatting/templates/' + profile + '.json', import.meta.url)
  return JSON.parse(await readFile(url, 'utf8'))
}
