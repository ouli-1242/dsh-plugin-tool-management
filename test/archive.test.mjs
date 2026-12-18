// 场景档案纯逻辑：归一化、MCP / 技能应用计划、运行时快照、采集档案、服务器改名合并。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  captureArchive,
  computeMcpPlan,
  computeSkillsPlan,
  normalizeArchive,
  renameMcpServerInArchives,
  snapshotRuntime,
} from '../lib/memories/archive.js'

test('normalizeArchive：段存在性独立于空值，非法字段丢弃', () => {
  const archive = normalizeArchive({
    mcp: { a: ['t1', 't1', ''], b: '*', c: null, '': '*' },
    mcpNotes: { a: ' note ', b: '   ' },
    skills: 's1, s2 ,s1',
    subagents: ['p1', '', 'p2'],
    quickPrompts: [],
    memories: [],
    toolTablePreset: '  preset-a  ',
  })
  assert.deepEqual(archive.mcp, { a: ['t1'], b: '*' })
  assert.deepEqual(archive.mcpNotes, { a: 'note' })
  assert.deepEqual(archive.skills, ['s1', 's2'])
  assert.deepEqual(archive.subagents, ['p1', 'p2'])
  assert.deepEqual(archive.quickPrompts, [])
  assert.deepEqual(archive.memories, [])
  assert.equal(archive.toolTablePreset, 'preset-a')

  assert.deepEqual(normalizeArchive({ mcp: {}, mcpNotes: {}, skills: [] }), {
    mcp: {}, mcpNotes: {}, skills: [],
  })
  assert.deepEqual(normalizeArchive(null), {})
})

test('computeMcpPlan：勾选补集成精确停用名单，未勾整台设通配，失效项上报不写', () => {
  const plan = computeMcpPlan(
    { a: ['t1'], stale: '*' },
    {
      configuredServers: ['a', 'b', 'c'],
      knownTools: { a: ['t1', 't2'], b: [] },
      serverStates: [
        { id: 'a', serverName: 'a', level: 'global', disabled: true },
        { id: 'b', serverName: 'b', level: 'profile', disabled: false },
        { id: 'c', serverName: 'c', level: 'global', disabled: true },
      ],
    },
  )
  assert.deepEqual(plan.entries.a, ['t2'])
  assert.deepEqual(plan.entries.b, ['*'])
  assert.deepEqual(plan.entries.c, ['*'])
  assert.deepEqual(plan.wildcards, ['b', 'c'])
  assert.deepEqual(plan.stale.sort(), ['mcp/stale'])
  assert.deepEqual(plan.serverSwitches, [
    { id: 'a', serverName: 'a', level: 'global', enabled: true, disabledBefore: true },
    { id: 'b', serverName: 'b', level: 'profile', enabled: false, disabledBefore: false },
  ])
  const stalePick = computeMcpPlan({ a: ['t1', 'ghost'] }, {
    configuredServers: ['a'],
    knownTools: { a: ['t1', 't2'] },
  })
  assert.deepEqual(stalePick.entries.a, ['t2'])
  assert.deepEqual(stalePick.stale, ['mcp/a/ghost'])
  const emptyKnown = computeMcpPlan({ b: ['x'] }, {
    configuredServers: ['b'],
    knownTools: { b: [] },
  })
  assert.deepEqual(emptyKnown.entries.b, [])
  assert.deepEqual(emptyKnown.stale, ['mcp/b/*'])
})

test('computeSkillsPlan：勾选集映射启停，来源按被勾技能反推切换', () => {
  const plan = computeSkillsPlan(
    ['root/a', 'ghost/x'],
    new Set(['root/a', 'root/b', 'other/c']),
    [
      { root: 'root', enabled: false },
      { root: 'other', enabled: true },
      { root: 'none', enabled: false },
    ],
  )
  assert.deepEqual(plan.target, {
    'root/a': true,
    'root/b': false,
    'other/c': false,
  })
  assert.deepEqual(plan.stale, ['skills/ghost/x'])
  assert.deepEqual(plan.sourceSwitches, [
    { root: 'root', enabled: true, enabledBefore: false },
    { root: 'other', enabled: false, enabledBefore: true },
  ])
})

test('snapshotRuntime：深拷贝各表并只写入非空选填段', () => {
  const mcpRaw = { a: ['t1'] }
  const skills = { 'root/a': true }
  const snapshot = snapshotRuntime(
    mcpRaw,
    skills,
    [{ id: 'a', level: 'global', disabled: false }],
    [{ root: 'root', enabled: true }],
    ['p1'],
    ['p2'],
    [{ id: 'a', note: null }],
    { p1: true, p2: false },
    ['hidden-a'],
    { q1: true },
  )
  mcpRaw.a.push('mutated')
  skills['root/a'] = false
  assert.deepEqual(snapshot.mcp, { a: ['t1'] })
  assert.deepEqual(snapshot.skills, { 'root/a': true })
  assert.deepEqual(snapshot.subagents, ['p1'])
  assert.deepEqual(snapshot.subagentsOn, ['p2'])
  assert.deepEqual(snapshot.subagentsAll, { p1: true, p2: false })
  assert.deepEqual(snapshot.mcpNotes, [{ id: 'a', note: null }])
  assert.deepEqual(snapshot.toolTableHidden, ['hidden-a'])
  assert.equal(typeof snapshot.toolTableDefaultsVersion, 'number')
  assert.deepEqual(snapshot.quickPromptsAll, { q1: true })

  const minimal = snapshotRuntime({}, {})
  assert.deepEqual(minimal, { mcp: {}, skills: {}, mcpServers: [], skillSources: [] })
})

test('captureArchive：当前启用状态折成勾选档案', () => {
  const archive = captureArchive({
    mcpDisabledTools: {
      a: [],
      b: ['t2'],
      c: ['*'],
      d: ['t1'],
    },
    mcpServerDisabled: { a: false, b: false, c: false, d: false, off: true },
    mcpKnownTools: { b: ['t1', 't2'], c: ['t1'], d: [] },
    skills: ['root/a'],
    subagents: ['p1'],
    quickPrompts: ['q1'],
  })
  assert.deepEqual(archive, {
    mcp: { a: '*', b: ['t1'], c: [], d: '*' },
    skills: ['root/a'],
    subagents: ['p1'],
    quickPrompts: ['q1'],
  })
})

test('renameMcpServerInArchives：合并新旧工具清单，锁定场景跳过', () => {
  const archives = {
    s1: { mcp: { old: ['t2'], target: ['t1'] }, mcpNotes: { old: 'from old', target: 'old target' } },
    s2: { mcp: { old: '*' } },
    s3: { mcp: { untouched: '*' } },
  }
  const result = renameMcpServerInArchives(archives, 'old', 'target', new Set(['s2']))
  assert.deepEqual(result.changed.sort(), ['s1'])
  assert.deepEqual(result.skipped, ['s2'])
  assert.deepEqual(result.archives.s1.mcp, { target: ['t1', 't2'] })
  assert.deepEqual(result.archives.s1.mcpNotes, { target: 'from old' })
  assert.deepEqual(result.archives.s2.mcp, { old: '*' })
  assert.equal(result.archives.s3, archives.s3)
  assert.equal(renameMcpServerInArchives(archives, 'old', 'old').archives, archives)
})
