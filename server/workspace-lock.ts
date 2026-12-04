import { closeSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import locks from 'fs-native-extensions'

export function acquireWorkspaceLock(root: string): () => void {
  mkdirSync(root, { recursive: true })
  const fd = openSync(join(root, '.workspace.lock'), 'a+')
  try {
    if (!locks.tryLock(fd)) {
      throw new Error('文档数据目录正由另一实例使用，请先关闭该实例。')
    }
  } catch (error) {
    closeSync(fd)
    throw error
  }

  // 保留锁文件本身；进程退出时由操作系统自动释放文件锁。
  let released = false
  return () => {
    if (released) return
    released = true
    try {
      locks.unlock(fd)
    } finally {
      closeSync(fd)
    }
  }
}
