// autoplay.js
// Copyright © 2026 avenged110.
// SPDX-License-Identifier: GPL-3.0-only
/*
 * WebStyle — autoplay blocking, isolated-world content script. Requires content/config.js.
 *
 * - Tells the page-world engine (autoplay-main.js), over a private channel, whether autoplay is blocked here.
 * - Relays recent clicks from a parent frame into child frames (e.g. clicking a "play" placeholder that
 *   loads or reveals an embedded player), with coordinates translated into the child's viewport.
 * - Pauses auto-advancing carousels, preferring the carousel's own pause button.
 * - Powers the "Play Media" / "Pause Media" context-menu item, which finds media under the cursor even
 *   through overlays and closed shadow roots.
 */
(() => {
  "use strict";

  if (window.__webstyleAutoplay) return;
  window.__webstyleAutoplay = true;

  const CONFIG = globalThis.WS_CONFIG;
  // crypto.randomUUID() is unavailable on insecure (http:) pages; getRandomValues works everywhere.
  const token = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("");
  const isTop = window === window.top;
  const RELAY_WINDOW_MS = 5000;

  // -------------------------------------------------------------------------------------------
  // Private channel with the page-world engine
  // -------------------------------------------------------------------------------------------
  // Private channel: a detached element both worlds hold a reference to. Its listeners survive
  // document.open() (which wipes listeners on document and window), and the page never sees it.
  const port = document.createElement("span");

  function sendMain(msg) {
    try {
      port.dispatchEvent(new CustomEvent("wsa:" + token, { detail: JSON.stringify(msg) }));
    } catch (e) {}
  }

  let mainReady = false;
  const queued = [];
  function sendMainWhenReady(msg) {
    if (mainReady) sendMain(msg);
    else queued.push(msg);
  }

  function announce() {
    // Attach the port just long enough for the hello to bubble to the page-world listener on document,
    // which learns the port from event.target. This only happens before any page script has run.
    const parent = document.documentElement || document;
    try {
      parent.appendChild(port);
      port.dispatchEvent(new CustomEvent("wsa-iso-hello", { detail: token, bubbles: true }));
    } catch (e) {
    } finally {
      port.remove();
    }
  }
  function onMainHello() {
    document.removeEventListener("wsa-main-hello", onMainHello, true);
    announce();
  }
  port.addEventListener(
    "wsa:" + token + ":m",
    (e) => {
      let msg;
      try {
        msg = JSON.parse(e.detail);
      } catch (err) {
        return;
      }
      if (!msg) return;
      if (msg.type === "ready") {
        mainReady = true;
        document.removeEventListener("wsa-main-hello", onMainHello, true);
        for (const m of queued.splice(0)) sendMain(m);
      } else if (msg.type === "carouselStopped") {
        onCarouselStopped(msg);
      }
    },
    false
  );
  document.addEventListener("wsa-main-hello", onMainHello, true);
  announce();

  // -------------------------------------------------------------------------------------------
  // Configuration
  // -------------------------------------------------------------------------------------------
  let lastMode = null;

  CONFIG.onChange(({ autoplay: mode }) => {
    if (mode === lastMode) return;
    lastMode = mode;
    sendMainWhenReady({ type: "config", mode });
    if (mode === "block") {
      scheduleClosedScan(document);
      scheduleCarouselScan();
    }
  });

  // -------------------------------------------------------------------------------------------
  // Click relay between frames
  // -------------------------------------------------------------------------------------------
  let lastInput = null; // { pageX, pageY, time } in this frame's page coordinates

  function frameElements() {
    try {
      return document.querySelectorAll("iframe, frame");
    } catch (e) {
      return [];
    }
  }

  /** Point (client coords, this frame) -> coords inside `frame`'s viewport, or null if outside it. */
  function pointInFrame(frame, cx, cy) {
    let r;
    try {
      r = frame.getBoundingClientRect();
    } catch (e) {
      return null;
    }
    if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) return null;
    return { x: cx - r.left - (frame.clientLeft || 0), y: cy - r.top - (frame.clientTop || 0) };
  }

  function relayTo(frame, input) {
    if (!input || !CONFIG.relayKey) return;
    const cx = input.pageX - window.scrollX;
    const cy = input.pageY - window.scrollY;
    const p = pointInFrame(frame, cx, cy);
    if (!p) return;
    try {
      frame.contentWindow.postMessage({ __webstyleAutoplay: "input", x: p.x, y: p.y, time: input.time, key: CONFIG.relayKey }, "*");
    } catch (e) {}
  }

  function recordInput(pageX, pageY, time, broadcast) {
    lastInput = { pageX, pageY, time };
    if (broadcast) for (const f of frameElements()) relayTo(f, lastInput);
  }

  function onPointer(e) {
    if (!e.isTrusted) return;
    if (e.type === "touchend") {
      const t = e.changedTouches && e.changedTouches[0];
      if (t) recordInput(t.clientX + window.scrollX, t.clientY + window.scrollY, Date.now(), true);
      return;
    }
    if (e.button !== 0) return;
    if (e.type === "click" && e.detail === 0) return; // keyboard-activated click: no real pointer position
    // Only broadcast on the first event of a press to keep relays cheap: the pointerdown, and the mousedown
    // only when it isn't the compatibility twin of that pointerdown (both carry the same timestamp).
    let broadcast = false;
    if (e.type === "pointerdown") {
      broadcast = true;
      lastPointerdownStamp = e.timeStamp;
    } else if (e.type === "mousedown") {
      broadcast = e.timeStamp !== lastPointerdownStamp;
    }
    recordInput(e.clientX + window.scrollX, e.clientY + window.scrollY, Date.now(), broadcast);
  }
  let lastPointerdownStamp = -1;
  for (const type of ["pointerdown", "mousedown", "click", "touchend"]) {
    window.addEventListener(type, onPointer, { capture: true, passive: true });
  }

  window.addEventListener(
    "message",
    (e) => {
      const d = e.data;
      if (!d || typeof d !== "object" || typeof d.__webstyleAutoplay !== "string") return;
      const kind = d.__webstyleAutoplay;

      if (kind === "request") {
        // A child frame just loaded and asks whether the user recently clicked where it now sits.
        e.stopImmediatePropagation();
        if (!lastInput || Date.now() - lastInput.time > RELAY_WINDOW_MS) return;
        for (const f of frameElements()) {
          let w = null;
          try {
            w = f.contentWindow;
          } catch (err) {}
          if (w && w === e.source) relayTo(f, lastInput);
        }
        return;
      }

      if (kind === "input" && e.source === window.parent && window !== window.parent) {
        e.stopImmediatePropagation();
        if (!CONFIG.relayKey || d.key !== CONFIG.relayKey) return; // forged by a page, not relayed by WebStyle
        const x = +d.x;
        const y = +d.y;
        const time = +d.time;
        if (!(x === x && y === y && time === time)) return;
        if (Date.now() - time > RELAY_WINDOW_MS) return;
        const pageX = x + window.scrollX;
        const pageY = y + window.scrollY;
        sendMainWhenReady({ type: "input", pageX, pageY, time });
        recordInput(pageX, pageY, time, true); // pass it on to our own children, if any sit there
      }
    },
    true
  );

  if (!isTop) {
    try {
      window.parent.postMessage({ __webstyleAutoplay: "request" }, "*");
    } catch (e) {}
  }

  // -------------------------------------------------------------------------------------------
  // Closed declarative shadow roots
  // -------------------------------------------------------------------------------------------
  // Shadow roots written directly in HTML (<template shadowrootmode="closed">) never pass through
  // attachShadow, so the page-world engine can't see into them. Only this world can (chrome.dom).
  // Media found there has its autoplay attribute removed and is paused if it plays without a click on it.
  const closedRoots = new WeakSet();
  const releasedClosed = new WeakSet();
  const closedMedia = new WeakSet();

  function clickedOn(el) {
    if (!lastInput || Date.now() - lastInput.time > RELAY_WINDOW_MS) return false;
    const x = lastInput.pageX - window.scrollX;
    const y = lastInput.pageY - window.scrollY;
    for (let n = el, i = 0; n && i < 3; i++) {
      const r = n.getBoundingClientRect();
      if (r.width * r.height > 250000 && n !== el) break;
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return true;
      n = n.parentElement || (n.getRootNode() && n.getRootNode().host) || null;
    }
    return false;
  }

  /** The browser's own controls hide their clicks from us; same test as the page-world engine's. */
  function startedByNativeControls(m) {
    const ua = navigator.userActivation;
    return !!(ua && ua.isActive && (m.controls || m.matches(":fullscreen")) && m.matches("video:hover,audio:hover,:focus-within"));
  }

  function guardClosedMedia(m) {
    if (lastMode !== "block" || releasedClosed.has(m)) return;
    if (m.hasAttribute("autoplay")) {
      if (clickedOn(m)) return void releasedClosed.add(m);
      m.removeAttribute("autoplay");
    }
    if (!m.paused) {
      if (startedByNativeControls(m) || clickedOn(m)) return void releasedClosed.add(m);
      HTMLMediaElement.prototype.pause.call(m);
    }
  }

  function onClosedPlay(e) {
    if (!e.isTrusted || !(e.target instanceof HTMLMediaElement)) return;
    guardClosedMedia(e.target);
  }

  // Only these elements (plus autonomous custom elements, whose names contain "-") can host a shadow root
  // (DOM Standard, "valid shadow host name"); skipping the rest avoids an extension-API call per element.
  const SHADOW_HOSTS = new Set([
    "article", "aside", "blockquote", "body", "div", "footer", "h1", "h2", "h3", "h4", "h5", "h6",
    "header", "main", "nav", "p", "section", "span",
  ]);

  function scanForClosedRoots(root) {
    let walker;
    try {
      walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    } catch (e) {
      return;
    }
    for (let n = walker.currentNode, budget = 50000; n && budget > 0; n = walker.nextNode(), budget--) {
      if (n.nodeType !== 1) continue;
      const ln = n.localName;
      if (!SHADOW_HOSTS.has(ln) && ln.indexOf("-") < 0) continue;
      let sr = null;
      try {
        sr = chrome.dom.openOrClosedShadowRoot(n);
      } catch (e) {}
      if (!sr) continue;
      if (sr.mode === "closed" && !closedRoots.has(sr)) {
        closedRoots.add(sr);
        sr.addEventListener("play", onClosedPlay, true);
        new MutationObserver((records) => {
          for (const r of records) for (const a of r.addedNodes) if (a.nodeType === 1) scheduleClosedScan(a);
          scanMedia(sr);
        }).observe(sr, { childList: true, subtree: true, attributes: true, attributeFilter: ["autoplay"] });
      }
      if (sr.mode === "closed") scanMedia(sr);
      scanForClosedRoots(sr);
    }
  }

  function scanMedia(root) {
    for (const m of root.querySelectorAll("video, audio")) {
      if (!closedMedia.has(m)) {
        closedMedia.add(m);
        // The page-world engine saw the visitor start this one (event name: a per-frame secret).
        m.addEventListener("wsa:" + token + ":r", () => releasedClosed.add(m));
      }
      guardClosedMedia(m);
    }
  }

  let pendingScan = new Set();
  let scanTimer = 0;
  let fullScanCost = 0; // ms the last whole-document pass took
  function scheduleClosedScan(node) {
    if (pendingScan.has(document) && scanTimer) return; // a whole-document pass is already coming
    pendingScan.add(node);
    if (scanTimer) return;
    let delay = 30;
    if (document.readyState === "loading") {
      // While the parser runs, the whole document is re-scanned repeatedly. Space those passes out by
      // at least 20x their own cost (capped at 2 s) so that on very large pages they never take more than
      // ~5% of the main thread; on ordinary pages a pass takes well under 7 ms and the delay stays 150 ms.
      delay = Math.max(150, Math.min(2000, fullScanCost * 20));
    }
    scanTimer = setTimeout(() => {
      scanTimer = 0;
      const whole = pendingScan.has(document);
      const nodes = whole ? [document] : pendingScan;
      pendingScan = new Set();
      if (lastMode !== "block") return;
      const t0 = performance.now();
      for (const n of nodes) if (n === document || n.isConnected) scanForClosedRoots(n);
      if (whole) fullScanCost = performance.now() - t0;
    }, delay);
  }

  // One whole-document pass once parsing ends. (No second pass at "load": after DOMContentLoaded the
  // parser is done, so declarative roots can only arrive in inserted nodes, which the observer below
  // already scans.)
  document.addEventListener("DOMContentLoaded", () => scheduleClosedScan(document), { once: true });
  // Content added later (e.g. setHTMLUnsafe with a declarative closed root): scan just the new subtrees.
  try {
    new MutationObserver((records) => {
      if (lastMode !== "block") return;
      // While the parser is still running, one throttled whole-document pass is far cheaper than
      // scanning every inserted node.
      if (document.readyState === "loading") return void scheduleClosedScan(document);
      for (const r of records) for (const a of r.addedNodes) if (a.nodeType === 1) scheduleClosedScan(a);
    }).observe(document, { childList: true, subtree: true });
  } catch (e) {}

  // -------------------------------------------------------------------------------------------
  // Auto-advancing carousels
  // -------------------------------------------------------------------------------------------
  // 1. The carousel's own pause button (accessibility guidelines require one, and most carousels have
  //    one, sometimes unlabeled). Rather than touching the page's timers or code, this presses it once,
  //    the same as a visitor would, so the carousel stays in a state the site itself supports and the
  //    visitor can resume it with the site's own play button.
  // 2. A carousel that's a web component with an "autoplay" attribute loses that attribute.
  // 3. Only when a carousel has no pause or play control at all: if it's built on a carousel library
  //    with a public "stop autoplay" call (Swiper, Slick, Flickity), the page-world engine makes that
  //    call. The visitor can still change slides by hand.
  // Anything that doesn't clearly look like a carousel is left alone: when in doubt, this does nothing.
  // 4. Whatever still moves by a slow timer of the site's own is stopped by the page-world engine, which can tell
  //    exactly what each timer changes.
  const CAROUSEL_SCAN_MIN_MS = 1000; // between scans while the page is new...
  const CAROUSEL_SCAN_SLOW_MS = 3000; // ...and once it has been open a while
  const CAROUSEL_SLOW_AFTER_MS = 20000;
  const VERIFY_PRESS_MS = 600;
  const RESPONSE_MS = 200; // a button that changes later than this wasn't responding to the press
  const WATCH_MS = 60000; // how long to watch whether a carousel moves on after a press
  const PRESS_MAX_TRIES = 3; // times to press again because a carousel moved on
  const PRESS_MAX = 20;
  // A pause/play label: the word alone ("Pause"), or followed only by what it pauses ("Pause carousel", "Stop
  // Automatic Slide Show"); never longer phrases that merely start with it ("Stop by our store").
  const PAUSE_WORD = /^(pause|stop)\b/i;
  const PLAY_WORD = /^(play|resume|start|restart)\b/i;
  const LABEL_TAIL =
    /^(?:(?:the|this|all|automatic(?:ally)?|auto|auto-?(?:play|scroll|rotat|advanc|cycl)\w*|carousels?|slides?|slide-?shows?|shows?|sliders?|banners?|rotat(?:ion|ing|or)|animations?|promos?|promotions?|promotional|offers?|deals?|hero|main|featured|home-?page|images?|content|galler(?:y|ies)|scroll(?:ing|er)?|cycling|advancing|transitions?|marquee|ticker|motion|movement|moving)(?:\s+|$))*$/i;
  const MEDIA_WORDS = /\b(video|audio|music|sound|song|track|media|podcast|radio|stream|live|movie|clip|trailer|gif)s?\b/i;
  const CAROUSEL_WORDS = /carousel|slide|swiper|splide|slick|glide|flickity|rotat|banner|marquee|cycle/i;
  // An unlabeled toggle that names itself in its class or id ("play-pause-toggle", "carousel__pause").
  const PAUSE_CLASS = /(^|[\s_-])(play-?pause|pause-?play|pause)([\s_-]|$)/i;
  // ...and state classes that say it's already paused.
  const PAUSED_CLASS = /(^|[\s_-])(is-?)?(paused|toggled|stopped)([\s_-]|$)/i;
  const BUTTONS = 'button,[role="button"],input[type="button"]';
  // ...and web components that stand in for one: <x-icon aria-label="Pause carousel">.
  const CANDIDATES = `${BUTTONS},[aria-label^="pause" i],[aria-label^="stop" i],[aria-label^="play" i],[aria-label^="resume" i],[aria-label^="start" i]`;
  // Carousel libraries whose initialized root the page-world engine knows how to stop.
  const LIBRARY_ROOTS = ".swiper-initialized, .swiper-container-initialized, .slick-initialized, .flickity-enabled";
  const LIBRARY_MAX_TRIES = 4; // autoplay may start a little after the library initializes
  const handledButtons = new WeakSet();
  const handledCarousels = new WeakSet();
  const pausedButtons = new WeakSet(); // buttons that said "Play" once we had pressed them
  const handledKeys = new Map(); // carousel description -> the last one like it that we pressed
  const presses = new Map(); // carousel description -> times pressed, so as not to fight a site forever
  const actedOn = []; // carousels paused or stopped, so the two routes never act on the same one
  const gaveUp = []; // carousels whose pause button had no visible effect: the library route may stop them too
  const stripped = new WeakMap(); // web component -> times its "autoplay" attribute was taken away
  const releasedCarousels = new WeakSet(); // the visitor pressed play/pause there themselves
  const releasedKeys = new Set(); // ...also by description, in case the site re-renders the carousel
  const pendingLibrary = new Map(); // request id -> carousel root, awaiting the engine's answer
  const libraryTries = new WeakMap();
  const pressTries = new Map(); // carousel description -> presses so far
  let libraryReqs = 0;
  const startedAt = Date.now();

  function labelOf(el) {
    let s = el.getAttribute("aria-label") || el.getAttribute("title") || "";
    if (!s && el.localName === "input") s = el.value || "";
    if (!s) {
      const t = el.textContent || "";
      if (t.length <= 60) s = t;
    }
    if (!s) {
      const ref = el.getAttribute("aria-labelledby");
      const lab = ref && document.getElementById(ref.split(/\s+/)[0]);
      if (lab) s = lab.textContent || "";
    }
    return s.replace(/\s+/g, " ").trim();
  }

  /** "pause": a control that pauses (now), "play": one that plays/resumes, or "" for neither. */
  function controlKind(el) {
    if (!el.matches(BUTTONS) && (!el.localName.includes("-") || el.querySelector(BUTTONS))) return "";
    const label = labelOf(el);
    if (label) {
      if (label.length > 60 || MEDIA_WORDS.test(label)) return "";
      const m = PAUSE_WORD.exec(label) || PLAY_WORD.exec(label);
      if (!m || !LABEL_TAIL.test(label.slice(m[0].length).trim())) return "";
      return PAUSE_WORD.test(label) ? "pause" : "play";
    }
    const ci = String(el.getAttribute("class") || "") + " " + (el.id || "");
    if (!PAUSE_CLASS.test(ci) || MEDIA_WORDS.test(ci)) return "";
    return PAUSED_CLASS.test(ci) ? "play" : "pause";
  }

  function describe(el) {
    let s = "";
    for (const a of ["aria-roledescription", "aria-label", "id", "class", "data-testid"]) {
      const v = el.getAttribute(a);
      if (v) s += " " + v;
    }
    return s;
  }

  /** The carousel a pause/play button belongs to, or null if it can't be told apart from other controls. */
  function carouselOf(btn) {
    let n = btn.parentElement;
    let found = null;
    for (let i = 0; n && i < 10 && n !== document.body; i++, n = n.parentElement) {
      if (CAROUSEL_WORDS.test(describe(n))) {
        found = n;
        // Prefer the region that holds the slides, not just the control strip: keep climbing to it.
        if (n.getAttribute("role") === "region" || /carousel/i.test(n.getAttribute("aria-roledescription") || "")) break;
      }
    }
    if (!found && CAROUSEL_WORDS.test(labelOf(btn))) {
      // The button names itself ("Pause carousel"): take a close ancestor that holds more than controls.
      n = btn.parentElement;
      for (let i = 0; n && i < 6 && n !== document.body; i++, n = n.parentElement) found = n;
    }
    return found;
  }

  function carouselKey(c) {
    return location.pathname + "|" + (c.getAttribute("aria-label") || "") + "|" + (c.id || "") + "|" + (c.getAttribute("data-testid") || "") + "|" + String(c.getAttribute("class") || "").split(/\s+/)[0];
  }

  function isReleased(c) {
    return releasedCarousels.has(c) || releasedKeys.has(carouselKey(c));
  }

  /** Already paused or stopped by us: this element, one inside it, or one around it. */
  function actedNear(c) {
    if (handledCarousels.has(c)) return true;
    for (let i = actedOn.length - 1; i >= 0; i--) {
      const a = actedOn[i];
      if (!a.isConnected) {
        actedOn.splice(i, 1);
        continue;
      }
      if (a.contains(c) || c.contains(a)) return true;
    }
    return false;
  }

  function hasMedia(c) {
    try {
      return !!c.querySelector("video, audio, iframe");
    } catch (e) {
      return true;
    }
  }

  function rendered(el) {
    return el.getClientRects().length > 0;
  }

  /** Pressing it does nothing but run the page's click handlers (no form submit, no navigation). */
  function safeToPress(b) {
    if (b.disabled || b.getAttribute("aria-disabled") === "true" || !rendered(b) || !b.matches(":defined")) return false;
    if (b.localName === "button" && b.form && (b.getAttribute("type") || "submit").toLowerCase() === "submit") return false;
    if (b.localName === "input" && b.form) return false;
    const link = b.closest("a[href]");
    if (link && !/^\s*(#|javascript:)/i.test(link.getAttribute("href"))) return false;
    return true;
  }

  function markActed(c) {
    handledCarousels.add(c);
    handledKeys.set(carouselKey(c), c);
    if (!actedOn.includes(c)) actedOn.push(c);
  }

  function pressPauseButtons() {
    if (document.readyState === "loading") return; // nobody's listening yet
    let buttons;
    try {
      buttons = document.querySelectorAll(CANDIDATES);
    } catch (e) {
      return;
    }
    for (let i = 0; i < buttons.length && i < 5000; i++) {
      const b = buttons[i];
      // One that said "Play" after we pressed it and says "Pause" now: the site started the carousel again by itself.
      const again = pausedButtons.has(b);
      if ((handledButtons.has(b) && !again) || controlKind(b) !== "pause") continue;
      // aria-pressed="true" on a "Pause" toggle means it's already paused.
      if (b.getAttribute("aria-pressed") === "true" || !safeToPress(b)) continue;
      const c = carouselOf(b);
      if (!c || (actedNear(c) && !again) || isReleased(c) || hasMedia(c)) continue;
      const key = carouselKey(c);
      if ((presses.get(key) || 0) >= PRESS_MAX) continue;
      // The site rendered it anew after we paused it. Its label says whether it's playing; without one, there's no telling.
      if (!labelOf(b) && handledKeys.has(key) && !handledKeys.get(key).isConnected) continue;
      // Only a single visible pause control in the carousel: several mean they belong to something else.
      let pauses = 0;
      for (const o of c.querySelectorAll(CANDIDATES)) if (controlKind(o) === "pause" && rendered(o) && ++pauses > 1) break;
      if (pauses !== 1) continue;
      handledButtons.add(b);
      markActed(c);
      presses.set(key, (presses.get(key) || 0) + 1);
      press(b, c);
    }
  }

  /** Presses the pause button, then checks what came of it. */
  function press(b, c) {
    const unlabeled = !labelOf(b);
    const pressedAt = performance.now();
    let changed = false;
    let mo = null;
    try {
      mo = new MutationObserver(() => (changed = changed || performance.now() - pressedAt < RESPONSE_MS));
      mo.observe(b, { attributes: true, childList: true, subtree: true, characterData: true });
    } catch (e) {}
    try {
      b.click();
    } catch (e) {}
    setTimeout(() => {
      try {
        if (mo) mo.disconnect();
        // The site may have replaced the button (it re-rendered as its scripts started).
        const now = b.isConnected ? b : c.isConnected && [...c.querySelectorAll(CANDIDATES)].find((o) => controlKind(o) && rendered(o));
        if (now && (controlKind(now) === "play" || now.getAttribute("aria-pressed") === "true")) {
          handledButtons.add(now);
          pausedButtons.add(now);
          watch(now, c);
        } else if (unlabeled && changed && now === b) {
          // An unlabeled toggle doesn't say which state it's in. It responded, but doesn't show "paused" now, so
          // the carousel wasn't rotating (or the guess was wrong): press it again to put it back as it was, and
          // leave this carousel alone from now on.
          if (safeToPress(b)) b.click();
        } else {
          // No sign of it: the site may not have been listening yet, or its button may just not show it.
          gaveUp.push(c); // from here on, its library's own stop call may be used as well
          setTimeout(scheduleCarouselScan, 200);
          watch(b, c);
        }
      } catch (e) {}
    }, VERIFY_PRESS_MS);
  }

  /** One item giving way to another, or a track that moves. */
  function advances(records) {
    const items = new Set();
    for (const { target, attributeName } of records) {
      if (attributeName !== "style") items.add(target);
      else if (/translate|\b(left|right|margin-left)\b/.test(target.getAttribute("style") || "")) return true;
    }
    return items.size > 1;
  }

  /**
   * Whatever the button says, the carousel itself shows whether it's paused: if it moves on by itself within the
   * next minute, press again.
   */
  function watch(b, c) {
    const key = carouselKey(c);
    if ((pressTries.get(key) || 0) >= PRESS_MAX_TRIES) return;
    const since = performance.now();
    let used = -1e9; // when the visitor last did anything
    const use = () => (used = performance.now());
    const USES = ["pointerdown", "mousemove", "wheel", "keydown", "touchmove"];
    const stop = () => {
      mo.disconnect();
      clearTimeout(timer);
      c.removeEventListener("scroll", moved, true);
      for (const type of USES) window.removeEventListener(type, use, true);
    };
    const moved = () => {
      const saysPaused = b.isConnected && controlKind(b) === "play";
      if (saysPaused && performance.now() - since < 1500) return; // finishing the move it was making
      if (performance.now() - used < 1500) return; // the visitor may have moved it
      stop();
      if (isReleased(c)) return;
      pressTries.set(key, (pressTries.get(key) || 0) + 1);
      // It was paused before the site had started it: start it properly, so that it can be paused properly.
      if (saysPaused && safeToPress(b)) b.click();
      handledButtons.delete(b);
      handledCarousels.delete(c);
      const i = actedOn.indexOf(c);
      if (i >= 0) actedOn.splice(i, 1);
      scheduleCarouselScan();
    };
    const mo = new MutationObserver((records) => {
      if (advances(records.filter((r) => !b.contains(r.target)))) moved();
    });
    const timer = setTimeout(stop, WATCH_MS);
    mo.observe(c, { subtree: true, attributes: true, attributeFilter: ["class", "style", "aria-hidden", "aria-current", "aria-selected", "inert"] });
    c.addEventListener("scroll", moved, true);
    for (const type of USES) window.addEventListener(type, use, { capture: true, passive: true });
  }

  /** Whether a pause/play control sits in or near this carousel root (then the button route owns it). */
  function hasOwnControl(root) {
    let n = root;
    for (let i = 0; n && i < 4 && n !== document.body; i++, n = n.parentElement) {
      if (isReleased(n)) return true;
      for (const b of n.querySelectorAll(CANDIDATES)) if (controlKind(b)) return true;
    }
    return false;
  }

  function stopLibraryCarousels() {
    // The page-world engine isn't there in frames governed by a same-origin parent: don't ask.
    if (!mainReady) return;
    let roots;
    try {
      roots = document.querySelectorAll(LIBRARY_ROOTS);
    } catch (e) {
      return;
    }
    for (let i = 0; i < roots.length && i < 200; i++) {
      const r = roots[i];
      if (pendingLibrary.size > 50) break;
      if ((libraryTries.get(r) || 0) >= LIBRARY_MAX_TRIES || !rendered(r)) continue;
      // Normally only carousels without a pause/play control of their own; also one whose button never worked.
      if (!afterGivingUp(r) && (actedNear(r) || hasOwnControl(r))) continue;
      libraryTries.set(r, (libraryTries.get(r) || 0) + 1);
      // Elements are shared between worlds, but properties set by page scripts (where the library keeps
      // its instance) aren't: the engine finds the element by a one-off attribute and removes it at once.
      const id = token.slice(0, 8) + "-" + ++libraryReqs;
      try {
        r.setAttribute("data-webstyle-carousel", id);
      } catch (e) {
        continue;
      }
      pendingLibrary.set(id, r);
      sendMain({ type: "carousel", id });
      // The engine answers synchronously; clean up in case it didn't.
      if (pendingLibrary.has(id)) onCarouselStopped({ id, stopped: false });
    }
  }

  function afterGivingUp(r) {
    for (let i = gaveUp.length - 1; i >= 0; i--) {
      const g = gaveUp[i];
      if (!g.isConnected) {
        gaveUp.splice(i, 1);
        continue;
      }
      if (g.contains(r) || r.contains(g)) return true;
    }
    return false;
  }

  function onCarouselStopped(msg) {
    const r = pendingLibrary.get(msg.id);
    if (!r) return;
    pendingLibrary.delete(msg.id);
    if (r.getAttribute("data-webstyle-carousel") === msg.id) r.removeAttribute("data-webstyle-carousel");
    if (msg.stopped === true) {
      markActed(r);
    } else if ((libraryTries.get(r) || 0) < LIBRARY_MAX_TRIES) {
      setTimeout(scheduleCarouselScan, 2000); // not autoplaying yet: look again a little later
    }
  }

  /** Carousels built as web components often have an "autoplay" attribute (<sl-carousel autoplay>): take it away. */
  function stopComponentCarousels() {
    for (const el of document.querySelectorAll("[autoplay]")) {
      const name = el.localName;
      if (!name.includes("-") || !CAROUSEL_WORDS.test(name) || MEDIA_WORDS.test(name) || el.getAttribute("autoplay") === "false") continue;
      const times = stripped.get(el) || 0;
      const byVisitor = times && lastInput && Date.now() - lastInput.time < 5000; // they pressed its play button
      stripped.set(el, byVisitor ? 9 : times + 1);
      if (!byVisitor && times < 5) el.removeAttribute("autoplay"); // (some sites put it back as they start up)
    }
  }

  function pauseCarousels() {
    if (lastMode !== "block") return;
    stopComponentCarousels();
    pressPauseButtons();
    stopLibraryCarousels();
  }

  let carouselTimer = 0;
  let lastCarouselScan = 0;
  function scheduleCarouselScan() {
    if (carouselTimer || lastMode !== "block") return;
    const gap = Date.now() - startedAt > CAROUSEL_SLOW_AFTER_MS ? CAROUSEL_SCAN_SLOW_MS : CAROUSEL_SCAN_MIN_MS;
    const wait = Math.max(200, lastCarouselScan + gap - Date.now());
    carouselTimer = setTimeout(() => {
      carouselTimer = 0;
      lastCarouselScan = Date.now();
      try {
        pauseCarousels();
      } catch (e) {}
    }, wait);
  }

  // The visitor pressing a carousel's play or pause button themselves hands that carousel back to them.
  window.addEventListener(
    "click",
    (e) => {
      if (!e.isTrusted) return;
      const path = e.composedPath ? e.composedPath() : [];
      for (const n of path) {
        if (!(n instanceof Element) || !n.matches(CANDIDATES)) continue;
        if (!controlKind(n)) {
          if (n.getRootNode() === document) break;
          continue; // part of a web component: the component itself may be the control
        }
        const c = carouselOf(n);
        if (c) {
          releasedCarousels.add(c);
          releasedKeys.add(carouselKey(c));
          if (controlKind(n) === "play") sendMain({ type: "carouselResumed" }); // the timer it's about to set is wanted
        }
        break;
      }
    },
    true
  );

  document.addEventListener("DOMContentLoaded", scheduleCarouselScan, { once: true });
  // Libraries often initialize (or start autoplay) a little after load: look again a few times.
  window.addEventListener(
    "load",
    () => {
      scheduleCarouselScan();
      setTimeout(scheduleCarouselScan, 2500);
      setTimeout(scheduleCarouselScan, 6000);
    },
    { once: true }
  );
  try {
    new MutationObserver(scheduleCarouselScan).observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-label", "title", "hidden", "autoplay"],
    });
  } catch (e) {}

  // -------------------------------------------------------------------------------------------
  // Context menu: Play / Pause the media under the cursor
  // -------------------------------------------------------------------------------------------
  function shadowRootOf(el) {
    // Most elements under the pointer (links, images, list items, …) can't host a shadow root at all;
    // skip the extension-API call for them.
    const ln = el.localName;
    if (!ln || (!SHADOW_HOSTS.has(ln) && ln.indexOf("-") < 0)) return null;
    try {
      return (chrome.dom && chrome.dom.openOrClosedShadowRoot(el)) || el.shadowRoot || null;
    } catch (e) {
      return el.shadowRoot || null;
    }
  }

  function inRect(x, y, el) {
    const b = el.getBoundingClientRect();
    return b.width > 0 && b.height > 0 && x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
  }

  function isMediaEl(el) {
    return el instanceof HTMLMediaElement;
  }

  function matchDeep(el, x, y, depth) {
    if (isMediaEl(el)) return el;
    const root = shadowRootOf(el);
    if (!root || depth > 8) return null;
    let hits = [];
    try {
      hits = root.elementsFromPoint(x, y);
    } catch (e) {}
    for (const n of hits) {
      if (n === el) continue;
      if (n.getRootNode() !== root) continue;
      const m = matchDeep(n, x, y, depth + 1);
      if (m) return m;
    }
    for (const v of root.querySelectorAll("video, audio")) if (inRect(x, y, v)) return v;
    return null;
  }

  function findMediaAt(x, y) {
    let hits = [];
    try {
      hits = document.elementsFromPoint(x, y);
    } catch (e) {}
    for (const n of hits) {
      const m = matchDeep(n, x, y, 0);
      if (m) return m;
    }
    // A live collection: cached by the engine, so this doesn't re-walk the document on every call.
    for (const v of document.getElementsByTagName("video")) if (inRect(x, y, v)) return v;
    return null;
  }

  let contextMedia = null;
  let lastMenuState = "none"; // the menu item stays hidden unless a frame has media under the pointer

  function reportMenuState(state, always) {
    if (state === lastMenuState && !always) return;
    lastMenuState = state;
    try {
      chrome.runtime.sendMessage({ type: "menu", state }, () => void chrome.runtime.lastError);
    } catch (e) {}
  }

  function menuStateFor(m) {
    return m ? (m.paused ? "play" : "pause") : "none";
  }

  // Chromium builds the context menu as soon as the button goes down (immediately on macOS), so the
  // menu item is kept current while the pointer moves, and refreshed once more on right-button down.
  let moveTimer = 0;
  let lastMove = null;
  window.addEventListener(
    "mousemove",
    (e) => {
      if (!e.isTrusted) return;
      lastMove = [e.clientX, e.clientY];
      if (moveTimer) return;
      moveTimer = setTimeout(() => {
        moveTimer = 0;
        if (lastMove) reportMenuState(menuStateFor(findMediaAt(lastMove[0], lastMove[1])));
      }, 120);
    },
    { capture: true, passive: true }
  );
  // The pointer left for another frame, tab or window, which speaks for itself.
  function pointerLeft() {
    clearTimeout(moveTimer);
    moveTimer = 0;
    reportMenuState("none");
  }
  document.addEventListener(
    "mouseout",
    (e) => {
      if (!e.relatedTarget || e.relatedTarget.localName === "iframe") pointerLeft();
    },
    { capture: true, passive: true }
  );
  document.addEventListener("visibilitychange", () => document.hidden && pointerLeft());
  window.addEventListener("pagehide", pointerLeft);

  /** What the menu that's about to open is for. */
  function noteContextMedia(e) {
    contextMedia = findMediaAt(e.clientX, e.clientY);
    reportMenuState(menuStateFor(contextMedia), true);
  }
  window.addEventListener(
    "mousedown",
    (e) => {
      if (!e.isTrusted || (e.button !== 2 && !(e.button === 0 && e.ctrlKey))) return; // (control-click, on a Mac)
      noteContextMedia(e);
      if (contextMedia && e.button === 2 && (e.ctrlKey || e.altKey)) {
        // Like the original: holding Ctrl/Alt bypasses sites that replace the context menu.
        window.addEventListener("contextmenu", (ev) => ev.stopImmediatePropagation(), { capture: true, once: true });
      }
    },
    true
  );

  try {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || msg.type !== "toggleMedia") return;
      const m = contextMedia;
      if (!m || !m.isConnected) return;
      if (m.paused) {
        // Tell the engine the user chose to play this element (counts as a click on it), then play.
        const r = m.getBoundingClientRect();
        sendMain({
          type: "input",
          pageX: r.left + r.width / 2 + window.scrollX,
          pageY: r.top + r.height / 2 + window.scrollY,
          time: Date.now(),
        });
        try {
          const p = HTMLMediaElement.prototype.play.call(m);
          if (p && p.catch) p.catch(() => {});
        } catch (e) {}
      } else {
        HTMLMediaElement.prototype.pause.call(m);
      }
      sendResponse(true);
    });
  } catch (e) {}
})();
