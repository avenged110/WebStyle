// config.js
// Copyright © 2026 avenged110.
// SPDX-License-Identifier: GPL-3.0-only
/*
 * WebStyle — this page's settings, for the isolated-world content scripts (autoplay.js and popups.js).
 *
 * Blocking follows the TOP-level site, so allowing autoplay on a site also allows the players embedded in it.
 * Only the records of that site and its parent domains are read, once per frame, and changes are applied from
 * the change event itself. The popover asks what the page was loaded with, to know if it needs refreshing.
 */
(() => {
  "use strict";

  if (globalThis.WS_CONFIG) return;
  const SITES = globalThis.WS_SITES;
  const S = globalThis.WS_SETTINGS;
  const isTop = window === window.top;

  function topLevelHost() {
    if (isTop) {
      if (location.hostname) return location.hostname;
      // about:blank / about:srcdoc popups inherit their opener's origin.
      try {
        return new URL(self.origin).hostname;
      } catch (e) {
        return "";
      }
    }
    try {
      const ao = location.ancestorOrigins;
      if (ao && ao.length) {
        const origin = ao[ao.length - 1];
        if (origin && origin !== "null") return new URL(origin).hostname;
      }
    } catch (e) {}
    try {
      return window.top.location.hostname;
    } catch (e) {}
    try {
      if (document.referrer) return new URL(document.referrer).hostname;
    } catch (e) {}
    return "";
  }

  const host = topLevelHost();
  const chain = SITES.chain(host);
  const localKeys = [...chain.map(S.siteKey), "relayKey"];
  const sessionKeys = chain.map(S.tempKey);

  let local = {};
  let session = {};
  let loaded = false;
  let seq = 0;
  let current = null;
  let loadedWith = null; // every setting as it was when the page loaded
  const listeners = [];
  const config = { host, isTop, relayKey: "", onChange };

  /** Calls `fn(settings)` once they're known and again after every change that affects this page. */
  function onChange(fn) {
    listeners.push(fn);
    if (current) fn(current);
  }

  function publish() {
    loaded = true;
    if (typeof local.relayKey === "string") config.relayKey = local.relayKey;
    const r = S.resolve(host, S.toMap(local), S.toMap(session, S.TEMP));
    const next = { autoplay: r.autoplay.value, popups: r.popups.value };
    loadedWith = loadedWith || { ...next, text: r.text.value };
    if (current && current.autoplay === next.autoplay && current.popups === next.popups) return;
    current = next;
    for (const fn of listeners) {
      try {
        fn(current);
      } catch (e) {}
    }
  }

  /** Reads one storage area; an unreadable one counts as empty (session storage opens to pages a moment after launch). */
  function read(area, keys) {
    return new Promise((resolve) => {
      try {
        chrome.storage[area].get(keys, (items) => resolve(chrome.runtime.lastError || !items ? null : items));
      } catch (e) {
        resolve(null);
      }
    });
  }

  async function load() {
    const mine = ++seq;
    loaded = false;
    const [l, s] = await Promise.all([read("local", localKeys), read("session", sessionKeys)]);
    if (mine !== seq) return; // a newer read superseded this one
    if (l) local = l;
    session = s || {};
    publish();
  }

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      const [store, keys] = area === "local" ? [local, localKeys] : area === "session" ? [session, sessionKeys] : [null, []];
      const mine = keys.filter((k) => k in changes);
      if (!mine.length) return;
      if (!loaded) return void load(); // a read is in flight that this change may have overtaken
      for (const k of mine) {
        if (changes[k].newValue === undefined) delete store[k];
        else store[k] = changes[k].newValue;
      }
      publish();
    });
    if (isTop) {
      chrome.runtime.onMessage.addListener((msg, sender, reply) => {
        if (msg && msg.type === "loaded-with") reply(loadedWith);
      });
    }
  } catch (e) {}
  // Settings may have changed while the page sat in the back/forward cache.
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) load();
  });

  globalThis.WS_CONFIG = config;
  load();
})();
