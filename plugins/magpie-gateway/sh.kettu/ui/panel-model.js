// Magpie — the panel's logic without any DOM: wording, number shapes, the severity
// thresholds, what a quota provider shows under a keyword, and the derived rows of the usage module.
// `panel-view.js` and `panel.js` draw with it in Kettu's closed frame; the Node tests check it directly.
(function (root, factory) {
  const model = factory();
  // The page finds it as a global whatever the host defines: a frame that happens to define `module`
  // must not turn this into a CommonJS module the page cannot reach.
  root.MagpiePanelModel = model;
  if (typeof module === "object" && module && module.exports) module.exports = model;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /** How much of a window may be used before its bar turns yellow, orange and then red. */
  var THRESHOLDS = { mid: 50, high: 70, tight: 90 };
  var MODULES = ["quotas", "usage", "models", "skill", "mcp", "memory"];

  var TEXT = {
    zh: {
      title: "Magpie", refresh: "刷新", back: "返回", loading: "正在读取…",
      modules: "模块", tools: "工具", fromKettu: "来自 Kettu", kind: "类型", updatedLabel: "更新时间", reason: "原因",
      updated: "更新于 {time}",
      search: "查找", clear: "清除", noMatch: "没有匹配的内容", noMatchHint: "换个关键词，或清除查找。",
      tab_quotas: "额度", tab_usage: "用量", tab_models: "模型", tab_skill: "Skill", tab_mcp: "MCP", tab_memory: "记忆",
      search_quotas: "查找供应商、账号或窗口", search_usage: "查找模型或供应商", search_models: "查找模型、供应商或能力", search_skill: "按名称、介绍或来源查找", search_mcp: "按工具名查找 MCP 服务", search_memory: "按正文、原因、类型或标签查找",
      show: "显示方式", remaining: "剩余", used: "已用", onlyWarn: "只看需关注", auto: "自动刷新",
      pinLabel: "固定到输入框下方", pinAuto: "自动（最需关注）", pinNone: "不显示状态条", pinPreviewEmpty: "不显示状态条", pinHint: "输入框下方显示",
      providers: "供应商", accounts: "账号", windows: "额度窗口", tight: "需关注", failed: "读取失败", overview: "概览",
      accountCount: "{n} 个账号", accountErrors: "{n} 个账号异常", cached: "含缓存读数", balance: "余额 {v}", balanceLabel: "余额",
      others: "其他 {n} 个模型",
      accountFailed: "读取失败", counted: "仅计入 {known}/{total} 个账号 · 其余额度未知",
      incompatible: "额度单位或窗口不同，无法合并", unknown: "暂无可用读数", truncated: "另有 {n} 个账号未显示",
      totalCredits: "总积分", amount: "{mode} {value} / {label} {limit}",
      reset: "重置 {time} · {distance}", inDays: "距 {d}天{h}小时", inHours: "距 {h}小时{m}分", inMinutes: "距 {m}分", due: "已到点",
      emptyQuotas: "没有额度数据", emptyQuotasText: "网关没有返回任何供应商额度。",
      tooltipAmount: "用量", tooltipReset: "重置",
      usageToday: "今日用量", calls: "调用", errors: "错误", cost: "花费", credits: "积分", tokens: "Token", cacheRate: "缓存命中",
      input: "输入", output: "输出", cache: "缓存", currency: "货币", usd: "美元", cny: "人民币",
      callsShare: "调用占比", tokenShare: "Token 占比", byModel: "按模型", emptyUsage: "今天还没有用量", emptyUsageText: "通过网关调用模型后，这里会按模型列出调用次数和花费。",
      provider: "供应商", context: "上下文", maxOutput: "输出上限", maxInput: "最大输入", capabilities: "能力", modelCount: "{n} 个模型",
      emptyModels: "没有模型", emptyModelsText: "网关没有返回任何模型。",
      sources: "来源", skillCount: "{n} 个 Skill", skillsIn: "{source}", emptySkills: "没有 Skill", emptySkillsText: "Magpie Library 里还没有 Skill。",
      skillReadOnly: "只读显示，未执行其中任何指令", contentCut: "内容较长，仅显示前 {n} 个字符", version: "版本",
      servers: "MCP 服务", toolCount: "工具 {n} 个", todayCalls: "今日调用 {n} 次", callsUnknown: "今日调用无法统计", callsPartial: "调用（部分）", transport: "传输", address: "地址",
      matchedTools: "匹配工具：{names}", emptyServers: "没有 MCP", emptyServersText: "Magpie MCP Hub 里还没有 MCP 服务。", noTools: "网关 MCP Hub 当前未提供此服务的工具", description: "介绍", noDescription: "未提供 MCP 介绍",
      memoryCount: "{n} 条记忆", emptyMemory: "没有记忆", emptyMemoryText: "Magpie 里还没有有效的记忆。", sourceTag: "kettu",
      errorTitle: "读取失败", retry: "重试", noHost: "这个页面需要在 Kettu 里打开。",
      prefWriteFailed: "无法保存面板偏好，请重试。",
      hint_CREDENTIALS_MISSING: "在插件设置中填写网关 API 密钥",
      hint_AUTH_UNAUTHORIZED: "网关拒绝了密钥，检查插件设置中的网关 API 密钥",
      hint_CONFIG_INVALID: "在插件设置中保存网关地址",
      hint_GATEWAY_UNAVAILABLE: "网关不可达，稍后点刷新重试",
      hint_GATEWAY_RATE_LIMITED: "网关正在限流，稍后重试",
      hint_GATEWAY_SERVER_ERROR: "网关出错，稍后重试",
      hint_RESPONSE_INVALID: "网关返回了无法解析的数据",
      hint_REDIRECT_ORIGIN_REJECTED: "网关跳转到了其他地址，已拒绝",
      hint_UNSUPPORTED: "当前网关不提供这个接口",
      hint_PLUGIN_DISABLED: "插件已停用",
      hint_NOT_FOUND: "内容已不在网关里，点刷新重试",
      hint_PAGE_FAILED: "页面请求失败，点刷新重试",
      injectTitle: "模型注入", injectIntro: "把网关模型注册为 Kettu 的模型服务商", fetchModels: "获取模型", injectNow: "一键注入",
      protocolLabel: "协议", autoInject: "自动注入", autoPlaceholder: "分钟", autoOn: "每 {m} 分钟自动注入", autoOff: "关闭自动注入",
      autoInvalid: "请输入 1–1440 的分钟数", notInjected: "尚未注入", injected: "已注入 {n} 个模型 · {time}", injectFailed: "注入失败：{error}",
      fetched: "已获取 {n} 个模型 · {time}", fetchFailed: "获取模型失败：{error}",
      injectNote: "注入后到 设置 → 模型服务商 为智能体开启",
      nativeTitle: "本机", nativeThis: "本机地址", nativeProxy: "本机代理", nativeNone: "未检测到代理", nativeSystem: "系统",
      memoryPartial: "仅显示部分记忆，查找范围限于已加载的记录。", nativeTcpOnly: "仅 TCP 端口可连接，未验证网关类型",
      exportFailed: "导出失败：{reason}", exportUnknown: "写入结果未确认，请先检查导出文件夹。", exportPartial: "仅部分记忆", exportTooLarge: "内容超过 200000 UTF-8 字节",
      nativeGateway: "网关探测", nativeGwUp: "Magpie 网关可达（未带密钥）", nativeGwOther: "端点可达，未验证网关类型", nativeGwDown: "网关不可达",
      nativeCopyIp: "复制 IP", nativeCopyAll: "复制全部 IP", nativeCopyHost: "复制主机名与 IP", nativeCopied: "已复制",
      copyFailed: "复制失败，请重试。", copyUnknown: "复制结果未确认，请先检查剪贴板。",
      nativePort: "端口探测", nativePortCheck: "探测", nativePortFree: "可用性", nativePortOpen: "端口已开放", nativePortClosed: "端口未开放", nativePortIsFree: "端口空闲", nativePortInUse: "端口已被占用", nativePortFailed: "探测失败",
      nativeExportMd: "导出 Markdown", nativeExportJson: "导出 JSON", nativeImport: "导入文本", nativeImportDone: "已读取 {name}（{bytes} 字节）", nativeImportFailed: "导入失败", nativeExported: "已保存到 {path}"
    },
    en: {
      title: "Magpie", refresh: "Refresh", back: "Back", loading: "Reading…",
      modules: "Modules", tools: "Tools", fromKettu: "From Kettu", kind: "Kind", updatedLabel: "Updated", reason: "Reason",
      updated: "Updated {time}",
      search: "Search", clear: "Clear", noMatch: "Nothing matches", noMatchHint: "Try another keyword, or clear the search.",
      tab_quotas: "Quotas", tab_usage: "Usage", tab_models: "Models", tab_skill: "Skill", tab_mcp: "MCP", tab_memory: "Memory",
      search_quotas: "Search providers, accounts or windows", search_usage: "Search models or providers", search_models: "Search models, providers or capabilities", search_skill: "Search by name, description or source", search_mcp: "Search MCP servers by tool name", search_memory: "Search by text, reason, kind or tag",
      show: "Show", remaining: "Remaining", used: "Used", onlyWarn: "Needs attention only", auto: "Auto refresh",
      pinLabel: "Pin under the composer", pinAuto: "Auto (needs attention most)", pinNone: "Do not show a status bar", pinPreviewEmpty: "Status bar hidden", pinHint: "Shown under the composer",
      providers: "Providers", accounts: "Accounts", windows: "Quota windows", tight: "Needs attention", failed: "Failed", overview: "Overview",
      accountCount: "{n} accounts", accountErrors: "{n} failed", cached: "Cached", balance: "Balance {v}", balanceLabel: "Balance",
      others: "{n} more models",
      accountFailed: "Failed", counted: "{known} of {total} accounts counted · the rest unknown",
      incompatible: "Units or windows differ, so they cannot be added up", unknown: "No reading yet", truncated: "{n} more accounts not shown",
      totalCredits: "Total credits", amount: "{mode} {value} / {label} {limit}",
      reset: "Resets {time} · {distance}", inDays: "in {d}d {h}h", inHours: "in {h}h {m}m", inMinutes: "in {m}m", due: "due",
      emptyQuotas: "No quota data", emptyQuotasText: "The gateway returned no provider quotas.",
      tooltipAmount: "Amount", tooltipReset: "Resets",
      usageToday: "Today's usage", calls: "Calls", errors: "Errors", cost: "Cost", credits: "Credits", tokens: "Tokens", cacheRate: "Cache hit",
      input: "Input", output: "Output", cache: "Cache", currency: "Currency", usd: "USD", cny: "CNY",
      callsShare: "Share of calls", tokenShare: "Share of tokens", byModel: "By model", emptyUsage: "No usage today", emptyUsageText: "Once models are called through the gateway, calls and cost per model appear here.",
      provider: "Provider", context: "Context", maxOutput: "Max output", maxInput: "Max input", capabilities: "Capabilities", modelCount: "{n} models",
      emptyModels: "No models", emptyModelsText: "The gateway returned no models.",
      sources: "Sources", skillCount: "{n} Skills", skillsIn: "{source}", emptySkills: "No Skills", emptySkillsText: "Magpie's Library has no Skills yet.",
      skillReadOnly: "Read-only; nothing in it was executed", contentCut: "Long content: only the first {n} characters are shown", version: "Version",
      servers: "MCP servers", toolCount: "{n} tools", todayCalls: "{n} calls today", callsUnknown: "Today's calls unavailable", callsPartial: "Calls (partial)", transport: "Transport", address: "Address",
      matchedTools: "Matching tools: {names}", emptyServers: "No MCP", emptyServersText: "Magpie's MCP Hub has no servers yet.", noTools: "The gateway's MCP Hub currently lists no tools for this server", description: "Description", noDescription: "No description provided",
      memoryCount: "{n} memories", emptyMemory: "No memories", emptyMemoryText: "Magpie has no active memories yet.", sourceTag: "kettu",
      errorTitle: "Could not read", retry: "Try again", noHost: "This page has to be opened inside Kettu.",
      prefWriteFailed: "Could not save panel preferences. Try again.",
      hint_CREDENTIALS_MISSING: "Add the gateway API key in the plugin settings",
      hint_AUTH_UNAUTHORIZED: "The gateway refused the key; check it in the plugin settings",
      hint_CONFIG_INVALID: "Save the gateway address in the plugin settings",
      hint_GATEWAY_UNAVAILABLE: "The gateway is unreachable; refresh to try again",
      hint_GATEWAY_RATE_LIMITED: "The gateway is rate limiting; try again later",
      hint_GATEWAY_SERVER_ERROR: "The gateway failed; try again later",
      hint_RESPONSE_INVALID: "The gateway returned data the plugin could not read",
      hint_REDIRECT_ORIGIN_REJECTED: "The gateway redirected elsewhere, which the plugin refuses",
      hint_UNSUPPORTED: "This gateway does not offer that endpoint",
      hint_PLUGIN_DISABLED: "The plugin is turned off",
      hint_NOT_FOUND: "This is no longer in the gateway; refresh to try again",
      hint_PAGE_FAILED: "The page request failed; refresh to try again",
      injectTitle: "Model injection", injectIntro: "Register the gateway's models as a Kettu model provider", fetchModels: "Fetch models", injectNow: "Inject now",
      protocolLabel: "Protocol", autoInject: "Auto inject", autoPlaceholder: "minutes", autoOn: "Auto inject every {m} min", autoOff: "Turn off auto inject",
      autoInvalid: "Enter minutes from 1 to 1440", notInjected: "Not injected yet", injected: "Injected {n} models · {time}", injectFailed: "Injection failed: {error}",
      fetched: "Fetched {n} models · {time}", fetchFailed: "Fetch failed: {error}",
      injectNote: "After injecting, turn it on for each agent in Settings › Model providers",
      nativeTitle: "This computer", nativeThis: "Local address", nativeProxy: "Local proxy", nativeNone: "No proxy detected", nativeSystem: "system",
      memoryPartial: "Partial memories. Search only covers the loaded entries.", nativeTcpOnly: "TCP port reachable only; gateway type not verified",
      exportFailed: "Export failed: {reason}", exportUnknown: "Write not confirmed. Check the export folder first.", exportPartial: "Partial memories", exportTooLarge: "Content exceeds 200000 UTF-8 bytes",
      nativeGateway: "Gateway probe", nativeGwUp: "Magpie gateway reachable (no key)", nativeGwOther: "Endpoint reachable; gateway type not verified", nativeGwDown: "Gateway unreachable",
      nativeCopyIp: "Copy IP", nativeCopyAll: "Copy all IPs", nativeCopyHost: "Copy host and IP", nativeCopied: "Copied",
      copyFailed: "Copy failed. Try again.", copyUnknown: "Copy not confirmed. Check the clipboard before pasting.",
      nativePort: "Port check", nativePortCheck: "Probe", nativePortFree: "Port free?", nativePortOpen: "port open", nativePortClosed: "port closed", nativePortIsFree: "port is free", nativePortInUse: "port is in use", nativePortFailed: "probe failed",
      nativeExportMd: "Export Markdown", nativeExportJson: "Export JSON", nativeImport: "Import text", nativeImportDone: "Read {name} ({bytes} bytes)", nativeImportFailed: "Import failed", nativeExported: "Saved to {path}"
    }
  };

  /** @param {unknown} value */
  function num(value) { return typeof value === "number" && Number.isFinite(value) ? value : null; }
  /** @param {number} value */
  function amount(value) {
    var parts = String(Number(value.toFixed(2))).split(".");
    return parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (parts[1] ? "." + parts[1] : "");
  }
  /** @param {number} value */
  function percent(value) { return amount(Math.max(0, Math.min(100, value))) + "%"; }
  /** @param {number} n */
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  /** Local time of the reader's computer, `MM-DD HH:mm`. @param {unknown} iso */
  function clock(iso) {
    var date = new Date(String(iso || ""));
    if (Number.isNaN(date.getTime())) return "";
    return pad(date.getMonth() + 1) + "-" + pad(date.getDate()) + " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
  }
  /** @param {unknown} iso @param {string} due @param {string} days @param {string} hours @param {string} minutes @param {number} [now] */
  function distance(iso, due, days, hours, minutes, now) {
    var time = new Date(String(iso || "")).getTime();
    if (Number.isNaN(time)) return "";
    var left = Math.max(0, Math.ceil((time - (now === undefined ? Date.now() : now)) / 60000));
    var d = Math.floor(left / 1440), h = Math.floor((left % 1440) / 60);
    if (left <= 0) return due;
    if (d > 0) return days.split("{d}").join(String(d)).split("{h}").join(String(h));
    if (h > 0) return hours.split("{h}").join(String(h)).split("{m}").join(String(left % 60));
    return minutes.split("{m}").join(String(left));
  }
  /** The four-step severity of a reading from its used share: green (ok), yellow (warn), orange
   * (high) and red (bad); more used is always closer to red, whether remaining or used is shown.
   * @param {unknown} used */
  function toneOf(used) {
    var value = num(used);
    return value === null ? "none" : value >= THRESHOLDS.tight ? "bad" : value >= THRESHOLDS.high ? "high" : value >= THRESHOLDS.mid ? "warn" : "ok";
  }
  /** @param {Record<string, any>} bar */
  function needsAttention(bar) { var used = num(bar && bar.used); return used !== null && used >= THRESHOLDS.high; }
  /** A token count in a few characters: 1,048,576 → 1M, 128,000 → 128K. @param {unknown} value */
  function tokens(value) {
    if (num(value) === null) return "—";
    var size = Math.abs(Number(value));
    var short = function (/** @type {number} */ scaled, /** @type {string} */ unit) { return String(Number(scaled.toFixed(size >= 1e5 ? 0 : 1))) + unit; };
    if (size >= 1e6) return short(Number(value) / 1e6, "M");
    if (size >= 1e3) return short(Number(value) / 1e3, "K");
    return String(value);
  }
  /** A cost in the chosen currency. @param {unknown} value @param {string} currency @param {unknown} rate */
  function money(value, currency, rate) {
    if (num(value) === null) return "—";
    if (currency === "cny") return "¥" + (Number(value) * (num(rate) || 7.2)).toFixed(2);
    return "$" + Number(value).toFixed(2);
  }
  /** A whole number with thousands separators. @param {unknown} value */
  function count(value) { return num(value) === null ? "—" : amount(Math.round(Number(value))); }

  /**
   * A model in one language. `mode` is what the bars show, `"remaining"` or `"used"`.
   * @param {string} locale */
  function createModel(locale) {
    var zh = /^zh/i.test(String(locale || ""));
    var words = zh ? TEXT.zh : TEXT.en;
    /** @param {string} key @param {Record<string, unknown>} [vars] */
    function t(key, vars) {
      var out = words[key];
      if (out === undefined) out = TEXT.en[key] || key;
      if (vars) for (var name in vars) out = out.split("{" + name + "}").join(String(vars[name]));
      return out;
    }
    /** @param {Record<string, any>} bar */
    function barTitle(bar) { return bar && bar.total ? t("totalCredits") : String((bar && bar.name) || ""); }
    /** @param {Record<string, any>} bar @param {string} mode @param {number} [now] */
    function barMeta(bar, mode, now) {
      var parts = [];
      var limit = num(bar.limit), usedAmount = num(bar.amount);
      if (limit !== null && usedAmount !== null) {
        parts.push(t("amount", { mode: t(mode === "used" ? "used" : "remaining"), value: amount(mode === "used" ? usedAmount : Math.max(0, limit - usedAmount)), label: barTitle(bar), limit: amount(limit) }));
      }
      if (bar.resetsAt && clock(bar.resetsAt)) parts.push(t("reset", { time: clock(bar.resetsAt), distance: distance(bar.resetsAt, t("due"), t("inDays"), t("inHours"), t("inMinutes"), now) }));
      return parts.join(" · ");
    }
    /**
     * What a provider shows under a keyword and the “needs attention” switch. A provider, an account
     * or a window that matches brings its own rows with it; nothing else is shown.
     * @param {Record<string, any>} group @param {{ query?: string, onlyWarn?: boolean }} [opts] */
    function visible(group, opts) {
      var q = String((opts && opts.query) || "").trim().toLowerCase();
      var onlyWarn = !!(opts && opts.onlyWarn);
      var hit = function (/** @type {unknown[]} */ ...parts) { return !q || parts.some((part) => String(part == null ? "" : part).toLowerCase().includes(q)); };
      var groupHit = hit(group.name, group.plan, group.account);
      var keep = function (/** @type {Record<string, any>} */ bar, /** @type {boolean} */ nameHit) {
        return (groupHit || nameHit || hit(barTitle(bar), bar && bar.name)) && (!onlyWarn || needsAttention(bar));
      };
      var bars = (group.bars || []).filter((bar) => keep(bar, false));
      /** @type {{ item: Record<string, any>, bars: Record<string, any>[] }[]} */ var items = [];
      for (var item of group.items || []) {
        var accountHit = hit(item.name, item.plan);
        var own = (item.bars || []).filter((bar) => keep(bar, accountHit));
        var says = (item.failed || item.balance) && !onlyWarn && (groupHit || accountHit);
        if (own.length || says) items.push({ item, bars: own });
      }
      var named = num(group.accounts) === 1 ? String(group.account || "") : "";
      var plain = groupHit && !onlyWarn && !(group.bars || []).length && !(group.items || []).length;
      return { bars, items, named, show: bars.length > 0 || items.length > 0 || plain };
    }
    /** The headline counts, over every meter the bars draw: each provider's summary and every
     * account's own windows. @param {Record<string, any>[]} groups */
    function tiles(groups) {
      var out = { providers: groups.length, accounts: 0, windows: 0, attention: 0, failed: 0 };
      for (var group of groups) {
        out.accounts += num(group.accounts) || 0;
        out.failed += num(group.errors) || 0;
        for (var own of group.bars || []) { out.windows += 1; if (needsAttention(own)) out.attention += 1; }
        for (var item of group.items || []) for (var bar of item.bars || []) { out.windows += 1; if (needsAttention(bar)) out.attention += 1; }
      }
      return out;
    }
    /** What a failed read says, in the page's language; the code stays as the gateway named it.
     * @param {unknown} code */
    function errorText(code) {
      var key = "hint_" + String(code || "");
      return { title: t("errorTitle"), text: words[key] ? t(key) : "", code: String(code || "") };
    }
    /** The headline tiles of the usage module. @param {Record<string, any>} data @param {string} currency */
    function usageTiles(data, currency) {
      var s = (data && data.summary) || {};
      var total = tokenTotal(s);
      return [
        { label: t("calls"), value: count(s.calls), note: num(s.errors) ? t("errors") + " " + count(s.errors) : "" },
        { label: t("cost"), value: money(s.cost, currency, data && data.rate), note: "" },
        { label: t("credits"), value: count(s.credits), note: "" },
        { label: t("tokens"), value: tokens(total), note: "" },
        { label: t("cacheRate"), value: num(s.cacheRate) === null ? "—" : s.cacheRate + "%", note: "" }
      ];
    }
    /** One row per model of the usage module, with its share of today's calls and tokens. The
     * keyword keeps the models it names; the shares stay those of the whole day.
     * @param {Record<string, any>} data @param {string} currency @param {string} [query] */
    function usageRows(data, currency, query) {
      var s = (data && data.summary) || {};
      var q = String(query || "").trim().toLowerCase();
      var models = (data && Array.isArray(data.models) ? data.models : []).filter(function (/** @type {Record<string, any>} */ m) {
        return !q || [m.name, m.provider].some(function (part) { return String(part == null ? "" : part).toLowerCase().includes(q); });
      });
      var totalCalls = num(s.calls) || 0;
      var totalTokens = tokenTotal(s);
      return models.map(function (/** @type {Record<string, any>} */ m) {
        var calls = num(m.calls) || 0;
        var own = tokenTotal(m);
        return {
          name: String(m.name || ""), provider: String(m.provider || ""), calls: calls, errors: num(m.errors) || 0,
          callsShare: totalCalls > 0 ? calls / totalCalls * 100 : 0,
          tokens: own, tokenShare: totalTokens > 0 ? own / totalTokens * 100 : 0,
          cost: money(m.cost, currency, data && data.rate), credits: num(m.credits) || 0,
          flow: [t("input") + " " + tokens(m.input), t("output") + " " + tokens(m.output), t("cache") + " " + tokens((num(m.cacheRead) || 0) + (num(m.cacheWrite) || 0))].join(" · "),
          cacheRate: num(m.cacheRate)
        };
      });
    }
    /** The models a keyword keeps: name, id, provider or capability. @param {Record<string, any>[]} models @param {string} query */
    function filterModels(models, query) {
      var q = String(query || "").trim().toLowerCase();
      if (!q) return models;
      return models.filter(function (/** @type {Record<string, any>} */ m) {
        return [m.name, m.id, m.provider, m.capabilities].some(function (part) { return String(part == null ? "" : part).toLowerCase().includes(q); });
      });
    }
    /** The badges of one memory: kind, layer, the Kettu source and the user's own tags.
     * @param {Record<string, any>} entry */
    function memoryBadges(entry) {
      /** @type {{ text: string, tone: string }[]} */ var out = [{ text: String(entry.kind || ""), tone: "info" }, { text: String(entry.layer || ""), tone: entry.layerTone === "danger" ? "bad" : "ok" }];
      if (entry.source) out.push({ text: t("sourceTag"), tone: "warn" });
      for (var tag of entry.tags || []) out.push({ text: String(tag), tone: "plain" });
      return out;
    }
    return { lang: zh ? "zh" : "en", t, barTitle, barMeta, visible, tiles, errorText, usageTiles, usageRows, filterModels, memoryBadges };
  }

  /** Reasoning is already part of output. @param {Record<string, any>} s */
  function tokenTotal(s) { return (num(s.input) || 0) + (num(s.output) || 0) + (num(s.cacheRead) || 0) + (num(s.cacheWrite) || 0); }
  return { TEXT, THRESHOLDS, MODULES, createModel, tokenTotal, num, amount, percent, clock, toneOf, needsAttention, tokens, money, count };
});
