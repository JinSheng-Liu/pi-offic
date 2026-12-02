import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { resolve, dirname, sep } from 'node:path'
import test from 'node:test'
import ts from 'typescript'

test('document kernel has no static file import cycles', async () => {
  const root = resolve('server/document')
  const graph = new Map()
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.mjs')) continue
    const path = resolve(entry.parentPath, entry.name)
    const source = ts.createSourceFile(path, await readFile(path, 'utf8'), ts.ScriptTarget.Latest, true)
    graph.set(path, source.statements.flatMap(node => {
      if (!(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) || !node.moduleSpecifier) return []
      const target = node.moduleSpecifier.text
      return target.startsWith('.') ? [resolve(dirname(path), target)] : []
    }))
  }
  const visited = new Set(), active = new Set(), chain = []
  function visit(file) {
    assert.ok(!active.has(file), `循环依赖：${[...chain, file].join(' → ')}`)
    if (visited.has(file) || !graph.has(file)) return
    active.add(file)
    chain.push(file)
    for (const next of graph.get(file)) visit(next)
    chain.pop()
    active.delete(file)
    visited.add(file)
  }
  for (const file of graph.keys()) visit(file)

  const inspected = new Set()
  const pending = [resolve(root, 'structure-read.mjs')]
  while (pending.length) {
    const file = pending.pop()
    if (inspected.has(file)) continue
    inspected.add(file)
    for (const directory of ['templates', 'tasks']) {
      assert.ok(!file.startsWith(resolve(root, directory) + sep), `结构读取依赖业务策略：${file}`)
    }
    pending.push(...(graph.get(file) ?? []))
  }
})
