        // 「工具」设置页：一个侧栏项，内部 tab 切换 场景 / MCP / 技能 / 子智能体 / 提示词 / 记忆 / 会话。
        function ToolsSection() {
          // 先问服务端这次是完整模式还是仅更新模式。服务端按宿主版本判定；客户端不自己猜。
          var modeState = React.useState(hostModeProbe.mode)
          var hostMode = modeState[0], setHostMode = modeState[1]
          React.useEffect(function () {
            if (hostModeProbe.mode !== null) return undefined
            var alive = true
            apiCall('host-mode', {}).then(function (r) {
              var mode = r && r.ok && r.mode === 'update-only' ? 'update-only' : 'full'
              hostModeProbe.mode = mode
              if (r && r.ok) hostModeProbe.info = r
              if (alive) setHostMode(mode)
            }).catch(function () {
              // 路由读不到时退回完整模式：此时完整面板也会各自报错，但不会把正常宿主误锁成只读。
              hostModeProbe.mode = 'full'
              if (alive) setHostMode('full')
            })
            return function () { alive = false }
          }, [])
          var tabState = React.useState('scenes')
          var active = tabState[0], setActive = tabState[1]
          // 把切页签的能力登记给模块作用域：任何页面里的「填写令牌」按钮都走这里跳过来
          // （页签状态在本组件里，而那个按钮长在页面内部，注册表是唯一不跨作用域引用的通路）。
          // 只有**面板内部**那几个调用点走它 —— 横幅那颗键改走自包含弹窗（见 40 片
          // openTokenDialog），所以这里不再需要消费"寄存的页签请求"。
          React.useEffect(function () {
            navigateToTab = setActive
            return function () { if (navigateToTab === setActive) navigateToTab = null }
          }, [])
          var sectionRef = React.useRef(null)
          var headRef = React.useRef(null)
          var scrollHostRef = React.useRef(null)
          // 页签条下缘的位置随「作用域行」是否换行 / 是否多出警告行而变：技能页的组头
          // 要吸在页签下缘（`.dsm-source-head-pin` 的 top），所以把整个粘附头的实时
          // 高度写成变量，CSS 用它算 top —— 写死像素会在窄一点的面板里把组头藏进头里。
          React.useEffect(function () {
            var section = sectionRef.current
            var head = headRef.current
            if (!section || !head) return undefined
            var sync = function () { section.style.setProperty('--dsm-head-h', head.offsetHeight + 'px') }
            sync()
            var ro = typeof ResizeObserver === 'function' ? new ResizeObserver(sync) : null
            if (ro) ro.observe(head)
            return function () {
              if (ro) ro.disconnect()
              section.style.removeProperty('--dsm-head-h')
            }
          }, [])
          React.useLayoutEffect(function () {
            // 设置宿主的真正滚动容器，而不是 body：不同页签内容高度不同，
            // 让滚动条按需出现会改变 options 宽度，页签/GitHub 随之左右跳动。
            //
            // ⚠️ 必须**向上查找**而不是固定跳两级：`.dsm-panel-head` 的 position:sticky
            // 依赖祖先链上没有被 overflow 裁剪的层，宿主 DOM 结构一变，「上两级」就可能
            // 指到非滚动容器（sticky 随之失效，页签被内容滚走）。
            var section = sectionRef.current
            if (!section) return undefined
            // 宿主把滚动放在视口上时（找不到祖先滚动容器），装订线只能挂在 html 上：
            // 加一个类、卸载时撤掉 —— 不是一条常驻的全局规则。
            document.documentElement.classList.add('dsm-scroll-stable')
            var hosts = []
            var node = section.parentElement
            while (node && node !== document.body) {
              var oy = window.getComputedStyle(node).overflowY
              if (oy === 'auto' || oy === 'scroll') hosts.push(node)
              node = node.parentElement
            }
            // 找不到（宿主换了实现）→ 退回原来的「上两级」，保持兼容。
            if (!hosts.length) {
              var fallback = section.parentElement && section.parentElement.parentElement
              if (fallback) hosts.push(fallback)
            }
            if (!hosts.length) return function () { document.documentElement.classList.remove('dsm-scroll-stable') }
            hosts.forEach(function (h) { h.classList.add('dsm-settings-scroll-host') })
            var scrollHost = null
            hosts.forEach(function (h) {
              if (!scrollHost && (h.scrollHeight > h.clientHeight || h.scrollTop > 0)) scrollHost = h
            })
            scrollHostRef.current = scrollHost || hosts[0]
            return function () {
              hosts.forEach(function (h) { h.classList.remove('dsm-settings-scroll-host') })
              scrollHostRef.current = null
              document.documentElement.classList.remove('dsm-scroll-stable')
            }
          }, [])
          React.useEffect(function () {
            var host = scrollHostRef.current
            if (host) host.scrollTop = 0
          }, [active])
          var page = active === 'scenes' ? React.createElement(ScenesPage, { t: t })
            : active === 'mcp' ? React.createElement(MCPPage, { t: t, timer: ctx })
            : active === 'skills' ? React.createElement(SkillManagerSection, { t: t })
            : active === 'subagents' ? React.createElement(SubagentsPage, { t: t })
            : active === 'prompts' ? React.createElement(PromptsPage, { t: t })
            : active === 'memory' ? React.createElement(MemoryPage, { t: t })
            : active === 'compat' ? React.createElement(CompatPage, { t: t })
            : React.createElement(SessionsPage, { t: t })
          // 页签（[key, 显示名]，顺序即渲染顺序；选项只有一份，键位处理与渲染不会走岔）。
          var TABS = [['scenes', t('tabs.scenes')], ['mcp', 'MCP'], ['skills', t('tabs.skills')], ['subagents', t('tabs.subagents')], ['prompts', t('tabs.prompts')], ['memory', t('tabs.memory')], ['sessions', t('tabs.sessions')], ['compat', t('tabs.compat')]]
          // 方向键在页签间移动焦点。这不是锦上添花：非活动页签 tabIndex=-1（roving），
          // 没有方向键的话键盘用户只能 Tab 到当前这一个页签，别的都到不了。
          var onTabKeyDown = function (e) {
            var i = TABS.map(function (x) { return x[0] }).indexOf(active)
            if (i < 0) return
            var next = e.key === 'ArrowRight' ? (i + 1) % TABS.length
              : e.key === 'ArrowLeft' ? (i + TABS.length - 1) % TABS.length
                : e.key === 'Home' ? 0
                  : e.key === 'End' ? TABS.length - 1
                    : -1
            if (next < 0) return
            var nextTab = TABS[next]
            if (!nextTab) return
            e.preventDefault()
            setActive(nextTab[0])
            var el = document.getElementById('dsm-tab-' + nextTab[0])
            if (el && el.focus) el.focus()
          }
          // 键盘导航第一步：`/` 聚焦当前页的搜索框、Esc 清空它 —— 只做这两个键。
          //
          // 为什么挂在 `section` 上而不是 `window`：本插件只是宿主设置面板里的一个块，
          // 全局监听会抢走宿主自己的键。挂在根上则只覆盖我们自己的 UI（焦点落在哪一页
          // 就筛哪一页），也不需要在 effect 里管监听器的增删。
          var onSectionKeyDown = function (e) {
            var el = e.target
            if (!el || typeof el.closest !== 'function') return
            // 弹窗开着时整个放行：Esc 关窗与 Tab 焦点陷阱由 Modal 自己处理（见 trapModalFocus）。
            if (el.closest('.dsm-modal')) return
            if (e.key === '/') {
              // 焦点已在任意文本控件里 → `/` 是用户要打的字符，不是快捷键。
              if (el.closest('input, textarea, select, [contenteditable]')) return
              var boxes = sectionRef.current ? sectionRef.current.querySelectorAll('input.dsm-search') : []
              for (var i = 0; i < boxes.length; i += 1) {
                // 只挑真正可见的那个：MCP 页的弹窗里还藏着一枚搜索框，聚焦到
                // `display:none` 的子树里等于把焦点弄丢（用户只会觉得"按了没反应"）。
                var box = /** @type {HTMLInputElement} */ (boxes[i])
                if (box.offsetParent !== null) { e.preventDefault(); box.focus(); return }
              }
              return
            }
            if (e.key !== 'Escape') return
            var search = /** @type {HTMLInputElement} */ (el.closest('input.dsm-search'))
            // 已经是空的就不拦：让这次 Esc 继续往宿主冒（关设置窗口），别让快捷键吃掉别的行为。
            if (!search || !search.value) return
            // 清空要走原生 setter 再复演一次 input 事件：直接改 `search.value` 不触发 React 的
            // onChange，界面上看着清了、过滤条件还留着（列表仍是筛过的）。
            var desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
            if (!desc || !desc.set) return
            e.preventDefault()
            desc.set.call(search, '')
            search.dispatchEvent(new Event('input', { bubbles: true }))
          }
          // 模式还没回来时先不给完整面板：仅更新宿主上它会把十几个管理 op 全打一遍 404。
          if (hostMode === null) {
            return React.createElement('section', { className: 'dsm-section' },
              React.createElement('div', { className: 'dsm-feedback' }, t('updateOnly.checking')))
          }
          if (hostMode === 'update-only') return React.createElement(UpdateOnlySection, null)
          // 子节点用**带 key 的数组**给（而不是并列的三个实参）：并列实参会退化成按位置
          // 认子节点，令牌提示一出现/消失就把 `page` 换一个位置 → React 把整页卸载重挂
          // （页面状态与列表全丢，看起来像"页面自己刷新了"）。带 key 之后位置永远稳定。
          return React.createElement('section', { ref: sectionRef, className: 'dsm-section', onKeyDown: onSectionKeyDown }, [
            // 会话作用域 + 页签共用一个粘附头：往下滚时两行一起钉住（用户 2026-10-20：
            // 「下滑下拉框就消失，应该固定住」）。作用域行在下拉之上（决策 1）：它是
            // "整个面板正在编辑哪一层"，与当前是哪一页无关。
            React.createElement('div', { key: 'head', ref: headRef, className: 'dsm-panel-head' }, [
              React.createElement(ScopeBar, { key: 'scope', t: t }),
              React.createElement('div', { key: 'tabs', className: 'dsm-tabs-shell' },
                React.createElement('div', { className: 'dsm-tabs', role: 'tablist', 'aria-label': t('nav.title'), onKeyDown: onTabKeyDown },
                  TABS.map(function (entry) {
                    var key = entry[0], label = entry[1], on = active === key
                    return React.createElement('button', {
                      key: key,
                      type: 'button',
                      role: 'tab',
                      id: 'dsm-tab-' + key,
                      'aria-selected': on,
                      'aria-controls': 'dsm-tabpanel',
                      tabIndex: on ? 0 : -1,
                      className: 'dsm-tab' + (on ? ' dsm-tab-active' : ''),
                      onClick: function () { setActive(key) },
                      title: label,
                    }, label)
                  }))),
              // 检查更新 / GitHub / 版本号这一簇挂在**粘附头**下，不挂在页签容器里（0.21.2）：
              // 它要跨"作用域行 + 页签行"两行贴住面板右上角 —— 新键在 GitHub 图标上面，
              // 又都在这一栏最右边（用户 2026-10-22 的定位）。跨两行只有头的网格排得出来，
              // 塞进 `.dsm-tabs-shell` 就只能挤在页签那一行里。
              React.createElement(FeedbackLinks, { key: 'links' })]),
            // 令牌提示的**页面级**那一份：放在页签下面、页面内容上面。位置固定在入口组件里，
            // 与"当前是哪一页、那一页怎么渲染错误"无关 —— 谁拿到这句话谁渲染，就必然有地方漏
            // （用户实测：十来个弹窗里有的没提示、有提示的没有跳转按钮）。
            // 有弹窗打开时它让位（那一份由 Modal 渲染），这里就不再出现。
            React.createElement(TokenGateNotice, { t: t, key: 'gate', pageLevel: true }),
            // 页容器：`aria-controls` 得指向一个真实存在的元素（只有当前页在树上，但 id 恒在）。
            // 这层 div 是纯承载，不设样式也不设 container-type —— 布局仍由 .dsm-section 决定。
            React.createElement('div', { key: 'page', role: 'tabpanel', id: 'dsm-tabpanel', 'aria-labelledby': 'dsm-tab-' + active },
              React.cloneElement(page, { key: 'page' })),
          ])
        }
        slots.inject('settings.section', () => slots.register(
          { name: 'settings.section', id: SETTINGS_SECTION_ID, order: 16, label: function () { return t('nav.title') }, locale: NS },
          () => React.createElement(ToolsSection)
        ))
