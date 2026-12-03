import { sliceDocxFirstPage } from './docx-first-page'

type WorkerRequest = {
  id: number
  buffer: ArrayBuffer
}

type WorkerResponse = {
  id: number
  buffer: ArrayBuffer
}

type WorkerScope = {
  addEventListener: (type: 'message', listener: (event: MessageEvent<WorkerRequest>) => void) => void
  postMessage: (message: WorkerResponse, transfer?: Transferable[]) => void
}

const workerScope = self as unknown as WorkerScope

workerScope.addEventListener('message', (event: MessageEvent<WorkerRequest>) => {
  const { id, buffer } = event.data
  const input = new Uint8Array(buffer)
  const output = sliceDocxFirstPage(input)
  // 若未裁剪且复用了同一底层 buffer，直接传回；否则提取精确视图的底层 buffer
  const outBuffer =
    output.byteOffset === 0 && output.byteLength === output.buffer.byteLength
      ? (output.buffer as ArrayBuffer)
      : output.slice().buffer
  const payload: WorkerResponse = { id, buffer: outBuffer }
  workerScope.postMessage(payload, [outBuffer])
})
