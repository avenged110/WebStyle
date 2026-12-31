// settings.js
// Copyright © 2026 avenged110.
// SPDX-License-Identifier: GPL-3.0-only
/*
 * WebStyle — the per-site settings, and how they're stored and resolved.
 * Loaded by the service worker, the content scripts, the popover and the import window. Requires sites.js.
 *
 * Every listed site is its own record, so a page reads only the few records that can apply to it and a change
 * writes only one, however long the list is:
 *
 *   chrome.storage.local    "site:example.com" → { added, changed, autoplay?, popups?, text? }
 *   chrome.storage.session  "temp:example.com" → { added, changed, autoplay?: true, popups?: true }
 *
 *   autoplay, popups   "block" | "allow"
 *   text               "original" | "helvetica" | "bold" | "both"
 *   added, changed     epoch milliseconds
 *
 * A record holds only what was set for that site; one with nothing set is still a site on the list. Anything
 * missing comes from the closest listed parent domain (example.com for mail.example.com), then from the defaults.
 * "temp:" records are the "Allowed until restart" choices: Chromium itself forgets session storage when it quits.
 */
(function (root) {
  "use strict";

  const SITES = root.WS_SITES;

  const BLOCKERS = ["autoplay", "popups"];
  const IDS = [...BLOCKERS, "text"];
  const DEFAULTS = { autoplay: "block", popups: "block", text: "original" };
  const VALUES = {
    autoplay: ["block", "allow"],
    popups: ["block", "allow"],
    text: ["original", "helvetica", "bold", "both"],
  };

  /** Text styles: each is a stylesheet guarded by :root:not([data-webstyle-off~="<id>"]). */
  const STYLES = [
    { id: "helvetica", css: "css/helvetica.css", on: (text) => text === "helvetica" || text === "both" },
    { id: "bold", css: "css/bold.css", on: (text) => text === "bold" || text === "both" },
  ];

  const SITE = "site:";
  const TEMP = "temp:";
  const siteKey = (domain) => SITE + domain;
  const tempKey = (domain) => TEMP + domain;

  /** A stored record with only known, valid fields, or null if there's nothing usable in it. */
  function clean(record) {
    if (!record || typeof record !== "object") return null;
    const out = { added: +record.added || 0, changed: +record.changed || +record.added || 0 };
    for (const id of IDS) if (VALUES[id].includes(record[id])) out[id] = record[id];
    return out;
  }

  /** { "site:a.com": record, … } (or "temp:") → Map(domain → record). */
  function toMap(items, prefix = SITE) {
    const map = new Map();
    for (const key in items) {
      if (!key.startsWith(prefix)) continue;
      const record = prefix === SITE ? clean(items[key]) : items[key];
      if (record) map.set(key.slice(prefix.length), record);
    }
    return map;
  }

  const has = (record) => !!record && IDS.some((id) => record[id] !== undefined);

  /**
   * What applies on `host`, given the records (Maps) for it and its parent domains:
   *   { autoplay: { value, temp, from }, popups: { … }, text: { … } }
   * `from` is the domain whose record decided, or null for the default. The closest domain wins, and at the
   * same domain "until restart" beats the saved value.
   */
  function resolve(host, sites, temps) {
    const chain = SITES.chain(host);
    const out = {};
    for (const id of IDS) {
      out[id] = { value: DEFAULTS[id], temp: false, from: null };
      for (const domain of chain) {
        const t = temps && temps.get(domain);
        if (t && t[id] === true) {
          out[id] = { value: "allow", temp: true, from: domain };
          break;
        }
        const s = sites.get(domain);
        if (s && s[id] !== undefined) {
          out[id] = { value: s[id], temp: false, from: domain };
          break;
        }
      }
    }
    return out;
  }

  root.WS_SETTINGS = { IDS, BLOCKERS, DEFAULTS, VALUES, STYLES, SITE, TEMP, siteKey, tempKey, clean, toMap, has, resolve };
})(typeof globalThis !== "undefined" ? globalThis : self);
