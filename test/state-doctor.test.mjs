// state-doctor：悬空引用对账、跳过项、存储体检接入；诊断包输出与结构化日志格式。
import test from 'node:test'
import assert from 'node:assert/strict'
import { runStateDoctor } from '../lib/ops/state-doctor.js'
import { buildDiagnostics } from '../lib/diagnostics.js'
import { formatStructuredLog, logCodeOf } from '../lib/observability.js'

const fullDeps = (overrides = {}) => ({
  index: () => ({
    scenes: {
      s1: { prompt: 'missing-preset' },
    },
    archives: {
      s1: {
        mcp: { 'missing-server': '*' },
        mcpNotes: { 'gone-server': 'note' },
        skills: ['root/missing'],
        subagents: ['ghost'],
      },
    },
    mode: {
      scene: 's1',
      snapshot: {
        skills: { 'root/missing': true },
        mcp: { 'down-server': ['*'] },
        subagentsAll: { 'future-ghost': true },
      },
    },
  }),
  presetIds: async () => ['real-preset'],
  serverNames: async () => ['real-server'],
  skillKeys: async () => new Set(['root/real']),
  personaNames: async () => new Set(['real-persona']),
  ...overrides,
})

test('state-doctor 数出各域的悬空引用，并带上存储体检结果', async () => {
  const report = await runStateDoctor(fullDeps({
    storage: async () => [{ code: 'lock.stale', path: '.write.lock', detail: 'dead' }],
    indexQuarantined: async () => null,
    mcpRestartPending: async () => ({ server: 'svc', level: 'global', phase: 2, pid: 7, alive: false }),
  }))
  const kinds = report.findings.map((f) => f.kind).sort()
  assert.deepEqual(kinds, ['mcp', 'mcpNote', 'persona', 'prompt', 'quarantine', 'skill', 'snapshot', 'snapshot', 'snapshot'])
  assert.equal(report.counts.prompt, 1)
  assert.equal(report.counts.snapshot, 3)
  assert.equal(report.counts.quarantine, 1)
  assert.deepEqual(report.storage, [{ code: 'lock.stale', path: '.write.lock', detail: 'dead' }])
  assert.deepEqual(report.skipped, [])
})

test('state-doctor：权威集合读不到时记 skipped，存储失败记 storage skipped，不误报无悬空', async () => {
  const report = await runStateDoctor({
    index: () => ({ scenes: {}, archives: {}, mode: { scene: null, snapshot: null } }),
    presetIds: async () => null,
    serverNames: async () => null,
    skillKeys: async () => null,
    personaNames: async () => null,
    storage: async () => null,
  })
  assert.deepEqual(report.findings, [])
  assert.deepEqual(report.storage, [])
  assert.deepEqual([...report.skipped].sort(), ['mcp', 'prompts', 'skills', 'storage', 'subagents'])

  const noStorage = await runStateDoctor({
    index: () => ({}),
    presetIds: async () => [],
    serverNames: async () => [],
    skillKeys: async () => new Set(),
    personaNames: async () => new Set(),
  })
  assert.equal(noStorage.skipped.includes('storage'), false)
  assert.deepEqual(noStorage.storage, [])
})

test('state-doctor：隔离标记与存活的重启标记按契约处理', async () => {
  const report = await runStateDoctor(fullDeps({
    index: () => ({}),
    indexQuarantined: async () => ({ at: 1, corruptFile: '/tmp/memories-index.json.corrupt-1', reason: 'bad', pluginVersion: '0' }),
    mcpRestartPending: async () => ({ server: 'svc', level: 'global', phase: 1, pid: 42, alive: true }),
  }))
  assert.equal(report.findings.length, 1)
  assert.equal(report.findings[0].kind, 'quarantine')
  assert.equal(report.findings[0].name, 'memories-index.json.corrupt-1')
})

test('diagnostics：输出存储体检，且不泄漏未列入白名单的字段', () => {
  const text = buildDiagnostics({
    pluginVersion: '0.0.0-test',
    hostVersion: null,
    platform: { os: 'test', node: 'v0' },
    dataDir: '/hub',
    token: { configured: true, active: false },
    update: null,
    compat: null,
    sidecars: [{ name: 'a.json', state: 'ok', bytes: 2, mtime: null }],
    counts: {},
    log: null,
    doctor: {
      findings: [{ where: '场景「s」', kind: 'prompt', name: 'p' }],
      storage: [{ code: 'sidecar.corrupt', path: 'a.json', detail: 'bad json' }],
      skipped: ['mcp'],
    },
    secret: 'must-not-leak',
    now: new Date('2026-01-02T03:04:05.000Z'),
  })
  assert.match(text, /存储体检: 1 项/)
  assert.match(text, /- \[sidecar\.corrupt\] a\.json: bad json/)
  assert.match(text, /悬空引用体检: 1 项（未查: mcp）/)
  assert.equal(text.includes('must-not-leak'), false)
  assert.equal(text.includes('secret'), false)
})

test('结构化日志：包含级别与归一化事件码', () => {
  assert.equal(logCodeOf('compat/probe'), 'compat.probe')
  assert.equal(logCodeOf('  '), 'unknown')
  assert.equal(logCodeOf('a b/c!'), 'a.b.c')
  const line = formatStructuredLog('compat/probe', { ok: false }, 'warn', new Date('2026-01-02T03:04:05.000Z'))
  assert.deepEqual(JSON.parse(line), {
    ts: '2026-01-02T03:04:05.000Z',
    level: 'warn',
    code: 'compat.probe',
    event: 'compat/probe',
    detail: { ok: false },
  })
})
