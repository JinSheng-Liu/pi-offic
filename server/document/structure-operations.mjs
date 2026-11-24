import { applyThreeLineTableOOXML, prepareThreeLineTable, protectThreeLineTableWrite, validateThreeLineTable } from './native-table-borders.mjs'
import { prepareNativeToc, writeNativeToc, validateNativeToc } from './native-toc.mjs'
import { inspect } from './structure.mjs'

export async function executeThreeLineTable(store, id, { revision, tableIndex }, signal) {
  return store.exclusive(id, revision, async meta => {
    signal?.throwIfAborted()
    const source = await store.bytes(id, revision)
    const prepared = prepareThreeLineTable(source, tableIndex)
    const method = 'OOXML 三线表'
    const output = applyThreeLineTableOOXML(prepared.bytes, tableIndex)
    signal?.throwIfAborted()
    const validation = validateThreeLineTable(prepared.bytes, output, tableIndex)
    protectThreeLineTableWrite(prepared.bytes, output, tableIndex)
    validation.checks.push(`处理方式：${method}`)
    const document = await store.commit(meta, output, '设置三线表', validation, store.taskContext.getStore())
    return { revision: document.revision, tableIndex, method, validation, visualVerified: false }
  })
}

export async function executeNativeToc(store, id, args, signal) {
  return store.exclusive(id, args.revision, async meta => {
    signal?.throwIfAborted()
    const source = await store.bytes(id, args.revision)
    const prepared = await prepareNativeToc(source, args)
    const output = writeNativeToc(prepared, signal)
    signal?.throwIfAborted()
    const validation = validateNativeToc(prepared.bytes, output, prepared.headings, args.levels)
    await inspect(output)
    const document = await store.commit(meta, output, '原生目录生成或更新', validation, store.taskContext.getStore())
    return { revision: document.revision, nativeToc: true, pageNumbersUpdated: false, validation, visualVerified: false }
  })
}
