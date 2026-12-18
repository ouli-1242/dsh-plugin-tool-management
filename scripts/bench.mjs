// 纯函数热路径基准：可重复运行，超过预算阈值即非零退出。
//
// 这些函数都在每次界面刷新或注入步的路径上，且没有 I/O，适合用抖动较小的中位数做回归门禁。
// 预算留给慢机器余量（约为开发机中位数的 5–10 倍），跑完要重新设计优化时先改阈值并写明原因。
import { performance } from 'node:perf_hooks'
import { parseIndex } from '../lib/memories/index-io.js'
import { normalizeScopeOverrides } from '../lib/scope/scope-overrides.js'
import { computeMcpPlan } from '../lib/memories/archive.js'
import { parseTrashRetention } from '../lib/trash-retention.js'
import { segmentProblem } from '../lib/paths.js'
import { formatStructuredLog } from '../lib/observability.js'

const JSON_OUT = process.argv.includes('--json')

function measure(fn, iterations) {
  const start = performance.now()
  for (let i = 0; i < iterations; i += 1) fn(i)
  return performance.now() - start
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

const rules = {}
for (let i = 0; i < 500; i += 1) rules['r' + i] = { enabled: i % 2 === 0, order: i, tags: ['t' + (i % 7), 'shared'] }
const archives = {}
for (let i = 0; i < 60; i += 1) archives['s' + i] = { mcp: { srv: ['t1', 't2'] }, skills: ['root/a', 'root/b'], subagents: ['p1'] }
const indexText = JSON.stringify({
  version: 1,
  rules,
  scenes: { s1: { label: 'S1', prompt: 'p1' } },
  archives,
  active: { rules: ['r1', 'r2'], scenes: ['s1'] },
  mode: { scene: 's1', snapshot: { mcp: { srv: ['t1'] }, skills: { 'root/a': true } } },
})

const sessions = {}
for (let i = 0; i < 200; i += 1) {
  sessions['sess-' + i] = {
    scene: 's1',
    skills: { 'root/a': true, 'root/b': false },
    mcp: { srv: true },
    lock: undefined,
    locked: i % 10 === 0,
    baseline: { scene: 's1', flags: { skills: { 'root/a': false } }, toolTableHidden: ['x'], capturedAt: 't' },
  }
}
const scopeDoc = { version: 1, mode: 'session', sessions }

const knownTools = {}
const configuredServers = []
for (let i = 0; i < 40; i += 1) {
  configuredServers.push('srv' + i)
  knownTools['srv' + i] = Array.from({ length: 25 }, (_, j) => 'tool' + j)
}
const mcpSpec = Object.fromEntries(configuredServers.map((s, i) => [s, i % 3 === 0 ? '*' : i % 3 === 1 ? ['tool0', 'tool1'] : []]))

const names = Array.from({ length: 500 }, (_, i) => 'name-' + i)

const cases = [
  {
    name: 'parseIndex(500 rules + 60 archives)',
    iterations: 40,
    budgetMs: 400,
    fn: () => { parseIndex(indexText) },
  },
  {
    name: 'normalizeScopeOverrides(200 sessions)',
    iterations: 60,
    budgetMs: 200,
    fn: () => { normalizeScopeOverrides(scopeDoc) },
  },
  {
    name: 'computeMcpPlan(40 servers × 25 tools)',
    iterations: 300,
    budgetMs: 150,
    fn: () => { computeMcpPlan(mcpSpec, { configuredServers, knownTools }) },
  },
  {
    name: 'parseTrashRetention',
    iterations: 20_000,
    budgetMs: 150,
    fn: () => { parseTrashRetention({ retentionDays: 30, updatedAt: 1 }) },
  },
  {
    name: 'segmentProblem(500 names)',
    iterations: 200,
    budgetMs: 150,
    fn: () => { for (const name of names) segmentProblem(name) },
  },
  {
    name: 'formatStructuredLog',
    iterations: 5_000,
    budgetMs: 200,
    fn: () => { formatStructuredLog('compat/probe', { degraded: 0 }) },
  },
]

const results = []
let failed = false
for (const c of cases) {
  // 预热后取 5 次中位数，避开 JIT 首次编译与偶发 GC 尖峰。
  measure(c.fn, Math.max(1, Math.floor(c.iterations / 5)))
  const runs = []
  for (let i = 0; i < 5; i += 1) runs.push(measure(c.fn, c.iterations))
  const med = median(runs)
  const ok = Number.isFinite(med) && med <= c.budgetMs
  if (!ok) failed = true
  results.push({ name: c.name, medianMs: Number(med.toFixed(3)), budgetMs: c.budgetMs, ok })
}

if (JSON_OUT) {
  console.log(JSON.stringify({ ok: !failed, results }, null, 2))
} else {
  for (const row of results) {
    console.log(`[bench] ${row.ok ? 'ok  ' : 'FAIL'} ${row.name.padEnd(42)} ${String(row.medianMs).padStart(8)} ms / budget ${row.budgetMs} ms`)
  }
}
process.exit(failed ? 1 : 0)
