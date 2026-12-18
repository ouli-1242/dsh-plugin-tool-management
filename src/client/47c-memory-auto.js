// MemoryPage 续片：自主记忆区与整页返回。
          // ── 自主记忆（agent 自己学的那一半）──────────────────────────────────
          // 两条 op 分工：`evolution-status` 给三级开关 + 计数（卡片要），`evolution-list`
          // 给具体条目（列表要）。不合成一条：卡片每次刷新都要读，而条目会越攒越多。
          var evb = React.useState(false)
          var evoBusy = evb[0], setEvoBusy = evb[1]
          var evoOrgState = React.useState(null)
          var evoOrg = evoOrgState[0], setEvoOrg = evoOrgState[1]
          // 后台复习队列：只用来在「有失败 / 无法处理」时给一个重试入口。
          var evq = React.useState(null)
          var evoQueue = evq[0], setEvoQueue = evq[1]
          // 自主记忆弹窗（设置入口）。与 `modal` 分开存：弹窗里点「删除 / 提升 / 整理」
          // 还要再开一层确认弹窗，共用一个槽会把自主记忆一起关掉。
          var eos = React.useState(false)
          var evoOpen = eos[0], setEvoOpen = eos[1]
          // 「查看待确认」弹窗（见 openEvolutionReview）。单独一个槽：它从记忆列表行打开，
          // 与设置弹窗不是同一件事，也不该互相关掉。
          var evr = React.useState(null)
          var evoReview = evr[0], setEvoReview = evr[1]
          // 学习频率的输入态：键 = `learnWindowMinutes` / `maxLearnsPerWindow`，值是未提交的
          // 字符串。输入框常态空着、当前值只在 placeholder 里灰显（与兼容页目录上限同一交互）。
          var evc = React.useState({})
          var evoRateEdits = evc[0], setEvoRateEdits = evc[1]
          // 可用模型清单（「复习模型」下拉框的选项）。`ready` 与空清单分开：
          // 前者管"还没取到"（退回文本框），后者管"取到了但一个都没有"（也退回文本框，
          // 但提示文案不同）。合成一个布尔会让加载中与真的没有模型看起来一样。
          var evms = React.useState({ ready: false, models: [] })
          var evoModelsState = evms[0], setEvoModelsState = evms[1]
          var evoModels = evoModelsState.models
          var evoModelsReady = evoModelsState.ready

          /**
           * 当前**对话**的会话 id。
           *
           * 不是下拉框选中的那一层（`scopeState.sessionId`）—— 那一层是"本页在编辑谁"，
           * 而开关卡回答的是"我现在到底开没开"。两者混用会出现"我给自己开了，结果改的是
           * 另一个对话"。
           */
          function evoSessionId() {
            try { return String((scopeDeps.currentSessionId && scopeDeps.currentSessionId()) || '') } catch (e) { return '' }
          }

          /**
           * 每次刷新带一个序号：只有**最后发出**的那次能落地。
           *
           * 没有它时，先发的慢请求（切会话、拨开关、弹卡确认几乎同时触发）会后到并覆盖
           * 新结果 —— 界面上表现为"刚拨的开关自己弹回去了"，而磁盘上的值其实是对的。
           */
          var evoSeq = 0
          function refreshEvolution() {
            var seq = ++evoSeq
            var sid = evoSessionId()
            var args = sid === '' ? {} : { sessionId: sid }
            Promise.all([
              apiCall('evolution-status', args),
              // 全量（含归档 / 已取代）：卡片自己按状态过滤，而「后台复习」那列要用它把
              // 历史快照翻译成**当前**状态 —— 只拿默认清单的话，已归档的条目查不到，
              // 那一行就只能一直挂着学习当时的「待确认」。
              apiCall('evolution-list', { all: true }),
              apiCall('evolution-queue', {}),
            ])
              .then(function (out) {
                // 已经有人发过更新的刷新：这次的结果作废，别用旧数据盖掉新的。
                if (seq !== evoSeq) return
                var st = out[0] || null
                var ls = out[1] || null
                var q = out[2] || null
                var err = null
                if (st && st.ok === false) err = translateError(t, st)
                else if (ls && ls.ok === false) err = translateError(t, ls)
                setEvo({
                  loading: false,
                  status: st && st.ok !== false ? st : null,
                  entries: ls && ls.ok !== false ? (ls.entries || []) : [],
                  // 全局设置（含笔记风格）：设置弹窗直接读，不用再发一次请求。
                  settings: ls && ls.ok !== false ? (ls.settings || null) : null,
                  error: err,
                })
                // 队列拿不到（这版没接线）就不显示这一块：它回答的是"后台在干什么"，
                // 不是"学成了什么"，缺了不该让整张卡片报错。
                //
                // **合并而不是替换**：`busy` 由"重跑失败项"那个按钮自己管，替换会把正在
                // 跑的忙碌态抹掉，按钮于是重新可点 —— 连点两次就是两条重跑请求。
                setEvoQueue(function (cur) {
                  // 请求**失败**与"这版没接线"是两件事：
                  //   - `q` 为空 / `q.ok === false` 但 `cur` 已存在 → 保留上一次的数据，
                  //     只把错误挂上。整块置空会把失败项列表与它们的重试按钮一起抹掉，
                  //     而那正是用户此刻最需要点的东西。
                  //   - `cur` 也不存在 → 这一版确实没有队列接口，返回 null 让整块不渲染。
                  if (!q || q.ok === false) {
                    if (!cur) return null
                    var msg = q && q.ok === false ? translateError(t, q) : errMsg(new Error('no queue data'))
                    return Object.assign({}, cur, { error: msg })
                  }
                  var fresh = { stats: q.stats || {}, items: q.items || [], recent: q.recent || [], error: null }
                  return cur ? Object.assign({}, fresh, { busy: cur.busy }) : fresh
                })
              })
              .catch(function (e) {
                if (seq !== evoSeq) return
                setEvo({ loading: false, status: null, entries: [], settings: null, error: errMsg(e) })
              })
          }
          // 跟着「当前对话」重取，不跟「选中层」：切对话时这张卡必须跟着变。
          React.useEffect(function () { refreshEvolution() }, [scopeState.currentSessionId])
          // 模型清单：设置弹窗打开时取一次。取不到就一直是 `ready: false`，
          // 下拉框退回文本框（见 `renderEvolutionModelInput`）。
          React.useEffect(function () {
            if (!evoOpen || evoModelsState.ready) return
            apiCall('evolution-models', {}).then(function (r) {
              setEvoModelsState({ ready: true, models: (r && r.ok !== false && Array.isArray(r.models)) ? r.models : [] })
            }).catch(function () { setEvoModelsState({ ready: true, models: [] }) })
          }, [evoOpen, evoModelsState.ready])

          /**
           * 拨某一层的开关：写全局，并把本工作区 / 本会话原先的覆盖清成「继承」。
           *
           * 为什么要连覆盖一起清：三级开关是逐字段覆盖，只要本会话还留着 `false`，
           * 全局打开后这里依然是关的 —— 用户看到的是"我开了，怎么没反应"。界面已经不再
           * 提供那两行选项（用户 2026-11-09：要更傻瓜），就没有任何地方能把它拨回来，
           * 所以拨动开关必须把它俩一起收回。写串行走，避免并发覆盖配置侧车。
           */
          function setEvolutionLayer(key, next) {
            var sid = evoSessionId()
            var st = evo.status || {}
            var settings = {}
            settings[key === 'global' ? 'learnGlobal' : 'learnWorkspace'] = next
            /** @type {any[]} 三种写形状（settings / inherit），别让 TS 按第一条收窄。 */
            var calls = [{ op: 'evolution-settings', args: { set: true, settings: settings } }]
            if (sid !== '' && st.workspace && st.workspace.defined === true) {
              calls.push({ op: 'evolution-toggle', args: { scope: 'workspace', inherit: true, sessionId: sid } })
            }
            if (sid !== '' && st.session && st.session.defined === true) {
              calls.push({ op: 'evolution-toggle', args: { scope: 'session', inherit: true, sessionId: sid } })
            }
            setEvoBusy(true)
            var outs = []
            var chain = Promise.resolve()
            calls.forEach(function (c) {
              chain = chain.then(function () {
                return apiCall(c.op, c.args).then(function (res) { outs.push(res); return res })
              })
            })
            chain.then(function () {
              setEvoBusy(false)
              var bad = outs.filter(function (r) { return !r || r.ok === false })[0]
              if (!bad) {
                setResult({ ok: true, text: t('evo.saved') })
                refreshEvolution()
                // 工具跟着两个开关一起开 / 关：兼容页若正开着，让它立刻重拉那张表与 chip。
                try { window.dispatchEvent(new Event('dsm:proactive-memory-changed')) } catch (e) {}
              } else {
                // 失败也要重取：可能前面几条已经写成功（写是串行的），界面上那个开关
                // 必须回到磁盘上的真实值，否则用户看到的是"点了没反应"。
                setResult({ ok: false, text: translateError(t, bad) })
                refreshEvolution()
              }
            }).catch(function (e) { setEvoBusy(false); setResult({ ok: false, text: errMsg(e) }); refreshEvolution() })
          }


          /** 自动确认：写全局设置；关掉时每次 learn 都会弹卡。 */
          function setEvolutionAutoConfirm(next) {
            setEvoBusy(true)
            apiCall('evolution-settings', { set: true, settings: { autoConfirm: next } }).then(function (res) {
              setEvoBusy(false)
              if (res && res.ok !== false) {
                setResult({ ok: true, text: t('evo.saved') })
                refreshEvolution()
              } else setResult({ ok: false, text: translateError(t, res) })
            }).catch(function (e) { setEvoBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }

          /**
           * 提交学习频率的一项：数字 = 新值，空框 = 回默认值（服务端按 `null` 处理）。
           * 越界值由服务端归一化夹取；这里只挡掉非数字与负值。
           */
          function commitEvolutionRate(key) {
            var raw = evoRateEdits[key]
            if (raw === undefined) return
            var nextEdits = Object.assign({}, evoRateEdits)
            delete nextEdits[key]
            setEvoRateEdits(nextEdits)
            var text = String(raw).trim()
            var parsed = text === '' ? null : Number(text)
            var value = parsed === null ? null : (Number.isFinite(parsed) ? Math.floor(parsed) : null)
            // 学习频率两项的下限是 1（0 分钟窗口 / 0 条配额没有意义），但复习次数**允许 0**：
            // 那是「这个会话一次都不复习」的显式关法，与 `remaining()` 里 `cap = 0` 同一口径。
            if (value !== null && value < (key === 'maxReviewsPerSession' ? 0 : 1)) value = key === 'maxReviewsPerSession' ? 0 : 1
            var current = evo.settings && evo.settings[key]
            if (value !== null && current === value) return
            setEvoBusy(true)
            var settings = {}
            settings[key] = value
            apiCall('evolution-settings', { set: true, settings: settings }).then(function (res) {
              setEvoBusy(false)
              if (res && res.ok !== false) {
                setResult({ ok: true, text: t('evo.saved') })
                refreshEvolution()
              } else setResult({ ok: false, text: translateError(t, res) })
            }).catch(function (e) { setEvoBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }

          /**
           * 待确认记忆的「查看」弹窗。
           *
           * 列表行只给一个入口：确认一条没看过的记忆是盲签 —— 而这条记忆之后会进入每一次
           * 对话的上下文。弹窗里读正文、逐条确认；确认完自动跳下一条，全部确认完自动关窗，
           * 左右两侧的箭头可以随时切换，不必关掉再点开。
           *
           * 快照取点开那一刻的候选清单：确认会让条目离开候选，实时重算会让下标在翻页时
           * 跳位。已确认的 id 记在 `done` 里，找下一条时跳过。
           */
          function candidateIdsNow() {
            return (evo.entries || [])
              .filter(function (e) { return e.status === 'candidate' })
              .map(function (e) { return String(e.id) })
          }

          /**
           * 证据来源的人话标签。
           *
           * 不直接用 `t('evo.tier.' + source)`：`t()` 缺键时回显 key 本身（`evo.tier.xxx`），
           * 而 `EvidenceSource` 是**旧数据里还有两个只读不写的取值**的联合类型 —— 任何
           * 一个漏配都会让用户看到一串英文键名。缺键退回来源原样，至少能读懂。
           */
          function evidenceSourceLabel(source) {
            var key = 'evo.tier.' + String(source || 'model_inference')
            var label = t(key)
            return label === key ? String(source || '') : label
          }

          function loadEvolutionReview(id) {
            apiCall('evolution-read', { id: id }).then(function (res) {
              setEvoReview(function (cur) {
                if (!cur || cur.id !== id) return cur
                if (!res || res.ok === false) {
                  return Object.assign({}, cur, { loading: false, error: translateError(t, res) })
                }
                var boundary = String(res.boundary || '').trim()
                var body = String(res.body || '')
                // 正文落盘时就把「边界：…」拼在了末尾（`renderBody`），而 frontmatter 里
                // 另有一份 `auto_boundary` —— 两个都渲染就是同一句话出现两遍。这里把正文里
                // 那一份摘掉，只留弹窗底部那行带标签的，读起来才是"正文 + 边界"两段。
                // 与服务端 `boundaryOfBody` 同一口径：两种标签都认（`边界：` / `Boundary:`），
                // 大小写不敏感。只认一种时，英文笔记的边界行会留在正文里，与底部那行重复。
                if (boundary !== '') {
                  var tailRe = /\s*(?:边界|Boundary)\s*[:：]\s*/i
                  var tailMatch = tailRe.exec(body)
                  while (tailMatch !== null) {
                    var after = body.slice(tailMatch.index + tailMatch[0].length)
                    // 只摘"标签 + 边界原文"且后面再无内容的那一处：正文里自己写的同名行
                    // 属于内容，吞掉就是丢数据。
                    if (after.trim() === boundary || after.trim() === '') {
                      body = body.slice(0, tailMatch.index).replace(/\s+$/, '')
                      break
                    }
                    tailRe.lastIndex = tailMatch.index + tailMatch[0].length
                    tailMatch = tailRe.exec(body)
                  }
                }
                // 证据链：`describe()` 一直在返回它（`state.evidence`），而界面从没读过 ——
                // 用户在"确认 / 否决"这条时最需要看到的正是「凭什么记这条」：一句用户原话
                // 比模型自己的措辞有力得多。只取来源与引句，时间线不进这个弹窗（信息过载）。
                var ev = (res.state && Array.isArray(res.state.evidence)) ? res.state.evidence : []
                // 只留**真正的用户原话**：`model_inference` 档位的 quote 是正文本身
                //（`runGates` 的 `quote: quote || rawText`），把它当证据展示就是同一段话
                // 在弹窗里出现两遍 —— 而它证明不了任何事。
                var evidence = ev.slice(-3).map(function (x) {
                  return { source: String((x && x.source) || ''), quote: String((x && x.quote) || '') }
                }).filter(function (x) {
                  if (x.quote === '') return false
                  if (x.source === 'model_inference') return false
                  return x.quote !== body
                })
                return Object.assign({}, cur, {
                  loading: false,
                  title: String(res.title || ''),
                  body: body,
                  layer: String(res.layer || ''),
                  kind: String(res.kind || ''),
                  status: String(res.status || ''),
                  boundary: boundary,
                  evidence: evidence,
                  // 模型自己写的「凭什么」（`auto_basis`）：与证据链互补 —— 证据是原话，
                  // basis 是它当时的判断依据。两者都不显示时，用户只能看到一句结论，
                  // 既无法核对也无法反驳。
                  //
                  // 与正文相同的 basis 丢掉：真实数据里模型常把正文原样再写一遍当依据，
                  // 于是弹窗里同一段话出现两次，反而看不出重点。
                  basis: (function (b) {
                    var v = String(b || '').trim()
                    if (v === '') return ''
                    if (v === body.trim()) return ''
                    // 正文是依据的前缀（或反之）也算重复：模型常把正文加一句解释当依据。
                    if (v.length > 40 && (v.indexOf(body.trim()) === 0 || body.trim().indexOf(v) === 0)) return ''
                    return v
                  })(res.basis),
                  error: null,
                })
              })
            }).catch(function (err) {
              setEvoReview(function (cur) {
                return cur && cur.id === id ? Object.assign({}, cur, { loading: false, error: errMsg(err) }) : cur
              })
            })
          }

          function openEvolutionReview(e) {
            setResult(null)
            var ids = candidateIdsNow()
            var at = ids.indexOf(String(e.id))
            if (at < 0) { ids = [String(e.id)]; at = 0 }
            setEvoReview({ ids: ids, index: at, id: ids[at], done: {}, title: '', body: '', layer: '', kind: '', status: '', boundary: '', evidence: [], basis: '', loading: true, busy: false, error: null })
            loadEvolutionReview(ids[at])
          }

          /**
           * 左右切换：首尾相接，1-2-3-1-2-3 循环。
           *
           * 到头绕回另一端，而不是置灰停住 —— 待确认清单是一轮一轮过的，走到底时最自然的
           * 动作是回开头看还有没有漏的，而不是去关窗重开。
           *
           * 只有一条时不绕：原地不动，否则点一下还是自己，看起来像按钮坏了。
           */
          function stepEvolutionReview(dir) {
            var cur = evoReview
            if (!cur || cur.busy) return
            var n = cur.ids.length
            if (n <= 1) return
            var next = ((cur.index + dir) % n + n) % n
            var id = cur.ids[next]
            setEvoReview(Object.assign({}, cur, { index: next, id: id, loading: true, title: '', body: '', error: null }))
            loadEvolutionReview(id)
          }

          /**
           * 处理完当前这条（确认 / 否决）后进入下一条未处理的；全都处理完自动关窗。
           *
           * 分母（`ids`）**随处理递减**：确认 / 否决会让条目离开候选清单，快照里还留着它
           * 就会显示「第 2 条 / 共 3 条」而实际只剩 2 条待处理 —— 那个 3 再也不会变小。
           * 所以每次处理完先把刚处理的 id 从 `ids` 里摘掉，再按新数组定位下一条。
           *
           * 先往后找、再从头上找：左右翻过页再处理时不会漏掉前面剩下的。
           */
          function stepAfterEvolutionReview(cur, done, okText) {
            refreshEvolution()
            var rest = cur.ids.filter(function (x) { return done[x] !== true })
            if (rest.length === 0) {
              setEvoReview(null)
              setResult({ ok: true, text: okText })
              return
            }
            // 下一条按**原顺序**找当前之后第一个未处理的；到末尾则绕回开头。
            var at = cur.ids.indexOf(cur.id)
            var nid = null
            for (var i = at + 1; i < cur.ids.length; i++) {
              if (done[cur.ids[i]] !== true) { nid = cur.ids[i]; break }
            }
            if (nid === null) {
              for (var j = 0; j < cur.ids.length; j++) {
                if (done[cur.ids[j]] !== true) { nid = cur.ids[j]; break }
              }
            }
            if (nid === null) {
              setEvoReview(null)
              setResult({ ok: true, text: okText })
              return
            }
            // 序号按**剩余清单**算：显示的是「这条在还剩的几条里排第几」。
            var next = rest.indexOf(nid)
            setEvoReview({ ids: rest, index: next, id: nid, done: done, title: '', body: '', layer: '', kind: '', status: '', boundary: '', evidence: [], basis: '', loading: true, busy: false, error: null })
            loadEvolutionReview(nid)
          }

          /** 确认当前这条 → 自动进入下一条未处理的。 */
          function approveEvolutionInReview() {
            var cur = evoReview
            if (!cur || cur.busy || cur.loading) return
            var id = cur.id
            setEvoReview(Object.assign({}, cur, { busy: true, error: null }))
            apiCall('evolution-approve', { id: id }).then(function (res) {
              if (!res || res.ok === false) {
                setEvoReview(function (c) {
                  return c && c.id === id ? Object.assign({}, c, { busy: false, error: translateError(t, res) }) : c
                })
                return
              }
              var done = Object.assign({}, cur.done)
              done[id] = true
              stepAfterEvolutionReview(cur, done, t('evo.approved'))
            }).catch(function (e) {
              setEvoReview(function (c) {
                return c && c.id === id ? Object.assign({}, c, { busy: false, error: errMsg(e) }) : c
              })
            })
          }

          /**
           * 否决当前这条 → 正文移进统一回收站，然后进入下一条。
           *
           * 不用 `evolution-forget`：那条会写墓碑，30 天内同义内容学不回来 ——
           * 「这条我不要」和「这个说法以后都别记」是两件事，否决只该表达前一件。
           */
          function rejectEvolutionInReview() {
            var cur = evoReview
            if (!cur || cur.busy || cur.loading) return
            var id = cur.id
            setEvoReview(Object.assign({}, cur, { busy: true, error: null }))
            apiCall('evolution-discard', { id: id }).then(function (res) {
              if (!res || res.ok === false) {
                setEvoReview(function (c) {
                  return c && c.id === id ? Object.assign({}, c, { busy: false, error: translateError(t, res) }) : c
                })
                return
              }
              var done = Object.assign({}, cur.done)
              done[id] = true
              stepAfterEvolutionReview(cur, done, t('evo.rejected'))
            }).catch(function (e) {
              setEvoReview(function (c) {
                return c && c.id === id ? Object.assign({}, c, { busy: false, error: errMsg(e) }) : c
              })
            })
          }

          function forgetEvolution(id) {
            setEvoBusy(true)
            apiCall('evolution-forget', { id: id, actor: 'user' }).then(function (res) {
              setEvoBusy(false)
              setModal(null)
              if (res && res.ok !== false) { setResult({ ok: true, text: t('evo.forgotten') }); refreshEvolution() }
              else setResult({ ok: false, text: translateError(t, res) })
            }).catch(function (e) { setEvoBusy(false); setModal(null); setResult({ ok: false, text: errMsg(e) }) })
          }

          /**
           * 编辑弹窗标题：按层区分。
           *
           * 列表里全局与各工作区的条目同屏，只写「编辑自主记忆」时用户看不出改的是哪一层 ——
           * 而层正是这条记忆的作用范围（全局每条对话都生效）。工作区名取列表回包里的
           * `workspaceLabel`，拿不到时退成 hash 前 8 位（与卡内分节同一套兜底）。
           */
          function evolutionEditorTitle(e) {
            if (e && e.layer === 'workspace') {
              var name = String(e.workspaceLabel || '').trim() || shortWorkspaceHash(String(e.workspace || ''))
              return t('evo.edit.title.workspace', { name: name })
            }
            return t('evo.edit.title.global')
          }

          /** 打开编辑弹窗：先读正文（列表回包里不带正文，省流量）。 */
          function openEvolutionEditor(e) {
            setResult(null)
            apiCall('evolution-read', { id: e.id }).then(function (res) {
              if (res && res.ok !== false) {
                setModal({ type: 'evo-edit', entry: e, title: String(res.title || ''), body: String(res.body || ''), hash: String(res.hash || ''), kind: String(res.kind || ''), busy: false, error: null })
              } else setResult({ ok: false, text: translateError(t, res) })
            }).catch(function (err) { setResult({ ok: false, text: errMsg(err) }) })
          }

          /** 保存正文：只改正文，层 / 状态 / 证据不变。 */
          function saveEvolutionEditor() {
            if (!modal || modal.type !== 'evo-edit' || modal.busy) return
            var body = String(modal.body || '').trim()
            if (body === '') {
              setModal(Object.assign({}, modal, { error: t('evo.edit.empty') }))
              return
            }
            var entry = modal.entry
            setModal(Object.assign({}, modal, { busy: true, error: null }))
            apiCall('evolution-update', {
              id: entry.id,
              title: String(modal.title || '').trim(),
              text: body,
              baseHash: modal.hash || '',
              // 空串 = 这条旧数据没写 kind，保持原样；有值才传，服务端会重算保质期。
              ...(modal.kind ? { kind: modal.kind } : {}),
            }).then(function (res) {
              if (res && res.ok !== false) {
                setModal(null)
                setResult({ ok: true, text: t('evo.edit.saved') })
                refreshEvolution()
              } else {
                setModal(Object.assign({}, modal, {
                  busy: false,
                  error: res && res.code === 'stale' ? t('evo.edit.stale') : translateError(t, res),
                }))
              }
            }).catch(function (err) {
              setModal(Object.assign({}, modal, { busy: false, error: errMsg(err) }))
            })
          }

          /** 复核：清掉「待复核」标记并重置计时（不改正文、不改状态）。 */
          function reviewEvolution(id) {
            setEvoBusy(true)
            apiCall('evolution-review', { id: id }).then(function (res) {
              setEvoBusy(false)
              if (res && res.ok !== false) {
                setResult({ ok: true, text: t('evo.review.reviewed') })
                refreshEvolution()
              } else setResult({ ok: false, text: translateError(t, res) })
            }).catch(function (e) { setEvoBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }

          /** 行内开关：只拨启用位；关闭的条目留在列表里，删除才进回收站。 */
          function toggleEvolutionEnabled(id, enabled) {
            setEvoBusy(true)
            apiCall('evolution-set-enabled', { id: id, enabled: enabled }).then(function (res) {
              setEvoBusy(false)
              if (res && res.ok !== false) {
                setResult({ ok: true, text: enabled ? t('evo.enabled') : t('evo.disabled') })
                refreshEvolution()
              } else setResult({ ok: false, text: translateError(t, res) })
            }).catch(function (e) { setEvoBusy(false); setResult({ ok: false, text: errMsg(e) }) })
          }

          /** 算整理草案（只读）。结果留在卡片里，用户逐条「应用」。 */
          function runOrganize() {
            setEvoOrg({ busy: true, drafts: null, scanned: 0, error: null })
            // 全局与本工作区一起扫：只扫本工作区时，全局条目永远进不了整理建议，
            // 用户看到的是「无需整理」，会以为整理没跑。
            apiCall('evolution-organize', { scope: 'all' }).then(function (res) {
              if (res && res.ok !== false) {
                setEvoOrg({ busy: false, drafts: res.drafts || [], scanned: Number(res.scanned) || 0, error: null })
              } else setEvoOrg({ busy: false, drafts: null, scanned: 0, error: translateError(t, res) })
            }).catch(function (e) { setEvoOrg({ busy: false, drafts: null, scanned: 0, error: errMsg(e) }) })
          }

          function applyOrganizeDraft(d) {
            setEvoOrg(function (cur) { return cur ? Object.assign({}, cur, { busy: true }) : cur })
            apiCall('evolution-apply-organize', { action: d.action, ids: d.ids, keep: d.keep }).then(function (res) {
              if (res && res.ok !== false) {
                setResult({ ok: true, text: t('evo.organize.applied') })
                setEvoOrg(function (cur) {
                  if (!cur) return cur
                  // 应用过的那条从草案里拿掉：留着会让用户以为没生效、再点一次。
                  return Object.assign({}, cur, {
                    busy: false,
                    drafts: (cur.drafts || []).filter(function (x) { return x.id !== d.id }),
                  })
                })
                refreshEvolution()
              } else {
                setEvoOrg(function (cur) { return cur ? Object.assign({}, cur, { busy: false, error: translateError(t, res) }) : cur })
              }
            }).catch(function (e) {
              setEvoOrg(function (cur) { return cur ? Object.assign({}, cur, { busy: false, error: errMsg(e) }) : cur })
            })
          }

          /** 手动重跑复习。带 id = 只重试那一条（dead-letter 的唯一出口）；不带 = 整队跑一遍。 */
          function replayEvolution(id) {
            setEvoQueue(function (cur) { return cur ? Object.assign({}, cur, { busy: true }) : { stats: {}, items: [], recent: [], error: null, busy: true } })
            var args = id ? { id: id } : {}
            apiCall('evolution-replay', args).then(function (res) {
              // **两条路都要清 busy**：`refreshEvolution` 是「合并而不是替换」，它会把
              // 正在跑的 `busy` 原样保留下来（那是为了防连点）。所以成功分支只调 refresh
              // 等于把按钮永久禁用在"忙碌中"—— 重跑一次之后再也点不动，只能切走再回来。
              if (res && res.ok !== false) {
                setResult({ ok: true, text: id ? t('evo.queue.retried') : t('evo.queue.done', { attempted: Number(res.attempted) || 0 }) })
                setEvoQueue(function (cur) { return cur ? Object.assign({}, cur, { busy: false }) : cur })
                refreshEvolution()
              } else {
                setEvoQueue(function (cur) { return cur ? Object.assign({}, cur, { busy: false, error: translateError(t, res) }) : null })
              }
            }).catch(function (e) {
              setEvoQueue(function (cur) { return cur ? Object.assign({}, cur, { busy: false, error: errMsg(e) }) : null })
            })
          }

          /**
           * 行名：模型给的标题优先；旧条目没有标题时取正文第一个分句。
           * 只用于展示，不写盘 —— 用户在编辑弹窗里补的名称才会成为 title。
           */
          function evolutionNameOf(e) {
            var given = String(e.title || '').trim()
            if (given !== '') return given
            var text = String(e.oneLine || '').trim()
            if (text === '') return String(e.id || '')
            var cut = text.split(/[，,。；;：:！!？?\n]/, 1)[0].trim()
            if (cut === '') return text
            return cut.length > 24 ? cut.slice(0, 24) + '…' : cut
          }

          /**
           * 一行自动记忆，与其他记忆行同构：名称 + 正文，右侧开关 / 确认，⋯ 里编辑与删除。
           * 行名不可点：详情走编辑弹窗，点一下不该把整张列表推开。
           */
          function renderEvolutionRow(e) {
            // core / playbook 是旧数据里仍可注入的两档，按「生效」显示，不标成待确认。
            var statusKey = e.status === 'core' ? 'evo.tag.core'
              : e.status === 'active' || e.status === 'playbook' ? 'evo.tag.active'
                : 'evo.tag.candidate'
            var enabled = e.enabled !== false
            var tone = !enabled ? 'idle' : e.status === 'core' || e.status === 'active' || e.status === 'playbook' ? 'ok' : e.status === 'candidate' ? 'warn' : 'idle'
            var pending = e.status === 'candidate'
            var title = evolutionNameOf(e)
            var body = String(e.oneLine || '').trim()
            var metaBits = []
            // 名称与正文相同（短句旧条目）时不重复第二行。
            if (body !== '' && body !== title) {
              metaBits.push(React.createElement('span', { key: 'body', className: 'dsm-listrow-meta-desc', title: body }, body))
            }
            if (e.wsMissing) metaBits.push(React.createElement('span', { key: 'ws', className: 'dsm-listrow-meta-info' }, t('evo.ws.missing')))
            // 类型：它决定这条会不会过期（事实 / 做法 30 天后提醒复核，偏好 / 纠正不过期）。
            // 列表原本只在复习卡片与编辑弹窗里显示类型，于是用户看到「待复核」却不知道为什么
            // 这条要复核 —— 而原因正是它的类型。只在有值时渲染，旧数据没有这个字段。
            // 类型放在**名称旁边**、加灰边框：它决定这条会不会过期（事实 / 做法 30 天后提醒
            // 复核，偏好 / 纠正不过期），属于「这条是什么」而不是「这条说了什么」，
            // 跟正文摘要挤在一行会被长摘要挤掉。
            var kindTag = null
            var kindLabel = ''
            var kindTtl = ''
            if (e.kind) {
              var kindKey = 'evo.kind.' + String(e.kind)
              var kindText = t(kindKey)
              // 字典里没有这个值时 `t` 会原样回传键名：宁可不显示，也不要把 `evo.kind.xxx` 摆给用户看。
              if (kindText !== kindKey) {
                kindLabel = kindText
                // 保质期与复习弹窗同一判据：事实 / 做法 30 天后提醒复核，偏好 / 纠正不过期。
                kindTtl = (e.kind === 'fact' || e.kind === 'procedure')
                  ? t('evo.review.kind.ttl30')
                  : t('evo.review.kind.ttlForever')
                kindTag = React.createElement('span', { key: 'kind', className: 'dsm-kind-tag' }, kindText)
              }
            }
            // 待复核：维护扫描挂的 `reviewDue`。**不影响注入** —— 它只提示"这条 30 天没动过了"，
            // 用户看一眼确认仍然成立就点菜单里的「复核」，计时重新开始。
            // 与 `pendingReason`（待裁决，不注入）是两个字段：合成一个就会出现
            // "提醒一下 → 这条从上下文里消失"，界面还显示生效。
            //
            // `reviewDue` 不是日期：维护扫描写进去的是标记串（如 `ttl`）。直接当 tooltip 会把
            // 内部标记摆给用户看，所以这里换成本地的一句话，类型已知时带上类型。
            if (e.reviewDue) metaBits.push(React.createElement('span', { key: 'review', className: 'dsm-listrow-meta-info' }, t('evo.review.needed')))
            var reviewTip = ''
            if (e.reviewDue) {
              reviewTip = kindLabel !== ''
                ? t('evo.review.tip', { kind: kindLabel, ttl: kindTtl })
                : t('evo.review.tipNoKind')
            }
            // 停用由行内开关承担（与记忆行同构）；菜单里只留编辑、复核与删除。
            var menuItems = [
              { key: 'edit', label: t('btn.edit'), disabled: evoBusy, onClick: function () { openEvolutionEditor(e) } },
              ...(e.reviewDue ? [{ key: 'reviewed', label: t('evo.review.done'), disabled: evoBusy, onClick: function () { reviewEvolution(e.id) } }] : []),
              { key: 'forget', label: t('evo.forget'), danger: true, disabled: evoBusy, onClick: function () { setModal({ type: 'evo-delete', entry: e }) } },
            ]
            return React.createElement(ListRow, {
              key: e.id,
              dots: [React.createElement(StatusDot, { key: 'd', tone: tone === 'ok' ? 'ok' : tone === 'warn' ? 'warn' : 'idle', title: enabled ? t(statusKey) : t('evo.tag.off') })],
              name: title,
              nameAfter: React.createElement('span', { className: 'dsm-qty' }, t('memory.size.tokens', { count: Number(e.tokens) || 0 })),
              tag: kindTag,
              meta: metaBits.length ? metaBits : undefined,
              metaTitle: e.pendingReason || reviewTip || undefined,
              // 候选行右侧是「查看」：先读正文再决定要不要它 —— 确认一条没看过的记忆是盲签，
              // 而它会进入之后每一次对话的上下文。生效行是开关，与记忆行同一语义：
              // 关 = 不再注入，条目保留。
              side: pending
                ? React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: evoBusy, onClick: function () { openEvolutionReview(e) } }, t('evo.review.open'))
                : React.createElement(Switch, {
                  on: enabled,
                  disabled: evoBusy,
                  label: (enabled ? t('evo.disable') : t('evo.enable')) + ' ' + title,
                  onClick: function () { toggleEvolutionEnabled(e.id, !enabled) },
                }),
              actions: [React.createElement(RowMenu, {
                key: 'menu',
                label: t('evo.menu', { name: title }),
                items: menuItems,
              })],
            })
          }

          /** 复习时间的本地显示；无效时间不显示，避免界面出现 Invalid Date。 */
          function evoTimeText(at) {
            var d = new Date(at)
            return isNaN(d.getTime()) ? '' : d.toLocaleString()
          }
          /**
           * 行内时间：当天只给时分，跨天补上日期。
           *
           * 只写时分会把前几天的记录显示成和今天一模一样的一串数字 —— 那正是「最近」这一列
           * 最容易读错的地方（用户 2026-11-11 实测）。
           */
          function evoTimeShort(at) {
            var d = new Date(at)
            if (isNaN(d.getTime())) return ''
            var hhmm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            var now = new Date()
            var sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
            if (sameDay) return hhmm
            var md = (d.getMonth() + 1) + '-' + d.getDate()
            return d.getFullYear() === now.getFullYear() ? md + ' ' + hhmm : d.getFullYear() + '-' + md + ' ' + hhmm
          }

          /**
           * 后台复习：最近学到的条目 + 失败项。
           *
           * 复习完全在后台跑，用户唯一的观察窗口就是「学到了什么」。只报失败数字会让
           * 「开了开关但什么都没学」和「这几轮确实没什么可记」长得一模一样。
           */
          function renderEvolutionReview() {
            if (!evoQueue) return null
            var s = evoQueue.stats || {}
            var failed = Number(s.failed) || 0
            var dead = Number(s.dead) || 0
            var orphan = Number(s.orphan) || 0
            var recent = evoQueue.recent || []
            var busy = !!evoQueue.busy
            var seen = {}
            var learned = []
            recent.forEach(function (run) {
              (run.learnedItems || []).forEach(function (item) {
                var id = String(item.id || '')
                if (id !== '' && seen[id]) return
                if (id !== '') seen[id] = true
                // 只留**现在还留着**的条目（用户 2026-11-11）：归档、已取代、已删除的都是
                // 历史，它们在「已学」里也算过一遍，再挂在这里只会越积越多。
                var cur = (evo.entries || []).find(function (x) { return x.id === id })
                if (cur === undefined) return
                var st = String(cur.status || '')
                if (st !== 'candidate' && st !== 'active' && st !== 'core' && st !== 'playbook') return
                learned.push({ item: item, at: run.at })
              })
            })
            learned = learned.slice(0, 5)
            var lastAt = recent.length > 0 ? recent[0].at : ''

            // orphan 也算失败：episode 文件没了，这条永远不会自己好，但用户得看得见
            // （它不进 failed/dead 计数，只出现在这份列表里）。
            var failures = (evoQueue.items || []).filter(function (x) {
              return x.status === 'failed' || x.status === 'dead' || x.status === 'orphan'
            })
            var emptyLine = null
            if (learned.length === 0) {
              if (recent.length > 0) emptyLine = t('evo.review.nothing')
              else if (failures.length === 0) emptyLine = t('evo.review.empty')
            }
            // 学到的那几行默认收起（用户 2026-11-11）：它是**历史**，不是待办。开着只会让
            // 「学习记录」这张卡越翻越长，而真正需要动手的是下面的失败项 —— 那一块不折叠。
            var reviewOpen = collapsed['evo:review'] === true
            return React.createElement('div', { className: 'dsm-evo-review' },
              // 标题行在框外（与学习频率同版式）：左边是可折叠的标题，右边是最近时间与重试。
              React.createElement('div', { className: 'dsm-evo-review-head' },
                React.createElement('button', {
                  type: 'button', className: 'dsm-evo-section-title dsm-evo-review-toggle',
                  'aria-expanded': reviewOpen && learned.length > 0,
                  disabled: learned.length === 0,
                  onClick: function () { toggleCollapse('evo:review', !reviewOpen) },
                },
                  learned.length > 0 ? React.createElement(CaretIcon, { key: 'caret', open: reviewOpen, className: 'dsm-evo-review-caret' }) : null,
                  t('evo.queue.title')),
                lastAt ? React.createElement('span', { className: 'dsm-help' }, t('evo.review.last', { time: evoTimeText(lastAt) })) : null,
                (failed + dead + orphan > 0)
                  ? React.createElement('button', {
                      type: 'button',
                      className: 'dsm-btn dsm-btn-quiet',
                      disabled: busy,
                      onClick: function () { replayEvolution() },
                    }, busy ? t('evo.queue.busy') : t('evo.queue.retryAll'))
                  : null),
              // 有列表或空态才画框：收起时只剩标题行，别留一个空框。
              (learned.length > 0 && reviewOpen) || emptyLine
                ? React.createElement('div', { className: 'dsm-evo-box' },
                learned.length > 0 && reviewOpen
                  ? React.createElement('div', { className: 'dsm-evo-review-list' },
                      learned.map(function (row, i) {
                        var item = row.item
                        // 合并进已有条目时，learn 返回的是旧 id；标题以列表里的当前名为准，
                        // 否则会出现「复习记录里的名字」和「记忆列表里的名字」不一样。
                        var hit = (evo.entries || []).find(function (x) { return x.id === item.id })
                        var title = hit ? evolutionNameOf(hit)
                          : (String(item.title || '').trim() || evolutionNameOf({ oneLine: item.text, id: item.id }))
                        var body = String(item.text || '').trim()
                        // 状态取**现在**的，不取学习当时的：`learnedItems` 是那一刻的快照，
                        // 之后确认 / 否决 / 删除都不会回写它。上面的过滤已经只放行
                        // candidate / active / core / playbook 四种，这里只剩「待确认」与「生效」。
                        var nowStatus = hit ? String(hit.status || '') : ''
                        var statusKey = nowStatus === 'candidate' ? 'evo.tag.candidate' : 'evo.tag.active'
                        var statusTone = nowStatus === 'candidate' ? 'dsm-tag-warn' : 'dsm-tag-on'
                        return React.createElement('div', { key: String(item.id || '') + ':' + i, className: 'dsm-evo-review-row' },
                          React.createElement('div', { className: 'dsm-evo-review-main' },
                            React.createElement('span', { className: 'dsm-evo-review-title' }, title),
                            body !== '' && body !== title
                              ? React.createElement('span', { className: 'dsm-evo-review-body', title: body }, body)
                              : null),
                          React.createElement('div', { className: 'dsm-evo-review-meta' },
                            React.createElement('span', { className: 'dsm-tag' }, item.layer === 'global' ? t('evo.scope.global') : t('evo.scope.workspace')),
                            React.createElement('span', { className: 'dsm-tag' + (statusTone !== '' ? ' ' + statusTone : '') }, t(statusKey)),
                            // 类型决定保质期，复习记录里也要显示：否则「这次学到了什么」看不到
                            // 它会不会过一阵被催着复核。旧快照没这个字段，缺失时整格不渲染。
                            (function () {
                              var kk = String(item.kind || '')
                              var label = kk === '' ? '' : t('evo.kind.' + kk)
                              // 字典里没有这个值时 `t` 原样回传键名：宁可不显示，也别摆键名给用户。
                              if (label === '' || label === 'evo.kind.' + kk) return null
                              return React.createElement('span', { className: 'dsm-tag' }, label)
                            })(),
                            React.createElement('span', null, evoTimeShort(row.at))))
                      }))
                  : (emptyLine ? React.createElement('p', { className: 'dsm-evo-review-empty' }, emptyLine) : null))
                : null,
              // 失败项常显、不折叠：它是这一段里唯一需要动手的东西。
              failures.length > 0
                ? React.createElement('div', { className: 'dsm-evo-box dsm-evo-review-fails' },
                    React.createElement('span', { className: 'dsm-help' }, t('evo.queue.failStat', { failed: failed, dead: dead, orphan: orphan })),
                    failures.map(function (x) {
                      var reason = String(x.reason || '')
                      return React.createElement('div', { key: x.id, className: 'dsm-evo-review-row' },
                        React.createElement('div', { className: 'dsm-evo-review-main' },
                          React.createElement('span', { className: 'dsm-evo-review-title dsm-evo-review-fail' },
                            x.status === 'dead' ? t('evo.review.dead')
                              : x.status === 'orphan' ? t('evo.review.orphan')
                                : t('evo.review.fail')),
                          reason ? React.createElement('span', { className: 'dsm-evo-review-body', title: reason }, reason) : null),
                        React.createElement('div', { className: 'dsm-evo-review-meta' },
                          React.createElement('span', null, evoTimeShort(x.at)),
                          // orphan 不给「重试」：它的 episode 文件已经没了，重试只会返回 ok 而
                          // 状态不变 —— 用户会以为按钮坏了，反复点。这里明说只能清掉。
                          x.status === 'orphan'
                            ? React.createElement('span', { className: 'dsm-help' }, t('evo.review.orphanHint'))
                            : React.createElement('button', {
                              type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy,
                              onClick: function () { replayEvolution(x.id) },
                            }, t('evo.review.retry'))))
                    }))
                : null,
              evoQueue.error ? React.createElement(Notice, { kind: 'err', text: evoQueue.error }) : null)
          }


          /** 生效（active/core/playbook）且没被停用的行才算"开"，与场景卡同一读法。 */
          function evolutionOnCount(rows) {
            return rows.filter(function (e) { return (e.status === 'active' || e.status === 'core' || e.status === 'playbook') && e.enabled !== false }).length
          }

          /**
           * 过滤一组自主记忆：搜索命中 + 丢掉已归档 / 已取代，并算出生效数。
           *
           * 已归档不再出现在自主记忆目录里：否决与删除都把正文移进了统一回收站，
           * 恢复入口只有回收站一个，这里不需要第二套。
           */
          function evolutionGroupView(groups) {
            return (groups || []).map(function (g) {
              var rows = g.rows
              // 搜索词与场景卡同源同口径：一行摘要 / id 命中即留（大小写不敏感）。
              if (q !== '') {
                rows = rows.filter(function (e) {
                  var hay = String(e.oneLine || '') + ' ' + String(e.id || '')
                  return hay.toLowerCase().indexOf(q) >= 0
                })
              }
              var live = rows.filter(function (e) { return e.status !== 'archived' && e.status !== 'superseded' })
              return { key: g.key, label: g.label, live: live, on: evolutionOnCount(live) }
            })
          }

          /** 分节线：短线 + 名称(启用/总数) + 长线。计数紧跟名称，用英文小括号。 */
          function renderEvolutionDivider(key, label, on, total) {
            return React.createElement('div', { key: key, className: 'dsm-evo-divider' },
              React.createElement('span', { className: 'dsm-evo-divider-line dsm-evo-divider-line-start' }),
              React.createElement('span', { className: 'dsm-evo-divider-label' },
                React.createElement('span', { className: 'dsm-evo-divider-name' }, String(label || '')),
                React.createElement('span', { className: 'dsm-evo-divider-count' }, '(' + on + '/' + total + ')')),
              React.createElement('span', { className: 'dsm-evo-divider-line' }))
          }

          /**
           * 工作区自主记忆卡。`groups` 是这张卡要展示的工作区分组，组间画分节线。
           * `cardKey` 同时是折叠状态的键。
           *
           * 复用场景卡的骨架（.dsm-source），行沿用 renderEvolutionRow（ListRow）：
           * 名称 + 正文，候选行右侧有「确认」，生效行右侧是开关（关闭只停止注入，否决与删除都进回收站）。
           * 卡头右侧的「设置」开设置弹窗（两层开关 / 风格 / 整理），卡片本身只管展示与逐条操作。
           *
           * 已归档 / 已否决 / 已删除都不在这里：正文已经移进统一回收站，恢复入口只有回收站。
           */
          function renderEvolutionCard(opts) {
            var layerOn = opts.layerOn
            var groups = evolutionGroupView(opts.groups)
            var total = 0
            var onCount = 0
            groups.forEach(function (g) {
              total += g.live.length
              onCount += g.on
            })
            // 一条生效的都没有 → 不渲染：空卡只占空间。
            if (total === 0) return null
            // 默认展开跟总开关走（开 = 这里就是它注入的清单，该一眼能看）；手动收起的以手动为准。
            var openFlag = collapsed[opts.cardKey]
            var baseOpen = openFlag === undefined ? layerOn : openFlag !== true
            var open = baseOpen || q !== ''
            var body = []
            groups.forEach(function (g) {
              if (g.live.length === 0) return
              body.push(renderEvolutionDivider('h:' + g.key, g.label, g.on, g.live.length))
              body = body.concat(g.live.map(function (e) { return renderEvolutionRow(e) }))
            })
            // 总开关开 = 卡照常；关 = 整卡置灰（条目还在盘上，只是不再注入）。
            return React.createElement('div', { key: opts.cardKey, className: 'dsm-source' + (layerOn ? '' : ' dsm-rule-off') },
              React.createElement('div', { className: 'dsm-source-head' },
                React.createElement('button', { type: 'button', className: 'dsm-source-head-main dsm-source-head-stack', 'aria-expanded': open, onClick: function () { toggleCollapse(opts.cardKey, baseOpen) } },
                  React.createElement('span', { className: 'dsm-source-head-line' },
                    React.createElement('span', { className: 'dsm-source-title' }, opts.title),
                    React.createElement('span', { className: 'dsm-count dsm-count-tight' }, t('memory.scene.count', { on: onCount, total: total })))),
                React.createElement('div', { className: 'dsm-source-actions' },
                  React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', onClick: function () { setResult(null); setEvoOpen(true) } }, t('evo.settings')))),
              open ? React.createElement('div', { className: 'dsm-source-body' }, body) : null)
          }

          /** 工作区 hash 的短码：workspaces.json 还没登记这个目录时的显示兜底。 */
          function shortWorkspaceHash(hash) {
            var s = String(hash || '')
            return s === '' ? '?' : s.slice(0, 8)
          }


          /**
           * 工作区记忆卡：`_ws/<hash16>` 下的**用户手写**条目，卡内按工作区分节。
           *
           * 与自主记忆的工作区卡是两张卡：前者是用户自己写的资产（永久、不衰减、不进整理），
           * 后者是 agent 的缓存（会老化、会被合并、会进回收站）。合成一张会让"删掉这条"
           * 在两套语义之间摇摆。
           */
          function renderWorkspaceCard() {
            var groups = (view.wsGroups || []).map(function (g) {
              return { key: g.key, label: g.label, rows: g.rules, on: g.rules.filter(function (r) { return r.enabled !== false }).length }
            })
            var total = 0
            groups.forEach(function (g) { total += g.rows.length })
            if (total === 0) return null
            var cardKey = 'ws:memories'
            var openFlag = collapsed[cardKey]
            var baseOpen = openFlag === undefined ? true : openFlag !== true
            var open = baseOpen || !!q
            var body = []
            groups.forEach(function (g) {
              if (g.rows.length === 0) return
              body.push(renderEvolutionDivider('h:' + g.key, g.label, g.on, g.rows.length))
              body = body.concat(g.rows.map(function (r) { return renderRuleRow(r, true) }))
            })
            var onCount = groups.reduce(function (n, g) { return n + g.on }, 0)
            return React.createElement('div', { key: cardKey, className: 'dsm-source' },
              React.createElement('div', { className: 'dsm-source-head' },
                React.createElement('button', { type: 'button', className: 'dsm-source-head-main dsm-source-head-stack', 'aria-expanded': open, onClick: function () { toggleCollapse(cardKey, baseOpen) } },
                  React.createElement('span', { className: 'dsm-source-head-line' },
                    React.createElement('span', { className: 'dsm-source-title' }, t('memory.card.workspace')),
                    React.createElement('span', { className: 'dsm-count dsm-count-tight' }, t('memory.scene.count', { on: onCount, total: total })))),
                React.createElement('div', { className: 'dsm-source-actions' },
                  React.createElement('button', { type: 'button', className: 'dsm-btn dsm-btn-quiet', disabled: busy || anyLocked, onClick: function () { openCreateWorkspace() } }, t('memory.scene.new')))),
              open ? React.createElement('div', { className: 'dsm-source-body' }, body) : null)
          }

          /**
           * 在「这个项目」下新建一条工作区记忆。
           *
           * 落点取**这张卡当前显示的分组**，而不是 `curWorkspace.group`：后者来自
           * `evo.status.workspace`（自主记忆那条链路），拿不到时为 null —— 那时点按钮
           * 只会静默什么都不做。卡上已经有分组了，直接用它最稳。
           */
          function openCreateWorkspace() {
            var group = (curWorkspace && curWorkspace.group) || ''
            if (group === '') {
              // 退到卡上实际显示的第一组：它一定对应一个真实的 `_ws/<hash>` 目录。
              var ws = view.wsGroups || []
              for (var i = 0; i < ws.length; i++) {
                var k = String((ws[i] && ws[i].key) || '')
                if (k.indexOf('_ws/') === 0) { group = k; break }
              }
            }
            if (group === '') {
              // Notice 读的是 `text`（`error` 字段不会显示），用错键会让这次点击完全没反馈。
              setResult({ ok: false, text: t('memory.workspace.noCwd') })
              return
            }
            setEditor(draftForCreate(group))
            // 只设 editor 不开弹窗，点了什么也不会发生 —— 编辑器是模态框，必须显式打开。
            setModal({ type: 'editor' })
          }

          /**
           * 自主记忆的工作区卡：所有工作区合成一张，卡内按工作区名称分节。
           * 别的仓库的条目只展示，不会注入当前对话。
           */
          function renderEvolutionCards() {
            if (sceneFilter !== '') return []
            var all = evo.entries || []
            var currentHash = (evo.status && evo.status.workspace && evo.status.workspace.hash) || ''
            // 当前工作区可能还没写进 workspaces.json（从没拨过开关）：status 会按 cwd 给个名字。
            var currentLabel = (evo.status && evo.status.workspace && evo.status.workspace.label) || ''
            var groups = []
            var byHash = {}
            all.forEach(function (e) {
              if (e.layer !== 'workspace') return
              var hash = String(e.workspace || '')
              var group = byHash[hash]
              if (group === undefined) {
                group = byHash[hash] = { key: hash || 'unknown', rows: [], label: '' }
                groups.push(group)
              }
              group.rows.push(e)
              if (group.label === '') group.label = String(e.workspaceLabel || '')
            })
            groups.forEach(function (group) {
              if (group.label === '' && group.key === (currentHash || 'unknown')) group.label = currentLabel
            })
            // 当前对话的工作区排最前；其余按名称排，没有名称的按 hash。
            groups.sort(function (a, b) {
              var aCur = a.key === (currentHash || 'unknown')
              var bCur = b.key === (currentHash || 'unknown')
              if (aCur && !bCur) return -1
              if (bCur && !aCur) return 1
              return a.label.localeCompare(b.label) || a.key.localeCompare(b.key)
            })
            groups.forEach(function (group) {
              if (group.label === '') group.label = shortWorkspaceHash(group.key === 'unknown' ? '' : group.key)
            })
            // 一张「自主记忆」卡，卡内两节：全局 → 各工作区。
            //
            // 全局自主**不并进「全局记忆」卡**：自主记忆是 agent 自己的缓存，与用户手写的
            // 全局记忆是两类东西（一个会老化、会被合并、进回收站；一个永久、不衰减）。
            // 并进用户那张卡会让「删掉这条」在两套语义之间摇摆，用户也看不出这条是谁写的。
            var globalRows = all.filter(function (e) { return e.layer === 'global' })
            var cardGroups = [{ key: 'global', label: t('memory.auto.global'), rows: globalRows }].concat(groups)
            var wsCard = renderEvolutionCard({
              cardKey: 'auto:workspace',
              title: t('evo.title'),
              layerOn: evoGlobalOn || evoWorkspaceOn,
              groups: cardGroups,
            })
            return wsCard ? [wsCard] : []
          }

          /**
           * 自主记忆设置弹窗（清单已搬到记忆页签上，这里只留**设置**）。
           *
           * 只有「总开关 + 一行数字 + 笔记风格 + 本地整理 + 后台失败重试」。确认弹窗走
           * `modal` 那个槽，与 `evoOpen` 分开存，才能叠在它上面而不把整块关掉。
           */
          /**
           * 笔记风格的本地编辑态。
           *
           * 预设与已保存的自定义档点一下就生效；新建 / 编辑自定义档走表单，必须点「保存」
           * 才写入 —— 空表单不能把当前选择打回默认档。
           */

