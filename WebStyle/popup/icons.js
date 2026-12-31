// icons.js
// Copyright © 2026 avenged110.
// SPDX-License-Identifier: GPL-3.0-only
/*
 * WebStyle — favicon cache for the popover.
 *
 * Icons are kept on disk (IndexedDB) as ready-to-show data: URLs, so they're there the moment a row is. Each is
 * refreshed from Chromium's own favicon store now and then, after the cached copy is already on screen. Nothing
 * is ever requested from the sites themselves, so a site that's never been visited shows a globe until it is.
 */
"use strict";

(() => {
  const SIZE = 48; // drawn at 20–28 points, so sharp on Retina displays
  const REFRESH_MS = 7 * 24 * 60 * 60 * 1000;
  const STORE = "icons";

  const memory = new Map(); // domain → { src, at }; src "" when there's no icon
  const checked = new Set(); // refreshed (or found to need none) since the popover opened

  let opening = null;
  function database() {
    opening = opening || new Promise((resolve, reject) => {
      const req = indexedDB.open("webstyle-icons", 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return opening;
  }

  async function write(change) {
    try {
      const db = await database();
      change(db.transaction(STORE, "readwrite").objectStore(STORE));
    } catch (e) {} // without the cache, icons still come from Chromium
  }

  /** Reads the cached icons of `domains` into memory. */
  async function load(domains) {
    const missing = domains.filter((d) => !memory.has(d));
    if (!missing.length) return;
    try {
      const store = (await database()).transaction(STORE).objectStore(STORE);
      await Promise.all(
        missing.map(
          (d) =>
            new Promise((resolve) => {
              const req = store.get(d);
              req.onsuccess = req.onerror = () => {
                if (!memory.has(d)) memory.set(d, req.result || { src: "", at: 0 });
                resolve();
              };
            })
        )
      );
    } catch (e) {
      for (const d of missing) if (!memory.has(d)) memory.set(d, { src: "", at: 0 });
    }
  }

  /** Chromium's icon for a page as a data: URL. */
  async function fromChromium(pageUrl) {
    const res = await fetch(chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(pageUrl)}&size=${SIZE}`));
    const bytes = new Uint8Array(await res.arrayBuffer());
    let binary = "";
    for (const b of bytes) binary += String.fromCharCode(b);
    return `data:image/png;base64,${btoa(binary)}`;
  }

  /** What Chromium answers when it doesn't know a page's icon. */
  let blank = null;
  const blankIcon = () => (blank = blank || fromChromium("https://webstyle.invalid/"));

  /**
   * Brings one icon up to date if it's missing or old. Resolves true if it changed. `pageUrl` is the exact page
   * when the site is open right now: the best source, so its icon is checked every time. `keep`: whether to store
   * it on disk (only for sites on the list, so the cache never becomes a record of where you've been).
   */
  async function refresh(domain, keep, pageUrl) {
    const have = memory.get(domain);
    if (!have || (checked.has(domain) && !pageUrl)) return false;
    checked.add(domain);
    if (!pageUrl && have.src && Date.now() - have.at < REFRESH_MS) return false;
    const pages = [pageUrl, `https://${domain}/`, `https://www.${domain}/`, `http://${domain}/`].filter(Boolean);
    try {
      const none = await blankIcon();
      for (const page of pages) {
        const src = await fromChromium(page);
        if (src === none) continue;
        const next = { src, at: Date.now() };
        memory.set(domain, next);
        // Only write when there's something new to remember, or the date is due.
        if (keep && (src !== have.src || next.at - have.at > REFRESH_MS / 7)) write((store) => store.put(next, domain));
        return src !== have.src;
      }
    } catch (e) {}
    return false; // Chromium has forgotten it (or never knew it): keep what's cached
  }

  /** Stores a site's icon: it has just been added to the list. */
  function save(domain) {
    const have = memory.get(domain);
    if (have && have.src) write((store) => store.put(have, domain));
  }

  /** Takes a site's icon off the disk. */
  const forget = (domain) => write((store) => store.delete(domain));

  /** Takes every icon off the disk whose site isn't on the list anymore. */
  const tidy = (listed) =>
    write((store) => {
      const req = store.getAllKeys();
      req.onsuccess = () => req.result.forEach((domain) => listed(domain) || store.delete(domain));
    });

  globalThis.WS_ICONS = {
    load,
    refresh,
    save,
    forget,
    tidy,
    get: (domain) => (memory.get(domain) || {}).src || "",
    known: (domain) => memory.has(domain),
  };
})();
