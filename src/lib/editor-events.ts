// Apply the latest working draft without retaining a queue of expired revisions.
export function createDraftRefreshQueue(load: () => Promise<void>, needsRefresh: () => boolean) {
  let running: Promise<void> | undefined
  return () => {
    running ??= Promise.resolve().then(async () => {
      while (needsRefresh()) await load()
    }).finally(() => { running = undefined })
    return running
  }
}
