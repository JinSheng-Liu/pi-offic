import { createHash } from 'node:crypto'
import { fileURLToPath, URL } from 'node:url'
import type { Plugin } from 'vite'

// 当前固定版本没有把工具栏插槽转交给编辑器框架。升级时通过唯一匹配检查发现接点变更。
const styleToolbarSlot: Plugin = {
  name: 'studio-docx-toolbar-slot',
  enforce: 'pre' as const,
  transform(code: string, id: string) {
    if (!/[/\\]@docx-editor\.dev[/\\]vue[/\\]dist[/\\]index\.js$/u.test(id.split('?')[0])) return
    const frame = 'h(Ea,{t:E})'
    const forward = 'titleBarRight:n.titleBarRight,loadingIndicator:n.loadingIndicator'
    if (code.split(frame).length !== 2 || code.split(forward).length !== 2) {
      this.error('DOCX 编辑器工具栏插槽与固定 SDK 版本不匹配，请复验样式预览适配。')
    }
    return code.replace(frame, 'h(Ea,{t:E},{default:n.toolbarOverrides})')
      .replace(forward, 'titleBarRight:n.titleBarRight,toolbarOverrides:n.toolbarOverrides,loadingIndicator:n.loadingIndicator')
  },
}

// 公式适配只调整预览布局，编辑器和独立预览共用原有 OMML 内容。
const nativeLinearEquation: Plugin = {
  name: 'studio-native-linear-equation',
  enforce: 'pre',
  transform(code, id) {
    if (!/[/\\]@docx-editor\.dev[/\\]core[/\\]dist[/\\]chunk-CM5VZRBV\.js$/u.test(id.split('?')[0])) return
    const sha = createHash('sha256').update(code).digest('hex')
    if (sha !== '21d8b80dfba919b1562749c0054c5905fcfb3d6142fa759d6c55df46a74d4adb')
      this.error('DOCX Core 布局版本已变化，请复验线性公式布局适配。')
    const hook = fileURLToPath(new URL('../src/lib/native-linear-equation.mjs', import.meta.url)).replaceAll('\\', '/')
    const arrayHook = fileURLToPath(new URL('../src/lib/native-equation-array.mjs', import.meta.url)).replaceAll('\\', '/')
    const edits = [
      ['let re=ig$1(Y);if(re){', 'let re=ig$1(Y);if(re){const linear=studioLinear(Y,e,re);re=linear?{...re,studioLinear:linear}:studioArray(Y,re)??re;'],
      ['function Mr(e,t,n,r,o){switch(e.kind){', `function Mr(e,t,n,r,o){switch(e.kind){
        case "studioGrid":case "studioDelimiter":case "studioLimit":
          return studioMathStructure(e,(expression,scale=1)=>Mr(expression,t,n,r*scale,o),n.fontSizePt*r,Kr);`],
      ['Q=oe=>oe.equation?z(oe.equation,oe.style):null', `Q=oe=>{
        if(!oe.equation)return null;
        const {studioLinear,studioArray}=oe.equation;
        if(studioArray&&!S&&!u?.pageExclusionZones?.length)
          return studioFitArray(oe.equation,oe.style,r-Math.max(0,F),z);
        const geometry=studioLinear&&!S&&!u?.pageExclusionZones?.length&&studioLayout(
          studioLinear,oe.style,(text,style)=>Je(text,style,o),style=>o.lineMetrics(style),r-Math.max(0,F),Kr);
        return geometry?{sourceNodeId:oe.equation.sourceNodeId,fallbackText:oe.equation.fallbackText,truncated:false,geometry}:z(oe.equation,oe.style);
      }`],
      ['if(Z!==void 0){y=void 0,J(Z),z(),M=Z,z();continue}', `if(Z!==void 0){
        const widths=U.equation?.studioLinear&&!v&&studioWidths(U.equation.studioLinear,U.style,(text,style)=>Je(text,style,o));
        y=void 0;J(widths?widths.maximum:Z);z();M=widths?widths.minimum:Z;z();continue;
      }`],
    ]
    for (const [before, after] of edits) {
      if (code.split(before).length !== 2) this.error('无法唯一定位 DOCX 公式布局接点。')
      code = code.replace(before, () => after)
    }
    return `import {linearEquation as studioLinear,layoutLinearEquation as studioLayout,linearEquationWidths as studioWidths} from ${JSON.stringify(hook)};
import {projectEquationArray as studioArray,layoutEquationStructure as studioMathStructure,fitEquationArray as studioFitArray} from ${JSON.stringify(arrayHook)};
${code}`
  },
  generateBundle() {
    if (![...this.getModuleIds()].some(id => /[/\\]@docx-editor\.dev[/\\]core[/\\]dist[/\\]chunk-CM5VZRBV\.js$/u.test(id)))
      this.error('缺少受支持的 DOCX Core 布局模块，无法发布公式适配。')
  },
}

// 绘图变换按显示比例换算，多行公式按排版器预留的行框绘制。
const nativeGeometryPaint: Plugin = {
  name: 'studio-native-geometry-paint',
  enforce: 'pre',
  transform(code, id) {
    if (!/[/\\]@docx-editor\.dev[/\\]core[/\\]dist[/\\]chunk-23MKR33J\.js$/u.test(id.split('?')[0])) return
    if (createHash('sha256').update(code).digest('hex') !== '8baaef363184984dfd1f04afe834fb1c22967cab40fd8b3399fa2afa3795a681')
      this.error('DOCX Core 绘制版本已变化，请复验图片与公式布局适配。')
    const edits = [
      ['function fo(t){let e=t.geometry.contentBounds;return df({transform:t.transform,contentWidth:e.width,contentHeight:e.height})}',
        'function fo(t,scale=1){let e=t.geometry.contentBounds;return df({transform:t.transform,contentWidth:e.width*scale,contentHeight:e.height*scale})}'],
      ['let f=fo(e);f&&(p.style.transform=f', 'let f=fo(e,o.scale);f&&(p.style.transform=f'],
      ['e.style.verticalAlign=`${-(s.box.height-s.baseline)*o}px`;let l=t.createDocumentFragment()',
        'e.style.verticalAlign=s.studioArray?"top":`${-(s.box.height-s.baseline)*o}px`;let l=t.createDocumentFragment()'],
    ]
    for (const [before, after] of edits) {
      if (code.split(before).length !== 2) this.error('无法唯一定位 DOCX 几何绘制接点。')
      code = code.replace(before, () => after)
    }
    return code
  },
  generateBundle() {
    if (![...this.getModuleIds()].some(id => /[/\\]@docx-editor\.dev[/\\]core[/\\]dist[/\\]chunk-23MKR33J\.js$/u.test(id)))
      this.error('缺少受支持的 DOCX Core 绘制模块，无法发布几何适配。')
  },
}

export const docxEditorPlugins = [styleToolbarSlot, nativeLinearEquation, nativeGeometryPaint]
