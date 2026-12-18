// ScenesPage 续片：场景编辑器表单与提交。
          // ── 场景编辑器（REDESIGN §6.2：新建 / 编辑 / 档案 三弹窗融合，「创建即编辑」）──
          // name=null = 创建态（四组全空、主按钮=创建）；编辑态场景名只读（§6.2）。
          // 快捷提示词在表单里是**三选一**，落盘时映射成 `quickPrompts` 的三种取值：
          //   'current' → null（这一域不绑、进出不碰）／'none' → []（绑空表：进入后全部停用）
          //   ／'custom' → 勾选数组（**空数组也算 custom**）。
          //
          // 为什么表单要单独存一个 `quickMode`，而不是像原来那样从数组反推下拉值：
          // 「无」现在**不显示**「本场景启用」那张勾选卡（用户 2026-10-10），于是"数组为空"
          // 必须能分出两种来 —— 用户主动选了「无」，和用户选了「自定义」但一条都还没勾。
          // 反推的话后者会立刻翻成「无」、卡片当场消失，连勾第二条的机会都没有。
          //
          // 新建场景默认 'none'（用户 2026-10-10：「无应该是第一条，新建场景默认选择」）。
          // 口径与档案里另外三域一致：MCP / 技能 / 人设本来就是「一段都没建 = 该域全部停用」，
          // 新场景起手就是"一个都不启用"，快捷提示词跟着走才不别扭；而 `null`（进出都不碰）
          // 留给 0.18.0 之前建的老场景，编辑时按档案原样回填。
          function openEditor(scene) {
            var name = scene ? scene.name : null
            var sceneArchive = scene ? ((data.archives || {})[name] || {}) : {}
            // 子弹窗（新建记忆）随编辑器一起重开：留着上一轮的草稿会让人以为"我上次填的还在"。
            setMemNew(null)
            var draftKey = name ? 'scene:edit:' + name : 'scene:create'
            // 暂存的是**整份编辑器状态**（基本信息 + 四个工具集的勾选 + 待创建记忆）：
            // 只存基本信息的话，误关一次就把用户真正在挑的东西全丢了（用户 2026-10-16 报的这条）。
            var draft = takeFormDraft(draftKey)
            setSceneForm(Object.assign({
              name: name || '', description: scene ? scene.description || '' : '', prompt: scene ? scene.prompt || '' : '',
              toolTablePreset: typeof sceneArchive.toolTablePreset === 'string' ? sceneArchive.toolTablePreset : '',
              quickMode: !Array.isArray(sceneArchive.quickPrompts)
                ? 'current' : (sceneArchive.quickPrompts.length ? 'custom' : 'none'),
              quickPrompts: Array.isArray(sceneArchive.quickPrompts) ? sceneArchive.quickPrompts.slice() : null,
              error: null,
            }, (draft && draft.form) || {}, { error: null }))
            setModal({
              type: 'scene-editor', name: name, draftKey: draftKey, drill: null, drillError: null, error: null, inventory: null,
              mcpQuery: '', skillQuery: '', subQuery: '', memQuery: '',
              // 创建态里攒下的记忆（见 flushPendingMemories）：`rules-create` 要求目标场景已存在，
              // 所以场景还没落盘时只能先记在这里，等场景建出来再补。编辑态恒为空数组。
              pendingMems: draft ? (draft.pendingMems || []) : [],
              sections: draft && draft.sections ? draft.sections : {
                mcp: sceneArchive.mcp ? Object.assign({}, sceneArchive.mcp) : null,
                mcpNotes: sceneArchive.mcpNotes && Object.keys(sceneArchive.mcpNotes).length ? Object.assign({}, sceneArchive.mcpNotes) : null,
                skills: Array.isArray(sceneArchive.skills) ? sceneArchive.skills.slice() : null,
                subagents: Array.isArray(sceneArchive.subagents) ? sceneArchive.subagents.slice() : null,
              },
            })
            // 提示词绑定的候选：**新建**场景默认选当前生效的那份（用户裁定「默认就是当前启动
            // 的」；那里它是个合理的起手值，也没有"事实"可违背）。
            //
            // 已有场景按它**真实**的绑定回填：没绑就是「无」，不再替它选上"当前生效的那份"——
            // 那会让编辑器显示成"绑了"、而预览卡照实说"没绑"，两边对不上（用户 2026-10-12
            // 报障「全局提示词明明绑定了还显示未绑定」）；更糟的是用户只改个描述再保存，
            // 就会把这个从未存在过的绑定真的写进档案。
            loadPresetOptions(scene ? null : defaultPromptToActive)
            loadToolTablePresets()
            loadQuickOptions()
            // 四组行选择的数据源（服务器 / 技能 / 人设 / 记忆清单）：打开时与绑定候选一起拉，
            // 拉不到就不开弹窗（与旧档案弹窗同一处理 —— 空清单会让四组变成"什么都选不了"）。
            setBusy(true)
            Promise.all([apiCall('scene-mode-get', {}), apiCall('scene-inventory', {})]).then(function (rs) {
              setBusy(false)
              var inv = rs[1]
              if (!(inv && inv.ok)) { setResult({ ok: false, text: translateError(t, inv) }); setModal(null); return }
              setModal(function (cur) {
                if (!cur || cur.type !== 'scene-editor') return cur
                return Object.assign({}, cur, {
                  inventory: {
                    mcpServers: inv.mcpServers || [], skills: inv.skills || [], subagents: inv.subagents || [], tools: inv.tools || [],
                    presets: inv.presets || [],
                    memories: inv.memories || [],
                    // 停用表 unknown：MCP 段的勾选必须锁住（服务端 apply 也会拒绝写入）。
                    disabledState: inv.disabledState === 'unknown' ? 'unknown' : 'ok',
                    disabledIssue: inv.disabledIssue || null,
                  },
                })
              })
            }).catch(function (e) { setBusy(false); setModal(null); setResult({ ok: false, text: errMsg(e) }) })
          }
          function openCreateScene() { openEditor(null) }
          /**
           * 快捷提示词勾选弹窗：改的是**草稿**，点「确定」才写回表单 —— 弹窗语义上就该是可
           * 反悔的，取消/关掉都不动表单里那份。
           */
          function openQuickPick() { setQuickPick({ draft: (sceneForm.quickPrompts || []).slice() }) }
          function toggleQuickPick(id) {
            if (!quickPick) return
            var next = quickPick.draft.slice()
            var at = next.indexOf(id)
            if (at >= 0) next.splice(at, 1)
            else next.push(id)
            setQuickPick({ draft: next })
          }
          function applyQuickPick() {
            if (!quickPick) return
            setSceneForm(Object.assign({}, sceneForm, { quickMode: 'custom', quickPrompts: quickPick.draft.slice() }))
            setQuickPick(null)
          }
          /**
           * 编辑器唯一的保存动作：场景本体（名字 / 描述 / 三个绑定）+ 档案四组一起落盘。
           * 创建：rules-create-scene 成功后，若四组里有任何一段已定义，接着 scene-archive-save
           * 把档案写进新场景 —— 原先「创建时顺手绑好」的语义不变；档案没存上时弹窗**不关**、
           * 转为编辑态（主按钮变「保存」），错误挂在弹窗顶部可重试。
           */
          function submitSceneEditor() {
            if (!modal || modal.type !== 'scene-editor') return
            var isEdit = modal.name != null
            var name = String(sceneForm.name || '').trim()
            if (!isValidSceneSegment(name)) { setSceneForm(Object.assign({}, sceneForm, { error: t('error.rules.invalidGroup') })); return }
            /*
             * 新建撞名：**先问一句再退号**（用户 2026-10-14 第二轮）。
             *
             * 这一处不能像记忆页那样"交给服务端报错再问" —— `rules-create-scene` 是**幂等
             * upsert**（已存在则更新描述/标签，不报错），而且模型工具依赖这条语义（见
             * `scene-records.ts` 的注释）。所以撞名只能由界面自己认出来：场景名就是记录键、
             * 不经过任何归一化，`data.scenes` 里查得到就是真的撞了。
             *
             * 编辑态不做这一步：改的是自己，不存在撞名。
             */
            if (!isEdit) {
              var taken = {}
              ;(data.scenes || []).forEach(function (s) { taken[String(s.name)] = true })
              var finalName = uniqueName(name, taken)
              if (finalName !== name) { setSceneDupAsk({ name: name, finalName: finalName }); return }
            }
            saveScene(name, isEdit)
          }
          /**
           * 「照现在的样子存」：档案四组由**当前生效的状态**算出来，不由界面逐项勾。
           *
           * 与模型那条路（`scene_manager_save` 的 capture 参数）同一个 op（`scene-capture`）：
           * 服务端建场景、采集、存档案三步在一次调用里做完，采集失败时**不写档案**。
           *
           * 只在新建态给：编辑态是用户正在逐项改的档案，一键覆盖等于把他改的东西扔掉。
           */
          function submitSceneCapture() {
            if (!modal || modal.type !== 'scene-editor') return
            var name = String(sceneForm.name || '').trim()
            if (!isValidSceneSegment(name)) { setSceneForm(Object.assign({}, sceneForm, { error: t('error.rules.invalidGroup') })); return }
            // 撞名同样要问：`rules-create-scene` 是幂等 upsert，撞名会**覆盖**那个场景的
            // 档案 —— 那是整份替换，比普通新建危险得多。
            var taken = {}
            ;(data.scenes || []).forEach(function (s) { taken[String(s.name)] = true })
            var finalName = uniqueName(name, taken)
            if (finalName !== name) { setSceneDupAsk({ name: name, finalName: finalName, capture: true }); return }
            captureScene(name)
          }
          /** 真正落盘那一步（名字已定）。`name` 来自 `submitSceneEditor` 或确认弹窗。 */
          function saveScene(name, isEdit) {
            if (!modal || modal.type !== 'scene-editor') return
            var description = String(sceneForm.description || '').trim()
            var prompt = String(sceneForm.prompt || '').trim()
            setBusy(true)
            // 工具表方案绑定（C1）：空串 = 解绑；服务端写进档案，改的是启用中的场景时会立即
            // 应用那份方案（见 scene-sync 的包装）。
            var toolTablePreset = String(sceneForm.toolTablePreset || '')
            // 快捷提示词：null = 解绑（回到"保持现状"），数组 = 勾选集（空数组是"一条都不勾"）。
            // 两个方向都必须**显式送出去**；以 `quickMode` 为准而不是从数组反推（见上方注释）。
            var quickPrompts = sceneForm.quickMode === 'current' ? null
              : (sceneForm.quickMode === 'custom' ? (sceneForm.quickPrompts || []).slice() : [])
            // 编辑态场景名只读（§6.2）：nextName 与 name 相同 = 不改名，服务端按原名定位。
            var payload = isEdit
              ? { name: modal.name, nextName: name, description: description, prompt: prompt, toolTablePreset: toolTablePreset, quickPrompts: quickPrompts }
              : { name: name, description: description, prompt: prompt, toolTablePreset: toolTablePreset, quickPrompts: quickPrompts }
            var archivePayload = {}
            if (modal.sections.mcp) archivePayload.mcp = modal.sections.mcp
            if (modal.sections.mcpNotes) archivePayload.mcpNotes = modal.sections.mcpNotes
            if (modal.sections.skills) archivePayload.skills = modal.sections.skills
            if (modal.sections.subagents) archivePayload.subagents = modal.sections.subagents
            var hasArchive = Object.keys(archivePayload).length > 0
            apiCall(isEdit ? 'rules-update-scene' : 'rules-create-scene', payload).then(function (res) {
              if (!(res && res.ok)) { setBusy(false); setSceneForm(Object.assign({}, sceneForm, { error: translateError(t, res) })); return }
              // P5：档案里不再写 memories 段（开关是 rules[*].enabled 单一真相源，勾选即提交）。
              // 编辑态沿用旧档案弹窗的口径：保存 = 整份档案落盘（四段全删 = 存空档案）；
              // 创建态只在真的配了组时才写档案，不给新场景凭空落一份空档案。
              if (isEdit) hasArchive = true
              // 场景已落盘 → 才能补建创建态里攒下的记忆（`rules-create` 要求场景已存在）。
              if (!hasArchive) { flushPendingMemories(name, isEdit, res, null); return }
              apiCall('scene-archive-save', { scene: name, archive: archivePayload }).then(function (ares) {
                if (ares && ares.ok) flushPendingMemories(name, isEdit, res, ares)
                else {
                  // 场景已建/已改、档案没存上：留在编辑器里如实报错，主按钮变「保存」可重试。
                  setBusy(false)
                  setModal(Object.assign({}, modal, { name: name, error: translateError(t, ares) }))
                }
              }).catch(function (e) {
                setBusy(false)
                setModal(Object.assign({}, modal, { name: name, error: errMsg(e) }))
              })
            }).catch(function (e) { setBusy(false); setSceneForm(Object.assign({}, sceneForm, { error: errMsg(e) })) })
          }
          /**
           * 「照现在的样子存」的落盘那一步（名字已定）。
           *
           * 服务端一次做完建场景 / 采集 / 存档案；采集失败时它**不写档案**（宁可留一个
           * 空场景，也不要写一份少了一半的档案 —— 那份档案进场景时会关掉一半东西）。
           * 失败时留在编辑器里如实报错，主按钮不变，可以改个名字重试。
           */
          function captureScene(name) {
            if (!modal || modal.type !== 'scene-editor') return
            var description = String(sceneForm.description || '').trim()
            setBusy(true)
            apiCall('scene-capture', { name: name, description: description }).then(function (res) {
              setBusy(false)
              if (!(res && res.ok)) {
                setSceneForm(Object.assign({}, sceneForm, { error: translateError(t, res) }))
                return
              }
              setModal(null)
              var text = t('done.created', { name: name })
              // 采集到、但存的时候已经失效的条目：如实报（与服务端那份一致）。
              if (res.stale && res.stale.length) text += ' · ' + t('memory.archive.stale', { items: res.stale.join('、') })
              setResult({ ok: true, text: text })
              refresh(true)
              syncScopeBar()
            }).catch(function (e) { setBusy(false); setSceneForm(Object.assign({}, sceneForm, { error: errMsg(e) })) })
          }
          function finishSceneEditor(name, isEdit, sceneRes, archiveRes, memRes) {
            setBusy(false)
            setModal(null)
            // 新建时若把历史默认（全部启用）收敛成单选，如实说一句，别让用户以为场景"自己开了"。
            var ok = true
            var text = sceneRes.collapsedActive && !isEdit
              ? t('scenes.result.created.collapsed', { name: name })
              // 回执动词表（REDESIGN §12.4）：两个方向各取字面量键，不合成三元选词。
              : (isEdit ? t('done.saved', { name: name }) : t('done.created', { name: name }))
            if (archiveRes) {
              if (archiveRes.stale && archiveRes.stale.length) text += ' · ' + t('memory.archive.stale', { items: archiveRes.stale.join('、') })
              if (archiveRes.applyError) { ok = false; text += ' · ' + t('memory.archive.applyFailed', { reason: archiveRes.applyError }) }
            }
            // 攒下的记忆草稿的落盘结果（flushPendingMemories）。三个数分开报：「建了几条」
            // 与两种失败（压根没建上 / 建好了但没配全）—— 后者记忆是存在的，混进前者就是谎报。
            if (memRes) {
              if (memRes.created) text += ' · ' + t('scenes.mem.created', { count: memRes.created })
              if (memRes.incomplete.length) { ok = false; text += ' · ' + t('scenes.mem.incomplete', { count: memRes.incomplete.length, items: memRes.incomplete.join('；') }) }
              if (memRes.failed.length) { ok = false; text += ' · ' + t('scenes.mem.createFailed', { count: memRes.failed.length, items: memRes.failed.join('；') }) }
            }
            setResult({ ok: ok, text: text })
            refresh(true)
            syncScopeBar()
          }
          function submitDeleteScene(name) {
            setBusy(true)
            apiCall('rules-remove-scene', { name: name }).then(function (res) {
              setBusy(false); setModal(null)
              if (res && res.ok) {
                var moved = Number((res && res.movedFiles) || 0)
                // 如实说清「一起删了多少条记忆」：删除场景现在会带走它下面的全部记忆。
                setResult({
                  ok: true,
                  text: moved > 0
                    ? t('memory.result.sceneRemoved.withMemories', { name: name, count: moved })
                    : t('done.deleted', { name: name }),
                })
                refresh(true)
                syncScopeBar()
              } else setResult({ ok: false, text: translateError(t, res) })
            }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }
