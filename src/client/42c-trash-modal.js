// 回收站弹窗（TrashModal）与各域分组配置；通用弹窗与列表原语在 42-shared-ui.js。
    /**
     * 每一页的回收站包含哪几组（`TrashModal` 的 `domain`）。
     * 两组的那两页 —— 技能页（技能 + 已移除的目录）、提示词页（提示词预设 + 快捷提示词）——
     * 同域但**后果不同**，所以各带标题与自己的批量条。
     * MCP 页与会话页不在这里：这两域没有回收站（2026-10-12 裁定 —— MCP 删除走宿主配置、
     * 插件不留快照；会话的「归档」列表本身就是它的回收站），界面上也不再给入口。
     */
    const TRASH_DOMAINS = {
      // `split: true` = 两组**上下平分**弹窗、各带一圈边框隔开（用户 2026-10-12：「技能和
      // 提示词的回收站是分为两部分，要两部分应该平分回收站的弹窗，两部分应该有边框进行
      // 隔离区分」）。此前两组是一条长列表一路滚到底，两组的批量条长得一模一样，
      // 读起来像同一组的两条工具条。单组的三个域（人设 / 场景 / 记忆）不走分栏。
      skills: { groups: ['skills', 'dirs'], split: true },
      prompts: { groups: ['presets', 'quick'], split: true },
      agents: { groups: ['agents'] },
      scenes: { groups: ['scenes'] },
      memories: { groups: ['memories'] },
    }
    /**
     * 回收站（2026-10-12 改成「一页一个」）：右栏保留期置顶 + 分组列表 + 每组一条批量条。
     *
     * 原先左栏是六类导航，从任何一页打开都能看到全部六类 —— 用户裁定「回收站一个功能页就是
     * 一个回收站，不需要显示其他的回收站」，于是导航整根拔掉：`domain` 决定这一页有哪几组，
     * 其余组不读也不画（少四类只读调用）。
     * 只有两个域是两组的：**技能页**（技能 + 已移除的目录）与**提示词页**（提示词预设 +
     * 快捷提示词）—— 两组的后果不同，所以各带标题与自己的批量条（2026-10-10 的裁定不变）。
     *
     * 数据在组件内部按域拉取：清单 op 都是**全局只读 op**，从哪个页打开都一样；
     * 写操作逐条调各域已有的单条 op（`runSerial`），成功后重读该域清单并回调
     * `props.onReload` 让宿主页刷新自己的数据。
     *
     * MCP 页与会话页不再有回收站入口：这两域没有回收站类目（MCP 删除走宿主配置、
     * 插件不留快照；会话的「归档」列表本身就是它的回收站）。
     *
     * props：`t` / `onClose` / `onReload`（宿主页写后刷新）/ `domain`（见 `TRASH_DOMAINS`）。
     */
    function TrashModal(props) {
      const t = props.t
      // 每类的数据槽：{ loading, error, entries }。skills 与 dirs 同源（skill-state 一份快照
      // 同时喂两类：技能 = trash 数组；目录 = 已移除的来源 roots）。
      const ds = React.useState(null)
      const data = ds[0], setData = ds[1]
      // 这一页的回收站有哪几组（见文件头 `TRASH_DOMAINS`）。打开时定死，中途不换。
      const domainCfg = TRASH_DOMAINS[props.domain] || TRASH_DOMAINS.skills
      const groupIds = domainCfg.groups
      // 分栏档：两块各占一半、各自滚动、各带边框。只有两组时才有意义。
      const split = domainCfg.split === true && groupIds.length > 1
      const bsx = React.useState(false)
      const busy = bsx[0], setBusy = bsx[1]
      const nsx = React.useState(null)
      const notice = nsx[0], setNotice = nsx[1]
      // 勾选集合。key = `<组 id>|<条目 id>` —— 提示词类两组的 id 可能撞（都叫预设 id 生成器），
      // 只按 id 记会让两组互相勾中（沿用 0.19.1 的组前缀口径）。
      const ssx = React.useState({})
      const selected = ssx[0], setSelected = ssx[1]
      // 行内二次确认。存「哪一组的哪一行在确认」，批量条的 key 为 null。
      const cfx = React.useState(null)
      const confirm = cfx[0], setConfirm = cfx[1]
      // 「已存在同名 X，是否恢复为 X（1）」确认窗（用户 2026-10-14）。null = 没开；开了就是
      // 一条 `{ group, items, kind, name, finalName }` —— 点「继续恢复」才带 `dedupe` 重发。
      const dfx = React.useState(null)
      const dupAsk = dfx[0], setDupAsk = dfx[1]
      // 「详情」只读预览（用户 2026-10-12：「回收站的每条信息应该增加一个详情按键，点开就能看
      // 这个信息是什么样子，不能更改内容，没有保存按键」）。null = 没开；开了就是一条
      // `{ group, id, name, meta, loading, error, files }`：
      //   · `meta` 非 null —— 这条记录没有负载可读（目录组只有"不再读取"这条事实），只显示
      //     来源信息，不读盘；
      //   · 否则按 `id` 调 `trash-preview`，把条目目录里的文件只读地读出来。
      const pvx = React.useState(null)
      const preview = pvx[0], setPreview = pvx[1]
      // 场景锁定（五个管理域整体冻结）。rules-list 回传 anyLocked（记忆页同一来源）。
      // 各组冻不冻**照抄 op-registry 的 `frozen` 标记**（`GROUPS[*].frozen`）：技能 / 目录 /
      // 人设 / 提示词 / 记忆五组都冻结，只有场景自己的回收站不冻 —— `scene-trash-*` 两条 op
      // 本来就没标 frozen。界面与判据同源，才不会出现"画得能点、点下去被拒"。
      const ysx = React.useState(false)
      // `props.locked` = 调用方这一层的额外只读判据（会话层的提示词回收站：恢复 / 彻底删除
      // 写的都是全局那一份，本对话改不了它）。与场景锁同一个出口，只是理由不同。
      const anyLocked = ysx[0] === true || props.locked === true, setAnyLocked = ysx[1]
      const zsx = React.useState([])
      const sceneList = zsx[0], setSceneList = zsx[1]
      // 技能来源表：只给回收站详情把 `<rootKey>/<name>` 里的根键翻成人看的名字用
      //（`custom-<uuid>` 那种串摆给人看没有意义，见 manifestInfoRows 的注释）。
      const rxs = React.useState([])
      const skillRoots = rxs[0], setSkillRoots = rxs[1]
      React.useEffect(function () { load(); return undefined }, [])
      const dataOf = function (id) { return (data && data[id]) || { loading: true, error: null, entries: [] } }
      function setSlot(id, slot) {
        setData(function (prev) { var next = Object.assign({}, prev); next[id] = slot; return next })
      }
      function load() {
        // 只读**本页这几组**（2026-10-12「一页一个」）：原先一次打开拉六类清单，
        // 为的是左栏那几个计数徽标 —— 导航拔掉后那些数字没有地方要了。
        groupIds.forEach(function (gid) {
          var g = GROUPS[gid]
          if (g.reload) { g.reload(); return }
          readGroup(gid, g.op, g.pick)
        })
        // 锁定态（只读判断，失败不拦 —— 写操作到了服务端还有 frozen 这道闸）；
        // `sceneList` 只有记忆组用得上（每条要说清属于哪个场景）。
        // 技能来源表只给回收站详情翻根键用：读不到就退回原键，不因为这一趟失败影响列表。
        if (groupIds.indexOf('skills') >= 0) {
          apiCall('skill-state', {}).then(function (res) {
            if (res && res.ok) setSkillRoots(res.roots || [])
          }).catch(function () { })
        }
        var needLock = groupIds.some(function (gid) { return GROUPS[gid].frozen === true || gid === 'memories' })
        if (!needLock) return
        apiCall('rules-list', {}).then(function (res) {
          if (res && res.ok) { setAnyLocked(res.anyLocked === true); setSceneList(res.scenes || []) }
        }).catch(function () { })
      }
      function reloadGroup(id) {
        var g = GROUPS[id]
        if (!g) return
        if (g.reload) { g.reload(); return }
        readGroup(id, g.op, g.pick)
      }
      function readGroup(id, op, pick) {
        setSlot(id, { loading: true, error: null, entries: dataOf(id).entries })
        apiCall(op, {}).then(function (res) {
          setSlot(id, res && res.ok ? { loading: false, error: null, entries: pick(res) || [] } : { loading: false, error: translateError(t, res), entries: [] })
        }).catch(function (e) { setSlot(id, { loading: false, error: errMsg(e), entries: [] }) })
      }
      function reloadAll() {
        load()
      }
      // ── 各组清单（`TRASH_DOMAINS` 按页取用）。每组的 restore / purge 都是**全局单条 op**
      //    （apiCall 直呼，信封原样返回）。──
      const noteDefault = function (item) { return t('trash.deletedAt', { time: item.deletedAt ? new Date(item.deletedAt).toLocaleString() : '—' }) }
      /**
       * 「已恢复」回执，四个可退号的域共用。
       *
       * 回执必须写**最终落盘的名字**：退号恢复（撞名 → `测（1）`）时它与回收站里显示的原名
       * 不同，写原名就是谎报 —— 用户回到列表里找不到「测」，因为磁盘上那份叫「测（1）」。
       * 判据用服务端回的 `renamed` 而不是自己比对 `res.name !== it.name`：服务端说没改名就是
       * 没改名，界面不猜。
       */
      const restoredText = function (it, res) {
        var name = (res && res.name) || it.name
        return t(res && res.renamed === true ? 'done.restoredAs' : 'done.restored', { name: name })
      }
      const memoryNote = function (item) {
        // 自动记忆的停用副本：层是「全局 / 本工作区」，没有场景、也不是 bundle。
        // 用「自动记忆」开头把它和用户手写记忆在同一组里区分开。
        if (item.auto === true) {
          return t('trash.auto.note', {
            layer: t('evo.layer.' + (item.autoLayer === 'global' ? 'global' : 'workspace')),
            time: item.deletedAt ? new Date(item.deletedAt).toLocaleString() : '',
          })
        }
        return sceneLabel(t, sceneList, item.group) + ' · '
          + t('memory.form.' + (item.form === 'bundle' ? 'bundle' : 'flat')) + ' · '
          + item.bytes + ' B · '
          + t('memory.trash.deletedAt', { time: item.deletedAt ? new Date(item.deletedAt).toLocaleString() : '' })
      }
      const GROUPS = {
        presets: {
          id: 'presets', title: t('trash.group.presets'), note: t('trash.section.presets.sub'), frozen: true,
          op: 'agentsmd-trash-list', pick: function (res) { return res.trash },
          nameOf: function (it) { return it.name }, noteOf: noteDefault,
          restore: function (it) { return apiCall('agentsmd-trash-restore', { id: it.id }) },
          purge: function (it) { return apiCall('agentsmd-trash-delete', { id: it.id }) },
          resultRestore: function (it) { return t('done.restored', { name: it.name }) },
          resultPurge: function (it) { return t('trash.purged', { name: it.name }) },
        },
        quick: {
          id: 'quick', title: t('trash.group.quick'), note: t('trash.section.quick.sub'), frozen: true,
          op: 'quickprompt-trash-list', pick: function (res) { return res.trash },
          nameOf: function (it) { return it.name }, noteOf: noteDefault,
          restore: function (it) { return apiCall('quickprompt-trash-restore', { id: it.id }) },
          purge: function (it) { return apiCall('quickprompt-trash-delete', { id: it.id }) },
          resultRestore: function (it) { return t('done.restored', { name: it.name }) },
          resultPurge: function (it) { return t('trash.purged', { name: it.name }) },
        },
        skills: {
          // `frozen: true` —— 技能回收站的两条 op（`skill-trash-restore` / `skill-trash-delete`）
          // 在 op-registry 里都标着 frozen，锁定期间服务端一律拒绝。此前这里写成 false，
          // 界面于是把「恢复 / 永久删除 / 全选」画成可点，点下去才吃一个冻结错误
          //（用户 2026-10-12：「技能回收站应该和其他回收站一样灰色的不能选择」）。
          id: 'skills', title: t('trash.section.skills'), note: t('trash.section.skills.sub'), frozen: true,
          nameOf: function (it) { return it.name }, noteOf: noteDefault,
          dupKind: 'dup.kind.skill',
          restore: function (it, dedupe) { return apiCall('skill-trash-restore', { id: it.id, dedupe: dedupe === true }) },
          purge: function (it) { return apiCall('skill-trash-delete', { id: it.id }) },
          resultRestore: restoredText,
          resultPurge: function (it) { return t('trash.purged', { name: it.name }) },
        },
        dirs: {
          // 同 skills：`skill-source-restore` / `skill-custom-remove` 两条 op 也是 frozen。
          id: 'dirs', title: t('trash.section.dirs'), note: t('trash.section.dirs.sub'), frozen: true,
          // 来源条目没有 `id`，只有 `key`（restore / remove 两条 op 都按 key 定位）。
          // 漏了这条就会全部落到 `dirs|undefined` 这一个勾选键上 —— 勾中一行等于勾中全部
          // （用户 2026-10-12 实测「点击一个默认全选了」），行内二次确认同样会串。
          idOf: function (it) { return it.key },
          nameOf: function (it) { return rootDisplayName(t, it) }, noteOf: function (it) { return it.path }, noteTitle: true,
          // 「永久删除」现在对**两类**来源都成立（用户 2026-10-12：「技能的 codex 和 Claude
          // 改成也是可以移除的目录」）：
          //   · 自定义目录 —— 删掉 customRoots 里那条记录（`skill-custom-remove`）；
          //   · 按约定发现的来源（agents / codex / claude）—— 它们不住在 customRoots 里，路径
          //     每次启动都会重新推导出来，只从 removedSources 里删掉的话下一轮它又回来了，
          //     所以走 `skill-source-forget`：另记一份「永久忘记」名单，从此既不读取也不列出。
          // 两条路都**不碰磁盘上的源文件**（一个字节都不动）—— 见 `trash.section.dirs.sub`。
          // 原先这里只认 `custom === true`，于是 codex / claude 那两行只有「恢复读取」，
          // 而它们明明 `removable === true`（技能页上就能移除），两处口径不一致。
          canPurge: function (it) { return it.custom === true || it.removable === true },
          emptyText: t('trash.section.dirs.empty'),
          // 目录组没有"被删掉的东西"可看：这条记录本来就只是「不再读取这个来源」，磁盘上
          // 什么都没动。所以详情改成把来源信息摆出来，**不去读那个目录** —— 读它等于把用户的
          // ~/.codex、~/.claude 整个列到界面上，那是另一个功能，不是"看这条记录是什么"。
          previewMeta: function (it) {
            return [
              [t('trash.preview.field.scope'), it.scope === 'project' ? t('trash.preview.scope.project') : t('trash.preview.scope.user')],
              [t('trash.preview.field.origin'), it.custom === true ? t('trash.preview.origin.custom') : it.defaultSource === true ? t('trash.preview.origin.default') : t('trash.preview.origin.discovered')],
              [t('trash.preview.field.path'), it.path || '—'],
            ]
          },
          restore: function (it) { return apiCall('skill-source-restore', { root: it.key }) },
          purge: function (it) {
            return it.custom === true
              ? apiCall('skill-custom-remove', { key: it.key })
              : apiCall('skill-source-forget', { root: it.key })
          },
          resultRestore: function (it) { return t('result.sourceRestored', { name: rootDisplayName(t, it) }) },
          resultPurge: function (it) { return t('result.sourceForgotten', { name: rootDisplayName(t, it) }) },
        },
        agents: {
          id: 'agents', title: null, note: t('trash.section.agents.sub'), frozen: true,
          op: 'subagent-trash-list', pick: function (res) { return res.trash },
          nameOf: function (it) { return it.name }, noteOf: noteDefault,
          dupKind: 'dup.kind.subagent',
          restore: function (it, dedupe) { return apiCall('subagent-trash-restore', { id: it.id, dedupe: dedupe === true }) },
          purge: function (it) { return apiCall('subagent-trash-delete', { id: it.id }) },
          // 启停状态没能写回（服务端 stateSyncError）必须说出来，不能只报「已恢复」。
          restoreWarn: true,
          resultRestore: restoredText,
          resultPurge: function (it) { return t('trash.purged', { name: it.name }) },
        },
        scenes: {
          id: 'scenes', title: null, note: t('trash.section.scenes.sub'), frozen: false,
          op: 'scene-trash-list', pick: function (res) { return res.trash },
          nameOf: function (it) { return it.name }, noteOf: noteDefault,
          dupKind: 'dup.kind.scene',
          restore: function (it, dedupe) { return apiCall('scene-trash-restore', { id: it.id, dedupe: dedupe === true }) },
          purge: function (it) { return apiCall('scene-trash-delete', { id: it.id }) },
          resultRestore: restoredText,
          resultPurge: function (it) { return t('trash.purged', { name: it.name }) },
        },
        memories: {
          id: 'memories', title: null, note: t('trash.section.memories.sub'), frozen: true,
          op: 'rules-trash-list', pick: function (res) { return res.entries },
          idOf: function (it) { return it.trashId },
          nameOf: function (it) { return it.name }, noteOf: memoryNote,
          dupKind: 'dup.kind.memory',
          // 自动记忆的停用副本与用户手写记忆同住一个回收站目录，但恢复 / 永久删除的
          // 落点完全不同：前者要回 `evolution/notes` 并改状态机，后者回 `memories/` 与索引。
          // 按 manifest 的 `auto` 分派，不靠组名猜。
          restore: function (it, dedupe) {
            return it.auto === true
              ? apiCall('evolution-restore', { trashId: it.trashId })
              : apiCall('rules-restore', { trashId: it.trashId, dedupe: dedupe === true })
          },
          purge: function (it) {
            return it.auto === true
              ? apiCall('evolution-trash-remove', { trashId: it.trashId })
              : apiCall('rules-trash-remove', { trashId: it.trashId })
          },
          resultRestore: restoredText,
          resultPurge: function (it) { return t('memory.result.trashRemoved', { name: it.name }) },
        },
      }
      // skills / dirs 的重读要一起走（同一份 skill-state 快照）。
      GROUPS.skills.reload = GROUPS.dirs.reload = function () {
        setSlot('skills', { loading: true, error: null, entries: dataOf('skills').entries })
        setSlot('dirs', { loading: true, error: null, entries: dataOf('dirs').entries })
        apiCall('skill-state', {}).then(function (res) {
          if (res && res.ok) {
            var d = res.data || {}
            setSlot('skills', { loading: false, error: null, entries: d.trash || [] })
            setSlot('dirs', { loading: false, error: null, entries: (d.roots || []).filter(function (r) { return r.removed === true }) })
          } else {
            var err = translateError(t, res)
            setSlot('skills', { loading: false, error: err, entries: [] })
            setSlot('dirs', { loading: false, error: err, entries: [] })
          }
        }).catch(function (e) {
          var err = errMsg(e)
          setSlot('skills', { loading: false, error: err, entries: [] })
          setSlot('dirs', { loading: false, error: err, entries: [] })
        })
      }
      // 这一页有哪几组 = `groupIds`（见文件头 `TRASH_DOMAINS`）；原先的左栏六类导航
      // 连同 `CATEGORIES` / 计数徽标一起删除（2026-10-12「一页一个回收站」）。
      const frozenOf = function (g) { return g.frozen === true && anyLocked === true }
      const idOfOf = function (g) { return g.idOf || function (it) { return it.id } }
      const selKeyOf = function (g, item) { return g.id + '|' + String(idOfOf(g)(item)) }
      /**
       * 打开一条条目的「详情」。**只看不改**，所以既不看锁定态、也不进 `busy` —— 与
       * 「场景锁定下可以打开编辑页、只是不能保存」同一条口径（用户 2026-10-12 第四轮）。
       *
       * 每条记录的"身份"参数各域不同（`it.id` / `it.trashId` / `it.key`），统一走 `idOfOf`；
       * 回填时按 `group + id` 对一次，避免网络慢时先点 A 再点 B、A 的结果盖掉 B 的窗口。
       */
      function openPreview(g, item) {
        const id = String(idOfOf(g)(item))
        const meta = g.previewMeta ? g.previewMeta(item) : null
        setPreview({ group: g.id, id: id, name: g.nameOf(item), meta: meta, loading: meta === null, error: null, files: [], manifest: null })
        if (meta !== null) return
        const patch = function (fields) {
          setPreview(function (cur) {
            if (!cur || cur.group !== g.id || cur.id !== id) return cur
            return Object.assign({}, cur, fields)
          })
        }
        apiCall('trash-preview', { domain: g.id, id: id }).then(function (res) {
          if (res && res.ok) patch({ loading: false, error: null, files: res.files || [], manifest: res.manifest || null })
          else patch({ loading: false, error: translateError(t, res), files: [] })
        }).catch(function (e) { patch({ loading: false, error: errMsg(e), files: [] }) })
      }
      function toggleSel(key) {
        setSelected(function (prev) {
          var next = Object.assign({}, prev)
          if (next[key] === true) delete next[key]
          else next[key] = true
          return next
        })
      }
      function toggleGroup(g, on) {
        setSelected(function (prev) {
          var next = Object.assign({}, prev)
          ;(dataOf(g.id).entries || []).forEach(function (item) {
            var k = selKeyOf(g, item)
            if (on) next[k] = true
            else delete next[k]
          })
          return next
        })
      }
      /** 清掉该组的勾选（动作完成后条目已离开列表，残留的 key 永远勾不中）。 */
      function clearGroupSel(g) {
        setSelected(function (prev) {
          var next = {}
          Object.keys(prev).forEach(function (k) { if (k.indexOf(g.id + '|') !== 0) next[k] = prev[k] })
          return next
        })
      }
      const pickedItems = function (g) {
        return (dataOf(g.id).entries || []).filter(function (item) { return selected[selKeyOf(g, item)] === true })
      }
      function afterWrite(g, ok, text) {
        setNotice({ ok: ok, text: text })
        reloadGroup(g.id)
        clearGroupSel(g)
        setConfirm(null)
        if (props.onReload) props.onReload()
      }
      /**
       * 恢复。`dedupe === true` = 用户在"已存在同名 X"确认窗里点过继续，这一次按退号的名字落盘。
       *
       * 撞名（用户 2026-10-14）：服务端**先拒**并回 `error.dup.conflict` + `params.next`，
       * 这里认出它、把确认窗弹出来；用户点继续才带 `dedupe` 重来。批量恢复**不弹** ——
       * 一次勾了八条、其中三条撞名时弹三个窗没人受得了，那种情形照旧走"部分失败"的回执，
       * 用户看完自己挑单条重试。
       */
      function runRestore(g, items, dedupe) {
        setBusy(true)
        var warns = []
        runSerial(items, function (item) {
          return g.restore(item, dedupe).then(function (res) {
            if (g.restoreWarn && res) { var w = stateSyncWarn(t, res); if (w) warns.push(w) }
            return res
          })
        }).then(function (out) {
          setBusy(false)
          if (out.failed === 1 && items.length === 1 && dedupe !== true && isDupConflict(out.firstFail)) {
            setDupAsk({
              group: g.id, items: items, kind: g.dupKind,
              name: String(out.firstFail.params.name || items[0].name || ''),
              finalName: String(out.firstFail.params.next),
            })
            return
          }
          if (out.failed === 0) {
            var head = items.length === 1 ? g.resultRestore(items[0], out.results[0]) : t('trash.restoreMany.result', { count: out.done })
            afterWrite(g, warns.length === 0, warns.length ? head + ' ' + warns.join(' ') : head)
          } else {
            setBusy(false)
            setNotice({ ok: false, text: t('trash.restoreMany.partial', { count: out.done, failed: out.failed, reason: out.firstErr ? translateError(t, out.firstErr) : '' }) })
            reloadGroup(g.id)
            setConfirm(null)
          }
        })
      }
      function runPurge(g, items) {
        setBusy(true)
        runSerial(items, g.purge).then(function (out) {
          setBusy(false)
          var text
          if (out.failed === 0) {
            text = items.length === 1 ? g.resultPurge(items[0])
              : (g.id === 'dirs' ? t('trash.forgetMany.result', { count: out.done }) : t('trash.purgeMany.result', { count: out.done }))
          } else {
            text = g.id === 'dirs'
              ? t('trash.forgetMany.partial', { count: out.done, failed: out.failed, reason: out.firstErr ? translateError(t, out.firstErr) : '' })
              : t('trash.purgeMany.partial', { count: out.done, failed: out.failed, reason: out.firstErr ? translateError(t, out.firstErr) : '' })
          }
          afterWrite(g, out.failed === 0, text)
        })
      }
      /** 一行条目：行选择（整行可点勾选）+ 右侧「详情 / 恢复 / 永久删除」，删除走行内二次确认。 */
      const rowNode = function (g, item) {
        const key = String(idOfOf(g)(item))
        const gated = busy === true || frozenOf(g) === true
        const confirming = confirm && confirm.group === g.id && confirm.key === key
        const actions = confirming
          ? [
              React.createElement('span', { className: 'dsm-note', key: 'ask' }, t('trash.purge.confirm')),
              React.createElement('button', { key: 'yes', type: 'button', className: 'dsm-btn dsm-btn-quiet dsm-btn-danger', disabled: busy, onClick: function () { runPurge(g, [item]) } }, t('btn.delete.forever')),
              React.createElement('button', { key: 'no', type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy, onClick: function () { setConfirm(null) } }, t('btn.cancel')),
            ]
          : [
              // 「详情」永远可点：它是**看**，不是改。锁定态下恢复 / 永久删除都灰了，这一颗
              // 仍然亮着 —— 用户 2026-10-12 第四轮定的口径就是「可以打开看，只是不能改」。
              // 所以它**不吃 `gated`**（`gated` 只用来灰那两颗写操作键），放在最左、与它们
              // 拉开语义距离。
              React.createElement('button', { key: 'peek', type: 'button', className: 'dsm-btn dsm-btn-quiet', onClick: function () { openPreview(g, item) } }, t('trash.preview.open')),
              React.createElement('button', { key: 'restore', type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: gated, onClick: function () { runRestore(g, [item]) } }, t('btn.restore')),
              // `canPurge` 为假 → **不画**这颗按钮（不是画一颗按不动的）：这一行没有"永久删除"
              // 这件事可做。现在只剩默认来源会落进这一档（`dsh` / `hub` / 官方）—— 它们必须读取、
              // 从来不在移除候选里，所以实际也进不了这张列表；留这条判断是防它哪天进来。
              // 这颗留在行内而不是收进 ⋯（用户 2026-10-16 第三轮：「回收站永久删除拿出来」）：
              // 这一页存在的意义就是删，藏两级反而更容易误点批量那条。
              g.canPurge && !g.canPurge(item) ? null
                : React.createElement('button', { key: 'purge', type: 'button', className: 'dsm-btn dsm-btn-quiet dsm-btn-danger', disabled: gated, onClick: function () { setConfirm({ group: g.id, key: key }) } }, t('btn.delete.forever')),
            ]
        return React.createElement(RowSelect, {
          key: key, checked: selected[selKeyOf(g, item)] === true, disabled: gated,
          name: g.nameOf(item), desc: g.noteOf(item), descTitle: g.noteTitle ? g.noteOf(item) : undefined,
          onChange: function () { toggleSel(selKeyOf(g, item)) },
          actions: actions,
        })
      }
      /**
       * 一条批量条：「已选 N 项 + 全选 + 恢复所选 + 永久删除所选」，二次确认就地替换这一行。
       * 「恢复所选」是安全的可逆操作，不设确认；「永久删除所选」必确认。
       */
      const bulkRow = function (g) {
        const list = dataOf(g.id).entries || []
        const picked = pickedItems(g)
        // 「永久删除」只数**真能删**的那几条：目录组里勾中 3 行、其中 2 行是内置来源时，
        // 那颗键上写的必须是 1 —— 否则按下去删不掉勾上的东西，比数字难看一百倍。
        const purgeable = g.canPurge ? picked.filter(g.canPurge) : picked
        const allHere = list.length > 0 && picked.length === list.length
        const gated = busy === true || frozenOf(g) === true
        if (confirm && confirm.group === g.id && confirm.key === null) {
          return React.createElement('div', { className: 'dsm-trash-bulk dsm-trash-bulk-confirm' },
            React.createElement('span', { className: 'dsm-note' }, t('trash.purgeSelected.confirm', { count: purgeable.length })),
            React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet dsm-btn-danger', disabled: busy, onClick: function () { runPurge(g, purgeable) } }, t('trash.btn.confirmPurgeMany', { count: purgeable.length })),
            React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy, onClick: function () { setConfirm(null) } }, t('btn.cancel')))
        }
        return React.createElement('div', { className: 'dsm-trash-bulk' },
          React.createElement('span', { className: 'dsm-note' }, t('trash.selected', { count: picked.length })),
          React.createElement('button', {
            type: 'button', className: 'dsm-btn dsm-btn-quiet dsm-btn-bulk', disabled: gated || !list.length,
            onClick: function () { toggleGroup(g, !allHere) },
          }, bulkPair(allHere ? t('trash.deselectAll') : t('trash.selectAll'), allHere ? t('trash.selectAll') : t('trash.deselectAll'))),
          React.createElement('button', {
            type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: gated || !picked.length,
            onClick: function () { runRestore(g, picked) },
          }, t('trash.btn.restoreSelected', { count: picked.length })),
          // 一条可删的都没勾中就不出现这颗键（目录组里只勾了内置来源时就是这个情形）——
          // 与行内同一个判断，界面上不会出现"看得到却永远按不动"的删除键。
          (!g.canPurge || purgeable.length)
            ? React.createElement('button', {
              // `!purgeable.length` 必须一起禁用：这条批量删除键在**没勾中任何可删项**时
              // 此前是亮的 —— 点下去先弹一句"永久删除所选的 0 项？"，确认后回一句"已永久删除
              // 0 项"。同一排的「恢复所选 (0)」是灰的，两颗键一个灰一个亮，看着像坏了。
              type: 'button', className: 'dsm-btn dsm-btn-quiet dsm-btn-danger', disabled: gated || !purgeable.length,
              onClick: function () { setConfirm({ group: g.id, key: null }) },
            }, t('trash.btn.purgeSelected', { count: purgeable.length }))
            : null)
      }
      /** 一组：可选组头（提示词类两组才有）+ 批量条 + 行选择列表 / 空态。
       *  `split` 时这一组自己就是一个带边框的分栏块（上半 / 下半），列表在块内滚动。 */
      const groupNode = function (g, split) {
        const d = dataOf(g.id)
        const list = d.entries || []
        return React.createElement('section', { key: g.id, className: split ? 'dsm-trash-split-pane' : 'dsm-trash-pane-group' },
          g.title ? React.createElement('div', { className: 'dsm-trash-pane-group-head' },
            React.createElement('span', { className: 'dsm-trash-pane-group-title', title: g.note }, g.title),
            React.createElement('span', { className: 'dsm-count' }, String(list.length))) : null,
          d.error ? React.createElement('div', { className: 'dsm-feedback dsm-error', role: 'alert' }, d.error) : null,
          list.length ? bulkRow(g) : null,
          d.loading
            ? React.createElement('div', { className: 'dsm-empty' }, t('memory.loading'))
            : list.length
              ? React.createElement('div', { className: 'dsm-trash-list' }, list.map(function (item) { return rowNode(g, item) }))
              : React.createElement(EmptyState, { text: g.emptyText || t('trash.empty') }))
      }
      /**
       * 「详情」弹窗（只读预览）。**只有「关闭」，没有保存** —— 用户 2026-10-12 第四轮的原话：
       * 「点开就能看这个信息是什么样子，不能更改内容，没有保存按键」。
       *
       * 三种形态：
       *   · 来源记录（目录组）—— `meta` 是一张「字段 → 值」表，不读盘；
       *   · 负载文件 —— 一份文件一张卡（相对路径 + 大小在头，正文在下面，直接复用 `.dsm-code`）；
       *   · 读不到 —— 只有一句错误，没有别的。
       *
       * 声明在组件**内部**（不是 factory 作用域）：它要用当前的 `t`（语言一换，
       * 窗口里那几行字也得跟着换）与 `setPreview`。
       */
      const previewModalNode = function () {
        const close = function () { setPreview(null) }
        let body
        if (preview.error) {
          body = React.createElement('div', { className: 'dsm-feedback dsm-error', role: 'alert' }, preview.error)
        } else if (preview.meta) {
          body = React.createElement('div', { className: 'dsm-form' },
            formSection(t('trash.preview.meta')),
            React.createElement('div', { className: 'dsm-fm' }, preview.meta.map(function (row) {
              return React.createElement('div', { key: row[0], className: 'dsm-fm-row' },
                React.createElement('div', { className: 'dsm-fm-key' }, row[0]),
                React.createElement('div', { className: 'dsm-fm-val' }, row[1]))
            })),
            React.createElement('div', { className: 'dsm-preview-note' }, t('trash.preview.dir.note')))
        } else if (preview.loading) {
          body = React.createElement('div', { className: 'dsm-empty' }, t('trash.preview.loading'))
        } else {
          const files = preview.files || []
          // 记忆 / 场景 / 技能这类条目：清单里写着"删掉的是什么"（场景档案勾了什么、记忆属于
          // 哪个场景、什么形态），文件列表只是"里面有哪些文件"。用户 2026-10-18：「记忆回收站
          // 的详细应该记忆在第一栏，附件在下面」—— 所以顺序固定为**条目信息在前、文件在后**，
          // 不是把两类混成一张表。
          const info = manifestInfoRows(t, preview.group, preview.manifest, skillRoots)
          // 技能条目套用「技能详情」弹窗的排版（用户 2026-10-18：「技能的回收站详细还是挤在一起，
          // 不能套用技能详细弹窗吗」）：正文那份单独成节、其余文件是附件清单，不再一份文件一张
          // 带边框的卡 —— 那种画法把十个文件挤成十条 240px 的代码窗，什么也读不出来。
          const isSkill = preview.group === 'skills'
          const bodyFile = isSkill ? (files.filter(function (f) { return /(^|\/)SKILL\.md$/i.test(String(f.path || '')) })[0] || files[0]) : null
          const attachFiles = isSkill ? files.filter(function (f) { return f !== bodyFile }) : files
          body = React.createElement('div', { className: 'dsm-preview' },
            info.length
              ? React.createElement(React.Fragment, null,
                formSection(t('trash.preview.entry')),
                React.createElement('div', { className: 'dsm-fm' }, info.map(function (row) {
                  return React.createElement('div', { key: row[0], className: 'dsm-fm-row' },
                    React.createElement('div', { className: 'dsm-fm-key' }, row[0]),
                    React.createElement('div', { className: 'dsm-fm-val' }, row[1]))
                })))
              : null,
            isSkill && attachFiles.length
              ? React.createElement(React.Fragment, null,
                formSection(t('detail.attachments') + ' · ' + attachFiles.length),
                React.createElement('div', { className: 'dsm-attach-list dsm-attach-cap' }, attachFiles.map(function (f) {
                  return React.createElement('div', { key: f.path, className: 'dsm-file', title: f.path },
                    React.createElement('span', { className: 'dsm-file-name' }, f.path),
                    React.createElement('span', { className: 'dsm-file-meta' }, fmtBytes(f.size)))
                })))
              : null,
            isSkill && bodyFile
              ? React.createElement('div', { className: 'dsm-detail-section' },
                React.createElement('div', { className: 'dsm-detail-title' }, t('detail.body')),
                bodyFile.text === undefined
                  ? React.createElement('div', { className: 'dsm-preview-flag' }, t('trash.preview.binary'))
                  : React.createElement('pre', { className: 'dsm-code dsm-code-fill' }, bodyFile.text))
              : null,
            React.createElement('div', { className: 'dsm-preview-note' },
              t('trash.preview.readonly') + ' · ' + t('trash.preview.files', { count: files.length })),
            isSkill
              ? null
              : files.length
                ? React.createElement('div', { className: 'dsm-preview-files' }, files.map(function (f, i) {
                  return React.createElement('section', { key: f.path || i, className: 'dsm-preview-file' },
                    React.createElement('div', { className: 'dsm-preview-file-head' },
                      React.createElement('span', { className: 'dsm-preview-path', title: f.path }, f.path),
                      React.createElement('span', { className: 'dsm-preview-size' }, fmtBytes(f.size))),
                    f.text === undefined ? null : React.createElement('pre', { className: 'dsm-code' }, f.text),
                    // 二进制 / 截断各自如实标一句：不标的话用户会以为"这条记录就这么点内容"。
                    f.binary === true ? React.createElement('div', { className: 'dsm-preview-flag' }, t('trash.preview.binary')) : null,
                    f.truncated === true ? React.createElement('div', { className: 'dsm-preview-flag' }, t('trash.preview.truncated')) : null)
                }))
                : React.createElement(EmptyState, { text: t('trash.preview.empty') }))
        }
        // 只读预览单开一档（见 10-css.js 的 .dsm-modal-preview）：这里装的是代码正文，
        // S 档 440 一行要折好几次。负载文件那一档再挂 fill（定高 + 代码区吃掉剩余高度）。
        // ⚠️ 判据用上面那三个分支的**补集**，不能写 `preview.files` —— 那个字段在
        // openPreview 里就初始化成 `[]` 了，空数组是 truthy，来源记录那档会被误挂 fill。
        const isFilePreview = !preview.error && !preview.meta && !preview.loading
        return React.createElement(Modal, { t: t,
          key: 'trash-preview-modal',
          title: preview.name,
          closeLabel: t('btn.close'),
          className: 'dsm-modal-preview' + (isFilePreview ? ' dsm-modal-preview-fill' : ''),
          onClose: close,
        },
          body,
          React.createElement('div', { className: 'dsm-modal-actions' },
            React.createElement('button', { type: 'button', className: 'dsm-btn', onClick: close }, t('btn.close'))))
      }
      // 列表类弹窗（L=720）：头/底恒定，body 不滚，滚动交给右栏那一条列表区。
      //
      // 标题旁边那颗总数（用户 2026-10-12「回收站弹窗完善」）：标题原本只有一个「回收站」，
      // 里面装了多少东西得逐组去看计数徽标。**任一组还在读时不报** —— 一个会往上跳的数字
      // 比不报更让人怀疑自己看错了。
      const totalCount = groupIds.reduce(function (n, gid) { return n + (dataOf(gid).entries || []).length }, 0)
      const totalReady = groupIds.every(function (gid) { return dataOf(gid).loading !== true })
      const trashNode = React.createElement(Modal, { t: t,
        key: 'trash-modal',
        title: React.createElement('span', { className: 'dsm-modal-title-row' },
          props.title || t('trash.title'),
          totalReady ? React.createElement('span', { className: 'dsm-count' }, String(totalCount)) : null),
        closeLabel: t('btn.close'),
        list: true,
        className: 'dsm-modal-list dsm-modal-trash' + (split ? ' dsm-modal-trash-split' : ''),
        onClose: props.onClose,
      },
        notice ? React.createElement('div', { className: 'dsm-feedback dsm-trash-notice ' + (notice.ok ? 'dsm-ok' : 'dsm-error'), role: 'alert' }, notice.text) : null,
        React.createElement('div', { className: 'dsm-trash-pane' },
          React.createElement('div', { className: 'dsm-trash-pane-top' },
            React.createElement(RetentionSelect, { t: t, onReload: reloadAll })),
          // 分栏档的两块**不是**一条滚动链：各自滚、各自带批量条，所以外面这层不滚
          // （`overflow` 交给每块里的 `.dsm-trash-list`）。
          split
            ? React.createElement('div', { className: 'dsm-trash-split' },
                groupIds.map(function (gid) { return groupNode(GROUPS[gid], true) }))
            : React.createElement('div', { className: 'dsm-trash-pane-scroll' },
                groupIds.map(function (gid) { return groupNode(GROUPS[gid], false) }))))
      // 「已存在同名 X」确认窗：叠在回收站之上（`Modal` 自带 gateModalDepth 计数，与「详情」
      // 同一种叠法）。取消 → 回到回收站，勾选与滚动位置都不动，什么都没发生。
      const dupNode = dupAsk ? React.createElement(DupNameDialog, {
        key: 'dup-name', t: t, kind: t(dupAsk.kind),
        name: dupAsk.name, finalName: dupAsk.finalName, action: 'restore',
        busy: busy,
        onCancel: function () { setDupAsk(null) },
        onConfirm: function () { setDupAsk(null); runRestore(GROUPS[dupAsk.group], dupAsk.items, true) },
      }) : null
      if (!preview) return dupNode ? React.createElement(React.Fragment, null, trashNode, dupNode) : trashNode
      // 「详情」弹窗**叠在回收站上面**（`Modal` 自带 gateModalDepth 计数，叠弹窗是既有形态：
      // 导入套导出、自定义目录套选目录都是这样）。关掉它回到回收站，勾选与滚动位置都不动。
      return React.createElement(React.Fragment, null, trashNode, previewModalNode(), dupNode)
    }
