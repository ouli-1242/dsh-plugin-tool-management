// 作用域侧车读写：版本拒读、损坏隔离、默认名单标记迁移。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createScopeStore, SCOPE_OVERRIDES_FILE } from '../lib/scope/store.js'
import { createIntentStore, SCOPE_INTENT_FILE } from '../lib/scope/intent-store.js'

const message = (e) => String(e?.message ?? e)

async function withTempHome(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-scope-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  const hub = join(dir, 'tool-management')
  try {
    await mkdir(hub, { recursive: true })
    await fn(hub)
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(dir, { recursive: true, force: true })
  }
}

const newScopeStore = () => createScopeStore({
  withWriteLock: (fn) => fn(),
  message,
})

const newIntentStore = () => createIntentStore({
  withWriteLock: (fn) => fn(),
  message,
})

test('scope store：未来版本不读、严格读抛错、repair 不隔离也不改文件', async () => {
  await withTempHome(async (hub) => {
    const file = join(hub, SCOPE_OVERRIDES_FILE)
    const raw = JSON.stringify({ version: 2, mode: 'workspace', sessions: { s1: { scene: 'x' } } })
    await writeFile(file, raw, 'utf8')
    const store = newScopeStore()
    const loose = await store.read(true)
    assert.deepEqual(Object.keys(loose.sessions), [])
    assert.equal(loose.mode, 'session')
    await assert.rejects(() => store.readStrict(), /版本/)
    const repaired = await store.repair()
    assert.equal(repaired.ok, false)
    assert.match(repaired.error, /版本/)
    assert.equal(await readFile(file, 'utf8'), raw)
  })
})

test('scope store：损坏文件由 repair 隔离，严格读拒绝把空表当成功', async () => {
  await withTempHome(async (hub) => {
    const file = join(hub, SCOPE_OVERRIDES_FILE)
    await writeFile(file, '{broken', 'utf8')
    const store = newScopeStore()
    await assert.rejects(() => store.readStrict(), /JSON|Unexpected|JSON/)
    const repaired = await store.repair()
    assert.equal(repaired.ok, true)
    assert.match(String(repaired.quarantined), /scope-overrides\.json\.corrupt-/)
    assert.match(await readFile(repaired.quarantined, 'utf8'), /\{broken/)
  })
})

test('scope store：缺 marker 的旧名单补进新增默认关停工具，带当前 marker 的不再补', async () => {
  await withTempHome(async (hub) => {
    const file = join(hub, SCOPE_OVERRIDES_FILE)
    await writeFile(file, JSON.stringify({
      version: 1,
      mode: 'session',
      sessions: { s1: { toolTableHidden: [] } },
    }), 'utf8')
    const store = newScopeStore()
    const migrated = await store.readStrict()
    assert.deepEqual(migrated.sessions.s1.toolTableHidden, ['linkage_manager'])

    await writeFile(file, JSON.stringify({
      version: 1,
      toolTableDefaultsVersion: 2,
      mode: 'session',
      sessions: { s1: { toolTableHidden: [] } },
    }), 'utf8')
    const current = await newScopeStore().readStrict()
    assert.deepEqual(current.sessions.s1.toolTableHidden, [])
  })
})

test('scope store：正常 mutate 落盘带版本与 marker，再次读取保留', async () => {
  await withTempHome(async (hub) => {
    const store = newScopeStore()
    const saved = await store.mutate('s1', () => ({ scene: 'work' }))
    assert.equal(saved.ok, true)
    assert.equal(saved.scope.scene, 'work')
    const raw = JSON.parse(await readFile(join(hub, SCOPE_OVERRIDES_FILE), 'utf8'))
    assert.equal(raw.version, 1)
    assert.equal(raw.toolTableDefaultsVersion, 2)
    assert.equal(raw.sessions.s1.scene, 'work')
    const reread = await newScopeStore().readStrict()
    assert.equal(reread.sessions.s1.scene, 'work')
  })
})

test('intent store：未来版本读为空表、写入拒绝且不覆盖文件，repair 不隔离', async () => {
  await withTempHome(async (hub) => {
    const file = join(hub, SCOPE_INTENT_FILE)
    const raw = JSON.stringify({ version: 2, mcp: { svc: 'on' }, skillSources: {}, skills: {} })
    await writeFile(file, raw, 'utf8')
    const store = newIntentStore()
    const loose = await store.read(true)
    assert.deepEqual(Object.keys(loose.mcp), [])
    const written = await store.mutate((cur) => ({ ...cur, mcp: { svc: 'off' } }))
    assert.equal(written.ok, false)
    assert.match(written.error, /版本/)
    assert.equal(await readFile(file, 'utf8'), raw)
    const repaired = await store.repair()
    assert.equal(repaired.ok, false)
    assert.equal(await readFile(file, 'utf8'), raw)
  })
})

test('intent store：正常读写与损坏隔离', async () => {
  await withTempHome(async (hub) => {
    const store = newIntentStore()
    const saved = await store.mutate((cur) => ({
      ...cur,
      mcp: Object.assign(Object.create(null), cur.mcp, { svc: 'on' }),
    }))
    assert.equal(saved.ok, true)
    const raw = JSON.parse(await readFile(join(hub, SCOPE_INTENT_FILE), 'utf8'))
    assert.equal(raw.version, 1)
    assert.equal(raw.mcp.svc, 'on')
    const reread = await newIntentStore().read(true)
    assert.equal(reread.mcp.svc, 'on')

    await writeFile(join(hub, SCOPE_INTENT_FILE), 'not-json', 'utf8')
    const repaired = await newIntentStore().repair()
    assert.equal(repaired.ok, true)
    assert.match(String(repaired.quarantined), /scope-intent\.json\.corrupt-/)
  })
})
