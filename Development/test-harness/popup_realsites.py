#!/usr/bin/env python3
# popup_realsites.py
# Copyright © 2026 avenged110.
# SPDX-License-Identifier: GPL-3.0-only
"""Popup blocking on live sites: opens each address with popups allowed, then blocked, and saves screenshots to compare.

Usage: SHOTS=<dir> [MODES=block] python3 popup_realsites.py <extension dir> <seconds> <url>...
Prints, per site, what was closed (popups inside shadow roots don't show up here, only in the screenshots) and
whether a real mouse wheel scrolls the page.
"""
import base64
import json
import os
import sys
import time

from cdp import Browser

EXT, SECONDS, URLS = os.path.abspath(sys.argv[1]), int(sys.argv[2]), sys.argv[3:]
SHOTS = os.environ.get("SHOTS", ".")
# Notes the first words of everything WebStyle hides (the first thing it does with a popup).
NOTE = """window.closedPopups = []; const noted = new WeakSet(); new MutationObserver((rs) => { for (const { target: t } of rs) {
  if (noted.has(t) || !/opacity: 0 !important; pointer-events: none !important/.test(t.getAttribute('style') || '')) continue;
  noted.add(t); closedPopups.push((t.innerText || t.localName + ' ' + t.id + ' ' + t.className).trim().replace(/\\s+/g, ' ').slice(0, 90)); } })
  .observe(document, { subtree: true, attributes: true, attributeFilter: ['style'] });"""

for mode in os.environ.get("MODES", "allow block").split():
    b = Browser(EXT)
    w = b.worker()
    try:
        hosts = [u.split("/")[2].removeprefix("www.") for u in URLS]
        w.eval(f"chrome.storage.local.set({json.dumps({'site:' + h: {'added': 1, 'changed': 1, 'popups': mode} for h in hosts})})")
        targets = {}
        for url, host in zip(URLS, hosts):
            # A window each: Chromium holds back timers in background tabs.
            w.eval(f"chrome.windows.create({{url: 'about:blank#{host}', width: 1280, height: 860}}).then(() => 0)")
            targets[host] = t = b.page("about:blank#" + host)
            t.call("Page.enable")
            t.call("Page.addScriptToEvaluateOnNewDocument", {"source": NOTE})
            t._send({"id": 0, "method": "Page.navigate", "params": {"url": url}})
        time.sleep(4)
        end = time.time() + SECONDS
        while time.time() < end:  # move about like a visitor, without clicking anything
            for t in targets.values():
                try:
                    t.call("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": 300 + int(time.time() * 90) % 500, "y": 400})
                except Exception:
                    pass
            time.sleep(1)
        for host, t in targets.items():
            try:
                closed = t.eval("window.closedPopups")
                shot = t.call("Page.captureScreenshot", {"format": "jpeg", "quality": 70, "clip": {"x": 0, "y": 0, "width": 1280, "height": 780, "scale": 0.32}})
                with open(os.path.join(SHOTS, f"{host}-{mode}.jpg"), "wb") as f:
                    f.write(base64.b64decode(shot["data"]))
                y = t.eval("[scrollY, document.documentElement.scrollHeight - innerHeight]")
                t.call("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": 640, "y": 420, "deltaX": 0, "deltaY": 500 if y[0] < 200 else -300})
                time.sleep(0.8)
                moved = t.eval("scrollY") != y[0]
                print(f"{mode} {host}: closed {closed}, scrolls: {moved}, page is {y[1]} px longer than the window", flush=True)
            except Exception as e:
                print(f"{mode} {host}: {str(e)[:120]}")
    finally:
        b.close()
