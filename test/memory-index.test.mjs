// 记忆索引读写、解析与损坏隔离 / 修复。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  clearQuarantineMarker,
  defaultIndex,
  isIndexQuarantined,
  parseArchives,
  parseIndex,
  parseModeState,
  quarantineMarkerPath,
  readIndex,
  readQuarantineMarker,
  repairFromQuarantine,
  writeIndex,
  writeQuarantineMarker,
  QUARANTINE_MARKER,
} from '../lib/memories/index-io.js'
import { MEMORIES_INDEX_FILE } from '../lib/memories/constants.js'

test('parseIndex：版本不符 / 坏 JSON / 缺 rules 都抛错', () => {
  assert.throws(() => parseIndex('{bad'))
  assert.throws(() => parseIndex(JSON.stringify({ version: 2, rules: {} })))
  assert.throws(() => parseIndex(JSON.stringify({ version: 1 })))
  const index = parseIndex(JSON.stringify({ version: 1, rules: {}, scenes: { s: { label: 'S' } } }))
  assert.equal(index.version, 1)
  assert.equal(index.scenes.s.label, 'S')
})

test('parseModeState：旧 v1 tools 快照折算成 mcp 停用名单，非法值退化', () => {
  const mode = parseModeState({
    scene: 's',
    snapshot: {
      tools: { 'srv/off': false, 'srv/on': true, bad: false },
      skills: { a: true, b: 'no' },
      subagents: ['p1', 7],
    },
  })
  assert.equal(mode.scene, 's')
  assert.deepEqual(mode.snapshot.mcp, { srv: ['off'] })
  assert.deepEqual(mode.snapshot.skills, { a: true })
  assert.deepEqual(mode.snapshot.subagents, ['p1', '7'])
  assert.deepEqual(parseModeState({ scene: '', snapshot: { mcp: { a: ['*'] } } }), { scene: null, snapshot: null })
})

test('parseArchives：归档归一化并丢弃空项', () => {
  const archives = parseArchives({
    s1: { mcp: { a: ['t1', 't1', ''] }, skills: ['k'], toolTablePreset: ' p ' },
    empty: {},
    bad: null,
  })
  assert.deepEqual(Object.keys(archives), ['s1'])
  assert.deepEqual(archives.s1.mcp, { a: ['t1'] })
  assert.equal(archives.s1.toolTablePreset, 'p')
})

test('readIndex / writeIndex：不存在给默认索引，正常读写保留元数据', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-mem-index-'))
  try {
    assert.deepEqual(await readIndex(dir), defaultIndex())
    const index = defaultIndex()
    index.rules = { r1: { enabled: true, order: 3, tags: ['t'] } }
    await writeIndex(dir, index)
    const reread = await readIndex(dir)
    assert.equal(reread.rules.r1.enabled, true)
    assert.deepEqual(reread.rules.r1.tags, ['t'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('坏索引：读时隔离并标记，写被拒绝，repair 遇坏留存文件返回 null', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-mem-index-'))
  try {
    const file = join(dir, MEMORIES_INDEX_FILE)
    await writeFile(file, '{not valid', 'utf8')
    const loaded = await readIndex(dir)
    assert.deepEqual(loaded, defaultIndex())
    assert.equal(isIndexQuarantined(dir), true)
    assert.equal(existsSync(file), false)
    const names = await readdir(dir)
    const corrupt = names.find((n) => n.startsWith(MEMORIES_INDEX_FILE + '.corrupt-'))
    assert.ok(corrupt, '应留下 .corrupt-* 副本')
    const marker = await readQuarantineMarker(dir)
    assert.ok(marker)
    assert.match(marker.corruptFile, /\.corrupt-/)
    await assert.rejects(() => writeIndex(dir, defaultIndex()), /拒绝写入/)
    assert.equal(await repairFromQuarantine(dir), null)
    assert.ok(await readQuarantineMarker(dir))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('repairFromQuarantine：用留存的好副本恢复主文件并撤掉隔离标记', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-mem-index-'))
  try {
    const file = join(dir, MEMORIES_INDEX_FILE)
    const good = { ...defaultIndex(), rules: { restored: { enabled: true } } }
    const kept = join(dir, MEMORIES_INDEX_FILE + '.corrupt-0000000000001')
    await writeFile(kept, JSON.stringify(good), 'utf8')
    await writeQuarantineMarker(dir, { corruptFile: kept, reason: 'test', pluginVersion: '0' })
    assert.ok(await readQuarantineMarker(dir))
    const repaired = await repairFromQuarantine(dir)
    assert.equal(repaired.rules.restored.enabled, true)
    assert.equal(JSON.parse(await readFile(file, 'utf8')).rules.restored.enabled, true)
    assert.equal(await readQuarantineMarker(dir), null)
    assert.equal(existsSync(quarantineMarkerPath(dir)), false)
    await clearQuarantineMarker(dir)
    assert.equal(existsSync(join(dir, QUARANTINE_MARKER)), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
