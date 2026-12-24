// Magpie · 喜鹊与狐狸 — draws the plugin's own panel (sh.kettu/ui/panel.html) in Kettu's closed
// frame. It has no network and no Kettu calls, only `window.kettu`; every name it prints goes in
// through `textContent`, never as markup. The logic lives in panel-model.js.
(() => {
  "use strict";

  const doc = document;
  const host = window.kettu || null;
  const M = window.MagpiePanelModel;
  const SVG = "http://www.w3.org/2000/svg";
  const $ = (id) => doc.getElementById(id);
  const MODULES = M.MODULES;
  /** Modules whose keyword is matched by the plugin's script; the others filter what they hold. */
  const SERVER_SEARCH = ["skill", "mcp", "memory"];

  let locale = host && host.locale ? String(host.locale) : "zh-CN";
  let model = M.createModel(locale);
  /** @type {Record<string, any>|null} */ let data = null;
  /** The compact item the composer shows, computed by the plugin's script. */
  /** @type {Record<string, any>|null} */ let status = null;
  /** The second quota window's status line, when the pinned provider has two. */
  /** @type {Record<string, any>|null} */ let status2 = null;
  let state = { module: "quotas", mode: "remaining", currency: "usd", auto: false, onlyWarn: false, opened: [], pinned: "auto", query: { skill: "", mcp: "", memory: "" } };
  /** What the list of the current module shows: null for its list. */
  /** @type {{ source: string, name: string, id: string }|null} */ let detail = null;
  let query = "";
  // A page inside Kettu has asked for its data and is waiting; one opened elsewhere never gets any.
  let busy = host !== null;
  let dirty = false;
  let chromeKey = "";
  let cards = 0;
  let searchTimer = 0;
  /** @type {{ el: HTMLElement, meta: HTMLElement|null, bar: Record<string, any>, card: number }[]} */ let live = [];
  /** @type {Map<string, HTMLElement>} */ let byKey = new Map();
  /** @type {HTMLElement|null} */ let tipRow = null;
  /** The island's own quota reading, and whether an injection or island request is in flight. */
  /** @type {Record<string, any>|null} */ let islandData = null;
  let islandBusy = false;
  let islandAsked = 0;
  let islandTimer = 0;
  let injectBusy = false;
  /** @param {string} key @param {Record<string, unknown>} [vars] */
  const t = (key, vars) => model.t(key, vars);
  const moduleOf = (id) => (MODULES.includes(id) ? id : "quotas");

  /** @param {string} tag @param {Record<string, any>|null} [attrs] @param {...(Node|string|null|false|undefined)} kids */
  function h(tag, attrs, ...kids) {
    const el = doc.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === null || value === undefined || value === false) continue;
      if (key === "class") el.className = value;
      else if (key === "text") el.textContent = value;
      else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
      else el.setAttribute(key, value === true ? "" : String(value));
    }
    for (const kid of kids) if (kid !== null && kid !== undefined && kid !== false) el.appendChild(typeof kid === "string" ? doc.createTextNode(kid) : kid);
    return el;
  }
  /** @param {string[]} paths @param {string} [cls] */
  function icon(paths, cls) {
    const svg = doc.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    if (cls) svg.setAttribute("class", cls);
    svg.setAttribute("aria-hidden", "true");
    for (const d of paths) {
      const path = doc.createElementNS(SVG, "path");
      path.setAttribute("d", d);
      svg.appendChild(path);
    }
    return svg;
  }
  const STATUS_ICONS = {
    chart: ["M3 13V8", "M8 13V3", "M13 13V6"],
    alert: ["M8 3.8v4.6", "M8 11.4v.2"]
  };
  /** @param {string} tone @param {string} text */
  const chip = (tone, text) => h("span", { class: "chip", "data-tone": tone }, h("span", { class: "dot", "aria-hidden": "true" }), h("span", { text }));
  /** @param {string} label @param {string|number} value @param {string} [note] */
  const tile = (label, value, note) => h("div", { class: "tile" }, h("div", { class: "tile__label", text: label }), h("div", { class: "tile__value", text: String(value) }), note ? h("div", { class: "tile__note", text: note }) : null);

  /** One meter row: the name, its bar, the figure, the state and the quiet detail line.
   * @param {Record<string, any>} bar @param {string} key @param {number} card */
  function meter(bar, key, card) {
    const used = M.num(bar.used), remaining = M.num(bar.remaining);
    const tone = M.toneOf(used);
    const shown = state.mode === "used" ? used : remaining;
    const row = h("div", { class: "meter", "data-tone": tone, "data-key": key, tabindex: "-1", role: "meter", "aria-label": model.barTitle(bar), "aria-valuemin": "0", "aria-valuemax": "100" });
    if (shown !== null) {
      row.setAttribute("aria-valuenow", String(Math.round(shown * 10) / 10));
      row.setAttribute("aria-valuetext", t(state.mode === "used" ? "used" : "remaining") + " " + M.percent(shown));
    }
    const fill = h("div", { class: "meter__fill" });
    fill.style.width = (shown === null ? 0 : Math.max(0, Math.min(100, shown))) + "%";
    row.appendChild(h("span", { class: "meter__name", text: model.barTitle(bar), title: model.barTitle(bar) }));
    row.appendChild(h("div", { class: "meter__track", "aria-hidden": "true" }, fill));
    row.appendChild(h("span", { class: "meter__value", text: shown === null ? "—" : M.percent(shown) }));
    const text = model.barMeta(bar, state.mode);
    const meta = text ? h("span", { class: "meter__meta", text }) : null;
    if (meta) row.appendChild(meta);
    live.push({ el: row, meta, bar, card });
    byKey.set(key, row);
    return row;
  }
  /** A share bar with a label and a figure, for usage rows.
   * @param {string} label @param {number} share */
  function shareBar(label, share) {
    const fill = h("div", { class: "meter__fill" });
    fill.style.width = Math.max(0, Math.min(100, share)) + "%";
    return h("div", { class: "meter", "data-tone": "ok" },
      h("span", { class: "meter__name", text: label }),
      h("div", { class: "meter__track", "aria-hidden": "true" }, fill),
      h("span", { class: "meter__value", text: M.percent(share) }));
  }
  /** @param {Record<string, any>} group @param {{ bars: Record<string, any>[], items: { item: Record<string, any>, bars: Record<string, any>[] }[], named: string, show: boolean }} seen @param {boolean} filterActive */
  function quotaCard(group, seen, filterActive) {
    const card = cards++;
    const hasAccounts = seen.items.length > 0;
    const opened = hasAccounts && (filterActive || state.opened.includes(group.id));
    const el = h("section", { class: "card", "data-accounts": hasAccounts ? "true" : null, "data-open": hasAccounts ? (opened ? "true" : "false") : null, "aria-label": group.name });
    const headChildren = [];
    if (hasAccounts) headChildren.push(icon(["M4 6l4 4 4-4"], "card__chev"));
    headChildren.push(h("span", { class: "card__name", text: group.name }));
    if (group.plan) headChildren.push(chip("plain", group.plan));
    if (seen.named) headChildren.push(chip("plain", seen.named));
    else if (group.accounts > 1) headChildren.push(chip("plain", t("accountCount", { n: group.accounts })));
    if (group.errors) headChildren.push(chip("bad", t("accountErrors", { n: group.errors })));
    if (group.cached) headChildren.push(chip("warn", t("cached")));
    if (group.balance) headChildren.push(chip("ok", t("balance", { v: group.balance })));
    const head = hasAccounts
      ? h("button", { class: "card__head", type: "button", "data-key": group.id + "/head", "aria-expanded": opened ? "true" : "false" }, ...headChildren)
      : h("div", { class: "card__head" }, ...headChildren);
    if (hasAccounts) {
      byKey.set(group.id + "/head", head);
      head.addEventListener("click", () => {
        if (filterActive) return;
        const next = !state.opened.includes(group.id);
        state.opened = next ? state.opened.concat(group.id) : state.opened.filter((/** @type {string} */ id) => id !== group.id);
        el.setAttribute("data-open", next ? "true" : "false");
        head.setAttribute("aria-expanded", next ? "true" : "false");
        save();
      });
    }
    el.appendChild(head);
    const body = h("div", { class: "card__body" });
    let first = true;
    /** @param {Record<string, any>} bar @param {string} key @param {HTMLElement} [into] */
    const add = (bar, key, into = body) => {
      const row = meter(bar, key, card);
      // The meters of one card are one tab stop: the arrow keys walk them.
      if (first) { row.setAttribute("tabindex", "0"); first = false; }
      into.appendChild(row);
    };
    for (const [index, bar] of seen.bars.entries()) add(bar, group.id + "/s" + index);
    if (group.kind === "incompatible") body.appendChild(h("div", { class: "card__note", text: t("incompatible") }));
    else if (group.kind === "unknown" && !group.balance && !seen.bars.length) body.appendChild(h("div", { class: "card__note", text: t("unknown") }));
    if (M.num(group.known) !== null && group.known < group.accounts && !group.errors) body.appendChild(h("div", { class: "card__note", text: t("counted", { known: group.known, total: group.accounts }) }));
    if (seen.items.length) {
      const accounts = h("div", { class: "sub" });
      for (const [index, entry] of seen.items.entries()) {
        const block = h("div", { class: "sub__item" });
        const name = h("div", { class: "sub__name" }, h("span", { text: entry.item.name, title: entry.item.name }));
        if (entry.item.plan) name.appendChild(chip("plain", entry.item.plan));
        if (entry.item.failed) name.appendChild(chip("bad", t("accountFailed")));
        if (entry.item.cached) name.appendChild(chip("warn", t("cached")));
        if (entry.item.balance) name.appendChild(chip("ok", t("balance", { v: entry.item.balance })));
        block.appendChild(name);
        // An account's bars stand under its own name, not among the provider's.
        for (const [barIndex, bar] of entry.bars.entries()) add(bar, group.id + "/a" + index + "/" + barIndex, block);
        accounts.appendChild(block);
      }
      body.appendChild(accounts);
    }
    if (group.truncated) body.appendChild(h("div", { class: "card__note", text: t("truncated", { n: group.truncated }) }));
    el.appendChild(body);
    return el;
  }

  /** @param {string} title @param {string} text @param {HTMLElement|null} [action] */
  function emptyState(title, text, action) {
    return h("div", { class: "state", role: "status" }, h("div", { class: "state__title", text: title }), text ? h("div", { text }) : null, action || null);
  }
  const noMatch = () => emptyState(t("noMatch"), t("noMatchHint"));
  /** A card of rows, each a button that opens something.
   * @param {Record<string, any>[]} rows @param {(row: Record<string, any>, index: number) => HTMLElement[]} build @param {(row: Record<string, any>) => void} open */
  function rowCard(rows, build, open) {
    const card = h("section", { class: "card" });
    rows.forEach((row, index) => {
      const el = h("button", { class: "row", type: "button", "data-key": "row/" + index }, ...build(row, index));
      el.addEventListener("click", () => open(row));
      byKey.set("row/" + index, el);
      card.appendChild(el);
    });
    return card;
  }
  /** @param {Record<string, any>[]} entries @param {string} title @param {(entry: Record<string, any>, index: number) => (HTMLElement|null)[]} badges @param {(entry: Record<string, any>) => void} open */
  function memoryCard(entries, title, badges, open) {
    const card = h("section", { class: "card", "aria-label": title });
    entries.forEach((entry, index) => {
      const rowBadges = h("div", { class: "row__badges" });
      for (const item of badges(entry, index)) if (item) rowBadges.appendChild(item);
      const el = h("button", { class: "row", type: "button", "data-key": "memory/" + entry.id },
        h("div", { class: "row__title" }, h("span", { text: entry.title, title: entry.title }), h("span", { class: "card__end", text: M.clock(entry.updated) })),
        rowBadges,
        entry.text && entry.text !== entry.title ? h("div", { class: "row__meta", text: entry.text }) : null);
      el.addEventListener("click", () => open(entry));
      byKey.set("memory/" + entry.id, el);
      card.appendChild(el);
    });
    return card;
  }

  /** One line of the composer status preview, mirroring a native statusbar item. @param {Record<string, any>} item */
  function previewLine(item) {
    const line = h("div", { class: "preview__line", "data-tone": String(item.tone || "neutral") });
    line.appendChild(icon(STATUS_ICONS[item.icon] || STATUS_ICONS.chart, "preview__icon"));
    line.appendChild(h("span", { class: "preview__text", text: String(item.text || "") }));
    if (item.value) line.appendChild(h("span", { class: "preview__value", text: String(item.value) }));
    if (typeof item.progress === "number" && Number.isFinite(item.progress)) {
      const fill = h("span", { class: "preview__fill" });
      fill.style.width = Math.max(0, Math.min(100, item.progress)) + "%";
      line.appendChild(h("span", { class: "preview__bar", "aria-hidden": "true" }, fill));
    }
    return line;
  }
  /** The compact lines under the composer, exactly as the two slots show them. */
  function renderPreview() {
    const box = $("preview");
    box.textContent = "";
    if (!status) {
      box.removeAttribute("title");
      box.appendChild(h("span", { class: "preview__empty", text: t("pinPreviewEmpty") }));
      renderIsland();
      return;
    }
    const detail = [status.detail, status2 && status2 !== status ? status2.detail : ""].filter(Boolean).join(" · ");
    if (detail) box.setAttribute("title", detail); else box.removeAttribute("title");
    box.appendChild(previewLine(status));
    if (status2 && status2.progress !== undefined) box.appendChild(previewLine(status2));
    renderIsland();
  }

  /** The island's pill (the same compact item as the composer bar) and its expanded quota panel. */
  function renderIsland() {
    const island = $("island"), pill = $("island-pill"), panel = $("island-panel");
    if (!island || !pill || !panel) return;
    island.setAttribute("aria-label", t("islandLabel"));
    island.setAttribute("data-tone", status && status.tone ? String(status.tone) : "neutral");
    pill.textContent = "";
    pill.appendChild(icon(STATUS_ICONS[status && status.icon] || STATUS_ICONS.chart, "island__icon"));
    pill.appendChild(h("span", { class: "island__name", text: status && status.text ? String(status.text) : t("title") }));
    pill.appendChild(h("span", { class: "island__value", text: status && status.value ? String(status.value) : t("islandNoData") }));
    if (status && typeof status.progress === "number" && Number.isFinite(status.progress)) {
      const fill = h("span", { class: "island__fill" });
      fill.style.width = Math.max(0, Math.min(100, status.progress)) + "%";
      pill.appendChild(h("span", { class: "island__bar", "aria-hidden": "true" }, fill));
    }
    pill.setAttribute("title", status && status.detail ? String(status.detail) : t("islandHint"));
    panel.textContent = "";
    panel.appendChild(h("div", { class: "island__head" },
      h("span", { class: "island__title", text: t("islandLabel") }),
      islandData && islandData.ok && islandData.at ? h("span", { class: "island__time", text: t("updated", { time: M.clock(islandData.at).slice(6) }) }) : null));
    panel.appendChild(h("button", { class: "btn", type: "button", disabled: islandBusy, "data-key": "island-refresh", text: islandBusy ? t("islandLoading") : t("islandRefresh"), onclick: () => { islandAsked = 0; requestIsland(true); } }));
    if (!islandData) return;
    if (!islandData.ok) {
      const said = model.errorText(islandData.code);
      panel.appendChild(emptyState(said.title, [said.text || islandData.hint || "", said.code].filter(Boolean).join(" · ")));
      return;
    }
    const groups = Array.isArray(islandData.groups) ? islandData.groups : [];
    if (!groups.length) { panel.appendChild(emptyState(t("islandNoData"), t("emptyQuotasText"))); return; }
    for (const group of groups) {
      const box = h("div", { class: "island__group" });
      box.appendChild(h("div", { class: "island__groupname" }, h("span", { text: String(group.name || group.id || "") }), group.errors ? chip("bad", t("accountErrors", { n: group.errors })) : null));
      const bars = (Array.isArray(group.bars) ? group.bars : []).filter((/** @type {Record<string, any>} */ bar) => M.num(bar && bar.used) !== null || M.num(bar && bar.remaining) !== null);
      if (!bars.length) {
        box.appendChild(h("div", { class: "island__meter" }, h("span", { text: group.balance ? t("balance", { v: group.balance }) : group.kind === "incompatible" ? t("incompatible") : t("unknown") })));
      }
      for (const bar of bars) {
        const used = M.num(bar.used), remaining = M.num(bar.remaining);
        const effective = used === null ? Math.max(0, 100 - remaining) : used;
        const shown = state.mode === "used" ? effective : (remaining === null ? 100 - used : remaining);
        const tone = M.toneOf(effective);
        const fill = h("span", { class: "island__fill" });
        fill.style.width = Math.max(0, Math.min(100, shown)) + "%";
        box.appendChild(h("div", { class: "island__meter", "data-tone": tone }, h("span", { text: model.barTitle(bar) }), h("span", { class: "island__track" }, fill), h("span", { class: "island__value", text: M.percent(shown) })));
      }
      panel.appendChild(box);
    }
  }
  /** Hovering or focusing the island asks the script for a fresh quota reading; repeated hovers within two
   * seconds reuse the one just asked for. The refresh button ignores that window. @param {boolean} fresh */
  function requestIsland(fresh) {
    if (!host || islandBusy) return;
    const now = Date.now();
    if (fresh !== true && now - islandAsked < 2000) return;
    if (now - islandAsked < 2000 && fresh === true && islandAsked !== 0) return;
    islandAsked = now;
    islandBusy = true;
    renderIsland();
    window.clearTimeout(islandTimer);
    islandTimer = window.setTimeout(() => { if (islandBusy) { islandBusy = false; renderIsland(); } }, 10000);
    send({ type: "island", fresh: true });
  }
  /** One injection control action; the script answers with a fresh models panel. @param {Record<string, any>} action */
  function injectOp(action) {
    if (injectBusy) return;
    injectBusy = true;
    hideTip();
    render();
    send({ type: "inject", ...action });
  }
  /** The model injection card: read the gateway's models, inject them as a Kettu provider, auto inject. */
  function injectCard() {
    const info = data && data.inject && typeof data.inject === "object" ? data.inject : { protocol: "anthropic", autoMinutes: 0, last: null, fetched: null };
    const card = h("section", { class: "inject", "aria-label": t("injectTitle") });
    card.appendChild(h("div", { class: "inject__head" }, h("span", { class: "inject__title", text: t("injectTitle") }), h("span", { class: "inject__intro", text: t("injectIntro") })));
    const row = h("div", { class: "inject__row" });
    const select = h("select", { class: "inject__select", "aria-label": t("protocolLabel"), title: t("protocolLabel"), disabled: injectBusy });
    for (const protocol of ["anthropic", "chat", "responses", "gemini"]) select.appendChild(h("option", { value: protocol, text: protocol }));
    select.value = info.protocol || "anthropic";
    select.addEventListener("change", () => injectOp({ op: "protocol", protocol: select.value }));
    row.appendChild(select);
    row.appendChild(h("button", { class: "btn", type: "button", disabled: injectBusy, text: t("fetchModels"), onclick: () => injectOp({ op: "read" }) }));
    row.appendChild(h("button", { class: "btn", type: "button", disabled: injectBusy, text: t("injectNow"), onclick: () => injectOp({ op: "inject" }) }));
    card.appendChild(row);
    const auto = h("div", { class: "inject__row" });
    if (info.autoMinutes > 0) {
      auto.appendChild(h("span", { class: "inject__status", "data-tone": "ok", text: t("autoOn", { m: info.autoMinutes }) }));
      auto.appendChild(h("button", { class: "btn", type: "button", disabled: injectBusy, text: t("autoOff"), onclick: () => injectOp({ op: "auto", minutes: 0 }) }));
    } else {
      const num = /** @type {HTMLInputElement} */ (h("input", { class: "inject__num", type: "number", min: "1", max: "1440", step: "1", inputmode: "numeric", placeholder: t("autoPlaceholder"), "aria-label": t("autoInject") }));
      const run = () => {
        const value = Math.floor(Number(num.value));
        if (!Number.isInteger(value) || value < 1 || value > 1440) { num.setCustomValidity(t("autoInvalid")); num.reportValidity(); if (num.focus) num.focus(); return; }
        num.setCustomValidity("");
        injectOp({ op: "auto", minutes: value });
      };
      num.addEventListener("keydown", (event) => { if (event.key === "Enter") run(); });
      num.addEventListener("input", () => num.setCustomValidity(""));
      auto.appendChild(h("span", { class: "inject__intro", text: t("autoInject") }));
      auto.appendChild(num);
      auto.appendChild(h("button", { class: "btn", type: "button", disabled: injectBusy, text: t("autoInject"), onclick: run }));
    }
    card.appendChild(auto);
    if (info.last) {
      const last = info.last;
      const line = last.ok ? t("injected", { n: last.count, time: M.clock(last.at) }) : t("injectFailed", { error: last.error || "INJECT_FAILED" });
      card.appendChild(h("div", { class: "inject__status", "data-tone": last.ok ? "ok" : "bad", role: "status", text: line }));
    } else card.appendChild(h("div", { class: "inject__status", role: "status", text: t("notInjected") }));
    if (info.fetched) {
      const fetched = info.fetched;
      card.appendChild(h("div", { class: "inject__status", "data-tone": fetched.ok ? "ok" : "bad", text: fetched.ok ? t("fetched", { n: fetched.count, time: M.clock(fetched.at) }) : t("fetchFailed", { error: fetched.error || "ERROR" }) }));
    }
    card.appendChild(h("div", { class: "inject__note", text: t("injectNote") }));
    return card;
  }

  /** @returns {HTMLElement[]} */
  function quotaView() {
    const groups = (data && data.groups) || [];
    const opts = { query, onlyWarn: state.onlyWarn };
    const counts = model.tiles(groups);
    /** @type {HTMLElement[]} */ const tiles = [tile(t("providers"), counts.providers), tile(t("accounts"), counts.accounts), tile(t("windows"), counts.windows), tile(t("tight"), counts.attention)];
    if (counts.failed) tiles.push(tile(t("failed"), counts.failed));
    if (!groups.length) return { tiles, body: [emptyState(t("emptyQuotas"), t("emptyQuotasText"))], pin: true };
    const hidden = groups.reduce((/** @type {number} */ sum, /** @type {Record<string, any>} */ group) => sum + (Number(group.truncated) || 0), 0);
    const note = hidden ? h("div", { class: "note", text: t("truncated", { n: hidden }) }) : null;
    const shown = groups.map((/** @type {Record<string, any>} */ group) => ({ group, seen: model.visible(group, opts) })).filter((/** @type {any} */ entry) => entry.seen.show);
    if (!shown.length) return { tiles, body: [noMatch()], pin: true };
    const filterActive = Boolean(query.trim()) || state.onlyWarn;
    return { tiles, body: shown.map((/** @type {any} */ entry) => quotaCard(entry.group, entry.seen, filterActive)).concat(note ? [note] : []), pin: true };
  }
  /** @returns {HTMLElement[]} */
  function usageView() {
    const rows = model.usageRows(data || {}, state.currency, query);
    const all = (data && data.models) || [];
    const tiles = model.usageTiles(data || {}, state.currency).map((item) => tile(item.label, item.value, item.note));
    if (!rows.length) return { tiles, body: [all.length ? noMatch() : emptyState(t("emptyUsage"), t("emptyUsageText"))] };
    const card = h("section", { class: "card", "aria-label": t("byModel") });
    rows.forEach((row, index) => {
      const el = h("div", { class: "row", "data-key": "usage/" + index },
        h("div", { class: "row__title" }, h("span", { text: row.name, title: row.name }), row.provider ? chip("plain", row.provider) : null, row.credits > 0 ? chip("warn", t("credits") + " " + M.count(row.credits)) : chip("ok", row.cost)),
        shareBar(t("callsShare"), row.callsShare),
        h("div", { class: "row__meta", text: [M.count(row.calls) + " " + t("calls"), t("tokens") + " " + M.tokens(row.tokens) + " · " + M.percent(row.tokenShare), row.flow, row.cacheRate === null ? "" : t("cacheRate") + " " + row.cacheRate + "%"].filter(Boolean).join(" · ") }));
      byKey.set("usage/" + index, el);
      card.appendChild(el);
    });
    return { tiles, body: [card] };
  }
  /** @returns {HTMLElement[]} */
  function modelsView() {
    const all = (data && data.models) || [];
    const models = model.filterModels(all, query);
    const providers = new Set(all.map((/** @type {Record<string, any>} */ m) => m.provider).filter(Boolean));
    const tiles = [tile(t("tab_models"), all.length), tile(t("provider"), providers.size)];
    if (!all.length) return { tiles, body: [injectCard(), emptyState(t("emptyModels"), t("emptyModelsText"))] };
    if (!models.length) return { tiles, body: [injectCard(), noMatch()] };
    const card = h("section", { class: "card", "aria-label": t("tab_models") });
    models.forEach((/** @type {Record<string, any>} */ m, index) => {
      const badges = h("div", { class: "row__badges" });
      if (m.provider) badges.appendChild(chip("ok", m.provider));
      if (m.context) badges.appendChild(chip("info", t("context") + " " + M.tokens(m.context)));
      if (m.output) badges.appendChild(chip("info", t("maxOutput") + " " + M.tokens(m.output)));
      const meta = [m.id, m.capabilities || "", m.maxInput ? t("maxInput") + " " + M.tokens(m.maxInput) : ""].filter(Boolean).join(" · ");
      const el = h("div", { class: "row", "data-key": "model/" + index }, h("div", { class: "row__title" }, h("span", { class: "mono", text: m.name, title: m.name })), badges, h("div", { class: "row__meta mono", text: meta }));
      byKey.set("model/" + index, el);
      card.appendChild(el);
    });
    return { tiles, body: [injectCard(), card] };
  }
  /** @returns {HTMLElement[]} */
  function skillView() {
    if (data && typeof data.content === "string") {
      const body = [h("pre", { class: "doc", text: data.content }), h("div", { class: "card__note", text: data.cut ? t("contentCut", { n: data.content.length }) : t("skillReadOnly") })];
      return { tiles: [], body, crumb: data.name };
    }
    if (data && data.source && Array.isArray(data.skills)) {
      const skills = data.skills;
      const tiles = [tile(t("tab_skill"), skills.length)];
      const body = skills.length
        ? [rowCard(skills, (skill) => [h("div", { class: "row__title" }, h("span", { text: skill.name, title: skill.name }), skill.version ? chip("plain", skill.version) : null), skill.description ? h("div", { class: "row__meta", text: skill.description }) : null], (skill) => go({ module: "skill", source: data.source, name: skill.name }))]
        : [noMatch()];
      return { tiles, body, crumb: data.source };
    }
    const sources = (data && data.sources) || [];
    const total = sources.reduce((/** @type {number} */ sum, /** @type {Record<string, any>} */ item) => sum + (Number(item.count) || 0), 0);
    const tiles = [tile(t("sources"), sources.length), tile(t("tab_skill"), total)];
    if (!sources.length) return { tiles, body: [data && data.query ? noMatch() : emptyState(t("emptySkills"), t("emptySkillsText"))] };
    return { tiles, body: [rowCard(sources, (source) => [h("div", { class: "row__title" }, h("span", { text: source.name, title: source.name }), chip("plain", t("skillCount", { n: source.count })))], (source) => go({ module: "skill", source: source.name }))] };
  }
  /** @returns {HTMLElement[]} */
  function mcpView() {
    if (data && data.server) {
      const server = data.server;
      const fields = h("dl", { class: "fields" });
      /** @param {string} label @param {string} value */
      const field = (label, value) => { fields.appendChild(h("dt", { text: label })); fields.appendChild(h("dd", { text: value })); };
      field(t("description"), server.description || t("noDescription"));
      if (server.transport) field(t("transport"), server.transport.toUpperCase());
      if (server.address) field(t("address"), server.address);
      if (server.version) field(t("version"), server.version);
      field(t("calls"), data.calls === null || data.calls === undefined ? t("callsUnknown") : t("todayCalls", { n: M.count(data.calls) }));
      field(t("tools"), data.tools.length ? t("toolCount", { n: data.tools.length }) : t("noTools"));
      const body = [h("section", { class: "card" }, h("div", { class: "card__body" }, fields))];
      if (data.tools.length) {
        const list = h("ul", { class: "tools-list" });
        for (const tool of data.tools) list.appendChild(h("li", null, h("span", { class: "mono", text: tool.name }), tool.description ? h("span", { class: "row__meta", text: tool.description }) : null));
        body.push(h("section", { class: "card" }, h("div", { class: "card__body" }, list)));
      }
      return { tiles: [], body, crumb: server.name };
    }
    const servers = (data && data.servers) || [];
    const tools = servers.reduce((/** @type {number} */ sum, /** @type {Record<string, any>} */ item) => sum + (Number(item.toolCount) || 0), 0);
    const calls = servers.reduce((/** @type {number} */ sum, /** @type {Record<string, any>} */ item) => sum + (Number(item.calls) || 0), 0);
    const tiles = [tile(t("servers"), servers.length), tile(t("tools"), tools), tile(t("calls"), M.count(calls))];
    if (!servers.length) return { tiles, body: [data && data.query ? noMatch() : emptyState(t("emptyServers"), t("emptyServersText"))] };
    return { tiles, body: [rowCard(servers, (server) => {
      const badges = h("div", { class: "row__badges" });
      badges.appendChild(chip("info", t("toolCount", { n: server.toolCount })));
      badges.appendChild(chip(server.calls === null ? "plain" : "ok", server.calls === null ? t("callsUnknown") : t("todayCalls", { n: M.count(server.calls) })));
      if (server.transport) badges.appendChild(chip("plain", server.transport.toUpperCase()));
      const meta = server.matched && server.matched.length ? t("matchedTools", { names: server.matched.join("、") }) : server.description || t("noDescription");
      return [h("div", { class: "row__title" }, h("span", { text: server.name, title: server.name })), badges, h("div", { class: "row__meta", text: meta })];
    }, (server) => go({ module: "mcp", name: server.name }))] };
  }
  /** @returns {HTMLElement[]} */
  function memoryView() {
    if (data && data.entry) {
      const entry = data.entry;
      const badges = h("div", { class: "row__badges" });
      for (const item of model.memoryBadges(entry)) badges.appendChild(chip(item.tone, item.text));
      const fields = h("dl", { class: "fields" });
      fields.appendChild(h("dt", { text: t("kind") }));
      fields.appendChild(h("dd", { text: entry.kind + " · " + entry.layer }));
      fields.appendChild(h("dt", { text: t("updatedLabel") }));
      fields.appendChild(h("dd", { text: M.clock(entry.updated) }));
      if (entry.why) { fields.appendChild(h("dt", { text: t("reason") })); fields.appendChild(h("dd", { text: entry.why })); }
      return { tiles: [], body: [h("section", { class: "card" }, h("div", { class: "card__body" }, h("div", { class: "row__title" }, h("span", { text: entry.title, title: entry.title })), badges, h("p", { class: "card__text", text: entry.text }), fields))], crumb: entry.title };
    }
    const entries = (data && data.entries) || [];
    const sourced = entries.filter((/** @type {Record<string, any>} */ entry) => entry.source).length;
    const tiles = [tile(t("tab_memory"), entries.length), tile(t("fromKettu"), sourced)];
    if (!entries.length) return { tiles, body: [data && data.query ? noMatch() : emptyState(t("emptyMemory"), t("emptyMemoryText"))] };
    return { tiles, body: [memoryCard(entries, t("tab_memory"), (entry) => model.memoryBadges(entry).map((item) => chip(item.tone, item.text)), (entry) => go({ module: "memory", id: entry.id }))] };
  }

  function render() {
    live = [];
    byKey = new Map();
    cards = 0;
    hideTip();
    renderPreview();
    const main = $("main");
    const tileBox = $("tiles");
    const crumbs = $("crumbs");
    main.textContent = "";
    tileBox.textContent = "";
    crumbs.textContent = "";
    crumbs.hidden = true;
    $("pin").hidden = !(data && data.ok && data.module === "quotas" && !detail);
    if (!data) {
      main.appendChild(emptyState(busy ? t("loading") : t("noHost"), busy ? "" : t("noHost")));
      return;
    }
    if (!data.ok) {
      const said = model.errorText(data.code);
      main.appendChild(emptyState(said.title, [said.text || data.hint || "", said.code].filter(Boolean).join(" · "), h("button", { class: "btn", type: "button", text: t("retry"), onclick: () => refresh() })));
      return;
    }
    const view = data.module === "usage" ? usageView() : data.module === "models" ? modelsView() : data.module === "skill" ? skillView() : data.module === "mcp" ? mcpView() : data.module === "memory" ? memoryView() : quotaView();
    for (const el of view.tiles) tileBox.appendChild(el);
    // Every module's content sits in one padded column; empty states bring their own margins.
    const stack = h("div", { class: "stack", id: "stack", "data-busy": busy ? "true" : "false" });
    for (const el of view.body) {
      if (!el) continue;
      if (typeof el.className === "string" && /\b(?:stack|state)\b/.test(el.className)) main.appendChild(el);
      else stack.appendChild(el);
    }
    if (stack.childElementCount) main.appendChild(stack);
    if (view.crumb) {
      crumbs.hidden = false;
      crumbs.appendChild(h("button", { class: "back", type: "button", onclick: () => back() }, icon(["M9.5 3.5L5 8l4.5 4.5"]), h("span", { text: t("back") })));
      crumbs.appendChild(h("span", { class: "crumbs__text", text: view.crumb, title: view.crumb }));
    }
  }

  /** @returns {[string, string][]} */
  function pinOptions() {
    const groups = data && data.ok && Array.isArray(data.groups) ? data.groups : [];
    return [["auto", t("pinAuto")], ["none", t("pinNone")]].concat(groups.map((/** @type {Record<string, any>} */ group) => ["provider:" + group.id, String(group.name || group.id)]));
  }
  /** The header, tabs, toolbar and pin selector; rebuilt only when what they show changes. */
  function chrome() {
    const options = pinOptions();
    const key = [state.module, locale, state.module === "quotas" ? options.map(([value]) => value).join(",") : ""].join("|");
    const select = $("pin-select");
    if (key !== chromeKey) {
      chromeKey = key;
      const tabs = $("tabs");
      tabs.textContent = "";
      tabs.setAttribute("aria-label", t("modules"));
      for (const id of MODULES) {
        tabs.appendChild(h("button", { class: "tab", type: "button", role: "tab", "data-module": id, text: t("tab_" + id), onclick: () => go({ module: id }) }));
      }
      const tools = $("tools");
      tools.textContent = "";
      /** @param {string} label @param {[string, string][]} choices @param {string} current @param {(value: string) => void} pick */
      const segment = (label, choices, current, pick) => {
        const box = h("div", { class: "seg", role: "group", "aria-label": label });
        for (const [value, text] of choices) box.appendChild(h("button", { type: "button", text, "data-value": value, "aria-pressed": value === current ? "true" : "false", onclick: () => pick(value) }));
        tools.appendChild(box);
      };
      if (state.module === "quotas") {
        segment(t("show"), [["remaining", t("remaining")], ["used", t("used")]], state.mode, (value) => { state.mode = value; save(); render(); syncChrome(); });
      }
      if (state.module === "usage") segment(t("currency"), [["usd", t("usd")], ["cny", t("cny")]], state.currency, (value) => { if (state.currency === value) return; state.currency = value; go({ module: "usage" }, { currency: value }); });
      const box = h("div", { class: "search" });
      const input = h("input", { type: "search", id: "search", maxlength: "60", autocomplete: "off", placeholder: t("search_" + state.module), "aria-label": t("search_" + state.module), value: query });
      input.addEventListener("input", () => {
        query = String(input.value || "");
        $("search-clear").hidden = !query;
        if (SERVER_SEARCH.includes(state.module)) { window.clearTimeout(searchTimer); searchTimer = window.setTimeout(() => go({ module: state.module }), 300); }
        else render();
      });
      const clear = h("button", { class: "icon search__clear", type: "button", id: "search-clear", "aria-label": t("clear"), title: t("clear"), onclick: () => { input.value = ""; input.dispatchEvent(new Event("input", { bubbles: true })); input.focus(); } }, icon(["M4 4l8 8M12 4l-8 8"]));
      clear.hidden = !query;
      box.appendChild(input);
      box.appendChild(clear);
      tools.appendChild(box);
      if (state.module === "quotas") {
        const check = h("label", { class: "check" }, h("input", { type: "checkbox", id: "only-bad" }), h("span", { text: t("onlyWarn") }));
        check.querySelector("input").addEventListener("change", (event) => { state.onlyWarn = event.target.checked === true; save(); render(); });
        tools.appendChild(check);
      }
      const auto = h("label", { class: "check" }, h("input", { type: "checkbox", id: "auto" }), h("span", { text: t("auto") }));
      auto.querySelector("input").addEventListener("change", (event) => { state.auto = event.target.checked === true; save(); });
      tools.appendChild(auto);
      $("pin-label").textContent = t("pinLabel");
      select.textContent = "";
      select.setAttribute("aria-label", t("pinLabel"));
      for (const [value, text] of options) select.appendChild(h("option", { value, text }));
    }
    select.value = options.some(([value]) => value === state.pinned) ? state.pinned : "auto";
    syncChrome();
  }
  /** Everything that changes with state or data but not with the list itself. */
  function syncChrome() {
    $("title").textContent = t("title");
    doc.title = t("title");
    doc.documentElement.setAttribute("lang", model.lang === "zh" ? "zh-CN" : "en");
    $("updated").textContent = data && data.ok && data.at ? t("updated", { time: M.clock(data.at).slice(6) }) : "";
    $("tiles").setAttribute("aria-label", t("overview"));
    for (const tab of doc.querySelectorAll(".tab")) {
      const on = tab.getAttribute("data-module") === state.module;
      tab.setAttribute("aria-selected", on ? "true" : "false");
      tab.setAttribute("tabindex", on ? "0" : "-1");
    }
    const segValue = state.module === "usage" ? state.currency : state.module === "quotas" ? state.mode : "";
    for (const button of doc.querySelectorAll(".seg button")) {
      const value = button.getAttribute("data-value");
      const on = value === segValue;
      button.setAttribute("aria-pressed", on ? "true" : "false");
    }
    const only = $("only-bad");
    if (only) only.checked = state.onlyWarn;
    const auto = $("auto");
    if (auto) auto.checked = state.auto;
    const tools = $("tools");
    tools.hidden = Boolean(detail);
    $("refresh").setAttribute("aria-label", t("refresh"));
    $("refresh").setAttribute("title", t("refresh"));
  }

  /** @param {unknown} message */
  function send(message) { if (host) { try { host.postMessage(message); } catch {} } }
  function save() {
    dirty = true;
    send({ type: "state", state: { mode: state.mode, currency: state.currency, auto: state.auto, onlyWarn: state.onlyWarn, opened: state.opened, pinned: state.pinned } });
  }
  /** The route the panel shows now, with the keyword of the current module. */
  function currentRoute() {
    const module = state.module;
    const queryFor = SERVER_SEARCH.includes(module) ? query : "";
    return { route: detail ? { module, source: detail.source, name: detail.name, id: detail.id } : { module }, query: queryFor };
  }
  /** Open another module or one of its details. @param {Record<string, any>} next @param {Record<string, any>} [switches] */
  function go(next, switches) {
    const module = moduleOf(next.module);
    if (module !== state.module) { query = SERVER_SEARCH.includes(module) ? state.query[module] || "" : ""; state.module = module; }
    detail = next.source || next.name || next.id ? { source: String(next.source || ""), name: String(next.name || ""), id: String(next.id || "") } : null;
    busy = true;
    hideTip();
    render();
    chrome();
    send({ type: "route", ...currentRoute(), state: switches || null });
  }
  function back() { go({ module: state.module }); }
  function refresh() {
    busy = true;
    $("refresh").setAttribute("data-busy", "true");
    const stack = $("stack");
    if (stack) stack.setAttribute("data-busy", "true");
    send({ type: "refresh", ...currentRoute() });
  }
  /** @param {unknown} next */
  function applyState(next) {
    if (!next || typeof next !== "object") return;
    const value = /** @type {Record<string, any>} */ (next);
    if (MODULES.includes(value.module)) state.module = value.module;
    if (value.mode === "used" || value.mode === "remaining") state.mode = value.mode;
    if (value.currency === "usd" || value.currency === "cny") state.currency = value.currency;
    if (typeof value.auto === "boolean") state.auto = value.auto;
    if (typeof value.onlyWarn === "boolean") state.onlyWarn = value.onlyWarn;
    if (typeof value.pinned === "string") state.pinned = value.pinned;
    if (Array.isArray(value.opened)) state.opened = value.opened.filter((/** @type {unknown} */ id) => typeof id === "string");
    if (value.query && typeof value.query === "object") for (const key of SERVER_SEARCH) if (typeof value.query[key] === "string") state.query[key] = value.query[key];
  }

  /** Countdowns and reset times move while the panel is open. */
  function tick() {
    for (const entry of live) if (entry.meta) entry.meta.textContent = model.barMeta(entry.bar, state.mode);
    if (tipRow) { const again = byKey.get(tipRow.getAttribute("data-key") || ""); if (again) showTip(again); else hideTip(); }
  }
  /** @param {HTMLElement} row */
  function showTip(row) {
    const entry = live.find((item) => item.el === row);
    if (!entry) return;
    const bar = entry.bar, used = M.num(bar.used), remaining = M.num(bar.remaining), tone = M.toneOf(used);
    const limit = M.num(bar.limit), usedAmount = M.num(bar.amount);
    const tip = $("tip");
    tip.textContent = "";
    tip.appendChild(h("div", { class: "tip__label", text: model.barTitle(bar) }));
    /** @param {string} label @param {string} value */
    const line = (label, value) => h("div", { class: "tip__row", "data-tone": tone }, h("span", { class: "tip__key", "aria-hidden": "true" }), h("span", { class: "tip__value", text: value }), h("span", { text: label }));
    if (used !== null) tip.appendChild(line(t("used"), M.percent(used)));
    if (remaining !== null) tip.appendChild(line(t("remaining"), M.percent(remaining)));
    if (limit !== null && usedAmount !== null) tip.appendChild(line(t("tooltipAmount"), M.amount(usedAmount) + " / " + M.amount(limit)));
    if (bar.resetsAt && M.clock(bar.resetsAt)) tip.appendChild(line(t("tooltipReset"), M.clock(bar.resetsAt) + " · " + model.barMeta({ resetsAt: bar.resetsAt }, state.mode)));
    tip.hidden = false;
    tipRow = row;
    const box = row.getBoundingClientRect();
    const width = tip.offsetWidth, height = tip.offsetHeight;
    const below = box.bottom + 6;
    tip.style.left = Math.max(8, Math.min(window.innerWidth - width - 8, box.left)) + "px";
    tip.style.top = (below + height > window.innerHeight - 8 ? Math.max(8, box.top - height - 6) : below) + "px";
  }
  function hideTip() { const tip = $("tip"); tip.hidden = true; tipRow = null; }
  /** @param {HTMLElement} row */
  function rove(row) {
    const entry = live.find((item) => item.el === row);
    if (!entry) return;
    for (const item of live) if (item.card === entry.card) item.el.setAttribute("tabindex", item === entry ? "0" : "-1");
  }

  /** @param {unknown} message */
  function receive(message) {
    if (!message || typeof message !== "object") return;
    const msg = /** @type {Record<string, any>} */ (message);
    if (msg.type === "status") {
      status = msg.status && typeof msg.status === "object" ? msg.status : null;
      status2 = msg.statusSecond && typeof msg.statusSecond === "object" ? msg.statusSecond : null;
      if (!dirty && msg.state) applyState(msg.state);
      renderPreview();
      return;
    }
    if (msg.type === "island") {
      window.clearTimeout(islandTimer);
      islandBusy = false;
      islandData = msg;
      if (msg.state) applyState(msg.state);
      if (msg.status !== undefined) status = msg.status && typeof msg.status === "object" ? msg.status : null;
      if (msg.statusSecond !== undefined) status2 = msg.statusSecond && typeof msg.statusSecond === "object" ? msg.statusSecond : null;
      renderPreview();
      return;
    }
    if (msg.type !== "panel") return;
    const active = doc.activeElement;
    const focus = active && active.getAttribute ? active.getAttribute("data-key") : null;
    const pressed = active && active.getAttribute ? active.getAttribute("data-value") : null;
    data = msg;
    injectBusy = false;
    status = msg.status && typeof msg.status === "object" ? msg.status : null;
    status2 = msg.statusSecond && typeof msg.statusSecond === "object" ? msg.statusSecond : null;
    busy = false;
    $("refresh").removeAttribute("data-busy");
    // The stored state only fills a panel the user has not changed yet; afterwards the panel leads.
    if (!dirty && msg.state) applyState(msg.state);
    if (SERVER_SEARCH.includes(msg.module)) {
      state.query[msg.module] = typeof msg.query === "string" ? msg.query : "";
      if (!detail) query = state.query[msg.module];
      const input = $("search");
      if (input && input.value !== query) input.value = query;
      const clear = $("search-clear");
      if (clear) clear.hidden = !query;
    }
    render();
    chrome();
    // A refresh redraws everything, so what had the keyboard gets it back.
    const again = focus ? byKey.get(focus) : null;
    if (again && again.focus) again.focus();
    else if (pressed) {
      const button = [...doc.querySelectorAll(".seg button")].find((item) => item.getAttribute("data-value") === pressed);
      if (button && button.focus) button.focus();
    }
  }

  $("refresh").addEventListener("click", () => refresh());
  const islandBox = $("island");
  if (islandBox) {
    islandBox.addEventListener("pointerenter", () => requestIsland(true));
    islandBox.addEventListener("focusin", () => requestIsland(true));
  }
  $("pin-select").addEventListener("change", (event) => { state.pinned = String(event.target.value || "auto"); save(); });
  $("tabs").addEventListener("keydown", (event) => {
    const at = MODULES.indexOf(state.module);
    const next = event.key === "ArrowRight" ? (at + 1) % MODULES.length : event.key === "ArrowLeft" ? (at + MODULES.length - 1) % MODULES.length : event.key === "Home" ? 0 : event.key === "End" ? MODULES.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    go({ module: MODULES[next] });
    const tab = doc.querySelector('.tab[data-module="' + MODULES[next] + '"]');
    if (tab && tab.focus) tab.focus();
  });
  const main = $("main");
  main.addEventListener("pointerover", (event) => { const row = event.target.closest ? event.target.closest(".meter[role=meter]") : null; if (row) showTip(row); });
  main.addEventListener("pointerout", (event) => { const row = event.target.closest ? event.target.closest(".meter[role=meter]") : null; if (row && !(event.relatedTarget && row.contains(event.relatedTarget))) hideTip(); });
  main.addEventListener("focusin", (event) => { const row = event.target.closest ? event.target.closest(".meter[role=meter]") : null; if (row) { rove(row); showTip(row); } });
  main.addEventListener("focusout", () => hideTip());
  main.addEventListener("scroll", () => hideTip(), true);
  main.addEventListener("keydown", (event) => {
    const row = event.target.closest ? event.target.closest(".meter[role=meter]") : null;
    const entry = row ? live.find((item) => item.el === row) : null;
    if (!entry) return;
    // The arrow keys walk the meters of the row's own card.
    const order = live.filter((item) => item.card === entry.card).map((item) => item.el);
    const at = order.indexOf(row);
    const next = event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? order.length - 1 : -1;
    if (next < 0 || next >= order.length || next === at) return;
    event.preventDefault();
    rove(order[next]);
    order[next].focus();
  });
  // Kettu closes a page that keeps the keyboard while the user types elsewhere, so give the
  // search box up as soon as the user moves on.
  window.addEventListener("blur", () => { const active = doc.activeElement; if (active && active !== doc.body && active.blur) active.blur(); });

  if (host) {
    if (host.onTheme) host.onTheme((/** @type {any} */ theme) => { if (theme && theme.mode) doc.documentElement.setAttribute("data-theme", theme.mode); });
    if (host.onLocale) host.onLocale((/** @type {unknown} */ next) => { if (next) { locale = String(next); model = M.createModel(locale); chromeKey = ""; render(); chrome(); } });
    if (host.theme && host.theme.mode) doc.documentElement.setAttribute("data-theme", host.theme.mode);
    if (host.onMessage) host.onMessage(receive);
    // Auto refresh is the panel's own clock: a message wakes the script, which is never kept running.
    window.setInterval(() => { if (state.auto && !busy && doc.visibilityState !== "hidden") refresh(); }, 60000);
    window.setInterval(tick, 30000);
    send({ type: "ready" });
  }
  render();
  chrome();
})();
