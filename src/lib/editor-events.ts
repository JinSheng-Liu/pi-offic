// Server snapshots load sequentially; chat and progress events can bypass the queue.
export function createEditorEventHandler(
  handle: (event: string, payload: any) => void | Promise<void>,
) {
  let tail = Promise.resolve()
  return (event: string, payload: any): void | Promise<void> => {
    if (event !== 'document') return handle(event, payload)
    const task = tail.then(() => handle(event, payload))
    tail = task.catch(() => {})
    return task
  }
}
