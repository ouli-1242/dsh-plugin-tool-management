// 跨页共用的纯展示与接口辅助（工厂作用域）：错误文案翻译、技能页 callApi、同步告警与来源显示名。
// 只接收参数（含 t），不捕获 apply 内的任何状态。

    function translateError(t, payload) {
      // HTTP 层抛的 Error 还带 code/params，声明里没有这两个字段。
      if (payload instanceof Error && !(/** @type {any} */ (payload)).code) return payload.message;
      if (payload && typeof payload === "object") {
        if (payload.code) { var params = Object.assign({}, payload.params || {}); if (params.action) params.action = translateOrFallback(t, "action." + params.action, params.action); var translated = t(payload.code, params); if (typeof translated === "string" && translated !== payload.code) return translated; }
        if (payload.error !== undefined) return translateError(t, payload.error); if (payload.message !== undefined) return String(payload.message);
      }
      return String(payload == null ? "" : payload);
    }
    var OP_BY_PATH = { "/state": "skill-state", "/enable": "skill-enable", "/disable": "skill-disable",
  "/prefer": "skill-prefer", "/unprefer": "skill-unprefer",
  "/source-enable": "skill-source-enable", "/source-disable": "skill-source-disable",
  // 「移除来源 / 恢复读取」两个按钮曾经打的是这两个路径，但映射表里没有它们 ——
  // callApi 直接 reject("unknown action")，弹窗又 catch 掉了，按钮点下去毫无反应。
  "/source-remove": "skill-source-remove", "/source-restore": "skill-source-restore",
  "/delete": "skill-delete", "/trash-restore": "skill-trash-restore", "/trash-delete": "skill-trash-delete",
  "/detail": "skill-detail", "/create": "skill-create", "/import": "skill-import",
  "/upload": "skill-upload", "/browse": "skill-browse" };
function callApi(path, options) {
  var op = OP_BY_PATH[path];
  if (!op) return Promise.reject({ error: "unknown action: " + path });
  var args = {};
  if (options && typeof options.body === "string") { try { args = JSON.parse(options.body) || {}; } catch (e) { args = {}; } }
  return apiCall(op, args).then(function (payload) {
    if (!payload || payload.ok !== true) throw payload || { error: "request failed" };
    // 场景内改开关时宿主会顺手把改动同步写进当前场景档案；同步没跟上（写盘失败 /
    // 场景已被删）时它会挂一个 `sceneSyncError`。这里必须把它带出去 —— 否则页面只会
    // 显示「已更新」，而运行时与档案已经对不上了（v0.9.1 之前正是静默的，用户只能靠肉眼
    // 去档案里比对才发现）。
    if (payload.sceneSyncError) {
      return Object.assign({}, (payload.data && typeof payload.data === "object") ? payload.data : {}, { sceneSyncError: payload.sceneSyncError });
    }
    return payload.data;
  });
}
/**
 * 「改动已生效，但没能同步写进场景档案」的提示文案（没有就返回空串）。
 *
 * 入参可以是原始响应信封，也可以是上面 callApi 贴过字段的 data —— 两种都认。
 */
function sceneSyncWarn(t, res) {
  var err = res && res.sceneSyncError;
  return err ? t("scene.sync.failed", { error: String(err) }) : "";
}
/**
 * 启停状态没能同步（服务端 stateSyncError）。技能页与子智能体页共用：
 * 写盘失败时受影响的条目会停在启用态、下一轮进模型上下文，而回执本来是「成功」。
 * 服务端只给原因原文，句子在这里按当前语言拼。
 */
function stateSyncWarn(t, res) {
  var err = res && res.stateSyncError;
  return err ? t("state.sync.failed", { error: String(err) }) : "";
}
/** 把若干条提示拼成一句（空串自动丢掉，避免多出空格）。 */
function joinWarn() {
  var out = [];
  for (var i = 0; i < arguments.length; i++) if (arguments[i]) out.push(arguments[i]);
  return out.join(" ");
}

    function rootDisplayName(t, root) { var base = translateOrFallback(t, "root." + (root.localeKey || root.kind || root.key), root.label); return root.projectName ? base + " · " + root.projectName : base; }
