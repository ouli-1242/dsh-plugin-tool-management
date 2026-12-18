// 版本化侧车文档：显式迁移、未来版本拒读、文件迁移失败回滚。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrateSidecarFile, migrateVersionedDocument, parseVersionedJson } from '../lib/storage-schema.js'

const v2Schema = {
  currentVersion: 2,
  missingVersion: 1,
  migrations: {
    1: (doc) => ({ ...doc, version: 2, migratedFrom1: true }),
  },
  normalize: (doc) => ({ version: 2, name: String(doc.name ?? ''), migratedFrom1: doc.migratedFrom1 === true }),
}

test('版本化迁移：缺 version 按 missingVersion 走迁移，当前版本不再迁移', () => {
  const fromOld = migrateVersionedDocument({ name: 'old' }, v2Schema)
  assert.equal(fromOld.ok, true)
  assert.equal(fromOld.fromVersion, 1)
  assert.equal(fromOld.migrated, true)
  assert.deepEqual(fromOld.value, { version: 2, name: 'old', migratedFrom1: true })

  const current = migrateVersionedDocument({ version: 2, name: 'now' }, v2Schema)
  assert.equal(current.ok, true)
  assert.equal(current.migrated, false)
  assert.deepEqual(current.value, { version: 2, name: 'now', migratedFrom1: false })
})

test('版本化迁移：坏输入与未来版本一律拒绝', () => {
  assert.deepEqual(migrateVersionedDocument(null, v2Schema), { ok: false, code: 'not-object', error: '文档不是 JSON 对象' })
  assert.equal(migrateVersionedDocument([], v2Schema).code, 'not-object')
  assert.equal(migrateVersionedDocument({ version: 3 }, v2Schema).code, 'future-version')
  assert.equal(migrateVersionedDocument({ version: '2' }, v2Schema).code, 'invalid-version')
  assert.equal(migrateVersionedDocument({ version: -1 }, v2Schema).code, 'invalid-version')
  assert.equal(migrateVersionedDocument({ version: 1.5 }, v2Schema).code, 'invalid-version')
})

test('版本化迁移：缺步骤、迁移抛错、normalize 抛错都收敛成失败结果', () => {
  const missingStep = migrateVersionedDocument({ version: 1 }, { currentVersion: 3, normalize: (d) => d })
  assert.equal(missingStep.ok, false)
  assert.equal(missingStep.code, 'unsupported-version')

  const throws = migrateVersionedDocument({ version: 1 }, {
    currentVersion: 2,
    migrations: { 1: () => { throw new Error('boom') } },
    normalize: (d) => d,
  })
  assert.deepEqual(throws, { ok: false, code: 'migration-failed', error: 'boom' })

  const badReturn = migrateVersionedDocument({ version: 1 }, {
    currentVersion: 2,
    migrations: { 1: () => [] },
    normalize: (d) => d,
  })
  assert.equal(badReturn.code, 'migration-failed')

  const badNormalize = migrateVersionedDocument({ version: 2 }, {
    currentVersion: 2,
    normalize: () => { throw new Error('bad shape') },
  })
  assert.deepEqual(badNormalize, { ok: false, code: 'migration-failed', error: 'bad shape' })
})

test('parseVersionedJson：去 BOM，坏 JSON 返回 not-json', () => {
  const bom = parseVersionedJson('\uFEFF{"version":2,"name":"a"}', v2Schema)
  assert.equal(bom.ok, true)
  assert.equal(bom.value.name, 'a')
  const bad = parseVersionedJson('{oops', v2Schema)
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'not-json')
})

test('migrateSidecarFile：旧版本落盘迁移、成功后删备份、幂等', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-schema-'))
  try {
    const file = join(dir, 'doc.json')
    await writeFile(file, JSON.stringify({ version: 1, name: 'legacy' }) + '\n', 'utf8')
    const first = await migrateSidecarFile(file, v2Schema)
    assert.equal(first.ok, true)
    assert.equal(first.changed, true)
    assert.equal(first.fromVersion, 1)
    assert.equal(first.backupPath, null)
    assert.equal(existsSync(file + '.pre-migrate.bak'), false)
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { version: 2, name: 'legacy', migratedFrom1: true })

    const second = await migrateSidecarFile(file, v2Schema)
    assert.equal(second.ok, true)
    assert.equal(second.changed, false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('migrateSidecarFile：缺失文件算成功，未来版本与损坏文件不落盘', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-schema-'))
  try {
    const missing = await migrateSidecarFile(join(dir, 'none.json'), v2Schema)
    assert.deepEqual(missing, { ok: true, changed: false, missing: true })

    const future = join(dir, 'future.json')
    const futureRaw = JSON.stringify({ version: 99, name: 'from future' })
    await writeFile(future, futureRaw, 'utf8')
    const futureResult = await migrateSidecarFile(future, v2Schema)
    assert.equal(futureResult.ok, false)
    assert.equal(futureResult.code, 'future-version')
    assert.equal(await readFile(future, 'utf8'), futureRaw)

    const broken = join(dir, 'broken.json')
    await writeFile(broken, 'not json', 'utf8')
    const brokenResult = await migrateSidecarFile(broken, v2Schema)
    assert.equal(brokenResult.ok, false)
    assert.equal(brokenResult.code, 'not-json')
    assert.equal(await readFile(broken, 'utf8'), 'not json')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('migrateSidecarFile：写迁移失败时把原文写回并清理备份', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-schema-'))
  try {
    const file = join(dir, 'doc.json')
    const original = JSON.stringify({ version: 1, name: 'keep-me' }) + '\n'
    await writeFile(file, original, 'utf8')
    let writes = 0
    const result = await migrateSidecarFile(file, v2Schema, {
      write: async (path, content) => {
        writes += 1
        if (writes === 2) throw new Error('disk full')
        await writeFile(path, content, 'utf8')
      },
    })
    assert.equal(result.ok, false)
    assert.equal(result.code, 'write-failed')
    assert.equal(result.rollback, 'restored')
    assert.equal(writes, 3)
    assert.equal(await readFile(file, 'utf8'), original)
    assert.equal(existsSync(file + '.pre-migrate.bak'), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('migrateSidecarFile：备份写不进去时不改原文件，回滚也失败时如实标注', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-schema-'))
  try {
    const file = join(dir, 'doc.json')
    const original = JSON.stringify({ version: 1, name: 'keep-me' }) + '\n'
    await writeFile(file, original, 'utf8')
    const noBackup = await migrateSidecarFile(file, v2Schema, {
      write: async () => { throw new Error('readonly') },
    })
    assert.equal(noBackup.ok, false)
    assert.equal(noBackup.rollback, 'not-attempted')
    assert.equal(await readFile(file, 'utf8'), original)

    let writes = 0
    const failedRollback = await migrateSidecarFile(file, v2Schema, {
      write: async (path, content) => {
        writes += 1
        if (writes === 1) await writeFile(path, content, 'utf8')
        else throw new Error('still readonly')
      },
    })
    assert.equal(failedRollback.ok, false)
    assert.equal(failedRollback.rollback, 'failed')
    assert.equal(await readFile(file, 'utf8'), original)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
