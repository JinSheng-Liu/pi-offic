// 始终直接应用最新工作稿，不积压已过期的历史修订队列。
export function createDraftRefreshQueue(load: () => Promise<void>, needsRefresh: () => boolean) {
  let running: Promise<void> | undefined
  return () => {
    running ??= Promise.resolve().then(async () => {
      while (needsRefresh()) await load()
    }).finally(() => { running = undefined })
    return running
  }
}
