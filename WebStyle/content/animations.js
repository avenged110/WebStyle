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

  function onVisibility(entries) {
    for (const { target, isIntersecting } of entries) {
      const animations = watched.get(target);
      if (!animations) continue;
      for (const a of animations) {
        if (ended(a)) animations.delete(a), stopped.delete(a);
        else isIntersecting ? carryOn(a) : stop(a);
      }
      if (!animations.size) observer.unobserve(target), watched.delete(target);
    }
  }

  /** What has to be in view for the animation to be seen, or null to leave the animation alone. */
  function stageOf(a) {
    const effect = a.effect;
    if (!effect || !effect.target || a.timeline !== document.timeline || a.playState !== "running") return null;
    const css = a instanceof CSSAnimation;
    const { iterations, endTime } = effect.getComputedTiming();
    if (iterations !== Infinity && !(css && endTime >= LONG_MS)) return null;
    // One that moves about may only be out of view for now: what counts is the box it moves in.
    const moves = effect.getKeyframes().some((k) => MOVES.some((p) => p in k));
    return moves ? effect.target.parentElement : effect.target;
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
      const stage = stageOf(a);
      if (!stage) continue;
      if (watched.has(stage)) {
        watched.get(stage).add(a);
        observer.unobserve(stage); // observing again reports where it is now
      } else {
        watched.set(stage, new Set([a]));
      }
      observer.observe(stage);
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
