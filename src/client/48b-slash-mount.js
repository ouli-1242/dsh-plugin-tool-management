// 斜杠命令「工具」段的挂载与菜单交互（模型辅助函数在 48-slash.js）。
    /**
     * 把「工具」段与「快捷提示词」挂进宿主的 `/` 菜单。
     *
     * @param ctx      客户端根上下文（apply 的那个）
     * @param t        取词函数（每次候选都重新取，所以宿主换语言后下一次打开菜单就是新词）
     * @param settings 兼容页那两颗开关 `{ tools, quickPrompts }`，缺字段一律按开处理。
     *                 两段**各挂各的**：「工具」里那个「提示词」域管两类提示词的启停，
     *                 「快捷提示词」那一段管把正文贴进输入框 —— 两颗开关互不代替，关掉前者不会
     *                 顺带把快捷词收走，反之也一样。
     *                 两颗都关掉时**什么都不做**（不注册源，`/` 菜单回到出厂样子），而不是注册一个
     *                 空段 —— 空段会让人以为开关没生效。
     */
    function mountSlashCommands(ctx, t, settings) {
      const cfg = settings || {}
      // 挂载实况按段记：关着的那一段不该在 10s 后被报成"宿主没有这个服务"（那是另一回事），
      // 也不该一直停在"还没挂上" —— 它就是被关着的，照实说。
      const wanted = []
      if (cfg.tools !== false) wanted.push('tools')
      else setSlashMount('disabled', 'tools')
      if (cfg.quickPrompts !== false) wanted.push('quickPrompts')
      else setSlashMount('disabled', 'quickPrompts')
      if (!wanted.length) return
      // 「宿主压根没有这个服务」与「还没就绪」得区分开：`ctx.inject` 是等依赖的，服务不出现时
      // 回调**永远不跑**、也不报错 —— 于是兼容页那两枚标签会一直停在 pending，用户只能猜。
      // 10s 后还 pending 的段照实说"这台宿主没有 inputTriggers"（真缺服务时这是最终事实；
      // 万一它只是慢，源随后照样会挂上，状态会被 registered 覆盖）。
      try {
        setTimeout(function () {
          for (const key of wanted) if (slashMountStateOf(key) === 'pending') setSlashMount('missing', key)
        }, 10000)
      } catch (e) { /* 报不了状态不影响功能本身 */ }
      ctx.inject(['inputTriggers'], function (scope) {
        const triggers = scope.get('inputTriggers')
        // 层快照的代号（`slashScopeCache.rev` / `.dirty`）交给缓存判"这一拍读回来的算不算权威"；
        // 声明在后，但取值发生在一次读**完成**时，那时缓存早已建好。
        const state = slashState(function (sessionId) { refreshMenuFor(sessionId) }, function () {
          return { rev: slashScopeCache.rev, dirty: slashScopeCache.dirty === true }
        })
        const sectionTitle = function () { return t('slash.section.tools') }
        // 每次候选都现取一份域表（域名跟着宿主语言走），但「快捷提示词要不要并进提示词域」这个
        // 决定来自启动时读到的那颗开关 —— 三处调用点（候选 / 面包屑 / 点选）必须用同一个判断，
        // 否则面包屑会指到一个候选里根本不存在的域。
        const domainOpts = { quickPrompts: cfg.quickPrompts !== false }
        /**
         * 会话作用域（0.21.2）：每一行的三态与写入层都跟着**当前会话**走。
         *
         * 覆盖数据从 `scope-get` 取（与面板同一个 op），并缓存 5 秒 —— 菜单每敲一个键都会
         * 重新算候选，每次一个 HTTP 请求会把输入拖慢。缓存按 sessionId 分桶：同一份菜单在
         * 两个对话里看到的勾可以不同，共用一个槽就是串内容。
         */
        /** @type {{ at: number, sessionId: string | null, overrides: any, effective: any, scene: string | null, mode: string | null, promise: Promise<any> | null, rev: number, dirty: boolean, fetchSeq: number, stamp: string }} */
        const slashScopeCache = {
          at: 0, sessionId: null, overrides: null, effective: null, scene: null, mode: null, promise: null,
          // 层内容代号：每换一份内容 +1，域缓存据此判断"清单里的勾是不是按当前层算的"（0.21.2 复核三）。
          rev: 0,
          // 写过之后还没有一次 `scope-get` 回来：这一窗里的域清单一定按旧层算。
          dirty: false,
          // 每发一次 `scope-get` +1：写后作废在飞的那条，晚回来的旧层不许盖掉新的一份。
          fetchSeq: 0,
          // 上一次落地那份层的内容指纹（与 `rev` 配套，仅用于判断"有没有变"）。
          stamp: '',
        }
        /** 菜单当前停在哪一层（会话 + 域 token）；换了层就重排叶子行的顺序。 */
        let slashEpisode = ''
        /** 缓存里此刻那一层的快照（`overrides === null` = 还没有一份能用的）。 */
        function scopeSnapshotOf(key) {
          // 全局粒度：桶仍按请求的会话 id 记，但**交出去的层是全局** —— 域表据此造全局那份，
          // 每一条的 `run` 落到全局 op，行上也不会再标「· 本会话」。
          if (slashScopeCache.mode === 'global') return slashGlobalLayer()
          return {
            sessionId: key,
            overrides: slashScopeCache.overrides || {},
            effective: slashScopeCache.effective || {},
            scene: typeof slashScopeCache.scene === 'string' ? slashScopeCache.scene : null,
            mode: slashScopeCache.mode,
          }
        }
        /** 一份层快照的内容指纹：只有它变了，域缓存里烘进去的勾才算过时（见 `rev`）。 */
        function layerStampOf(mode, scene, overrides, effective) {
          try { return JSON.stringify([mode || '', scene || '', overrides || {}, effective || {}]) } catch (e) { return '' }
        }
        /** 真发一次 `scope-get`（in-flight 合流；回来的那一拍仍属于本会话才落缓存）。 */
        function startScopeFetch(key) {
          // 换会话时**当场把上一份覆盖作废**：留着它，下面那个同步读会拿旧会话那一份
          // 当新会话的用 —— 菜单里显示的是 B 的值，点下去写的却是 A 的层。
          if (slashScopeCache.sessionId !== key) {
            slashScopeCache.overrides = null; slashScopeCache.effective = null; slashScopeCache.scene = null; slashScopeCache.mode = null
            // 指纹一起清掉：新会话哪怕碰巧也是空层，也该按"换了一份层"处理。
            slashScopeCache.stamp = ''
          }
          slashScopeCache.sessionId = key
          const seq = slashScopeCache.fetchSeq + 1
          slashScopeCache.fetchSeq = seq
          const promise = apiCall('scope-get', { sessionId: key }).then(function (res) {
            const ok = res && res.ok !== false
            const overrides = ok ? (res.overrides || {}) : {}
            const effective = ok ? (res.effective || {}) : {}
            const scene = ok && typeof res.scene === 'string' ? res.scene : null
            const mode = ok
              ? (res.mode === 'global' || res.mode === 'workspace' ? res.mode : 'session')
              : null
            // 只有"当前缓存的会话仍是这一次请求的会话"才落进缓存：两个会话的请求交错时，
            // 先发的那个晚回来会把 A 的覆盖 / 生效值写成 B 的（菜单显示 A 的勾、点下去写 B 的层）。
            // `fetchSeq` 再挡一层：写后作废的那条旧层请求，晚回来也不许盖掉新的一份。
            if (slashScopeCache.sessionId === key && slashScopeCache.fetchSeq === seq) {
              const stamp = layerStampOf(mode, scene, overrides, effective)
              const changed = slashScopeCache.stamp !== stamp
              slashScopeCache.promise = null
              slashScopeCache.at = Date.now()
              slashScopeCache.dirty = false
              slashScopeCache.overrides = overrides
              slashScopeCache.effective = effective
              slashScopeCache.scene = scene
              slashScopeCache.mode = mode
              slashScopeCache.stamp = stamp
              if (changed) {
                // 六个域清单里的 `on` 都是按上一份层烘进去的（进场景尤其明显：进完后
                // `rules-list` 仍按旧 `effective` 给出"没勾"）。不在这里作废，下一屏就会一直
                // 停在旧勾上，直到用户退出菜单重进（0.21.2 复核三，用户实测）。
                slashScopeCache.rev += 1
                try { state.expireAll() } catch (e) { /* 只影响这一屏晚一拍刷新 */ }
              }
            }
            return { sessionId: mode === 'global' ? '' : key, overrides: overrides, effective: effective, scene: scene, mode: mode }
          }, function () {
            if (slashScopeCache.sessionId === key && slashScopeCache.fetchSeq === seq) {
              slashScopeCache.promise = null
              // 这一轮没读到层：别再拿"脏"卡着乐观勾不放，下一拍重新读。
              slashScopeCache.dirty = false
              // 读失败时手里**有**旧值就留着它（后台那一拍失败不该把已知的覆盖抹平成"跟随全局"），
              // 一份都没有才落空覆盖：写路径据此仍然走 scope-set（写会话层），而不是退回全局 ——
              // 显示的是本会话、改的却是全局，那正是这次要修的不一致。
              if (slashScopeCache.overrides === null) {
                slashScopeCache.at = Date.now()
                slashScopeCache.overrides = {}
                slashScopeCache.effective = {}
                slashScopeCache.scene = null
                slashScopeCache.mode = null
              }
            }
            return scopeSnapshotOf(key)
          })
          slashScopeCache.promise = promise
          return promise
        }
        function scopeOfSession(sessionId) {
          if (!sessionId) return Promise.resolve(null)
          const key = String(sessionId)
          if (slashScopeCache.sessionId === key && slashScopeCache.overrides !== null) {
            if (Date.now() - slashScopeCache.at < 5000) return Promise.resolve(scopeSnapshotOf(key))
            // 手里有旧值就**先交旧的**，过期只在后台重读：`scope-get` 服务端要把五个域的列表 op
            // 全扫一遍（实测 `skill-state` 冷启 3.4s），同步等它 = 每敲一个键都可能停在上一拍。
            // 新数据落地后让宿主重取一次候选，那一屏自己会跟上。
            // 已有一次读在飞就复用它：写后 `prefetchAfterScene` 与这一拍会同时要到新覆盖，
            // 各发一条 `scope-get` 只是白白多扫一轮。
            const pending = slashScopeCache.promise && slashScopeCache.sessionId === key
              ? slashScopeCache.promise
              : startScopeFetch(key)
            pending.then(function () { refreshMenuFor(key) }, function () { /* 留着旧值，下一拍再试 */ })
            return Promise.resolve(scopeSnapshotOf(key))
          }
          // 还没有这一层的缓存（首次打开 / 预热失败 / 刚换会话）：**不等**一次 `scope-get`。
          // 先交一份「这一层什么都没覆盖」的快照 —— 域表的写入层仍按本会话算（`inSession`
          // 只看 sessionId），所以点下去不会写错层；勾先按全局口径画，后台读回来再刷新这一屏。
          // 全局粒度下没有会话层，退回全局快照（写也落到全局 op）。
          const fallback = scopeIsGlobalMode()
            ? slashGlobalLayer()
            : { sessionId: key, overrides: {}, effective: {}, scene: null, mode: null }
          const pending = slashScopeCache.promise && slashScopeCache.sessionId === key
            ? slashScopeCache.promise
            : startScopeFetch(key)
          pending.then(function () { refreshMenuFor(key) }, function () { /* 读不到就按这一屏的旧口径 */ })
          return Promise.resolve(fallback)
        }
        /**
         * 同步版（只读缓存）。**onPick 必须同步返回** —— 宿主 settle() 拿到返回值后立刻
         * 执行，不等 Promise（dsh-client-ui-input-trigger/lib/client.js 的 settle →
         * execute；契约 onPick(pick): PickOutcome 也是同步的）。所以点选这条路上不能有
         * await：它一 await，返回的 Promise 里既没有 text 也没有 claim，宿主会当成
         * 一次 insert-reference 且 reference 为 undefined —— 表现就是"点了没反应"。
         *
         * 能点到的行都来自一次 candidates()，而那次已经把覆盖取回来了；取不到只会是
         * "候选在屏幕上停了 5 秒以上"。那时退回全局口径，最坏是这一次写到了全局。
         */
        /**
         * 写完一处覆盖后**作废层缓存**（0.21.2）。
         *
         * 为什么必须有它：这份缓存 TTL 5 秒，而"点一条 → 菜单重取候选"在毫秒级发生。
         * 不作废的话重取拿到的还是**写之前**那份覆盖 —— 屏幕上的勾不翻、或翻一半又弹回来，
         * 正是"斜杠命令有时更新、有时没有勾选"（2026-10-19 实测）。
         */
        function invalidateScopeCache() {
          // **不清 `overrides`**：它是同步路径唯一能拿到的"写哪一层"依据。清掉之后，
          // 紧接着的那一次点击会退回全局口径 —— 屏幕上是本会话的勾、写进去的却是全局
          // （"斜杠命令有时会更新、有时不更新"，2026-10-19）。作废 TTL 就够：下一次
          // `candidates()` 先拿旧值交出去，同时在后台重读一份新的。
          slashScopeCache.at = 0
          slashScopeCache.promise = null
          // 写之前发出的那条 `scope-get` 回来的是旧层：连它在飞的资格一起作废。
          slashScopeCache.fetchSeq += 1
          // 层还没重新读到之前，任何域清单读回来的勾都是按旧层算的 —— 不许它们
          // 把刚叠上的乐观状态清掉（否则进场景那一下的勾会先亮再灭）。
          slashScopeCache.dirty = true
        }
        /**
         * 同步取某一层的覆盖（只读缓存）。
         *
         * **拿不到时返回空覆盖而不是 `null`**：`null` 会让 `domainsFor(null)` 造出全局那份
         * 域表，`run` 就写回全局 —— 而屏幕上明明是本会话那一层。空覆盖的代价只是这一次
         * 的 `on` 值按全局算，写入层仍然是对的。
         *
         * 唯一的例外是**全局粒度**：那一层本来就不存在，返回全局快照（`sessionId: ''`）
         * 才是"写入层是对的"—— 见 `slashLayerIdOf`。
         *
         * 返回 `effective` 与 `scene`（0.21.2 四层模型）：`domainsFor` 按**生效层**造域表
         * （三态勾），`scene` 决定场景行的进/出二态怎么写。
         */
        function scopeOfSessionSync(sessionId) {
          if (!sessionId) return null
          const key = String(sessionId)
          // 还没有这一层的缓存：全局粒度下**不能**退回会话层 —— 服务端在全局粒度下没有这一层，
          // 写过去只会拿到一条拒绝。面板那份粒度是同步可读的，用它兜住这一拍。
          if (slashScopeCache.sessionId !== key) {
            return scopeIsGlobalMode() ? slashGlobalLayer() : { sessionId: key, overrides: {}, effective: {}, scene: null, mode: null }
          }
          if (slashScopeCache.mode === 'global') return slashGlobalLayer()
          return {
            sessionId: key,
            overrides: slashScopeCache.overrides || {},
            effective: slashScopeCache.effective || {},
            scene: typeof slashScopeCache.scene === 'string' ? slashScopeCache.scene : null,
            mode: slashScopeCache.mode,
          }
        }
        /** 取某一层的域表（`scope` 为 null = 全局口径）。 */
        const domainsFor = function (scope) {
          return slashDomains(t, Object.assign({}, domainOpts, { scope: scope }))
        }
        const domainsOf = function () { return slashDomains(t, domainOpts) }

        /** 会话那一份触发器控制器；拿不到就回 undefined（调用方一律静默降级）。 */
        function controllerOf(sessionId) {
          if (!sessionId) return undefined
          const scope = ctx.sessions && typeof ctx.sessions.scope === 'function' ? ctx.sessions.scope(sessionId) : undefined
          if (!scope) return undefined
          const service = ctx.get('inputTriggers')
          return service && typeof service.sessionOf === 'function' ? service.sessionOf(scope) : undefined
        }

        /**
         * 写成功之后让菜单重取一次候选（官方口 `controller.refreshOpenMenu()`：只重取，
         * 不改 hit、不闪可见行）。
         *
         * 为什么必须有它：宿主要么按 query 变化、要么按它自己的目录失效才重取候选，而我们这边
         * 只是把自家缓存标成过期 —— 菜单没再问，屏幕上就还是**上一次那份快照**：
         * 条目多寡跟着旧状态走（目录刚关掉、里面十几条还列着；刚开、那几条又不见了），勾翻过来了
         * 列表却没换。乐观覆盖管的是"状态"，管不了"这一屏该有哪些行"。菜单已经关了它就是空操作。
         */
        function refreshAfterWrite(sessionId) {
          try {
            // 快捷词另有一份 15 秒缓存（`quickCache`）：它和工具菜单的 `state` 缓存是两个
            // 入口，只 flush 一个会让「刚在工具菜单关掉的快捷词」继续出现在贴文字段里。
            invalidateQuickCache()
          } catch (e) { /* ignore */ }
          refreshMenuFor(sessionId)
        }

        /** 只让宿主重取一次候选（菜单没开着就是空操作）。后台读落地时走这一条。 */
        function refreshMenuFor(sessionId) {
          try {
            const controller = controllerOf(sessionId)
            if (controller && typeof controller.refreshOpenMenu === 'function') controller.refreshOpenMenu()
          } catch (e) { /* 刷不动只是这一屏晚一拍，改动本身已经生效 */ }
        }

        /**
         * 进 / 出场景后把六个域按**新的一层**重读一遍（后台，不挡这一屏）。
         *
         * 场景写入会同时改 MCP / 技能 / 人设 / 提示词 / 记忆的运行态，`state.settle` 已把
         * 六域的缓存全部标过期。若等用户点进某个域时才读，那一次下钻就要等一份冷读
         * （`skill-state` 冷启实测 3.4s）——用户看到的就是「切到技能 / MCP 没有立即切过去」。
         * 这里在场景回执之后立刻按新覆盖造域表并并行预热，用户下一次点击时数据已经在了。
         *
         * 必须**先**拿到新覆盖再造域表：`load` 会把四层生效值烘进每一条的 `on`，拿旧覆盖
         * 预热会把旧勾当成新场景的状态缓存下来。
         */
        function prefetchAfterScene(sessionId) {
          if (!sessionId) return
          const pending = slashScopeCache.promise && slashScopeCache.sessionId === sessionId
            ? slashScopeCache.promise
            : startScopeFetch(sessionId)
          pending.then(function () {
            const scope = scopeSnapshotOf(sessionId)
            const layerId = slashLayerIdOf(scope, sessionId)
            for (const domain of domainsFor(scope)) {
              state.read(domain, layerId).catch(function () { /* 这一域晚一拍，不影响其余 */ })
            }
            refreshMenuFor(sessionId)
          }, function () { /* 覆盖读不到就按这一屏的旧值，用户点进去时再读 */ })
        }

        /**
         * 本会话的输入态快照（`draft` + `draftRev`）。
         * 宿主拿 `draftRev` 做 CAS，所以任何一次重开 / 回填都要**现取**，不能用上一次的。
         */
        function inputStateOf(sessionId) {
          try {
            const scope = ctx.sessions && typeof ctx.sessions.scope === 'function' ? ctx.sessions.scope(sessionId) : undefined
            if (!scope) return undefined
            const conversation = ctx.get('conversation')
            const input = conversation && conversation.input && typeof conversation.input.for === 'function'
              ? conversation.input.for(scope) : undefined
            return input && input.state && typeof input.state.getSnapshot === 'function' ? input.state.getSnapshot() : undefined
          } catch (e) { return undefined }
        }

        // ── 菜单的滚动位置：点一条之后重开时按原位摆回去 ─────────────────────────────────
        //
        // 为什么需要：宿主对**非下钻**的选取一律先关菜单（input-trigger 的 `settle`），
        // 菜单一关，那一格滚动视口就整个卸掉 —— 滚动位置随之没了。我们再把它开回来时是
        // 一格新的视口，停在最上面：技能那一域动辄几十条，点完一条要重新滑回去找下一条。
        //
        // 宿主没有滚动接口（`InputTriggerController` 只管候选与高亮），只能从 DOM 反查：
        // 菜单壳带 `data-trigger-menu`，里面 `role="listbox"` 的那一格就是滚动视口。
        /** 记住的滚动位置（`-1` = 没什么要恢复的）。 */
        var slashScrollTop = -1
        /** 恢复滚动位置的那条帧循环（同时只留一条）。 */
        var slashScrollTimer = 0

        /** 菜单的滚动视口；取不到（菜单没开 / 宿主改了结构）= null。 */
        function slashViewport() {
          try { return document.querySelector('[data-trigger-menu] [role="listbox"]') } catch (e) { return null }
        }

        /**
         * 记住点选那一刻的滚动位置。
         *
         * 宿主的 `settle()` 拿到 `onPick` 的回执之后才关菜单，所以此刻还读得到那一格视口。
         * 只有**列表不变**的那次选取才记（下钻 / 回上层换的是另一份列表，旧位置没有意义）。
         */
        function rememberSlashScroll() {
          const vp = slashViewport()
          slashScrollTop = vp && vp.scrollTop > 0 ? vp.scrollTop : 0
          // 上一轮恢复还在跑就收掉：这一次的位置才是要摆回去的（连着点两条时尤其重要）。
          stopSlashScrollRestore()
        }

        /** 换了一份列表：旧位置作废。 */
        function forgetSlashScroll() {
          slashScrollTop = -1
          stopSlashScrollRestore()
        }

        /** 收掉正在跑的那条恢复循环。 */
        function stopSlashScrollRestore() {
          if (!slashScrollTimer) return
          try { cancelAnimationFrame(slashScrollTimer) } catch (e) { /* 忽略 */ }
          slashScrollTimer = 0
        }

        /**
         * 候选刚落定时把滚动位置摆回去。
         *
         * 为什么连着摆好几帧：重开时那一格视口里先是骨架行，真正的内容随后才到；内容到齐
         * 之后宿主自己会把高亮行滚进视野（`scrollIntoView`）—— 那一枪在渲染之后，我们得
         * 压过它，所以不止摆一次。用户自己滚过就不跟他抢（重开后视口从 0 起，滚过就不是 0）。
         */
        function scheduleSlashScrollRestore() {
          if (slashScrollTop <= 0) return
          if (slashScrollTimer) return
          // 没有帧循环的环境（无头 / 非浏览器）→ 这一步直接不做：菜单照常，只是位置回不到原处。
          if (typeof requestAnimationFrame !== 'function') return
          let last = -1
          let applied = -1
          let frames = 0
          const step = function () {
            const vp = slashViewport()
            // 视口还没挂上（菜单还没开起来）：再等几帧；一直等不到就收手。
            if (!vp) {
              if (frames++ < 40) { slashScrollTimer = requestAnimationFrame(step); return }
              slashScrollTimer = 0
              return
            }
            const top = slashScrollTop
            // 目标换了（用户又点了一条）→ 从头摆。
            if (top !== applied) { applied = top; last = -1 }
            const current = vp.scrollTop
            // 用户自己滚了（既不是 0，也不是我们上次摆的位置）→ 收手，别跟他抢。
            if (current !== 0 && current !== last) { slashScrollTimer = 0; return }
            vp.scrollTop = top
            last = vp.scrollTop
            if (frames++ < 40) { slashScrollTimer = requestAnimationFrame(step); return }
            slashScrollTimer = 0
          }
          slashScrollTimer = requestAnimationFrame(step)
        }

        /**
         * 用官方口把菜单开在 `query` 那一层。
         *
         * 宿主的 `settle()` 对非下钻选取一律先关菜单，所以点完要重开：
         * `sessions.scope(sessionId)` → `inputTriggers.sessionOf(scope)` → `controller.toggleSource`
         * （宿主自己那个 `/` 菜单启动按钮走的就是同一条口，见 dsh-client-ui-conversation 的
         * toggleCommandMenu）。`toggleSource` 收的是**合成 hit**，宿主只把它记成当前 hit，
         * 不核对草稿里有没有那串字 —— 所以草稿干净的时候（点完开关被我们抹掉了 token）照样能开。
         * 拿不到就什么都不做（退回"点完关菜单"），不能把功能本身带坏。
         */
        function reopenMenu(sessionId, query, span) {
          if (!sessionId || !span) return
          try {
            const scope = ctx.sessions && typeof ctx.sessions.scope === 'function' ? ctx.sessions.scope(sessionId) : undefined
            if (!scope) return
            const service = ctx.get('inputTriggers')
            const controller = service && typeof service.sessionOf === 'function' ? service.sessionOf(scope) : undefined
            if (!controller || typeof controller.toggleSource !== 'function') return
            // 宿主自己已经把它重开了 —— 再 toggle 一次就是关掉，正好相反。
            if (controller.launcher && typeof controller.launcher.getSnapshot === 'function'
              && controller.launcher.getSnapshot() === SLASH_SOURCE_NAME) return
            controller.toggleSource(SLASH_SOURCE_NAME, {
              trigger: '/', query: query, quoted: false, position: 'leading', span: span,
            })
          } catch (e) { /* 重开失败只是少一次连点，这次改动本身已经生效 */ }
        }

        /**
         * 点完把菜单留在这一层，且**把 token 从输入框里抹掉**（0.21.2，用户裁定：一律不留字）。
         *
         * 删除本身是宿主做的：onPick 交回 `{ text: '' }` → `slash/input-insert-text` →
         * `shell.insertText('', span)` → `replaceText(span, '')`（`matchEnter` 清掉半个 token
         * 走的就是同一条口）。这里只负责在它删完之后把菜单开回这一层：
         *   · span 收成**零宽**（start = end = 删完后的光标位），所以下一次点选交回的
         *     `{ text: '' }` 对宿主是一次空替换，一个字都不会再写进输入框；
         *   · 万一宿主那一枪没落地（`draftRev` 对不上），草稿里那串字还在 —— 退回带着
         *     token 的那条路重开，连点不丢。
         */
        function keepOpenClean(sessionId, query, caret) {
          if (!sessionId || typeof caret !== 'number') return
          const st = inputStateOf(sessionId)
          if (!st) return
          const text = '/' + query
          const draft = String(st.draft || '')
          const stillThere = draft.slice(caret, caret + text.length) === text
          reopenMenu(sessionId, query, stillThere
            ? { start: caret, end: caret + text.length, draftRev: st.draftRev }
            : { start: caret, end: caret, draftRev: st.draftRev })
        }

        /** 摘要要单独等：域行不能因为一次读失败就不出现（那样整段会凭空消失，看起来像坏了）。 */
        async function domainRows(domains, query, sessionId) {
          const picked = domains.filter(function (d) {
            if (!query) return true
            const q = query.toLowerCase()
            return d.token.toLowerCase().indexOf(q) >= 0 || d.label.toLowerCase().indexOf(q) >= 0
          })
          // 这六行是**固定的**（域名跟着语言走），读盘只为了右侧那句摘要。所以绝不同步等它们：
          // 有缓存就当场写上去，没有就留空并把这一次读排进后台（读回来由 `refreshMenuFor`
          // 让宿主重取一次）。早先是 `Promise.all` 等六个域全读完才交行，最慢的那一个
          // （`skill-state` 冷启实测 3.4s）把第一次按 `/` 变成"卡一下才出现"。
          return picked.map(function (d) {
            const cached = state.peek(d, sessionId)
            if (cached === undefined) {
              try {
                state.read(d, sessionId).catch(function () { /* 摘要留空，不影响能点 */ })
              } catch (e) { /* 同上 */ }
            }
            let description = ''
            if (cached !== undefined) {
              try { description = cached.summaryOf(state.effective(d, cached.items)) || '' } catch (e) { description = '' }
            }
            return {
              name: d.token, label: d.label, icon: SlashOffIcon, drill: true,
              ...description ? { description: description } : {},
              section: sectionTitle(), value: d.key,
            }
          })
        }

        /** 叶子行（下钻后的某域条目）。 */
        async function leafRows(domain, rest, sessionId) {
          let data
          try {
            data = await state.read(domain, sessionId)
          } catch (e) {
            // 读失败：菜单里不出假列表，直接说清楚。列一行"出错了"再让用户点它，点下去什么
            // 也不会发生 —— 那是第二条谎。
            showPluginToast(t('slash.err.load', { domain: domain.label, error: errMsg(e) }), 'err')
            return []
          }
          // 记忆域带了一份跨场景全量：只在打了字的时候用（见 load 里的注释）。
          const pool = rest && data.searchPool ? state.effective(domain, data.searchPool) : state.effective(domain, data.items)
          const hit = pool.filter(function (item) { return slashMatch(rest, item) })
          // 排序三档：先按分组（来源目录 / 场景）**首次出现的顺序**，组内把"目录"那行钉在最上，
          // 再按"已启用的在前 + 名字"。分组顺序不能打乱 —— 宿主只在 section 与上一行不同时才画一条
          // 标题，同组被拆开就会冒出一串重复标题。
          const order = new Map()
          for (const item of hit) {
            const g = item.group || domain.label
            if (!order.has(g)) order.set(g, order.size)
          }
          // "已启用的在前"按**进入这一域那一刻**的快照排（0.21.2，用户裁定）：点一条之后马上把
          // 那一条顶到最前，等于逼用户重新找一遍那一行，还容易顺手点错下一条 —— 位置要不动，
          // 重新进入这一域时才按新状态重排。快照按未筛选的全量建，打字筛过也不会漏。
          const snap = state.orderOf(domain, sessionId, pool)
          const rankOn = function (item) {
            const k = slashItemKey(item)
            return snap.has(k) ? snap.get(k) : item.on === true
          }
          hit.sort(function (a, b) {
            const ga = order.get(a.group || domain.label)
            const gb = order.get(b.group || domain.label)
            if (ga !== gb) return ga - gb
            // 目录行是这一组的总开关，跟着状态跳到别处就找不着了，所以永远钉在本组第一行。
            const fa = a.first === true ? 0 : 1
            const fb = b.first === true ? 0 : 1
            if (fa !== fb) return fa - fb
            const ao = rankOn(a)
            const bo = rankOn(b)
            if (ao !== bo) return ao ? -1 : 1
            return String(a.id).localeCompare(String(b.id))
          })
          // 全量列出，不截断：宿主的候选面板自己带滚动（MenuView 的 viewport + 溢出提示），
          // 之前那套"每域只列 6 条 + 一行继续输入以筛选"是把滚动条的活拿来让用户打字。
          return hit.map(function (item) {
            // 右侧灰字给条目自己的备注（场景说明 / 技能描述 / MCP 备注 / 人设描述 / 预设描述 /
            // 记忆描述）：启用状态图标位那枚勾已经说了，不必再占一格。没有备注的才退回状态词，
            // 免得那一格空着像坏了。
            const note = clipText(item.note, LEAF_NOTE_MAX)
            // 不再在行首加 `[归属]` 前缀：分组标题（`section`）已经写明了这一组属于哪个
            // 场景 / 工作区，而宿主只在 `section` 变化时画标题，搜索跨组时标题照样在。
            // 前缀与标题重复，还把记忆名挤到后面。
            return {
              name: domain.token + '/' + item.id, label: item.label,
              // 会话作用域：覆盖行右侧追加「· 本会话」/「· 本工作区」（0.21.2 跟着隔离粒度）。
              // 图标**不再换色**（用户裁定：一种颜色更容易理解）—— 来源这一维只由这句灰字承担。
              description: (note || (item.on ? t('slash.state.on') : t('slash.state.off'))) + (item.scoped === true ? ' · ' + t('scope.toggle.session', { layer: slashLayerWord(t, scopeOfSessionSync(sessionId)) }) : ''),
              icon: item.on ? SlashOnIcon : SlashOffIcon,
              section: item.group || domain.label,
              value: JSON.stringify({ domain: domain.key, key: slashItemKey(item) }),
            }
          })
        }

        const source = {
          trigger: '/',
          name: SLASH_SOURCE_NAME,
          // 段的先后按宿主的源表排序走（`roster.sources(trigger)` 以 `order ?? 0` 升序）：
          // 官方「指令」源没写 `order`（=0）、技能源是 2，所以 1 把「工具」夹在两者中间
          // （用户裁定：工具在指令下面、技能上面）。
          order: 1,
          // 每行都自带 section ⇒ 宿主不再渲染源标题行（MenuView 的判据），段名由我们词典出，
          // 中英随宿主语言。源名本身（tool-management）因此不会出现在界面上，只当唯一性用。
          showGroupTitle: false,
          async candidates(session, req) {
            // 行内也认（用户 2026-10-18：「输入框输入了文字，空格后输入斜杠命令没有工具和
            // 快捷提示词」）：宿主自己的 `boundaryOk` 只把「紧跟在文字后面的 `/`」当成普通
            // 字符，前面是空格的 `/` 本来就是合法触发（`position` 报 `inline`）。我们此前一律
            // 只收 `leading`，于是「先打一段话、空格、再打 /」永远弹不出这两段。
            // 真正的"半路打出来的 /"（`https://`、`a/b`）宿主已经挡掉，这里不必再拦一遍。
            const query = req.query || ''
            const at = query.indexOf('/')
            const sessionId = quickSessionIdOf(session)
            // 「停在哪一层」变了（回域列表 / 换进另一个域）就作废顺序快照：列表按新状态重排
            // 只该发生在重新进入这一拍，而不是每次点完开关（见 `leafRows` 里的快照）。
            const episode = String(sessionId || '') + "\u0000" + (at < 0 ? '' : query.slice(0, at))
            if (episode !== slashEpisode) { slashEpisode = episode; state.forgetOrder() }
            // 会话作用域（0.21.2）：先取本会话的覆盖，再拿那一层的域表 —— 顺序不能反
            // （`cell()` 在 `load` 里就要读它）。取不到 = 全局口径，与 0.21.2 逐字相同。
            const scope = await scopeOfSession(sessionId)
            // 全局粒度：这一层就是全局层 —— **读也不带会话 id**。带着它读，会把保留在侧车里
            // 却不生效的旧覆盖当成现状（用户明明切了全局，菜单里还挂着几个对话的旧勾）。
            const layerId = slashLayerIdOf(scope, sessionId)
            const domains = domainsFor(scope)
            const rows = at < 0
              ? domainRows(domains, query, layerId)
              : (function () {
                const token = query.slice(0, at)
                const domain = domains.filter(function (d) { return d.token === token })[0]
                if (!domain) return []
                return leafRows(domain, query.slice(at + 1), layerId)
              })()
            const items = await rows
            // 候选刚落定 —— 这正是重开时记住的滚动位置能摆回去的时候（那一刻视口里还是骨架行，
            // 真内容随后才渲染出来）。摆完这一轮，菜单就停在用户刚才那一屏。
            scheduleSlashScrollRestore()
            return items
          },
          header(_session, req) {
            const query = req.query || ''
            if (query.indexOf('/') < 0) return undefined
            // 这里用**不带 scope** 的域表：只需要 token 与 label，与哪一层无关（header 是同步的，
            // 取不到覆盖；而域名在任何层都一样）。
            const domain = domainsOf().filter(function (d) { return query.indexOf(d.token + '/') === 0 })[0]
            if (!domain) return undefined
            // **不看 req.drilled**：宿主在每次"非下钻"的选取后都会把这个标记清掉
            // （input-trigger client.js 的 `this.drilled = action === 'drill'`），而叶子选取正是
            // 非下钻 —— 用它当判据的话，勾第一次开关之后面包屑就没了，"返回上一级"跟着消失。
            // 官方的 @file 源可以只认 drilled（打字打出来的路径草稿里自带上下文），这里不行。
            // 全局粒度（0.21.2+）把这一层写在第一颗面包屑上：没有会话层可写，点下去改的是
            // 所有对话共用的那份 —— 让用户在点之前就知道，而不是靠事后的回执。
            const rootLabel = (slashScopeCache.mode === 'global' || scopeIsGlobalMode())
              ? sectionTitle() + ' · ' + t('scope.layer.global')
              : sectionTitle()
            return [
              { label: rootLabel, value: SLASH_ROOT_CRUMB },
              { label: domain.label, value: '/' + domain.token + '/', current: true },
            ]
          },
          /**
           * 会话出生时的一次预热（官方 `warm` 钩子，fire-and-forget）。
           *
           * 为什么值得：第一次按 `/` 要等的那批读（`scope-get` 与六个域的列表 op）跟"用户要不要
           * 用这个菜单"没关系 —— 会话活着的那一刻起就可以去读了。预热做完，第一次弹出只剩渲染。
           * 顺序不能反：域表要按**本会话那一层**造（每一条的 `run` 闭住了"写哪一层"），所以先取
           * 覆盖、再用那份覆盖造域表去读清单。任何一步失败都只是"第一次照样慢一点"。
           */
          warm(session) {
            const sessionId = quickSessionIdOf(session)
            if (!sessionId) return
            try {
              scopeOfSession(sessionId).then(function (scope) {
                // 六个域的清单并行预热；`read` 恒回 Promise，读失败只等于"这一拍没预热上"。
                // 层与候选时同一条规则（全局粒度 = 不带会话 id），否则预热的那一份会与
                // 真正渲染时那一份分属两个缓存桶 —— 第一次按 `/` 等于没预热。
                const layerId = slashLayerIdOf(scope, sessionId)
                for (const d of domainsFor(scope)) state.read(d, layerId).catch(function () { /* 下一轮再读 */ })
              }, function () { /* 覆盖读不到 = 这一拍不预热 */ })
            } catch (e) { /* 预热失败不影响功能本身 */ }
          },
          /**
           * 点选。**必须是同步函数** —— 宿主 `settle()` 拿到返回值后立刻 `execute()`，
           * 契约 `onPick(pick): PickOutcome` 里也没有 Promise 这一档。上一版把它写成
           * `async` 之后返回的是 Promise：`"text" in outcome` 与 `"claim" in outcome` 全为假，
           * 宿主落进 `insert-reference` 且 `reference` 为 undefined ⇒ 点了没反应、菜单关掉，
           * 而重开那一步因为草稿没变也不会发生（2026-10-19 实测）。
           *
           * 所以会话覆盖改走**同步缓存**（`scopeOfSessionSync`）：能点到的行都来自一次
           * `candidates()`，覆盖那时已经取回；取不到只说明候选在屏幕上停超过 5 秒，
           * 那一刻退回全局口径（最坏是这一次写到了全局，不会点不动）。
           */
          onPick(pick) {
            const candidate = pick.candidate
            const value = candidate.value
            if (typeof value !== 'string' || value === '') return undefined
            // 与 `quickSessionIdOf` 同一条取法：宿主给的会话对象两种字段都见过。只读
            // `sessionId` 时，另一种形状下这里恒为 undefined —— 菜单显示本会话的勾，
            // 点下去却写回全局（静默，不报错）。
            const sessionId = quickSessionIdOf(pick.session)
            const spanStart = pick.span && typeof pick.span.start === 'number' ? pick.span.start : undefined
            /**
             * 一律不在输入框留命令字（0.21.2，用户裁定）：交回 `{ text: '' }` 让宿主把整个 token 段
             * 替换成空（输入框回到点之前的样子），微任务里再用零宽 hit 把菜单开回 `query` 那一层
             * 接着点。代价是菜单开着时"打字筛这一域"不再可能（草稿里没有 token，宿主下一次 track
             * 就关菜单）—— 而每一域本来就全量列出、自己带滚动。
             *
             * `query` 是不带前导 `/` 的那一段：`''` = 域列表，`tool-skill/` = 技能那一层。
             *
             * `keepScroll` = 这一下**列表不变**（叶子行启停）：菜单重开时按原位摆回滚动位置 ——
             * 宿主关菜单时那一格视口整个卸掉，滚动位置随之没了，不摆回去就得重新滑一遍。
             * 下钻 / 回上层换的是另一份列表，位置没有意义（`forgetSlashScroll`）。
             */
            const stayCleared = function (query, keepScroll) {
              if (keepScroll === true) rememberSlashScroll(); else forgetSlashScroll()
              if (typeof spanStart === 'number') Promise.resolve().then(function () { keepOpenClean(sessionId, query, spanStart) })
              return { text: '', continue: true }
            }
            // 面包屑：官方语义里"回到上层"与"深入一层"共用一个出口，value 就是那一层的 token
            // （`/tool-` 回域列表、`/tool-skill/` 回技能那一层）。
            if (value.charAt(0) === '/') return stayCleared(value.slice(1))
            // 域行：原地进入该域。宿主只在点行右侧 › 或按 Tab 时发 action:'drill'，点整行发的是
            // 'pick'（MenuView 的行渲染），所以这里不看 action —— 点哪都该进去。
            if (candidate.drill === true) return stayCleared(String(candidate.name) + '/')
            let target = null
            try { target = JSON.parse(value) } catch (e) { return undefined }
            if (!target || !target.domain || target.key === undefined) return undefined
            // 会话作用域（0.21.2）：**必须用同一份带 scope 的域表** —— 这里拿到的是 domain 对象，
            // 而 `item.run` 已经闭包住了"写哪一层"（`runFlag` 在 `load` 时决定的）。
            // 用全局那份域表会让点击写回全局，而屏幕上是本会话的值。
            const scopeSnap = scopeOfSessionSync(sessionId)
            // 缓存与写入用同一层（全局粒度下都是 `''`）：读用 `''` 写用真 sessionId，
            // 会按 A 那份清单定位到条目、却写进另一层，或者干脆被服务端拒掉。
            const layerId = slashLayerIdOf(scopeSnap, sessionId)
            const domain = domainsFor(scopeSnap).filter(function (d) { return d.key === target.domain })[0]
            if (!domain) return undefined
            // 回到本域根 + 菜单不关（纪律④）：执行是异步的，所以先叠一份乐观状态再发请求。
            // **用屏幕上那一份**（0.21.2）：这一行本来就是上一次候选渲染出来的，按用户看到的
            // 那个值翻转就是对的。从前这里要 await 一次读 —— 恰好有一次后台读在飞时，点下去得
            // 等它回来才写、才翻勾，表现就是"点了过一会儿才变"。缓存没有才退回真读。
            const cachedData = state.peek(domain, layerId)
            const located = cachedData === undefined ? state.read(domain, layerId) : Promise.resolve(cachedData)
            located.then(function (data) {
              const pool = (data.searchPool || data.items)
              const shown = state.effective(domain, pool)
              // 按 key 定位，不按 id：技能/来源这类条目会重名（同名技能在两个目录里各有一行），
              // 按 id 取到的是列表里第一条同名的 —— 用户点了自己那行、改的却是别的目录里的。
              const item = shown.filter(function (x) { return slashItemKey(x) === String(target.key) })[0]
              if (!item) { showPluginToast(t('slash.err.gone'), 'err'); return }
              const next = item.on !== true
              if (item.single === true && !next) {
                // 单选又没有"全关"这一态的那一类（AGENTS.md 基线）点"当前这一项"：什么都不做，
                // 只说清楚现在就是它。场景不在这儿 —— 关掉它=退出场景，是一个真实可逆的动作；
                // 快捷提示词也不在这儿 —— 那颗开关关得掉。
                showPluginToast(t('slash.did.already', { name: item.label }), 'ok')
                return
              }
              const touched = state.mark(domain, shown, item, next)
              return Promise.resolve(item.run(next)).then(function (res) {
                if (!res || res.ok === false) {
                  state.unmark(touched)
                  state.abort(domain)
                  // 撤掉乐观覆盖之后**必须再让菜单重取一次候选**：覆盖表只是"状态"，而这一屏
                  // 是上一次取候选时按覆盖表渲染出来的快照 —— 不重取的话那个勾就留在屏幕上，
                  // 直到用户关掉再打开菜单才自己消失。场景锁定时最明显：服务端一律拒绝写，
                  // 面板却先把勾画上了，用户看到的是"开了、但其实没开"（2026-10-12 用户实测
                  // 「虽然不会真的开启，但第一次刷新会显示勾选，重新进入其实是没勾选的」）。
                  // 重取读到的是 `entries` 里那份**改动前**的缓存（失败不作废缓存），
                  // 覆盖表又已经空了 ⇒ 画出来的正好是真实状态。
                  refreshAfterWrite(sessionId)
                  showPluginToast(res && res.error ? translateError(t, res) : t('slash.err.failed'), 'err')
                  return
                }
                // 写成功后：撤"未落地的写"条子 + 只让**被改的那一域**过期重读（整张表全清会让
                // 下一次候选把六个域都冷读一遍，那正是"点一下卡一下"），再作废本插件那份 5 秒
                // 层缓存（少了它，重取读到的还是写之前那份覆盖，勾不翻 —— 2026-10-19），
                // 最后让菜单重取一次。
                state.settle(domain, layerId)
                invalidateScopeCache()
                // 面板那一份覆盖也重读：设置页可能正开着同一个会话那一层，不刷新的话
                // 它显示的还是写之前的勾，直到用户切走再切回来（2026-10-19）。
                try { refreshScope() } catch (e) { /* 面板没开着就什么都不做（见 20b 的 scopeMounted） */ }
                refreshAfterWrite(sessionId)
                // 进 / 出场景会改好几个域的运行态：趁用户还在这一屏时后台把六域读好，
                // 下一次点进去不必再等冷读（见 prefetchAfterScene 的注释）。
                if (domain.key === 'scene') {
                  try { prefetchAfterScene(sessionId) } catch (e) { /* 预热失败只影响下一次下钻的速度 */ }
                }
                const warn = joinWarn(stateSyncWarn(t, res) || sceneSyncWarn(t, res), slashModeStaleWarn(t, res))
                // 全局粒度下这一下改的是**所有对话共用的那份**：回执必须说出来，不然用户会以为
                // 只动了当前这个对话（正是切到全局后最容易误解的一步）。
                // 自主记忆的开关按层生效，没有"全局粒度"这一说：那句尾巴只属于用户记忆。
                const doneText = item.done(next) + (layerId === '' && item.noScopeTail !== true ? t('slash.did.globalTail') : '')
                showPluginToast(warn ? joinWarn(doneText, warn) : doneText, warn ? 'warn' : 'ok')
              })
            }).catch(function (e) {
              showPluginToast(errMsg(e), 'err')
            })
            return stayCleared(domain.token + '/', true)
          },
          async matchEnter(_session, line) {
            // 只认领"整行就是半个 token"这一种：`/tool-skill 帮我…` 后面还跟着正文时不拦，
            // 那是用户在写字，不是手滑按了回车。
            const trimmed = String(line || '').trim()
            if (trimmed.indexOf('/tool-') !== 0 || /\s/.test(trimmed)) return undefined
            showPluginToast(t('slash.err.pick'), 'err')
            return { text: '' }
          },
        }

        // ── 快捷提示词单独成段（贴文字那一段，order 3 ⇒ 排在官方「技能」段之后）──────────────
        //
        // 与「工具 › 提示词」那一域是**两件事**，所以两处都在（用户 2026-10-01 裁定）：域里那一组
        // 回答"这条要不要用"（与面板那颗药丸同一个动作），这一段回答"把这段话拿出来"——
        // 点一下把正文原样贴进输入框。同一屏里出现两种行会互相误读，所以贴文字绝不进域里。
        //
        // 为什么这一段能排到官方「技能」下面：宿主的段先后由**源**的 `order` 决定（`roster.sources`
        // 排序后一组一组渲染），同一个源里的行只能跟自己排顺序 —— 分组标题（section）只管一个源内部。
        //
        // 点一下 = 把正文原样贴进草稿，**不自动发送**（宿主要用户自己按 Enter）：这一段是
        // 用户自己写的现成话，替他按下发送键就是把"贴上来看看"变成"已经发出去了"。
        const QUICK_TTL_MS = 15000
        // 会话层（0.21.2）：这份缓存**按会话分桶** —— 同一份清单在两个对话里 `enabled` 可以不同，
        // 共用一个槽会让 A 的开关状态出现在 B 的菜单里。键 = sessionId（取不到用空串）。
        /** @type {{ at: number, promise: Promise<any> | null, rows: any[] | null, key: string | null }} */
        const quickCache = { at: 0, promise: null, rows: null, key: null }
        /** 作废贴文字段的快捷词缓存（工具菜单写完调用；见 `refreshAfterWrite`）。 */
        function invalidateQuickCache() {
          quickCache.at = 0
          quickCache.rows = null
          quickCache.promise = null
          quickCache.key = null
        }
        /**
         * 宿主在 `candidates(session, req)` 里给的就是当前会话（`sessions.scope(id)` 那份），
         * onPick 的 `pick.session` 同源。两种形状都以 `sessionId` 为主、`id` 兜底 ——
         * 只认一个字段会在另一种形状下静默退回全局口径。
         */
        function quickSessionIdOf(session) {
          const id = session && (session.sessionId || session.id)
          return typeof id === 'string' ? id : ''
        }
        function quickPrompts(sessionId) {
          const key = String(sessionId || '')
          if (quickCache.promise && quickCache.key === key) return quickCache.promise
          if (quickCache.rows && quickCache.key === key && Date.now() - quickCache.at < QUICK_TTL_MS) return Promise.resolve(quickCache.rows)
          const args = key ? { sessionId: key } : {}
          quickCache.key = key
          quickCache.promise = apiCall('quickprompt-list', args).then(function (res) {
            if (!res || res.ok !== true) throw new Error(translateError(t, res) || t('slash.err.failed'))
            const rows = res.prompts || []
            // 只有当缓存仍指向这一次请求的会话时才落盘：两个会话的请求交错时，
            // 先发的那个晚回来会把 A 的清单写成 B 的（菜单显示 A 的快捷词）。
            if (quickCache.key === key) {
              quickCache.promise = null
              quickCache.at = Date.now()
              quickCache.rows = rows
            }
            return rows
          }, function (e) {
            if (quickCache.key === key) quickCache.promise = null
            throw e
          })
          return quickCache.promise
        }
        const quickSource = {
          trigger: '/',
          name: QUICK_SOURCE_NAME,
          order: 3,
          showGroupTitle: false,
          async candidates(session, req) {
            // 同「工具」段：行内也认（前面是空格的 `/` 本来就是合法触发）。
            const query = String(req.query || '')
            // 只列一层：带 `/` 的草稿（`/tool-skill/…`）不是这一段的 token。
            if (query.indexOf('/') >= 0) return []
            let rows
            try {
              const sid = quickSessionIdOf(session)
              const snap = scopeOfSessionSync(sid)
              // 全局粒度（0.21.2+）：这一段也按全局那份清单列 —— 带会话 id 读回来的
              // 是保留着却早已不生效的旧覆盖，会出现"全局开着、这里却不显示"。
              // 粒度还没读到时不阻塞这一屏（读一次 `scope-get` 可能要几秒）：先按当前判断出，
              // 读到全局再让宿主重取一次；`slashScopeCache` 记住粒度之后就不会再触发。
              if (snap !== null && snap.mode === null) {
                scopeOfSession(sid).then(function (s) {
                  if (s && s.mode === 'global') { invalidateQuickCache(); refreshMenuFor(sid) }
                }, function () { /* 读不到就按当前这一屏 */ })
              }
              rows = await quickPrompts(slashLayerIdOf(snap, sid))
            } catch (e) {
              // 读不到就不出这一段。每次按键都弹一条 toast 只会变成噪声 —— 为什么没有这段，
              // 兼容页那行挂载状态说得出"挂上了"，具体哪次读失败在面板里看得境。
              return []
            }
            const q = query.toLowerCase()
            return rows.filter(function (p) {
              // 面板上那颗开关关掉的不出现（与「提示词」域里那一组同一条判据，见 slashQuickRows）。
              if (p.enabled === false) return false
              if (!q) return true
              return String(p.id).toLowerCase().indexOf(q) >= 0 || String(p.description || '').toLowerCase().indexOf(q) >= 0
            }).map(function (p) {
              return {
                name: 'qp-' + p.id, label: p.id, value: p.id,
                // 右侧灰字给备注（与提示词页那一行同一个字段）：正文本身点下去就整段进输入框，
                // 在这里再截一行只是把同一句话占成两处。
                description: String(p.description || ''),
                section: t('slash.section.quick'),
                // 正文随候选带着：宿主的 `settle()` 拿到 onPick 的返回值后**同步**执行插入，
                // 现场发请求读正文来不及（`quickprompt-list` 连正文一起回就是这个原因）。
                body: String(p.content || ''),
              }
            })
          },
          onPick(pick) {
            const body = String((pick.candidate && pick.candidate.body) || '')
            if (!body.trim()) { showPluginToast(t('slash.quick.empty'), 'err'); return undefined }
            // 不带 `continue`：菜单关掉、正文留在草稿里（宿主替换的是整个 `/qp-xxx` token）。
            return { text: body }
          },
          async matchEnter(_session, line) {
            const trimmed = String(line || '').trim()
            if (trimmed.indexOf('/qp-') !== 0 || /\s/.test(trimmed)) return undefined
            showPluginToast(t('slash.err.pick'), 'err')
            return { text: '' }
          },
        }
        // 重名会当场抛（`registerSource` 判据是同 trigger 下源名唯一）—— 那是别的插件占了
        // `tool-management` 这个名字，不是本功能的故障，但必须说清"为什么没有这一段"，
        // 否则表现就是"开关开着、菜单里却什么都没有"。
        const unregisters = []
        try {
          // 两段各按自己那颗开关注册：「工具」管六个域，「快捷提示词」管贴文字那一段 ——
          // 域里的快捷词是启停，不是贴文字，所以两处互不代替（见上面两段各自的注释）。
          if (cfg.tools !== false) unregisters.push(triggers.registerSource(source))
          if (cfg.quickPrompts !== false) unregisters.push(triggers.registerSource(quickSource))
        } catch (e) {
          // 后一个源抛了也要把前一个撤掉：只挂一半比一个都不挂更难解释。
          unregisters.forEach(function (off) { try { off() } catch (e2) { /* 已经报不了状态了 */ } })
          setSlashMount('conflict')
          return
        }
        for (const key of wanted) setSlashMount('registered', key)
        // 作用域一变（进 / 退场景、拨开关、清覆盖）两份菜单缓存立刻作废：否则 `/` 菜单
        // 最多 15 秒里还列着本会话已经关掉的快捷词，或按 5 秒前的勾状态去写（0.21.2 复核）。
        //
        // **只作废时效，不抹掉 `overrides` / `effective` / `scene`**（0.21.2 复核二）：面板
        // 每写一次就会通知一次，连同 `onPick` 自己也调 `refreshScope()` —— 把这三样清成 null，
        // 菜单下一次候选就得同步等一次 `scope-get`（要扫五个域的列表，冷启实测数秒），
        // 表现正是「进入场景后切到技能 / MCP / 子代理 / 提示词 / 记忆不立即响应」。
        // 留着旧值：下一次候选当场能画（写入层也仍按本会话算），后台重读回来再刷新这一屏。
        let offScope = null
        try {
          offScope = subscribeScope(function () {
            slashScopeCache.at = 0
            slashScopeCache.promise = null
            invalidateQuickCache()
          })
        } catch (e) { /* 作用域模块不在（老装配）→ 各缓存按自己的 TTL 走 */ }
        scope.effect(function () {
          return function () {
            unregisters.forEach(function (off) { try { off() } catch (e) { /* 撤不掉只是多留一个源，不影响界面 */ } })
            if (typeof offScope === 'function') { try { offScope() } catch (e) { /* 同上 */ } }
            setSlashMount('unregistered')
          }
        })
      })
    }
