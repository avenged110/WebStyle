// format.js
// Copyright © 2026 avenged110.
// SPDX-License-Identifier: GPL-3.0-only
/*
 * WebStyle — settings export file format. Shared by the exporter (background.js) and the import window.
 * Requires shared/sites.js and shared/settings.js.
 *
 *   WEBSTYLE2-3f8a61c2d95e07b4
 *
 *   WebStyle Settings
 *   Exported 2026-12-30 at 14.03.11
 *   ––––––––––––––––––––––––––––––––––––––––
 *   chewy.com        allow-autoplay helvetica    added 2026-11-08 at 14.03.11    changed 2026-12-30 at 09.15.00
 *   ebay.com         helvetica bold              added 2026-11-09 at 14.03.11    changed 2026-11-09 at 14.03.11
 *   shop.chewy.com   block-autoplay original     added …
 *
 * Each line: the site, what's set for it ("none" for nothing), when it was added, and when it was last changed.
 * Files exported by WebStyle 1.0 (WEBSTYLE1, which has only the font words and "added") are read too.
 */
(function (root) {
  "use strict";

  const SITES = root.WS_SITES;
  const S = root.WS_SETTINGS;
  const SIGNATURE = "WEBSTYLE2-3f8a61c2d95e07b4";
  const KNOWN = /^WEBSTYLE([12])-3f8a61c2d95e07b4$/;
  const TITLE = "WebStyle Settings";
  const RULE = "–".repeat(40);
  const MAX_ENTRIES = 100000;

  const pad = (n) => String(n).padStart(2, "0");

  /** Local date/time as "2026-11-09 at 14.03.11" (same style as TabBackup). */
  function stamp(d) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} at ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}`;
  }

  const TEXT_WORDS = { original: "original", helvetica: "helvetica", bold: "bold", both: "helvetica bold" };

  function words(record) {
    const out = [];
    for (const id of S.BLOCKERS) if (record[id]) out.push(`${record[id]}-${id}`);
    if (record.text) out.push(TEXT_WORDS[record.text]);
    return out.join(" ") || "none";
  }

  /** `sites`: Map(domain → record). */
  function buildText(sites, now = new Date()) {
    const rows = [...sites]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([domain, r]) => [domain, words(r), r]);
    const dw = rows.reduce((n, r) => Math.max(n, r[0].length), 0);
    const ww = rows.reduce((n, r) => Math.max(n, r[1].length), 0);
    const lines = rows.map(([domain, w, r]) => {
      let line = `${domain.padEnd(dw)}    ${w.padEnd(ww)}`;
      if (r.added) line += `    added ${stamp(new Date(r.added))}`;
      if (r.changed) line += `    changed ${stamp(new Date(r.changed))}`;
      return line.trimEnd();
    });
    return [SIGNATURE, "", TITLE, `Exported ${stamp(now)}`, RULE, ...lines].join("\n") + "\n";
  }

  const DATES = /^(?:added\s+(\S+\s+at\s+\S+))?\s*(?:changed\s+(\S+\s+at\s+\S+))?$/i;
  const DATE = /^(\d{4})-(\d{2})-(\d{2})\s+at\s+(\d{2})\.(\d{2})\.(\d{2})$/i;

  function parseDate(text) {
    const m = DATE.exec(text);
    const d = m && new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
    if (!m || isNaN(d.getTime()) || d.getMonth() !== +m[2] - 1 || d.getDate() !== +m[3]) return 0;
    return d.getTime();
  }

  /**
   * Parse an export file. Returns Map(domain → record). Throws an Error with a user-facing message if the file
   * isn't a well-formed WebStyle settings file.
   */
  function parseText(text, now = Date.now()) {
    const lines = String(text).replace(/^\uFEFF/, "").split(/\r?\n/);
    const known = KNOWN.exec(lines[0].trim());
    if (!known) throw new Error("This isn't a WebStyle settings file.");
    const legacy = known[1] === "1"; // 1.0 knew only fonts, and "none" meant the original ones
    const ruleAt = lines.findIndex((l, i) => i > 0 && /^[–-]{10,}$/.test(l.trim()));
    if (ruleAt < 0 || !lines.slice(1, ruleAt).some((l) => l.trim() === TITLE)) {
      throw new Error("This settings file is incomplete or has been altered.");
    }
    const out = new Map();
    for (let i = ruleAt + 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      const at = line.search(/\s+(added|changed)\s/i);
      const head = (at < 0 ? line : line.slice(0, at)).split(/\s+/);
      const domain = SITES.normalizeHost(head[0]);
      if (!SITES.isValidHost(domain)) {
        throw new Error(`Line ${i + 1} isn't a valid site: “${line.length > 40 ? line.slice(0, 40) + "…" : line}”`);
      }

      const record = { added: now, changed: now };
      const fonts = new Set();
      for (const raw of head.slice(1)) {
        const word = raw.toLowerCase();
        const m = /^(allow|block)-(autoplay|popups)$/.exec(word);
        if (m) record[m[2]] = m[1];
        else if (word === "helvetica" || word === "bold") fonts.add(word);
        else if (word === "original" || (word === "none" && legacy)) record.text = "original";
        else if (word === "none") continue; // listed, with nothing set
        else throw new Error(`Line ${i + 1} has an unknown setting: “${raw.slice(0, 40)}”.`);
      }
      if (fonts.size) record.text = fonts.size === 2 ? "both" : [...fonts][0];

      if (at >= 0) {
        const m = DATES.exec(line.slice(at).trim());
        const added = m && m[1] ? parseDate(m[1]) : now;
        const changed = m && m[2] ? parseDate(m[2]) : added;
        if (!m || !added || !changed) throw new Error(`Line ${i + 1} has an invalid date.`);
        record.added = added;
        record.changed = changed;
      }
      if (!out.has(domain)) out.set(domain, record);
      if (out.size > MAX_ENTRIES) throw new Error("This file has too many entries to be a WebStyle settings file.");
    }
    return out;
  }

  root.WS_FORMAT = { SIGNATURE, buildText, parseText, stamp };
})(typeof globalThis !== "undefined" ? globalThis : self);
