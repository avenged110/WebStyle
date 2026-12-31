// background.js
// Copyright © 2026 avenged110.
// SPDX-License-Identifier: GPL-3.0-only
/*
 * WebStyle — service worker.
 *
 * - Text styles: registers them with Chromium so they're injected before a page first paints (no flash of the
 *   original fonts), and brings pages that are already open up to date without a reload.
 * - Blocking happens entirely in the content scripts; this only opens "Allowed until restart" storage to them,
 *   and passes questions about embedded popups between frames.
 * - The "Play Media" / "Pause Media" context-menu item.
 * - Export.
 */
"use strict";

importScripts("shared/sites.js", "shared/settings.js", "shared/format.js");

const SITES = self.WS_SITES;
const S = self.WS_SETTINGS;
const FORMAT = self.WS_FORMAT;
const PREFIX = "ws-";
const MENU_ID = "ws-toggle-media";

// Content scripts read "Allowed until restart" choices themselves. Has to be granted again in every browser session.
chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_AND_UNTRUSTED_CONTEXTS" }).catch(() => {});

const getSites = async () => S.toMap(await chrome.storage.local.get(null));

let queue = Promise.resolve();
/** Serializes work so overlapping storage changes can't interleave. */
const serial = (fn) => (queue = queue.then(fn).catch((e) => console.error("WebStyle:", e)));

// ---------------------------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------------------------
function setupMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create(
      {
        id: MENU_ID,
        title: "Play Media",
        contexts: ["all"],
        visible: false,
        documentUrlPatterns: ["http://*/*", "https://*/*"],
      },
      () => void chrome.runtime.lastError
    );
  });
}

async function initStorage() {
  const { relayKey, sites: v1 } = await chrome.storage.local.get(["relayKey", "sites"]);
  // Secret that signs click relays between frames, so a page can't forge "the user clicked here".
  if (typeof relayKey !== "string" || relayKey.length < 32) {
    const key = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("");
    await chrome.storage.local.set({ relayKey: key });
  }
  // WebStyle 1.0 kept the whole list in one array. Turn it into 2.0's per-site records.
  if (Array.isArray(v1)) {
    const listed = await getSites();
    const text = (f) => (f && f.bold ? (f.helvetica ? "both" : "bold") : f && f.helvetica ? "helvetica" : "original");
    const records = {};
    for (const e of v1) {
      const domain = SITES.normalizeHost(e && e.domain);
      if (!SITES.isValidHost(domain) || listed.has(domain)) continue;
      const added = +e.added || Date.now();
      records[S.siteKey(domain)] = { added, changed: added, text: text(e.features) };
    }
    await chrome.storage.local.set(records);
    await chrome.storage.local.remove("sites");
  }
}

chrome.runtime.onInstalled.addListener(() => {
  setupMenu();
  serial(async () => {
    await initStorage();
    const sites = await getSites();
    await syncStyles(sites);
    await restyleTabs(sites, (host) => SITES.chain(host).some((d) => sites.has(d))); // pages that were open before WebStyle was installed or updated
  });
});

chrome.runtime.onStartup.addListener(() => {
  setupMenu();
  serial(async () => syncStyles(await getSites()));
});

// ---------------------------------------------------------------------------------------------
// Text styles: registered stylesheets (applied to every page load from now on)
// ---------------------------------------------------------------------------------------------

/**
 * One registration per style, however many sites use it, with a match pattern per site. Where a listed subdomain
 * turns a style back off, it's an exclusion; where a deeper one turns it on yet again, that one goes into a
 * second registration ("ws-bold-1"), because an exclusion beats every match within a registration.
 */
function desiredStyles(sites) {
  const out = [];
  for (const style of S.STYLES) {
    const memo = new Map();
    const levels = []; // [{ matches, excludeMatches }]
    const level = (n) => (levels[n] = levels[n] || { matches: [], excludeMatches: [] });
    const visit = (domain) => {
      if (memo.has(domain)) return memo.get(domain);
      const parent = SITES.chain(domain).slice(1).find((d) => sites.has(d) && sites.get(d).text !== undefined);
      const above = parent ? visit(parent) : { on: false, depth: -1 };
      const on = style.on(sites.get(domain).text);
      const here = { on, depth: above.depth };
      if (on && !above.on) level(++here.depth).matches.push(SITES.matchPattern(domain));
      else if (!on && above.on) level(here.depth).excludeMatches.push(SITES.matchPattern(domain));
      memo.set(domain, here);
      return here;
    };
    for (const [domain, record] of sites) if (record.text !== undefined) visit(domain);
    levels.forEach((l, n) =>
      out.push({
        id: `${PREFIX}${style.id}-${n}`,
        matches: l.matches.sort(),
        excludeMatches: l.excludeMatches.sort(),
        css: [style.css],
        allFrames: true,
        matchOriginAsFallback: true,
        runAt: "document_start",
        persistAcrossSessions: true,
      })
    );
  }
  return out;
}

const signature = (s) =>
  JSON.stringify([[...s.matches].sort(), [...(s.excludeMatches || [])].sort(), s.css, s.allFrames, s.matchOriginAsFallback]);

/** The match patterns Chromium accepts, found by halving. Only needed when it has just refused the whole list. */
async function acceptedPatterns(script, patterns) {
  if (!patterns.length) return [];
  const id = PREFIX + "probe";
  try {
    await chrome.scripting.registerContentScripts([{ ...script, id, matches: patterns, excludeMatches: [], persistAcrossSessions: false }]);
    await chrome.scripting.unregisterContentScripts({ ids: [id] });
    return patterns;
  } catch (e) {
    if (patterns.length === 1) return console.error("WebStyle: can't style", patterns[0]), [];
    const half = patterns.length >> 1;
    return [
      ...(await acceptedPatterns(script, patterns.slice(0, half))),
      ...(await acceptedPatterns(script, patterns.slice(half))),
    ];
  }
}

/** Brings the registered stylesheets in line with `sites`, touching only what differs. */
async function syncStyles(sites) {
  const existing = new Map(
    (await chrome.scripting.getRegisteredContentScripts()).filter((s) => s.id.startsWith(PREFIX)).map((s) => [s.id, s])
  );
  const desired = desiredStyles(sites);
  const wanted = new Set(desired.map((s) => s.id));
  const stale = [...existing.keys()].filter((id) => !wanted.has(id));
  for (const script of desired) {
    const old = existing.get(script.id);
    if (old && signature(old) === signature(script)) continue;
    const apply = (s) => (old ? chrome.scripting.updateContentScripts([s]) : chrome.scripting.registerContentScripts([s]));
    try {
      await apply(script);
    } catch (e) {
      // One bad domain fails the whole list: leave just that one out.
      const matches = await acceptedPatterns(script, script.matches);
      const excludeMatches = await acceptedPatterns(script, script.excludeMatches);
      if (matches.length) await apply({ ...script, matches, excludeMatches });
      else if (old) stale.push(script.id);
    }
  }
  if (stale.length) await chrome.scripting.unregisterContentScripts({ ids: stale });
}

// ---------------------------------------------------------------------------------------------
// Text styles: pages that are already open
// ---------------------------------------------------------------------------------------------

/** Runs in a frame: its host (about:blank and srcdoc frames count as their creator's). */
function frameHost() {
  if (location.hostname) return location.hostname;
  try {
    return new URL(self.origin).hostname;
  } catch (e) {
    return "";
  }
}

/** Runs in a frame: turns off the styles named in `off` (each stylesheet's selectors check this attribute). */
function setStylesOff(off) {
  const root = document.documentElement;
  if (!root) return;
  if (off) root.setAttribute("data-webstyle-off", off);
  else root.removeAttribute("data-webstyle-off");
}

async function restyleTab(tab, sites, affected) {
  let frames;
  try {
    frames = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: frameHost,
      injectImmediately: true,
    });
  } catch (e) {
    return; // an error page, or it's gone
  }
  await Promise.all(
    frames.map(async ({ frameId, result: host }) => {
      if (!host || !affected(host)) return;
      const { value } = S.resolve(host, sites, null).text;
      const target = { tabId: tab.id, frameIds: [frameId] };
      const off = S.STYLES.filter((s) => !s.on(value)).map((s) => s.id).join(" ");
      await chrome.scripting.executeScript({ target, func: setStylesOff, args: [off], injectImmediately: true }).catch(() => {});
      for (const style of S.STYLES) {
        if (!style.on(value)) continue;
        // removeCSS first so repeated changes don't stack copies of the same sheet.
        await chrome.scripting.removeCSS({ target, files: [style.css] }).catch(() => {});
        await chrome.scripting.insertCSS({ target, files: [style.css] }).catch(() => {});
      }
    })
  );
}

/**
 * Updates the open tabs whose own (top-level) site is affected; every other tab is left completely alone. A
 * listed site embedded in an unlisted page picks up changes on its next load instead.
 */
async function restyleTabs(sites, affected) {
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  await Promise.all(
    tabs.map((tab) => {
      const u = !tab.discarded && SITES.eligibleUrl(tab.url);
      if (u && affected(u.hostname)) return restyleTab(tab, sites, affected);
    })
  );
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  const changed = new Set();
  for (const key in changes) {
    if (!key.startsWith(S.SITE)) continue;
    const { oldValue, newValue } = changes[key];
    if ((oldValue && oldValue.text) !== (newValue && newValue.text)) changed.add(key.slice(S.SITE.length));
  }
  if (!changed.size) return;
  serial(async () => {
    const sites = await getSites();
    await syncStyles(sites);
    await restyleTabs(sites, (host) => SITES.chain(host).some((d) => changed.has(d)));
  });
});

// ---------------------------------------------------------------------------------------------
// Messages from content scripts
// ---------------------------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || typeof msg !== "object" || !sender.tab) return;
  if (msg.type === "menu") {
    const visible = msg.state === "play" || msg.state === "pause";
    chrome.contextMenus.update(
      MENU_ID,
      { visible, title: msg.state === "pause" ? "Pause Media" : "Play Media" },
      () => void chrome.runtime.lastError
    );
  } else if (msg.type === "popup-frame" && sender.frameId === 0) {
    // The top page asks about a popup that's embedded from another site; only that frame answers.
    const { op, index } = msg;
    chrome.tabs.sendMessage(sender.tab.id, { type: "popup-frame", op, index }).then(reply, () => reply(null));
    return true;
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID || !tab || tab.id === undefined) return;
  chrome.tabs.sendMessage(tab.id, { type: "toggleMedia" }, { frameId: info.frameId || 0 }, () => void chrome.runtime.lastError);
});

// ---------------------------------------------------------------------------------------------
// Messages from the popover and the import window
// ---------------------------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || typeof msg !== "object" || !String(sender.url || "").startsWith(chrome.runtime.getURL(""))) return;
  if (msg.type === "export") {
    exportSettings().then(reply);
    return true;
  }
  if (msg.type === "show-popup") {
    // Sent by the import window as it closes: back to the popover's settings page, with the result.
    chrome.storage.session.set({ notice: { text: String(msg.notice), at: Date.now() } });
    setTimeout(() => chrome.action.openPopup().catch(() => {}), 300);
  }
});

// ---------------------------------------------------------------------------------------------
// Export (saved straight to the default download folder, like TabBackup)
// ---------------------------------------------------------------------------------------------

/** Resolves with the final file path once the download completes; rejects if it's interrupted. */
function download(filename, text) {
  return new Promise((resolve, reject) => {
    let id = null;
    const pending = [];
    const settle = (item) => {
      if (item.state === "complete") {
        chrome.downloads.onChanged.removeListener(onChanged);
        chrome.downloads.search({ id }).then(([d]) => resolve(d ? d.filename : filename));
      } else if (item.state === "interrupted") {
        chrome.downloads.onChanged.removeListener(onChanged);
        reject(new Error(item.error === "USER_CANCELED" ? "it was canceled." : `the download was interrupted (${item.error || "unknown"}).`));
      }
    };
    const onChanged = (delta) => {
      const item = { state: delta.state && delta.state.current, error: delta.error && delta.error.current };
      if (id === null) pending.push([delta.id, item]);
      else if (delta.id === id) settle(item);
    };
    chrome.downloads.onChanged.addListener(onChanged);
    chrome.downloads
      .download({
        url: "data:text/plain;charset=utf-8," + encodeURIComponent(text),
        filename,
        conflictAction: "uniquify",
        saveAs: false,
      })
      .then(async (newId) => {
        id = newId;
        for (const [pid, item] of pending) if (pid === id) settle(item);
        const [d] = await chrome.downloads.search({ id });
        if (d) settle(d);
      })
      .catch((e) => {
        chrome.downloads.onChanged.removeListener(onChanged);
        reject(e);
      });
  });
}

async function exportSettings() {
  const now = new Date();
  try {
    const sites = await getSites();
    if (!sites.size) throw new Error("there's nothing to export yet.");
    const path = await download(`WebStyle Settings ${FORMAT.stamp(now)}.txt`, FORMAT.buildText(sites, now));
    return { ok: true, path, count: sites.size };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}
