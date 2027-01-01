// animations.js
// Copyright © 2026 avenged110.
// SPDX-License-Identifier: GPL-3.0-only
/*
 * WebStyle — stops animations that nobody can see, isolated-world content script. Requires content/config.js.
 *
 * Endless animations (loading placeholders, spinners, decoration) keep the processor busy even far off screen.
 * Those are brought to a standstill while they're out of view, and carry on as they come near, at the very point
 * they would have reached by then. Short animations, and ones that follow scrolling, are never touched.
 *
 * Follows the site's Autoplay setting: where autoplay is allowed, this is off.
 */
(() => {
  "use strict";

  if (window.__webstyleAnimations) return;
  window.__webstyleAnimations = true;

  const LONG_MS = 10000; // anything that ends sooner is left alone
  const SCAN_GAP_MS = 1000;
  const MARGIN = "300px"; // carry on a little before it comes into view
  const MOVES = ["transform", "translate", "left", "right", "top", "bottom", "marginLeft", "marginTop", "offsetDistance", "width", "height"];

  const watched = new Map(); // element → Set of its animations
  const known = new WeakSet();
  const stopped = new Map(); // animation → { rate, time, at }
  let active = false;
  let timer = 0;
  let observer = null;

  function stop(a) {
    if (stopped.has(a) || a.playState !== "running" || a.currentTime === null) return;
    stopped.set(a, { rate: a.playbackRate, time: a.currentTime, at: performance.now() });
    a.playbackRate = 0;
  }

  function carryOn(a) {
    const was = stopped.get(a);
    if (!was) return;
    stopped.delete(a);
    if (a.playbackRate !== 0) return; // the site has set a speed of its own since
    a.playbackRate = was.rate;
    if (a.playState === "running") a.currentTime = was.time + (performance.now() - was.at) * was.rate;
  }

  const ended = (a) => a.playState === "idle" || a.playState === "finished";

  const inView = new WeakMap(); // element → whether it's in view

  function onVisibility(entries) {
    for (const { target, isIntersecting } of entries) inView.set(target, isIntersecting);
    for (const { target } of entries) {
      const animations = watched.get(target);
      if (!animations) continue;
      for (const a of animations) {
        if (ended(a)) animations.delete(a), stopped.delete(a);
        else if (placesOf.get(a).some((el) => inView.get(el) !== false)) carryOn(a);
        else stop(a);
      }
      if (!animations.size) observer.unobserve(target), watched.delete(target);
    }
  }

  const placesOf = new WeakMap(); // animation → the elements that placesFor() named

  /** Something with a box of its own that stands for `el`: an element that has none is never "in view". */
  function boxOf(el) {
    while (el instanceof SVGElement && el.ownerSVGElement) el = el.ownerSVGElement;
    while (el && getComputedStyle(el).display === "contents") el = el.parentElement;
    return el;
  }

  /** The elements that all have to be out of view for the animation to go unseen, or null to leave it alone. */
  function placesFor(a) {
    const effect = a.effect;
    if (!effect || !effect.target || a.timeline !== document.timeline || a.playState !== "running") return null;
    const css = a instanceof CSSAnimation;
    const { iterations, endTime } = effect.getComputedTiming();
    if (iterations !== Infinity && !(css && endTime >= LONG_MS)) return null;
    const places = [boxOf(effect.target)];
    // One that moves about may only be out of view for now: the box it moves in counts too.
    const moves = effect.getKeyframes().some((k) => MOVES.some((p) => p in k));
    if (moves && places[0]) places.push(boxOf(places[0].parentElement));
    return places.every(Boolean) ? places : null;
  }

  function scan() {
    timer = 0;
    if (!active) return;
    for (const [target, animations] of watched) {
      if (!target.isConnected) {
        observer.unobserve(target);
        watched.delete(target);
        for (const a of animations) stopped.delete(a);
      }
    }
    for (const a of document.getAnimations()) {
      if (known.has(a)) continue;
      known.add(a);
      const places = placesFor(a);
      if (!places) continue;
      placesOf.set(a, places);
      for (const el of places) {
        if (watched.has(el)) {
          watched.get(el).add(a);
          observer.unobserve(el); // observing again reports where it is now
        } else {
          watched.set(el, new Set([a]));
        }
        observer.observe(el);
      }
    }
  }

  function schedule() {
    if (active && !timer) timer = setTimeout(scan, SCAN_GAP_MS);
  }

  WS_CONFIG.onChange(({ autoplay }) => {
    if ((autoplay === "block") === active) return;
    active = !active;
    if (active) {
      observer = new IntersectionObserver(onVisibility, { rootMargin: MARGIN });
      schedule();
    } else {
      observer.disconnect();
      for (const a of [...stopped.keys()]) carryOn(a);
      for (const set of watched.values()) for (const a of set) known.delete(a);
      watched.clear();
    }
  });
  document.addEventListener("animationstart", schedule, { capture: true, passive: true });
  window.addEventListener("load", schedule, { once: true });
})();
