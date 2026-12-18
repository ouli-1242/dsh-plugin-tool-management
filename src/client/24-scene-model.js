// 场景 / 记忆域的前端纯模型（工厂作用域）：场景名校验、显示名、分组归属、默认勾选与回收站详情行。
// 所有依赖（t、scenes 等）都从参数传入，页面之间不再通过 apply 闭包共享这些函数。

/**
 * 已启用的记忆条数 —— 与 `rules[*].enabled !== false` 同一口径（行内 Switch 用的就是它）。
 *
 * 撤销条要说「当前共几条处于启用状态」，而 `data.rules` 是**操作前**的快照
 * （撤销条就在那次操作的 `.then` 里生成，刷新还没回来），所以调用方拿它加减本次改动数，
 * 而不是去读一个还没更新的快照。
 */
function enabledMemoryCount(rules) {
  return (rules || []).filter(function (r) { return r.enabled !== false }).length
}

    // ---------- Rules 页（v0.3 规则层：场景 = 一级目录，勾选即自动生效）----------
    // 场景/分组名校验：与宿主 src/memories/service.ts 的 isValidGroupSegment 保持一致。
    // 变更单 01 放宽为**任意 Unicode**（`办公` / `日常` 必须通过），只保留文件系统安全约束。
    var SCENE_RESERVED_RE = /[<>:"|?*\\/]/
    function isValidSceneSegment(segment) {
      var s = String(segment == null ? '' : segment)
      if (s === '' || s === '.' || s === '..') return false
      if (s.length > 64) return false
      if (s.charAt(0) === '.') return false
      if (SCENE_RESERVED_RE.test(s)) return false
      if (s !== s.trim()) return false
      if (/[.\s]$/.test(s)) return false
      return true
    }
    function isValidScenePath(group) {
      var s = String(group == null ? '' : group)
      if (s === '' || s.charAt(0) === '/' || s.charAt(s.length - 1) === '/') return false
      return s.split('/').every(isValidSceneSegment)
    }
    var RULE_FORM_OPTIONS = [
      { value: 'flat', label: 'flat' },
      { value: 'bundle', label: 'bundle' },
    ]
    /**
     * 场景显示名：宿主给出的 `label` 优先（保留场景 `global` 的 label 是「全局」，由宿主决定），
     * 界面不再自己拼中文；没有元数据的游离桶（`''`）用专门的说明文案。
     *
     * 定义在工厂作用域、把 `t` 与 `scenes` 作为**参数**传入：它原本是 MemoryPage 内部的闭包，
     * 而 ScenesPage 也调用它——两个页面是各自独立的函数作用域，闭包不可能共享。
     * 那正是「工具」页整页白屏的原因（ScenesPage 渲染卡片时 ReferenceError: sceneLabel
     * is not defined，被 shell 的 slot 边界吞成一条日志，面板什么都不画）。
     */
    function sceneLabel(t, scenes, name) {
      if (name === '') return t('memory.scene.orphan')
      // 两个保留场景的名字由宿主回传（label 恒为中文「全局」/「常开」），必须先按名字取词条：
      // 放在 `row.label` 之后就会被中文 label 抢先，英文界面下这两个名字一直是中文。
      if (name === 'global') return t('memory.scene.global')
      if (name === '_shared') return t('memory.scene.shared')
      var row = (scenes || []).filter(function (s) { return s.name === name })[0]
      if (row && row.label) return row.label
      return name
    }

    /**
     * 场景描述最多存多少个字（新建/编辑表单的 `maxLength` 与字数计数都用它）。
     *
     * 行内那一格**不靠这个数撑腰**：`.dsm-scene-tile-desc` 是 `nowrap` + 省略号，
     * 再长也只占一行、不会把行撑成纵向（2026-10-18 起描述与名字同一行）。显示层仍按它裁一次，
     * 兜住历史数据。
     */
    var SCENE_DESC_MAX = 300
    /** 记忆描述在勾选行里最多显示多少个字：记忆正文可能很长，行内只留一行，超长截断（全文进 title）。 */
    var MEM_DESC_MAX = 80
    /** 压平空白并裁到 max 个字符（含省略号）；返回空串 = 没有描述。 */
    function clipText(value, max) {
      var s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
      if (s.length <= max) return s
      return s.slice(0, max - 1) + '…'
    }
    /**
     * 记忆归属的场景名 = 分组路径的第一段（`办公/流程/站会` → `办公`）。
     *
     * 与宿主的 `sceneOf()`、渲染路径里的 `ref.scene` 逐字一致（`src/memories/service.ts:763`、
     * `scene` 由一级目录写入 `probe.refs`）。界面若按完整 group 比对，多级分组的记忆会整个看不见。
     */
    function sceneOfGroup(group) {
      var s = String(group == null ? '' : group)
      var i = s.indexOf('/')
      return i >= 0 ? s.slice(0, i) : s
    }
    /** 某个场景的记忆（按名称排序）。**只含该场景自己的**——跨场景勾选在宿主侧是不生效的，见下。 */
    function sceneMemoriesOf(memories, scene) {
      var list = Array.isArray(memories) ? memories : []
      return list
        .filter(function (m) { return m && sceneOfGroup(m.scene) === scene })
        .sort(function (a, b) { return String(a.name).localeCompare(String(b.name)) })
    }
    /**
     * 「添加记忆段」的默认勾选：**只勾被编辑场景里已启用的那几条**，其余一律不勾。
     *
     * 记忆段的语义是「勾 = 该场景的记忆是否注入」，所以默认值取「用户已经让这个场景生效的那几条」——
     * 既不改变现状，也不会把没打算注入的记忆塞进档案。启用状态来自 `rules-list`（记忆 id 就是
     * 规则 id），因此纯客户端可算，不需要宿主配合。
     */
    function memDefaultPickIds(memories, rules, scene) {
      var enabled = {}
      var rows = Array.isArray(rules) ? rules : []
      rows.forEach(function (r) {
        if (!r || r.shadowed === true || r.enabled === false) return
        enabled[String(r.id)] = true
      })
      return sceneMemoriesOf(memories, scene)
        .filter(function (m) { return enabled[String(m && m.id)] === true })
        .map(function (m) { return String(m.id) })
    }
    /** 场景页卡片上的描述行：**只有描述**，数量（记忆条数 / 已配 N 台 MCP…）不进卡片。 */
    function sceneTileDesc(scene) {
      return clipText(scene && scene.description, SCENE_DESC_MAX)
    }

    /**
     * 回收站详情里「条目信息」那几行（用户 2026-10-18：「回收站的详细功能做的不够好，显示的内容
     * 不够全，例如场景没有显示勾选了什么，设置了什么」）。
     *
     * 数据来自 `trash-preview` 回传的 `manifest`（就是条目目录里那份 `manifest.json`），按域各取：
     *   · scenes —— 记录（显示名 / 备注 / 锁定）+ 档案四段勾了多少条 + 绑的提示词与工具表；
     *   · memories —— 属于哪个场景、形态（flat / bundle）、删除时间；
     *   · skills / presets / quick / agents —— 名字 + 删除时间（它们的"内容"就是文件本身）。
     *
     * 只报**有值的**：段未定义 = 该域不碰（不是"勾了 0 个"），两者不能混成一句话。
     */
    function manifestInfoRows(t, domain, manifest, skillRoots) {
      var rows = []
      var m = manifest && typeof manifest === 'object' ? manifest : null
      if (!m) return rows
      var deleted = m.deletedAt ? new Date(m.deletedAt).toLocaleString() : ''
      if (deleted) rows.push([t('trash.preview.field.deletedAt'), deleted])
      if (domain === 'memories') {
        // 自动记忆的副本：没有场景、不是 bundle，只多报一条属于自己的层。
        if (m.auto === true) {
          rows.push([t('trash.preview.field.auto'), t('trash.preview.yes')])
          rows.push([t('trash.preview.field.layer'), t('evo.layer.' + (m.autoLayer === 'global' ? 'global' : 'workspace'))])
          return rows
        }
        if (m.group !== undefined) rows.push([t('trash.preview.field.scene'), sceneLabel(t, [], String(m.group || ''))])
        if (m.form) rows.push([t('trash.preview.field.form'), t('memory.form.' + (m.form === 'bundle' ? 'bundle' : 'flat'))])
        return rows
      }
      if (domain !== 'scenes') return rows
      var data = (m.data && typeof m.data === 'object') ? m.data : {}
      var rec = (data.record && typeof data.record === 'object') ? data.record : {}
      var arc = (data.archive && typeof data.archive === 'object') ? data.archive : {}
      if (rec.label) rows.push([t('trash.preview.field.label'), String(rec.label)])
      if (rec.description) rows.push([t('trash.preview.field.desc'), String(rec.description)])
      if (rec.locked === true) rows.push([t('trash.preview.field.locked'), t('trash.preview.yes')])
      // 档案四段：只有**段已定义**才报（undefined = 这个域不动，与"勾了 0 个"是两件事）。
      if (arc.mcp && typeof arc.mcp === 'object') {
        var servers = Object.keys(arc.mcp)
        // 工具级收窄：`'*'` 是整台，数组是指定工具 —— 明细放在同一格里，别让人以为只是"勾了几台"。
        var detail = servers.map(function (k) {
          var v = arc.mcp[k]
          return Array.isArray(v) ? k + '（' + v.length + '）' : k
        }).join('、')
        rows.push([t('trash.preview.field.mcp'), detail || t('trash.preview.none')])
      }
      if (Array.isArray(arc.skills)) {
        // 技能 id 是 `<rootKey>/<name>`，而 rootKey 对「手动添加的目录」是一串
        // `custom-<uuid前16位>`（用户 2026-10-18：「场景详细页的 custom-d38da02b873bdb5c
        // 是什么鬼」）。那一串只是磁盘上的去重键，对人没有意义 —— 详情里把根键换成人看的
        // 名字，查不到的（来源已被移除）就退回"名字 + 已移除来源"，不把 uuid 摆给人看。
        rows.push([t('trash.preview.field.skills'), arc.skills.map(function (id) {
          var s = String(id)
          var at = s.indexOf('/')
          if (at < 0) return s
          var rootKey = s.slice(0, at)
          var root = (skillRoots || []).filter(function (r) { return r.key === rootKey })[0]
          var rootName = root ? rootDisplayName(t, root) : (rootKey.indexOf('custom-') === 0 ? t('trash.preview.sourceGone') : rootKey)
          return rootName + ' / ' + s.slice(at + 1)
        }).join('、') || t('trash.preview.none')])
      }
      if (Array.isArray(arc.subagents)) rows.push([t('trash.preview.field.subagents'), arc.subagents.join('、') || t('trash.preview.none')])
      if (Array.isArray(arc.quickPrompts)) rows.push([t('trash.preview.field.quick'), arc.quickPrompts.join('、') || t('trash.preview.none')])
      if (arc.toolTablePreset) rows.push([t('trash.preview.field.toolTable'), String(arc.toolTablePreset)])
      if (rec.prompt) rows.push([t('trash.preview.field.prompt'), String(rec.prompt)])
      if (Array.isArray(data.memories)) rows.push([t('trash.preview.field.memories'), String(data.memories.length)])
      return rows
    }

    /** 「全局」保留场景的目录名 —— 与服务端 `src/memories/constants.ts` 的 `GLOBAL_SCENE` 同值。 */
    var GLOBAL_SCENE = 'global'
