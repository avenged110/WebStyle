// sites.js
// Copyright © 2026 avenged110.
// SPDX-License-Identifier: GPL-3.0-only
/*
 * WebStyle — domain helpers. Loaded by the service worker, the content scripts, the popover and the import window.
 *
 * A listed domain covers itself and every subdomain. When listed domains overlap, the closest one decides,
 * setting by setting, so "mail.example.com" can override just one thing about "example.com".
 */
(function (root) {
  "use strict";

  const SITES = {};
  const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
  // Chromium accepts underscores in hostnames (so a visited site can have one), so imports must too.
  const LABEL = /^(?!-)[a-z0-9_-]{1,63}(?<!-)$/;

  /** Lowercase, drop a trailing dot and a single leading "www." */
  SITES.normalizeHost = function normalizeHost(host) {
    let h = String(host || "").trim().toLowerCase().replace(/\.+$/, "");
    if (h.startsWith("www.") && h.length > 4) h = h.slice(4);
    return h;
  };

  SITES.isIp = (h) => IPV4.test(h) || h.startsWith("[");

  /** `host` and every parent domain, closest first: a.b.com → ["a.b.com", "b.com", "com"]. IPs stand alone. */
  SITES.chain = function chain(host) {
    const h = SITES.normalizeHost(host);
    if (!h) return [];
    if (SITES.isIp(h)) return [h];
    const out = [h];
    for (let i = h.indexOf("."); i >= 0; i = h.indexOf(".", i + 1)) out.push(h.slice(i + 1));
    return out;
  };

  /** A domain name, a single-label host like "localhost", an IPv4 address, or a bracketed IPv6 address. */
  SITES.isValidHost = function isValidHost(host) {
    const h = String(host || "").toLowerCase();
    if (!h || h.length > 253) return false;
    if (IPV4.test(h)) return true;
    if (/^\[[0-9a-f:.]+\]$/.test(h)) {
      try {
        return new URL(`http://${h}/`).hostname === h;
      } catch (e) {
        return false;
      }
    }
    return h.split(".").every((l) => LABEL.test(l));
  };

  /** Match pattern for a domain and its subdomains (exact host only for IP addresses). */
  SITES.matchPattern = (domain) => (SITES.isIp(domain) ? `*://${domain}/*` : `*://*.${domain}/*`);

  /** Pages where Chromium never lets extensions run. */
  const RESTRICTED = [
    (u) => u.hostname === "chromewebstore.google.com",
    (u) => u.hostname === "chrome.google.com" && u.pathname.startsWith("/webstore"),
  ];

  /** The URL object if WebStyle can run on this tab URL, else null. */
  SITES.eligibleUrl = function eligibleUrl(rawUrl) {
    let u;
    try {
      u = new URL(rawUrl);
    } catch (e) {
      return null;
    }
    if ((u.protocol !== "http:" && u.protocol !== "https:") || !u.hostname) return null;
    if (RESTRICTED.some((t) => t(u))) return null;
    return u;
  };

  root.WS_SITES = SITES;
})(typeof globalThis !== "undefined" ? globalThis : self);
