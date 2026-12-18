    // ── 斜杠命令「工具」段（对话输入框里直接管六个域）────────────────────────────
    //
    // 要解决的问题：切个场景、临时停一个 MCP，都得离开当前对话去「设置 → 工具管理」。这一段把
    // 这些**可逆**动作搬进宿主的 `/` 菜单：打一个 `/` → 出现「工具」段 → 点一行原地进入该域
    // → 点一条直接启停，**菜单停在原地不关**，接着点下一条也行。
    //
    // 为什么走 `inputTriggers` 而不是更省事的 `commandUi`（官方弹窗壳，宿主 /model 用的那个）：
    // `commandUi` 注册的命令落在哪个段由宿主写死的 `SECTION_ROWS` 表决定，表里没有的一律排到
    // 「指令」段尾（dsh-client-ui-commands 的 sectionRows），插件**拿不到自己的段标题**。
    // 用户要的就是「工具」这个独立分区，所以只能走源这一层 —— 代价是弹窗壳、右下角 ✓ 与官方
    // 确认门都拿不到，状态呈现改由图标位（绿勾 / 空心框）+ 右侧灰字承担。
    //
    // 四条纪律：
    //   ① 读写一律复用面板那批 op，不新增后端通道 —— 面板能做的这里才看得到，两边不会各算一套
    //      状态（技能写完后服务端照旧走 notifyChatCatalog，官方技能目录随之重拉）。
    //   ② 只放**可逆**动作（进场景 / 启停）。增删改、导入导出、改配置仍只在面板里 —— `/` 菜单
    //      里没有确认门可用，把不可逆动作放进来就是拿用户的键盘赌他不多看一眼。
    //   ③ 宿主没有 `inputTriggers` 服务时**什么都不发生**：`ctx.inject` 是等依赖的，服务不出现
    //      回调就不跑（cordis 语义），不报错、不拖累设置页。
    //   ④ 点完不关菜单、也不在输入框留字：宿主的 `settle()` 对**非下钻**的选取一律先
    //      `reduce({type:'close'})`（input-trigger client.js），所以每次选取都交回 `{text:''}`
    //      把那串 token 抹掉，再在微任务里用官方口把菜单开回这一层 —— 连点多个开关是这个功能的
    //      主要用法。整段包在 try 里，任何一步取不到就退回"点完关菜单"，不能把功能本身带坏。
    var SLASH_SOURCE_NAME = 'tool-management'
    /** 快捷提示词那一段自己的源名（与「工具」段分开注册，才能排到官方「技能」段之后）。 */
    var QUICK_SOURCE_NAME = 'tool-quick-prompts'
    /** 「全局」保留场景的目录名 —— 与服务端 `src/memories/constants.ts` 的 `GLOBAL_SCENE` 同值。 */
    var GLOBAL_SCENE = 'global'
    /** 面包屑第一颗「工具」的出口值：半个 token，代表"回到域列表"（`header` 与 `onPick` 共用）。 */
    var SLASH_ROOT_CRUMB = '/tool-'
    /** 域清单读到的数据用多久（界面本身 5s 轮询，这里比它短一档，够一次连续输入）。 */
    var SLASH_CACHE_TTL_MS = 1500
    /**
     * 叶子行右侧那句备注截多长。宿主那一格自己会省略号（`itemDescription` 是 nowrap + ellipsis、
     * `flex:1`），但同一行还要放名字（≤40%）与灰色 alias（≤20%），留给它的大约四成 —— 先按这个
     * 宽度裁一刀，别让一行读起来像两段话。
     */
    var LEAF_NOTE_MAX = 40

    /** 图标位：启用态的绿色对勾。宿主按 `createElement(icon, {size})` 调用。 */
    function SlashOnIcon(props) {
      var s = props && props.size ? props.size : 14
      return React.createElement('svg', { width: s, height: s, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        React.createElement('path', { d: 'M3.2 8.4 6.3 11.5 12.8 4.6', stroke: '#57c27d', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }
    /** 图标位：停用态的空心框（与绿勾同尺寸，两行并排时不会跳）。 */
    function SlashOffIcon(props) {
      var s = props && props.size ? props.size : 14
      return React.createElement('svg', { width: s, height: s, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        React.createElement('rect', { x: 2.6, y: 2.6, width: 10.8, height: 10.8, rx: 3, stroke: '#6b6d75', strokeWidth: 1.6 }))
    }
    /**
     * 这一层的人话主语（0.21.2 隔离粒度）：`scope.mode` 由 `scope-get` 带回，
     * 读不到才退回面板那份（菜单这条路上面板可能根本没打开过）。
     */
    function slashLayerWord(t, scope) {
      var mode = (scope && scope.mode) || (scopeIsWorkspace() ? 'workspace' : 'session')
      if (mode === 'global') return t('scope.layer.global')
      return t(mode === 'workspace' ? 'scope.layer.workspace' : 'scope.layer.session')
    }
    /**
     * 全局层那份快照：`sessionId: ''` = **没有会话层**。
     *
     * 形状与 `scope-get` 在全局粒度下的回答逐字一致（`sessionId: ''` / `overrides: {}` /
     * `mode: 'global'`）—— 域表就是这么区分"写哪一层"的，所以这里不能自己另造一套。
     */
    function slashGlobalLayer() {
      return { sessionId: '', overrides: {}, effective: {}, scene: null, mode: 'global' }
    }
    /**
     * 这份菜单此刻该读写哪一层：`''` = 全局。
     *
     * 全局粒度（0.21.2+）下**没有会话层** —— 服务端 `scope-get` 对任何 sessionId 回的也是
     * 全局层。菜单必须照着这份回答走：继续拿真实 sessionId 去读，会把"保留着但早已不生效"
     * 的旧覆盖当成现状显示；去写则整条被服务端的全局闸拒掉（用户 2026-10-21 实测：点一下
     * 弹出「没有会话层可写」）。全局模式下"改这一条"本来就该改那份共用的设置。
     */
    function slashLayerIdOf(scope, sessionId) {
      return scope && scope.mode === 'global' ? '' : sessionId
    }
    /**
     * 六个域的读法与写法。
     *
     * `opts.quickPrompts` = 兼容页那颗「快捷提示词」开关：开着时快捷词并进「提示词」这一域
     * （用户 2026-10-01 裁定：这一域叫「提示词」，全局与快捷两类都在里面，各自一个分组标题）。
     *
     * `load` 回 `{items, summaryOf}`：items 是叶子行，summaryOf 由**当前显示的那批条目**算出摘要
     * （域行右侧那句话）。摘要不预先算成字符串，是因为乐观覆盖会改条目状态 —— 预先算好的那句
     * 会跟改完的列表自相矛盾（`0 启用 / 6 停用` 配上一排绿勾）。
     *
     * 每条 item 的 `run(next)` / `done(next)` 都**收目标状态为参数**：闭包里存着"读到的时候是什么
     * 状态"，连点两次就会把同一个值发两遍（第二次点了没反应）。
     *
     * 带 `single` 的那一条是**单选且没有"全关"这一态**（全局基线）：点亮它就把同组别的关掉，
     * 再点当前那条什么都不做。域级的 `exclusive` 留给"整域都是单选"的域（场景）—— 一个域里混
     * 两类时这类标记只能挂在条目上：挂在域上会把快捷词那颗开关一起管掉（关掉一条快捷词会被判成
     * "点的就是当前那条"，什么都不发生）。
     *
     * **这一域里没有"贴文字"那种行**：快捷提示词的正文是用户在输入框里自己取用的，走的是
     * `quickSource` 那一段；这一域的每一行只回答"它现在算不算生效"。
     *
     * 每条 item 的 `key` 是**域内唯一身份**，`id` 只是给人看的那一段（也是 `/` 菜单里的 alias）。
     * 两者必须分开：技能名在两个目录里可以完全一样，MCP 服务器可以在用户级和项目级各有一份 ——
     * 只按 id 找目标就会点到 A 却改了 B（表现就是"点了没反应"）。
     */
    function slashDomains(t, opts) {
      const quickOn = !opts || opts.quickPrompts !== false
      /**
       * 会话作用域（0.21.2）：`opts.scope = { sessionId, overrides, effective, scene }`，
       * 三样都来自 `scope-get`（`effective` = 服务端按四层算好、只留与全局不同的那些）。
       *
       * 有它时每一行都要做两件事：**打 `scoped`**（右侧那句「· 本会话」）与**改 `run`**
       * （写 `scope-set`）。两件事必须成对 —— 只打不改就是"显示本会话、改的却是全局"，
       * 那正是这一层要修的不一致。
       */
      const scope = (opts && opts.scope) || null
      const sessionId = scope && scope.sessionId ? String(scope.sessionId) : ''
      const inSession = sessionId !== ''
      // 隔离粒度（0.21.2）：这一层是「本会话」还是「本工作区」，跟着服务端带回的 mode 走。
      const layerWord = slashLayerWord(t, scope)
      /** 某一格在这一层的值：`{ on, scoped }`（`effective` 是服务端算好的四层并值）。 */
      function cell(domain, key, globalOn) {
        if (!inSession) return { on: globalOn === true, scoped: false }
        const map = scope.effective && scope.effective[domain]
        const over = map && typeof map[key] === 'boolean' ? map[key] : undefined
        return over === undefined ? { on: globalOn === true, scoped: false } : { on: over, scoped: true }
      }
      /** 会话层写一个布尔覆盖；全局层走原来的 op。 */
      function runFlag(domain, key, next, globalRun) {
        if (!inSession) return globalRun()
        return apiCall('scope-set', { sessionId: sessionId, domain: domain, key: key, value: next === true })
      }
      return [
        {
          key: 'scene', token: 'tool-scene', label: t('slash.domain.scene'), exclusive: true,
          load: async function () {
            const res = await apiCall('rules-list', {})
            if (!res || !res.ok) throw new Error(translateError(t, res))
            const active = res.activeScene || null
            // 两个保留场景都不列**这一域**：`_shared` 是公共基线（面板里恒为常开、不给开关），
            // `global` 是「全局」—— 它永远跟着生效，列出来就是一行永远点不动的"未启用"。
            // 注意别把这条判断复制到记忆域：全局不进场景区，但它的记忆照样要能启停。
            const scenes = (res.scenes || []).filter(function (s) { return s.shared !== true && s.global !== true })
            return {
              summaryOf: function (items) {
                const now = items.filter(function (x) { return x.on === true })[0]
                return now ? t('slash.sum.current', { name: now.id }) : t('slash.sum.count', { n: items.length })
              },
              items: scenes.map(function (s) {
                // 会话层（0.21.2）：**生效场景** = 服务端算好的（进入的 → 基线里那份 → 全局的）。
                // 所以没进入时绿勾落在正在生效的那个场景上（跟随全局 / 退出后的基线），
                // 不是一片空白 —— 一片空白会让人以为"本会话没有场景"。
                const entered = inSession && scope.overrides && typeof scope.overrides.scene === 'string'
                const effective = inSession && typeof scope.scene === 'string' ? scope.scene : active
                const isScoped = entered && scope.overrides.scene === s.name
                return {
                  id: s.name, key: s.name, label: s.name, on: s.name === effective, scoped: isScoped, note: s.description,
                  // 单选，但**关得掉**：再点当前这一项 = 退出场景（`scenes:[]` 是服务端明确支持的
                  // 写法，含义是"只注入全局与公共基线"），跟面板上那颗开关同一个出口。
                  // 运行时（档案里的 MCP / 技能 / 人设 / 工具表）由服务端在这一次调用里跟着切
                  // —— 见 `ops/scene-sync.ts` 的「两轴恒等」，这里**不需要**再补一枪 `scene-mode-set`。
                  // 会话层（0.21.2）：点亮的 = **进入**（场景层 + 需要的服务器 / 来源按租约临时运行）；
                  // 点灭的 = **退出模式**（回到会话创建时的样子）。都在服务端一条 `scope-set` 里。
                  run: function (next) {
                    if (inSession) {
                      return apiCall('scope-set', { sessionId: sessionId, domain: 'scene', value: next ? s.name : null })
                    }
                    return apiCall('rules-set-active', { scenes: next ? [s.name] : [] })
                  },
                  done: function (next) {
                    if (next) return t('slash.did.scene', { name: s.name })
                    // 全局粒度下这一下改的是全局那份场景，措辞不能再说「本会话回到创建时」
                    // —— 全局模式没有会话层可以回，那句话会读成一句假话。
                    return t(inSession ? 'slash.did.sceneOff' : 'slash.did.sceneOffGlobal', { name: s.name })
                  },
                }
              }),
            }
          },
        },
        {
          key: 'skill', token: 'tool-skill', label: t('slash.domain.skill'),
          load: async function (sessionId) {
            // 会话层（0.21.2）：项目技能根按本会话的 cwd 推导 —— 不带 sessionId 时是全部
            // 活动会话的并集，菜单里会列出别的项目目录里的技能。
            const res = await apiCall('skill-state', sessionId ? { sessionId: sessionId } : {})
            const data = (res && res.data) || {}
            const items = []
            for (const root of data.roots || []) {
              if (root.removed === true) continue
              const rootName = rootDisplayName(t, root)
              // `toggleable === false` 的目录里单条技能没有开关（面板同样不给），列出来就是死行。
              if (root.toggleable === false) continue
              // **目录本身**一行，开着的也列 —— 不然只关得开、关不掉，等于半个开关。
              // 它钉在本组最上面（`first`），读起来像"组标题带一颗开关"，与技能页卡片头那颗
              // 是同一个动作（`skill-source-enable` / `skill-source-disable`）。
              // 默认来源（dsh / hub / 官方内置）与项目作用域没有来源开关，按面板口径不给。
              // 0.21.2：这一格有会话版本了（`skillSources`）—— 会话层照常列；拨开时服务端
              // 会把来源在**全局**启用（来源关着时技能级开关会被 core 吞掉）。
              if (root.scope !== 'project' && root.defaultSource !== true) {
                const srcCell = cell('skillSources', String(root.key), typeof root.globalOn === 'boolean' ? root.globalOn : root.enabled !== false)
                items.push({
                  id: rootName, key: '@' + root.key, label: rootName + ' · ' + t('slash.skill.sourceRow'),
                  on: srcCell.on, scoped: srcCell.scoped, group: rootName, first: true,
                  run: function (next) {
                    if (inSession) {
                      return apiCall('scope-set', { sessionId: sessionId, domain: 'skillSources', key: String(root.key), value: next })
                    }
                    return apiCall('scope-intent-set', { domain: 'skillSources', keys: [String(root.key)], value: next ? 'on' : 'off' })
                  },
                  done: function (next) { return t(next ? 'slash.did.sourceOn' : 'slash.did.sourceOff', { name: rootName }) },
                })
              }
              // 目录停用时**照样把里面的技能读进来**，只是由覆盖表那一层先不显示（`effective`）：
              // 这样"重新启用"当场就能把原本生效的那几条摆回来，不用等下一次真读。状态按"假设来源
              // 开着"算 —— 服务端的 `managerEnabled = 可写 && 来源启用 && 单条没被关掉`，来源关着时
              // 它恒为 false，而单条自己的意图在 `managerOverride` 里，把来源那一项补成 true 就是
              // 启用之后会读到的值。
              // 全局口径读意图（租约期间来源状态是开着的，但别的对话看不到它下面的技能）。
              const sourceOff = (typeof root.globalOn === 'boolean' ? root.globalOn : root.enabled !== false) === false
              // 全局停用的来源照样把技能列出来（0.21.2，修「技能缺少未开启的目录」）：上面
              // 有来源那一行，拨开它（会话层把来源当作租约运行）这些技能立刻能用；
              // 状态按"假设来源开着"算 —— 与服务端 `managerEnabled` 的推导一致。
              for (const skill of root.skills || []) {
                // 被同名遮蔽的那条按了也没效果（面板不给开关，给的是「启用这个」——那是切首选，
                // 不在"可逆启停"这一类里，所以 `/` 菜单不列）。
                if (skill.shadowedBy) continue
                const view = sourceOff ? Object.assign({}, skill, { managerEnabled: true }) : skill
                // 会话层（0.21.2）：覆盖键 = `<root>/<声明名>`，与面板、注入段、模型工具同一份键。
                // 目录名与声明名不同时不能用目录名，否则写进去的覆盖永远读不到。
                const canonical = skill.declaredName || skill.name
                // 兜底读**全局意图**（`globalOn`），不是运行态：别的对话开着的技能是租约，运行态
                // 此刻为 true，但本层没覆盖时它应当显示"全局关着"（与面板同一个 skillGlobalOn）。
                const sc = cell('skills', root.key + '/' + canonical, skillGlobalOn(view))
                items.push({
                  // `key` 带来源，`id` 不带：同名技能在两个目录里各有一行时，`id` 一样而 `key` 不一样
                  // —— 只按 id 找目标会改到另一条（点了没反应就是这个）。alias 那行灰字仍显示短名。
                  id: skill.name, key: root.key + '/' + skill.name,
                  label: skill.declaredName || skill.name, on: sc.on, scoped: sc.scoped, note: skill.description,
                  // 分组标题 = 来源目录（技能页那套显示名）。技能动辄几十条又分属多个目录，
                  // 不分组就是一片平铺，找不到自己要改的那一条。
                  group: rootName,
                  run: function (next) {
                    return runFlag('skills', root.key + '/' + canonical, next, function () {
                      return apiCall(next ? 'skill-enable' : 'skill-disable', { root: root.key, name: skill.name })
                    })
                  },
                  done: function (next) { return t(next ? 'slash.did.on' : 'slash.did.off', { name: skill.name }) },
                })
              }
            }
            // 域行那句「N 启用 / M 停用」只数技能，不数目录行 —— 混进去的话数字里会多出几条
            // 根本不是技能的东西，而这句话是拿来核对"我这批技能现在什么状况"的。
            const skillSummary = slashOnOffSummary(t)
            return {
              summaryOf: function (shown) {
                return skillSummary(shown.filter(function (x) { return x.first !== true }))
              },
              items: items,
            }
          },
        },
        {
          key: 'mcp', token: 'tool-mcp', label: t('slash.domain.mcp'),
          load: async function () {
            const res = await apiCall('mcpm-list', {})
            if (!res || !res.ok) throw new Error(translateError(t, res))
            const items = (res.rows || []).map(function (row) {
              // 会话层（0.21.2，决策 9）：覆盖键是**服务器名**（与停用表、工具全名同一套），
              // 不是 `level:id` —— 会话层只回答"本会话看不看得到这台"，与它在哪一层配的无关。
              // 全局口径读**意图**（`mcpm-list` 的 `globalOn`，0.21.2）：租约期间运行态是开着的，
              // 读 `disabled` 会把"只为几个对话临时跑着"显示成全局开着。
              const mc = cell('mcp', String(row.serverName || row.id), typeof row.globalOn === 'boolean' ? row.globalOn : row.disabled !== true)
              return {
                // 同一台服务器可以在用户级与项目级各有一份（同名同 id），所以 key 带 level。
                id: row.id, key: row.level + ':' + row.id, label: row.serverName || row.id, on: mc.on, scoped: mc.scoped, note: row.notes,
                run: function (next) {
                  // 会话层（0.21.2）：开启一台全局关着的服务器会成为**本会话的租约**
                  //（连接跑起来，别的对话看不到）。没有会话 id 时退回全局意图。
                  return runFlag('mcp', String(row.serverName || row.id), next, function () {
                    return apiCall('scope-intent-set', { domain: 'mcp', keys: [String(row.serverName || row.id)], value: next ? 'on' : 'off' })
                  })
                },
                done: function (next) { return t(next ? 'slash.did.on' : 'slash.did.off', { name: row.serverName || row.id }) },
              }
            })
            return { summaryOf: slashOnOffSummary(t), items: items }
          },
        },
        {
          key: 'agent', token: 'tool-agent', label: t('slash.domain.agent'),
          load: async function () {
            const res = await apiCall('subagent-list', {})
            if (!res || !res.ok) throw new Error(translateError(t, res))
            const items = (res.subagents || []).map(function (p) {
              // 会话层（0.21.2）：覆盖键 = 人设名。
              const ac = cell('subagents', String(p.name), p.enabled !== false)
              return {
                id: p.name, key: p.name, label: p.name, on: ac.on, scoped: ac.scoped, note: p.description,
                run: function (next) {
                  return runFlag('subagents', String(p.name), next, function () {
                    return apiCall('subagent-toggle', { name: p.name, enabled: next })
                  })
                },
                done: function (next) { return t(next ? 'slash.did.on' : 'slash.did.off', { name: p.name }) },
              }
            })
            return { summaryOf: slashOnOffSummary(t), items: items }
          },
        },
        {
          key: 'preset', token: 'tool-preset', label: t('slash.domain.preset'),
          load: async function (sessionId) {
            // 会话层（0.21.2）：菜单停在某个对话里时，这一域要回答**本会话**注入的是哪一份，
            // 写也只写本会话（`scope-prompt-set`）—— 直接 `agentsmd-apply` 改的是全局
            // AGENTS.md，而当前会话冻结在自己的基线里，注入一个字都不会变（用户 2026-10-21 实测）。
            const inSession = typeof sessionId === 'string' && sessionId !== ''
            const res = await apiCall('agentsmd-list', inSession ? { sessionId: sessionId } : {})
            if (!res || !res.ok) throw new Error(translateError(t, res))
            // 本会话手写了正文时，没有任何一行预设算「生效中」（与提示词页同一判据）。
            const promptOver = inSession && scope && scope.overrides && scope.overrides.prompt && typeof scope.overrides.prompt === 'object'
              ? scope.overrides.prompt
              : null
            const sessionCustomBody = !!(promptOver && typeof promptOver.content === 'string' && promptOver.content !== '')
            const sessionPresetId = promptOver && typeof promptOver.presetId === 'string' ? promptOver.presetId : ''
            const items = (res.presets || []).map(function (p) {
              // 会话层看**真正注入的那一份**（服务端按正文比对，`sessionActive`）；全局层维持
              // 「当前基线」口径。两者都不能拿 `p.active` 充数：那是全局 AGENTS.md 的答案。
              const on = inSession ? (!sessionCustomBody && p.sessionActive === true) : p.active === true
              return {
                id: p.id, key: p.id, label: p.id, on, note: p.description,
                // 「· 本会话」只标**本会话单独应用**的那一份；沿用的全局 / 场景 / 快照不标。
                scoped: inSession && !sessionCustomBody && sessionPresetId === p.id,
                // 应用基线改的是**整轮环境**（全局 AGENTS.md）。它可逆（再应用原来那套就切回去），
                // 所以按②的口径可以进 `/`；但这里没有官方确认门可用，于是把"当前是哪套"写进域行
                // 摘要 —— 点之前屏幕上至少说清了要换掉什么。
                // 点"当前这套"不做任何事（`single`）：基线没有"全部不应用"这一态，
                // 把勾去掉等于让全局 AGENTS.md 凭空消失，那不是这里的语义。
                single: true,
                run: function () {
                  if (!inSession) return apiCall('agentsmd-apply', { id: p.id })
                  return apiCall('scope-prompt-set', { sessionId: sessionId, action: 'apply', presetId: p.id })
                },
                done: function () {
                  return inSession
                    ? t('scope.prompt.appliedToSession', { id: p.id, layer: layerWord })
                    : t('slash.did.preset', { name: p.id })
                },
              }
            })
            const quicks = await slashQuickRows(t, quickOn, sessionId)
            // 两类都在时才给全局那一组出行标题：只剩一类时，「全局提示词」这条小标题与面包屑上
            // 的域名说的是同一件事，等于把同一句话写两遍。
            if (quicks.length) for (const it of items) it.group = t('prompts.group.global')
            return {
              summaryOf: function (shown) {
                const globals = shown.filter(function (x) { return x.single === true })
                const now = globals.filter(function (x) { return x.on === true })[0]
                const quicks = shown.filter(function (x) { return x.single !== true })
                // 基线那句只数全局那一类：快捷词不是"当前生效的基线"，把它算进来这句就成谎了。
                const base = now ? t('slash.sum.current', { name: now.id }) : ''
                if (!quicks.length) return base
                // 快捷那一类给个数而不是"当前是哪条"：它们是多对开关，说得出"开着几条"就够了。
                const on = quicks.filter(function (x) { return x.on === true }).length
                const tail = t('slash.sum.quick', { on: on, total: quicks.length })
                return base ? base + ' · ' + tail : tail
              },
              items: items.concat(quicks),
            }
          },
        },
        {
          key: 'memory', token: 'tool-memory', label: t('slash.domain.memory'),
          load: async function (sessionId) {
            // 会话层（0.21.2）：带 sessionId 时 `activeScene` 是本会话生效的场景（钉住的 /
            // 跟随全局），默认列出的记忆才与这个对话实际注入的一致。
            // `evolution-status` 并行读：它给自主记忆的层开关与当前工作区 hash；失败就只列用户记忆。
            const [res, evoStatus] = await Promise.all([
              apiCall('rules-list', sessionId ? { sessionId: sessionId } : {}),
              apiCall('evolution-status', sessionId ? { sessionId: sessionId } : {}).catch(function () { return null }),
            ])
            if (!res || !res.ok) throw new Error(translateError(t, res))
            const active = res.activeScene || ''
            // 场景显示名（`global` → 「全局」）：分组标题用它，别让用户在 `/` 菜单里看到磁盘名。
            const labels = {}
            for (const s of res.scenes || []) if (s && s.name) labels[s.name] = s.label || s.name
            // 工作区显示名：`rules-list` 的 `workspaces[]` 是权威（读登记表）。
            // 缺了它，工作区记忆的分组标题会退成裸 `_ws` —— 那是内部目录名，
            // 用户看不出这是「哪个项目」的记忆。与记忆页 `memoryView` 同一口径。
            const wsLabels = {}
            for (const w of res.workspaces || []) if (w && w.hash) wsLabels[String(w.hash)] = String(w.label || '')
            // 当前对话所在的工作区（自主记忆那侧已经在用同一个来源）：`_ws/<hash16>` 里的 hash。
            const curWsHash = String((evoStatus && evoStatus.workspace && evoStatus.workspace.hash) || '')
            const toRow = function (r) {
              // 记忆的场景 = group 的第一段（与服务端 `sceneOf` 同一口径，见 memories/projection.ts）。
              const scene = String(r.group || '').split('/')[0]
              // 会话层（0.21.2）：覆盖键 = 记忆 id（`<场景>/<名>`）。
              const mc = cell('memory', String(r.id), r.enabled !== false)
              // 工作区记忆的 `scene` 是 `_ws`（组的第一段），真正的工作区在第二段
              // （`_ws/<hash16>`）：用 hash 去 `wsLabels` 查项目名。
              const isWs = scene === '_ws'
              const wsHash = isWs ? String(r.group || '').split('/')[1] || '' : ''
              const wsName = wsHash !== '' ? (wsLabels[wsHash] || '') : ''
              return {
                id: r.id, key: r.id, label: r.name, on: mc.on, scoped: mc.scoped, note: r.excerpt || r.description,
                scene: scene,
                group0: String(r.group || ''),
                // 打了字会跨场景搜，那时按场景分组才看得清是哪里的记忆。
                // 工作区那组优先用项目名，查不到才退 hash 短码 —— 裸 `_ws` 是内部目录名，
                // 用户看不出这是哪个项目的记忆。
                group: isWs
                  ? (wsName !== '' ? wsName : (wsHash !== '' ? wsHash.slice(0, 8) : t('slash.group.workspace')))
                  : (labels[scene] || scene || t('slash.group.noScene')),
                run: function (next) {
                  return runFlag('memory', String(r.id), next, function () {
                    return apiCall('rules-toggle', { id: r.id, enabled: next })
                  })
                },
                done: function (next) { return t(next ? 'slash.did.on' : 'slash.did.off', { name: r.name }) },
              }
            }
            const all = (res.rules || []).filter(function (r) { return r.shadowed !== true }).map(toRow)

            // 默认列**当前场景 + 「全局」+ 当前工作区**：记忆动辄上百条，全列进来等于把记忆页
            // 搬进 `/` 菜单，而这里要改的几乎总是正在用的那几个。三者都**恒常在上下文里**：
            // 全局那份对任何对话都成立；工作区那份对当前项目成立。
            //
            // 工作区那一组漏掉是错的：它和场景记忆一样在注入，用户进场景后想停掉某条工作区
            // 记忆，菜单里却找不到 —— 只能退出场景才能改。而「场景记忆」与「工作区记忆」是
            // 正交的两层，不是二选一。
            const shown = active
              ? all.filter(function (r) {
                if (r.scene === GLOBAL_SCENE || r.scene === active) return true
                // 用 `group` 而不是 `key` 判：`group` 是 `_ws/<hash16>`，`key` 是记忆 id，两者形状不同。
                return r.scene === '_ws' && curWsHash !== '' && r.group0 === '_ws/' + curWsHash
              })
              : all
            // 自主记忆：与用户记忆同形，但开关写的是条目自己的 `enabled`（没有会话层覆盖）。
            // 只列会注入的 active / core / playbook —— 候选是还没被用户认可的，归档与已取代
            // 是明确不再用的，摆进"管理哪些记忆生效"的菜单只会让人以为它们还在生效。
            // 层开关关着的组整组不列：那和场景没开时不列该场景记忆是同一条口径。
            const noteRows = await slashAutoNoteRows(t, evoStatus)
            // 分组顺序由「首次出现的顺序」决定（见 `leafRows`）：宿主只在 section 变化时画
            // 标题，同组被拆开就会冒出一串重复标题。所以这里直接把条目按目标顺序排好，
            // 而不是「用户记忆全在前、自主记忆全在后」—— 那样全局自主会掉到工作区记忆后面。
            //
            // 目标顺序：全局 → 全局自主 → 工作区自主 → 工作区 → 场景。
            // 前四者都恒常在上下文里（全局对所有对话成立、工作区对当前项目成立），场景
            // 只在进入后成立，所以排最后。
            const rankOf = function (item) {
              if (item.kind === 'note') return item.noteLayer === 'global' ? 1 : 2
              if (item.scene === GLOBAL_SCENE) return 0
              if (item.scene === '_ws') return 3
              return 4
            }
            const orderItems = function (list) {
              return list.slice().sort(function (a, b) {
                const ra = rankOf(a), rb = rankOf(b)
                return ra !== rb ? ra - rb : 0
              })
            }
            const userItems = orderItems(shown.concat(noteRows))
            const userPool = orderItems(all.concat(noteRows))
            return {
              summaryOf: function (items) {
                const users = items.filter(function (x) { return x.kind !== 'note' }).length
                const notes = items.length - users
                const base = active
                  ? t('slash.sum.sceneGlobal', { scene: labels[active] || active, n: users })
                  : t('slash.sum.count', { n: users })
                return notes > 0 ? base + ' · ' + t('slash.sum.notes', { n: notes }) : base
              },
              // `noteRows` 已在 `orderItems` 里合并且排好序，这里不能再拼一次（会重复出现）。
              items: userItems,
              searchPool: active || noteRows.length ? userPool : null,
            }
          },
        },
      ]
    }

    /** 进入场景时被引擎跳过的档案键（服务端 `rules-set-active` 把 `scene-mode-set` 的 stale 并进来）。 */
    function slashModeStaleWarn(t, res) {
      const stale = res && res.modeStale
      return Array.isArray(stale) && stale.length ? t('memory.archive.stale', { items: stale.join('、') }) : ''
    }

    /**
     * 「提示词」域里快捷那一组（每一行 = 面板上那颗药丸开关，同一个动作、同一份状态）。
     *
     * 读失败或开关关着一律回空数组，**不抛**：这一域的主体是全局基线，不能因为快捷那一组读不到
     * 就把整域打成"读不到"（那连切基线都做不了了）。
     *
     * 这里列**全部**快捷词，包括已经关着的那些 —— 与贴文字那一段（`quickSource`）正好相反：
     * 那一段按 `enabled` 筛过，关掉的不再出现；如果这一域也只列开着的，关掉一条之后两个入口就
     * 都没有它了，只能回设置页去开。域是"管"的那一层，管的东西不能因为被管起来就消失。
     */
    async function slashQuickRows(t, quickOn, sessionId) {
      if (quickOn === false) return []
      let res
      // 会话层（0.21.2）：带上当前会话，服务端按本会话的覆盖算 `enabled`。
      const args = typeof sessionId === 'string' && sessionId ? { sessionId } : {}
      try { res = await apiCall('quickprompt-list', args) } catch (e) { return [] }
      if (!res || res.ok !== true) return []
      // 有会话 id 时**这一行显示的就是本会话的生效值**（上面 `enabled` 已被服务端按覆盖算过）。
      // 于是点击也必须写会话层 —— 否则「显示本会话、改的却是全局」，那正是这次要修的不一致。
      // 会话写入只走 `scope-set`（`quickprompt-toggle` 只改全局 meta.json，与 `rules-toggle`
      // 同一条纪律：带 sessionId 的全局 op 一律不当会话写入使）。
      const scoped = typeof sessionId === 'string' && sessionId !== ''
      return (res.prompts || []).map(function (p) {
        return {
          // `key` 带前缀：全局预设与快捷词各存一份目录，同名完全可能（`id` 那一格仍然显示短名）。
          id: p.id, key: 'q:' + p.id, label: p.id, note: p.description,
          on: p.enabled !== false,
          // 服务端在带 sessionId 时会额外回 `overridden`：这条被本会话覆盖了（行尾加「· 本会话」）。
          scoped: p.overridden === true,
          group: t('prompts.group.quick'),
          // 含义是"这条还出现在不在 `/` 的贴文字段里"。正文与备注一个字不动。
          run: function (next) {
            // 会话 id 在 → **永远写会话层**，与这条有没有现成覆盖无关。按 `p.overridden`
            // 分派会让"本会话还没有覆盖"的那一次点选写进全局 meta.json —— 用户以为只改了
            // 这个对话，实际上所有对话的 `/` 菜单都跟着变了（2026-10-19 实测）。
            if (!scoped) return apiCall('quickprompt-toggle', { id: p.id, enabled: next })
            return apiCall('scope-set', { sessionId: sessionId, domain: 'quickPrompts', key: p.id, value: next })
          },
          done: function (next) { return t(next ? 'slash.did.quickOn' : 'slash.did.quickOff', { name: p.id }) },
        }
      })
    }

    /**
     * 记忆域里的自主记忆两组（全局 / 本工作区）。
     *
     * 只收会注入的 `active` / `core` / `playbook`：候选还没被用户认可，归档与已取代已经退场，
     * 摆进"哪些记忆现在生效"的菜单只会让人以为它们仍在注入。层开关关着时整组不出现 ——
     * 与场景没开时不列该场景记忆同一条口径。
     *
     * 读失败一律回空数组、不抛：用户记忆那一半不能因为自主记忆读不到就整域报错。
     * 开关写的是条目自己的 `enabled`（层内全局），没有会话级覆盖，所以回执不说「本会话」。
     */
    async function slashAutoNoteRows(t, evoStatus) {
      if (!evoStatus || evoStatus.ok !== true || !evoStatus.effective) return []
      const eff = evoStatus.effective
      const hash = evoStatus.workspace && typeof evoStatus.workspace.hash === 'string' ? evoStatus.workspace.hash : ''
      const globalOn = eff.learnGlobal === true
      const workspaceOn = eff.learnWorkspace === true && hash !== ''
      if (!globalOn && !workspaceOn) return []
      let res
      try {
        // 带 hash 时服务端只把工作区条目收窄到本仓库；全局条目照常返回。
        res = await apiCall('evolution-list', hash !== '' ? { workspaceHash: hash } : {})
      } catch (e) { return [] }
      if (!res || res.ok !== true) return []
      const layerWord = function (layer) {
        return t(layer === 'global' ? 'slash.layer.global' : 'slash.layer.workspace')
      }
      const rows = (res.entries || []).filter(function (e) {
        if (!e || typeof e.id !== 'string' || e.id === '') return false
        if (e.status !== 'active' && e.status !== 'core' && e.status !== 'playbook') return false
        if (e.layer === 'global') return globalOn
        if (e.layer === 'workspace') return workspaceOn && e.workspace === hash
        return false
      })
      // 全局组排在工作区组前面：与用户记忆那一侧「全局恒常注入、排最前」同一条口径。
      // sort 稳定，组内保持 `evolution-list` 的返回顺序。
      rows.sort(function (a, b) {
        return (a.layer === 'global' ? 0 : 1) - (b.layer === 'global' ? 0 : 1)
      })
      return rows.map(function (e) {
        const name = String(e.title || e.oneLine || e.id)
        return {
          // 前缀避免与用户记忆的 `<场景>/<名>` 撞；`leafRows` 拿它当排序与写回键。
          id: 'note:' + e.id, key: 'note:' + e.id, label: name, note: e.oneLine,
          on: e.enabled !== false,
          kind: 'note',
          // 层用**字段**带出去，不要靠 `group` 的文案反推：文案是展示用的，改一次措辞
          // 就会让排序悄悄失效（而排序错位的症状是分组标题重复出现，很难联想到文案）。
          noteLayer: e.layer === 'global' ? 'global' : 'workspace',
          // 用户记忆那行「全局：所有对话生效」的尾巴对笔记是错的：笔记的开关按层生效。
          noScopeTail: true,
          group: t(e.layer === 'global' ? 'slash.memory.auto.global' : 'slash.memory.auto.workspace'),
          run: function (next) {
            return apiCall('evolution-set-enabled', { id: e.id, enabled: next })
          },
          done: function (next) {
            return t(next ? 'slash.did.noteOn' : 'slash.did.noteOff', { name: name, layer: layerWord(e.layer) })
          },
        }
      })
    }

    /** 「N 启用 / M 停用」那句摘要（技能 / MCP / 子智能体三个域共用）。 */
    function slashOnOffSummary(t) {
      return function (items) {
        let on = 0
        for (const item of items) if (item.on === true) on += 1
        return t('slash.sum.onoff', { on: on, off: items.length - on })
      }
    }

    /** 条目的身份：`key`（域内唯一）优先，没给就退回 `id`。覆盖表与点选定位都按它走。 */
    function slashItemKey(item) {
      return item.key === undefined ? String(item.id) : String(item.key)
    }

    /**
     * 一次输入期间的读缓存 + 乐观覆盖，按域放在一起。
     *
     * 为什么要覆盖表：点完一条要**立刻**看到勾翻过来，而写请求是异步的、宿主快照也要下一次
     * 候选轮询才重读。覆盖只在"这个域重新真读过一次"时清掉（读回来的是权威状态，继续压着它
     * 就会把面板那边的改动盖住），写失败也立刻撤回。
     */
    function slashState(onFresh, stampOf) {
      const entries = new Map()
      const overrides = new Map()
      /**
       * 当前层快照的代号。每次 `scope-get` 回来发现内容变了就 +1：
       *   · 读到的清单是按**开始那一刻**的层烘出来的（每条 `on` 都来自 `effective`），
       *     晚于层更新落地的读不许清乐观勾（0.21.2 复核三：进场景后勾要等重开菜单）；
       *   · `dirty` = 写过之后还没有一次 `scope-get` 回来 —— 这一窗里读到的层一定是旧的。
       * 取不到时退回 0：只影响"这一拍算不算权威"，不会把功能带坏。
       */
      const stampNow = function () {
        try { return stampOf() } catch (e) { return { rev: 0, dirty: false } }
      }
      const overrideKey = function (domainKey, itemKey) { return domainKey + '/' + itemKey }
      const clearOverrides = function (domainKey) {
        const prefix = domainKey + '/'
        for (const key of Array.from(overrides.keys())) if (key.indexOf(prefix) === 0) overrides.delete(key)
      }
      /**
       * 缓存键 = 域名 + 会话 id（0.21.2）。
       *
       * **会话 id 必须进键**：域表是带 scope 造出来的，每一条的 `run` 都闭包住了"写哪个会话"
       * 与那一层的 `scoped` 标记。只按域名缓存时，A 对话读来的那批行会被 B 对话在 1.5 秒内
       * 直接复用 —— 屏幕上显示的是 A 的勾，点下去写的是 A 的覆盖。它不报错，只在两个对话
       * 交替打开菜单时出现。
       *
       * `sessionId` 同时透给 `domain.load`：「提示词」域的全局预设组（`agentsmd-list` 的
       * `sessionActive`）与快捷词组（`quickprompt-list` 的会话投影）都按它取数。
       */
      const cacheKeyOf = function (domain, sessionId) { return domain.key + "\u0000" + String(sessionId || "") }
      /**
       * 每个域的"第几次改动"计数 + "还没落地的写"条子（0.21.2）。
       *
       * 为什么两个都要：改成"先交旧值、后台重读"之后，一次读可能**在用户点下开关之前**就发出了，
       * 它回来的是改动前那份 —— 直接压住缓存并清掉乐观覆盖，勾就会当着用户的面翻过去又弹回来
       * （用户实测「点击后会先勾选，然后消失，然后再勾选」）。
       *   · `writes`：点下去（`mark`）与写落地（`settle`）各 +1 —— 比它更早发出的读一律算"过期数据"；
       *   · `pending`：点下去 +1、落地 / 失败 -1 —— 只要还有写在飞，任何读回来的都不许清乐观状态。
       */
      const writes = new Map()
      const pending = new Map()
      const bumpWrite = function (domainKey) { writes.set(domainKey, (writes.get(domainKey) || 0) + 1) }
      const beginWrite = function (domainKey) {
        bumpWrite(domainKey)
        pending.set(domainKey, (pending.get(domainKey) || 0) + 1)
      }
      const endWrite = function (domainKey) { pending.set(domainKey, Math.max(0, (pending.get(domainKey) || 0) - 1)) }
      /** 一次真读：in-flight 记在缓存里，**旧值原样留着**给"先交旧的"那条路用。 */
      const startRead = function (domain, sessionId, key) {
        const stale = entries.get(key)
        const hasStale = stale !== undefined && stale.value !== undefined
        const seq = writes.get(domain.key) || 0
        // 这次读用的是哪一份层快照：清单里的 `on` 在 `domain.load` 那一刻就烘进去了。
        const stamp = stampNow()
        const promise = Promise.resolve().then(function () { return domain.load(sessionId) }).then(function (value) {
          // 只有"点下去之后没有再过改动、且此刻没有在飞的写"时，这份数据才算权威 ——
          // 那时才允许收掉乐观覆盖并把缓存标新鲜。否则留着旧值但标过期，下一读再对齐。
          // 层快照换过内容 / 写过还没重新读到层：这份清单按旧层算的勾，同样不算权威。
          const current = stampNow()
          const authoritative = current.rev === stamp.rev && current.dirty !== true &&
            (writes.get(domain.key) || 0) === seq && (pending.get(domain.key) || 0) === 0
          if (authoritative) clearOverrides(domain.key)
          entries.set(key, { at: authoritative ? Date.now() : 0, value: value })
          // 后台读回来的正是"刚才那一屏缺的那一拍"：菜单还开着就让它重取一次候选。
          try { if (onFresh) onFresh(sessionId) } catch (e) { /* 刷不动只是晚一拍 */ }
          return value
        }, function (error) {
          // 读失败：**有旧值就退回继续供旧值**（一次读盘失败不该把菜单打成空屏），
          // 没有旧值才删掉条目，让下一次点重新走冷读。回旧值时**只回 at/value** ——
          // 把这次失败的 promise 留在条目上，下一次读会永远拿到同一个已拒绝的 Promise。
          if (hasStale) entries.set(key, { at: stale.at, value: stale.value })
          else entries.delete(key)
          throw error
        })
        entries.set(key, { at: hasStale ? stale.at : 0, value: hasStale ? stale.value : undefined, promise: promise })
        return promise
      }
      /**
       * 读一个域的清单。**恒回 Promise**（哪怕命中的是缓存）—— 点选那条路上调用方直接
       * `.then(...)`，交一个普通对象就是 `onPick` 同步抛异常，而宿主的 `settle()` 不包 try：
       * 整次点击什么都没发生（菜单开着、点了没反应，也不报错）。
       */
      const read = function (domain, sessionId) {
        const key = cacheKeyOf(domain, sessionId)
        const hit = entries.get(key)
        if (hit !== undefined && hit.value !== undefined) {
          // 后台重读在飞时也**先交旧值**（0.21.2）：进入场景后 `prefetchAfterScene` 会并行
          // 预读六域，用户若这期间点进某一域，等那份冷读就等于又卡回「切过去没有立即响应」。
          // 旧值先画，读回来由 `onFresh` 让宿主重取候选，那一屏自己会跟上。
          if (hit.promise !== undefined) return Promise.resolve(hit.value)
          if (Date.now() - hit.at < SLASH_CACHE_TTL_MS) return Promise.resolve(hit.value)
          // 过期但手里有旧值：**立刻把旧值交出去**，同时后台重读。
          // 这一条才是"卡顿"的正解：`skill-state` 冷启实测 3.4s，同步等它等于菜单停在上一屏、
          // 用户那几下键像被吃掉；先给旧的（行与勾都在），新数据落地后再让宿主重取一次。
          startRead(domain, sessionId, key).catch(function () { /* 已退回旧值，不再抛给调用方 */ })
          return Promise.resolve(hit.value)
        }
        if (hit !== undefined && hit.promise !== undefined) return hit.promise
        return startRead(domain, sessionId, key)
      }
      /** 把某一条缓存标成"过期但留着"（旧值照旧先交出去，重读在后台）。 */
      const expireKey = function (key) {
        const hit = entries.get(key)
        if (hit === undefined || hit.promise !== undefined || hit.value === undefined) return
        entries.set(key, { at: 0, value: hit.value })
      }
      /**
       * 层快照换了内容：每一域清单里的勾都是按旧层算的，全部标过期。
       * 旧值仍先交出去（菜单不当场空屏），下一读按新层重算；还在飞的那条由 `startRead`
       * 的代号判据自己拒绝落成"新鲜"。
       */
      const expireAll = function () {
        for (const key of Array.from(entries.keys())) expireKey(key)
      }
      /**
       * 写落地：撤掉条子、让**被改的那一域**过期重读。
       * 从前这里清的是整张表，下一次候选就得把六个域全部冷读一遍（点一下卡一下）。
       */
      const settle = function (domain, sessionId) {
        endWrite(domain.key)
        bumpWrite(domain.key)
        expireKey(cacheKeyOf(domain, sessionId))
        // 进 / 出场景会同时改好几个域的运行态 —— 场景一开，MCP / 技能 / 人设那几批列表 op 回的
        // 都是旧状态，不能只作废场景自己（其余写只动自己那一域）。
        if (domain.key === 'scene') {
          for (const key of Array.from(entries.keys())) {
            bumpWrite(key.split("\u0000")[0])
            expireKey(key)
          }
        }
      }
      /** 写被拒（锁定 / 失败）：只撤条子，缓存里那份仍然作数。 */
      const abort = function (domain) { endWrite(domain.key) }
      /**
       * 进入某个域那一刻的开关快照（0.21.2，用户裁定）：列表顺序**只在重新进入这一域时重排**。
       * 点一条之后勾翻过来就把那一条顶到前面，等于逼用户重新找那一行，还容易顺手点错下一条。
       */
      const orderSnap = new Map()
      const orderOf = function (domain, sessionId, items) {
        const key = cacheKeyOf(domain, sessionId)
        let snap = orderSnap.get(key)
        if (snap === undefined) {
          snap = new Map()
          for (const item of items) snap.set(slashItemKey(item), item.on === true)
          orderSnap.set(key, snap)
        }
        return snap
      }
      /** 换了一层（回到域列表 / 进了另一个域）就作废快照：下一次渲染按此刻的真值重排。 */
      const forgetOrder = function () { orderSnap.clear() }
      /**
       * 把覆盖表叠到读回来的条目上（返回新数组，不改缓存里那份）。
       *
       * 顺带按**叠完之后**的状态收掉整组：技能目录被（真读或乐观）判成停用时，它里面的技能行不再
       * 出现。服务端在这种组合下根本不让单条生效，留着那几行就是"看得见、点了没反应"；而"目录关了
       * 勾还在"这种半截状态，用户读到的意思是"里面还有技能"，跟面板与下一次真读都对不上。
       */
      const effective = function (domain, items) {
        const mapped = items.map(function (item) {
          const o = overrides.get(overrideKey(domain.key, slashItemKey(item)))
          return o === undefined ? item : Object.assign({}, item, { on: o })
        })
        // 会话作用域（0.21.2）：`scoped` 由**域自己**在 load 里打（只有那六个域知道自己的覆盖键），
        // 这里只负责把乐观覆盖叠加后的 `on` 带过去 —— 两者是不同的东西：`scoped` 是"这一格与
        // 全局不一样"，`on` 是"这一格现在开着没有"。
        const offGroup = {}
        for (const item of mapped) if (item.first === true && item.on !== true) offGroup[item.group] = true
        if (!Object.keys(offGroup).length) return mapped
        return mapped.filter(function (item) { return item.first === true || !offGroup[item.group] })
      }
      /**
       * 记一次"用户已经把它改成 next"。
       *
       * 单选的那一类（场景域的整域 `exclusive`；提示词域里全局那一组的每条 `single`）改一个就是
       * 把别的关掉，只记一条会让屏幕上同时出现两个绿勾，直到下一次真读才自己对齐 —— 那正是
       * "界面在骗人"的那几百毫秒。
       *
       * **只压同组**：提示词这一域里全局基线是单选、快捷词是多对开关，两类共处一域。不按分组收
       * 的话，点亮一条快捷词会把当前生效的那份基线的勾一起抹掉（覆盖表说的是假话，而下一次真读
       * 又把它翻回来 —— 表现就是勾自己跳了一下）。
       */
      const mark = function (domain, items, item, next) {
        // 点下去的那一刻就记一条"未落地的写"：在那之前 / 之间发出的读都不算权威，
        // 不许清掉乐观状态（否则勾翻过去又弹回来）。
        beginWrite(domain.key)
        const touched = [overrideKey(domain.key, slashItemKey(item))]
        overrides.set(touched[0], next)
        if ((domain.exclusive === true || item.single === true) && next === true) {
          for (const other of items) {
            if (slashItemKey(other) === slashItemKey(item) || other.on !== true) continue
            if ((other.group || '') !== (item.group || '')) continue
            const otherKey = overrideKey(domain.key, slashItemKey(other))
            overrides.set(otherKey, false)
            touched.push(otherKey)
          }
        }
        return touched
      }
      /** 只读缓存，绝不触发读：域行要当场决定那句摘要怎么写，不能等一次盘。 */
      const peek = function (domain, sessionId) {
        const hit = entries.get(cacheKeyOf(domain, sessionId))
        return hit !== undefined && hit.value !== undefined ? hit.value : undefined
      }
      const unmark = function (keys) { for (const key of keys) overrides.delete(key) }
      return { read: read, peek: peek, effective: effective, mark: mark, unmark: unmark, settle: settle, abort: abort, orderOf: orderOf, forgetOrder: forgetOrder, expireAll: expireAll }
    }

    /** 名字 / 标题的小写包含匹配（宿主不对 source 的结果二次排序，官方技能源也是自己排的）。 */
    function slashMatch(needle, item) {
      if (!needle) return true
      const q = needle.toLowerCase()
      return String(item.id).toLowerCase().indexOf(q) >= 0 || String(item.label).toLowerCase().indexOf(q) >= 0
    }
