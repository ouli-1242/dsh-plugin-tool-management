// hub 旧布局迁移与五类回收站（移动、清单、校验、恢复、清除）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  isValidTrashPayloadPath,
  listTrashEntries,
  migrateHubLayoutSync,
  moveOutOfTrash,
  moveToTrash,
  purgeTrashEntry,
  readTrashEntry,
} from '../lib/hub.js'

test('migrateHubLayoutSync：旧 hub / 根下侧车 / 补丁备份 / 技能回收站一并归位，且幂等不覆盖', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-home-'))
  try {
    const hub = join(home, 'tool-management')
    await mkdir(join(home, 'dsh-plugin-tool-management'), { recursive: true })
    await writeFile(join(home, 'dsh-plugin-tool-management', 'legacy.txt'), 'legacy', 'utf8')
    await mkdir(join(hub, 'agents-md'), { recursive: true })
    await writeFile(join(hub, 'agents-md', 'preset.md'), 'p', 'utf8')
    await writeFile(join(hub, 'rules-index.json'), '{}', 'utf8')
    await mkdir(join(hub, 'memories-trash', 'old-entry'), { recursive: true })
    await writeFile(join(hub, 'memories-trash', 'old-entry', 'manifest.json'), '{}', 'utf8')
    await mkdir(join(hub, 'trash', 'skill-entry'), { recursive: true })
    await writeFile(join(hub, 'trash', 'skill-entry', 'manifest.json'), '{}', 'utf8')
    await writeFile(join(home, 'dsh-plugin-tool-management-notes.json'), 'notes', 'utf8')
    await writeFile(join(home, 'cordis.patch.yml.bak-20250101-010203'), 'bak', 'utf8')
    await mkdir(join(home, 'profiles', 'p1'), { recursive: true })
    await writeFile(join(home, 'profiles', 'p1', 'cordis.patch.yml.bak-20250101-010204'), 'pbak', 'utf8')

    migrateHubLayoutSync(home)

    assert.equal(await readFile(join(hub, 'legacy.txt'), 'utf8'), 'legacy')
    assert.equal(await readFile(join(hub, 'prompts', 'preset.md'), 'utf8'), 'p')
    assert.equal(await readFile(join(hub, 'memories-index.json'), 'utf8'), '{}')
    assert.equal(await readFile(join(hub, 'trash', 'memories-trash', 'old-entry', 'manifest.json'), 'utf8'), '{}')
    assert.ok(existsSync(join(hub, 'trash', 'memories-trash', 'old-entry')))
    assert.ok(existsSync(join(hub, 'trash', 'skills-trash', 'skill-entry')))
    assert.equal(await readFile(join(hub, 'mcp-notes.json'), 'utf8'), 'notes')
    assert.equal(await readFile(join(hub, 'backups', 'cordis.patch.yml.bak-20250101-010203'), 'utf8'), 'bak')
    assert.equal(await readFile(join(hub, 'backups', 'cordis.patch.yml.profile-p1.bak-20250101-010204'), 'utf8'), 'pbak')

    await mkdir(join(hub, 'agents-md'), { recursive: true })
    await writeFile(join(hub, 'agents-md', 'preset.md'), 'new', 'utf8')
    migrateHubLayoutSync(home)
    assert.equal(existsSync(join(hub, 'agents-md', 'preset.md')), true)
    assert.equal(await readFile(join(hub, 'prompts', 'preset.md'), 'utf8'), 'p')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('回收站负载名谓词：只认安全的相对路径', () => {
  assert.equal(isValidTrashPayloadPath('a.md'), true)
  assert.equal(isValidTrashPayloadPath('scene/bundle/bundle.md'), true)
  assert.equal(isValidTrashPayloadPath('.DS_Store'), true)
  assert.equal(isValidTrashPayloadPath(''), false)
  assert.equal(isValidTrashPayloadPath('manifest.json'), false)
  assert.equal(isValidTrashPayloadPath('../evil.md'), false)
  assert.equal(isValidTrashPayloadPath('/abs.md'), false)
  assert.equal(isValidTrashPayloadPath('C:/x.md'), false)
  assert.equal(isValidTrashPayloadPath('a\\b.md'), false)
  assert.equal(isValidTrashPayloadPath('a//b.md'), false)
  assert.equal(isValidTrashPayloadPath('a/./b.md'), false)
  assert.equal(isValidTrashPayloadPath('bad:name.md'), false)
  assert.equal(isValidTrashPayloadPath('trailing.'), false)
  assert.equal(isValidTrashPayloadPath('trailing '), false)
})

test('moveToTrash / list / read / moveOut / purge：移动、校验、恢复、清除', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-home-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const src = join(home, 'alice.md')
    await writeFile(src, 'persona body', 'utf8')
    const rejected = await moveToTrash('subagents', 'Alice', [{ from: src, dest: '../escape.md' }])
    assert.equal(rejected.ok, false)
    assert.equal(existsSync(src), true)

    const moved = await moveToTrash('subagents', 'Alice', [{ from: src, dest: 'alice.md' }], { note: 'x' })
    assert.equal(moved.ok, true)
    assert.equal(existsSync(src), false)
    const entries = await listTrashEntries('subagents')
    assert.equal(entries.length, 1)
    assert.equal(entries[0].id, moved.id)
    assert.equal(entries[0].hasData, true)
    const manifest = await readTrashEntry('subagents', moved.id)
    assert.equal(manifest.name, 'Alice')
    assert.deepEqual(manifest.files, ['alice.md'])
    assert.deepEqual(manifest.data, { note: 'x' })

    const restored = join(home, 'restored.md')
    await moveOutOfTrash('subagents', moved.id, 'alice.md', restored)
    assert.equal(await readFile(restored, 'utf8'), 'persona body')

    assert.equal(await purgeTrashEntry('subagents', moved.id), true)
    assert.deepEqual(await listTrashEntries('subagents'), [])
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  }
})
