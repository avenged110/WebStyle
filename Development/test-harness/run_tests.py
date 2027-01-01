#!/usr/bin/env python3
# run_tests.py
# Copyright © 2026 avenged110.
# SPDX-License-Identifier: GPL-3.0-only
"""WebStyle end-to-end tests: settings, text styles, popover, backup and restore
(stdlib only; drives /Applications/Chromium.app headless over DevTools).

Usage: python3 run_tests.py <extension dir> <test-site dir>
"""
import functools
import http.server
import json
import os
import sys
import threading
import time

from cdp import Browser

EXT, SITE = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=SITE))
threading.Thread(target=server.serve_forever, daemon=True).start()

passed = failed = 0


def check(name, cond, detail=""):
    global passed, failed
    passed, failed = passed + bool(cond), failed + (not cond)
    print(f"  ok   {name}" if cond else f"  FAIL {name}   {detail}", flush=True)


def wait(fn, timeout=5):
    end = time.time() + timeout
    while True:
        v = fn()
        if v or time.time() > end:
            return v
        time.sleep(0.1)


b = Browser(EXT, server.server_address[1])
w = b.worker()
T0 = 1700000000000


def clear():
    w.eval("""chrome.storage.local.get(null).then(o => chrome.storage.local.remove(Object.keys(o).filter(k => k.startsWith('site:'))))
      .then(() => chrome.storage.session.clear())""")
    time.sleep(0.6)


def put(sites=None, temps=None):
    """Replaces every record: {domain: {setting: value}}."""
    clear()
    full = lambda prefix, d: {prefix + k: {"added": T0, "changed": T0, **v} for k, v in (d or {}).items()}
    w.eval(f"chrome.storage.local.set({json.dumps(full('site:', sites))}).then(() => chrome.storage.session.set({json.dumps(full('temp:', temps))}))")
    time.sleep(0.8)  # let the worker re-register and update open tabs


def saved(area="local"):
    prefix = "site:" if area == "local" else "temp:"
    return w.eval(f"chrome.storage.{area}.get(null).then(o => Object.fromEntries(Object.entries(o).filter(([k]) => k.startsWith('{prefix}')).map(([k, v]) => [k.slice(5), v])))")


def settings_of(record):
    return {k: v for k, v in (record or {}).items() if k not in ("added", "changed")}


def open_tab(host, path="/index.html"):
    w.eval(f"chrome.tabs.create({{url: 'http://{host}{path}'}}).then(() => 0)")
    p = b.page(f"//{host}{path}")
    wait(lambda: p.eval("document.readyState") == "complete")
    time.sleep(0.3)
    return p


STYLE_JS = """(() => {
  const s = (el) => { const c = getComputedStyle(el); return [c.fontFamily, c.fontWeight]; };
  return { p: s(document.getElementById('p')), icon: s(document.getElementById('icon')),
           srcdoc: s(document.getElementById('same').contentDocument.getElementById('p')),
           off: document.documentElement.getAttribute('data-webstyle-off') };
})()"""
styles = lambda p: p.eval(STYLE_JS)
regs = lambda: w.eval("chrome.scripting.getRegisteredContentScripts().then(r => r.map(x => [x.id, x.matches, x.excludeMatches || []]).sort())")
HELV, GEORGIA = "Helvetica, sans-serif", "Georgia, serif"


def reload(p):
    p.eval("location.reload()")
    time.sleep(1)


# ------------------------------------------------------------------ popover helpers
def popover(host):
    w.eval(f"chrome.tabs.query({{url: '*://{host}/*'}}).then(([t]) => chrome.tabs.update(t.id, {{active: true}}).then(() => chrome.windows.update(t.windowId, {{focused: true}})))")
    w.eval("chrome.action.openPopup().then(() => 0)")
    pop = b.page("/popup/popup.html")
    wait(lambda: pop.eval("!!document.querySelector('.card')"))
    time.sleep(0.5)
    return pop


def shut(pop):
    pop.eval("window.close(), 0")
    pop.close()
    time.sleep(0.4)


def cards(pop):
    """[domain, subtitle, has the "This Site" badge], top to bottom."""
    return pop.eval("[...document.querySelectorAll('.card')].map(c => [c.querySelector('.domain').textContent, c.querySelector('.summary').textContent, !!c.querySelector('.badge')])")


def subtitles(pop):
    return {d: s for d, s, _ in cards(pop)}


def details(pop, domain):
    """What an expanded card shows, or None for a collapsed one."""
    return pop.eval("""((domain) => { const c = document.querySelector(`[data-domain="${domain}"]`), d = c && c.querySelector('.details');
      if (!d || !c.classList.contains('open')) return null;
      const v = (id) => d.querySelector(`[data-setting=${id}]`).value, r = d.querySelector('.btn-refresh');
      return { added: d.querySelector('.added').textContent, updated: d.querySelector('.updated').textContent, autoplay: v('autoplay'), popups: v('popups'), text: v('text'),
        refresh: r && !r.classList.contains('off'), room: !!r, remove: !d.querySelector('.btn-remove').disabled, subtitle: c.querySelector('.summary').textContent }; })(%s)""" % json.dumps(domain))


def click(pop, selector):
    x, y = pop.eval(f"(() => {{ const r = document.querySelector({json.dumps(selector)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }})()")
    pop.click(x, y)
    time.sleep(0.35)


def card(domain, inside=".row"):
    return f'[data-domain="{domain}"] {inside}'


def toggle(pop, domain):
    click(pop, card(domain))


def choose(pop, domain, setting, value):
    pop.eval(f"(() => {{ const s = document.querySelector({json.dumps(card(domain, f'[data-setting={setting}]'))}); s.value = {json.dumps(value)}; s.dispatchEvent(new Event('change')); }})()")
    time.sleep(0.9)


NORMAL = "Blocking autoplay and modal dialogs"


try:
    # ------------------------------------------------------------------ format
    print("Backup format")
    r = w.eval("""(() => {
      const now = Date.now(), day = 86400000;
      const s = new Map([['ebay.com', {added: now - day, changed: now, text: 'both'}], ['chewy.com', {added: now, changed: now, autoplay: 'allow', text: 'helvetica'}],
        ['shop.chewy.com', {added: now, changed: now, autoplay: 'block', text: 'original'}], ['my_site.example.com', {added: now, changed: now, popups: 'allow'}], ['plain.org', {added: now, changed: now}]]);
      const t = WS_FORMAT.buildText(s), back = WS_FORMAT.parseText(t), errs = [];
      for (const bad of ['hello', t.replace('WebStyle Settings', 'X'), t.replace('ebay.com', 'ebay..com'), t.replace('helvetica bold', 'comic sans'),
                         t.replace(/added \\d{4}-\\d\\d-\\d\\d/, 'added 2026-02-31')]) {
        try { WS_FORMAT.parseText(bad); errs.push(null); } catch (e) { errs.push(e.message); }
      }
      const sec = (r) => JSON.stringify({...r, added: Math.floor(r.added / 1000), changed: Math.floor(r.changed / 1000)}, Object.keys(r).sort());
      return {t, same: back.size === s.size && [...s].every(([d, r]) => back.has(d) && sec(back.get(d)) === sec(r)), errs};
    })()""")
    print("    " + r["t"].strip().replace("\n", "\n    "))
    check("everything survives a round trip", r["same"])
    check("malformed files are rejected with messages", all(r["errs"]), r["errs"])
    r = w.eval("""[...WS_FORMAT.parseText('WEBSTYLE1-3f8a61c2d95e07b4\\n\\nWebStyle Settings\\nExported x\\n––––––––––––––––––––\\n' +
      'ebay.com       bold helvetica    added 2026-11-09 at 14.03.11\\nsub.ebay.com   none              added 2026-10-02 at 09.15.00\\nlone.org       none\\n')].map(([d, r]) => [d, r.text])""")
    check("backups from 1.0 can be read", r == [["ebay.com", "both"], ["sub.ebay.com", "original"], ["lone.org", "original"]], r)

    # ------------------------------------------------------------------ upgrade
    print("Upgrade from 1.0")
    w.eval(f"""chrome.storage.local.set({{sites: [{{domain: 'ebay.com', added: {T0}, features: {{bold: true, helvetica: true}}}}, {{domain: 'x.ebay.com', added: {T0}, features: {{bold: false, helvetica: false}}}},
      {{domain: 'imdb.com', added: {T0}, features: {{bold: false, helvetica: true}}}}, {{domain: 'off.org', added: {T0}, features: {{}}}}]}}).then(initStorage)""")
    s = saved()
    check("the old list becomes per-site records", {d: r["text"] for d, r in s.items()} == {"ebay.com": "both", "x.ebay.com": "original", "imdb.com": "helvetica", "off.org": "original"} and s["ebay.com"]["added"] == T0, s)
    check("the old list is gone", w.eval("chrome.storage.local.get('sites').then(o => 'sites' in o)") is False)

    # ------------------------------------------------------------------ text styles
    print("Text styles")
    clear()
    p = open_tab("site-a.test")
    check("unlisted site is untouched", styles(p)["p"] == [GEORGIA, "300"])
    put({"site-a.test": {"text": "helvetica"}})
    s = styles(p)
    check("Helvetica applied without a reload, same-site frames included", s["p"] == [HELV, "300"] and s["srcdoc"][0] == HELV, s)
    check("icon fonts are left alone", "Material Icons" in s["icon"][0], s)
    reload(p)
    s = styles(p)
    check("applied from the start after a reload", s["p"] == [HELV, "300"] and s["off"] is None, s)
    put({"site-a.test": {"text": "bold"}})
    check("switched to bold live", styles(p)["p"] == [GEORGIA, "700"], styles(p))
    reload(p)
    check("still only bold after a reload", styles(p)["p"] == [GEORGIA, "700"])

    put({"site-a.test": {"text": "both"}, "sub.site-a.test": {"text": "helvetica"}, "deep.sub.site-a.test": {"text": "both"}, "auto.site-a.test": {"autoplay": "allow"}})
    check("one registration per style and level", [[i, m, x] for i, m, x in regs()] == [
        ["ws-bold-0", ["*://*.site-a.test/*"], ["*://*.sub.site-a.test/*"]], ["ws-bold-1", ["*://*.deep.sub.site-a.test/*"], []],
        ["ws-helvetica-0", ["*://*.site-a.test/*"], []]], regs())
    sub, deep, auto, www = (open_tab(h + "site-a.test") for h in ("sub.", "deep.sub.", "auto.", "www."))
    check("a subdomain overrides its parent", styles(sub)["p"] == [HELV, "300"], styles(sub))
    check("a deeper one overrides again", styles(deep)["p"] == [HELV, "700"], styles(deep))
    check("a subdomain that only allows autoplay keeps the parent's text", styles(auto)["p"] == [HELV, "700"], styles(auto))
    check("www. counts as the site itself", styles(www)["p"] == [HELV, "700"])
    w.eval("chrome.storage.local.remove('site:sub.site-a.test')")
    time.sleep(0.8)
    check("removing the subdomain falls back to the parent, live", styles(sub)["p"] == [HELV, "700"], styles(sub))
    for t in (sub, deep, auto, www):
        t.eval("window.close(), 0")

    r = w.eval("""(async () => { const n = [], S0 = chrome.scripting, o = {};
      for (const k of ['updateContentScripts', 'registerContentScripts', 'unregisterContentScripts']) { o[k] = S0[k]; S0[k] = (...a) => (n.push(k), o[k].apply(S0, a)); }
      await syncStyles(await getSites()); Object.assign(S0, o); return n; })()""")
    check("an unchanged list touches no registration", r == [], r)
    w.eval("chrome.storage.local.set({'site:*': {added: 1, changed: 1, text: 'both'}, 'site:zzz.test': {added: 1, changed: 1, text: 'both'}})")
    time.sleep(1)
    r = {i: m for i, m, _ in regs()}
    check("one unusable entry doesn't break the others", "*://*.zzz.test/*" in r.get("ws-bold-0", []) and "*://*.site-a.test/*" in r.get("ws-bold-0", []), r)

    clear()
    check("removing the site restores the page", styles(p)["p"] == [GEORGIA, "300"], styles(p))
    check("nothing left registered", regs() == [], regs())

    # ------------------------------------------------------------------ popover: the list
    print("Popover: the list")
    pop = popover("site-a.test")
    check("nothing added yet: the current site's card, and a message", cards(pop) == [["site-a.test", NORMAL, True]] and pop.eval("!document.getElementById('empty').hidden"), cards(pop))
    shut(pop)
    put({"site-a.test": {"text": "both"}, "ebay.test": {"autoplay": "allow", "text": "helvetica"}, "apple.test": {"autoplay": "allow", "popups": "allow"}, "x.apple.test": {"autoplay": "block"}, "plain.test": {}},
        {"youtube.test": {"autoplay": True}})
    reload(p)  # so the page was loaded with these settings
    pop = popover("site-a.test")
    m = cards(pop)
    check("the current site's card comes first, and is the only one marked", m[0] == ["site-a.test", "Helvetica + Bold", True] and [d for d, _, badge in m if badge] == ["site-a.test"], m)
    check("each card sums up its site, separated by commas", subtitles(pop) == {"site-a.test": "Helvetica + Bold", "ebay.test": "Autoplay allowed, Helvetica", "apple.test": "Autoplay and modal dialogs allowed",
          "x.apple.test": "Autoplay blocked, modal dialogs allowed", "youtube.test": "Autoplay allowed until restart", "plain.test": NORMAL}, m)
    r = pop.eval("""(() => { const q = (s) => document.querySelector(s).getBoundingClientRect(), mid = (r) => (r.top + r.bottom) / 2;
      const c = q('.card'), g = q('.gear'), h = q('h1'), b = q('.badge'), v = q('.chevron'), i = getComputedStyle(document.querySelector('.favicon'));
      const area = document.getElementById('scroller'), w = getComputedStyle(area), a = area.getBoundingClientRect();
      return { height: c.height, gear: Math.abs(mid(g) - mid(h)), right: g.right, badge: Math.abs(mid(b) - mid(c)), chevron: Math.abs(mid(v) - mid(c)), order: b.right < v.left && v.right < c.right,
        frame: i.backgroundColor + i.borderTopWidth, area: [a.left, a.right, a.bottom - innerHeight, a.top > h.bottom, w.borderRadius], width: c.width, sides: [c.left - h.left, c.right - g.right], darker: w.backgroundColor !== getComputedStyle(document.body).backgroundColor,
        titles: document.querySelectorAll('[title]').length }; })()""")
    check("rows are about 20% lower than before (54 px)", r["height"] == 44, r)
    check("the gear is level with the title", r["gear"] < 1.5, r)
    check("badge and chevron: centered in the row, badge to the left of the chevron", r["badge"] < 1 and r["chevron"] < 1 and r["order"], r)
    check("nothing is drawn behind the favicon", r["frame"] == "rgba(0, 0, 0, 0)0px", r)
    check("the list fills the popover below the header, on the darker color, and the cards line up with the header", r["area"] == [0, 420, 0, True, "0px"] and r["width"] == 388 and r["sides"] == [0, 0] and r["darker"], r)
    check("no tooltips", r["titles"] == 0, r)

    # ------------------------------------------------------------------ popover: expanding cards
    print("Popover: expanding cards")
    spots = lambda: pop.eval("Object.fromEntries([...document.querySelectorAll('.card')].map(c => [c.dataset.domain, [c.querySelector('.row').getBoundingClientRect().top, c.getBoundingClientRect().height]]))")
    before = spots()
    pop.click(*pop.eval("(() => { const r = document.querySelector('[data-domain=\"ebay.test\"]').getBoundingClientRect(); return [r.left + 4, r.top + 4]; })()"))
    time.sleep(0.03)
    mid = spots()
    time.sleep(0.4)
    after = spots()
    names = list(before)
    above, below = names[: names.index("ebay.test") + 1], names[names.index("ebay.test") + 1:]
    grown = after["ebay.test"][1] - 44
    check("clicking a row's edge expands its card downward", grown > 150 and 44 <= mid["ebay.test"][1] <= after["ebay.test"][1], [mid, after])
    check("the row itself and the cards above stay put", all(before[d][0] == mid[d][0] == after[d][0] for d in above), [before, after])
    check("the cards below move down by exactly as much", all(d not in after or abs(after[d][0] - before[d][0] - grown) < 0.01 for d in below), [before, after])
    d = details(pop, "ebay.test")
    check("dates, with colons; not updated since it was added", d["added"] == "Added: Nov 14, 2023" and d["updated"] == "Last updated: Never", d)
    check("menus show its settings", [d["autoplay"], d["popups"], d["text"]] == ["allow", "block", "helvetica"], d)
    r = pop.eval("""(() => { const c = document.querySelector('[data-domain="ebay.test"]'), q = (s) => c.querySelector(s).getBoundingClientRect();
      const labels = [...c.querySelectorAll('label')].map(l => l.textContent), text = [...c.querySelector('[data-setting=text]').options].map(o => o.textContent);
      const lines = [...c.querySelectorAll('.about, .settings')].map(n => { const r = n.getBoundingClientRect(); return [r.left, r.right, getComputedStyle(n).borderTopWidth]; }), b = getComputedStyle(c.querySelector('.btn-remove'));
      return { labels, text, lines, icon: q('.favicon').left, chevron: q('.chevron').right, name: q('label').left, first: q('.settings').top - q('.row').bottom, second: q('.about').top >= q('[data-setting=text]').bottom, sameSize: q('.btn-remove').width === q('.picker').width && q('.btn-remove').height === q('.picker').height && q('.btn-remove').left === q('.picker').left,
        beside: (() => { const d = q('.dates'), b = q('.btn-remove'), t = c.querySelector('.updated'), was = t.textContent; let widest = 0;
          for (let m = 0; m < 12; m++) for (const day of [20, 28, 30]) { t.textContent = 'Last updated: ' + new Date(2028, m, day).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); widest = Math.max(widest, q('.dates').right); }
          t.textContent = was; return { middle: Math.abs(d.top + d.bottom - b.top - b.bottom) / 2, gap: b.left - widest, right: b.right, fits: c.querySelector('.btn-remove').scrollWidth <= Math.ceil(b.width) }; })(), button: [b.color, b.backgroundColor], says: c.querySelector('.btn-remove').textContent,
        turn: new DOMMatrix(getComputedStyle(c.querySelector('.chevron')).transform).b, expanded: c.querySelector('.row').ariaExpanded }; })()""")
    check("menu names", r["labels"] == ["Autoplay", "Modal Dialogs", "Text Overrides"] and r["text"] == ["None", "Helvetica", "Bold", "Helvetica + Bold"], r)
    check("two dividers, inset like the card's contents; the first where the row ends", len(r["lines"]) == 2 and all(l == [r["icon"], r["chevron"], "1px"] for l in r["lines"]) and r["name"] == r["icon"] and r["first"] == 0, r)
    check("the second divider is below the menus, with the dates and Remove This Site under it", r["second"], r)
    check("Remove This Site is the size of a menu", r["sameSize"], r)
    check("Remove This Site: right of the dates, centered on them, clear of the widest date", r["beside"]["middle"] <= 0.5 and r["beside"]["gap"] >= 12 and r["beside"]["right"] == r["chevron"] and r["beside"]["fits"], r["beside"])
    check("chevron points down", round(r["turn"], 3) == 1 and r["expanded"] == "true", r)
    check("Remove This Site: white on red", r["says"] == "Remove This Site" and r["button"] in (["rgb(255, 255, 255)", "rgb(217, 50, 41)"], ["rgb(255, 255, 255)", "rgb(207, 53, 44)"]), r)
    toggle(pop, "site-a.test")
    check("another card can be open at the same time", details(pop, "site-a.test") and details(pop, "ebay.test"))
    check("room for the refresh button on the current site's card only, not shown yet", details(pop, "site-a.test")["room"] and not details(pop, "site-a.test")["refresh"] and not details(pop, "ebay.test")["room"], details(pop, "site-a.test"))
    pop.eval(f"document.querySelector({json.dumps(card('site-a.test', '[data-setting=text]'))}).focus()")
    pop.key("ArrowUp", 38)
    time.sleep(0.35)
    check("up arrow collapses the card in use, even with a menu focused, without changing it", not details(pop, "site-a.test") and details(pop, "ebay.test") and saved()["site-a.test"]["text"] == "both")
    pop.key("ArrowUp", 38)
    time.sleep(0.35)
    ringed = lambda: pop.eval("!!document.querySelector(':focus-visible')")
    check("…and leaves no focus ring", not ringed())
    check("up arrow again collapses the other one", not details(pop, "ebay.test") and spots() == before, [spots(), before])
    check("a collapsed card keeps nothing behind", pop.eval("document.querySelectorAll('.details').length") == 0)
    toggle(pop, "ebay.test")
    toggle(pop, "ebay.test")
    toggle(pop, "ebay.test")
    pop.key("ArrowUp", 38)
    time.sleep(0.35)
    check("no focus ring either after a click on the row and the up arrow", not ringed() and not details(pop, "ebay.test"))
    check("clicking the row again collapses it", spots() == before, spots())
    pop.eval(f"(() => {{ const r = document.querySelector({json.dumps(card('ebay.test'))}); r.click(); r.click(); r.click(); }})()")
    time.sleep(0.4)
    check("quick clicks end in the right state", details(pop, "ebay.test") and spots()["ebay.test"] == after["ebay.test"], spots())
    toggle(pop, "ebay.test")

    # ------------------------------------------------------------------ popover: changing settings
    print("Popover: changing settings")
    toggle(pop, "site-a.test")
    choose(pop, "site-a.test", "text", "bold")
    rec, d = saved()["site-a.test"], details(pop, "site-a.test")
    check("text: saved, applied live, added date kept, last updated now", rec["text"] == "bold" and rec["added"] == T0 and rec["changed"] > T0 and styles(p)["p"] == [GEORGIA, "700"] and d["added"] == "Added: Nov 14, 2023" and "Never" not in d["updated"], [rec, d, styles(p)])
    check("the subtitle follows at once", d["subtitle"] == "Bold", d)
    check("the refresh button appears", d["refresh"], d)
    choose(pop, "site-a.test", "text", "both")
    check("set back to what the page was loaded with: it goes away", not details(pop, "site-a.test")["refresh"], details(pop, "site-a.test"))
    p.eval("window.before = true")
    choose(pop, "site-a.test", "autoplay", "allow")
    time.sleep(0.8)
    check("autoplay: saved, but the page isn't refreshed by itself", settings_of(saved()["site-a.test"]) == {"autoplay": "allow", "text": "both"} and p.eval("window.before") is True and details(pop, "site-a.test")["refresh"], saved())
    shut(pop)
    pop = popover("site-a.test")
    toggle(pop, "site-a.test")
    check("still offered after closing and reopening the popover", details(pop, "site-a.test")["refresh"], details(pop, "site-a.test"))
    click(pop, card("site-a.test", ".btn-refresh"))
    time.sleep(1.2)
    check("Refresh the Page: refreshed, and the button goes away", not p.eval("window.before") and not details(pop, "site-a.test")["refresh"], details(pop, "site-a.test"))
    choose(pop, "site-a.test", "autoplay", "restart")
    check("until restart: kept in session storage only", settings_of(saved()["site-a.test"]) == {"text": "both"} and settings_of(saved("session")["site-a.test"]) == {"autoplay": True}, [saved(), saved("session")])
    d = details(pop, "site-a.test")
    check("until restart: menu and subtitle; nothing to refresh, since the page already allows it", d["autoplay"] == "restart" and d["subtitle"] == "Autoplay allowed until restart, Helvetica + Bold" and not d["refresh"], d)
    choose(pop, "site-a.test", "autoplay", "block")
    choose(pop, "site-a.test", "text", "original")
    d = details(pop, "site-a.test")
    check("back to normal: still on the list, with nothing set", settings_of(saved()["site-a.test"]) == {} and saved()["site-a.test"]["added"] == T0 and "site-a.test" not in saved("session") and d["subtitle"] == NORMAL and d["remove"], [saved(), d])
    choose(pop, "site-a.test", "text", "bold")
    click(pop, card("site-a.test", ".btn-remove"))
    d = details(pop, "site-a.test")
    check("Remove This Site on the current one: gone, its card back to the defaults", "site-a.test" not in saved() and d["added"] == "Added: Not yet" and d["updated"] == "Last updated: Never" and d["text"] == "original" and not d["remove"] and d["subtitle"] == NORMAL, [saved(), d])
    time.sleep(0.5)
    check("…and the page is restored", styles(p)["p"] == [GEORGIA, "300"], styles(p))
    choose(pop, "site-a.test", "text", "bold")
    d = details(pop, "site-a.test")
    check("adding it: dated today, and never updated", "Not yet" not in d["added"] and d["updated"] == "Last updated: Never" and saved()["site-a.test"]["added"] > T0, d)
    toggle(pop, "site-a.test")
    toggle(pop, "youtube.test")
    choose(pop, "youtube.test", "text", "bold")
    check("another site: saved, its subtitle follows, no refresh button", details(pop, "youtube.test")["subtitle"] == "Autoplay allowed until restart, Bold" and details(pop, "youtube.test")["refresh"] is None, details(pop, "youtube.test"))
    toggle(pop, "youtube.test")
    toggle(pop, "ebay.test")
    here_before = spots()
    click(pop, card("ebay.test", ".btn-remove"))
    time.sleep(0.3)
    check("removing another site: its card is gone and the list closes up", "ebay.test" not in subtitles(pop) and "ebay.test" not in saved() and spots() == {d: [y, 44] for d, y in zip([d for d in here_before if d != "ebay.test"], [r[0] for r in before.values()])}, [spots(), before])
    shut(pop)

    # ------------------------------------------------------------------ popover: settings page
    print("Popover: settings page")
    put({"site-a.test": {"text": "both"}, "apple.test": {"autoplay": "allow", "popups": "allow"}, "x.apple.test": {"autoplay": "block", "text": "bold"}, "plain.test": {}}, {"youtube.test": {"autoplay": True}, "apple.test": {"autoplay": True}})
    pop = popover("site-a.test")
    slid = lambda: pop.eval("new DOMMatrix(getComputedStyle(document.getElementById('track')).transform).m41")
    check("the main page has no backup buttons or count", pop.eval("!document.querySelector('#main-page .backup') && !/\\d/.test(document.querySelector('.title').textContent)"))
    click(pop, "#btn-settings")
    check("the gear slides over to it", slid() == -420 and pop.eval("document.getElementById('main-page').inert") is True, slid())
    r = pop.eval("[...document.querySelectorAll('#stats div')].map(d => [d.firstChild.textContent, d.lastChild.textContent])")
    check("counts: sites, and each kind of override", r == [["Sites added", "5"], ["Autoplay allowed", "2"], ["Modal dialogs allowed", "1"], ["Helvetica", "0"], ["Bold", "1"], ["Helvetica + Bold", "1"]], r)
    r = pop.eval("[...document.querySelectorAll('#settings-page > *')].filter(n => n.matches('button, h2')).map(n => n.textContent.trim())")
    check("sections in order", r == ["Back", "Sort Order", "Backup", "Sites"], r)
    fits = pop.eval("(() => { const s = document.getElementById('status'), p = document.getElementById('settings-page'); s.textContent = 'Exported 12,345 sites to /Users/somebody-with-a-long-name/Downloads/WebStyle Settings 2026-12-31 at 01.18.55.txt'; const ok = p.scrollHeight <= p.clientHeight && document.getElementById('version').getBoundingClientRect().bottom <= innerHeight; s.textContent = ''; return ok; })()")
    check("everything fits, even with a long export message", fits)
    names = lambda: [d for d, _, _ in cards(pop)]
    picked = lambda: pop.eval("[...document.querySelectorAll('#sort button')].map(b => b.ariaPressed)")
    check("sort order: recently added to begin with", picked() == ["true", "false"])
    w.eval("chrome.storage.local.set({'site:zebra.test': {added: Date.now(), changed: Date.now(), text: 'bold'}})")
    time.sleep(0.4)
    check("newest first, after the current site", names()[:2] == ["site-a.test", "zebra.test"], names())
    click(pop, "[data-sort=alphabetical]")
    abc = ["site-a.test", "apple.test", "plain.test", "x.apple.test", "youtube.test", "zebra.test"]
    check("alphabetically: sorted at once, the current site still first", names() == abc and picked() == ["false", "true"], names())
    shut(pop)
    pop = popover("site-a.test")
    check("remembered", names() == abc, names())
    click(pop, "#btn-settings")
    click(pop, "[data-sort=recent]")
    check("and back", names()[1] == "zebra.test" and picked() == ["true", "false"], names())
    check("version", pop.eval("document.getElementById('version').textContent") == "Version " + json.load(open(os.path.join(EXT, "manifest.json")))["version"])
    pop.key("ArrowLeft", 37)
    time.sleep(0.3)
    check("left arrow slides back", slid() == 0 and pop.eval("document.getElementById('settings-page').inert") is True, slid())
    pop.key("ArrowLeft", 37)
    time.sleep(0.3)
    check("left arrow on the main page does nothing", slid() == 0)
    click(pop, "#btn-settings")
    click(pop, "#btn-back")
    check("Back button", slid() == 0)
    shut(pop)

    # ------------------------------------------------------------------ parent domains
    print("Subdomains of a listed site")
    put({"site-a.test": {"autoplay": "allow", "text": "both"}})
    sub = open_tab("sub.site-a.test")
    pop = popover("sub.site-a.test")
    m = cards(pop)
    check("its card shows what it gets from the parent, which is in the list too", m == [["sub.site-a.test", "Autoplay allowed, Helvetica + Bold (from site-a.test)", True], ["site-a.test", "Autoplay allowed, Helvetica + Bold", False]], m)
    toggle(pop, "sub.site-a.test")
    choose(pop, "sub.site-a.test", "text", "original")
    d = details(pop, "sub.site-a.test")
    check("one setting overridden, the rest still inherited", settings_of(saved()["sub.site-a.test"]) == {"text": "original"} and d["autoplay"] == "allow" and d["subtitle"] == "Autoplay allowed, no text overrides" and styles(sub)["p"] == [GEORGIA, "300"], [saved(), d, styles(sub)])
    choose(pop, "sub.site-a.test", "text", "both")
    check("set back to the parent's value: follows the parent again", settings_of(saved()["sub.site-a.test"]) == {}, saved())
    toggle(pop, "sub.site-a.test")
    toggle(pop, "site-a.test")
    choose(pop, "site-a.test", "autoplay", "block")
    check("changing the parent: both subtitles follow, and the page can be refreshed from its card", subtitles(pop) == {"sub.site-a.test": "Helvetica + Bold", "site-a.test": "Helvetica + Bold"} and details(pop, "site-a.test")["refresh"], [cards(pop), details(pop, "site-a.test")])
    shut(pop)
    sub.eval("window.close(), 0")

    # ------------------------------------------------------------------ favicons
    print("Favicons")
    icon = lambda sel: pop.eval(f"(document.querySelector({json.dumps(sel)} + ' .favicon img') || {{}}).src || ''")
    clear()
    pop = popover("site-a.test")
    shown = wait(lambda: icon('[data-domain="site-a.test"]'))
    check("the current site's icon is shown", shown.startswith("data:image/png"), shown[:60])
    shut(pop)
    cached = lambda: pop.eval("""new Promise(r => { const q = indexedDB.open('webstyle-icons', 1); q.onsuccess = () => { const s = q.result.transaction('icons').objectStore('icons');
      const k = s.getAllKeys(); k.onsuccess = () => r(k.result); }; })""")
    put({"site-a.test": {"text": "bold"}, "never-visited.test": {"text": "bold"}})
    other = open_tab("other.test", "/frame.html")
    pop = popover("other.test")
    check("icons are kept on disk, but only those of sites on the list", cached() == ["site-a.test"], cached())
    check("listed site's icon comes from the cache", wait(lambda: icon('[data-domain="site-a.test"]')) == shown)
    check("a site that was never visited gets a globe", pop.eval("!!document.querySelector('[data-domain=\"never-visited.test\"] .favicon svg')"))
    shut(pop)
    pop = popover("other.test")
    check("still shown in a new popover", wait(lambda: icon('[data-domain="site-a.test"]')) == shown)
    shut(pop)
    other.eval("window.close(), 0")

    # ------------------------------------------------------------------ thousands of sites
    print("Thousands of sites")
    w.eval("""(() => { const o = {}; for (let i = 0; i < 10000; i++) o['site:site-' + i + '.example'] = {added: 1.6e12 + i, changed: 1.6e12 + i, ...(i % 2 ? {autoplay: 'allow'} : {text: 'both'})};
      return chrome.storage.local.set(o); })()""")
    time.sleep(2)
    pop = popover("site-a.test")
    r = pop.eval("""(async () => { const s = document.getElementById('scroller'), frame = () => new Promise(r => requestAnimationFrame(r)); const times = []; let rows = 0, last = performance.now();
      for (let i = 0; i < 90; i++) { s.scrollTop += i < 45 ? 500 : s.scrollHeight / 50; await frame(); const n = performance.now(); times.push(n - last); last = n; rows = Math.max(rows, document.querySelectorAll('#list li').length); }
      s.scrollTop = s.scrollHeight; await frame(); await frame();
      const b = s.getBoundingClientRect(), lis = [...document.querySelectorAll('#list li')];
      times.sort((a, b) => a - b);
      return { rows, p95: times[85], inOrder: lis.every((l, i) => !i || l.offsetTop - lis[i - 1].offsetTop === 52), lastVisible: lis.at(-1).getBoundingClientRect().bottom <= b.bottom, below: b.bottom - lis.at(-1).getBoundingClientRect().bottom }; })()""")
    print(f"    10,000 sites: at most {r['rows']} rows in the document, 95% of frames within {r['p95']:.1f} ms")
    check("only the rows on screen are in the document", r["rows"] <= 45 and r["inOrder"] and r["lastVisible"], r)
    check("16 px below the last card", r["below"] == 16, r)
    g = pop.eval("""(async () => { const s = document.getElementById('scroller'), box = s.getBoundingClientRect(); let gaps = 0, changes = 0; new MutationObserver(r => changes += r.length).observe(document.getElementById('list'), { childList: true, attributes: true, subtree: true });
      s.scrollTop = 0; await new Promise(r => setTimeout(r, 200)); changes = 0;
      for (let i = 0; i < 80; i++) { s.scrollTop += 300; s.dispatchEvent(new Event('scroll'));
        const cs = [...document.querySelectorAll('.card')].map(c => c.getBoundingClientRect()); if (cs[0].top > box.top + 8 || cs.at(-1).bottom < box.bottom - 8) gaps++;
        await new Promise(r => requestAnimationFrame(r)); }
      await new Promise(r => setTimeout(r, 100)); const t = s.scrollTop; changes = 0; s.scrollTop = t + 40; await new Promise(r => setTimeout(r, 100)); return { gaps, changes }; })()""")
    check("no gaps while flicking through at 18,000 px a second", g["gaps"] == 0, g)
    check("a short scroll changes nothing in the document", g["changes"] == 0, g)
    check("scrolls smoothly", r["p95"] < 25, r)
    shut(pop)
    check("10,000 sites still need only two registrations", len(regs()) == 2, [i for i, _, _ in regs()])
    clear()

    # ------------------------------------------------------------------ backup and restore
    print("Backup and restore")
    put({"site-a.test": {"autoplay": "allow", "text": "bold"}, "keep.test": {"popups": "allow"}}, {"youtube.test": {"autoplay": True}})
    pop = popover("site-a.test")
    click(pop, "#btn-settings")
    click(pop, "#btn-export")
    msg = wait(lambda: pop.eval("document.getElementById('status').textContent"))
    files = [f for f in os.listdir(b.downloads) if f.endswith(".txt")]
    text = open(os.path.join(b.downloads, files[0]), encoding="utf-8").read() if files else ""
    check("Export saves a .txt to Downloads and says where", len(files) == 1 and files[0].startswith("WebStyle Settings ") and msg.startswith("Exported 2 sites to ") and msg.endswith("/Downloads/" + files[0]), [files, msg])
    check("saved sites are in it, until-restart ones aren't", "allow-autoplay bold" in text and "keep.test" in text and "youtube" not in text, text)
    shut(pop)
    put({"site-a.test": {"text": "helvetica"}, "mine.test": {"text": "bold"}})
    src = os.path.join(b.dir, "import.txt")
    with open(src, "w", encoding="utf-8") as f:
        f.write(text)
    w.eval("chrome.tabs.create({url: chrome.runtime.getURL('import/import.html')}).then(() => 0)")
    imp = b.page("/import/import.html")
    wait(lambda: imp.eval("document.readyState") == "complete")
    time.sleep(0.5)
    imp.call("Page.enable")
    imp.call("Page.setInterceptFileChooserDialog", {"enabled": True})
    imp.eval("delete window.showOpenFilePicker; 0")
    imp.click(*imp.eval("(() => { const r = document.getElementById('choose').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()"))
    time.sleep(0.5)
    node = imp.call("DOM.querySelector", {"nodeId": imp.call("DOM.getDocument")["root"]["nodeId"], "selector": "#file"})["nodeId"]
    imp.call("DOM.setFileInputFiles", {"nodeId": node, "files": [src]})
    msg = wait(lambda: imp.eval("document.getElementById('msg').textContent"))
    check("Import reports what it did", "Imported 2 sites" in msg and "1 new, 1 updated" in msg, msg)
    s = {d: settings_of(r) for d, r in saved().items()}
    check("Import merges: kept, replaced, added", s == {"mine.test": {"text": "bold"}, "site-a.test": {"autoplay": "allow", "text": "bold"}, "keep.test": {"popups": "allow"}}, s)
    time.sleep(0.6)
    pop = b.page("/popup/popup.html")
    r = pop.eval("[document.body.classList.contains('settings-open'), document.getElementById('status').textContent]")
    check("…and comes back to the settings page with the result", r[0] and r[1] == msg, r)
    shut(pop)
    check("imported styles applied live", styles(p)["p"] == [GEORGIA, "700"], styles(p))

    # ------------------------------------------------------------------ restart
    print("Restarting the browser")
    put({"site-a.test": {"text": "bold"}}, {"site-a.test": {"autoplay": True, "popups": True}})
    check("before: allowed until restart", set(saved("session")) == {"site-a.test"})
    b.kill()
    b.start()
    w = b.worker()
    check("after: that's forgotten, saved settings aren't", saved("session") == {} and settings_of(saved()["site-a.test"]) == {"text": "bold"}, [saved(), saved("session")])
    p = open_tab("site-a.test")
    check("after: styles still registered", styles(p)["p"] == [GEORGIA, "700"], styles(p))
finally:
    print(f"\n{passed} passed, {failed} failed")
    b.close()
    server.shutdown()
sys.exit(1 if failed else 0)
