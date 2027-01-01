// popup.js
// Copyright © 2026 avenged110.
// SPDX-License-Identifier: GPL-3.0-only
/*
 * WebStyle — popover.
 *
 * The main page is one list of cards: the current site's first, then every other site, newest first or by name. Clicking a
 * card's row expands the card in place. The gear button slides over to the settings page.
 *
 * Only the cards that are on screen (plus a few) are ever in the document, so the list opens and scrolls the same
 * with ten sites or ten thousand. Every closed card is ROW tall; `sized` holds the few that aren't.
 */
"use strict";

(() => {
  const SITES = globalThis.WS_SITES;
  const S = globalThis.WS_SETTINGS;
  const ICONS = globalThis.WS_ICONS;
  const $ = (id) => document.getElementById(id);
  const template = (id) => $(id).content.firstElementChild;

  const PAD = 8; // above the list (popup.css: .scroller)
  const PAD_BOTTOM = 16; // and below it
  const GAP = 8; // between cards
  const CLOSED = 44; // a closed card (popup.css: .row, and its card's border)
  const ROW = CLOSED + GAP;
  const OVERSCAN = 14; // cards kept in the document above and below what's visible…
  const REFILL_AT = 12 * ROW; // …and how close scrolling gets to the last of them before a few more are added
  const DURATION = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 180; // popup.css: --speed

  const RESTART = "restart"; // menu value for "Allowed until restart"
  const BLOCK_MENU = [["block", "Blocked"], [RESTART, "Allowed until restart"], ["allow", "Always allowed"]];
  const TEXT_LABELS = { original: "None", helvetica: "Helvetica", bold: "Bold", both: "Helvetica + Bold" };
  const MENUS = [
    { id: "autoplay", label: "Autoplay", menu: BLOCK_MENU },
    { id: "popups", label: "Modal Dialogs", menu: BLOCK_MENU },
    { id: "text", label: "Text Overrides", menu: Object.entries(TEXT_LABELS) },
  ];

  let tab = null;
  let here = ""; // the current tab's domain, or "" where WebStyle can't run
  let sites = new Map(); // domain → saved record
  let sortOrder = "recent"; // or "alphabetical"
  let temps = new Map(); // domain → "until restart" record

  const el = {
    scroller: $("scroller"), list: $("list"), empty: $("empty"), mainPage: $("main-page"), settingsPage: $("settings-page"),
    btnSettings: $("btn-settings"), btnBack: $("btn-back"), stats: $("stats"), sort: $("sort"), status: $("status"), version: $("version"),
    btnExport: $("btn-export"), btnImport: $("btn-import"),
  };

  const dates = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
  const plural = (n, one) => `${n.toLocaleString("en-US")} ${n === 1 ? one : one + "s"}`;
  const listed = (domain) => sites.has(domain) || temps.has(domain);
  const added = (domain) => (sites.get(domain) || temps.get(domain) || {}).added || 0;
  const changed = (domain) => Math.max((sites.get(domain) || {}).changed || 0, (temps.get(domain) || {}).changed || 0);
  const allDomains = () => new Set([...sites.keys(), ...temps.keys()]);

  // ---------------------------------------------------------------------------------------------
  // Describing a site
  // ---------------------------------------------------------------------------------------------
  /** One line with what's in effect on a site: "Autoplay allowed, Helvetica". */
  function summary(domain) {
    const now = S.resolve(domain, sites, temps);
    const parent = S.resolve(SITES.chain(domain)[1] || "", sites, temps);
    // Worth a mention: anything that isn't the default, and a default that overrides a parent domain.
    const notable = (id) => now[id].value !== S.DEFAULTS[id] || parent[id].value !== S.DEFAULTS[id];
    const state = (id) => notable(id) && (now[id].value === "block" ? "blocked" : now[id].temp ? "allowed until restart" : "allowed");
    const [autoplay, dialogs] = [state("autoplay"), state("popups")];
    const parts = [];
    if (autoplay && autoplay === dialogs) parts.push(`autoplay and modal dialogs ${autoplay}`);
    else {
      if (autoplay) parts.push(`autoplay ${autoplay}`);
      if (dialogs) parts.push(`modal dialogs ${dialogs}`);
    }
    if (notable("text")) parts.push(now.text.value === "original" ? "no text overrides" : TEXT_LABELS[now.text.value]);
    if (!parts.length) return "Blocking autoplay and modal dialogs";
    const line = parts.join(", ");
    const from = listed(domain) ? null : S.IDS.map((id) => now[id].from).find(Boolean);
    return line[0].toUpperCase() + line.slice(1) + (from ? ` (from ${from})` : "");
  }

  function describeUnavailable() {
    try {
      const u = new URL((tab && (tab.url || tab.pendingUrl)) || "");
      if (u.protocol === "http:" || u.protocol === "https:") return SITES.normalizeHost(u.hostname);
      if (u.protocol === "file:") return "Local file";
      return u.protocol === "chrome-extension:" ? "Extension page" : "Browser page";
    } catch (e) {
      return "This page";
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Whether the page has to be refreshed for a change to take full effect
  // ---------------------------------------------------------------------------------------------
  let loadedWith = null; // the settings the page in the tab was loaded with

  const inEffect = (host) => {
    const r = S.resolve(host, sites, temps);
    return Object.fromEntries(S.IDS.map((id) => [id, r[id].value]));
  };
  const coversPage = (domain) => !!here && SITES.chain(here).includes(domain);

  function needsRefresh(domain) {
    if (!loadedWith || !coversPage(domain)) return false;
    const now = inEffect(here);
    return S.IDS.some((id) => now[id] !== loadedWith[id]);
  }

  async function askPage() {
    if (!here) return;
    const asked = here;
    loadedWith = loadedWith || inEffect(here); // for a page that can't say (open since before WebStyle was installed)
    try {
      const answer = await chrome.tabs.sendMessage(tab.id, { type: "loaded-with" }, { frameId: 0 });
      if (!answer || here !== asked) return;
      loadedWith = answer;
      render(true);
    } catch (e) {}
  }

  function refreshPage() {
    loadedWith = inEffect(here);
    render(true);
    chrome.tabs.reload(tab.id).catch(() => {});
  }

  // ---------------------------------------------------------------------------------------------
  // Cards
  // ---------------------------------------------------------------------------------------------
  const expanded = new Set(); // domains of the expanded cards, the last one opened last

  function showIcon(holder, domain) {
    const src = domain ? ICONS.get(domain) : "";
    if (holder.dataset.src === src) return;
    holder.dataset.src = src;
    if (!src) return holder.replaceChildren(template("globe-template").cloneNode(true));
    const img = new Image();
    img.alt = "";
    img.decoding = here === domain ? "sync" : "async"; // never hold up scrolling for one
    img.src = src;
    holder.replaceChildren(img);
  }

  const cardTemplate = template("card-template");

  function makeCard(domain) {
    const card = cardTemplate.cloneNode(true);
    const row = card.querySelector(".row");
    card.dataset.domain = domain;
    card.querySelector(".domain").textContent = domain || describeUnavailable();
    if (!domain) {
      row.disabled = true;
      row.removeAttribute("aria-expanded");
      card.querySelector(".chevron").remove();
      card.querySelector(".summary").textContent = "Not available on this page";
    } else {
      row.addEventListener("click", () => (expanded.has(domain) ? collapse(domain) : expand(domain)));
      if (domain === here) {
        const badge = document.createElement("span");
        badge.className = "badge";
        badge.textContent = "This Site";
        card.querySelector(".chevron").before(badge);
      }
    }
    return card;
  }

  function makeDetails(domain) {
    const details = template("details-template").cloneNode(true);
    const settings = details.querySelector(".settings");
    for (const { id, label, menu } of MENUS) {
      const line = document.createElement("div");
      line.className = "setting";
      const name = document.createElement("label");
      name.textContent = label;
      const picker = document.createElement("select");
      picker.className = "picker";
      picker.dataset.setting = id;
      picker.id = `${id}@${domain}`;
      name.htmlFor = picker.id;
      for (const [value, text] of menu) picker.add(new Option(text, value));
      picker.addEventListener("change", () => change(domain, id, picker.value));
      line.append(name, picker);
      settings.append(line);
    }
    if (coversPage(domain)) details.querySelector(".btn-refresh").addEventListener("click", refreshPage);
    else details.querySelector(".refresh").remove(); // there's nothing here to refresh
    details.querySelector(".btn-remove").addEventListener("click", () => removeSite(domain));
    return details;
  }

  const setText = (node, text) => {
    if (node.textContent !== text) node.textContent = text;
  };

  /** Brings everything a card says up to date. */
  function fillCard(card, domain) {
    showIcon(card.querySelector(".favicon"), domain);
    if (!domain) return;
    setText(card.querySelector(".summary"), summary(domain));
    const open = expanded.has(domain);
    card.classList.toggle("open", open);
    card.querySelector(".row").setAttribute("aria-expanded", open);
    let details = card.querySelector(".details");
    if (!details && (open || sized.has(domain))) card.append((details = makeDetails(domain)));
    if (!details) return;
    details.inert = !open;
    const [first, last] = [added(domain), changed(domain)];
    setText(details.querySelector(".added"), `Added: ${first ? dates.format(first) : "Not yet"}`);
    setText(details.querySelector(".updated"), `Last updated: ${last > first ? dates.format(last) : "Never"}`);
    const r = S.resolve(domain, sites, temps);
    for (const picker of details.querySelectorAll(".picker")) {
      const s = r[picker.dataset.setting];
      picker.value = s.temp ? RESTART : s.value;
    }
    const refresh = details.querySelector(".btn-refresh");
    if (refresh) refresh.classList.toggle("off", !needsRefresh(domain));
    details.querySelector(".btn-remove").disabled = !listed(domain);
  }

  // ---------------------------------------------------------------------------------------------
  // The list
  // ---------------------------------------------------------------------------------------------
  let viewHeight = 0; // of the scrolling area; it never changes
  let order = []; // every card's domain, top to bottom; the first is the current site's ("" if there isn't one)
  const sized = new Map(); // domain → { index, height, from, to, start, reveal }, for cards that aren't ROW tall
  const cards = new Map(); // domain → its <li>, for those in the document

  /** Works out which cards there are and in what order. */
  function arrange() {
    const all = allDomains();
    all.delete(here);
    const byName = (a, b) => (a < b ? -1 : 1);
    const when = new Map([...all].map((d) => [d, added(d)]));
    const newestFirst = (a, b) => when.get(b) - when.get(a) || byName(a, b);
    order = [here, ...[...all].sort(sortOrder === "alphabetical" ? byName : newestFirst)];
    for (const [domain, size] of sized) {
      size.index = order.indexOf(domain);
      if (size.index < 0) sized.delete(domain), expanded.delete(domain);
    }
    el.empty.hidden = order.length > 1;
  }

  const heightOf = (domain) => (sized.has(domain) ? sized.get(domain).height : ROW);

  /** How far down the list card number `i` starts. */
  function topOf(i) {
    let y = i * ROW;
    for (const size of sized.values()) if (size.index < i) y += size.height - ROW;
    return y;
  }

  /** The card at `y`. */
  function indexAt(y) {
    let [low, high] = [0, order.length - 1];
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (topOf(mid) <= y) low = mid;
      else high = mid - 1;
    }
    return low;
  }

  let listHeight = -1;
  let drawn = { top: 0, bottom: -1 }; // how far the cards in the document reach, short of the ends of the list
  const placed = new WeakMap(); // card → { i, y, height, count } as last written, so only what changed is touched

  /**
   * Puts the cards on screen, and a good many above and below them, into the document, in order, and takes the
   * others out. `refill` updates what they say.
   */
  function render(refill = false) {
    const height = Math.max(0, topOf(order.length) - GAP);
    if (height !== listHeight) el.list.style.height = `${(listHeight = height)}px`;
    let scrollTop = el.scroller.scrollTop;
    for (const size of sized.values()) {
      if (!size.reveal) continue;
      // Growing past the bottom edge: scroll along with it, but never so far that its row leaves at the top.
      const top = topOf(size.index);
      const over = top + size.height - GAP + PAD + PAD_BOTTOM - viewHeight;
      if (Math.min(over, top) > scrollTop) el.scroller.scrollTop = scrollTop = Math.min(over, top);
    }
    const top = scrollTop - PAD;
    const end = top + viewHeight + OVERSCAN * ROW;
    const first = Math.max(0, indexAt(Math.max(0, top)) - OVERSCAN);
    const wanted = new Map(); // domain → [index, top]
    let i = first;
    let y = topOf(first);
    for (; i < order.length && y < end; y += heightOf(order[i++])) wanted.set(order[i], [i, y]);
    drawn = { top: first ? topOf(first) : -Infinity, bottom: i < order.length ? y : Infinity };

    for (const [domain, card] of cards) {
      if (wanted.has(domain)) continue;
      card.remove();
      cards.delete(domain);
    }
    let previous = null;
    const fresh = [];
    for (const [domain, [index, at]] of wanted) {
      let card = cards.get(domain);
      const isNew = !card;
      if (isNew) {
        cards.set(domain, (card = makeCard(domain)));
        if (domain) fresh.push(domain);
      }
      if (isNew || (refill && !card.classList.contains("leaving"))) fillCard(card, domain);
      place(card, index, at, Math.max(0, heightOf(domain) - GAP));
      const next = previous ? previous.nextSibling : el.list.firstChild;
      if (next !== card) el.list.insertBefore(card, next);
      previous = card;
    }
    if (fresh.length) loadIcons(fresh);
  }

  function place(card, i, y, height) {
    const was = placed.get(card) || {};
    if (was.y !== y) card.style.top = `${y}px`;
    if (was.height !== height) card.style.height = `${height}px`;
    if (was.i !== i) card.setAttribute("aria-posinset", i + 1);
    if (was.count !== order.length) card.setAttribute("aria-setsize", order.length);
    placed.set(card, { i, y, height, count: order.length });
  }

  // Scrolling itself is Chromium's business and needs nothing from here, until the cards that are ready run low.
  let scrollFrame = 0;
  el.scroller.addEventListener("scroll", () => {
    if (scrollFrame) return;
    const top = el.scroller.scrollTop - PAD;
    if (top - drawn.top > REFILL_AT && drawn.bottom - top - viewHeight > REFILL_AT) return;
    scrollFrame = requestAnimationFrame(() => ((scrollFrame = 0), render()));
  }, { passive: true });

  /** Cached icons first, then (for missing or old ones) Chromium's current ones. */
  async function loadIcons(domains) {
    const unknown = domains.filter((d) => !ICONS.known(d));
    if (unknown.length) {
      await ICONS.load(unknown);
      unknown.forEach(paintIcon);
    }
    for (const d of domains) if (await ICONS.refresh(d, listed(d))) paintIcon(d);
  }

  function paintIcon(domain) {
    const card = cards.get(domain);
    if (card) showIcon(card.querySelector(".favicon"), domain);
  }

  // ---------------------------------------------------------------------------------------------
  // Expanding and collapsing
  // ---------------------------------------------------------------------------------------------
  // The heights are animated here rather than in CSS: the cards below have to move, come and go, and the list
  // has to scroll, all in step with the card that's changing.
  let animation = 0;

  function resize(domain, to, reveal) {
    const size = sized.get(domain) || { index: order.indexOf(domain), height: ROW };
    sized.set(domain, Object.assign(size, { from: size.height, to, start: performance.now(), reveal }));
    if (!animation) animation = requestAnimationFrame(animate);
  }

  function animate(time) {
    let busy = false;
    for (const size of sized.values()) {
      if (size.height === size.to) continue;
      const t = DURATION ? Math.min(1, Math.max(0, (time - size.start) / DURATION)) : 1;
      size.height = t < 1 ? size.from + (size.to - size.from) * (1 - (1 - t) ** 3) : size.to;
      busy = busy || t < 1;
    }
    render();
    animation = busy ? requestAnimationFrame(animate) : 0;
    let gone = false;
    for (const [domain, size] of sized) {
      if (size.height !== size.to) continue;
      size.reveal = false;
      if (size.to === 0) gone = true;
      if (size.to > ROW) continue;
      sized.delete(domain);
      const card = cards.get(domain);
      if (card && card.querySelector(".details")) card.querySelector(".details").remove();
    }
    if (gone) arrange(), render();
  }

  function expand(domain) {
    expanded.add(domain);
    const card = cards.get(domain);
    fillCard(card, domain);
    resize(domain, ROW + card.querySelector(".details").offsetHeight, true);
  }

  function collapse(domain) {
    const card = cards.get(domain);
    expanded.delete(domain);
    resize(domain, ROW, false);
    fillCard(card, domain);
  }

  /** The up arrow key collapses the card that's in use, or else the last one opened that's on screen. */
  function collapseOne() {
    const box = el.scroller.getBoundingClientRect();
    const visible = [...expanded].filter((d) => {
      const r = cards.has(d) && cards.get(d).getBoundingClientRect();
      return r && r.bottom > box.top && r.top < box.bottom;
    });
    const domain = visible.find((d) => cards.get(d).contains(document.activeElement)) || visible.pop();
    if (domain) collapse(domain);
    return !!domain;
  }

  /** After a key press, Chromium draws a focus ring around whatever has the focus. (Tab carries on from the same place.) */
  const dropFocus = () => document.activeElement && document.activeElement.blur();

  document.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (document.body.classList.contains("settings-open")) {
      if (e.key !== "ArrowLeft" && e.key !== "Escape") return;
      showSettings(false);
      dropFocus();
      e.preventDefault();
    } else if (e.key === "ArrowUp" && collapseOne()) {
      dropFocus();
      e.preventDefault();
    }
  });

  // ---------------------------------------------------------------------------------------------
  // Changing a site
  // ---------------------------------------------------------------------------------------------
  let pendingWrites = 0;

  /** Saves `domain`'s records (null: none) and updates the popover. */
  async function store(domain, record, temp) {
    record ? sites.set(domain, record) : sites.delete(domain);
    temp ? temps.set(domain, temp) : temps.delete(domain);
    render(true);
    pendingWrites++;
    try {
      const [k, t] = [S.siteKey(domain), S.tempKey(domain)];
      await Promise.all([
        record ? chrome.storage.local.set({ [k]: record }) : chrome.storage.local.remove(k),
        temp ? chrome.storage.session.set({ [t]: temp }) : chrome.storage.session.remove(t),
      ]);
    } finally {
      pendingWrites--;
    }
  }

  function change(domain, id, value) {
    const now = Date.now();
    const stamps = { added: added(domain) || now, changed: now }; // both the same: added, and not updated since
    const record = { ...sites.get(domain), ...stamps };
    const temp = { ...temps.get(domain), ...stamps };
    delete record[id];
    delete temp[id];
    if (value === RESTART) {
      temp[id] = true;
    } else {
      // Only save what differs from what the site would get anyway, so it goes on following its parent domain.
      const without = S.resolve(domain, new Map(sites).set(domain, record), new Map(temps).set(domain, temp))[id];
      if (without.value !== value || without.temp) record[id] = value;
    }
    // Once saved, a site stays on the list until it's removed; one that's only allowed until restart is forgotten then.
    const saves = value !== RESTART || sites.has(domain);
    if (!listed(domain)) ICONS.save(domain);
    return store(domain, saves ? record : null, S.has(temp) ? temp : null);
  }

  function removeSite(domain) {
    ICONS.forget(domain);
    if (domain !== here) { // (the current site's card stays, back to the defaults)
      expanded.delete(domain);
      cards.get(domain).classList.add("leaving");
      cards.get(domain).inert = true;
      resize(domain, 0, false);
    }
    store(domain, null, null);
  }

  /** Changes made elsewhere (the import window). What's stored now is what counts: events can trail behind. */
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== "local" && area !== "session") return;
    const [map, prefix] = area === "local" ? [sites, S.SITE] : [temps, S.TEMP];
    const keys = Object.keys(changes).filter((k) => k.startsWith(prefix));
    if (!keys.length || pendingWrites) return;
    const stored = S.toMap(await chrome.storage[area].get(keys), prefix);
    if (pendingWrites) return; // its own event follows
    let any = false;
    for (const key of keys) {
      const domain = key.slice(prefix.length);
      const next = stored.get(domain);
      if (JSON.stringify(next) === JSON.stringify(map.get(domain))) continue;
      next ? map.set(domain, next) : map.delete(domain);
      any = true;
    }
    if (!any) return;
    arrange();
    render(true);
    renderSettings();
  });

  // ---------------------------------------------------------------------------------------------
  // Settings page
  // ---------------------------------------------------------------------------------------------
  function showSettings(show) {
    renderSettings();
    document.body.classList.toggle("settings-open", show);
    el.settingsPage.inert = !show;
    el.mainPage.inert = show;
    (show ? el.btnBack : el.btnSettings).focus({ preventScroll: true, focusVisible: false });
  }

  function renderSettings() {
    for (const button of el.sort.children) button.setAttribute("aria-pressed", button.dataset.sort === sortOrder);
    const all = [...allDomains()];
    const own = (domain, id) => (temps.has(domain) && temps.get(domain)[id] ? "allow" : (sites.get(domain) || {})[id]);
    const count = (id, value) => all.reduce((n, d) => n + (own(d, id) === value), 0);
    const lines = [
      ["Sites added", all.length],
      ["Autoplay allowed", count("autoplay", "allow")],
      ["Modal dialogs allowed", count("popups", "allow")],
      ["Helvetica", count("text", "helvetica")],
      ["Bold", count("text", "bold")],
      ["Helvetica + Bold", count("text", "both")],
    ];
    el.stats.replaceChildren(...lines.map(([name, n]) => {
      const div = document.createElement("div");
      const [dt, dd] = [document.createElement("dt"), document.createElement("dd")];
      dt.textContent = name;
      dd.textContent = n.toLocaleString("en-US");
      div.append(dt, dd);
      return div;
    }));
    el.btnExport.disabled = sites.size === 0 || exporting;
  }

  function say(text, cls = "") {
    el.status.textContent = text;
    el.status.className = `status ${cls}`;
  }

  let exporting = false;

  el.btnSettings.addEventListener("click", () => {
    say("");
    showSettings(true);
  });
  el.sort.addEventListener("click", (e) => {
    const { sort } = e.target.dataset;
    if (!sort || sort === sortOrder) return;
    sortOrder = sort;
    chrome.storage.local.set({ sortOrder });
    renderSettings();
    arrange();
    el.scroller.scrollTop = 0;
    render();
  });
  el.btnBack.addEventListener("click", () => showSettings(false));

  el.btnExport.addEventListener("click", async () => {
    exporting = el.btnExport.disabled = true;
    let result;
    try {
      result = await chrome.runtime.sendMessage({ type: "export" });
    } catch (e) {
      result = { error: String(e.message || e) };
    }
    exporting = false;
    renderSettings();
    if (result && result.ok) say(`Exported ${plural(result.count, "site")} to ${result.path}`, "ok");
    else say(`Export failed: ${(result && result.error) || "unknown error"}`, "failed");
  });

  // On macOS the toolbar popover closes as soon as a file dialog opens, so the file is chosen in a small window
  // of its own, which then comes back here with the result.
  el.btnImport.addEventListener("click", async () => {
    const url = chrome.runtime.getURL("import/import.html");
    const [existing] = await chrome.tabs.query({ url });
    if (existing) await chrome.windows.update(existing.windowId, { focused: true });
    else await chrome.windows.create({ url, type: "popup", width: 420, height: 250 });
    window.close();
  });

  // ---------------------------------------------------------------------------------------------
  // The current tab
  // ---------------------------------------------------------------------------------------------
  const pageUrl = () => (tab ? SITES.eligibleUrl(tab.url || tab.pendingUrl) : null);
  const hostOf = (url) => (url ? SITES.normalizeHost(url.hostname) : "");

  async function refreshOwnIcon() {
    if (!here) return;
    const [domain, { href }] = [here, pageUrl()];
    await ICONS.load([domain]);
    if (await ICONS.refresh(domain, listed(domain), href)) paintIcon(domain);
  }

  chrome.tabs.onUpdated.addListener((tabId, info, updated) => {
    if (!tab || tabId !== tab.id) return;
    tab = updated;
    if (hostOf(pageUrl()) !== here) {
      // It went to another site: start over from there.
      here = hostOf(pageUrl());
      loadedWith = null;
      for (const card of cards.values()) card.remove();
      cards.clear();
      sized.clear();
      expanded.clear();
      arrange();
      render();
    }
    if (info.status !== "complete") return;
    askPage();
    refreshOwnIcon();
  });

  (async () => {
    const [[active], saved, session] = await Promise.all([
      chrome.tabs.query({ active: true, currentWindow: true }),
      chrome.storage.local.get(null),
      chrome.storage.session.get(null),
    ]);
    tab = active || null;
    here = hostOf(pageUrl());
    sites = S.toMap(saved);
    temps = S.toMap(session, S.TEMP);
    if (saved.sortOrder === "alphabetical") sortOrder = saved.sortOrder;
    el.version.textContent = `Version ${chrome.runtime.getManifest().version}`;
    if (session.notice) {
      // Back from the import window.
      chrome.storage.session.remove("notice");
      if (Date.now() - session.notice.at < 15000) {
        document.body.classList.add("no-slide");
        showSettings(true);
        say(session.notice.text, "ok");
        requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.remove("no-slide")));
      }
    }
    // The current site's cached icon is ready before the first paint; the others are a few milliseconds behind.
    if (here) await Promise.race([ICONS.load([here]), new Promise((r) => setTimeout(r, 60))]);
    viewHeight = el.scroller.clientHeight;
    arrange();
    render();
    askPage();
    await refreshOwnIcon();
    ICONS.tidy(listed);
  })();
})();
