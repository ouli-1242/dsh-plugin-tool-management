// `noUncheckedIndexedAccess` 的门禁检查（开发期自检，不随包发布）。
//
// 直接跑 `tsc --noUncheckedIndexedAccess` 会把全项目的错误一起打出来并以非零退出。
// 这里遍历 `src/**/*.ts` 全部源文件，只要有任何一处错误就失败；新文件自动纳入检查。
//
// 与 tsconfig.strict.json 的分工：那个文件只负责把选项打开（含独立的 buildinfo，
// 不与 `npm run build` 争用缓存），这个文件负责判"算不算过"。
//
// 用法：node scripts/check-strict.mjs
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc')

/** 递归收集目录下的全部 `.ts` 文件（相对仓库根，正斜杠）。 */
function collectSources(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectSources(abs))
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(relative(root, abs).replace(/\\/g, '/'))
  }
  return out
}

/** `src/a.ts(1,2): error TS1234: ...` → { file, line, message }；其余行（含续行）返回 null。 */
function parseErrorLine(line) {
  const m = /^(.+?)\((\d+),(\d+)\): error TS(\d+): (.*)$/.exec(line)
  if (!m) return null
  return { file: m[1].replace(/\\/g, '/'), line: Number(m[2]), message: 'TS' + m[4] + ': ' + m[5] }
}

if (!existsSync(tsc)) {
  console.error('找不到 tsc：' + tsc + '（先跑 npm install）')
  process.exit(1)
}

const run = spawnSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.strict.json'), '--noEmit'], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 1 << 26,
})
if (run.error) {
  console.error('tsc 启动失败：' + run.error.message)
  process.exit(1)
}

const out = String(run.stdout || '') + String(run.stderr || '')
const errors = out.split(/\r?\n/).map(parseErrorLine).filter((e) => e !== null)

// 退出码非零却一条错误都解析不出来 = 配置错误或编译崩溃（不是"有类型错误"）。
if (run.status !== 0 && errors.length === 0) {
  console.error('tsc 以 ' + run.status + ' 退出，但没有解析出任何类型错误：')
  console.error(out.trim() || '（无输出）')
  process.exit(1)
}

if (errors.length) {
  console.error('noUncheckedIndexedAccess 检查未通过，共 ' + errors.length + ' 处：')
  for (const e of errors) console.error('  ' + e.file + ':' + e.line + '  ' + e.message)
  process.exit(1)
}

console.log('noUncheckedIndexedAccess 检查通过（' + collectSources(join(root, 'src')).length + ' 个文件，0 处错误）。')
