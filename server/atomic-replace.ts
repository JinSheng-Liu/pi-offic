import { rename } from 'node:fs/promises'
import { setTimeout } from 'node:timers/promises'

export interface AtomicReplaceOptions {
  move?: typeof rename
  wait?: (delayMs: number) => Promise<unknown>
  platform?: NodeJS.Platform
}

const WINDOWS_TRANSIENT_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])

// Windows 文件读取器或杀毒软件可能短暂占用目标文件。
// 切勿先删除旧文件：替换失败时必须保证原有元数据仍可读。
export async function atomicReplace(
  source: string,
  target: string,
  options: AtomicReplaceOptions = {},
): Promise<void> {
  const move = options.move ?? rename
  const wait = options.wait ?? setTimeout
  const platform = options.platform ?? process.platform

  for (let attempt = 0; ; attempt++) {
    try {
      await move(source, target)
      return
    } catch (error: any) {
      if (platform !== 'win32' || !WINDOWS_TRANSIENT_CODES.has(error?.code) || attempt >= 4) {
        throw error
      }
      await wait(25 * 2 ** attempt)
    }
  }
}
