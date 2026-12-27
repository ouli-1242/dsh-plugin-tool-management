        // 顶部栏右上角那一行（0.21.2）：版本号 · 检查更新 · GitHub，横排贴住作用域行右端。
        //
        // 用户 2026-10-22 提案：「检查更新能放在 GitHub 图标上吗，用户点击检查更新就知道有没有
        // 新版本」→ 澄清「是 GitHub 图标**上面**……这一栏的最右边」→ 再定「GitHub 图标也上去
        // 并排」→ 最后定「统一一个图标显示就可以了，不必有版本更新时增加『更新』二字」。
        // 所以最终形态是一行三件：
        //   · 版本号（小灰字，最左）——回答"我现在装的是哪个版本"；
        //   · 更新键——**永远只是那一颗向上箭头的图标**，有没有新版本都不变宽、不改字；
        //     有新版本只在右上角多一个红点；
        //   · GitHub 图标——原样保留，仓库入口一个都不能少。
        //
        // 交互约定：
        //   · 没有更新时点击 = 查一次（只读 op `update-status` + `refresh:true`）；
        //   · 有更新时点击 = 打开升级卡。官方 pluginManager 在场且 `canInstall` 为真时
        //     直接调用 `update-install`（宿主 `pluginManager.updateBundle`）安装固定版本；
        //     否则退回复制固定版本的 CLI 命令，不出现 `@latest`。
        //   · 检查结论用 toast 说（一句话结论，不必弹窗）；只有要升级时才弹卡。
        //
        // 结果存**会话级**（`updateProbe`）：设置面板每次打开都会重挂本组件，重挂不该把
        // 「更新」抹掉，也不该每次都去读一遍盘。
        var updateProbe = { info: null, asked: false }
        // 宿主模式（完整 / 仅更新）与首次判定结果。会话级缓存：设置面板每次打开都会重挂，
        // 重挂不该重新探测；宿主换版本要重启，那时页面本来就会重载。
        /** @type {{ mode: string | null, info: any }} */
        var hostModeProbe = { mode: null, info: null }

        function FeedbackLinks() {
          var st = React.useState({ busy: false, info: updateProbe.info })
          var state = st[0], setState = st[1]
          var co = React.useState(false)
          var cardOpen = co[0], setCardOpen = co[1]
          var cp = React.useState(false)
          var copied = cp[0], setCopied = cp[1]
          var ib = React.useState(false)
          var installBusy = ib[0], setInstallBusy = ib[1]
          var ie = React.useState(null)
          var installError = ie[0], setInstallError = ie[1]
          var ir = React.useState(null)
          var installResult = ir[0], setInstallResult = ir[1]
          var busy = state.busy === true
          var info = state.info
          var hasUpdate = !!info && String(info.status || '') === 'update-available'
          var targetVersion = String((info && info.bestCompatible) || '')
          var canInstall = hasUpdate && !!info && info.canInstall === true
          // 服务端按当前 profile 拼好的命令；缓存读数读到 old cache 时也会重建（见 update-check.ts）。
          var command = String((info && info.command) || '')

          // 只改给到的字段：补读数 / 检查两路异步回填不能互相覆盖。
          var patch = function (next) { setState(function (prev) { return Object.assign({}, prev, next) }) }

          // 挂载时补一次缓存读数（不带 refresh）：服务端启动时预热过，这一次通常零网络，
          // 只是把盘上 `update-check.json` 的结论先摆上来。读不到 = 少一个「更新」标记，不报错。
          React.useEffect(function () {
            if (updateProbe.asked) return undefined
            updateProbe.asked = true
            var alive = true
            apiCall('update-status', {}).then(function (r) {
              if (!r || !r.ok) return
              updateProbe.info = r
              // 用户已经自己点过一次（拿到的是更新的结果）就不覆盖。
              if (alive) setState(function (prev) { return prev.info ? prev : Object.assign({}, prev, { info: r }) })
            }).catch(function () { /* 静默：这个标记只是便利，不是结论 */ })
            return function () { alive = false }
          }, [])

          var check = function () {
            if (busy) return
            patch({ busy: true })
            // `refresh:true`：点这一下就是要一个**现在**的答案。读 12 小时前的缓存等于骗人
            // ——「已是最新」可能是在某个版本发布之前算出来的。
            apiCall('update-status', { refresh: true }).then(function (r) {
              if (!r || !r.ok) throw new Error(String((r && r.error) || t('compat.update.unknown')))
              updateProbe.info = r
              patch({ busy: false, info: r })
              var s = String(r.status || 'unknown')
              showPluginToast(updateStatusText(r, t), s === 'up-to-date' ? 'ok' : 'warn')
            }).catch(function (e) {
              patch({ busy: false })
              showPluginToast(t('update.failed', { error: errMsg(e) }), 'err')
            })
          }

          /**
           * 复制升级命令。命令由服务端按当前 profile 拼好（固定版本），这里只负责放进剪贴板。
           * 剪贴板不可用时命令仍显示在卡里，用户可以直接选中复制。
           */
          var copyCommand = function () {
            if (command === '') return
            var done = function () {
              setCopied(true)
              showPluginToast(t('update.install.copied'), 'ok')
            }
            var fail = function () { showPluginToast(t('update.install.copyFailed'), 'err') }
            try {
              if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                navigator.clipboard.writeText(command).then(done, fail)
                return
              }
            } catch (e) { /* 落到下面的失败提示 */ }
            fail()
          }

          /**
           * 通过官方 pluginManager 安装固定版本。成功后不自动刷新整页：新版本可能已由 HMR
           * 加载，页面重载交给用户（或宿主重连）决定；失败把原因留在卡里。
           */
          var runInstall = function () {
            if (installBusy || !canInstall) return
            setInstallError(null)
            setInstallResult(null)
            setInstallBusy(true)
            apiCall('update-install', { version: targetVersion }).then(function (r) {
              if (!r || r.ok !== true) throw new Error(String((r && r.error) || t('update.install.failed')))
              setInstallResult(r)
              showPluginToast(t('update.install.done', { version: String(r.to || targetVersion) }), 'ok')
            }).catch(function (e) {
              setInstallError(errMsg(e))
              showPluginToast(t('update.install.failedWith', { error: errMsg(e) }), 'err')
            }).then(function () { setInstallBusy(false) })
          }

          var onUpdateClick = function () {
            if (busy) return
            if (hasUpdate) { setCopied(false); setInstallError(null); setCardOpen(true); return }
            check()
          }

          // 标题就是"这一下会做什么"：没答案时"查一次"，有答案时"再查一遍"，
          // 有更新时"立即更新"或"查看升级方式"。
          var tip = busy ? t('update.checking')
            : hasUpdate ? updateStatusText(info, t) + ' · ' + (canInstall ? t('update.action') : t('update.install.open'))
              : info ? updateStatusText(info, t) + ' · ' + t('update.recheck')
                : t('update.check')
          var label = hasUpdate ? t('update.action') : t('update.check')
          return React.createElement(React.Fragment, null,
            React.createElement('div', { className: 'dsm-feedback-links' },
              // 版本号在最左：它回答的是"我现在装的是哪个版本"，与右边两颗键各自回答的问题不同，
              // 所以不并进按钮文字里（并进去就成了"要变成哪个版本"，两件事会混）。
              React.createElement(VersionBadgeComponent, null),
              React.createElement('button', {
                type: 'button',
                // 永远是同一颗图标键（用户 2026-10-22：不必在有更新时多出「更新」二字）——
                // 有更新只多一个红点，宽度不变，这一行也就不会因为状态变化而抖一下。
                className: 'dsm-feedback-link dsm-feedback-check' + (busy ? ' dsm-feedback-link-busy' : ''),
                'aria-label': label,
                'aria-busy': busy ? 'true' : 'false',
                title: tip,
                onClick: onUpdateClick,
              },
                React.createElement(UpdateMark16, null),
                hasUpdate ? React.createElement('span', { className: 'dsm-feedback-dot', 'aria-hidden': 'true' }) : null),
              React.createElement('a', {
                className: 'dsm-feedback-link',
                href: 'https://github.com/ouli-1242/dsh-plugin-tool-management',
                target: '_blank',
                rel: 'noreferrer',
                'aria-label': t('link.project'),
                title: t('link.project'),
              },
                React.createElement(GithubMark16, null))),
            cardOpen ? React.createElement(Modal, { t: t,
              title: t('update.install.title', { version: targetVersion }),
              closeLabel: t('btn.close'),
              onClose: function () { setCardOpen(false) },
              className: 'dsm-modal-sm',
            },
              React.createElement('p', { className: 'dsm-help' }, canInstall
                ? t('update.install.hostBody', { current: String((info && info.current) || '?'), version: targetVersion })
                : t('update.install.body', { current: String((info && info.current) || '?'), version: targetVersion })),
              canInstall && installError ? React.createElement('div', { className: 'dsm-feedback dsm-error', role: 'alert' }, t('update.install.failedWith', { error: installError })) : null,
              canInstall && installResult ? React.createElement('div', { className: 'dsm-feedback dsm-warning' }, t('update.install.done', { version: String(installResult.to || targetVersion) })) : null,
              command !== ''
                ? React.createElement('pre', { className: 'dsm-code' }, command)
                : React.createElement('p', { className: 'dsm-help' }, t('update.install.noCommand')),
              !canInstall ? React.createElement('div', { className: 'dsm-feedback dsm-warning' }, t('update.install.after')) : null,
              React.createElement('div', { className: 'dsm-modal-actions' },
                React.createElement('button', {
                  type: 'button', className: 'dsm-btn dsm-btn-secondary',
                  onClick: function () { setCardOpen(false) },
                }, t('btn.close')),
                command !== '' ? React.createElement('button', {
                  type: 'button', className: canInstall ? 'dsm-btn dsm-btn-quiet' : 'dsm-btn',
                  disabled: installBusy,
                  onClick: copyCommand,
                }, copied ? t('update.install.copied') : t('update.install.copy')) : null,
                canInstall && !installResult ? React.createElement('button', {
                  type: 'button', className: 'dsm-btn', disabled: installBusy,
                  onClick: runInstall,
                }, installBusy ? t('update.install.running') : t('update.install.run')) : null))
              : null)
        }

        /**
         * 仅更新模式：宿主版本不在完整功能范围内时，设置面板只剩版本号、升级键与一句说明。
         *
         * 不渲染页签与任何管理页：服务端在这条模式里只注册了 `update-status` / `plugin-version`，
         * 其余 op 会 404；先渲染再报错只会让用户以为功能坏了。
         */
        function UpdateOnlySection() {
          /** @type {any} */
          var info = hostModeProbe.info || {}
          var host = String(info.hostVersion || info.host || '?')
          var supported = String(info.supportedHostRange || '')
          var verifiedVersions = Array.isArray(info.verifiedVersions) && info.verifiedVersions.length
            ? info.verifiedVersions.map(String)
            : (info.verifiedVersion ? [String(info.verifiedVersion)] : [])
          var verified = verifiedVersions.join(' / ')
          return React.createElement('section', { className: 'dsm-section' }, [
            React.createElement('div', { key: 'head', className: 'dsm-panel-head' },
              React.createElement(FeedbackLinks, null)),
            React.createElement('div', { key: 'notice', className: 'dsm-feedback dsm-warning' }, [
              React.createElement('p', { key: 'title', className: 'dsm-help' },
                React.createElement('strong', null, t('updateOnly.title'))),
              React.createElement('p', { key: 'body', className: 'dsm-help' },
                t('updateOnly.body', { host: host, supported: supported, verified: verified })),
            ]),
          ])
        }
