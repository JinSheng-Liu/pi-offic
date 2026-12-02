import { parentPort, workerData } from 'node:worker_threads'
import { computeBatch } from './batch-compute.mjs'
import { auditPlan } from './tasks/plan-audit.mjs'
import { withPackageCache } from './package.mjs'
import {freezeFullFormat,auditFullFormat,compareFullFormat} from './tasks/full-format.mjs'
import {inspect} from './structure.mjs'
import {preflightFullStructure} from './tasks/full-format-batch.mjs'
import {splitInlineAbstracts} from './front-matter/inline-abstracts.mjs'
import { updateStyle } from './styles/update-style.mjs'
import { prepareDirectoryExport, writeDirectoryExport } from './directory/directory-export.mjs'

async function freeze(data) {
  const {bytes,rules,revision,options}=data
  let manifest=freezeFullFormat(bytes,await inspect(bytes),rules,revision,options)
  let baseline=bytes
  if(manifest.splits) {
    const {splits,startHash}=manifest
    baseline=splitInlineAbstracts(bytes,splits)
    manifest=freezeFullFormat(baseline,await inspect(baseline),rules,revision,{...options,splitInlineAbstracts:false})
    Object.assign(manifest,{splits,startHash,splitHash:manifest.startHash})
  }
  if(manifest.structure)manifest.structurePreflight=await preflightFullStructure(baseline,manifest.structure)
  return manifest
}

try {
  const { kind, data } = workerData
  const result = await withPackageCache(async () => kind === 'batch'
    ? await computeBatch(data)
    : kind === 'audit' ? await auditPlan(data.bytes, data.steps)
      : kind === 'style-impact' ? updateStyle(data.bytes,data.input,data.revision)
      : kind === 'directory-prepare' ? await prepareDirectoryExport(data.bytes, data.includeBytes)
      : kind === 'directory-write' ? await writeDirectoryExport(data.bytes, data.evidence, data.plan)
      : kind === 'full-freeze' ? await freeze(data)
      : kind === 'full-audit' ? {
        groups:auditFullFormat(await inspect(data.bytes),data.manifest),
        preservation:compareFullFormat(data.start,data.bytes,data.manifest),
      } : (() => { throw Error('未知后台文档任务') })())
  parentPort.postMessage({ result })
} catch (error) {
  parentPort.postMessage({ error: { message: error.message, name: error.name, status: error.status } })
}
