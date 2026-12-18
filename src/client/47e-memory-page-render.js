// MemoryPage 续片：页头、预算、场景卡与整页渲染返回。
          // 页头那颗按钮要能一眼看出开没开、有几条待确认，省得每次都点进弹窗确认。
          var evoEff = (evo.status && evo.status.effective) || {}
          var evoGlobalOn = evoEff.learnGlobal === true
          var evoWorkspaceOn = evoEff.learnWorkspace === true
          var evoOn = evoGlobalOn || evoWorkspaceOn
          var evoPending = Number(evo.status && evo.status.auto && evo.status.auto.pending) || 0
          // 页头「记忆域预算」= 记忆域的已用 / 上限，唯一来源是服务端 `auto.injectBytes`
          // （`{ bytes, maxBytes, breakdown, degraded? }`）。`bytes` 是这一轮真正进上下文的
          // 记忆正文：全局 + 工作区 + 跟着场景消息走的场景记忆，三块共用一个总盘。界面别再
          // 按各层自己加，否则会把标题与收尾语重复记一遍。
          //
          // 缺字段（老版本 / 单测）或 `degraded` 非空时显示「未知 / 降级」：拿 0 顶会被读成
          // "记忆不占字节"，超限也不会转红，比留白更糟。
          var injectBytes = evo.status && evo.status.auto && evo.status.auto.injectBytes
          var hasInjectBytes = !!injectBytes && typeof injectBytes === 'object'
            && typeof injectBytes.bytes === 'number' && isFinite(injectBytes.bytes)
          var budgetDegradedText = injectBytes && typeof injectBytes.degraded === 'string' ? injectBytes.degraded : ''
          var budgetUnknown = !hasInjectBytes
          var budgetDegraded = hasInjectBytes && budgetDegradedText !== ''
          var evoBytes = hasInjectBytes ? Math.max(0, injectBytes.bytes) : 0
          var budgetMax = hasInjectBytes && typeof injectBytes.maxBytes === 'number' && isFinite(injectBytes.maxBytes)
            ? Math.max(0, injectBytes.maxBytes) : 0
          // 超限判据与显示用同一个数：两处各算一套时，会出现"红了但数字没超"。
          var budgetOver = !budgetUnknown && !budgetDegraded && budgetMax > 0 && evoBytes > budgetMax
          var budgetValue = budgetUnknown ? t('memory.budget.unknown')
            : budgetDegraded ? t('memory.budget.degraded')
              : t('memory.budget.bytes', { used: evoBytes, max: budgetMax })
          var evoConflicts = Number(evo.status && evo.status.auto && evo.status.auto.conflicts) || 0
          // 工作区自主记忆卡：所有工作区合成一张，卡内按名称分节。场景筛选选了具体场景时
          // 跟着隐藏 —— 自主记忆不绑场景，出现在"某场景里有什么"的答案里只会添乱。
          var evoCards = renderEvolutionCards()
          var cardBuckets = visibleBuckets
          // 页面顺序（用户定的四类记忆，从上到下）：
          //   全局记忆 → 自主记忆 → 工作区记忆 → 场景记忆（每场景一张）。
          // 全局自主记忆与工作区自主记忆都在上面那张自主卡里（见 renderEvolutionCards），
          // 不往全局卡里塞，也不再为了让"只命中自主记忆"的全局卡出现而强插 key ——
          // 那会把一张空的用户记忆卡拉出来。
          var sceneCards = cardBuckets.map(renderSceneCard)
          var wsCard = renderWorkspaceCard()
          var globalIndex = cardBuckets.indexOf('global')
          var head = globalIndex >= 0 ? sceneCards.slice(0, globalIndex + 1) : []
          var tail = globalIndex >= 0 ? sceneCards.slice(globalIndex + 1) : sceneCards
          var allCards = head
            .concat(evoCards)
            .concat(wsCard ? [wsCard] : [])
            .concat(tail)
          return React.createElement('section', { className: 'dsm-section' },
            // 页头一行化：新增 · 导入 · 导出 · 全部启用停用 · 自主记忆 · 回收站；统计内联。
            React.createElement(PageHead, {
              title: t('memory.title'),
              desc: t('memory.desc'),
              stats: [
                // 三格统一改成「标签 值/总」的比例口径（用户 2026-10-12：「改成记忆：1/4、
                // 场景：1/3、注入预算：*/131072 B」）：分母才是这一页真正要看的东西 ——
                // 「4 条记忆」答不了"有几条真在生效"，「3 个场景」也答不了"几个正开着"。
                // enabled / scenes 两个数服务端 rules-list 一直在给（stats.enabled / stats.scenes），
                // 之前只用了 total 与 scenes 两个字段，等于把答案丢了。
                [(stats.enabled || 0) + '/' + (stats.total || 0), t('memory.stat.total')],
                [(stats.scenes || 0) + '/' + (data.scenes || []).length, t('memory.stat.sceneCount')],
                // 注入预算本来就是"已用/上限"，与上面两格同形；超限整格转错误色。
                // 已用只取服务端的 `injectBytes.bytes`（记忆域），不叠加任何本地累加 ——
                // 见上面预算那段注释。取不到时值是「未知 / 降级」，不是 0。
                // 这格按内容取宽（dsm-head-stat-auto），不与另两格等分：它的文字最长
                // （「记忆域预算 262144/262144 B」），等分时先被截断（用户 2026-11-12）。
                [budgetValue,
                  budgetOver ? t('memory.budget.label') + ' · ' + t('memory.budget.over') : t('memory.budget.label'),
                  'dsm-head-stat-auto' + (budgetOver ? ' dsm-stat-over' : '')],
                // 冲突格**只在真有时才出现**：恒显示一个 0 的统计比不显示更糟 —— 用户会
                // 以为"没有冲突"，而实际上那个字段此前压根没被赋值过。
                ...(evoConflicts > 0
                  ? [[String(evoConflicts), t('memory.stat.conflicts'), 'dsm-stat-over']]
                  : []),
              ],
              badge: (!anyLocked && sceneName && sceneName !== 'global' && !scopeIsSession())
                ? React.createElement(HeadBadge, { label: t('scene.badge', { scene: sceneName }), title: t('scene.badge.title') })
                : null,
              actions: [
                React.createElement('button', { key: 'new', type: 'button', className: 'dsm-btn', disabled: busy || anyLocked, onClick: function () { openCreate(sceneFilter || '') } }, t('memory.btn.new')),
                React.createElement('button', { key: 'import', type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy || anyLocked, onClick: function () { setResult(null); setImportScene('global'); setModal({ type: 'import' }) } }, t('memory.import')),
                React.createElement('button', { key: 'export', type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy || !exportableRules.length, onClick: function () { setResult(null); setExportState({ busy: false, result: null }) } }, t('export.memories')),
                React.createElement('button', { key: 'bulk', type: 'button', className: 'dsm-btn dsm-btn-secondary dsm-btn-bulk', disabled: busy || scopeWriteLocked(anyLocked) || !bulkIds.length, onClick: function () { setMemories(bulkIds, !bulkAllOn, null) } }, bulkPair(bulkAllOn ? t('bulk.disableAll') : t('bulk.enableAll'), bulkAllOn ? t('bulk.enableAll') : t('bulk.disableAll'))),
                React.createElement('button', {
                  key: 'evo', type: 'button', className: 'dsm-btn dsm-btn-secondary' + (evoOn ? ' dsm-evo-head-on' : '') + (evoPending > 0 ? ' dsm-evo-head-pending' : ''),
                  // 有待确认时只换颜色、不再挂数字（用户 2026-11-11）：按钮上的角标会和
                  // 页头统计、卡片里的「待确认 N 条」重复，而条数本身在这里也不可点。
                  title: evoPending > 0 ? t('evo.pending.short', { count: evoPending }) : t('evo.title'),
                  onClick: function () { setResult(null); setEvoOpen(true) },
                }, t('evo.title')),
                React.createElement('button', { key: 'trash', type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy, onClick: openTrash }, t('memory.trash.open')),
                scopeLeaseKeys('memory').length > 0 ? React.createElement('button', { key: 'stopall', type: 'button', className: 'dsm-btn dsm-btn-danger-outline', disabled: busy || scopeWriteLocked(anyLocked), onClick: stopAllMemories }, t('scope.stopAll')) : null,
              ],
            }),
            anyLocked && !scopeIsSession() ? React.createElement('div', { className: 'dsm-feedback dsm-warning', role: 'status' }, t('lock.banner')) : null,
            // 自主记忆已从本页移走：页头一颗按钮 → 弹窗（见下方 evoOpen）。
            // 工具条（REDESIGN §3.3 + §6 备注，切片四换共享 Toolbar）：搜索 + 场景筛选住 children。
            // batch 槽已空 —— 批量键在页头，预算上移统计格；空槽不传，
            // 免得渲染出一个没有内容的 .dsm-toolbar-batch 把搜索框往里挤。
            React.createElement(Toolbar, { key: 'filters' },
              React.createElement('input', { className: 'dsm-control dsm-search', type: 'text', placeholder: t('memory.search.placeholder'), value: query, onChange: function (e) { setQuery(e.target.value) } }),
              React.createElement('div', { className: 'dsm-source-filter' },
                React.createElement(SourceSelect, { options: sceneOptions, value: sceneFilter, onChange: setSceneFilter }))),
            memInfo.truncated ? React.createElement('p', { className: 'dsm-help' }, t('memory.budget.truncated')) : null,
            // 降级原因原样渲染（服务端给的实况串，不进 DICT）：预算数字这时不可信，
            // 用户需要知道是哪个文件读坏了。
            budgetDegraded ? React.createElement('p', { className: 'dsm-help' }, t('memory.budget.degradedTip', { reason: budgetDegradedText })) : null,
            droppedNames.length ? React.createElement('p', { className: 'dsm-help' }, t('memory.budget.dropped', { names: droppedNames.join('、') })) : null,
            // 成功 / 失败统一走 Notice（成功浮层 2.6 秒自动消失，见上方 result 清理 effect；
            // 错误留在文档流里不自动消失——错误需要一直看得见）。
            React.createElement(Notice, { key: 'notice', kind: result && result.ok ? 'ok' : 'err', text: result && result.text }),
            // 服务端如实说出的"被跳过"清单：与 MCP / 技能页同口径，原样渲染服务端串，
            // 不进 DICT（它不是界面文案，是这一台机器上这份数据的实况）。
            (data.warnings || []).map(function (w, i) { return React.createElement(Notice, { key: 'warn-' + i, kind: 'warn', text: String(w) }) }),
            // 页头那颗批量按钮的撤销条放在搜索框下面（就在这一行）；场景卡那颗的贴在那张卡上方
            // （见 renderSceneCard）。撤销条跟着**触发它的按钮**走。
            undo && undo.scope == null ? React.createElement(UndoBar, { key: 'undo', undo: undo, busy: busy, t: t, onUndo: undoMemories, onClose: dismissUndo }) : null,
            data.error ? React.createElement(Notice, { key: 'error', kind: 'err', text: String(data.error) }) : null,
            // 列表四态（REDESIGN §12.2，切片四）：加载 / 失败（EmptyState + 重试，只在完全没有
            // 旧数据时顶掉列表）/ 无结果（+ 清除筛选）/ 空 / 有数据（场景卡）。data.error 横幅
            // 照旧 —— 它同时承担「有缓存数据时的错误」与令牌没过两种渠道。
            data.loading && !hasAnyRule ? React.createElement(ListStates, { key: 'loading', t: t, state: 'loading' })
              : data.error && !hasAnyRule ? React.createElement(ListStates, { key: 'errstate', t: t, state: 'error', text: String(data.error), onRetry: function () { refresh() } })
                : (visibleBuckets.length || evoCards.length) ? React.createElement('div', { key: 'scenes', className: 'dsm-sources' }, allCards)
                  : (q || sceneFilter) ? React.createElement(ListStates, { key: 'search', t: t, state: 'search', text: t('memory.empty.search'), onClearFilter: function () { setQuery(''); setSceneFilter('') } })
                    : React.createElement(ListStates, { key: 'empty', t: t, state: 'empty', text: t('memory.empty') }),
            // 自主记忆弹窗先渲染：它里面开的确认弹窗排在后面，DOM 顺序决定后一层盖在上面。
            evoOpen ? renderEvolutionModal() : null,
            modal && modal.type === 'delete' ? React.createElement(Modal, { key: 'del', className: 'dsm-modal-sm', title: t('memory.delete.title'), closeLabel: t('btn.close'), onClose: function () { setModal(null) } },
              React.createElement('p', { className: 'dsm-help' }, t('memory.delete.desc', { name: modal.rule.name })),
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-danger', disabled: busy, onClick: function () { submitDelete(modal.rule) } }, t('memory.btn.delete.confirm')))) : null,
            evoReview ? React.createElement(Modal, { key: 'evorev', className: 'dsm-modal-evo dsm-modal-evo-review', title: t('evo.review.title'), closeLabel: t('btn.close'), onClose: function () { setEvoReview(null) } },
              // 左右两颗切换键贴边竖排（用户裁定：这是最直观的位置，不要挪进头部）。
              // 箭头固定高度、垂直居中，不随弹窗高度拉伸 —— 拉伸会让它变成一根长条。
              React.createElement('div', { className: 'dsm-evo-review-nav' },
                React.createElement('button', {
                  type: 'button', className: 'dsm-btn dsm-btn-quiet dsm-evo-review-arrow',
                  // 首尾相接，所以没有「到头」这种状态：只有一条时（绕了也是自己）才禁用。
                  disabled: evoReview.busy || evoReview.ids.length <= 1,
                  title: t('evo.review.prev'), 'aria-label': t('evo.review.prev'),
                  onClick: function () { stepEvolutionReview(-1) },
                }, '‹'),
                React.createElement('div', { className: 'dsm-evo-review-page' },
                  // 头部只放归属信息：层标签与页码。名称移到正文框里作为一行字段 ——
                  // 「名称 / 正文」两个标签并排，用户一眼看清这条记忆长什么样。
                  React.createElement('div', { className: 'dsm-evo-review-head' },
                    React.createElement('span', { className: 'dsm-tag' }, evoReview.layer === 'global' ? t('evo.scope.global') : evoReview.layer === 'workspace' ? t('evo.scope.workspace') : t('evo.tag.candidate')),
                    // 页码写成「3 / 12」：只给序号时用户不知道还剩多少，翻到底才发现没了。
                    evoReview.ids.length > 1
                      ? React.createElement('span', { className: 'dsm-evo-review-count' }, (evoReview.index + 1) + ' / ' + evoReview.ids.length)
                      : null),
                  evoReview.loading
                    ? React.createElement('p', { className: 'dsm-help' }, t('loading'))
                    : React.createElement('div', { className: 'dsm-evo-review-content' },
                        // 名称 + 正文放在同一个带边框的框里，各带一个标签。
                        // 没有标签时用户分不清哪一行是名字、哪一段是内容 —— 两者字号不同，
                        // 但名称有时就是一句话，光靠字号认不出来。
                        React.createElement('div', { className: 'dsm-evo-review-card' },
                          React.createElement('div', { className: 'dsm-evo-review-field' },
                            React.createElement('span', { className: 'dsm-evo-review-field-label' }, t('evo.review.field.title')),
                            React.createElement('span', { className: 'dsm-evo-review-title' }, evoReview.title || evoReview.id)),
                          React.createElement('div', { className: 'dsm-evo-review-field' },
                            React.createElement('span', { className: 'dsm-evo-review-field-label' }, t('evo.review.field.body')),
                            React.createElement('p', { className: 'dsm-evo-review-text' }, evoReview.body || '')),
                          // 边界属于**正文本身**：落盘时 `renderBody` 就把它拼在正文末尾，
                          // 读取时 `boundaryOfBody` 再摘出来。它回答的是「这句话在什么情况下
                          // 成立」，和正文是一体的，不该被归到下面那组「来由」里。
                          evoReview.boundary !== ''
                            ? React.createElement('div', { className: 'dsm-evo-review-field' },
                                React.createElement('span', { className: 'dsm-evo-review-field-label' }, t('evo.review.field.boundary')),
                                React.createElement('span', { className: 'dsm-evo-review-boundary' }, evoReview.boundary))
                            : null,
                        // 注脚区：类型 / 判断依据 / 用户原话 —— 这些是**来由**，不是记忆本身。
                        // 全空时整块不渲染 —— 一张只有正文的卡比一张塞满空标签的卡清楚。
                        (function () {
                          /** @type {Array<{ key: string, label: string, value: string, quote?: boolean }>} */
                          var rows = []
                          // `kind` 决定保质期（事实 / 做法 30 天后提醒复核，偏好 / 纠正不过期），
                          // 而这张卡片正是用户决定「要不要这条」的地方 —— 不显示类型，他看不出
                          // 自己批准的东西会不会过一阵就被催着复核。判据与 `ttlDaysOf` 同源。
                          if (evoReview.kind !== '') {
                            // 值里不能再带「类型：」前缀 —— 标签那一格已经写了「类型」，
                            // 否则渲染出来是「类型  类型：偏好（不会过期）」。
                            rows.push({ key: 'kind', label: t('evo.review.meta.kind'), value: t('evo.review.kindValue', {
                              kind: t('evo.kind.' + evoReview.kind),
                              ttl: (evoReview.kind === 'fact' || evoReview.kind === 'procedure')
                                ? t('evo.review.kind.ttl30')
                                : t('evo.review.kind.ttlForever'),
                            }) })
                          }
                          if (evoReview.basis !== '') {
                            rows.push({ key: 'bs', label: t('evo.review.meta.basis'), value: evoReview.basis })
                          }
                          ;(evoReview.evidence || []).forEach(function (x, i) {
                            rows.push({ key: 'ev' + i, label: evidenceSourceLabel(x.source), value: x.quote, quote: true })
                          })
                          if (rows.length === 0) return null
                          // 分隔线是**独立的网格项**：卡片是两列 grid，字段与标签各自成项，
                          // 分隔线要横跨两列。它不能挂在外层 div 的上边框上 —— 那层已经
                          // display:contents，没有盒子可以画边框。
                          return React.createElement(React.Fragment, null,
                            React.createElement('div', { className: 'dsm-evo-review-sep' }),
                            rows.map(function (row) {
                              return React.createElement('div', { key: row.key, className: 'dsm-evo-review-meta-row' },
                                React.createElement('span', { className: 'dsm-evo-review-meta-label' }, row.label),
                                React.createElement('span', {
                                  className: 'dsm-evo-review-meta-value' + (row.quote === true ? ' dsm-evo-review-meta-quote' : ''),
                                }, row.value))
                            }))
                        })())),
                  evoReview.error ? React.createElement(Notice, { kind: 'err', text: evoReview.error }) : null),
                React.createElement('button', {
                  type: 'button', className: 'dsm-btn dsm-btn-quiet dsm-evo-review-arrow',
                  disabled: evoReview.busy || evoReview.ids.length <= 1,
                  title: t('evo.review.next'), 'aria-label': t('evo.review.next'),
                  onClick: function () { stepEvolutionReview(1) },
                }, '›')),
              // 左下否决 / 右下确认（用户 2026-11-11）。处理完自动进下一条，全部处理完自动关窗。
              // 否决 = 正文移进回收站，可恢复，但不写墓碑 —— 删除会写墓碑，30 天内同义内容
              // 都学不回来，那是另一件事。
              React.createElement('div', { className: 'dsm-modal-actions dsm-modal-actions-split' },
                // 与「确认」同一档主按钮（用户 2026-11-11）：两个都是对这条记忆的处置，
                // 没有主次，方向由文案与左右位置表达。**不用红色** —— 否决是把正文收进
                // 回收站，可恢复，不是销毁；红色在这里会把「先不采用」说成「危险操作」。
                React.createElement('button', { type: 'button', className: 'dsm-btn', disabled: evoReview.busy || evoReview.loading, onClick: rejectEvolutionInReview }, t('evo.review.reject')),
                React.createElement('button', {
                  type: 'button', className: 'dsm-btn',
                  disabled: evoReview.busy || evoReview.loading || evoReview.error !== null,
                  onClick: approveEvolutionInReview,
                }, evoReview.busy ? t('evo.review.approving') : t('evo.approve')))) : null,
            modal && modal.type === 'evo-edit' ? React.createElement(Modal, { key: 'evoedit', title: evolutionEditorTitle(modal.entry), closeLabel: t('btn.close'), onClose: function () { setModal(null) } },
              React.createElement('div', { className: 'dsm-form' },
                React.createElement('label', { className: 'dsm-field' },
                  React.createElement('span', { className: 'dsm-label' }, t('memory.field.name')),
                  React.createElement('input', {
                    className: 'dsm-control',
                    value: modal.title || '',
                    placeholder: t('evo.edit.name.placeholder'),
                    disabled: modal.busy,
                    onChange: function (ev) { setModal(Object.assign({}, modal, { title: ev.target.value, error: null })) },
                  })),
                // 类型：模型判错时用户能亲手改。它是**唯一**的修正入口 —— 否则一条被误判成
                // `correction` 的做法会永久驻留（那个类型不过期），用户毫无办法。
                // 改类型会连带重算保质期，所以旁边直接写出「改完会怎样」。
                React.createElement('label', { className: 'dsm-field' },
                  React.createElement('span', { className: 'dsm-label' }, t('evo.review.kind.label')),
                  React.createElement('select', {
                    className: 'dsm-control',
                    value: modal.kind || '',
                    disabled: modal.busy,
                    onChange: function (ev) { setModal(Object.assign({}, modal, { kind: ev.target.value, error: null })) },
                  },
                    // 空串（旧数据没写 kind）= 保持原样，不给它编一个值。
                    modal.kind === '' ? React.createElement('option', { value: '' }, t('evo.review.kind.keep')) : null,
                    ['preference', 'fact', 'correction', 'procedure'].map(function (k) {
                      return React.createElement('option', { key: k, value: k }, t('evo.kind.' + k))
                    })),
                  React.createElement('span', { className: 'dsm-help' }, t('evo.review.kind.hint'))),
                React.createElement('label', { className: 'dsm-field' },
                  React.createElement('span', { className: 'dsm-label' }, t('memory.field.body')),
                  React.createElement('textarea', {
                    className: 'dsm-control dsm-textarea-md',
                    value: modal.body || '',
                    disabled: modal.busy,
                    onChange: function (ev) { setModal(Object.assign({}, modal, { body: ev.target.value, error: null })) },
                  }))),
              modal.error ? React.createElement(Notice, { key: 'e', kind: 'err', text: modal.error }) : null,
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: modal.busy, onClick: function () { setModal(null) } }, t('btn.cancel')),
                React.createElement('button', { type: 'button', className: 'dsm-btn', disabled: modal.busy || String(modal.body || '').trim() === '', onClick: saveEvolutionEditor }, t('btn.save')))) : null,
            modal && modal.type === 'evo-delete' ? React.createElement(Modal, { key: 'evodel', className: 'dsm-modal-sm', title: t('evo.forget.title'), closeLabel: t('btn.close'), onClose: function () { setModal(null) } },
              React.createElement('p', { className: 'dsm-help' }, t('evo.forget.desc', { name: modal.entry.oneLine || modal.entry.id })),
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: evoBusy, onClick: function () { setModal(null) } }, t('btn.cancel')),
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-danger', disabled: evoBusy, onClick: function () { forgetEvolution(modal.entry.id) } }, t('evo.forget')))) : null,
            modal && modal.type === 'stop' ? React.createElement(Modal, { key: 'mstop', className: 'dsm-modal-sm', title: t('scope.unifiedClose'), closeLabel: t('btn.close'), onClose: function () { setModal(null) } },
              React.createElement('p', { className: 'dsm-help' }, t('scope.unifiedClose.viewDesc', { name: modal.rule.name || modal.rule.id })),
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy, onClick: function () { setModal(null) } }, t('btn.cancel')),
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-danger', disabled: busy, onClick: function () { var rule = modal.rule; setModal(null); stopOneMemory(rule) } }, t('scope.unifiedClose')))) : null,
            modal && modal.type === 'import' ? React.createElement(ImportModal, {
              key: 'mimp', t: t, title: t('memory.import.title'), busy: busy, hint: t('upload.drop.mzip'),
              requirement: t('upload.req.mdzip'),
              requirementTitle: [t('upload.requirement.memory.1'), t('upload.requirement.memory.2'), t('upload.requirement.memory.3'), t('upload.requirement.memory.4')].join('\n'),
              // 「导入到场景」**只能选**（用户 2026-10-15：手输入口去掉；此前用的是可手输的
              // SceneCombo）。代价说清楚：`rules-import` 本来会为引用的目录名补出场景记录
              // （回传 `scenes`，界面用 `memory.import.scenesCreated` 如实告知），去掉手输之后
              // 要导入到一个全新场景，得先去「场景」页把它建出来。
              // 默认「全局」：`sceneLabel` 已把保留场景 global 映成「全局」，选项里排最前 ——
              // 也就是原来"留空 = 全局"那条语义，只是现在看得见、点得着。选项剔掉 `''`
              // （「未归属场景」那个游离桶）：那不是"新记忆该去的地方"（与编辑器同一口径）。
              extra: React.createElement('div', { className: 'dsm-field' },
                React.createElement('span', { className: 'dsm-label' }, t('memory.import.scene')),
                React.createElement(SourceSelect, {
                  options: sceneChoices.filter(function (o) { return o.value !== '' }),
                  value: importScene,
                  ariaLabel: t('memory.import.scene'),
                  disabled: busy,
                  onChange: setImportScene,
                })),
              onClose: function () { setModal(null) },
              onSubmit: submitImport,
            }) : null,
            exportState ? React.createElement(ExportModal, {
              key: 'mexport', t: t, title: t('export.memories'),
              items: memoryExportItems(),
              busy: exportState.busy, result: exportState.result,
              onClose: function () { setExportState(null) },
              onSubmit: submitExport,
            }) : null,
            editor && modal && modal.type === 'editor' ? React.createElement(Modal, { key: 'editor', className: 'dsm-modal-compact', title: editor.mode === 'create' ? t('memory.create.title') : t('memory.edit.title'), closeLabel: t('btn.close'), onClose: closeEditor },
              React.createElement('div', { className: 'dsm-form' },
                React.createElement('label', { className: 'dsm-field' },
                  // 标签写「类型」而不是「场景」：这一格现在选的是**落点层级**
                  // （全局 / 工作区 / 场景），下面还会跟一个二级下拉挑具体的场景名。
                  // 仍用「场景」会让用户以为这里只能填场景，看不出还有另外两档。
                  React.createElement('span', { className: 'dsm-label' }, t('memory.field.kind')),
                  /**
                   * 场景**只能选**，不能手输（用户 2026-10-14）。
                   *
                   * 除了"手输容易打错"，更硬的理由在宿主那一侧：`rules-create` 对非全局场景
                   * **要求它已经存在**（`error.rules.sceneNotFound`：「请先在「场景」页创建该场景」），
                   * 所以手输一个不存在的场景名除了换来一条报错之外没有别的结果。要新场景就去
                   * 场景页建 —— 那条路径本来就在，而且它还会把提示词绑定、启用集合一起配好。
                   *
                   * 「全局」是**选项里的一项**，不是"留空"：宿主把空 group 映射到保留场景
                   * `global`（`GLOBAL_SCENE`，恒常注入的真实场景）。所以默认值直接就是它，
                   * 底下那句「留空 = 全局」也一并删掉 —— 字段自己写着「全局」，那句话不再说明什么。
                   *
                   * 选项里剔掉 `''`（「未归属场景」那个游离桶）：那是给历史数据做清理用的分组，
                   * 不是"新记忆该去的地方"（那里的记忆不会被注入上下文）。
                   *
                   * 落点做成**三档**（与「生效层级」同一个交互）：全局 / 工作区 / 场景。
                   * 选「全局」直接定 `global`；选另两档时多一个下拉挑具体是哪个工作区 / 场景。
                   * 合成一个扁平下拉做不到这件事 —— 三档的选项集合不同，混在一起用户分不清
                   * 「dsh-plugin-tool-management」是项目名还是一个叫这个名字的场景。
                   *
                   * 工作区那一档只列还活着的工作区：往目录已不存在的项目里写记忆，写进去也
                   * 没人会读到。
                   */
                  editor.mode === 'create'
                    ? React.createElement('div', { className: 'dsm-target-pick' },
                      // 层级下拉只装短标签（全局 / 工作区 / 场景），给它固定窄宽；
                      // 腾出来的横向空间全给右边那个 —— 它装的是工作区名 / 场景名，
                      // 那串名字常比容器还长，收窄了就被截成看不出是哪一档。
                      React.createElement(SourceSelect, {
                        className: 'dsm-target-level',
                        options: createTargets.levels,
                        value: createKind,
                        ariaLabel: t('memory.field.level'),
                        disabled: busy,
                        onChange: function (v) { onPickCreateLevel(v) },
                      }),
                      createKind === 'global' ? null : React.createElement(SourceSelect, {
                        className: 'dsm-target-name',
                        options: createKind === 'workspace' ? createTargets.workspace : createTargets.scene,
                        value: editor.group || '',
                        ariaLabel: createKind === 'workspace' ? t('memory.level.workspace') : t('memory.level.scene'),
                        disabled: busy || (createKind === 'workspace' ? createTargets.workspace.length === 0 : false),
                        onChange: function (v) { setEditor(Object.assign({}, editor, { group: v })) },
                      }))
                    : React.createElement('input', { className: 'dsm-control', value: editor.group || '', disabled: true, onChange: function () {} }),
                editorGroupInvalid ? React.createElement('p', { className: 'dsm-rule-hint' }, t('error.rules.invalidGroup')) : null),
                React.createElement('label', { className: 'dsm-field' },
                  React.createElement('span', { className: 'dsm-label' }, t('memory.field.name')),
                  React.createElement('input', { className: 'dsm-control' + (editorNameInvalid ? ' dsm-rule-invalid' : ''), value: editor.name || '', placeholder: t('memory.field.name.placeholder'), onChange: function (e) { setEditor(Object.assign({}, editor, { name: e.target.value })) } }),
                  editorNameInvalid ? React.createElement('p', { className: 'dsm-rule-hint' }, t('memory.name.invalid')) : null),
                React.createElement('label', { className: 'dsm-field' },
                  React.createElement('span', { className: 'dsm-label' }, t('memory.field.body')),
                  React.createElement('textarea', { className: 'dsm-control dsm-textarea-md', value: editor.body || '', placeholder: t('memory.field.body.placeholder'), onChange: function (e) { setEditor(Object.assign({}, editor, { body: e.target.value })) } })),
                React.createElement('div', { className: 'dsm-field' },
                  React.createElement('span', { className: 'dsm-label' }, t('memory.field.form')),
                  // flat / bundle 就两个值：分段按钮摊开、点击即切，不再依赖下拉（弹窗底部会被裁）。
                  React.createElement('div', { className: 'dsm-form-seg', role: 'group' },
                    RULE_FORM_OPTIONS.map(function (o) {
                      return React.createElement('button', { key: o.value, type: 'button', 'aria-pressed': (editor.form || 'flat') === o.value, onClick: function () { setEditor(Object.assign({}, editor, { form: o.value })) } }, o.label);
                    })),
                  editor.form === 'bundle'
                    ? React.createElement('div', { className: 'dsm-field', ref: attachFieldRef },
                      React.createElement('div', { className: 'dsm-budget-meta' },
                        React.createElement('span', { className: 'dsm-label' }, t('memory.field.attach')),
                        React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy, onClick: pickAttach }, t('memory.attach.add'))),
                      React.createElement('input', { ref: attachRef, type: 'file', multiple: true, className: 'dsm-hidden-input', onChange: onAttachPicked }),
                      (editor.attachments || []).length || (editor.files || []).length
                        ? React.createElement('div', { className: 'dsm-attach-list' },
                          (editor.attachments || []).map(function (a) {
                            return React.createElement('div', { key: 'a:' + a.name, className: 'dsm-file', title: a.name },
                              React.createElement('span', { className: 'dsm-file-kind', 'aria-hidden': 'true' }, 'FILE'),
                              React.createElement('span', { className: 'dsm-file-name' }, a.name),
                              React.createElement('span', { className: 'dsm-file-meta' }, fmtBytes(a.size)),
                              React.createElement('button', { type: 'button', className: 'dsm-file-remove', disabled: busy, 'aria-label': t('memory.attach.remove') + ' ' + a.name, onClick: function () { removeAttachment(a.name) } }, '×'))
                          }),
                          (editor.files || []).map(function (f, i) {
                            return React.createElement('div', { key: 'p:' + i + ':' + f.name, className: 'dsm-file', title: f.name },
                              React.createElement('span', { className: 'dsm-file-kind', 'aria-hidden': 'true' }, 'NEW'),
                              React.createElement('span', { className: 'dsm-file-name' }, f.name),
                              React.createElement('span', { className: 'dsm-file-meta' }, fmtBytes(f.size) + ' · ' + t('memory.attach.pending')),
                              React.createElement('button', { type: 'button', className: 'dsm-file-remove', disabled: busy, 'aria-label': t('memory.attach.remove') + ' ' + f.name, onClick: function () { dropPending(i) } }, '×'))
                          }))
                        : null)
                    : null),
                editor.error ? React.createElement('div', { className: 'dsm-feedback dsm-error', role: 'alert' }, String(editor.error)) : null),
              // 锁定态把「为什么保存键是灰的」写在弹窗里：编辑页能打开（看内容是只读的），
              // 但写盘这一步被冻结闸挡住 —— 只说结果不说原因，用户会以为界面坏了。
              anyLocked ? React.createElement('div', { className: 'dsm-feedback dsm-warning', role: 'status' }, t('scenes.lock.blockedEdit')) : null,
              // 冲突（文件在别处被改过）：两条出路，别让用户只能关掉重来。
              editor.stale ? React.createElement('div', { className: 'dsm-feedback-row' },
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy, onClick: reloadEditor }, t('stale.write.reload')),
                React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-secondary', disabled: busy, onClick: function () { submitUpdate(true) } }, t('stale.write.overwrite'))) : null,
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', { type: 'button', className: 'dsm-btn', disabled: busy || anyLocked || editorNameInvalid || editorGroupInvalid || !String(editor.name || '').trim() || !String(editor.body || '').trim(), onClick: editor.mode === 'create' ? submitCreate : function () { submitUpdate(false) } }, editor.mode === 'create' ? t('memory.btn.create') : t('memory.btn.save')))) : null,
            // 场景建/删/档案弹窗已移至「场景」页（ScenesPage）。
            // 记忆回收站：本页那一个（42-shared-ui.js 的 TrashModal，domain = memories）。
            // 记忆域的备注（场景 / 形态 / 字节数 / 删除时间）在组件内部按同一条口径拼装。
            modal && modal.type === 'trash' ? React.createElement(TrashModal, {
              key: 'trash',
              t: t,
              domain: 'memories',
              onClose: function () { setModal(null) },
              // 回收站里也有自动记忆的停用副本：恢复 / 永久删除后两张自主记忆卡要跟着刷新。
              onReload: function () { refresh(true); refreshEvolution() },
            }) : null,
            // 「已存在同名记忆」小窗叠在编辑弹窗之上（`Modal` 自带 gateModalDepth 计数，
            // 叠弹窗是既有形态）。取消 → 回到编辑弹窗改名字，编辑器里的内容一个字都不动。
            dupAsk ? React.createElement(DupNameDialog, {
              key: 'dup-name', t: t, kind: t('dup.kind.memory'),
              name: dupAsk.name, finalName: dupAsk.finalName, action: 'create',
              busy: busy,
              onCancel: function () { setDupAsk(null) },
              onConfirm: function () { setDupAsk(null); createMemory(dupAsk.finalName) },
            }) : null)
        }