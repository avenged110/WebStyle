// import.js
// Copyright © 2026 avenged110.
// SPDX-License-Identifier: GPL-3.0-only
/*
 * WebStyle — settings import window.
 * On macOS the toolbar popover closes as soon as a file dialog opens, so (like TabBackup) the picker lives in its
 * own small window. Imported sites are merged into the current list; a site that's already listed takes the
 * imported settings.
 */
"use strict";

(() => {
  const FORMAT = globalThis.WS_FORMAT;
  const S = globalThis.WS_SETTINGS;
  const MAX_BYTES = 16 * 1024 * 1024;
  const $ = (id) => document.getElementById(id);
  const msg = $("msg");
  const choose = $("choose");
  const input = $("file");

  function say(text, cls = "") {
    msg.textContent = text;
    msg.className = "msg" + (cls ? " " + cls : "");
  }

  const plural = (n) => (n === 1 ? "1 site" : `${n.toLocaleString("en-US")} sites`);
  const currentSites = async () => S.toMap(await chrome.storage.local.get(null));

  currentSites().then(({ size: n }) => {
    $("lede").textContent =
      "Choose a WebStyle settings file (.txt). " +
      (n > 0 ? `It's merged into your current list (${plural(n)}); sites in both take the file's settings.` : "");
  });

  /** Opens a picker that starts on the Desktop and only offers .txt files; falls back to <input type=file>. */
  async function pickFile() {
    if (typeof window.showOpenFilePicker === "function") {
      try {
        const [handle] = await window.showOpenFilePicker({
          id: "webstyle-import",
          startIn: "desktop",
          multiple: false,
          excludeAcceptAllOption: true,
          types: [{ description: "WebStyle settings", accept: { "text/plain": [".txt"] } }],
        });
        return handle ? await handle.getFile() : null;
      } catch (e) {
        if (e && e.name === "AbortError") return null; // the user canceled
      }
    }
    return new Promise((resolve) => {
      input.value = "";
      input.onchange = () => resolve(input.files[0] || null);
      input.click();
    });
  }

  async function parse(file) {
    if (!/\.txt$/i.test(file.name)) throw new Error("Please choose a .txt file.");
    if (file.size === 0) throw new Error("That file is empty.");
    if (file.size > MAX_BYTES) throw new Error("That file is too large to be a settings file.");
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
    } catch (e) {
      throw new Error("That file isn't readable plain text.");
    }
    return FORMAT.parseText(text);
  }

  choose.addEventListener("click", async () => {
    const file = await pickFile();
    if (!file) return;
    choose.disabled = true;
    try {
      const incoming = await parse(file);
      const current = await currentSites();
      const updated = [...incoming.keys()].filter((domain) => current.has(domain)).length;
      await chrome.storage.local.set(Object.fromEntries([...incoming].map(([domain, record]) => [S.siteKey(domain), record])));
      const added = incoming.size - updated;
      const notice =
        `Imported ${plural(incoming.size)} from “${file.name}”` +
        (updated ? ` (${added.toLocaleString("en-US")} new, ${updated.toLocaleString("en-US")} updated).` : ".");
      say(notice, "ok");
      setTimeout(() => {
        chrome.runtime.sendMessage({ type: "show-popup", notice }).catch(() => {});
        window.close();
      }, 1200);
    } catch (e) {
      say(e.message || String(e), "err");
      choose.disabled = false;
    }
  });

  $("cancel").addEventListener("click", () => window.close());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") window.close();
  });
})();
