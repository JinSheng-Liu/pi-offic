import {createHash} from 'node:crypto'
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const defaults = { view:'paragraphs', offset:0, limit:40 }
export function inspectionRequest(args={}) {
  const {offset,limit,indices,tableIndex,detail,query,profile}={...defaults,...args}
  const view = args.view ?? (query !== undefined || indices || args.offset !== undefined || args.limit !== undefined || detail || tableIndex !== undefined
    ? defaults.view : 'summary')
  if(query!==undefined) {
    if(view!=='paragraphs'||indices||tableIndex!==undefined) throw new Error('关键词只能用于段落视图，不能和索引或表格参数同时使用')
    return {view,profile,offset,limit,detail:detail??'structure',query:query.trim()}
  }
  if(view==='summary') return {view,...(profile && {profile}),detail:detail??'structure'}
  if(indices) return {view,profile,detail:detail??'formatting',indices:[...new Set(indices)],tableIndex}
  return {view,profile,offset,limit,detail:detail??'structure',tableIndex}
}
export function readIdentity(name,args,details) {
  if(name==='inspect_document') {
    if(details?.pagination) {
      const {view,detail,tableIndex,items,pagination}=details
      if(!pagination.returned&&view!=='summary')return null
      return hash([view,detail,tableIndex,args?.profile,items?.map(i=>[i.index,i.objectIndex,i.rowIndex,i.cellIndex]),pagination.nextOffset,pagination.remainingIndices])
    }
    return hash(inspectionRequest(args))
  }
  return hash(args??{})
}
export function createTaskReads() {
  let revision, records=new Map(),bytes=0
  const maxBytes=2_000_000
  return {
    async run(current,args,call,execute) {
      if(current!==revision){revision=current;records=new Map();bytes=0}
      const key=hash(inspectionRequest(args)), before=records.get(key)
      if(before)return {reused:true,result:{...JSON.parse(before.json),identicalReadAvailableAt:before.call,
        note:'已从当前修订缓存恢复读取正文；不是新的核验进展。'}}
      const result=await execute()
      const data=result.details
      if(!result.isError&&data?.revision===current&&data.pagination) {
        const json=JSON.stringify(data),size=Buffer.byteLength(json,'utf8')
        if(size<=maxBytes){
          while(records.size&&(records.size>=256||bytes+size>maxBytes)){
            const oldest=records.keys().next().value
            bytes-=records.get(oldest).size;records.delete(oldest)
          }
          records.set(key,{call,json,size});bytes+=size
        }
      }
      return {reused:false,result}
    },
  }
}