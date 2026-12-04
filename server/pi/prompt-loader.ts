import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PromptTemplateItem, SkillSummary } from '../../shared/studio-contract.types.ts'

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))
export const PI_RESOURCE_DIR = join(REPO_ROOT, '.pi')
export const PI_SYSTEM_DIR = join(PI_RESOURCE_DIR, 'system')
export const PI_SKILLS_DIR = join(PI_RESOURCE_DIR, 'skills')
export const PI_PROMPTS_DIR = join(PI_RESOURCE_DIR, 'prompts')

const SYSTEM_FILES = ['角色定位.md', '执行规则.md', '输出规范.md'] as const

const PROFILE_TO_REFERENCE: Record<string, { skill: string; file: string }> = {
  thesis: { skill: 'academic-thesis', file: 'thesis.json' },
  'official-document': { skill: 'official-document', file: 'official-document.json' },
  report: { skill: 'business-report', file: 'report.json' },
  'technical-document': { skill: 'business-report', file: 'technical-document.json' },
  contract: { skill: 'legal-contract', file: 'contract.json' },
}

export const FORMAT_PROFILE_NAMES = Object.keys(PROFILE_TO_REFERENCE)

function parseFrontmatterBlock(raw: string): { meta: Record<string, string>; body: string } {
  const trimmed = raw.replace(/\r\n/gu, '\n')
  if (!trimmed.startsWith('---\n')) {
    return { meta: {}, body: trimmed.trim() }
  }
  const closingIndex = trimmed.indexOf('\n---\n', 4)
  if (closingIndex === -1) {
    return { meta: {}, body: trimmed.trim() }
  }
  const header = trimmed.slice(4, closingIndex)
  const body = trimmed.slice(closingIndex + 5).trim()
  const meta: Record<string, string> = {}
  for (const line of header.split('\n')) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim()
    const value = line.slice(colon + 1).trim().replace(/^["']|["']$/gu, '')
    meta[key] = value
  }
  return { meta, body }
}

export function loadLayeredSystemPrompt(): string {
  const sections: string[] = []
  for (const fileName of SYSTEM_FILES) {
    const fullPath = join(PI_SYSTEM_DIR, fileName)
    if (!existsSync(fullPath)) continue
    const content = readFileSync(fullPath, 'utf8').trim()
    if (content) sections.push(content)
  }
  return sections.join('\n\n')
}

export function listDomainSkills(): SkillSummary[] {
  if (!existsSync(PI_SKILLS_DIR)) return []
  const directories = readdirSync(PI_SKILLS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()

  const skills: SkillSummary[] = []
  for (const dirName of directories) {
    const skillPath = join(PI_SKILLS_DIR, dirName, 'SKILL.md')
    if (!existsSync(skillPath)) continue
    const { meta } = parseFrontmatterBlock(readFileSync(skillPath, 'utf8'))
    const referencesDir = join(PI_SKILLS_DIR, dirName, 'references')
    const references = existsSync(referencesDir)
      ? readdirSync(referencesDir).filter((name) => name.endsWith('.json') || name.endsWith('.md')).sort()
      : []
    skills.push({
      name: meta.name || dirName,
      description: meta.description || '',
      skillPath,
      references,
    })
  }
  return skills
}

export function formatSkillDirectoryHint(skills: SkillSummary[]): string {
  if (!skills.length) return ''
  const lines = skills.map((skill) => {
    const refNote = skill.references.length ? `（参考资料：${skill.references.join(', ')}）` : ''
    return `- ${skill.name}: ${skill.description}${refNote}`
  })
  return [
    '## 可按需查阅的排版规范（通过 read_context 读取）',
    ...lines,
  ].join('\n')
}

export async function readSkillDocument(skillName: string, referenceFile?: string): Promise<Record<string, unknown>> {
  const skills = listDomainSkills()
  const matched = skills.find((item) => item.name === skillName)
  if (!matched) {
    throw Object.assign(new Error(`未知排版规范：${skillName}`), { status: 422 })
  }
  if (!referenceFile) {
    const raw = await readFile(matched.skillPath, 'utf8')
    const { body } = parseFrontmatterBlock(raw)
    return { skill: matched.name, description: matched.description, references: matched.references, content: body }
  }
  if (!matched.references.includes(referenceFile)) {
    throw Object.assign(new Error(`规范 ${skillName} 下不存在参考资料：${referenceFile}`), { status: 422 })
  }
  const refPath = join(PI_SKILLS_DIR, matched.name, 'references', referenceFile)
  const raw = await readFile(refPath, 'utf8')
  const parsed = referenceFile.endsWith('.json') ? JSON.parse(raw) : raw
  return { skill: matched.name, reference: referenceFile, data: parsed }
}

export async function readFormatProfileData(profile: string): Promise<Record<string, unknown>> {
  const mapping = PROFILE_TO_REFERENCE[profile]
  if (!mapping) {
    throw Object.assign(new Error(`未知文档模板：${profile}`), { status: 422 })
  }
  const refPath = join(PI_SKILLS_DIR, mapping.skill, 'references', mapping.file)
  return JSON.parse(await readFile(refPath, 'utf8')) as Record<string, unknown>
}

export function listPromptTemplates(): PromptTemplateItem[] {
  if (!existsSync(PI_PROMPTS_DIR)) return []
  const files = readdirSync(PI_PROMPTS_DIR)
    .filter((name) => name.endsWith('.md'))
    .sort()

  return files.map((fileName) => {
    const filePath = join(PI_PROMPTS_DIR, fileName)
    const { meta, body } = parseFrontmatterBlock(readFileSync(filePath, 'utf8'))
    return {
      name: fileName.slice(0, -3),
      description: meta.description || fileName.slice(0, -3),
      body,
      filePath,
    }
  })
}
