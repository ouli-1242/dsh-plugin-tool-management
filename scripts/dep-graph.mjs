// 运行时依赖图体检（接入 npm run build，每次构建都跑）。
//
// 拆分的头号静默风险是「搬出运行时环」：ESM 里函数声明能跨模块用、const 不能，
// 破了不一定当场报错，可能等到某条调用路径才炸。本仓库为这类环出过三次事故
// （见 sync-profile.mjs 头注释里那三段 Cannot find module / does not provide an export）。
// 这里静态扫 lib/**/*.js 的 import 边，把**含值依赖**的强连通分量挑出来。
// 纯 type-only 边在 tsc 产物里已被擦除，所以扫产物比扫源码更准。
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const lib = join(root, 'lib')

function walk(dir, acc) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, acc)
    else if (name.endsWith('.js')) acc.push(p)
  }
  return acc
}

const files = walk(lib, [])
const edges = new Map()
for (const file of files) {
  const rel = relative(lib, file).replace(/\\/g, '/')
  const text = readFileSync(file, 'utf8')
  const outs = new Set()
  for (const m of text.matchAll(/(?:^|\n)\s*(?:import|export)[\s\S]{0,400}?from\s+['"](\.[^'"]+)['"]/g)) {
    const target = join(dirname(file), m[1])
    const trel = relative(lib, target).replace(/\\/g, '/')
    if (trel !== rel && files.some((f) => relative(lib, f).replace(/\\/g, '/') === trel)) outs.add(trel)
  }
  edges.set(rel, [...outs])
}

// Tarjan 强连通分量
let index = 0
const stack = []
const indices = new Map()
const low = new Map()
const onStack = new Set()
const sccs = []
function strongConnect(v) {
  indices.set(v, index); low.set(v, index); index += 1
  stack.push(v); onStack.add(v)
  for (const w of edges.get(v) || []) {
    if (!indices.has(w)) { strongConnect(w); low.set(v, Math.min(low.get(v), low.get(w))) }
    else if (onStack.has(w)) low.set(v, Math.min(low.get(v), indices.get(w)))
  }
  if (low.get(v) === indices.get(v)) {
    const comp = []
    let w
    do { w = stack.pop(); onStack.delete(w); comp.push(w) } while (w !== v)
    if (comp.length > 1) sccs.push(comp)
  }
}
for (const v of edges.keys()) if (!indices.has(v)) strongConnect(v)

const nodes = edges.size
const links = [...edges.values()].reduce((n, l) => n + l.length, 0)
console.log(`[graph] lib/ 模块 ${nodes} 个，相对 import 边 ${links} 条`)
if (!sccs.length) {
  console.log('[graph] ✔ 无运行时循环依赖（type-only 边已被 tsc 擦除，扫产物即真实加载图）')
  process.exit(0)
}
console.log(`[graph] ✘ 发现 ${sccs.length} 组强连通分量：`)
for (const comp of sccs) console.log('  ' + comp.join(' → '))
process.exit(1)
