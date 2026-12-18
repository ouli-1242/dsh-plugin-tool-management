// `noUncheckedIndexedAccess` 的门禁检查（开发期自检，不随包发布）。
//
// 直接跑 `tsc --noUncheckedIndexedAccess` 会把全项目的错误一起打出来并以非零退出，
// 于是分不清「目标清单已清零」和「清单外还有几百条」。这里只对 TARGET 里的文件计错，
// 清单外的错误只报数量 —— 这个脚本因此可以当门禁用，而全量收敛仍能分批推进。
//
// 与 tsconfig.strict.json 的分工：那个文件只负责把选项打开（含独立的 buildinfo，
// 不与 `npm run build` 争用缓存），这个文件负责判"算不算过"。
//
// 用法：node scripts/check-strict.mjs
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 已收敛的目标文件（相对仓库根，正斜杠）。扩列只改这里。 */
const TARGET = [
  'src/memories/discovery.ts',
  'src/mcp/patch-yaml.ts',
  'src/skills/frontmatter.ts',
  'src/skills/readonly-discovery.ts',
  // 自主记忆全套：`kind` / 保质期 / 墓碑 / 增量快照都在这几个模块里，
  // 一个越界下标就能让「这条该不该注入」判错，且不报错。
  'src/evolution/cold.ts',
  'src/evolution/config.ts',
  'src/evolution/digest.ts',
  'src/evolution/episodes.ts',
  'src/evolution/evidence.ts',
  'src/evolution/gates.ts',
  'src/evolution/limits.ts',
  'src/evolution/maintenance.ts',
  'src/evolution/notes.ts',
  'src/evolution/organize.ts',
  'src/evolution/review.ts',
  'src/evolution/route.ts',
  'src/evolution/runtime.ts',
  'src/evolution/scope-card.ts',
  'src/evolution/state.ts',
  'src/evolution/write.ts',
  // `memory_manager_note` / `memory_manager_get` 的实现：两个工具的全部判定都在这一个文件里，
  // 一次越界读取就会把「这条属于用户记忆还是自主笔记」判错。
  'src/tools/memory.ts',
  // 联动域：分组规则、存储、执行器与 model 工具。成员/op 查表越界会让联动静默失效。
  'src/linkage/engine.ts',
  'src/linkage/ops.ts',
  'src/linkage/rules.ts',
  'src/linkage/store.ts',
  'src/tools/linkage.ts',
  // 记忆域：索引 / 投影 / 快照 / 服务与回收站。错读一条下标的后果是静默少一条或错注入。
  'src/memories/archive-engine.ts',
  'src/memories/archive.ts',
  'src/memories/catalog.ts',
  'src/memories/constants.ts',
  'src/memories/export-plan.ts',
  'src/memories/index-io.ts',
  'src/memories/memories-types.ts',
  'src/memories/projection.ts',
  'src/memories/prompt-layer.ts',
  'src/memories/prompt-resolver.ts',
  'src/memories/render-auto.ts',
  'src/memories/rule-files.ts',
  'src/memories/scene-memory-cache.ts',
  'src/memories/scene-rows.ts',
  'src/memories/search.ts',
  'src/memories/service.ts',
  'src/memories/snapshot.ts',
]

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc')

/** `src/a.ts(1,2): error TS1234: ...` → { file, code }；其余行（含续行）返回 null。 */
function parseErrorLine(line) {
  const m = /^(.+?)\((\d+),(\d+)\): error TS(\d+):/.exec(line)
  if (!m) return null
  return { file: m[1].replace(/\\/g, '/'), code: m[4] }
}

if (!existsSync(tsc)) {
  console.error('找不到 tsc：' + tsc + '（先跑 npm install）')
  process.exit(1)
}

// 目标文件被改名或删除时必须报错：否则清单里留着旧路径，门禁会永远"通过"。
const missing = TARGET.filter((file) => !existsSync(join(root, file)))
if (missing.length) {
  console.error('TARGET 里的文件不存在（改名或删除后请同步本脚本）：')
  for (const file of missing) console.error('  ' + file)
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

const wanted = new Set(TARGET)
const hits = errors.filter((e) => wanted.has(e.file))
const others = errors.length - hits.length

if (hits.length) {
  console.error('目标清单内仍有 ' + hits.length + ' 处 noUncheckedIndexedAccess 错误：')
  for (const e of hits) console.error('  ' + e.file + '  TS' + e.code)
  console.error('\n清单外另有 ' + others + ' 处（暂容忍）。')
  process.exit(1)
}

console.log('目标清单内 0 处（' + TARGET.length + ' 个文件）；清单外 ' + others + ' 处暂容忍。')
