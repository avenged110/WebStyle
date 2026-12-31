// size.js
// Copyright © 2026 avenged110.
// SPDX-License-Identifier: GPL-3.0-only
/*
 * WebStyle — opens the popover at its full size.
 *
 * Chromium shows a popover as soon as its page has loaded, which is often a few milliseconds before the popover has
 * been given the page's size: for one frame it's a tiny square. So loading isn't over until the size is there. (A
 * frame that's still being written to keeps its page from finishing.)
 */
"use strict";

(() => {
  const FULL = document.body.offsetWidth; // laying the page out is also what makes Chromium ask for its size
  if (innerWidth >= FULL) return;
  const holder = document.createElement("iframe");
  holder.hidden = true;
  document.body.append(holder);
  holder.contentDocument.open();
  const until = performance.now() + 100; // never hold it up for long
  const check = () => {
    if (innerWidth < FULL && performance.now() < until) return void setTimeout(check, 1);
    holder.contentDocument.close();
    setTimeout(() => holder.remove());
  };
  check();
})();
