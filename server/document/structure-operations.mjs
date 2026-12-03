import { prepareNativeToc, writeNativeToc, validateNativeToc } from './directory/native-toc.mjs'
import { inspectStructure } from './structure-read.mjs'
import { sameDocumentParts } from './package.mjs'
import { hasNativeToc } from './directory/toc-layout.mjs'
import { refreshLinkedTocPages } from './directory/linked-toc-pages.mjs'

export async function executeNativeToc(store, id, args, signal) {
  return store.exclusive(id, args.revision, async meta => {
    signal?.throwIfAborted()
    store.assertWritable(meta)
    const source = await store.bytes(id, args.revision)
    const reference = args.sampleSourceHash && !hasNativeToc(source) ? await store.sampleSource(args.sampleSourceHash) : undefined
    const { bytes:output, validation } = await computeTocRefresh(source, args, signal, [], reference)
    const receipt = {nativeToc:validation.directory.nativeField,directory:validation.directory,pageNumbersUpdated:false,validation,visualVerified:false}
    if (sameDocumentParts(source,output)) return {...receipt,revision:args.revision,writeOutcome:'unchanged'}
    inspectStructure(output)
    signal?.throwIfAborted()
    const document = await store.commit(meta, output, receipt.nativeToc?'原生目录生成或更新':'现有目录页码域绑定', validation, store.taskContext.getStore())
    return {...receipt,revision:document.revision}
  })
}

export async function computeTocRefresh(source, args, signal, trackedParagraphs = [], reference) {
  if (args.mode === 'refresh' && !hasNativeToc(source)) return refreshLinkedTocPages(source, args.levels, signal, trackedParagraphs, reference)
  const prepared = await prepareNativeToc(source, args)
  const bytes = writeNativeToc(prepared, signal)
  signal?.throwIfAborted()
  const {paragraphIndices, ...validation} = validateNativeToc(prepared.bytes, bytes, prepared.headings, args.levels, trackedParagraphs)
  return {bytes,validation,paragraphIndices}
}
