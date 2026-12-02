import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export function acquireWorkspaceLock(root) {
  mkdirSync(root, { recursive: true })
  const database = new DatabaseSync(join(root, '.workspace-lock.sqlite'))
  try {
    // 由操作系统在进程退出时释放锁，异常退出也可重新启动。
    database.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE')
  } catch (error) {
    database.close()
    if ((error.errcode & 0xff) === 5 || (error.errcode & 0xff) === 6)
      throw new Error('文档数据目录正由另一实例使用，请先关闭该实例。', { cause: error })
    throw error
  }
  return () => database.close()
}
