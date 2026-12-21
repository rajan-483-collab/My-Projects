// Single Orders Sheet Bot - runs on shipping.shiphero.com and does the clicking on the order page.
// The dashboard (dashboard.js) tells it what to do, one step at a time:
//   search  : types the order number on /orders/ and opens the order
//   prepare : waits for the order page, closes the packer's note, reads the "not ready to ship" alert,
//             reads the items (KIT rows and their component rows) and the order status
//   pack    : selects the box, clicks every item into the package - for a KIT, its component items
//             are shown and clicked first - then Print invoice & labels -> Complete order
(() => {
  if (window.__sobLoaded) return;
  window.__sobLoaded = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const vis = (e) => { if (!e || !e.getBoundingClientRect) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const normOrder = (v) => { let s = String(v == null ? "" : v).replace(/[\s#]/g, ""); if (/^\d+\.0$/.test(s)) s = s.slice(0, -2); return s; };
  const noZero = (s) => String(s || "").replace(/^0+/, "") || String(s || "");
  const normBox = (t) => String(t || "").replace(/[\s_\-]+/g, "").toLowerCase();

  let stopFlag = false;

  function check() { if (stopFlag) throw new Error("Stopped by you"); }
  function send(msg) { try { return chrome.runtime.sendMessage(msg).catch(() => null); } catch (e) { return Promise.resolve(null); } }
  const log = (text) => send({ cmd: "log", text });
  const stage = (s) => send({ cmd: "stage", stage: s });

  // ── finding things ───────────────────────────────────────────────────────────
  function xAll(xp, ctx) {
    const out = [];
    try {
      const r = document.evaluate(xp, ctx || document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      for (let i = 0; i < r.snapshotLength; i++) out.push(r.snapshotItem(i));
    } catch (e) { /* bad xpath on this page */ }
    return out;
  }
  const xVis = (xp) => xAll(xp).some(vis);
  async function find(xps, timeout = 10000, clickable = false) {
    const end = Date.now() + timeout;
    for (;;) {
      check();
      for (const xp of xps) {
        for (const el of xAll(xp)) {
          if (vis(el) && (!clickable || !(el.disabled || el.getAttribute("aria-disabled") === "true"))) return el;
        }
      }
      if (Date.now() >= end) return null;
      await sleep(150);
    }
  }

  // ── clicking / typing ────────────────────────────────────────────────────────
  function center(el) { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
  function scrollTo(el) { try { el.scrollIntoView({ block: "center", inline: "center" }); } catch (e) { /* ignore */ } }

  // a full mouse click (pointer + mouse events) - React and react-select listen to mousedown
  function click(el, double = false) {
    scrollTo(el);
    const { x, y } = center(el);
    const base = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, button: 0 };
    const p = { ...base, pointerId: 1, pointerType: "mouse", isPrimary: true };
    el.dispatchEvent(new PointerEvent("pointerover", p));
    el.dispatchEvent(new MouseEvent("mouseover", base));
    for (let n = 1; n <= (double ? 2 : 1); n++) {
      el.dispatchEvent(new PointerEvent("pointerdown", { ...p, buttons: 1 }));
      el.dispatchEvent(new MouseEvent("mousedown", { ...base, buttons: 1, detail: n }));
      if (typeof el.focus === "function") { try { el.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }
      el.dispatchEvent(new PointerEvent("pointerup", p));
      el.dispatchEvent(new MouseEvent("mouseup", { ...base, detail: n }));
      el.dispatchEvent(new MouseEvent("click", { ...base, detail: n }));
    }
    if (double) el.dispatchEvent(new MouseEvent("dblclick", { ...base, detail: 2 }));
  }
  // a real (trusted) mouse click through the dashboard (Chrome debugger) - used only as a fallback
  async function trustedClick(el, double = false) {
    scrollTo(el);
    await sleep(120);
    const { x, y } = center(el);
    const r = await send({ cmd: "trustedClick", x, y, double });
    return !!(r && r.ok);
  }
  async function trustedKey(key) { const r = await send({ cmd: "trustedKey", key }); return !!(r && r.ok); }

  function setValue(inp, value) {
    inp.focus();
    const proto = inp instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(inp, value);
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    inp.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function key(el, k) {
    const codes = { Enter: 13, Escape: 27 };
    const o = { key: k, code: k, keyCode: codes[k], which: codes[k], bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent("keydown", o));
    el.dispatchEvent(new KeyboardEvent("keypress", o));
    el.dispatchEvent(new KeyboardEvent("keyup", o));
  }
  const escape = () => key(document.activeElement || document.body, "Escape");

  // ── page reading ─────────────────────────────────────────────────────────────
  function shownOrder() {
    for (const e of document.querySelectorAll('h1,h2,h3,h4,[class*="title"],[class*="Title"]')) {
      if (!vis(e)) continue;
      const m = clean(e.textContent).match(/^order\s*#+\s*(\d+)/i);
      if (m) return m[1];
    }
    return "";
  }
  function orderStatus() {
    const title = [...document.querySelectorAll('h1,h2,h3,[class*="title"],[class*="Title"]')]
      .find((e) => /^order\s*#/i.test(clean(e.textContent)));
    if (!title) return "";
    let box = title.parentElement;
    for (let i = 0; i < 3 && box; i++, box = box.parentElement) {
      const bits = [...box.querySelectorAll("*")].filter((e) => e.childElementCount === 0).map((e) => clean(e.textContent))
        .filter((t) => t && !/^order\b/i.test(t) && !/^[#\d\s]+$/.test(t) && !/read note/i.test(t) && !/all orders/i.test(t) && t.length < 40);
      if (bits.length) return bits[0];
    }
    return "";
  }
  const onLoginPage = () => /login|auth/i.test(location.pathname + location.host.split(".")[0]) ||
    !!document.querySelector('input[type="password"], input#username');

  const skuOf = (t) => ((t.match(/\bSKU\s*:?\s*([A-Za-z0-9][\w.\-\/]*)/i) || [])[1] || "");
  const nameLeft = (el) => { const r = el.getBoundingClientRect(); return r.left; };

  // Items still in the left list (not packed yet). ShipHero marks each with role="listitem"
  // aria-label="Unpacked item with name ...", its quantity cell aria-label="Unpacked <name> quantity"
  // ("1" for a product, "1 kit" for a KIT row).
  function readItems() {
    const head = [...document.querySelectorAll("body *")].find((e) =>
      e.childElementCount === 0 && /^\d+\s+items?$/i.test(clean(e.textContent)) && vis(e));
    const heading = head ? clean(head.textContent) : "";
    const lis = [...document.querySelectorAll('[role="listitem"][aria-label]')]
      .filter((e) => /^unpacked item/i.test(e.getAttribute("aria-label")) && vis(e));
    const rows = [];
    if (lis.length) {
      for (const li of lis) {
        const row = li.closest("tr") || li;
        const name = clean(li.getAttribute("aria-label").replace(/^unpacked item( with name)?\s*/i, ""));
        const qEl = [...row.querySelectorAll("[aria-label]")].find((e) => /^unpacked .*quantity$/i.test(e.getAttribute("aria-label")));
        const qText = clean(qEl ? qEl.textContent : "");
        const badge = [...row.querySelectorAll("*")].some((e) => e.childElementCount === 0 && /^kit$/i.test(clean(e.textContent)));
        const binEl = [...row.querySelectorAll("[aria-label]")].find((e) => / bin$/i.test(e.getAttribute("aria-label")));
        if (rows.some((r) => r.el === row)) continue;
        rows.push({ el: row, click: li, name, sku: skuOf(clean(li.innerText)),
          qty: parseInt((qText.match(/\d+/) || ["1"])[0], 10) || 1,
          kit: /\bkits?\b/i.test(qText) || badge, qtyText: qText, bin: clean(binEl ? binEl.textContent : ""),
          indent: nameLeft(li), level: parseInt(row.getAttribute("aria-level") || li.getAttribute("aria-level") || "0", 10) || 0 });
      }
      return { heading, items: rows, mode: "aria" };
    }
    if (!head) return { heading, error: "items heading not found", items: [] };
    // older page layout: rows found from their "SKU" line
    let card = head;
    while (card.parentElement && !/sku/i.test(card.innerText || "")) card = card.parentElement;
    const skuEls = [...card.querySelectorAll("*")].filter((e) => vis(e) &&
      /^sku\b/i.test(clean(e.textContent)) && ![...e.children].some((c) => /^sku\b/i.test(clean(c.textContent))));
    const HEADER = /^(items?|location|quantity|qty|print labels|\d+\s+items?)$/i;
    const hasHeader = (e) => (e.innerText || "").split("\n").map(clean).some((l) => HEADER.test(l));
    for (const s of skuEls) {
      let row = s;
      while (row.parentElement && row.parentElement !== card &&
        ((row.parentElement.innerText || "").match(/\bSKU\b/gi) || []).length <= 1 && !hasHeader(row.parentElement)) row = row.parentElement;
      const lines = (row.innerText || "").split("\n").map(clean).filter((l) => l && !HEADER.test(l));
      const sku = skuOf(lines.join(" "));
      const si = lines.findIndex((l) => /^sku\b/i.test(l));
      const isText = (l) => !/^sku\b/i.test(l) && !/^\d+(\s+kits?)?$/i.test(l) && !/^(lot|exp)\b/i.test(l) && /[a-z]{3}/i.test(l);
      const name = (si > 0 && isText(lines[si - 1]) ? lines[si - 1] : lines.find(isText)) || "";
      const after = si >= 0 ? lines.slice(si + 2) : lines;
      const qLine = [...after].reverse().find((l) => /^\d+(\s+kits?)?$/i.test(l) && l !== sku) || "";
      if (rows.some((r) => r.el === row)) continue;
      rows.push({ el: row, click: row, name, sku, qty: parseInt((qLine.match(/\d+/) || ["1"])[0], 10) || 1,
        kit: /kit/i.test(qLine) || lines.some((l) => /^kit$/i.test(l)), qtyText: qLine, bin: "",
        indent: nameLeft(s), level: 0 });
    }
    return { heading, items: rows, mode: "sku" };
  }

  const rid = (r) => `${r.sku || ""}|${r.name || ""}|${r.kit ? "K" : ""}`;
  const label = (r) => `${r.sku || r.name}${r.kit ? " (KIT)" : ""}`;
  const unitsLeft = (rows) => rows.reduce((a, r) => a + Math.max(1, r.qty || 1), 0);

  function leftItems() {
    const data = readItems();
    const m = (data.heading || "").match(/^\s*(\d+)/);
    if (m && parseInt(m[1], 10) === 0) return [];
    if (data.error && !(data.items || []).length) return [];
    return data.items || [];
  }

  // Component rows of a KIT: the rows right under the KIT row that are indented more / have a
  // deeper aria-level / are not KIT rows themselves and have no own bin-less kit badge.
  function childrenByLayout(rows) {
    const map = new Map();
    for (let i = 0; i < rows.length; i++) {
      const k = rows[i];
      if (!k.kit) continue;
      const kids = [];
      for (let j = i + 1; j < rows.length; j++) {
        const c = rows[j];
        if (c.kit) break;
        const deeper = (c.level && k.level && c.level > k.level) || c.indent > k.indent + 6 ||
          (k.el.contains(c.el) && k.el !== c.el) ||
          /sub|child|component|nested|expanded/i.test(String(c.el.className || "") + " " + String(c.el.getAttribute("data-ui") || ""));
        if (!deeper) break;
        kids.push(rid(c));
      }
      if (kids.length) map.set(rid(k), kids);
    }
    return map;
  }

  // the arrow / button that shows or hides a KIT row's component items
  function expandControl(row) {
    const el = row.el;
    const byAria = [...el.querySelectorAll("[aria-expanded]")].find(vis);
    if (byAria) return { el: byAria, expanded: byAria.getAttribute("aria-expanded") === "true" };
    const named = [...el.querySelectorAll("button,[role='button']")].find((b) =>
      vis(b) && /expand|collapse|show|hide|component|toggle|chevron|arrow/i.test((b.getAttribute("aria-label") || "") + " " + (b.getAttribute("title") || "") + " " + (b.getAttribute("data-ui") || "")));
    if (named) return { el: named, expanded: null };
    const tds = el.querySelectorAll(":scope > td");
    const last = tds.length ? tds[tds.length - 1] : null;
    const icon = last ? last.querySelector('[data-ui="Icon"], svg') : null;
    if (icon && vis(icon)) return { el: icon.closest("button,[role='button']") || icon, expanded: null };
    return null;
  }

  // ── open / prepare ───────────────────────────────────────────────────────────
  // pop-ups that block the order: "Order X is not ready to ship" and "Order X is locked by another user"
  const BLOCK_TXT = '(contains(normalize-space(.),"is not ready to ship") or contains(normalize-space(.),"is locked by another user"))';
  const ALERT_XP = `//*[${BLOCK_TXT}][not(*[${BLOCK_TXT}])]`;
  const NOTE_XP = '//button[contains(.,"Ok, thanks") or contains(.,"OK, thanks")]';
  const NO_MATCH_XP = '//*[contains(normalize-space(.),"No orders match your query")][not(*[contains(normalize-space(.),"No orders match")])]';
  const ALERT_SKIP = ["is not ready to ship", "this order is not ready to ship", "show details", "hide details",
    "exit order", "click here", "contact your administrator"];

  async function search({ num }) {
    if (onLoginPage()) return { login: true };
    const box = await find(['//input[contains(@placeholder,"Search")]', '//input[@type="search"]'], 20000);
    if (!box) throw new Error("Single Orders page: search box not found");
    click(box);
    setValue(box, "#" + num);
    key(box, "Enter");
    const form = box.closest("form");
    if (form && form.requestSubmit) { try { form.requestSubmit(); } catch (e) { /* ignore */ } }
    const want = noZero(num);
    const start = Date.now(), end = start + 20000;
    let triedTrusted = false;
    while (Date.now() < end) {
      check();
      const shown = shownOrder();
      if (shown && noZero(shown) === want) return { result: "opened" };
      if (xVis(ALERT_XP)) return { result: "opened" };
      if (Date.now() - start > 1500 && xVis(NO_MATCH_XP)) return { result: "notfound" };
      for (const tr of document.querySelectorAll("table tbody tr")) {
        for (const cell of [...tr.querySelectorAll(":scope > td")].slice(0, 4)) {
          const got = normOrder(String(cell.innerText || "").split("\n")[0]);
          if (got && noZero(got) === want) {
            const a = cell.querySelector("a");
            click(a || cell);
            return { result: "clicked" };
          }
        }
      }
      if (!triedTrusted && Date.now() - start > 3500) {      // Enter did not search: press a real Enter
        triedTrusted = true;
        click(box);
        await trustedKey("Enter");
      }
      await sleep(200);
    }
    return { result: "notfound" };
  }

  async function closeNote() {
    const btn = await find(['//button[normalize-space(.)="Ok, thanks"]', '//button[contains(.,"Ok, thanks")]', '//button[contains(.,"OK, thanks")]'], 4000);
    if (!btn) return "";
    const dlg = btn.closest('[role="dialog"], [class*="modal"], [class*="Modal"]');
    const note = dlg ? clean(dlg.innerText) : "";
    click(btn);
    await sleep(300);
    return note;
  }

  function alertDetails(dlg, titleTxt) {
    const text = dlg ? (dlg.innerText || "") : "";
    const out = [];
    for (let line of text.split("\n")) {
      line = clean(line);
      const low = line.toLowerCase();
      if (!line || line === titleTxt || ALERT_SKIP.some((k) => low.includes(k))) continue;
      if (!out.includes(line)) out.push(line);
    }
    return out.join(" · ");
  }

  async function notReadyAlert() {
    const title = await find([ALERT_XP], 1000);
    if (!title) return null;
    const titleTxt = clean(title.textContent);
    let dlg = title.parentElement;
    while (dlg && !(dlg.getAttribute("role") === "dialog" || /modal/i.test(String(dlg.className)) ||
      [...dlg.querySelectorAll("button")].some((b) => /exit order/i.test(b.textContent)))) dlg = dlg.parentElement;
    const scope = dlg || document;
    const show = [...scope.querySelectorAll("*")].find((e) => e.childElementCount === 0 && /^show details$/i.test(clean(e.textContent)) && vis(e));
    let details = "";
    if (show) {
      click(show);
      const end = Date.now() + 5000;
      while (Date.now() < end && !details) { await sleep(400); details = alertDetails(dlg, titleTxt); }
    }
    details = details || alertDetails(dlg, titleTxt);
    // never the "click here" link (it would take the order from the other user): only Exit Order
    const exit = [...scope.querySelectorAll("button,[role='button']")].find((b) => /exit order/i.test(b.textContent));
    if (exit) { click(exit); await sleep(800); }
    if (/is locked by another user/i.test(titleTxt)) return details ? `${titleTxt} · ${details}` : titleTxt;
    return details || titleTxt || "Order is not ready to ship";
  }

  async function prepare({ titleTimeout = 25000, itemsTimeout = 25000 }) {
    if (onLoginPage()) return { login: true };
    // 1. the order title (or the "not ready to ship" alert that covers it)
    let shown = "";
    const t1 = Date.now() + titleTimeout;
    while (Date.now() < t1) {
      check();
      if (onLoginPage()) return { login: true };
      shown = shownOrder();
      if (shown || xVis(ALERT_XP)) break;
      await sleep(250);
    }
    if (!shown && !xVis(ALERT_XP)) return { shown: "", error: "no order on the page" };
    // 2. the items (closing the packer's note; the alert ends it)
    let note = "", last = "";
    const t2 = Date.now() + itemsTimeout;
    while (Date.now() < t2) {
      check();
      if (xVis(ALERT_XP)) return { shown: shown || shownOrder(), alert: await notReadyAlert(), note };
      if (xVis(NOTE_XP)) { note = (await closeNote()) || note; continue; }
      let data = readItems();
      if ((data.items || []).length) {
        await sleep(300);
        if (xVis(ALERT_XP)) return { shown: shown || shownOrder(), alert: await notReadyAlert(), note };
        if (xVis(NOTE_XP)) { note = (await closeNote()) || note; continue; }
        data = readItems();
        await revealKitComponents(data.items);     // show every KIT's component items before reading
        data = readItems();
        const kids = childrenByLayout(data.items);
        const parentOf = new Map();
        for (const [k, list] of kids) for (const c of list) parentOf.set(c, k);
        for (const [k, info] of kitInfo) for (const c of info.components) if (!parentOf.has(c)) parentOf.set(c, k);
        const items = data.items.map((r) => ({ name: r.name, sku: r.sku, qty: r.qty, kit: r.kit,
          component_of: parentOf.has(rid(r)) ? parentOf.get(rid(r)).split("|")[0] || parentOf.get(rid(r)).split("|")[1] : "" }));
        return { shown: shown || shownOrder(), note, items, status: clean(orderStatus()), mode: data.mode };
      }
      last = data.error || "";
      await sleep(200);
    }
    throw new Error(`Order page: items not found (${last || "no SKU rows"})`);
  }

  // Finds the items of every KIT (the rows BELOW the KIT row) and leaves the KIT open.
  // ShipHero shows a KIT's items as plain rows (not indented), so they are found with the KIT's arrow:
  // one click on it and the rows that DISAPPEAR (the KIT was open) or APPEAR (it was closed) are its
  // items. An open KIT is opened again right away.
  const kitInfo = new Map();      // rid(kit) -> {components:Set(rid), opened:bool}
  const kitRowNow = (kr) => leftItems().find((r) => r.kit && rid(r) === kr);

  async function toggleKit(kr) {
    const k = kitRowNow(kr);
    const ctl = k && expandControl(k);
    if (!ctl) return null;
    const before = leftItems();
    const keys = new Set(before.map(rid));
    click(ctl.el);
    let appeared = [], gone = [];
    const end = Date.now() + 2500;
    while (Date.now() < end) {
      await sleep(150);
      const now = leftItems(), nk = new Set(now.map(rid));
      appeared = now.filter((r) => !r.kit && !keys.has(rid(r)));
      gone = before.filter((r) => !r.kit && !nk.has(rid(r)));
      if (appeared.length || gone.length) {
        await sleep(350);                                  // let every row of the KIT show / hide
        const n2 = leftItems(), k2 = new Set(n2.map(rid));
        appeared = n2.filter((r) => !r.kit && !keys.has(rid(r)));
        gone = before.filter((r) => !r.kit && !k2.has(rid(r)));
        break;
      }
    }
    return { appeared, gone };
  }

  async function revealKitComponents(rows) {
    kitInfo.clear();
    const byLayout = childrenByLayout(rows);
    for (const k of rows.filter((r) => r.kit)) {
      const kr = rid(k);
      const info = { components: new Set(byLayout.get(kr) || []), opened: true };
      kitInfo.set(kr, info);
      if (!info.components.size) {
        const t = await toggleKit(kr);
        if (!t) {
          log(`KIT ${label(k)}: no arrow found to show its items`);
        } else if (t.gone.length) {                        // it was open: those rows are its items
          t.gone.forEach((r) => info.components.add(rid(r)));
          const back = await toggleKit(kr);                // open it again
          if (!back || !back.appeared.length) log(`KIT ${label(k)}: could not open it again`);
        } else {
          t.appeared.forEach((r) => info.components.add(rid(r)));   // it was closed: now open
        }
      }
      const names = [...info.components].map((c) => c.split("|")[0] || c.split("|")[1]);
      log(names.length ? `KIT ${label(k)}: its item(s) below: ${names.join(", ")}`
        : `KIT ${label(k)}: no item found below it`);
    }
  }

  // ── box ──────────────────────────────────────────────────────────────────────
  async function selectBox(boxName) {
    const ctrl = await find([
      '//*[normalize-space(text())="Shipping box"]/following::*[contains(@class,"control") or contains(@class,"Control")][1]',
      '//*[normalize-space(text())="Shipping box"]/following::*[@role="combobox" or @role="button" or self::select][1]',
      '//*[normalize-space(text())="Shipping box"]/following::input[1]',
    ], 15000);
    if (!ctrl) throw new Error("'Shipping box' dropdown not found");
    const want = normBox(boxName);
    if (ctrl.tagName === "SELECT") {
      const o = [...ctrl.options].find((x) => normBox(x.text) === want);
      if (!o) throw new Error(`Box '${boxName}' is not in the Shipping box list`);
      ctrl.value = o.value;
      ctrl.dispatchEvent(new Event("change", { bubbles: true }));
      return clean(o.text);
    }
    const OPT = ['//*[@role="option"]', '//*[contains(@id,"-option-")]',
      '//*[contains(@class,"option") or contains(@class,"Option")][not(*[contains(@class,"option")])]'];
    const shownText = () => clean(ctrl.textContent || ctrl.value || "");
    const stuck = (shown) => { const s = normBox(shown); return !shown || s === want || (s.includes(want) && !s.replace(want, "").includes("insert")); };
    const pick = async (o, txt) => {
      click(o);
      let shown = "";
      const end = Date.now() + 2000;
      while (Date.now() < end) { await sleep(100); shown = shownText(); if (normBox(shown) === want) break; }
      if (!stuck(shown)) throw new Error(`Box click did not stick: dropdown shows '${shown}'`);
      return txt;
    };
    const options = () => OPT.flatMap((xp) => xAll(xp)).filter(vis);
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt === 0) click(ctrl); else await trustedClick(ctrl);
      const end = Date.now() + 3000;
      while (Date.now() < end && !options().length) await sleep(100);
      const opts = options();
      for (const o of opts) {
        const txt = clean(o.textContent);
        if (txt && normBox(txt) === want) return pick(o, txt);
      }
      if (opts.length) break;
    }
    // type the box name into the dropdown's input, then pick it
    const inp = ctrl.tagName === "INPUT" ? ctrl : ctrl.querySelector("input");
    if (inp) {
      setValue(inp, boxName);
      await sleep(800);
      for (const o of options()) {
        const txt = clean(o.textContent);
        if (normBox(txt) === want) return pick(o, txt);
      }
    }
    escape();
    throw new Error(`Box '${boxName}' is not in the Shipping box list (${options().length} options seen)`);
  }

  // ── packing (KIT component items first) ──────────────────────────────────────
  const ITEM_STEPS = ["click", "name", "js", "trusted"];
  const KIT_STEPS = ["expand", "click", "name", "js", "row", "menu", "dblclick", "trusted"];

  async function tryStep(row, step) {
    const el = row.el, li = row.click || row.el;
    if (step === "click") { click(li); return true; }
    if (step === "name") {
      const t = row.name ? [...el.querySelectorAll("*")].find((e) => clean(e.textContent) === row.name && e.childElementCount === 0) : null;
      click(t || li);
      return true;
    }
    if (step === "js") { li.click(); return true; }
    if (step === "row") { const td = el.querySelector(":scope > td"); click(td || el); return true; }
    if (step === "expand") { const c = expandControl(row); if (!c || c.expanded === true) return false; click(c.el); return true; }   // never close an open KIT
    if (step === "menu") {
      const btn = el.querySelector('[data-ui="Table-RowActions"] button');
      if (!btn) return false;
      click(btn);
      await sleep(500);
      const opt = await find(['//*[(@role="menuitem" or @role="option" or self::button or self::li or self::a) and string-length(normalize-space(.))<40' +
        ' and (contains(translate(normalize-space(.),"PACKDTOGE","packdtoge"),"pack") or contains(translate(normalize-space(.),"ADTOPCKGE","adtopckge"),"add to"))]'], 2000);
      if (!opt) { escape(); return false; }
      log(`kit menu: clicking '${clean(opt.textContent)}'`);
      click(opt);
      return true;
    }
    if (step === "dblclick") { click(li, true); return true; }
    if (step === "trusted") return trustedClick(li);
    return false;
  }

  async function packItems() {
    const first = leftItems();
    const cap = unitsLeft(first) * 4 + 30;
    const attempts = new Map(), stuck = new Set();
    const packedUnits = new Map();      // rid -> units that went into the package
    const kitOf = new Map();            // component rid -> kit rid
    for (const [k, info] of kitInfo) for (const c of info.components) kitOf.set(c, k);
    let clicks = 0;

    const reopened = new Set();         // KITs opened again because their items were hidden
    for (;;) {
      check();
      const left = leftItems();
      if (!left.length) break;
      // component rows found by layout too (the kit may have been opened by ShipHero itself)
      for (const [k, list] of childrenByLayout(left)) {
        if (!kitInfo.has(k)) kitInfo.set(k, { components: new Set(), opened: false });
        for (const c of list) { kitInfo.get(k).components.add(c); kitOf.set(c, k); }
      }
      const free = (r) => !stuck.has(rid(r));
      // A KIT row is NEVER clicked: its items (the rows below it) are. Only a KIT with no item
      // found below it at all is packed as a row (last resort).
      const kitHasItems = (r) => ((kitInfo.get(rid(r)) || {}).components || new Set()).size > 0;
      const cand = [
        ...left.filter((r) => !r.kit && kitOf.has(rid(r)) && free(r)),   // 1. items below a KIT
        ...left.filter((r) => !r.kit && !kitOf.has(rid(r)) && free(r)),  // 2. normal items
        ...left.filter((r) => r.kit && !kitHasItems(r) && free(r)),      // 3. a KIT without items found
      ];
      if (!cand.length) {
        // only KIT rows left: if a KIT hid its remaining items, open it once more
        const hidden = left.find((r) => r.kit && kitHasItems(r) && !reopened.has(rid(r)) &&
          [...kitInfo.get(rid(r)).components].some((c) => !packedUnits.get(c)));
        if (hidden) {
          reopened.add(rid(hidden));
          const t = await toggleKit(rid(hidden));
          if (t && t.appeared.length) {
            t.appeared.forEach((r) => { kitInfo.get(rid(hidden)).components.add(rid(r)); kitOf.set(rid(r), rid(hidden)); });
            log(`KIT ${label(hidden)}: opened again, ${t.appeared.length} item(s) to click`);
          } else if (t && t.gone.length) {
            await toggleKit(rid(hidden));                // it was open after all: open it again
          }
          continue;
        }
        if (left.some((r) => !r.kit)) {
          throw new Error(`Item(s) not added to the package after clicking: ${left.filter((r) => !r.kit).map(label).join(", ")}`);
        }
        break;                          // every item below the KIT(s) is packed - the KIT row stays
      }
      if (clicks >= cap) {
        throw new Error(`Item(s) not added to the package after clicking: ${left.map(label).join(", ")}`);
      }
      const row = cand[0];
      const id = rid(row);
      let steps = row.kit ? KIT_STEPS : ITEM_STEPS;
      if (row.kit && (kitInfo.get(id) || {}).opened) steps = steps.filter((s) => s !== "expand");   // do not close it again
      const i = attempts.get(id) || 0;
      if (i >= steps.length) { stuck.add(id); continue; }
      const before = unitsLeft(left), beforeN = left.length;
      const beforeKeys = new Set(left.map(rid));
      let tried;
      try { tried = await tryStep(row, steps[i]); } catch (e) { tried = true; }
      if (!tried) { attempts.set(id, i + 1); continue; }
      clicks++;
      log(`${steps[i]} on ${label(row)}${kitOf.has(id) ? ` (item of KIT ${kitOf.get(id).split("|")[0]})` : ""} (${clicks})`);
      let moved = false;
      const end = Date.now() + 2500;
      while (Date.now() < end) {
        await sleep(150);
        const now = leftItems();
        if (unitsLeft(now) < before || now.length < beforeN) { moved = true; break; }
        if (now.length > beforeN) {                 // a KIT opened its component items: pack those next
          if (row.kit) {
            const info = kitInfo.get(id) || { components: new Set(), opened: false };
            now.filter((r) => !beforeKeys.has(rid(r)) && !r.kit).forEach((r) => { info.components.add(rid(r)); kitOf.set(rid(r), id); });
            info.opened = true;
            kitInfo.set(id, info);
            log(`KIT ${label(row)}: opened, ${info.components.size} component item(s) to click`);
          }
          break;
        }
      }
      if (moved) packedUnits.set(id, (packedUnits.get(id) || 0) + 1);
      attempts.set(id, moved || (row.kit && (kitInfo.get(id) || {}).opened && steps[i] === "expand") ? 0 : i + 1);
    }

    // report: which component items were clicked for every KIT
    const kitReport = [];
    for (const [k, info] of kitInfo) {
      const comps = [...info.components];
      const name = k.split("|")[0] || k.split("|")[1];
      if (!comps.length) kitReport.push(`KIT ${name}: no item found below it, packed the KIT row`);
      else kitReport.push(`KIT ${name}: clicked ${comps.map((c) => `${c.split("|")[0] || c.split("|")[1]} x${packedUnits.get(c) || 0}`).join(", ")}`);
      const missed = comps.filter((c) => !packedUnits.get(c));
      if (missed.length) log(`KIT ${name}: component(s) ${missed.map((c) => c.split("|")[0]).join(", ")} left the list without a click of their own`);
    }
    kitReport.forEach((t) => log(t));
    return { clicks, kitReport };
  }

  // ── print + complete ─────────────────────────────────────────────────────────
  async function printAndComplete() {
    const btn = await find(['//button[contains(normalize-space(.),"Print invoice & labels")]',
      '//button[contains(normalize-space(.),"Print invoice")]'], 15000, true);
    if (!btn) throw new Error("'Print invoice & labels' button not found / not enabled");
    await send({ cmd: "noPrint" });
    await stage("print_clicked");
    click(btn);
    log("clicked Print invoice & labels");
    let complete = null;
    const end = Date.now() + 90000;
    while (Date.now() < end && !complete) {
      check();
      complete = await find(['//button[contains(normalize-space(.),"Complete order")]',
        '//*[@role="button" and contains(normalize-space(.),"Complete order")]'], 300, true);
      if (complete) break;
      const err = xAll('//*[contains(@class,"error") or contains(@class,"Error") or @role="alert"][string-length(normalize-space(.))>3]')
        .find((e) => vis(e) && clean(e.innerText));
      const txt = err ? clean(err.innerText) : "";
      if (txt && /label/i.test(txt)) throw new Error(`ShipHero: ${txt.slice(0, 150)}`);
    }
    if (!complete) throw new Error("'Complete order' did not appear after Print invoice & labels (90 s)");
    await stage("complete_clicked");
    click(complete);
    log("clicked Complete order");
    let confirmed = false;
    const end2 = Date.now() + 20000;
    while (Date.now() < end2) {
      check();
      if (!confirmed) {
        const ok = xAll('//*[@role="dialog"]//button[contains(.,"Complete") or contains(.,"Confirm") or contains(.,"Yes")]')
          .find((b) => vis(b) && !b.disabled);
        if (ok) { click(ok); confirmed = true; await sleep(200); continue; }
      }
      if (!xVis('//button[contains(normalize-space(.),"Complete order")]')) return;
      await sleep(200);
    }
    throw new Error("Clicked Complete order, but the button is still there - check this order in ShipHero");
  }

  async function pack({ box, dryRun }) {
    const chosen = await selectBox(box);
    log(`box '${chosen}'`);
    await stage("box_selected");
    if (!kitInfo.size) await revealKitComponents(leftItems());
    const res = await packItems();
    await stage("packed");
    if (!dryRun) await printAndComplete();
    return { chosen, clicks: res.clicks, kitReport: res.kitReport };
  }

  // ── messages from the dashboard ──────────────────────────────────────────────
  const HANDLERS = { search, prepare, pack };
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (!msg || !msg.sob) return false;
    if (msg.cmd === "ping") { reply({ ok: true, url: location.href }); return false; }
    if (msg.cmd === "stop") { stopFlag = true; reply({ ok: true }); return false; }
    const fn = HANDLERS[msg.cmd];
    if (!fn) return false;
    stopFlag = false;
    fn(msg).then((r) => reply({ ok: true, ...(r || {}) }), (e) => reply({ ok: false, error: String((e && e.message) || e) }));
    return true;
  });
})();
