// ScenesPage 续片：进入前预览与整页渲染。
            // ── ① 绑定三行 ─────────────────────────────────────────────────────────────
            var bind = []
            function pushBind(key, params) {
              bind.push(React.createElement('p', { key: key, className: 'dsm-help' }, t(key, params)))
            }
            var arcName = String(plan.target || preview.name || '')
            var arc = (data.archives || {})[arcName] || {}
            var targetScene = (data.scenes || []).filter(function (s) { return String(s.name) === arcName })[0]
            var boundPrompt = targetScene && targetScene.prompt ? String(targetScene.prompt) : ''
            // 当前**驱动**基线的那份预设（有场景在驱动时它就是权威口径）；没有场景驱动时退回
            // "文件里生效的那份"（`agentsmd-list` 的 active）—— 后者才是用户眼里那个"明明绑定了"
            // 的全局提示词。两者都没有 = 一份预设都没在生效，才允许说"保持现状"而不带名字。
            var drivingNow = data.scenePrompt && data.scenePrompt.scene ? String(data.scenePrompt.presetId || '') : ''
            var livePrompt = drivingNow || String(appliedPreset || '')
            if (boundPrompt && drivingNow === boundPrompt) pushBind('scenes.preview.bind.promptSame', { name: boundPrompt })
            else if (boundPrompt) pushBind('scenes.preview.bind.prompt', { name: boundPrompt })
            else if (livePrompt) pushBind('scenes.preview.bind.promptKeep', { name: livePrompt })
            else pushBind('scenes.preview.bind.promptKeepNone')
            // 快捷提示词：改动行与"保持现状"行合到同一行族（它们说的是同一个域），只是措辞不同。
            var qOn = qp.on || []
            var qOff = qp.off || []
            if (qOn.length) { changed += 1; pushBind('scenes.preview.bind.quickOn', { count: qOn.length, names: previewNames(qOn) }) }
            if (qOff.length) { changed += 1; pushBind('scenes.preview.bind.quickOff', { count: qOff.length, names: previewNames(qOff) }) }
            if (!qOn.length && !qOff.length) {
              // 档案没定义这一段 = 这一域进都不进；定义了才分"空表"与"勾了几条"。
              if (!Array.isArray(arc.quickPrompts)) pushBind('scenes.preview.bind.quickKeep')
              else if (arc.quickPrompts.length) pushBind('scenes.preview.bind.quickKeepList', { count: arc.quickPrompts.length, names: previewNames(arc.quickPrompts.map(String)) })
              else pushBind('scenes.preview.bind.quickKeepEmpty')
            }
            // 模型工具表：方案已经不存在时（hiddenCount 为 null）说"这次不切换"，不报一个看不懂的数字。
            if (plan.toolPreset) {
              changed += 1
              pushBind(plan.toolPreset.hiddenCount === null ? 'scenes.preview.bind.toolMissing' : 'scenes.preview.bind.tool', { name: plan.toolPreset.name, count: plan.toolPreset.hiddenCount })
            } else pushBind('scenes.preview.bind.toolKeep')
            // ── ② 会改什么 ─────────────────────────────────────────────────────────────
            var rest = []
            pushRow(rest, 'scenes.preview.row.serversOn', mcp.serversOn)
            pushRow(rest, 'scenes.preview.row.serversOff', mcp.serversOff)
            pushRow(rest, 'scenes.preview.row.toolsOn', mcp.toolsOn)
            pushRow(rest, 'scenes.preview.row.toolsOff', mcp.toolsOff)
            pushRow(rest, 'scenes.preview.row.skillsOn', sk.on, true)
            pushRow(rest, 'scenes.preview.row.skillsOff', sk.off, true)
            pushRow(rest, 'scenes.preview.row.personasOn', sub.on)
            pushRow(rest, 'scenes.preview.row.personasOff', sub.off)
            if (mcp.notes) {
              changed += 1
              rest.push(React.createElement('p', { key: 'notes', className: 'dsm-help' }, t('scenes.preview.row.notes', { count: mcp.notes })))
            }
            // ── ③ 进入后是什么 ─────────────────────────────────────────────────────────
            // 「进入后启用 N 台 MCP 服务器」：**结果**口径，与上面四行的"会改什么"互补 ——
            // 上面全空时这一段就整段消失，用户读起来像缺了信息（2026-09-23 裁定）。
            // 但上面**已经有**服务器改动行时这一行必须收起来：同一台服务器会在相邻两行里
            // 各说一遍（「启用 1 台 MCP 服务器：github」紧跟「启用 1 台 MCP：github」）。
            var enterServers = (plan.enter && plan.enter.servers) || []
            var serverChanged = (mcp.serversOn || []).length + (mcp.serversOff || []).length
            if (enterServers.length && plan.noChange !== true && !serverChanged) {
              rest.push(React.createElement('p', { key: 'enter-servers', className: 'dsm-help' }, t('scenes.preview.enter.servers', { count: enterServers.length, names: previewNames(enterServers) })))
            }
            // 「进入后启用 N 个子智能体」：与服务器那一行同一条口径（结果口径 + 上面有改动行时
            // 收起来）。数据在客户端算：档案的 `subagents` 段不在 `plan.enter` 里，但
            // `data.archives[场景名]` 本来就有，和快捷提示词那一行同源。
            // 用户 2026-10-12：「子智能体遗漏了」—— 卡片此前只有 MCP 服务器 / 技能 / 记忆三行，
            // 少说一个域就等于让用户自己去猜"我的人设会不会被关掉"。
            var personaChanged = (sub.on || []).length + (sub.off || []).length
            if (!personaChanged && plan.noChange !== true && Array.isArray(arc.subagents)) {
              if (arc.subagents.length) {
                rest.push(React.createElement('p', { key: 'enter-personas', className: 'dsm-help' }, t('scenes.preview.enter.personas', {
                  count: arc.subagents.length, names: previewNames(arc.subagents.map(String)),
                })))
              } else rest.push(React.createElement('p', { key: 'enter-personas-none', className: 'dsm-help' }, t('scenes.preview.enter.personasNone')))
            }
            // 「进入后启用 N 条记忆」：同上，结果口径（含公共基线与全局，它们也在范围里）。
            // 此前这里还有一行"记忆注入范围收窄到「X」（公共基线与全局不受影响）"—— 用户
            // 2026-09-23 裁定删掉：下面这句把"有几条、是哪些"说全了，那一行只是把同一件事
            // 换个说法再说一遍。
            if (plan.target && plan.noChange !== true) {
              var memScope = memoriesInScopeAfterEnter(plan.target)
              if (memScope.length) {
                rest.push(React.createElement('p', { key: 'enter-memories', className: 'dsm-help' }, t('scenes.preview.enter.memories', {
                  count: memScope.length,
                  names: previewNames(memScope.map(function (r) { return String(r.name || r.id) })),
                })))
              }
            }
            if (plan.truncated) rest.push(React.createElement('p', { key: 'more', className: 'dsm-help' }, t('scenes.preview.truncated')))
            if ((plan.stale || []).length) rest.push(React.createElement('p', { key: 'stale', className: 'dsm-help' }, t('scenes.preview.stale', { count: plan.stale.length, items: previewNames(plan.stale) })))
            if (!changed && !rest.length && !out.length) rest.push(React.createElement('p', { key: 'none', className: 'dsm-help' }, t('scenes.preview.nochange')))
            return out.concat(bind, rest)
          }
          // 「进入某个场景」= 应用它的档案 + 启用它（单选），于是它的记忆与绑定的提示词
          // 一起生效——用户裁定：「进入其中一个场景，提示词就启动成场景的设置的」。
          function enterMode(name) {
            setBusy(true)
            apiCall('scene-mode-set', { scene: name }).then(function (res) {
              if (!res || !res.ok) { setBusy(false); setResult({ ok: false, text: translateError(t, res) }); return }
              apiCall('rules-set-active', { scenes: [name] }).then(function (act) {
                setBusy(false)
                var staleNote = res.stale && res.stale.length ? ' · ' + t('memory.archive.stale', { items: res.stale.join('、') }) : ''
                // 如实报「上层切了几台服务器 / 几个来源」——否则用户不知道勾选到底生效没有。
                var switchNote = res.switched && (res.switched.mcpServers || res.switched.skillSources)
                  ? ' · ' + t('memory.result.modeSwitched', { mcp: res.switched.mcpServers, skills: res.switched.skillSources })
                  : ''
                if (act && act.ok) setResult({ ok: true, text: t('memory.result.modeSet', { name: name }) + switchNote + staleNote })
                else setResult({ ok: false, text: t('memory.result.modeSet', { name: name }) + switchNote + staleNote + ' · ' + translateError(t, act) })
                refresh(true)
                syncScopeBar()
              }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }); refresh(true) })
            }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }
          // 场景写成功之后重拉一次作用域条：改档案 / 改绑工具表 / 删场景 / 全局进出模式都会
          // 改"本会话此刻生效什么"，而顶部条与各页的投影读的正是那一份（0.21.2 复核）。
          function syncScopeBar() {
            try { refreshScope() } catch (e) { /* 面板未挂载 = 一次白读，忽略 */ }
          }
          /**
           * 退出模式（P6）：与开关**同一条路径** —— 恢复档案 + 取消场景启用，两者一起写。
           * 顶部横幅的「退出模式」按钮和卡片开关点它，效果完全一致（用户裁定：「是真的退出了」）。
           */
          function exitMode() {
            setBusy(true)
            apiCall('scene-mode-set', { scene: null }).then(function (res) {
              if (!res || !res.ok) { setBusy(false); setResult({ ok: false, text: translateError(t, res) }); return }
              // 档案已恢复 → 同步取消场景启用，保证 mode.scene 与 active 恒等。
              apiCall('rules-set-active', { scenes: [] }).then(function (act) {
                setBusy(false)
                if (act && act.ok) setResult({ ok: true, text: t('memory.result.modeExited') })
                else setResult({ ok: false, text: t('memory.result.modeExited') + ' · ' + translateError(t, act) })
                refresh(true)
                syncScopeBar()
              }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }); refresh(true) })
            }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }
          /**
           * 退出场景模式（本会话，0.21.2）：回到本对话**创建时**的样子 —— 用户裁定
           * 「不要退回到全局，因为全局是会变的」。服务端把下层换成基线快照（`detached`），
           * 场景模式期间拨过的开关一起清掉。
           */
          function exitSessionMode() {
            if (busy) return
            if (scopeState.locked === true) { setResult({ ok: false, text: scopeT('scope.lock.blockedSession') }); return }
            setBusy(true)
            scopeWriteScene(null, function () { return { ok: true } }).then(function (res) {
              setBusy(false)
              if (res && res.ok === false) { setResult({ ok: false, text: translateError(t, res) }); return }
              setResult({ ok: true, text: scopeT('scope.scene.exitMode') })
              refresh(true)
            }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }
          /**
           * 页头「全部关闭」：把所有仍在场景里的会话 / 工作区退出场景，回到各自进入前的样子。
           * 只在真有临时运行时出现 —— 全局层那条「退出模式」只退当前运行态，管不到别的对话。
           */
          function stopAllScenes() {
            var count = scopeSceneLeaseCount()
            if (!count) return
            setBusy(true); setResult(null)
            apiCall('scope-stop-now', { domain: 'scene' }).then(function (res) {
              setBusy(false)
              if (res && res.ok === false) { setResult({ ok: false, text: translateError(t, res) }); return }
              setResult({ ok: true, text: t('scope.stopAll.done', { count: Number((res && res.cleared) || count) }) })
              // 本地清零：页头按钮立刻消失，不重拉整层（会重排列表）。
              scopeForgetSceneLeases()
            }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }
          /** 单张场景卡的「全部关闭」：只退出进入过这一场的对话 / 工作区。 */
          function stopOneScene(name) {
            setBusy(true); setResult(null)
            apiCall('scope-stop-now', { domain: 'scene', key: name }).then(function (res) {
              setBusy(false)
              if (res && res.ok === false) { setResult({ ok: false, text: translateError(t, res) }); return }
              setResult({ ok: true, text: t('scope.unifiedClose.sceneDone', { name: name }) })
              scopeForgetSceneLeases(name)
            }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }
          /**
           * 放掉**一个**对话的场景进入：让那个对话退出这个场景（其余对话照旧）。
           *
           * 写的是会话层的 scene = null（退出场景模式，回到它进入前的样子）—— 不是全局：
           * 全局正在用的那个场景不受影响。
           */
          function exitSceneLease(d) {
            var id = String((d && d.id) || '')
            var name = String((d && d.title) || id)
            if (id === '') return
            // 徽章自带的 busy 只在它自己发请求时置位（`onRelease` 是立即返回的）——
            // 双击同一行会叠出两次 `scope-set`，第二次还会把已成功的提示再报一遍。
            if (sceneReleaseBusy.current !== null) return
            sceneReleaseBusy.current = id
            apiCall('scope-set', { sessionId: id, domain: 'scene', value: null }).then(function (res) {
              sceneReleaseBusy.current = null
              if (res && res.ok === false) {
                showPluginToast(t('scope.lease.releaseFailed', { title: name, error: translateError(t, res) || t('scope.lease.unknownError') }), 'err')
                return
              }
              showPluginToast(t('scope.lease.released', { title: name }), 'ok')
              // 全局快照有 150ms 的短 TTL：立刻重拉可能还是写前那一份。
              setTimeout(function () { refreshScope({ silent: true }) }, 400)
            }).catch(function (e) {
              sceneReleaseBusy.current = null
              showPluginToast(t('scope.lease.releaseFailed', { title: name, error: errMsg(e) || t('scope.lease.unknownError') }), 'err')
            })
          }
          /**
           * 场景行的租约徽章：几个对话 / 工作区在用这个场景（进入过）。
           *
           * 与其它域同一颗徽章（用户 2026-11-05：「场景缺少临时运行」）：浮窗里逐行列出是
           * 哪几个，那颗「×」让其中一个退出这个场景。
           */
          function sceneLeaseTag(name) {
            // 全局粒度下会话层整层不读（`scope-set` 也直接拒写）—— 这里的「谁在临时运行」
            // 既不生效、那颗「×」也只会报错，整颗徽章都不该出现。
            if (scopeIsSession() || scopeIsGlobalMode()) return null
            var count = scopeSceneLeaseCount(name)
            if (!(count > 0)) return null
            return React.createElement(LeaseTagBadge, {
              key: 'lease',
              t: t,
              count: count,
              runtime: true,
              domain: 'scene',
              details: scopeSceneLeaseDetails(name),
              onRelease: exitSceneLease,
            })
          }
          /** 锁 / 解锁本会话的覆盖（0.21.2，决策 12）：只冻结这一层，与场景锁互不干扰。 */
          function toggleSessionLock() {
            if (busy) return
            setBusy(true)
            scopeSetLocked(scopeState.locked !== true).then(function (res) {
              setBusy(false)
              if (res && res.ok === false) { setResult({ ok: false, text: translateError(t, res) }); return }
              setResult({ ok: true, text: scopeState.locked === true ? scopeT('scope.lock.unlocked') : scopeT('scope.lock.locked') })
              refresh(true)
            }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }
          var modeScene = data.mode && data.mode.scene
          // 会话层（0.21.2）：本会话**生效**的场景（进入的 → 退出后的基线 → 全局的）。
          // 与 `modeScene` 分开：后者是运行时，会话层只改本对话看到什么、不碰运行时。
          var sessionLayer = scopeIsSession()
          var sessionScene = sessionLayer ? (data.activeScene || null) : null
          // 「进入」与「已退出」是两种不同的会话状态：进入 = 场景层（按档案实时算）；
          // 已退出 = 基线层（会话创建时的快照）。都没设 = 跟随全局。
          var sessionEntered = sessionLayer && typeof scopeState.overrides.scene === 'string'
          var sessionDetached = sessionLayer && scopeState.detached === true
          // 遗留检测 + 预设场景过滤 + 三格统计 + 「启用的排前面」：一次算完。这四步只跟
          // `data.scenes` / `data.archives` 有关，弹窗、提示条、忙碌标记之类的状态变化不再重跑。
          // 卡片 key 仍来自场景名，未动。
          var sceneView = React.useMemo(function () {
            // 历史「全部启用」遗留检测：单选模型下同时启用多个场景是歧义状态（见下方收敛条）。
            var legacy = (data.scenes || []).filter(function (s) { return s.active === true && !s.shared && !s.global })
            /**
             * 场景页只列**可切换的预设场景**：保留场景 `global`（「全局」）不在这里出现。
             *
             * 用户裁定：「全局记忆都不用设置场景就能注入上下文，如果我需要设置 skills、mcp，我直接去具体页
             * 设置就好了，所以说场景不需要展示全局，不需要设置全局，只有有特定需求才需要设置专门的场景。」
             * —— 全局不是预设而是恒定基线，列成卡片只会让人以为它可启停/可切换；它的记忆在「记忆」页照常
             * 管理，档案弹窗「记忆」段与各种场景选择器也照常保留全局（否则全局记忆在界面上就没有落点了）。
             * 过滤只做在这一页：宿主回传的 `scenes` 仍含全局，记忆页与选择器都依赖它。
             */
            // 空的 `_shared`（「常开」）同样不列：它恒常注入、没有开关、也不能删，
            // 一条记忆都没有时这张卡什么都做不了，只会让人以为系统自己造了个常驻场景。
            // 有内容的照常列 —— 老用户的公共基线不能因此消失。
            var presets = (data.scenes || []).filter(function (s) {
              return s.global !== true && !(s.shared === true && !s.count)
            })
            // 与 MCP / 技能页同构的三格统计（页面之间「头顶长什么样」保持一致）——同样只数可见的预设场景。
            // 2026-10-12 改成比例口径（用户：「其他几个也重新设计，显示的内容一定要有用」）：
            // 「2 个场景 / 0 个已启用 / 1 个有档案」三个孤立数字答不了"几个正开着、几个上着锁"，
            // 统一给成 `x/总` 之后每一格都自带分母。locked 是新加的 —— 锁定是这一页最需要
            // 一眼看到的状态（锁定期间整个管理域冻结）。
            var stats = {
              total: presets.length,
              // 会话层按本对话生效的场景算（进入的 / 退出后基线里的 / 跟随全局的）；照抄全局值会让
              // 页头数字与本层卡片上的勾对不上。
              active: scopeIsSession()
                ? presets.filter(function (s) { return s.name === data.activeScene; }).length
                : presets.filter(function (s) { return s.active === true; }).length,
              archives: presets.filter(function (s) { return !!data.archives[s.name] }).length,
              locked: presets.filter(function (s) { return s.locked === true }).length,
            }
            /**
             * 搜索只过滤列表，不动三格统计 —— 与子智能体页同口径：统计答"这台机器上有几个"，
             * 列表答"当前筛选下看得见几个"。匹配范围 = 卡片上真会显示的四样：目录名、显示名、
             * 一行描述、绑定的提示词预设 id（`_shared` / `global` 这些保留名不在卡片上，不匹配）。
             */
            var visible = presets.filter(function (s) {
              return matchByText([s.name, sceneLabel(t, data.scenes, s.name), sceneTileDesc(s), s.prompt], dq)
            })
            return {
              legacyAllScenes: legacy,
              presetScenes: presets,
              sceneStats: stats,
              visibleScenes: visible,
              orderedScenes: rankedFirst(sceneRank, function (scene) { return scene.name }, visible, function (scene) { return scene.active === true; }),
            }
          }, [data.scenes, data.archives, data.activeScene, dq, scopeState])
          var legacyAllScenes = sceneView.legacyAllScenes
          var presetScenes = sceneView.presetScenes
          var sceneStats = sceneView.sceneStats
          var orderedScenes = sceneView.orderedScenes
          var visibleScenes = sceneView.visibleScenes
          /**
           * 档案里已配的东西，一行摘要（没绑的域不出现）。
           *
           * 它只出现在页首的「当前模式」条上：卡片上不再挂任何数量——那正是「卡片又乱又挤」
           * 的来源。全页只有这一处回答「当前生效的配置是什么」。
           */
          function archiveSummary(archive, scene) {
            var parts = []
            if (archive) {
              if (archive.mcp) parts.push(t('scenes.profile.mcp', { count: Object.keys(archive.mcp).length }))
              if (Array.isArray(archive.skills)) parts.push(t('scenes.profile.skills', { count: archive.skills.length }))
              if (Array.isArray(archive.subagents)) parts.push(t('scenes.profile.subagents', { count: archive.subagents.length }))
              // 快捷提示词绑了才报（没绑 = 这一域不碰）。**空表也要报** —— 它说的是"进入后全部停用"，
              // 与"没绑"是两件事，漏掉就等于把用户的一个真实选择显示成没有这个选择。
              if (Array.isArray(archive.quickPrompts)) parts.push(t('scenes.profile.quickPrompts', { count: archive.quickPrompts.length }))
            }
            // 记忆：**不在档案里**（P5 起开关就是 `rules[*].enabled` 单一真相源），所以数量得从
            // 当前场景的记忆清单里现算（用户 2026-10-12：「启动场景缺少记忆数量的显示」——
            // 进入场景后注入的正是这几条，它比档案里任何一段都更该出现在这条横幅上）。
            // 报「生效/总数」而不是单个数字：这个场景有 5 条但只开了 2 条，才是用户要看的那件事
            // （与记忆页统计同一口径）。一条都没有的场景不出现这一段。
            var sceneRules = (data.rules || []).filter(function (r) { return r.group === scene })
            if (sceneRules.length > 0) {
              var on = sceneRules.filter(function (r) { return r.enabled !== false }).length
              parts.push(t('scenes.profile.memories', { count: on + '/' + sceneRules.length }))
            }
            return parts.join(' · ')
          }
          // 当前模式场景被锁 → 「退出模式」按钮与开关一起禁用（服务端守卫兜底）。
          // `modeSceneObj` 是那个场景的记录本身：横幅里那颗「锁定」要拿它去调 toggleSceneLock。
          var modeSceneObj = modeScene ? (data.scenes || []).filter(function (s) { return s.name === modeScene })[0] : null
          var modeSceneLocked = !!(modeSceneObj && modeSceneObj.locked === true)
          var modeSummary = modeScene ? archiveSummary(data.archives[modeScene], modeScene) : ''
          return React.createElement('section', { className: 'dsm-section' },
            // 页头一行化：新建场景 · 开启提醒 · 回收站；统计内联。
            React.createElement(PageHead, {
              key: 'head',
              title: t('scenes.title'),
              desc: t('scenes.desc'),
              stats: [
                [sceneStats.active + '/' + sceneStats.total, t('scenes.stat.total')],
                [sceneStats.archives + '/' + sceneStats.total, t('scenes.stat.archives')],
                [sceneStats.locked + '/' + sceneStats.total, t('scenes.stat.locked')],
              ],
              actions: [
                React.createElement('button', { key: 'new', type: 'button', className: 'dsm-btn', disabled: busy, onClick: openCreateScene }, t('memory.btn.newScene')),
                React.createElement('button', { key: 'linkage', type: 'button', className: 'dsm-btn dsm-btn-secondary', onClick: function () { setModal({ type: 'linkage' }) } }, t('linkage.open')),
                React.createElement('button', {
                  key: 'preview', type: 'button', className: 'dsm-btn dsm-btn-secondary', title: t('scenes.preview.toggle.title'),
                  onClick: function () { saveEnterPreview(!enterPreview) },
                }, enterPreview ? t('scenes.preview.toggle.off') : t('scenes.preview.toggle.on')),
                React.createElement('button', { key: 'trash', type: 'button', className: 'dsm-btn dsm-btn-secondary', onClick: function () { setTrash(true) } }, t('trash.btn.open')),
                scopeSceneLeaseCount() > 0 ? React.createElement('button', { key: 'stopall', type: 'button', className: 'dsm-btn dsm-btn-danger-outline', disabled: busy || sceneStats.locked > 0, onClick: stopAllScenes }, t('scope.stopAll')) : null,
              ],
            }),
            // 列表工具条（REDESIGN §3.3，切片四）：搜索住 children；场景页没有批量动作与筛选下拉。
            React.createElement(Toolbar, { key: 'filters' },
              React.createElement('input', {
                className: 'dsm-control dsm-search', value: query, 'aria-label': t('search'),
                placeholder: t('scenes.search.placeholder'),
                onChange: function (e) { setQuery(e.target.value) },
              })),
            // 会话层（0.21.2）：本对话当前生效的场景 + 会话锁。**不显示**运行时的「退出模式」
            // / 场景锁 —— 那两个动作改的是全局，在本层点它们等于"以为在改本对话、实际改了全局"。
            // 本层自己的「退出模式」= 回到本对话创建时的样子（与全局层那颗同名不同义：
            // 全局那颗退到运行时快照，这一颗退到会话基线）。
            sessionLayer ? React.createElement('div', { key: 'scope-mode', className: 'dsm-mode-bar dsm-mode-bar-scoped' },
              React.createElement('span', { className: 'dsm-mode-dot' + (sessionEntered ? ' dsm-mode-dot-scoped' : '') }),
              React.createElement('div', { className: 'dsm-mode-main' },
                React.createElement('div', { className: 'dsm-mode-title' },
                  sessionEntered
                    ? scopeT('scenes.mode.session', { name: sceneLabel(t, data.scenes, sessionScene) || sessionScene }) + ' · ' + t('scope.mode.entered')
                    : sessionDetached
                      ? scopeT('scope.mode.detached')
                      : (sessionScene
                        ? scopeT('scenes.mode.session', { name: sceneLabel(t, data.scenes, sessionScene) || sessionScene }) + ' · ' + t('scope.mode.followGlobal')
                        : scopeT('scope.mode.noScene'))),
                React.createElement('div', { className: 'dsm-mode-sub' }, scopeT('scope.mode.note'))),
              React.createElement('span', { className: 'dsm-mode-acts' },
                sessionEntered
                  ? React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy || scopeState.locked === true, title: scopeState.locked === true ? scopeT('scope.lock.blockedSession') : '', onClick: exitSessionMode }, t('scope.scene.exitMode.btn'))
                  : null,
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet dsm-btn-lock', disabled: busy, title: scopeIsWorkspace() ? t('scope.lock.hintWorkspace') : scopeT('scope.lock.hint'), onClick: toggleSessionLock }, scopeState.locked === true ? scopeT('scope.lock.unlock') : scopeT('scope.lock.lock')))) : null,
            // 全局层「当前模式条」：**只在真的进入了模式时才出现**。
            // 以前没有模式时也常驻一条「自由模式 + 一句解释」，用户反馈「这个是干什么的，感觉没什么用」——
            // 静态解释占一整条，而「没有条 = 没有模式」本来就不言自明。现在它只承载有状态的信息：
            // 哪个场景是当前模式、它包含什么档案、怎么退出。
            !sessionLayer && modeScene ? React.createElement('div', { key: 'mode', className: 'dsm-mode-bar' },
              React.createElement('span', { className: 'dsm-mode-dot' }),
              React.createElement('div', { className: 'dsm-mode-main' },
                React.createElement('div', { className: 'dsm-mode-title' },
                  t('scenes.mode.active', { name: sceneLabel(t, data.scenes, modeScene) || modeScene })),
                React.createElement('div', { className: 'dsm-mode-sub' },
                  modeSummary ? t('scenes.mode.profile', { parts: modeSummary }) : t('scenes.mode.noProfile'))),
              // 「锁定」搬到这条横幅里、挨着「退出模式」（用户 2026-10-18：「锁定改成只有开启后
              // 才出现，而且出现在退出模式旁边」）：锁的是**当前正在用的这个场景**，卡片上每张
              // 都挂一颗、再按 active 置灰，读起来像"这张卡有锁功能但用不了"。只有进入之后才有
              // 锁定这回事，于是它只在这条横幅里出现。
              React.createElement('span', { className: 'dsm-mode-acts' },
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet dsm-btn-lock', disabled: busy, title: t('scenes.lock.hint'), onClick: function () { toggleSceneLock(modeSceneObj) } }, modeSceneLocked ? t('scenes.lock.unlock') : t('scenes.lock.lock')),
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy || modeSceneLocked, title: modeSceneLocked ? t('scenes.lock.blockedExit') : '', onClick: exitMode }, t('memory.mode.exit')))) : null,
            React.createElement(Notice, { key: 'notice', kind: result && result.ok ? 'ok' : 'err', text: result && result.text }),
            React.createElement(UndoBar, { key: 'undo', undo: undo, busy: busy, t: t, onUndo: undoMemories, onClose: dismissUndo }),
            // 历史「全部启用」（active=null）遗留：单选模型下多名场景同时在场是歧义状态。
            // 不静默改写（那会改变注入范围），而是给一个显式收敛按钮，并说清点下去会发生什么。
            legacyAllScenes.length > 1 && !sessionLayer ? React.createElement('div', { key: 'legacyall', className: 'dsm-feedback dsm-warning' },
              React.createElement('span', null, t('scenes.legacyAll', { count: legacyAllScenes.length })),
              React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy, onClick: function () { enterMode(legacyAllScenes[0].name) } }, t('scenes.legacyAll.fix'))) : null,
            // 改名 / 删除留下的悬空引用：这一条列表上看着还绑着，运行时按那个名字已经找不到了。
            // 只说"哪一条指向谁、那个谁不在了"，不代做修复 —— 猜着改名字比留着更危险。
            (function () {
              var doctor = data.doctor
              if (!doctor) return null
              var findings = doctor.findings || []
              if (!findings.length && !(doctor.skipped || []).length) return null
              var shown = findings.slice(0, 6)
              return React.createElement('div', { key: 'doctor', className: 'dsm-feedback dsm-warning' },
                React.createElement('div', { key: 'head' }, findings.length
                  ? t('scenes.doctor.title', { count: findings.length })
                  : t('scenes.doctor.noneButSkipped'), React.createElement('span', null, ' ' + t('scenes.doctor.hint'))),
                shown.map(function (row, i) {
                  return React.createElement('div', { key: 'd' + i, className: 'dsm-help' }, t('scenes.doctor.row', { where: row.where, name: row.name }))
                }),
                findings.length > shown.length ? React.createElement('div', { key: 'more', className: 'dsm-help' }, t('scenes.doctor.more', { count: findings.length - shown.length })) : null,
                (doctor.skipped || []).length ? React.createElement('div', { key: 'skip', className: 'dsm-help' }, t('scenes.doctor.skipped', { domains: doctor.skipped.join('、') })) : null)
            })(),
            // 隔离守卫（0.21.2）：索引被隔离 = **所有记忆写操作都被拒**，与悬空引用不同量级。
            // 单独一条横幅 + 一颗一键修复按钮。只在这条 finding 存在时渲染 —— 没有就是没有。
            (function () {
              var doc = data.doctor
              var q = doc && (doc.findings || []).filter(function (r) { return r.kind === 'quarantine' })[0]
              if (!q) return null
              return React.createElement('div', { key: 'quarantine', className: 'dsm-feedback dsm-warning' },
                React.createElement('div', { key: 'head' }, t('scenes.quarantine.title')),
                React.createElement('div', { key: 'row', className: 'dsm-help' }, t('scenes.quarantine.row', { name: q.name })),
                React.createElement('div', { key: 'hint', className: 'dsm-help' }, t('scenes.quarantine.hint')),
                React.createElement('button', {
                  type: 'button', key: 'fix', className: 'dsm-btn dsm-btn-secondary', disabled: busy,
                  onClick: function () {
                    if (busy) return
                    setBusy(true)
                    apiCall('memories-index-repair', {}).then(function (res) {
                      setBusy(false)
                      if (res && res.ok) { setResult({ ok: true, text: t('scenes.quarantine.fixed', { scenes: res.scenes || 0, rules: res.rules || 0 }) }); refresh() }
                      else setResult({ ok: false, text: translateError(t, res) })
                    }).catch(function (e) { setBusy(false); setResult({ ok: false, text: errMsg(e) }) })
                  },
                }, t('scenes.quarantine.fix')))
            })(),
            data.error ? React.createElement(Notice, { key: 'gerr', kind: 'err', text: String(data.error) }) : null,
            // 列表四态（REDESIGN §12.2，切片四）：加载 / 失败（EmptyState + 重试）/ 空 /
            // 无结果（+ 清除筛选）/ 有数据（场景卡片网格 —— 场景是「档案」不是列表行，保持卡片）。
            data.loading && !presetScenes.length ? React.createElement(ListStates, { key: 'loading', t: t, state: 'loading' })
              : data.error && !presetScenes.length ? React.createElement(ListStates, { key: 'errstate', t: t, state: 'error', text: String(data.error), onRetry: function () { refresh() } })
                : !presetScenes.length ? React.createElement(ListStates, { key: 'empty', t: t, state: 'empty', text: t('scenes.empty') })
                  : !visibleScenes.length ? React.createElement(ListStates, { key: 'search', t: t, state: 'search', text: t('scenes.empty.search'), onClearFilter: function () { setQuery('') } })
                    : React.createElement('div', { key: 'scenes', className: 'dsm-scenes' }, orderedScenes.map(function (scene) {
                var name = scene.name
                var label = sceneLabel(t, data.scenes, name) || name
                // 全局已被上面的 presetScenes 过滤掉，这里只会遇到可切换的预设；
                // 历史保留场景 `_shared`（「常开」）仍然恒定注入，所以不给开关也不给删除。
                var locked = scene.shared === true
                var sceneLocked = scene.locked === true
                // 档案里有任何一段才值得「切入此模式」——空档案切进去等于什么都没变。
                var desc = sceneTileDesc(scene)
                // 单选：别的场景已启用时，这个开关置灰（点也没用，服务端只接受一个）。
                var blockedByOther = scene.active !== true && scene.selectable === false
                // 绑定的提示词预设：生效中 / 已启用但预设不见了 / 绑了但没启用，三种如实分开。
                var boundPrompt = scene.prompt || ''
                var promptLive = !!(boundPrompt && data.scenePrompt && data.scenePrompt.scene === name)
                var promptMissing = promptLive && data.scenePrompt.missing === true
                // 生效中但 AGENTS.md 里不是它（被手动改过？）——「显示必须等于实际注入」，
                // 不一致就如实标出来，别让用户以为文件里就是它。
                var promptMismatch = promptLive && !promptMissing && data.scenePrompt.duplicate !== true
                // 会话作用域（0.21.2）：**来源标记打在卡片边框上**（用户 2026-10-19 裁定，
                // 颜色统一为绿 —— 停在某一层时看到的绿框说的就是"这一层在用它"）。
                // ⚠️ 判据是**覆盖表里有没有这一条**（进入过），不是「本层生效场景是不是它」：
                // 后者在没进入时等于全局那个场景，会话层一打开就会把全局场景也标成"本会话
                // 进入"—— 而这个标记说的是"这一格与本对话以外不一样"。
                var sceneOver = scopeIsSession() ? scopeState.overrides.scene : undefined
                var enteredHere = typeof sceneOver === 'string' && sceneOver === name
                // 绿框 / 「当前」标签跟着**正在看的那一层**走：会话层 = 本对话生效的场景
                // （进入的 / 退出后基线里的 / 跟随全局的），全局层 = 运行时那个。
                var tileCurrent = scopeIsSession() ? (data.activeScene || null) : modeScene
                var tileClass = 'dsm-scene-tile'
                  + (tileCurrent === name ? ' dsm-scene-tile-mode' : '')
                  + (enteredHere ? ' dsm-scene-tile-scoped' : '')
                return React.createElement('article', { key: 's:' + name, className: tileClass },
                  // 左列：名字 + 描述（两行）。右侧控件是另一格，二者按卡片中线对齐。
                  React.createElement('div', { className: 'dsm-scene-tile-main' },
                    React.createElement('div', { className: 'dsm-scene-tile-head' },
                      React.createElement('span', { className: 'dsm-scene-tile-name', title: label }, label),
                      // 显示名与磁盘目录名不同时才标出真名，方便对文件核对。
                      name === label ? null : React.createElement('span', { className: 'dsm-scene-tile-key' }, name),
                      locked ? React.createElement('span', { className: 'dsm-tag dsm-tag-on' }, t('memory.scene.shared')) : null,
                      tileCurrent === name ? React.createElement('span', { className: 'dsm-tag dsm-tag-on' }, t('memory.mode.current')) : null,
                      sceneLocked ? React.createElement('span', { className: 'dsm-tag dsm-tag-on' }, t('scenes.lock.tag')) : null,
                      !locked && scene.active === false ? React.createElement('span', { className: 'dsm-tag' }, t('memory.scene.off')) : null,
                      // 「提示词生效中：X」「提示词：X」两枚标签已删（用户 2026-10-18）：绑定关系在
                      // 编辑器里一眼可改，挂在卡片上只是每行多一枚药丸。只留**出问题时**的两枚
                      //（预设不见了 / 文件里不是它）—— 那才是需要人动手的信号。
                      promptMissing ? React.createElement('span', { className: 'dsm-tag dsm-tag-off', title: t('scenes.prompt.tag.hint') }, t('scenes.prompt.missing', { id: boundPrompt })) : null,
                      promptMismatch ? React.createElement('span', { className: 'dsm-tag dsm-tag-off', title: t('scenes.prompt.mismatch.hint', { id: boundPrompt }) }, t('agm.file.mismatch')) : null,
                      // 「临时运行 · N 个对话」：有几个对话 / 工作区进入了这一场（用户 2026-11-05：
                      // 场景此前不挂这颗，别的域都挂 —— 同一件事两种长相）。
                      sceneLeaseTag(name)),
                    // 描述固定第二行（用户 2026-10-18：「场景页的备注在设置页没显示，应该显示在第二行」）：
                    // 在编辑器里填的描述就是这一句，它不在卡头那一行跟名字抢宽度。没有描述也渲染，
                    // 保持每张卡同样两行高，行与行之间对得齐。
                    React.createElement('div', { className: 'dsm-scene-tile-desc', title: desc || '' }, desc || t('scenes.noDesc'))),
                  // 右列：开关 + ⋯（用户 2026-10-18：「switch 按键和三个点按键没有上下居中」）。
                  // 「锁定」已搬进当前模式横幅，卡片上不再出现 —— 锁的是"正在用的那个场景"。
                  // 编辑 / 删除收进行尾一颗 ⋯：卡片底下那条只有两颗按钮的空 band 白占一截高度。
                  // 锁定态「编辑」照旧置灰（改档案是写盘动作，与记忆 / 子智能体那两页的
                  // "只读能看"不同，场景编辑器一打开就是那张要保存的表）。
                  React.createElement('div', { className: 'dsm-scene-tile-side' },
                    locked ? null : (function () {
                      // 会话作用域（0.21.2）：这一格的值来自 `scopeScene`（本层生效值）；
                      // 本对话进入过它时卡片上另画来源边框（见 10-css.js 的视觉口径）。
                      // 会话层下**没有**「被别的场景挡住」这件事 —— 本对话的场景不占全局名额。
                      // 开关交互与全局层同构：点生效中的那个 = 退出场景模式（回到创建时的
                      // 样子）；点别的 = 进入它。
                      var flag = scopeScene(data.activeScene)
                      var onHere = scopeIsSession() ? flag.value === name : scene.active === true
                      var blockedHere = scopeIsSession() ? false : blockedByOther
                      var enteredNow = scopeIsSession() && typeof scopeState.overrides.scene === 'string' && scopeState.overrides.scene === name
                      var sessionLocked = scopeIsSession() && scopeState.locked === true
                      var switchTitle = blockedHere
                        ? t('scenes.enable.blocked', { name: sceneLabel(t, data.scenes, data.activeScene) || data.activeScene || '' })
                        : (scopeIsSession() && onHere
                          ? scopeT('scope.scene.exitHint')
                          : (!scopeIsSession() && sceneLocked && scene.active === true ? t('scenes.lock.blockedExit') : ''))
                      return React.createElement('span', {
                        className: 'dsm-scene-tile-switch',
                        title: switchTitle,
                      }, React.createElement(Switch, { on: onHere, scoped: enteredNow, disabled: busy || blockedHere || sessionLocked || (!scopeIsSession() && sceneLocked && scene.active === true), label: t('memory.scene.enable') + ' ' + name, onClick: function () { toggleScene(scene) } }))
                    })(),
                    React.createElement(RowMenu, {
                      key: 'menu',
                      label: t('row.menu', { name: label }),
                      items: [
                        { key: 'edit', label: t('scenes.row.edit'), disabled: busy || sceneLocked, title: sceneLocked ? t('scenes.lock.blockedEdit') : undefined, onClick: function () { openEditor(scene) } },
                      ].concat(locked ? [] : [
                        { key: 'delete', label: t('scenes.row.delete'), danger: true, disabled: busy || sceneLocked, title: sceneLocked ? t('scenes.lock.blockedEdit') : undefined, onClick: function () { setModal({ type: 'scene-delete', name: name }) } },
                      ]).concat(
                        // 「全部关闭」放在最后（删除下面）：它是停机动作（用户 2026-11-06）。
                        scopeIsSession() || scopeSceneLeaseCount(name) <= 0 ? [] : [{ key: 'stop', label: t('scope.unifiedClose'), danger: true, disabled: busy || sceneStats.locked > 0, title: sceneStats.locked > 0 ? t('scenes.lock.blockedEdit') : undefined, onClick: function () { setModal({ type: 'scene-stop', name: name }) } }],
                      ),
                    })))
              })),
            modal && modal.type === 'linkage' ? React.createElement(LinkageModal, { key: 'linkage', onClose: function () { setModal(null) } }) : null,
            modal && modal.type === 'scene-delete' ? React.createElement(Modal, { key: 'sdel', className: 'dsm-modal-sm', title: t('memory.deleteScene.title'), closeLabel: t('btn.close'), onClose: function () { setModal(null) } },
              React.createElement('p', { className: 'dsm-help' }, t('memory.deleteScene.desc', { name: modal.name })),
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy, onClick: function () { setModal(null) } }, t('btn.cancel')),
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-danger', disabled: busy, onClick: function () { submitDeleteScene(modal.name) } }, t('memory.btn.deleteScene')))) : null,
            modal && modal.type === 'scene-stop' ? React.createElement(Modal, { key: 'sstop', className: 'dsm-modal-sm', title: t('scope.unifiedClose'), closeLabel: t('btn.close'), onClose: function () { setModal(null) } },
              React.createElement('p', { className: 'dsm-help' }, t('scope.unifiedClose.sceneDesc', { name: modal.name })),
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy, onClick: function () { setModal(null) } }, t('btn.cancel')),
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-danger', disabled: busy, onClick: function () { var name = modal.name; setModal(null); stopOneScene(name) } }, t('scope.unifiedClose')))) : null,
            // 「进入场景」的改动预览卡（askEnter）。预览拿不到时不拦进入这条路 ——
            // 这是一张说明卡，不是一道新门禁；把它做成前置条件就等于新增了"进不去场景"。
            //
            // 按钮（用户 2026-09-23 裁定）：**只有「确认进入」与「不再显示」**。原先那颗
            // 「先不进入」与右上角的「关闭」是同一个动作的两颗按钮，删掉那颗；「不再显示」
            // = 关掉卡片 + 以后不再弹（也不进入），想恢复用右上那颗「开启提醒」。
            preview ? React.createElement(Modal, { key: 'spreview', title: t('scenes.preview.title', { name: preview.name }), closeLabel: t('btn.close'), onClose: function () { setPreview(null) } },
              preview.loading ? React.createElement('p', { className: 'dsm-help' }, t('scenes.preview.loading'))
                : preview.error ? React.createElement('div', { className: 'dsm-feedback dsm-error', role: 'alert' }, t('scenes.preview.failed', { error: preview.error }))
                  : previewRows(preview.plan || { target: preview.name }),
              React.createElement('div', { className: 'dsm-modal-actions dsm-modal-actions-split' },
                React.createElement('button', {
                  type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy, title: t('scenes.preview.dismiss.title'),
                  onClick: function () { setPreview(null); saveEnterPreview(false) },
                }, t('scenes.preview.dismiss')),
                React.createElement('button', { type: 'button', className: 'dsm-btn', disabled: busy || preview.loading, onClick: confirmEnter }, t('scenes.preview.enter')))) : null,
            // 场景编辑器（新建 / 编辑 / 档案三弹窗融合，见 editorNode）。
            editorNode(),
            // 「新建记忆」弹窗（记忆集组头那颗「创建」）：同样排在编辑器之后 —— 它是编辑器里
            // 开出来的子弹窗，后渲染的盖在上面。
            memoryCreateNode(),
            // 「已存在同名记忆」小窗：叠在「新建记忆」弹窗之上（三个入口的层级从下往上依次是
            // 场景编辑器 → 新建记忆 → 同名确认）。取消 → 回到新建记忆弹窗改名字，正文与附件不动。
            memDupAsk ? React.createElement(DupNameDialog, {
              key: 'memdup', t: t, kind: t('dup.kind.memory'),
              name: memDupAsk.name, finalName: memDupAsk.finalName, action: 'create',
              busy: busy,
              onCancel: function () { setMemDupAsk(null) },
              onConfirm: function () { setMemDupAsk(null); stageMemoryDraft(memDupAsk.finalName) },
            }) : null,
            // 「已存在同名场景」小窗：叠在场景编辑器之上。取消 → 回到编辑器改名，档案四组不动。
            sceneDupAsk ? React.createElement(DupNameDialog, {
              key: 'scenedup', t: t, kind: t('dup.kind.scene'),
              name: sceneDupAsk.name, finalName: sceneDupAsk.finalName, action: 'create',
              busy: busy,
              onCancel: function () { setSceneDupAsk(null) },
              onConfirm: function () {
                setSceneDupAsk(null)
                if (sceneDupAsk.capture) captureScene(sceneDupAsk.finalName)
                else saveScene(sceneDupAsk.finalName, false)
              },
            }) : null,
            // 快捷提示词勾选弹窗（2026-10-12）：**排在编辑器之后**，两层遮罩同 z-index，
            // 后渲染的在上面 —— 它是编辑器里那颗按钮开出来的子弹窗。
            quickPick ? React.createElement(Modal, {
              key: 'qpick', list: true, className: 'dsm-modal-list dsm-quickpick',
              // 计数挂在标题旁边（与场景编辑器同一排法）：它是"这次勾了几条"的实时回执。
              title: React.createElement('span', { className: 'dsm-modal-title-row' },
                t('scenes.quickPick.title'),
                React.createElement('span', { className: 'dsm-seg-count' },
                  t('scenes.seg.checked', { checked: quickPick.draft.length, total: (quickOptions || []).length }))),
              closeLabel: t('btn.close'), onClose: function () { setQuickPick(null) },
            },
              React.createElement('p', { className: 'dsm-help' }, t('scenes.quickPick.hint')),
              (quickOptions || []).length
                ? React.createElement('div', { className: 'dsm-pick-list' }, (quickOptions || []).map(function (p) {
                    return pickRow({
                      key: p.id, name: p.id, desc: p.description || '',
                      checked: quickPick.draft.indexOf(p.id) >= 0,
                      onChange: function () { toggleQuickPick(p.id) },
                    })
                  }))
                : React.createElement('div', { className: 'dsm-pick-empty' }, t('scenes.field.quickPrompts.none')),
              React.createElement('div', { className: 'dsm-modal-actions' },
                segActions({
                  defined: true, busy: busy,
                  selectAllLabel: t('bulk.selectAll'), clearLabel: t('bulk.unselectAll'),
                  allChecked: (quickOptions || []).length > 0 && quickPick.draft.length === (quickOptions || []).length,
                  onAll: function () { setQuickPick({ draft: (quickOptions || []).map(function (p) { return p.id }) }) },
                  onClear: function () { setQuickPick({ draft: [] }) },
                }),
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy, onClick: function () { setQuickPick(null) } }, t('btn.cancel')),
                React.createElement('button', { type: 'button', className: 'dsm-btn', disabled: busy, onClick: applyQuickPick }, t('scenes.quickPick.confirm'))))
              : null,
            // 本页的回收站（42-shared-ui.js）：数据与写操作在组件内部，本页只管开关与写后刷新。
            trash ? React.createElement(TrashModal, {
              t: t,
              domain: 'scenes',
              onClose: function () { setTrash(false) },
              onReload: function () { refresh(true) },
            }) : null,
          )
        }
