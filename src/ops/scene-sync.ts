// rules 域里需要包装的那四个 op（从 index.ts 的 handlers 表抽出）。
//
// rules 域的**其余 op 由 ./memories/service.ts 直接 spread 进表**，不经过本文件 —— 这里只放
// 四个要走「场景 ↔ 全局基线同步」包装的写 op。

import { GLOBAL_SCENE, SHARED_GROUP } from '../memories/constants.js'

/** 参数形态不归本层管（多场景 / 非法名 / `all`）：交给原 op 校验并报错，运行时一律不动。 */
const SKIP = Symbol('skip')

/**
 * 「启用集合」与「当前模式」是同一个意图的两片状态：`active` 决定记忆与绑定的提示词按哪个
 * 场景注入，`mode.scene` 决定运行时（MCP / 技能 / 人设 / 工具表 / 快捷词）停在哪份档案上。
 * 两者必须恒等 —— 每次只有一个动，就会有一个方向坏掉：拨开关不应用档案（面板走的是只改
 * 档案那条老路，见 45-scenes.js 的 ⚠️ 注释），或者 `/` 菜单进 / 出场景只写 `active`
 * （用户反馈，图见 CHANGELOG）。
 *
 * 所以这里**在服务端兜住这条不变量**，而不是要求每个调用方各开两枪：`rules-set-active` 是
 * "我要让哪个场景生效"的那个 op，四个调用方（面板开关、`/` 菜单、模型工具、以后新增的入口）
 * 只要调它，运行时就会跟着对齐。
 *
 * 顺序是**先切运行时、后写启用集合**：引擎会校验场景存在、没被锁、绑的工具表方案还在，
 * 它拒绝时启用集合必须一个字都不动。反过来（先写 active）留下的正是"开关过去了、运行时没切"
 * 那个半截状态 —— 也就是这一版要消灭的东西。
 */
async function syncModeToActive(args: any, deps: SceneSyncOpsDeps): Promise<any | null> {
  const want = targetSceneOf(args)
  if (want === SKIP) return null
  if (want === (await deps.currentModeScene())) return null
  return deps.sceneModeSet({ scene: want })
}

/**
 * 从 `scenes:[...]` 里取出"这一次要让哪个场景生效"（`null` = 一个都不让 = 退出模式）。
 *
 * 保留名的过滤与去重和 `rulesSetActive` **同源**（同一份常量，不是抄一份）：`_shared` 与
 * `global` 恒常生效，不进显式集合 —— 所以 `['global','_shared']` 与原 op 一样读成"清空"。
 * 收敛后仍多于一个 = 单选模型下的非法请求，原 op 会拒，这里回 SKIP 让运行时一动不动
 * （宁可少切一次，也不要按一个原 op 马上要拒绝的参数去改运行时）。
 */
function targetSceneOf(args: any): string | null | typeof SKIP {
  if (args && args.all === true) return SKIP
  const raw = args && args.scenes
  if (!Array.isArray(raw)) return SKIP
  const names: string[] = []
  for (const item of raw) {
    const name = String(item == null ? '' : item).trim()
    if (!name || name === SHARED_GROUP || name === GLOBAL_SCENE) continue
    if (names.indexOf(name) < 0) names.push(name)
  }
  return names.length > 1 ? SKIP : (names[0] ?? null)
}

/** 场景同步 op 的依赖：AGENTS.md 同步与当前场景查询。 */
export interface SceneSyncOpsDeps {
  /**
   * 场景 ↔ 全局基线（AGENTS.md）同步包装：先执行原逻辑，成功后把当前场景绑定的提示词
   * 写进 `~/.dsh/AGENTS.md`（或关掉场景时恢复进场景前的基线）。
   */
  withAgentsMdSync(res: any): Promise<any>
  /** 当前模式停在哪个场景（`null` = 自由模式）。 */
  currentModeScene(): Promise<string | null>
  /**
   * 引擎的 `scene-mode-set`，**必须是包过一层的那份**（带锁定守卫与人设 / 技能目录重算）：
   * 直调未包装的会让"从 `/` 进场景"绕过锁定拒绝，与面板行为分叉。
   */
  sceneModeSet(args: { scene: string | null }): Promise<any>
  /**
   * 模型工具表方案绑定落在**当前启用场景**时的即时生效：
   * 把关停名单整体换成那份方案。缺席或抛错都不拦保存本身（与 AGENTS.md 同步同口径）。
   */
  onToolTablePresetChanged?(scene: string, value: string): Promise<void>
  /**
   * 场景当前绑定的工具表方案（`''` = 未绑定）。保存面板每次都会带上 `toolTablePreset`，
   * 绑定没变时下发会把停在该场景的会话里手动调过的名单整份覆盖掉 —— 先比一次，没变就不发。
   * 缺席（旧装配）时按"每次都变"处理，保持旧行为。
   */
  currentToolTablePreset?(scene: string): Promise<string>
  /**
   * 快捷提示词勾选集落在**当前启用场景**时的即时生效：与「改档案 = 立刻生效」
   * 同一条路（走 `scene-archive-save`，含 stale 清理与快照并入）。`null` = 解绑 = 这一域
   * 回到"保持现状"，运行时不回滚（进场景前那批开关仍在快照里，退出照常还原）。
   */
  onQuickPromptsChanged?(scene: string, value: string[] | null): Promise<void>
  /**
   * 场景**改名**成功后的会话同步：停在这个场景里的会话要把 `scene` 与
   * 记忆键一起换到新名。不改的话，它们会指向一个不存在的场景 —— 下次有人新建同名场景，
   * 这些会话会**突然进入新场景**（档案、租约全跟着变），而用户什么都没点。
   */
  onSceneRenamed?(from: string, to: string): Promise<void>
  /**
   * 场景**删除**成功后的会话同步：停在这个场景里的会话按「退出场景」处理
   * （下层换成基线），并清掉所有会话里指向该场景记忆的覆盖。否则会话会停在"幽灵场景"：
   * 档案读不到 → 所有域静默退回全局，记忆注入还会漏掉全局当前场景。
   */
  onSceneRemoved?(name: string): Promise<void>
  /** rules service 的四个原 op；写死名字，rules 域改名会立刻红而不是静默 undefined。 */
  rulesOps: {
    'rules-set-active'(args: any): Promise<any>
    'rules-update-scene'(args: any): Promise<any>
    'rules-create-scene'(args: any): Promise<any>
    'rules-remove-scene'(args: any): Promise<any>
  }
}

/** 场景 ↔ 全局基线同步的包装 op：先跑原逻辑，成功后把当前场景绑定的提示词写进 `AGENTS.md`。 */
export function buildSceneSyncOps(deps: SceneSyncOpsDeps): Record<string, (args: any) => Promise<any>> {
  return {
    // 场景 ↔ 全局基线（AGENTS.md）同步：用户要求「切换场景，对应的提示词直接把 AGENTS.md
    // 直接修改」，所以这四个 rules 写 op 走包装 —— 先执行原逻辑，成功后把当前场景绑定的
    // 提示词写进 `~/.dsh/AGENTS.md`（或关掉场景时恢复进场景前的基线），结果并进响应
    // 的 `agentsMd` 字段（`applied` / `restored` / `unchanged` / `error`）。
    // 组装时放在 memoriesService.ops 的 spread **之后**，显式覆盖同名 op。
    //
    // `rules-set-active` 额外承担「两轴恒等」（见文件头）：先把运行时切到位，再写启用集合。
    'rules-set-active': async (args: any) => {
      const mode = await syncModeToActive(args, deps)
      if (mode && mode.ok === false) return mode
      const res = await deps.rulesOps['rules-set-active'](args)
      if (!res || res.ok === false) return res
      // 引擎跳过的档案键（本机已不存在的服务器 / 技能键）并进来给调用方 —— 面板与 `/` 都要
      // 那句"进了，但没全进"。
      const stale = mode && Array.isArray(mode.stale) && mode.stale.length ? mode.stale : null
      return deps.withAgentsMdSync(stale ? Object.assign({}, res, { modeStale: stale }) : res)
    },
    'rules-update-scene': async (args: any) => {
      const res: any = await deps.rulesOps['rules-update-scene'](args)
      // 改名成功后，停在这个场景里的会话跟着换名。要在下面两个绑定回调
      // **之前**做：它们按场景名找当前模式 / 档案，旧名这时候已经不存在了。
      const renamedFrom = res && res.ok !== false && typeof res.renamedFrom === 'string' ? res.renamedFrom : ''
      const finalName = String((res && res.scene && res.scene.name) || (args && args.nextName) || (args && args.name) || '')
      if (renamedFrom !== '' && finalName !== '' && deps.onSceneRenamed !== undefined) {
        try { await deps.onSceneRenamed(renamedFrom, finalName) } catch { /* 会话同步失败不拦保存；下次启动的孤儿修复会兜 */ }
      }
      // 工具表方案绑定改动：改的是**当前启用场景**且这次真的带了这一参数时即时生效；
      // 改名在场景处于模式中时会被拦（rulesUpdateScene 的 sceneInMode），所以这里 finalName 就是生效场景的名字。
      if (res && res.ok !== false && deps.onToolTablePresetChanged && args && args.toolTablePreset !== undefined) {
        const nextPreset = String(args.toolTablePreset)
        // 面板编辑态的 payload 恒定携带这个字段，即使这次只改了描述。绑定没变时下发会把
        // 停在场景里的会话中手动调过的名单整份换掉 —— 与模型侧 `scene-archive-save` 的
        // `nextPreset !== prevPreset` 同口径。读不到旧绑定时按"变了"处理，保持旧行为。
        let prevPreset: string | null = null
        if (deps.currentToolTablePreset) {
          try { prevPreset = await deps.currentToolTablePreset(finalName) } catch { prevPreset = null }
        }
        if (prevPreset === null || nextPreset !== prevPreset) {
          try { await deps.onToolTablePresetChanged(finalName, nextPreset) } catch { /* 即时生效失败不拦保存；下次进/退场景会对齐 */ }
        }
      }
      // 快捷提示词勾选集同理：只有这次真的带了这一参数才动（不传 = 不碰这一域）。
      if (res && res.ok !== false && deps.onQuickPromptsChanged && args && args.quickPrompts !== undefined) {
        try {
          await deps.onQuickPromptsChanged(finalName, Array.isArray(args.quickPrompts) ? args.quickPrompts.map((x: unknown) => String(x)) : null)
        } catch { /* 同上 */ }
      }
      return deps.withAgentsMdSync(res)
    },
    'rules-create-scene': async (args: any) => deps.withAgentsMdSync(await deps.rulesOps['rules-create-scene'](args)),
    'rules-remove-scene': async (args: any) => {
      const res: any = await deps.rulesOps['rules-remove-scene'](args)
      if (res && res.ok !== false && deps.onSceneRemoved !== undefined) {
        try { await deps.onSceneRemoved(String(res.name || (args && args.name) || '')) } catch { /* 会话同步失败不拦删除；下次启动的孤儿修复会兜 */ }
      }
      return deps.withAgentsMdSync(res)
    },
  }
}
