import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicReplace } from './atomic-replace.ts'
import { problem } from './document/package.ts'
import {
  checkTemplateId,
  layoutTemplateSchema,
  normalizeTemplateRecord,
  validateTemplate,
} from './template-validator.ts'

export { checkTemplateId, layoutTemplateSchema, validateTemplate }

export class LayoutTemplateStore {
  readonly root: string
  private readonly writing = new Set<string>()

  constructor(root: string) {
    this.root = root
  }

  path(id: string): string {
    return join(this.root, `${checkTemplateId(id)}.json`)
  }

  async read(id: string): Promise<Record<string, any>> {
    try {
      return normalizeTemplateRecord(JSON.parse(await readFile(this.path(id), 'utf8')))
    } catch (error: any) {
      if (error.code === 'ENOENT') throw problem('模板已删除或不存在', 404)
      throw error
    }
  }

  async list(): Promise<Array<Record<string, any>>> {
    const names = await readdir(this.root).catch((error: any) => {
      if (error.code === 'ENOENT') return []
      throw error
    })

    const templates = await Promise.all(
      names
        .filter((name) => /^[0-9a-f-]{36}\.json$/u.test(name))
        .map(async (name) => {
          try {
            return await this.read(name.slice(0, -5))
          } catch (error: any) {
            if (error.status !== 404) throw error
            return null
          }
        }),
    )

    return templates
      .filter((item): item is Record<string, any> => Boolean(item))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  }

  async save(input: Record<string, any>, id?: string, version?: number): Promise<Record<string, any>> {
    const data = validateTemplate(input)
    const updating = id !== undefined
    const targetId = id ?? randomUUID()

    return this.change(targetId, async () => {
      const previous = updating ? await this.requireVersion(targetId, version) : null
      const template = {
        ...data,
        id: targetId,
        schemaVersion: layoutTemplateSchema,
        version: (version ?? 0) + 1,
        updatedAt: new Date().toISOString(),
        ...(!data.frontMatterSource && previous?.frontMatterSource
          ? { frontMatterSource: previous.frontMatterSource }
          : {}),
        ...(previous?.legacyRules ? { legacyRules: previous.legacyRules } : {}),
      }

      await mkdir(this.root, { recursive: true })
      const temporaryPath = join(this.root, `${randomUUID()}.tmp`)
      try {
        await writeFile(temporaryPath, JSON.stringify(template, null, 2), { encoding: 'utf8', flag: 'wx' })
        await atomicReplace(temporaryPath, this.path(targetId))
      } finally {
        await unlink(temporaryPath).catch((error: any) => {
          if (error.code !== 'ENOENT') throw error
        })
      }
      return template
    })
  }

  async remove(id: string, version: number): Promise<void> {
    await this.change(id, async () => {
      await this.requireVersion(id, version)
      await unlink(this.path(id))
    })
  }

  async requireVersion(id: string, version?: number): Promise<Record<string, any>> {
    if (!Number.isSafeInteger(version) || (version as number) < 1) {
      throw problem('模板版本无效')
    }
    const template = await this.read(id)
    if (template.version !== version) {
      throw problem('模板已更新，请重新选择当前版本', 409)
    }
    return template
  }

  private async change<T>(id: string, operation: () => Promise<T>): Promise<T> {
    checkTemplateId(id)
    if (this.writing.has(id)) throw problem('模板正在保存，请重试', 409)
    this.writing.add(id)
    try {
      return await operation()
    } finally {
      this.writing.delete(id)
    }
  }
}
