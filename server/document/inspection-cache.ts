import {digest} from './package.ts'
// 每个工具会话仅缓存一份最新快照，以真实文件字节摘要为键，避免陈旧版本号误用。
export function createInspectionReader(inspect) {
  let key,pending
  return async bytes=>{
    const hash=digest(bytes)
    if(key===hash&&pending)return pending
    key=hash
    const request=Promise.resolve().then(()=>inspect(bytes))
    pending=request
    try{return await request}catch(error){if(pending===request){key=undefined;pending=undefined}throw error}
  }
}
