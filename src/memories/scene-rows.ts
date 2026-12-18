/** 场景行投影：场景记录为准，记忆条数由快照统计。 */

import { GLOBAL_SCENE, SHARED_GROUP } from './constants.js'
import type { RulesIndex, SceneRow } from './memories-types.js'
import { enabledSceneOf, resolveActiveScenes, sceneLabel, sceneOf, sceneOrderOf } from './projection.js'
import type { Snapshot } from './snapshot.js'

/**
 * 场景行：**以索引的场景记录为准**（空场景也在列表里），记忆条数由快照统计。
 *
 * `override`= 本会话钉住的场景。给了就按它算 `active` / `selectable` —— 少了这一步
 * `rules-list` 里 `activeScene` 已经按会话投影了，而 `scenes[]` 每一行还报着全局值：
 * 场景页的「当前」标签、记忆页的场景卡、单选置灰全都不动，表现就是「切换场景没反应」
 * 。
 */
export function buildSceneRows(snap: Snapshot, index: RulesIndex, override?: string | null): SceneRow[] {
  const names = new Set<string>([GLOBAL_SCENE, ...Object.keys(index.scenes || {}), ...snap.scenes])
  const counts = new Map<string, number>()
  for (const rule of snap.rules) {
    if (rule.shadowed) continue
    const scene = sceneOf(rule.group)
    if (scene === '') continue // 无场景归属的记忆（旧根层遗留）不归属任何场景
    counts.set(scene, (counts.get(scene) || 0) + 1)
  }
  const known = [...names]
  const { active } = resolveActiveScenes(index, known, override)
  const enabledScene = enabledSceneOf(index, override)
  return known
    .map((name) => ({
      name,
      label: sceneLabel(name, index),
      order: sceneOrderOf(index, name),
      count: counts.get(name) || 0,
      active: active.has(name),
      shared: name === SHARED_GROUP,
      global: name === GLOBAL_SCENE,
      description: index.scenes?.[name]?.description || '',
      prompt: index.scenes?.[name]?.prompt || '',
      // 单选模型下"能不能点开"：已被别的场景占用时，这个开关要置灰。
      selectable: name !== SHARED_GROUP && name !== GLOBAL_SCENE && (enabledScene === null || enabledScene === name),
      locked: index.scenes?.[name]?.locked === true,
    }))
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
}
