// Single Orders Sheet Bot - dashboard page: the Run / Rules / Settings tabs AND the run itself.
// For every row from "Starting row" to "Ending row" it opens the order in the bot's own ShipHero window,
// lets content.js read + pack it (KIT component items included), completes it and writes
// "completed" / "error: ..." to the Status column of the Google Sheet.
"use strict";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const noZero = (s) => String(s || "").replace(/^0+/, "") || String(s || "");
const normOrder = (v) => { let s = String(v ?? "").replace(/[\s#]/g, "").trim(); if (/^\d+\.0$/.test(s)) s = s.slice(0, -2); return s; };
const now = () => new Date().toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true });
const errText = (e) => (String((e && e.message) || e || "").trim().split("\n")[0]) || "unknown error";

const SHIP = "https://shipping.shiphero.com";
const SINGLE_URL = `${SHIP}/orders/`;
const RUN_FIELDS = ["tab", "from_row", "to_row", "order_col", "status_col", "id_col", "done_text", "tabs_n"];
const SET_FIELDS = ["spreadsheet_url", "webapp_url", "token"];
const CHECKS = ["skip_completed", "dry_run", "trusted_clicks", "block_downloads"];
const DEFAULT_SETTINGS = {
  webapp_url: "", token: "shipcube",
  spreadsheet_url: "https://docs.google.com/spreadsheets/d/1k1szOnbiRRsmX8Gra8noDXp-DkVxelrzExg72i5LHaQ/edit",
  tab: "DRM_CLUSTERS", from_row: 2, to_row: 20, order_col: "B", status_col: "C", id_col: "A",
  done_text: "completed", tabs_n: 1, skip_completed: true, dry_run: false, trusted_clicks: true, block_downloads: true,
};

const store = {
  get: (k) => chrome.storage.local.get(k),
  set: (o) => chrome.storage.local.set(o),
};

// ── state ─────────────────────────────────────────────────────────────────────
let state = { job: null, rows: [], loaded: null };
const run = { active: false, stopping: false, message: "", started: null, finished: null, error: null,
  log: [], tabId: null, winId: null, job: null, settings: null, sheet: null, workers: [] };
// one worker per bot tab: { n: 1..6, tabId, key, stage }. Tab 1 = run.tabId.
const workerOf = (tabId) => run.workers.find((w) => w.tabId === tabId) || null;
let fallback = { rows: [], source: "" };
let filter = "all";

let saveTimer = null;
function saveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => store.set({ state }), 300);
  render();
}
function addLog(text) {
  const t = new Date().toTimeString().slice(0, 8);
  run.log.push(`${t}  ${text}`);
  if (run.log.length > 400) run.log = run.log.slice(-400);
  render();
}
const rowOf = (n) => state.rows.find((r) => r.row === n);
function setRow(n, kw) { const r = rowOf(n); if (r) { Object.assign(r, kw, { updated: now() }); saveState(); } }

// ── settings ──────────────────────────────────────────────────────────────────
function collectSettings() {
  const s = {};
  [...RUN_FIELDS, ...SET_FIELDS].forEach((k) => { s[k] = $(k).value.trim(); });
  CHECKS.forEach((k) => { s[k] = $(k).checked; });
  return s;
}
async function loadSettings() {
  const { settings } = await store.get("settings");
  const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  [...RUN_FIELDS, ...SET_FIELDS].forEach((k) => { $(k).value = s[k] ?? ""; });
  CHECKS.forEach((k) => { $(k).checked = !!s[k]; });
  updateTotalRows();
}

// Total rows = Ending row - Starting row + 1 (updates while you type)
function updateTotalRows() {
  const fr = parseInt($("from_row").value, 10), to = parseInt($("to_row").value, 10);
  const box = $("total_rows");
  if (!Number.isFinite(fr) || !Number.isFinite(to)) { box.value = ""; box.classList.remove("bad"); return; }
  if (fr < 1 || to < fr) { box.value = "Ending row is smaller"; box.classList.add("bad"); return; }
  box.value = String(to - fr + 1);
  box.classList.toggle("bad", to - fr > 5000);
  if (to - fr > 5000) box.value += " (max 5001)";
}
["from_row", "to_row"].forEach((id) => $(id).addEventListener("input", updateTotalRows));
const saveSettings = (s) => store.set({ settings: s });

function msg(el, text, kind) { el.textContent = text || ""; el.className = "msg" + (kind ? " " + kind : ""); }
const sheetOf = (s) => new SheetClient(s.webapp_url, s.token, s.spreadsheet_url);

$("saveSettings").onclick = async () => {
  try { await saveSettings(collectSettings()); msg($("setMsg"), "Saved", "good"); } catch (e) { msg($("setMsg"), errText(e), "err"); }
};
$("testConn").onclick = async () => {
  msg($("setMsg"), "Testing…");
  try {
    const s = collectSettings();
    await saveSettings(s);
    const r = await sheetOf(s).tabs();
    msg($("setMsg"), `Connected ✓  script v${r.version} · "${r.file}" · ${(r.tabs || []).length} sub sheets`, "good");
    $("tabList").innerHTML = (r.tabs || []).map((t) => `<option value="${esc(t.name || t)}">`).join("");
  } catch (e) { msg($("setMsg"), errText(e), "err"); }
};

// ── tabs of the page ─────────────────────────────────────────────────────────
document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === b));
  document.querySelectorAll(".pane").forEach((p) => p.classList.toggle("active", p.id === "tab-" + b.dataset.tab));
  try { localStorage.setItem("sob_tab", b.dataset.tab); } catch (e) { /* ignore */ }
}));
try { const t = localStorage.getItem("sob_tab"); if (t) document.querySelector(`.tab[data-tab="${t}"]`)?.click(); } catch (e) { /* ignore */ }

// ── job / rows from the sheet ────────────────────────────────────────────────
function jobFrom(s) {
  const fr = parseInt(s.from_row, 10), to = parseInt(s.to_row, 10);
  if (!Number.isFinite(fr) || !Number.isFinite(to)) throw new Error("Starting row and Ending row must be numbers");
  if (fr < 1 || to < fr) throw new Error("Starting row must be 1 or more and Ending row must not be smaller");
  if (to - fr > 5000) throw new Error("At most 5000 rows at once");
  const tab = String(s.tab || "").trim(), oc = String(s.order_col || "").trim(), sc = String(s.status_col || "").trim();
  if (!tab || !oc || !sc) throw new Error("Sub sheet name, Order number column and Status column are needed");
  return { tab, from_row: fr, to_row: to, order_col: oc, status_col: sc, id_col: String(s.id_col || "").trim(),
    done_text: String(s.done_text || "completed").trim(), skip_completed: !!s.skip_completed, dry_run: !!s.dry_run };
}

async function loadRows(job, sheet) {
  const data = await sheet.read(job.tab, job.from_row, job.to_row, job.order_col, job.status_col, job.id_col);
  const done = job.done_text.toLowerCase();
  const rows = [];
  for (const it of data.items || []) {
    const num = normOrder(it.order);
    const st = String(it.status || "");
    const rec = { row: parseInt(it.row, 10), order: num ? "#" + num : "", key: num, id: it.id || "", sheet_status: st,
      state: "pending", message: "", box: "", items: "", rule: "", updated: "" };
    if (!num && !rec.id) continue;
    if (it.sci) {
      rec.message = "Order number lost its digits in the sheet (5.78E+17) - format the column as Plain text";
      if (!rec.id) rec.state = "error";
    }
    if (job.skip_completed && st.trim().toLowerCase() === done) Object.assign(rec, { state: "skipped", message: `Already '${st}' in the sheet` });
    rows.push(rec);
  }
  const cols = data.cols || {};
  state = { job: { ...job, cols, sheet: data.sheet, file: data.file }, rows, loaded: now() };
  saveState();
  addLog(`Read ${rows.length} order row(s) from '${data.sheet}' rows ${job.from_row}-${job.to_row} (order col ${cols.order || job.order_col}, status col ${cols.status || job.status_col})`);
}

// ── run controls ─────────────────────────────────────────────────────────────
async function start(mode, wanted) {
  if (run.active) throw new Error("The bot is already running.");
  if (typeof lab !== "undefined" && lab.active) throw new Error("Labels & packing slips are downloading - stop that first (Labels tab).");
  const s = collectSettings();
  await saveSettings(s);
  const job = jobFrom(s);
  const sheet = sheetOf(s);
  let todo;
  if (mode === "all") {
    run.log = [];
    await loadRows(job, sheet);
    todo = state.rows.filter((r) => r.state === "pending").map((r) => r.row);
  } else {
    if (!state.job || !state.rows.length) throw new Error("Nothing loaded yet - click Start first.");
    if (!["tab", "order_col", "status_col"].every((k) => state.job[k] === job[k])) {
      throw new Error("Retry works on the last loaded rows - the sub sheet / columns changed. Click Start.");
    }
    todo = mode === "errors"
      ? state.rows.filter((r) => !["completed", "skipped"].includes(r.state)).map((r) => r.row)
      : state.rows.filter((r) => wanted.includes(r.row)).map((r) => r.row);
    Object.assign(state.job, { dry_run: job.dry_run, done_text: job.done_text });
    run.log = [];
  }
  if (!todo.length) throw new Error("Nothing to process in these rows" + (mode === "errors" ? " (no errors to retry)" : ""));
  todo.forEach((n) => setRow(n, { state: "queued", message: "Waiting" }));
  Object.assign(run, { active: true, stopping: false, error: null, started: now(), finished: null,
    job: { ...state.job }, settings: s, sheet });
  addLog(`${mode !== "all" ? "Retry" : "Run"}: ${todo.length} order(s) - sub sheet '${job.tab}'` +
    (job.dry_run ? " - DRY RUN (nothing completed / written)" : ""));
  runLoop(todo);
  return todo.length;
}

async function control(fn, label) {
  msg($("runMsg"), label + "…");
  try { const r = await fn(); msg($("runMsg"), r || "OK", "good"); } catch (e) { msg($("runMsg"), errText(e), "err"); }
  render();
}
$("btnStart").onclick = () => {
  const s = collectSettings();
  if (!s.dry_run && !confirm(`Process rows ${s.from_row}-${s.to_row} of "${s.tab}" and COMPLETE the orders in ShipHero?`)) return;
  control(async () => `${await start("all")} order(s) queued`, "Reading the sheet");
};
$("btnRetry").onclick = () => control(async () => `${await start("errors")} order(s) queued`, "Retrying errors");
$("btnStop").onclick = () => control(async () => { stop("Stopped by you"); return "Stopping"; }, "Stopping");
$("btnLoad").onclick = () => control(async () => {
  if (run.active) throw new Error("The bot is running - stop it first.");
  const s = collectSettings(); await saveSettings(s);
  run.log = [];
  await loadRows(jobFrom(s), sheetOf(s));
  return `${state.rows.length} row(s) loaded`;
}, "Reading the sheet");
$("btnClear").onclick = () => {
  if (!confirm("Clear the table? (The Google Sheet is not changed.)")) return;
  control(async () => {
    if (run.active) throw new Error("Stop the bot first.");
    state = { job: null, rows: [], loaded: null };
    run.log = []; run.finished = run.error = null;
    saveState();
    return "Cleared";
  }, "Clearing");
};
document.querySelectorAll(".filter[data-f]").forEach((b) => b.addEventListener("click", () => {
  filter = b.dataset.f;
  document.querySelectorAll(".filter[data-f]").forEach((x) => x.classList.toggle("active", x === b));
  render();
}));
$("rows").addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-retry]");
  if (b) control(async () => `${await start("rows", [Number(b.dataset.retry)])} order(s) queued`, `Retrying row ${b.dataset.retry}`);
});
window.addEventListener("beforeunload", (e) => { if (run.active) { e.preventDefault(); e.returnValue = ""; } });

function stop(why) {
  if (!run.active) return;
  run.stopping = true;
  for (const w of run.workers) if (w.tabId) chrome.tabs.sendMessage(w.tabId, { sob: true, cmd: "stop" }).catch(() => {});
  state.rows.forEach((r) => { if (["queued", "running"].includes(r.state)) Object.assign(r, { state: "pending", message: why }); });
  saveState();
  addLog(`Stop: ${why}`);
}

// ── the bot's ShipHero window ────────────────────────────────────────────────
async function waitComplete(tabId, timeout = 40000) {
  await sleep(400);
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) throw new Error("The bot's ShipHero window was closed");
    if (t.status === "complete") return t;
    await sleep(200);
  }
  throw new Error("ShipHero page did not finish loading (40 s)");
}
const isLogin = (url) => !String(url || "").startsWith(SHIP) || /\/(login|auth)/i.test(String(url || ""));

async function waitLogin(tabId = run.tabId) {
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (!t || !isLogin(t.url || t.pendingUrl)) return;
  addLog("ShipHero asks for a login: log in in the bot window (waiting up to 5 minutes)");
  run.message = "Waiting for you to log in to ShipHero in the bot window";
  chrome.windows.update(run.winId, { focused: true }).catch(() => {});
  chrome.tabs.update(tabId, { active: true }).catch(() => {});
  const end = Date.now() + 5 * 60000;
  while (Date.now() < end) {
    if (run.stopping) throw new Error("Stopped by you");
    const x = await chrome.tabs.get(tabId).catch(() => null);
    if (!x) throw new Error("The bot's ShipHero window was closed");
    if (!isLogin(x.url) && x.status === "complete") { addLog("Logged in"); return; }
    await sleep(1000);
  }
  throw new Error("Not logged in to ShipHero (waited 5 minutes)");
}

// the bot window with tab 1, then tabs 2..n in the same window (one per worker)
async function openWorkWindow(n = 1) {
  if (!run.tabId || !(await chrome.tabs.get(run.tabId).catch(() => null))) {
    const w = await chrome.windows.create({ url: SINGLE_URL, focused: true, type: "normal", state: "maximized" });
    run.winId = w.id;
    run.tabId = w.tabs[0].id;
    await waitComplete(run.tabId, 60000);
    await waitLogin();
    addLog("ShipHero window ready on Single Orders");
  }
  run.workers = [{ n: 1, tabId: run.tabId, key: "", stage: "" }];
  for (let i = 2; i <= n; i++) {
    const t = await chrome.tabs.create({ windowId: run.winId, url: SINGLE_URL, active: false });
    run.workers.push({ n: i, tabId: t.id, key: "", stage: "" });
  }
  if (n > 1) {
    await Promise.all(run.workers.slice(1).map((w) => waitComplete(w.tabId, 60000).catch(() => {})));
    addLog(`${n} tabs open in the bot window: tab 1 does order 1, tab 2 order 2 … tab ${n} order ${n}, then tab 1 order ${n + 1} and so on`);
  }
}
// a worker's tab was closed: open a new one for it in the bot window (or a new bot window)
async function reopenWorker(w) {
  const win = run.winId && (await chrome.windows.get(run.winId).catch(() => null));
  if (!win) {
    const nw = await chrome.windows.create({ url: SINGLE_URL, focused: true, type: "normal", state: "maximized" });
    run.winId = nw.id;
    w.tabId = nw.tabs[0].id;
  } else {
    w.tabId = (await chrome.tabs.create({ windowId: run.winId, url: SINGLE_URL, active: false })).id;
  }
  if (w.n === 1) run.tabId = w.tabId;
  await waitComplete(w.tabId, 60000);
  await waitLogin(w.tabId);
  addLog(`tab ${w.n}: opened again`);
}

async function navigate(w, url) {
  await chrome.tabs.update(w.tabId, { url });
  const t = await waitComplete(w.tabId);
  if (isLogin(t.url)) { await waitLogin(w.tabId); await chrome.tabs.update(w.tabId, { url }); await waitComplete(w.tabId); }
  await noPrint(w.tabId);
}

async function noPrint(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, world: "MAIN",
      func: () => { window.print = function () {}; } });
  } catch (e) { /* page not ready - injected again before Print */ }
}

const PAGE_GONE = /message (port|channel) closed|page.*(closed|navigat)|frame.*removed|No tab with id/i;
const NO_RECEIVER = /Receiving end does not exist|Could not establish connection/i;

// sends one step to content.js on the bot's tab and waits for its answer
async function ask(w, cmd, data = {}, timeout = 60000, retryGone = false) {
  const message = { sob: true, cmd, ...data };
  const end = Date.now() + 20000;
  let injected = false;
  for (;;) {
    if (run.stopping) throw new Error("Stopped by you");
    if (!w.tabId) throw new Error("The bot's ShipHero window was closed");
    try {
      let timer;
      const r = await Promise.race([
        chrome.tabs.sendMessage(w.tabId, message),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`ShipHero page did not answer '${cmd}' in ${Math.round(timeout / 1000)} s`)), timeout); }),
      ]).finally(() => clearTimeout(timer));
      if (!r) throw new Error("The message channel closed before a response was received");
      if (!r.ok) throw new Error(r.error || `${cmd} failed`);
      return r;
    } catch (e) {
      const m = errText(e);
      if (NO_RECEIVER.test(m) && Date.now() < end) {
        if (!injected) {
          injected = true;
          await chrome.scripting.executeScript({ target: { tabId: w.tabId }, files: ["content.js"] }).catch(() => {});
        }
        await sleep(500);
        continue;
      }
      if (retryGone && PAGE_GONE.test(m) && Date.now() < end) {
        retryGone = false;
        await waitComplete(w.tabId).catch(() => {});
        continue;
      }
      throw e;
    }
  }
}

// ── one order ────────────────────────────────────────────────────────────────
async function currentRules() {
  const { rules } = await store.get("rules");
  return SOBRules.validateRules(rules || SOBRules.DEFAULT_RULES);
}

async function processOne(rec, w) {
  const num = rec.key, oid = rec.id || "", n = rec.row;
  const want = num ? noZero(num) : "";
  w.key = num || oid;
  w.stage = "";
  let prep = null;
  if (oid) {
    await navigate(w, `${SHIP}/orders/ship/?orderId=${encodeURIComponent(oid)}`);
    prep = await ask(w, "prepare", {}, 80000, true);
    if (prep.login) { await waitLogin(w.tabId); await navigate(w, `${SHIP}/orders/ship/?orderId=${encodeURIComponent(oid)}`); prep = await ask(w, "prepare", {}, 80000, true); }
    if (!prep.shown && !prep.alert) {
      if (!num) return { state: "error", message: `Order Id ${oid} did not open an order` };
      addLog(`row ${n}: Order Id ${oid} did not open - searching ${rec.order}`);
      prep = null;
    } else if (want && prep.shown && noZero(prep.shown) !== want) {
      return { state: "error", message: `Order Id ${oid} opens order #${prep.shown}, the sheet says ${rec.order}` };
    }
  }
  if (!prep) {
    await navigate(w, SINGLE_URL);
    let r = await ask(w, "search", { num }, 45000);
    if (r.login) { await waitLogin(w.tabId); await navigate(w, SINGLE_URL); r = await ask(w, "search", { num }, 45000); }
    if (r.result !== "opened" && r.result !== "clicked") return { state: "error", message: "Not found in Single Orders" };
    await sleep(800);
    await waitComplete(w.tabId).catch(() => {});
    prep = await ask(w, "prepare", {}, 80000, true);
    if (!prep.shown && !prep.alert) return { state: "error", message: "The order did not open from the search" };
    if (want && prep.shown && noZero(prep.shown) !== want) return { state: "error", message: `Search opened order #${prep.shown}, the sheet says ${rec.order}` };
  }
  setRow(n, { message: "Order opened" });
  if (prep.alert) return { state: "error", message: /is locked by another user/i.test(prep.alert) ? prep.alert : `Not ready to ship: ${prep.alert}` };

  const items = prep.items || [];
  const status = prep.status || "";
  const itemTxt = items.map((i) => `${i.qty} x ${i.sku || i.name}${i.kit ? " (KIT)" : ""}${i.component_of ? ` [item of KIT ${i.component_of}]` : ""}`).join(", ");
  addLog(`${tabTag(w)}row ${n} ${rec.order}: status '${status || "-"}', items ${itemTxt}` + (prep.note ? `, note '${prep.note.slice(0, 40)}'` : ""));

  const pick = SOBRules.resolveBox(items, status, await currentRules(), fallback.rows);
  setRow(n, { status, items: itemTxt, box: pick.box, rule: pick.rule, qty: pick.units, message: `Selecting box ${pick.box}` });

  let res;
  try {
    res = await ask(w, "pack", { box: pick.box, dryRun: !!run.job.dry_run }, 300000);
  } catch (e) {
    // the page reloaded after Complete order was clicked: ShipHero took it
    if (PAGE_GONE.test(errText(e)) && w.stage === "complete_clicked") {
      await waitComplete(w.tabId).catch(() => {});
      return { state: "completed", status, items: itemTxt, box: pick.box, rule: pick.rule,
        message: "Printed invoice & labels, order completed (page reloaded after Complete order)" };
    }
    if (PAGE_GONE.test(errText(e)) && w.stage === "print_clicked") {
      throw new Error("The page reloaded after Print invoice & labels - check this order in ShipHero");
    }
    throw e;
  }
  const kit = (res.kitReport || []).join("; ");
  addLog(`${tabTag(w)}row ${n}: box '${res.chosen}' (${pick.rule}), ${res.clicks} click(s)`);
  if (run.job.dry_run) {
    return { state: "dry_run", status, items: itemTxt, box: res.chosen, rule: pick.rule,
      message: "DRY RUN: packed + box selected, NOT completed" + (kit ? ` · ${kit}` : "") };
  }
  return { state: "completed", status, items: itemTxt, box: res.chosen, rule: pick.rule,
    message: "Printed invoice & labels, order completed" + (kit ? ` · ${kit}` : "") };
}

// ── the run ──────────────────────────────────────────────────────────────────
function sheetValue(res) {
  if (res.state === "completed") return { value: run.job.done_text, red: false };
  return { value: ("error: " + (res.message || "unknown")).slice(0, 300), red: true };
}
async function writeSheet(writes) {
  try {
    const out = await run.sheet.write(run.job.tab, run.job.order_col, run.job.status_col, writes);
    if ((out.missing || []).length) addLog(`Sheet: order(s) not found in the order column any more: ${out.missing.join(", ")}`);
    if ((out.moved || []).length) addLog(`Sheet: rows moved, written at ${out.moved.join(", ")}`);
    writes.forEach((w) => setRow(w.row, { sheet_status: w.value, sheet_error: "" }));
    return true;
  } catch (e) {
    addLog(`Sheet write failed: ${errText(e)}`);
    writes.forEach((w) => setRow(w.row, { sheet_error: `Not written to the sheet: ${errText(e)}` }));
    return false;
  }
}

const tabTag = (w) => (run.workers.length > 1 ? `tab ${w.n} · ` : "");
let sheetChain = Promise.resolve();                    // sheet writes go one after the other (several tabs finish at once)
const writeSheetQueued = (writes) => (sheetChain = sheetChain.then(() => writeSheet(writes)));

async function runLoop(todo) {
  const pendingWrites = [];
  try {
    const nTabs = Math.min(6, Math.max(1, parseInt(run.settings.tabs_n, 10) || 1), todo.length);
    run.message = nTabs > 1 ? `Opening the ShipHero window with ${nTabs} tabs` : "Opening the ShipHero window";
    render();
    await openWorkWindow(nTabs);
    // Fixed order -> tab: tab 1 takes order 1, tab 2 order 2 … tab N order N, then tab 1 order N+1, tab 2 order N+2, …
    let done = 0;
    await Promise.all(run.workers.map(async (w, wi) => {
      await sleep(wi * 400);                                       // the tabs start one after the other
      for (let i = wi; i < todo.length; i += nTabs) {
        if (run.stopping) break;
        const n = todo[i], rec = rowOf(n);
        if (!rec) continue;
        run.message = nTabs > 1 ? `${nTabs} tabs at once · ${done} of ${todo.length} done`
          : `Order ${i + 1} of ${todo.length}: ${rec.order || rec.id} (row ${n})`;
        setRow(n, { state: "running", message: nTabs > 1 ? `Opening the order (tab ${w.n})` : "Opening the order", tab: nTabs > 1 ? w.n : "" });
        const t0 = Date.now();
        let res;
        try {
          if (!w.tabId) await reopenWorker(w);
          res = await processOne(rec, w);
        } catch (e) {
          if (run.stopping) break;
          res = { state: "error", message: errText(e) };
          if (/window was closed|tab was closed|No tab with id/i.test(res.message)) {
            w.tabId = null;
            try { await reopenWorker(w); } catch (x) { addLog(`${tabTag(w)}could not open the tab again: ${errText(x)}`); }
          }
        }
        done++;
        setRow(n, res);
        addLog(`${tabTag(w)}row ${n} ${rec.order}: ${res.state.toUpperCase()} - ${res.message} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
        if (!run.job.dry_run) {
          const wr = { ...sheetValue(res), row: n, order: rec.order || rec.id };
          if (!(await writeSheetQueued([wr]))) pendingWrites.push(wr);
        }
      }
    }));
  } catch (e) {
    if (!run.stopping) { run.error = errText(e); addLog(`Stopped with an error: ${run.error}`); }
  } finally {
    await sheetChain.catch(() => {});
    if (pendingWrites.length) {
      addLog(`Writing ${pendingWrites.length} status(es) that failed before`);
      if (!(await writeSheet(pendingWrites))) run.error = (run.error || "") + " Some statuses could not be written to the sheet - see the log.";
    }
    await detachDebugger();
    for (const w of run.workers.slice(1)) if (w.tabId) await chrome.tabs.remove(w.tabId).catch(() => {});   // extra tabs closed, tab 1 stays
    run.workers = run.workers.slice(0, 1);
    state.rows.forEach((r) => { if (["queued", "running"].includes(r.state)) Object.assign(r, { state: "pending", message: "Not finished" }); });
    Object.assign(run, { active: false, stopping: false, message: "", finished: now() });
    saveState();
    addLog("Finished");
  }
}

// ── help for content.js: real clicks, print blocking, logs ───────────────────
const attached = new Set();
chrome.debugger.onDetach.addListener((src) => attached.delete(src.tabId));
async function debuggerOn(tabId) {
  if (attached.has(tabId)) return true;
  try { await chrome.debugger.attach({ tabId }, "1.3"); attached.add(tabId); return true; } catch (e) {
    addLog(`Real clicks not possible: ${errText(e)}`);
    return false;
  }
}
async function detachDebugger() {
  for (const tabId of [...attached]) { await chrome.debugger.detach({ tabId }).catch(() => {}); attached.delete(tabId); }
}
async function trustedClick(tabId, x, y, double) {
  if (!run.settings?.trusted_clicks || !(await debuggerOn(tabId))) return false;
  const S = (p) => chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", p);
  await S({ type: "mouseMoved", x, y });
  for (let c = 1; c <= (double ? 2 : 1); c++) {
    await S({ type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: c });
    await S({ type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: c });
  }
  return true;
}
async function trustedKey(tabId, key) {
  if (!run.settings?.trusted_clicks || !(await debuggerOn(tabId))) return false;
  const codes = { Enter: 13, Escape: 27 };
  const S = (p) => chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", p);
  const k = { key, code: key, windowsVirtualKeyCode: codes[key], nativeVirtualKeyCode: codes[key] };
  await S({ type: "rawKeyDown", ...k });
  if (key === "Enter") await S({ type: "char", text: "\r", ...k });
  await S({ type: "keyUp", ...k });
  return true;
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  const w = m && sender.tab && run.active ? workerOf(sender.tab.id) : null;
  if (!w) return false;
  const tabId = sender.tab.id;
  if (m.cmd === "log") { addLog(`${tabTag(w)}${w.key}: ${m.text}`); return false; }
  if (m.cmd === "stage") { w.stage = m.stage; reply({ ok: true }); return false; }
  const job = m.cmd === "trustedClick" ? trustedClick(tabId, m.x, m.y, m.double)
    : m.cmd === "trustedKey" ? trustedKey(tabId, m.key)
    : m.cmd === "noPrint" ? noPrint(tabId).then(() => true) : null;
  if (!job) return false;
  job.then((ok) => reply({ ok: !!ok }), (e) => reply({ ok: false, error: errText(e) }));
  return true;
});

// label / print tabs and downloads ShipHero starts while the bot runs
chrome.tabs.onCreated.addListener((t) => {
  if (run.active && run.settings?.block_downloads && t.openerTabId && workerOf(t.openerTabId)) {
    setTimeout(() => chrome.tabs.remove(t.id).catch(() => {}), 1500);
  }
});
chrome.downloads.onCreated.addListener((d) => {
  if (run.active && run.settings?.block_downloads && /shiphero\.com/i.test(`${d.referrer || ""} ${d.url || ""}`)) {
    chrome.downloads.cancel(d.id).catch(() => {});
  }
});
// one bot tab closed: its worker opens a new tab for its next order. The whole bot window closed: stop.
chrome.tabs.onRemoved.addListener((tabId, info) => {
  const w = workerOf(tabId);
  if (!w && tabId !== run.tabId) return;
  if (w) w.tabId = null;
  if (tabId === run.tabId) run.tabId = null;
  if (!run.active || run.stopping) return;
  if ((info && info.isWindowClosing) || run.workers.every((x) => !x.tabId)) stop("The bot's ShipHero window was closed");
  else if (w) addLog(`tab ${w.n} was closed - it is opened again for its next order`);
});

// ── table / cards ────────────────────────────────────────────────────────────
const rowsIn = (f) => state.rows.filter((r) => f === "all" ||
  (f === "pending" ? !["completed", "error", "skipped"].includes(r.state) : r.state === f));
const shownRows = () => rowsIn(filter);

// "⧉ Copy" in the table header copies the rows the table shows (All / Errors / Completed / Pending) as
// "Order number <tab> Box <tab> Total qty" - pastes straight into Google Sheets / Excel columns.
const SECTION = { all: "", error: "error ", completed: "completed ", pending: "pending " };
$("copyRows").onclick = async () => {
  const b = $("copyRows");
  const rows = shownRows();
  if (!rows.length) return;
  const text = ["Order number\tBox\tTotal qty",
    ...rows.map((r) => [r.order || r.id, r.box || "", r.qty ?? ""].join("\t"))].join("\n");
  try { await navigator.clipboard.writeText(text); } catch (e) {
    const ta = Object.assign(document.createElement("textarea"), { value: text });
    document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove();
  }
  b.textContent = `✓ ${rows.length} copied`;
  b.classList.add("done");
  setTimeout(() => { b.textContent = "⧉ Copy"; b.classList.remove("done"); }, 1800);
};

// "✕ Clear" in the table header: same as the Clear table button (asks first, Google Sheet not changed)
$("clearRows").onclick = () => $("btnClear").click();

const STATE_LABEL = { completed: "Completed", error: "Error", running: "Running", queued: "Queued", pending: "Pending", skipped: "Skipped", dry_run: "Dry run OK" };
let renderQueued = false;
function render() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; draw(); });
}
function draw() {
  const rows = state.rows;
  const c = { total: rows.length, completed: 0, error: 0, skipped: 0, pending: 0, dry_run: 0 };
  rows.forEach((r) => { if (r.state in c && r.state !== "pending") c[r.state]++; else c.pending++; });
  $("cTotal").textContent = c.total; $("cDone").textContent = c.completed; $("cErr").textContent = c.error;
  $("cPend").textContent = c.pending; $("cSkip").textContent = c.skipped; $("cDry").textContent = c.dry_run;
  $("cardDry").hidden = !c.dry_run;
  const work = c.total - c.skipped;
  $("bar").style.width = work ? `${Math.round(((c.completed + c.error + c.dry_run) / work) * 100)}%` : "0";
  const busy = run.active;
  $("btnStart").disabled = $("btnRetry").disabled = $("btnLoad").disabled = $("btnClear").disabled = busy;
  $("btnStop").disabled = !busy || run.stopping;
  $("btnRetry").textContent = `↻ Retry errors${c.error ? ` (${c.error})` : ""}`;
  let st = "";
  if (run.stopping) st = "Stopping…";
  else if (busy) st = run.message || "Running…";
  else if (run.error) st = "Stopped with an error: " + run.error;
  else if (run.finished) st = `Finished ${run.finished}`;
  $("status").textContent = st;
  $("status").className = "status" + (run.error && !busy ? " err" : "");
  const j = state.job;
  $("loaded").textContent = j ? `"${j.sheet || j.tab}" rows ${j.from_row}-${j.to_row} · order col ${j.cols?.order || j.order_col} · status col ${j.cols?.status || j.status_col}${state.loaded ? " · loaded " + state.loaded : ""}${j.dry_run ? " · DRY RUN" : ""}` : "";

  const shown = shownRows();
  $("copyRows").disabled = !shown.length;
  $("clearRows").disabled = busy || !rows.length;
  $("clearRows").title = busy ? "Stop the bot first, then clear the table"
    : rows.length ? `Clear all ${rows.length} row(s) from the table (the Google Sheet is not changed)` : "The table is empty";
  $("copyRows").title = shown.length ? `Copy these ${shown.length} ${SECTION[filter]}row(s): order number, box, total qty` : "No rows to copy";
  $("rows").innerHTML = !shown.length
    ? `<tr><td colspan="4" class="empty">${rows.length ? "No rows in this filter." : "No rows yet. Fill the fields and click Start (or Load rows)."}</td></tr>`
    : shown.map((r) => {
      const tip = [`Row ${r.row}`, r.items, r.message, r.rule ? "Rule: " + r.rule : "", r.sheet_error].filter(Boolean).join("\n");
      const note = r.state === "error" ? r.message : (r.sheet_error || "");
      return `
    <tr class="${esc(r.state)}" title="${esc(tip)}">
      <td class="mono">${esc(r.order || r.id)}${r.tab ? `<div class="tabnote">tab ${r.tab}</div>` : ""}${note ?`<div class="rownote">${esc(note)}</div>` : ""}</td>
      <td>${esc(r.box)}</td>
      <td class="num">${r.qty ?? ""}</td>
      <td class="st"><span class="pill ${esc(r.state)}">${STATE_LABEL[r.state] || esc(r.state)}</span>${busy || r.state === "running" ? "" : `<button class="retry" data-retry="${r.row}" title="Process row ${r.row} again">↻</button>`}</td>
    </tr>`;
    }).join("");
  const log = $("log");
  const atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 10;
  log.textContent = run.log.slice(-200).join("\n");
  if (atBottom) log.scrollTop = log.scrollHeight;
}

// ── rules editor ─────────────────────────────────────────────────────────────
const opt = (v, cur, label) => `<option value="${v}"${v === cur ? " selected" : ""}>${label}</option>`;
function unitRow(u = {}) {
  return `<tr><td><input type="number" min="1" data-k="min" value="${esc(u.min ?? "")}"></td>
    <td><input type="number" min="1" data-k="max" value="${esc(u.max ?? "")}" placeholder="no limit"></td>
    <td><input data-k="box" value="${esc(u.box ?? "")}" placeholder="6 x 4 x 3"></td>
    <td><input data-k="note" value="${esc(u.note ?? "")}"></td>
    <td class="x"><button title="Delete">✕</button></td></tr>`;
}
function prodRow(p = {}) {
  return `<tr><td class="on"><input type="checkbox" data-k="enabled" ${p.enabled === false ? "" : "checked"}></td>
    <td><select data-k="match">${opt("sku", p.match || "sku", "SKU")}${opt("name", p.match, "Name (exact)")}${opt("name_contains", p.match, "Name contains")}</select></td>
    <td><input data-k="value" value="${esc(p.value ?? "")}"></td>
    <td><input data-k="qty" value="${esc(p.qty ?? "*")}" style="width:90px"></td>
    <td><select data-k="scope">${opt("only", p.scope || "only", "Only this product")}${opt("contains", p.scope, "Contain it")}</select></td>
    <td><input data-k="box" value="${esc(p.box ?? "")}" placeholder="small bubble mailer"></td>
    <td><input data-k="note" value="${esc(p.note ?? "")}"></td>
    <td class="x"><button title="Delete">✕</button></td></tr>`;
}
function renderRules(r) {
  $("r_prefix").value = r.box_prefix ?? "";
  $("r_scope").value = r.use_fallback_json === false ? "off" : (r.fallback_json_scope === "off" ? "off" : "all");
  $("r_units").innerHTML = (r.unit_rules || []).map(unitRow).join("");
  $("r_prods").innerHTML = (r.product_rules || []).map(prodRow).join("");
  $("t_scope").value = $("r_scope").value;
}
function readTable(id) {
  return [...$(id).querySelectorAll("tr")].map((tr) => {
    const o = {};
    tr.querySelectorAll("[data-k]").forEach((el) => { o[el.dataset.k] = el.type === "checkbox" ? el.checked : el.value.trim(); });
    return o;
  });
}
function collectRules() {
  const scope = $("r_scope").value;
  return {
    box_prefix: $("r_prefix").value, use_fallback_json: scope !== "off", fallback_json_scope: scope,
    unit_rules: readTable("r_units").map((u) => ({ ...u, max: u.max === "" ? null : u.max })),
    product_rules: readTable("r_prods"),
  };
}
["r_units", "r_prods"].forEach((id) => $(id).addEventListener("click", (ev) => {
  if (ev.target.closest(".x button")) ev.target.closest("tr").remove();
}));
$("addUnit").onclick = () => $("r_units").insertAdjacentHTML("beforeend", unitRow());
$("addProd").onclick = () => $("r_prods").insertAdjacentHTML("beforeend", prodRow());
async function loadRules() {
  try { renderRules(await currentRules()); msg($("rulesMsg"), ""); } catch (e) { msg($("rulesMsg"), errText(e), "err"); }
}
$("reloadRules").onclick = loadRules;
$("saveRules").onclick = async () => {
  try {
    const clean = SOBRules.validateRules(collectRules());
    const { rules } = await store.get("rules");
    await store.set({ rules: clean, ...(rules ? { rules_bak: rules } : {}) });
    renderRules(clean);
    msg($("rulesMsg"), "Rules saved ✓ - used from the next order", "good");
  } catch (e) { msg($("rulesMsg"), errText(e), "err"); }
};
$("resetRules").onclick = async () => {
  if (!confirm("Reset all rules to the default (1-2 units 6 x 4 x 3, 3+ units 9.5 x 7.5 x 4, fallback JSON on)? Your product rules are removed (the previous rules are kept as a backup).")) return;
  const { rules } = await store.get("rules");
  const def = SOBRules.validateRules(SOBRules.DEFAULT_RULES);
  await store.set({ rules: def, ...(rules ? { rules_bak: rules } : {}) });
  renderRules(def);
  msg($("rulesMsg"), "Reset to default", "good");
};
// ── test the rules: pick products + qty + order status, see which box the bot would choose ──
const SCOPE_LABEL = { single_line: "Fallback JSON file (one product line)", all: "Fallback JSON file (combined formula)", off: "Unit rules only" };
function testRow(it = {}) {
  return `<tr><td><input data-k="product" list="productList" value="${esc(it.product ?? "")}" placeholder="Peptide Night Cream or 5503"></td>
    <td><input type="number" min="1" data-k="qty" value="${esc(it.qty ?? 1)}"></td>
    <td><input type="checkbox" data-k="kit" ${it.kit ? "checked" : ""} title="This line is a KIT row (quantity '1 kit')"></td>
    <td class="x"><button title="Remove">✕</button></td></tr>`;
}
$("t_items").innerHTML = testRow();
$("addTestItem").onclick = () => $("t_items").insertAdjacentHTML("beforeend", testRow());
$("t_items").addEventListener("click", (ev) => {
  if (ev.target.closest(".x button")) { ev.target.closest("tr").remove(); if (!$("t_items").rows.length) $("t_items").innerHTML = testRow(); }
});

// order status dropdown: the built-in statuses (DRMTLGY, Priority, YHC, LTD, BFCM, GFS)
const STATUS_ORDER = ["DRMTLGY", "Priority", "YHC", "LTD", "BFCM", "GFS"];
$("t_status").innerHTML = STATUS_ORDER.map((label) => {
  const s = SOBRules.ORDER_STATUSES.find((x) => x.label === label);
  return `<option value="${esc(label)}">${esc(label)} → DRM &lt;box&gt;${esc(s.suffix)}</option>`;
}).join("");
$("r_scope").addEventListener("change", () => { $("t_scope").value = $("r_scope").value; });

// a typed / picked product -> {name, sku}: a product of the JSON file by name or SKU, else SKU-like text = SKU
function productOf(text) {
  const t = String(text || "").trim();
  const hit = fallback.rows.find((p) => SOBRules.normName(p.item_name) === SOBRules.normName(t) && p.item_name) ||
    fallback.rows.find((p) => p.sku && SOBRules.normSku(p.sku) === SOBRules.normSku(t));
  if (hit) return { name: hit.item_name || "", sku: String(hit.sku || "") };
  return /^[A-Za-z]{0,3}-?\d[\w-]*$/.test(t) ? { name: "", sku: t } : { name: t, sku: "" };
}

$("testRules").onclick = () => {
  try {
    const scope = $("t_scope").value;
    const rules = SOBRules.validateRules({ ...collectRules(), use_fallback_json: scope !== "off", fallback_json_scope: scope });
    const items = readTable("t_items").filter((r) => r.product).map((r) => ({
      ...productOf(r.product), qty: Math.max(1, parseInt(r.qty, 10) || 1), kit: !!r.kit, typed: r.product }));
    if (!items.length) throw new Error("Pick or type at least one product");
    const r = SOBRules.resolveBox(items, $("t_status").value, rules, fallback.rows);
    const res = new SOBRules.Resolver(fallback.rows);
    const lines = items.map((i) => {
      const b = res.boxFor(i.name, 1, i.sku);
      return `<li>${i.qty} x ${esc(i.typed)}${i.kit ? " (KIT row)" : ""} - ${b ? `in the JSON file: <b>${esc(b)}</b>` : "not in the JSON file"}</li>`;
    }).join("");
    $("t_out").innerHTML = `Box: <b>${esc(r.box)}</b><span class="tag">${esc(SCOPE_LABEL[scope])}</span>
      <div class="why">${r.units} unit(s) · decided by ${esc(r.rule)}</div><ul>${lines}</ul>`;
  } catch (e) { $("t_out").innerHTML = `<span style="color:var(--bad)">${esc(errText(e))}</span>`; }
};

// ⤢ opens the bot page in a full tab
$("fullBtn").onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html?view=full") });

// Extension view (side panel) is the normal view. When this page is a normal tab, show a button that
// moves it to the side panel - unless it was opened on purpose with ⤢ (?view=full).
let myTab = null;
chrome.tabs.getCurrent().then((t) => {
  myTab = t || null;
  if (!myTab) return;                                    // in the side panel
  $("fullBtn").hidden = true;
  if (!/[?&]view=full\b/.test(location.search)) $("tabBanner").hidden = false;
}).catch(() => {});
$("toPanelBtn").onclick = () => {
  if (!myTab) return;
  if (run.active) { alert("The bot is running in this tab. Stop it first, then open the extension view."); return; }
  chrome.sidePanel.open({ windowId: myTab.windowId })
    .then(() => chrome.tabs.remove(myTab.id))
    .catch((e) => alert("Could not open the side panel: " + errText(e) + "\nClick the extension icon in the toolbar instead."));
};

// ── fallback JSON (built-in copy, or a newer file you load) ───────────────────
function checkFallback(rows) {
  if (!Array.isArray(rows) || !rows.length) throw new Error("The JSON must be a list of products");
  if (!rows.every((r) => r && typeof r === "object" && (r.item_name || r.sku) && r.box_type)) {
    throw new Error("Every product needs item_name (or sku) and box_type");
  }
  return rows;
}
async function loadFallback() {
  try {
    const { fallback_override: o } = await store.get("fallback_override");
    if (o && Array.isArray(o.rows)) fallback = { rows: o.rows, source: `${o.name} (loaded ${o.loaded})` };
    else {
      const r = await fetch(chrome.runtime.getURL("data/drmtlgy_products_fallback.json"));
      fallback = { rows: checkFallback(await r.json()), source: "copy built into the extension (data/drmtlgy_products_fallback.json)" };
    }
    $("fbPath").textContent = `${fallback.source} - ${fallback.rows.length} rows`;
    const seen = new Set();
    $("productList").innerHTML = fallback.rows.filter((p) => {
      const k = SOBRules.normName(p.item_name) || SOBRules.normSku(p.sku);
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    }).map((p) => `<option value="${esc(p.item_name || p.sku)}">${esc([p.sku ? "SKU " + p.sku : "", p.box_type].filter(Boolean).join(" · "))}</option>`).join("");
    $("fbRows").innerHTML = fallback.rows.map((p) => `<tr><td>${esc(p.item_name)}</td><td class="mono">${esc(p.sku || "")}</td><td>${esc(p.quantity)}</td><td>${esc(p.box_type)}</td></tr>`).join("");
  } catch (e) { $("fbPath").textContent = "Fallback JSON could not be read: " + errText(e); }
}
$("fbFile").onchange = async (ev) => {
  const f = ev.target.files[0];
  if (!f) return;
  try {
    const rows = checkFallback(JSON.parse(await f.text()));
    await store.set({ fallback_override: { name: f.name, rows, loaded: now() } });
    msg($("fbMsg"), `Loaded ${rows.length} products ✓`, "good");
    loadFallback();
  } catch (e) { msg($("fbMsg"), errText(e), "err"); }
  ev.target.value = "";
};
$("fbReset").onclick = async () => {
  await chrome.storage.local.remove("fallback_override");
  msg($("fbMsg"), "Using the built-in copy", "good");
  loadFallback();
};

// ── start up ─────────────────────────────────────────────────────────────────
(async () => {
  await loadSettings();
  const { state: saved } = await store.get("state");
  if (saved && Array.isArray(saved.rows)) {
    state = saved;
    state.rows.forEach((r) => { if (["queued", "running"].includes(r.state)) Object.assign(r, { state: "pending", message: "The bot page was closed before this finished" }); });
  }
  render();
  loadRules();
  loadFallback();
})();
