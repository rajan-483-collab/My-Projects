// Single Orders Sheet Bot - "Labels" tab: downloads the shipping label and the packing slip of every order
// in the sheet rows Starting row..Ending row from app.shiphero.com:
//   1. Manage Orders: search the order number   2. open the order
//   3. Shipments box: View      -> saved as  <folder>/<order>-L.<ext>
//   4. Shipments box: Packing Slip -> saved as <folder>/<order>-P.<ext>
// Loaded after dashboard.js and uses its helpers ($, esc, sleep, noZero, normOrder, errText, store, msg,
// collectSettings, saveSettings, sheetOf, run). Files go to Chrome's Downloads folder, in the folder you name.
"use strict";

const APP = "https://app.shiphero.com";
const LAB_DEFAULTS = {
  lab_from: 2, lab_to: 20, lab_par: 3, lab_folder_l: "", lab_folder_p: "", lab_folder_m: "",
  lab_manage_url: `${APP}/dashboard/orders/v2/manage`,
  lab_labels: true, lab_slips: true, lab_use_id: true, lab_merge: false,
};
const LAB_FIELDS = ["lab_tab", "lab_id_col", "lab_order_col", "lab_err_col","lab_from", "lab_to", "lab_par", "lab_folder_l", "lab_folder_p", "lab_folder_m", "lab_manage_url"];
const LAB_CHECKS = ["lab_labels", "lab_slips", "lab_use_id", "lab_merge"];
const NOPRINT_ID = "sob-noprint";

const lab = { active: false, stopping: false, tabId: null, winId: null, rows: [], log: [], message: "",
  error: null, finished: null, expect: null, cfg: null, parts: new Map() };

// ── settings of the tab ─────────────────────────────────────────────────────
function labCollect() {
  const s = {};
  LAB_FIELDS.forEach((k) => { s[k] = $(k).value.trim(); });
  LAB_CHECKS.forEach((k) => { s[k] = $(k).checked; });
  return s;
}
async function labLoadSettings() {
  const { lab_settings: saved } = await store.get("lab_settings");
  const s = { ...LAB_DEFAULTS, ...(saved || {}) };
  if (/customer=90198&preselectedDate=last-30-days&fulfillment_status=fulfilled$/.test(s.lab_manage_url || "")) s.lab_manage_url = LAB_DEFAULTS.lab_manage_url;   // old default
  if (!saved || saved.lab_order_col === undefined) {          // first time: start from the Run tab's sheet columns
    const { settings } = await store.get("settings");
    const r = { ...DEFAULT_SETTINGS, ...(settings || {}) };
    s.lab_tab = r.tab || ""; s.lab_id_col = r.id_col || ""; s.lab_order_col = r.order_col || "";
  }
  if (saved && saved.lab_folder && !saved.lab_folder_l && !saved.lab_folder_p) {   // one folder from the earlier version
    s.lab_folder_l = `${saved.lab_folder}/Labels`;
    s.lab_folder_p = `${saved.lab_folder}/Packing Slips`;
  }
  s.lab_merge = false;                                            // Download never merges (Merge button does)
  LAB_FIELDS.forEach((k) => { $(k).value = s[k] ?? ""; });
  LAB_CHECKS.forEach((k) => { $(k).checked = !!s[k]; });
  labTotal();
  labMergeShow();
}
function labMergeShow() { if (!lab.active) labRender(); }      // the Merged folder field stays visible (also used by the Merge button)
$("lab_merge").addEventListener("change", labMergeShow);
function labTotal() {
  const fr = parseInt($("lab_from").value, 10), to = parseInt($("lab_to").value, 10), box = $("lab_total");
  if (!Number.isFinite(fr) || !Number.isFinite(to)) { box.value = ""; box.classList.remove("bad"); return; }
  if (fr < 1 || to < fr) { box.value = "Ending row is smaller"; box.classList.add("bad"); return; }
  box.value = String(to - fr + 1);
  box.classList.toggle("bad", to - fr > 2000);
}
["lab_from", "lab_to"].forEach((id) => $(id).addEventListener("input", labTotal));

// Windows-safe folder ("a/b" makes a sub folder) and file names
const cleanPart = (s) => String(s || "").replace(/[<>:"|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "").trim();
const cleanFolder = (s) => String(s || "").split(/[\\/]+/).map(cleanPart).filter((p) => p && p !== "..").join("/");
// ── "Save in" folder (File System Access): the files are written straight into a folder you pick ──
// The folder handle is kept in IndexedDB; Chrome asks once per session to allow writing (on Start).
let labDir = null;
const idb = (() => {
  const open = () => new Promise((res, rej) => {
    const r = indexedDB.open("sob_labels", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const tx = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction("kv", mode); const q = fn(t.objectStore("kv"));
      t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error);
    });
  };
  return { get: (k) => tx("readonly", (s) => s.get(k)), set: (k, v) => tx("readwrite", (s) => s.put(v, k)), del: (k) => tx("readwrite", (s) => s.delete(k)) };
})();
function labDirShow() { $("labDirName").textContent = labDir ? labDir.name : "Downloads"; $("labDirReset").hidden = !labDir; }
async function labPickDir() {
  const h = await window.showDirectoryPicker({ id: "sob-labels", mode: "readwrite", startIn: "documents" });
  labDir = h;
  lab.useDownloads = false;
  await idb.set("saveDir", h);
  labDirShow();
  return h;
}
$("labPickDir").onclick = async () => {
  try {
    const h = await labPickDir();
    msg($("labMsg"), `Files will be written in "${h.name}"`, "good");
  } catch (e) {
    if (e && e.name === "AbortError") return;
    msg($("labMsg"), `Cannot choose a folder here (${errText(e)}) - open the bot in a full tab (⤢) and try again`, "err");
  }
};
$("labDirReset").onclick = async () => {
  labDir = null; lab.useDownloads = true;
  await idb.del("saveDir").catch(() => {});
  labDirShow();
  msg($("labMsg"), "Files go to Downloads (turn off \"Ask where to save each file\" in chrome://settings/downloads)", "good");
};
idb.get("saveDir").then((h) => { labDir = h || null; labDirShow(); }).catch(() => labDirShow());

// asks Chrome for write access to the folder (needs the Start click)
async function labDirAllowed() {
  if (!labDir) return true;
  const o = { mode: "readwrite" };
  if ((await labDir.queryPermission(o)) === "granted") return true;
  return (await labDir.requestPermission(o)) === "granted";
}
async function writeFileTo(rel, blob) {
  const parts = rel.split("/").filter(Boolean);
  const name = parts.pop();
  let d = labDir;
  for (const p of parts) d = await d.getDirectoryHandle(p, { create: true });
  const fh = await d.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(blob);
  await w.close();
  return name;
}
// a file's bytes: read inside the ShipHero tab (your login cookies), else by the extension itself
async function pgFetch(u) {
  try {
    const r = await fetch(u, { credentials: "include" });
    if (!r.ok) return { error: "HTTP " + r.status };
    const b = await r.blob();
    return await new Promise((res) => { const f = new FileReader(); f.onload = () => res({ data: f.result, type: b.type }); f.onerror = () => res({ error: String(f.error) }); f.readAsDataURL(b); });
  } catch (e) { return { error: String((e && e.message) || e) }; }
}
async function getBlob(url, tabId) {
  if (/^data:/i.test(url)) return (await fetch(url)).blob();
  let why = "";
  // http(s) link: the extension reads it itself (your Chrome login cookies, follows ShipHero's redirect to the file storage)
  if (/^https?:/i.test(url)) {
    try {
      const r = await fetch(url, { credentials: "include" });
      if (r.ok) return await r.blob();
      why = "HTTP " + r.status;
    } catch (e) { why = errText(e); }
  }
  if (tabId) {
    try { const r = await runIn(tabId, pgFetch, url); if (r && r.data) return (await fetch(r.data)).blob(); why = (r && r.error) || ""; } catch (e) { why = errText(e); }
  }
  // last way: open the link in a hidden tab and take the file as Chrome receives it (any site, no Save As)
  if (/^https?:/i.test(url)) {
    try { return await grabViaTab(url); } catch (e) { why = `${why}; tab: ${errText(e)}`; }
  }
  throw new Error(`could not read the file (${why || "no way to read it"})`);
}

// Opens the link in a background tab with the debugger watching the network. The file's bytes are taken
// when the answer arrives (redirects followed), then the request is stopped: nothing is downloaded or shown.
async function grabViaTab(url) {
  const t = await chrome.tabs.create({ windowId: lab.winId || undefined, url: "about:blank", active: false });
  try {
    await dbgAttach(t.id);
    await dbg(t.id, "Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Response" }] });
    const got = new Promise((resolve, reject) => {
      const finish = (fn, v) => { clearTimeout(timer); chrome.debugger.onEvent.removeListener(on); fn(v); };
      const timer = setTimeout(() => finish(reject, new Error("no answer in 30 s")), 30000);
      const on = async (src, method, p) => {
        if (src.tabId !== t.id || method !== "Fetch.requestPaused") return;
        const st = p.responseStatusCode || 0;
        if (p.resourceType !== "Document" || (st >= 300 && st < 400)) {      // redirects / page parts: let them go on
          dbg(t.id, "Fetch.continueRequest", { requestId: p.requestId }).catch(() => {});
          return;
        }
        try {
          const ct = ((p.responseHeaders || []).find((h) => /^content-type$/i.test(h.name)) || {}).value || "";
          const body = await dbg(t.id, "Fetch.getResponseBody", { requestId: p.requestId });
          dbg(t.id, "Fetch.failRequest", { requestId: p.requestId, errorReason: "Aborted" }).catch(() => {});
          finish(resolve, { st, ct, body });
        } catch (e) { finish(reject, e); }
      };
      chrome.debugger.onEvent.addListener(on);
    });
    await chrome.tabs.update(t.id, { url });
    const r = await got;
    if (r.st >= 400) throw new Error("HTTP " + r.st);
    const type = r.ct.split(";")[0].trim() || "application/pdf";
    if (!r.body.base64Encoded) return new Blob([r.body.body], { type });
    const bin = atob(r.body.body), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type });
  } finally {
    chrome.tabs.remove(t.id).catch(() => {});
  }
}

const winPath = (f) => (labDir ? labDir.name : "Downloads") + "\\" + f.replace(/\//g, "\\");
const labWhere = (c) => [c.labels && `labels in ${winPath(c.folderL)}`, c.slips && `packing slips in ${winPath(c.folderP)}`,
  c.merge && `merged in ${winPath(c.folderM)}`].filter(Boolean).join(", ");

// ── merge: the label(s) + packing slip(s) of one order -> <Merged folder>/<ordernumber>.pdf ──
// Every saved file is also kept in memory (per order) while the run goes; when the order is done they are
// put in one PDF: label pages first (L, L-2, …), then packing slip pages (P, P-2, …).
const partOf = (base) => {
  const m = /^(.*)-(L|P)(?:-(\d+))?$/.exec(String(base).split("/").pop());
  return m ? { key: m[1], kind: m[2], n: parseInt(m[3] || "1", 10) } : null;
};
function keepPart(base, blob) {
  if (!lab.cfg || !lab.cfg.merge || !blob) return;
  const p = partOf(base);
  if (!p) return;
  const list = (lab.parts.get(p.key) || []).filter((x) => !(x.kind === p.kind && x.n === p.n));
  list.push({ ...p, blob });
  lab.parts.set(p.key, list);
}
async function keepPartFrom(base, url, tabId) {
  if (!lab.cfg || !lab.cfg.merge) return;
  try { keepPart(base, await getBlob(url, tabId)); } catch (e) { labLog(`${base.split("/").pop()}: could not read it again for the merge (${errText(e)})`); }
}
async function mergeOrder(rec) {
  const key = cleanPart(rec.key);
  const blob = await mergeParts(key, lab.parts.get(key) || []);
  const base = `${lab.cfg.folderM}/${key}`;
  let file;
  if (labDir) file = await writeFileTo(`${base}.pdf`, blob);
  else {
    const u = URL.createObjectURL(blob);
    try {
      const id = await ourDownload(u, `${base}.pdf`);
      await waitDownload(id);
      const [d] = await chrome.downloads.search({ id });
      file = d && d.filename ? d.filename.split(/[\\/]/).pop() : `${key}.pdf`;
    } finally { setTimeout(() => URL.revokeObjectURL(u), 60000); }
  }
  lab.parts.delete(key);
  return file;
}
// label pages first (L, L-2, …), then packing slip pages (P, P-2, …) -> one PDF blob
async function mergeParts(key, list) {
  const parts = list.slice().sort((a, b) => (a.kind === b.kind ? a.n - b.n : a.kind === "L" ? -1 : 1));
  if (!parts.length) throw new Error("no label / packing slip to merge");
  if (typeof PDFLib === "undefined") throw new Error("the PDF library (lib/pdf-lib.min.js) is not loaded");
  const out = await PDFLib.PDFDocument.create();
  for (const p of parts) {
    const bytes = new Uint8Array(await p.blob.arrayBuffer());
    const what = `${key}-${p.kind}${p.n > 1 ? `-${p.n}` : ""}`;
    const isPdf = bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;   // %PDF
    const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    const isJpg = bytes[0] === 0xff && bytes[1] === 0xd8;
    if (isPdf) {
      const src = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
      (await out.copyPages(src, src.getPageIndices())).forEach((pg) => out.addPage(pg));
    } else if (isPng || isJpg) {
      const img = isPng ? await out.embedPng(bytes) : await out.embedJpg(bytes);
      const pg = out.addPage([img.width, img.height]);
      pg.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
    } else throw new Error(`${what} is not a PDF or an image (${p.blob.type || "unknown type"})`);
  }
  return new Blob([await out.save()], { type: "application/pdf" });
}

// ── "Merge labels & slips" button: merges files already saved ──────────────────
// Reads <Save in>/<Labels folder> (ordernumber-L*.pdf) and <Save in>/<Packing slips folder> (ordernumber-P*.pdf),
// matches them by order number and writes <Save in>/<Merged folder>/<ordernumber>.pdf. Nothing is downloaded.
async function dirAt(rel, create) {
  let d = labDir;
  for (const p of rel.split("/").filter(Boolean)) d = await d.getDirectoryHandle(p, { create });
  return d;
}
const PART_FILE = /^(.+?)-(L|P)(?:-(\d+))?\.(pdf|png|jpe?g)$/i;
// No folder chooser here. Where the files are:
//  a) the remembered "Save in" folder (read + written directly), else
//  b) no remembered folder: the order numbers of the sheet rows (Starting..Ending row) are looked up in
//     <extension folder>/<Labels folder> and /<Packing slips folder>, or in Downloads\<folder> (files this
//     bot downloaded); the merged files are saved in Downloads\<Merged folder> (made by Chrome).
async function blobOk(u) { try { const r = await fetch(u); return r.ok ? await r.blob() : null; } catch (e) { return null; } }
function readLocal(path) {                                       // a file on disk (needs "Allow access to file URLs")
  const parts = String(path).replace(/\\/g, "/").split("/");
  const url = "file:///" + [parts[0], ...parts.slice(1).map(encodeURIComponent)].join("/");
  return new Promise((res) => {
    try {
      const x = new XMLHttpRequest();
      x.open("GET", url); x.responseType = "blob";
      x.onload = () => res(x.response && x.response.size ? x.response : null);
      x.onerror = () => res(null);
      x.send();
    } catch (e) { res(null); }
  });
}
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
async function findSaved(folder, key, kind) {
  const out = [];
  for (let n = 1; n <= 20; n++) {                                // 1. inside the extension folder
    const name = `${key}-${kind}${n > 1 ? `-${n}` : ""}.pdf`;
    const b = await blobOk(chrome.runtime.getURL(encodeURI(`${folder}/${name}`)));
    if (!b) break;
    out.push({ kind, n, name, blob: b });
  }
  if (out.length) return out;
  const rx = `(?i)[\\\\/]${folder.split("/").map(reEsc).join("[\\\\/]")}[\\\\/]${reEsc(key)}-${kind}(-\\d+)?\\.(pdf|png|jpe?g)$`;
  const items = await chrome.downloads.search({ filenameRegex: rx, exists: true, state: "complete", orderBy: ["-startTime"] }).catch(() => []);
  const seen = new Set();
  for (const it of items) {                                      // 2. Downloads (newest copy of each file)
    const name = it.filename.split(/[\\/]/).pop();
    if (seen.has(name)) continue;
    seen.add(name);
    const m = PART_FILE.exec(name);
    const b = (await readLocal(it.filename)) || (/^data:/i.test(it.url) ? await blobOk(it.url) : null) ||
      (await getBlob(it.finalUrl || it.url).catch(() => null));
    if (m && b) out.push({ kind, n: parseInt(m[3] || "1", 10), name, blob: b });
  }
  return out;
}

// Merge through the file helper. null = helper not installed (then the folder way is used).
const NATIVE_HOST = "com.shipcube.sob_files";
async function nativeMerge(folderL, folderP, folderM) {
  if (!chrome.runtime.sendNativeMessage) return null;           // extension not reloaded after the update
  lab.log = [];
  labLog(`Merging with the file helper: ${folderL} + ${folderP} -> ${folderM} (in the extension folder)`);
  let r;
  try {
    r = await chrome.runtime.sendNativeMessage(NATIVE_HOST, { cmd: "merge", folderL, folderP, folderM });
  } catch (e) {
    const m = errText(e);
    labLog(`File helper not available (${m}) - run native\\install_helper.bat once and paste this extension ID: ${chrome.runtime.id}`);
    if (/not found|forbidden|not allowed/i.test(m)) return null;
    throw new Error(`File helper failed: ${m}`);
  }
  if (!r || !r.ok) throw new Error(`File helper: ${(r && r.error) || "no answer"}`);
  lab.cfg = { folderL, folderP, folderM, merge: true, labels: true, slips: true };
  let ok = 0;
  lab.rows = r.results.map((x, i) => {
    const miss = x.error ? "" : !x.label.length ? "no label" : !x.slip.length ? "no packing slip" : "";
    if (!x.error && !miss) ok++;
    labLog(`#${x.key}: ${[...x.label, ...x.slip].join(" + ")} -> ${x.merged || "ERROR " + x.error}${miss ? ` (${miss})` : ""}`);
    return { row: i + 1, order: "#" + x.key, key: x.key, label: x.label.join(", "), slip: x.slip.join(", "), merged: x.merged || "",
      state: x.error || miss ? "error" : "completed", message: x.error || (miss ? `Merged, but ${miss} found for this order` : "Merged") };
  });
  lab.finished = now();
  labLog("Finished merging");
  if (!lab.rows.length) throw new Error(`No ordernumber-L / ordernumber-P files in "${folderL}" and "${folderP}"`);
  return `${ok} of ${lab.rows.length} order(s) merged into ${r.dir}`;
}

async function labMergeSaved() {
  if (lab.active) throw new Error("Wait until the download is finished (or stop it) first");
  if (!labDir) { labDir = (await idb.get("saveDir").catch(() => null)) || null; labDirShow(); }   // remembered folder
  const ls = labCollect();
  await store.set({ lab_settings: ls });
  const folderL = cleanFolder(ls.lab_folder_l), folderP = cleanFolder(ls.lab_folder_p), folderM = cleanFolder(ls.lab_folder_m);
  if (!folderL || !folderP) throw new Error("Type the Labels folder name and the Packing slips folder name");
  if (!folderM) throw new Error("Type the Merged folder name");
  if (typeof PDFLib === "undefined") throw new Error("Merge needs lib/pdf-lib.min.js in the extension folder - reload the extension");
  // 1. the file helper (native/sob_host.py, started by Chrome itself): merges in the extension project folder,
  //    makes the Merged folder - no folder window, no Save As, nothing to click
  const nat = await nativeMerge(folderL, folderP, folderM);
  if (nat) return nat;
  // 2. no helper installed: the "Save in" folder. Chrome needs that folder chosen once; it is remembered.
  if (!labDir) {
    msg($("labMsg"), "One time only: select your extension project folder (the one with Slack_1 order_labels) and click Select Folder, then Allow");
    try { await labPickDir(); } catch (e) {
      if (e && e.name === "AbortError") throw new Error("Select the extension project folder once (Chrome needs it to save the merged files there) - click Merge again");
      throw new Error(`Cannot choose a folder here (${errText(e)}) - open the bot in a full tab (⤢) and click Merge there`);
    }
  }
  if (!(await labDirAllowed().catch(() => false))) throw new Error(`Chrome did not allow saving in "${labDir.name}" - click Merge again and choose Allow (or "Allow on every visit")`);

  const groups = new Map();                                      // order number -> [{kind, n, name, file}]
  for (const [folder, kind] of [[folderL, "L"], [folderP, "P"]]) {
    let d;
    try { d = await dirAt(folder, false); } catch (e) { throw new Error(`Folder "${winPath(folder)}" not found - the Save in folder must be the one that holds "${folder}" (Use Downloads, then click Merge to choose again)`); }
    for await (const [name, h] of d.entries()) {
      const m = h.kind === "file" && PART_FILE.exec(name);
      if (!m || m[2].toUpperCase() !== kind) continue;
      const key = m[1];
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ kind, n: parseInt(m[3] || "1", 10), name, h });
    }
  }
  if (!groups.size) throw new Error(`No ordernumber-L / ordernumber-P files in "${folderL}" and "${folderP}"`);

  const keys = [...groups.keys()].sort();
  lab.log = [];
  lab.cfg = { folderL, folderP, folderM, merge: true, labels: true, slips: true };
  lab.rows = keys.map((k, i) => {
    const g = groups.get(k);
    return { row: i + 1, order: "#" + k, key: k, state: "queued", message: "Waiting",
      label: g.filter((x) => x.kind === "L").map((x) => x.name).join(", "),
      slip: g.filter((x) => x.kind === "P").map((x) => x.name).join(", "), merged: "" };
  });
  Object.assign(lab, { active: true, stopping: false, error: null, finished: null, message: "Merging" });
  labLog(`Merging ${keys.length} order(s): ${winPath(folderL)} + ${winPath(folderP)} -> ${winPath(folderM)}`);
  let ok = 0;
  try {
    const outDir = await dirAt(folderM, true);
    for (let i = 0; i < keys.length && !lab.stopping; i++) {
      const k = keys[i], g = groups.get(k), rec = lab.rows[i];
      lab.message = `Merging ${i + 1} of ${keys.length}: #${k}`;
      try {
        const parts = await Promise.all(g.map(async (x) => ({ kind: x.kind, n: x.n, blob: await x.h.getFile() })));
        const blob = await mergeParts(k, parts);
        const fh = await outDir.getFileHandle(`${k}.pdf`, { create: true });
        const w = await fh.createWritable();
        await w.write(blob);
        await w.close();
        const miss = !g.some((x) => x.kind === "L") ? "no label" : !g.some((x) => x.kind === "P") ? "no packing slip" : "";
        labSet(rec.row, miss ? { state: "error", merged: `${k}.pdf`, message: `Merged, but ${miss} found for this order` }
          : { state: "completed", merged: `${k}.pdf`, message: "Merged" });
        labLog(`#${k}: ${g.map((x) => x.name).join(" + ")} -> ${k}.pdf${miss ? ` (${miss})` : ""}`);
        if (!miss) ok++;
      } catch (e) {
        labSet(rec.row, { state: "error", message: errText(e) });
        labLog(`#${k}: ERROR - ${errText(e)}`);
      }
    }
  } finally {
    lab.rows.forEach((r) => { if (["queued", "running"].includes(r.state)) Object.assign(r, { state: "pending", message: "Stopped" }); });
    Object.assign(lab, { active: false, stopping: false, message: "", finished: now() });
    labLog("Finished merging");
  }
  return `${ok} of ${keys.length} order(s) merged into ${winPath(folderM)}`;
}
// no remembered "Save in" folder: order numbers from the sheet rows, merged files to Downloads\<Merged folder>
async function labMergeNoFolder(ls, folderL, folderP, folderM) {
  const s = collectSettings();
  const fr = parseInt(ls.lab_from, 10), to = parseInt(ls.lab_to, 10);
  if (!Number.isFinite(fr) || !Number.isFinite(to) || fr < 1 || to < fr) throw new Error("Starting row and Ending row must be numbers, Ending row not smaller");
  if (!ls.lab_tab || !ls.lab_order_col) throw new Error("Fill Sub sheet name and Order number column");
  lab.log = [];
  labLog(`Reading '${ls.lab_tab}' rows ${fr}-${to} from the sheet for the order numbers`);
  const data = await sheetOf(s).read(ls.lab_tab, fr, to, ls.lab_order_col, ls.lab_order_col, ls.lab_id_col);
  lab.rows = (data.items || []).map((it) => ({ row: parseInt(it.row, 10), key: normOrder(it.order) })).filter((r) => r.key)
    .map((r) => ({ ...r, order: "#" + r.key, state: "queued", message: "Waiting", label: "", slip: "", merged: "" }));
  if (!lab.rows.length) throw new Error("No order numbers in these rows");
  lab.cfg = { folderL, folderP, folderM, merge: true, labels: true, slips: true };
  Object.assign(lab, { active: true, stopping: false, error: null, finished: null, message: "Merging" });
  labLog(`Merging ${lab.rows.length} order(s) -> Downloads\\${folderM.replace(/\//g, "\\")}`);
  let ok = 0;
  // our own name for each merged file (<Merged folder>/<ordernumber>.pdf): without this Chrome may drop it
  // (random name + Save As window) when another extension also names downloads
  chrome.downloads.onDeterminingFilename.addListener(onDetermine);
  try {
    for (let i = 0; i < lab.rows.length && !lab.stopping; i++) {
      const rec = lab.rows[i], k = cleanPart(rec.key);
      lab.message = `Merging ${i + 1} of ${lab.rows.length}: #${k}`;
      labSet(rec.row, { state: "running", message: "Looking for the files" });
      try {
        const L = await findSaved(folderL, k, "L"), P = await findSaved(folderP, k, "P");
        labSet(rec.row, { label: L.map((x) => x.name).join(", "), slip: P.map((x) => x.name).join(", ") });
        if (!L.length && !P.length) throw new Error(`no ${k}-L / ${k}-P file found in "${folderL}" / "${folderP}"`);
        const blob = await mergeParts(k, [...L, ...P]);
        const u = URL.createObjectURL(blob);
        let file = `${k}.pdf`;
        try {
          const id = await ourDownload(u, `${folderM}/${k}.pdf`);
          await waitDownload(id);
          const [d] = await chrome.downloads.search({ id });
          if (d && d.filename) file = d.filename.split(/[\\/]/).pop();
        } finally { setTimeout(() => URL.revokeObjectURL(u), 60000); }
        const miss = !L.length ? "no label" : !P.length ? "no packing slip" : "";
        labSet(rec.row, miss ? { state: "error", merged: file, message: `Merged, but ${miss} found for this order` } : { state: "completed", merged: file, message: "Merged" });
        labLog(`#${k}: ${[...L, ...P].map((x) => x.name).join(" + ")} -> ${file}${miss ? ` (${miss})` : ""}`);
        if (!miss) ok++;
      } catch (e) {
        labSet(rec.row, { state: "error", message: errText(e) });
        labLog(`#${k}: ERROR - ${errText(e)}`);
      }
    }
  } finally {
    chrome.downloads.onDeterminingFilename.removeListener(onDetermine);
    lab.rows.forEach((r) => { if (["queued", "running"].includes(r.state)) Object.assign(r, { state: "pending", message: "Stopped" }); });
    Object.assign(lab, { active: false, stopping: false, message: "", finished: now() });
    labLog("Finished merging");
  }
  return `${ok} of ${lab.rows.length} order(s) merged into Downloads\\${folderM.replace(/\//g, "\\")}`;
}
$("labMerge").onclick = async () => {
  msg($("labMsg"), "Merging…");
  try { msg($("labMsg"), await labMergeSaved(), "good"); } catch (e) { msg($("labMsg"), errText(e), "err"); }
  labRender();
};
// an order that finished: merge its files when "Merge" is ticked
async function labFinish(rec, res) {
  if (!lab.cfg.merge) return res;
  if (res.state !== "completed") { lab.parts.delete(cleanPart(rec.key)); return res; }
  try {
    const f = await mergeOrder(rec);
    labLog(`row ${rec.row} ${rec.order}: merged label + packing slip saved as ${f}`);
    return { ...res, merged: f };
  } catch (e) {
    lab.parts.delete(cleanPart(rec.key));
    return { ...res, state: "error", message: `Saved, but the merge failed: ${errText(e)}` };
  }
}

// ── log / table ─────────────────────────────────────────────────────────────
function labLog(text) {
  lab.log.push(`${new Date().toTimeString().slice(0, 8)}  ${text}`);
  if (lab.log.length > 400) lab.log = lab.log.slice(-400);
  labRender();
}
const labRow = (n) => lab.rows.find((r) => r.row === n);
function labSet(n, kw) { const r = labRow(n); if (r) Object.assign(r, kw); labRender(); }
const LAB_STATE = { completed: "Done", error: "Error", running: "Running", queued: "Queued", pending: "Pending", skipped: "Skipped" };
function labRender() {
  const busy = lab.active;
  $("labStart").disabled = busy;
  $("labMerge").disabled = busy;
  $("labStop").disabled = !busy || lab.stopping;
  const done = lab.rows.filter((r) => r.state === "completed").length, err = lab.rows.filter((r) => r.state === "error").length;
  let st = "";
  if (lab.stopping) st = "Stopping…";
  else if (busy) st = `${lab.message || "Running…"}  ·  ${done} done, ${err} error(s)`;
  else if (lab.error) st = "Stopped with an error: " + lab.error;
  else if (lab.finished) st = `Finished ${lab.finished}: ${done} done, ${err} error(s)` + (lab.cfg ? ` - ${labWhere(lab.cfg)}` : "");
  $("labStatus").textContent = st;
  $("labStatus").className = "status" + (lab.error && !busy ? " err" : "");
  const showM = lab.rows.some((r) => r.merged) || !!(lab.active && lab.cfg ? lab.cfg.merge : $("lab_merge").checked);
  $("labMergedTh").hidden = !showM;
  $("labRows").innerHTML = !lab.rows.length ? `<tr><td colspan="6" class="empty">No rows yet.</td></tr>`
    : lab.rows.map((r) => `<tr class="${esc(r.state)}" title="${esc(r.message || "")}">
      <td class="num">${r.row}</td>
      <td class="mono">${esc(r.order || r.id)}${r.tab ? `<div class="tabnote">tab ${r.tab}</div>` : ""}${r.state === "error" && r.message ? `<div class="rownote">${esc(r.message)}</div>` : ""}</td>
      <td class="mono">${esc(r.label || "")}</td>
      <td class="mono">${esc(r.slip || "")}</td>
      ${showM ? `<td class="mono">${esc(r.merged || "")}</td>` : ""}
      <td class="st"><span class="pill ${esc(r.state)}">${LAB_STATE[r.state] || esc(r.state)}</span></td></tr>`).join("");
  const log = $("labLog");
  const atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 10;
  log.textContent = lab.log.slice(-200).join("\n");
  if (atBottom) log.scrollTop = log.scrollHeight;
}

// ── debugger: real clicks / typing, reading and printing the label tabs ─────
async function dbgAttach(tabId) {
  try { await chrome.debugger.attach({ tabId }, "1.3"); } catch (e) {
    if (!/already attached/i.test(errText(e))) throw new Error(`Cannot control the tab (${errText(e)})`);
  }
}
const dbg = (tabId, method, params = {}) => chrome.debugger.sendCommand({ tabId }, method, params);
const dbgDetach = (tabId) => chrome.debugger.detach({ tabId }).catch(() => {});
async function evalIn(tabId, expression, timeout = 30000) {
  let timer;
  const r = await Promise.race([
    dbg(tabId, "Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }),
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("The page did not answer")), timeout); }),
  ]).finally(() => clearTimeout(timer));
  if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text || "script error");
  return r.result ? r.result.value : undefined;
}
async function realClick(x, y) {
  await dbgAttach(lab.tabId);
  const M = (p) => dbg(lab.tabId, "Input.dispatchMouseEvent", { x, y, ...p });
  await M({ type: "mouseMoved" });
  await M({ type: "mousePressed", button: "left", buttons: 1, clickCount: 1 });
  await M({ type: "mouseReleased", button: "left", buttons: 0, clickCount: 1 });
}
async function realKey(key, code, vk, extra = {}) {
  const K = (p) => dbg(lab.tabId, "Input.dispatchKeyEvent", { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...extra, ...p });
  await K({ type: "rawKeyDown" });
  if (key === "Enter") await K({ type: "char", text: "\r" });
  await K({ type: "keyUp" });
}
// types into the box that has the keyboard focus (the page script focused it first) - works in any frame
async function realTypeFocused(text) {
  await dbgAttach(lab.tabId);
  await dbg(lab.tabId, "Input.insertText", { text });
  await sleep(120);
  await realKey("Enter", "Enter", 13);
}

// ── page scripts (run inside app.shiphero.com, must not use outside variables) ──
// Run in every frame of the bot tab (the page may sit in a frame); the most useful answer wins.
async function inPage(func, ...args) {
  if (lab.noScripting) return runIn(lab.tabId, func, ...args);    // no Site access: debugger (main frame only)
  let res;
  try { res = await chrome.scripting.executeScript({ target: { tabId: lab.tabId, allFrames: true }, func, args }); } catch (e) {
    if (/permission|cannot access|host/i.test(errText(e))) return runIn(lab.tabId, func, ...args);
    throw e;
  }
  const vals = (res || []).map((r) => r && r.result).filter((v) => v !== null && v !== undefined && v !== false);
  return vals.find((v) => v === true || (typeof v === "object" && (v.found || v.head || v.src || v.x !== undefined))) ?? vals[0] ?? null;
}

// Manage Orders: the "Search:" box. mode "find" | "focus" (clear + focus, for real typing) | "set" (type in the page)
function pgSearchBox(mode, text) {
  const vis = (e) => !!(e && e.getClientRects().length && getComputedStyle(e).visibility !== "hidden");
  const inputs = [...document.querySelectorAll("input, textarea")].filter(vis)
    .filter((i) => /^(text|search|)$/i.test(i.getAttribute("type") || "") && !i.disabled && !i.readOnly);
  let inp = null;
  // 1. the box right of the "Search:" text (Manage Orders)
  const labels = [...document.querySelectorAll("label, span, div, td, th, b, strong, p")]
    .filter((e) => vis(e) && /^search\s*:?$/i.test(e.textContent.trim()));
  for (const l of labels) {
    const lr = l.getBoundingClientRect(), cy = lr.top + lr.height / 2;
    let best = null, bd = 1e9;
    for (const i of inputs) {
      if (l.contains(i)) { best = i; break; }
      const r = i.getBoundingClientRect();
      if (Math.abs(r.top + r.height / 2 - cy) < 30 && r.left >= lr.left - 5) { const d = Math.abs(r.left - lr.right); if (d < bd) { bd = d; best = i; } }
    }
    if (best) { inp = best; break; }
  }
  // 2. a search-type box / a box named search (not the product search)
  if (!inp) inp = inputs.find((i) => i.type === "search") ||
    inputs.find((i) => /search/i.test([i.placeholder, i.getAttribute("aria-label"), i.name, i.id].join(" ")) && !/product/i.test(i.placeholder || ""));
  if (!inp) return null;
  if (mode === "focus") {
    inp.scrollIntoView({ block: "center" });
    inp.focus();
    inp.select();
  } else if (mode === "set") {
    inp.focus();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(inp), "value").set.call(inp, text);
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    inp.dispatchEvent(new Event("change", { bubbles: true }));
    for (const t of ["keydown", "keypress", "keyup"]) inp.dispatchEvent(new KeyboardEvent(t, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
  }
  return { found: true, value: inp.value, focused: document.activeElement === inp };
}

// Manage Orders: the result row of this order number
function pgFindOrder(num) {
  const vis = (e) => !!(e && e.getClientRects().length);
  const offs = () => { let x = 0, y = 0; try { let w = window; while (w !== w.top && w.frameElement) { const r = w.frameElement.getBoundingClientRect(); x += r.left; y += r.top; w = w.parent; } } catch (e) { /* other origin */ } return { x, y }; };
  const norm = (s) => String(s || "").replace(/[\s#]/g, "").replace(/^0+/, "");
  const want = norm(num);
  const a = [...document.querySelectorAll("a")].find((x) => vis(x) && norm(x.textContent) === want);
  if (a) {
    let rowId = "";
    const tr = a.closest("tr");
    if (tr) for (const td of tr.querySelectorAll("td")) {
      const t = td.textContent.trim();
      if (/^\d{5,}$/.test(t) && norm(t) !== want) { rowId = t; break; }
    }
    a.scrollIntoView({ block: "center" });
    const r = a.getBoundingClientRect(), o = offs();
    const href = a.getAttribute("href") && !/^(#|javascript:)/i.test(a.getAttribute("href")) ? a.href : "";
    return { found: true, href, rowId, x: o.x + r.left + r.width / 2, y: o.y + r.top + r.height / 2 };
  }
  const txt = document.body ? document.body.innerText : "";
  if (!/showing|entries|order number/i.test(txt)) return null;       // not the orders table (another frame)
  return { found: false, empty: /No matching records|No data available|of 0 entries|Showing 0 to 0|No (orders|records|results) found/i.test(txt) };
}

// Order details page: order number check + the Shipments box buttons. kind: "view" | "slip" -> scroll + position
function pgShip(num, kind, index) {
  const vis = (e) => !!(e && e.getClientRects().length && getComputedStyle(e).visibility !== "hidden");
  const norm = (s) => String(s || "").replace(/[\s#]/g, "").replace(/^0+/, "");
  const want = norm(num);
  const label = (b) => String(b.value || b.textContent || "").replace(/\s+/g, " ").trim();
  const btns = (n) => [...n.querySelectorAll("button, a, input[type=button], [role=button]")].filter(vis);
  const isView = (b) => /^view$/i.test(label(b));
  const isSlip = (b) => /^packing\s*slips?$/i.test(label(b));
  const match = !want || [...document.querySelectorAll("a, span, td, div, strong, b")]
    .some((e) => e.children.length === 0 && e.textContent.length < 40 && norm(e.textContent) === want);
  const heads = [...document.querySelectorAll("body *")].filter((e) => vis(e) && e.textContent.trim() === "Shipments").reverse();
  let box = null;
  for (const h of heads) {
    let n = h;
    for (let i = 0; i < 8 && n && !box; i++) { n = n.parentElement; if (n && btns(n).some((b) => isView(b) || isSlip(b))) box = n; }
    if (box) break;
  }
  const views = box ? btns(box).filter(isView) : [], slips = box ? btns(box).filter(isSlip) : [];
  const out = { match, head: heads.length > 0, views: views.length, slips: slips.length, url: location.href };
  if (kind) {
    const b = (kind === "view" ? views : slips)[index];
    if (!b) return { ...out, missing: true };
    b.scrollIntoView({ block: "center" });
    const r = b.getBoundingClientRect();
    let ox = 0, oy = 0;
    try { let w = window; while (w !== w.top && w.frameElement) { const f = w.frameElement.getBoundingClientRect(); ox += f.left; oy += f.top; w = w.parent; } } catch (e) { /* other origin */ }
    Object.assign(out, { x: ox + r.left + r.width / 2, y: oy + r.top + r.height / 2 });
  }
  return out;
}
function pgClickEl(num, kind, index) {         // fallback when real clicks are not possible
  const vis = (e) => !!(e && e.getClientRects().length);
  const label = (b) => String(b.value || b.textContent || "").replace(/\s+/g, " ").trim();
  const re = kind === "view" ? /^view$/i : /^packing\s*slips?$/i;
  const heads = [...document.querySelectorAll("body *")].filter((e) => vis(e) && e.textContent.trim() === "Shipments").reverse();
  for (const h of heads) {
    let n = h;
    for (let i = 0; i < 8 && n; i++) {
      n = n.parentElement;
      const list = n ? [...n.querySelectorAll("button, a, input[type=button], [role=button]")].filter((b) => vis(b) && re.test(label(b))) : [];
      if (list[index]) { list[index].click(); return true; }
    }
  }
  return false;
}
// a label / slip shown in a pop-up on the same page
function pgModal(close) {
  const vis = (e) => !!(e && e.getClientRects().length && getComputedStyle(e).visibility !== "hidden");
  const dlgs = [...document.querySelectorAll(".modal, [role=dialog], .ReactModal__Content, .modal-dialog")].filter(vis);
  for (const d of dlgs) {
    const el = [...d.querySelectorAll("iframe, embed, object, img")].find((e) => {
      const src = e.src || e.data || "";
      const r = e.getBoundingClientRect();
      return /^(https?|blob|data):/i.test(src) && r.width > 150 && r.height > 150;
    });
    if (!el) continue;
    if (close) {
      const x = [...d.querySelectorAll("button, a, [aria-label]")].find((b) => /^(close|×|x|cancel)$/i.test((b.getAttribute("aria-label") || b.textContent || "").trim()));
      if (x) x.click(); else document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 27, bubbles: true }));
      return true;
    }
    return { src: el.src || el.data };
  }
  return null;
}

// ── saving files ────────────────────────────────────────────────────────────
function extFor(type, name) {
  const t = String(type || "").toLowerCase();
  if (t.includes("pdf")) return "pdf";
  if (t.includes("png")) return "png";
  if (/jpe?g/.test(t)) return "jpg";
  if (t.includes("gif")) return "gif";
  if (t.includes("zpl")) return "zpl";
  if (t.startsWith("text/plain")) return "txt";
  const m = /\.([a-z0-9]{2,4})(?:$|[?#])/i.exec(String(name || ""));
  return m && !/^(html?|php|aspx?)$/i.test(m[1]) ? m[1].toLowerCase() : "pdf";
}
function waitDownload(id, timeout = 90000) {
  return new Promise((resolve, reject) => {
    const finish = (fn, v) => { clearTimeout(timer); chrome.downloads.onChanged.removeListener(on); fn(v); };
    const timer = setTimeout(() => finish(reject, new Error("The download did not finish in 90 s")), timeout);
    const check = (st, err) => {
      if (st === "complete") finish(resolve, id);
      else if (st === "interrupted") finish(reject, new Error("Download failed: " + (err || "interrupted")));
    };
    const on = (d) => { if (d.id === id && d.state) check(d.state.current, d.error && d.error.current); };
    chrome.downloads.onChanged.addListener(on);
    chrome.downloads.search({ id }).then(([d]) => d && check(d.state, d.error)).catch(() => {});
  });
}
// saves a link / data: URL as <base>.<ext>: written into the "Save in" folder, or downloaded to Downloads
async function saveUrl(url, base, type, tabId) {
  if (labDir) {
    const b = await getBlob(url, tabId);
    if (/html/i.test(b.type || "")) throw new Error("ShipHero sent a web page instead of the file");
    keepPart(base, b);
    return writeFileTo(`${base}.${extFor(b.type || type, url)}`, b);
  }
  const filename = `${base}.${extFor(type, url)}`;
  const id = await ourDownload(url, filename);
  await waitDownload(id);
  await keepPartFrom(base, url, tabId);
  const [d] = await chrome.downloads.search({ id });
  return d && d.filename ? d.filename.split(/[\\/]/).pop() : filename.split("/").pop();
}
// reads a file inside the tab (same login cookies) and returns it as a data: URL
const FETCH_EXPR = (u) => `(async () => { const r = await fetch(${JSON.stringify(u)}, { credentials: "include" });
  if (!r.ok) throw new Error("HTTP " + r.status); const b = await r.blob();
  return await new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res({ data: f.result, type: b.type }); f.onerror = () => rej(f.error); f.readAsDataURL(b); }); })()`;

// a tab ShipHero opened (or the bot tab itself after it moved to the file): save what it shows
async function saveFromTab(tabId, base) {
  const end = Date.now() + 30000;
  for (;;) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return null;                                         // closed (e.g. Chrome downloaded it instead)
    if (t.status === "complete" && t.url && !/^chrome:\/\/newtab/i.test(t.url)) break;
    if (Date.now() > end) break;
    await sleep(200);
  }
  await sleep(700);                                              // pages that write / render the slip after load
  await dbgAttach(tabId);
  const info = await evalIn(tabId, `(() => {
    const big = [...document.querySelectorAll("embed, iframe, object, img")].filter((e) => {
      const r = e.getBoundingClientRect(); return r.width * r.height > innerWidth * innerHeight * 0.3; });
    const src = big.length ? (big[0].src || big[0].data || "") : "";
    return { ct: document.contentType, href: location.href, src: /^(https?|blob|data):/i.test(src) ? src : "",
      text: ((document.body && document.body.innerText) || "").trim().length };
  })()`);
  const isHtml = /html|xml/i.test(info.ct || "");
  let file = null;
  if (!isHtml || (info.src && info.text < 300)) {
    const u = !isHtml ? info.href : info.src;
    try {
      const got = await evalIn(tabId, FETCH_EXPR(u), 60000);
      file = await saveUrl(got.data, base, got.type || info.ct);
    } catch (e) {
      if (!/^https?:/i.test(u)) throw e;
      file = await saveUrl(u, base, isHtml ? "" : info.ct, tabId);   // let Chrome download it with your login
    }
  } else {
    // an HTML page (packing slip / label page): save it as a PDF, like "Save as PDF" in the print dialog
    await evalIn(tabId, `Promise.all([...document.images].map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; setTimeout(r, 8000); })))`, 15000).catch(() => {});
    const pdf = await dbg(tabId, "Page.printToPDF", { printBackground: true, preferCSSPageSize: true });
    file = await saveUrl(`data:application/pdf;base64,${pdf.data}`, base, "application/pdf");
  }
  if (tabId !== lab.tabId) await dbgDetach(tabId);
  return file;
}

// downloads ShipHero starts itself while the bot waits for a file get the order name
// "Save in" folder mode: a download ShipHero starts is cancelled at once (no Save As window) and the
// bot reads the same link itself and writes it into the folder
function onDlCreated(d) {
  const x = lab.expect;
  if (!labDir || !lab.active || d.byExtensionId === chrome.runtime.id) return;
  if (!x || x.taken) {                                           // a stray ShipHero download: no Save As window
    if (/shiphero|amazonaws/i.test(`${d.referrer || ""} ${d.url || ""}`)) chrome.downloads.cancel(d.id).catch(() => {});
    return;
  }
  x.taken = true;
  x.urls.push(d.finalUrl || d.url);
  chrome.downloads.cancel(d.id).catch(() => {});
  chrome.downloads.erase({ id: d.id }).catch(() => {});
}
// Chrome bug: while an extension listens to onDeterminingFilename, the filename it gave to downloads.download()
// is dropped (the file gets ShipHero's name and a Save As window can open). So our own downloads are named here.
const ourNames = new Map();                                      // url -> filename for downloads.download()
async function ourDownload(url, filename) {
  ourNames.set(url, filename);
  try { return await chrome.downloads.download({ url, filename, conflictAction: "overwrite", saveAs: false }); }
  finally { setTimeout(() => ourNames.delete(url), 60000); }
}
function onDetermine(item, suggest) {
  if (item.byExtensionId === chrome.runtime.id) {
    const f = ourNames.get(item.url) || ourNames.get(item.finalUrl);
    if (f) { suggest({ filename: f, conflictAction: "overwrite" }); return; }
  }
  const x = lab.expect;
  if (x && !x.taken && item.byExtensionId !== chrome.runtime.id) {
    x.taken = true;
    x.downloads.push(item.id);
    suggest({ filename: `${x.base}.${extFor(item.mime, item.filename || item.url)}`, conflictAction: "overwrite" });
    return;
  }
  suggest();
}

// clicks a button and saves whatever it gives: a new tab, a download, the page itself or a pop-up
async function clickAndSave(clickFn, base, homeUrl) {
  const created = [];
  const onTab = (t) => { if (t.openerTabId === lab.tabId || t.windowId === lab.winId) created.push(t.id); };
  chrome.tabs.onCreated.addListener(onTab);
  lab.expect = { base, downloads: [], urls: [], taken: false };
  try {
    await clickFn();
    const end = Date.now() + 20000;
    while (Date.now() < end) {
      if (lab.stopping) throw new Error("Stopped by you");
      if (lab.expect.urls.length) {                              // a cancelled ShipHero download ("Save in" folder)
        const f = await saveUrl(lab.expect.urls[0], base, "", lab.tabId);
        created.forEach((t) => chrome.tabs.remove(t).catch(() => {}));
        return f;
      }
      if (lab.expect.downloads.length) {
        const id = lab.expect.downloads[0];
        await waitDownload(id);
        created.forEach((t) => chrome.tabs.remove(t).catch(() => {}));
        const [d] = await chrome.downloads.search({ id });
        if (d) await keepPartFrom(base, d.finalUrl || d.url, lab.tabId);
        return d && d.filename ? d.filename.split(/[\\/]/).pop() : base.split("/").pop();
      }
      while (created.length) {
        const t = created.shift();
        const f = await saveFromTab(t, base);
        chrome.tabs.remove(t).catch(() => {});
        if (f) return f;
      }
      const me = await chrome.tabs.get(lab.tabId).catch(() => null);
      if (!me) throw new Error("The bot's ShipHero window was closed");
      if (me.url && me.url !== homeUrl && !/\/orders\/details\//.test(me.url) && me.status === "complete") {
        return await saveFromTab(lab.tabId, base);              // the button opened the file in the same tab
      }
      const pop = await inPage(pgModal, false).catch(() => null);
      if (pop && pop.src) {
        const f = /^https?:/i.test(pop.src) ? await saveUrl(pop.src, base, "", lab.tabId)
          : await (async () => { const got = await evalIn(lab.tabId, FETCH_EXPR(pop.src)); return saveUrl(got.data, base, got.type); })();
        await inPage(pgModal, true).catch(() => {});
        return f;
      }
      await sleep(250);
    }
    throw new Error("nothing opened or downloaded in 20 s");
  } finally {
    chrome.tabs.onCreated.removeListener(onTab);
    lab.expect = null;
  }
}

// ── the bot window ──────────────────────────────────────────────────────────
const appLogin = (url) => !String(url || "").startsWith(APP) || /\/(login|auth|signin)/i.test(String(url || ""));
async function labWaitLoaded(timeout = 45000) {
  await sleep(200);
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const t = await chrome.tabs.get(lab.tabId).catch(() => null);
    if (!t) throw new Error("The bot's ShipHero window was closed");
    if (t.status === "complete") return t;
    await sleep(250);
  }
  throw new Error("ShipHero page did not finish loading (45 s)");
}
async function labWaitLogin() {
  const t = await chrome.tabs.get(lab.tabId).catch(() => null);
  if (!t || !appLogin(t.url || t.pendingUrl)) return false;
  labLog("ShipHero asks for a login: log in to app.shiphero.com in the bot window (waiting up to 5 minutes)");
  lab.message = "Waiting for you to log in to app.shiphero.com in the bot window";
  chrome.windows.update(lab.winId, { focused: true }).catch(() => {});
  const end = Date.now() + 5 * 60000;
  while (Date.now() < end) {
    if (lab.stopping) throw new Error("Stopped by you");
    const x = await chrome.tabs.get(lab.tabId).catch(() => null);
    if (!x) throw new Error("The bot's ShipHero window was closed");
    if (!appLogin(x.url) && x.status === "complete") { labLog("Logged in"); return true; }
    await sleep(1000);
  }
  throw new Error("Not logged in to app.shiphero.com (waited 5 minutes)");
}
async function labNav(url) {
  await chrome.tabs.update(lab.tabId, { url });
  await labWaitLoaded();
  if (await labWaitLogin()) { await chrome.tabs.update(lab.tabId, { url }); await labWaitLoaded(); }
}
async function labOpenWindow(url) {
  if (lab.tabId && await chrome.tabs.get(lab.tabId).catch(() => null)) return;
  const w = await chrome.windows.create({ url, focused: true, type: "normal", state: "maximized" });
  lab.winId = w.id;
  lab.tabId = w.tabs[0].id;
  await labWaitLoaded(60000);
  await labWaitLogin();
}
async function poll(fn, ms, every = 500) {
  const end = Date.now() + ms;
  for (;;) {
    if (lab.stopping) throw new Error("Stopped by you");
    const r = await fn().catch(() => null);
    if (r || Date.now() > end) return r;
    await sleep(every);
  }
}

// ── one order ───────────────────────────────────────────────────────────────
// Manage Orders: type the order number in Search and read the order's link. The page is kept between
// orders (no reload), so finding an order takes about 1-2 s.
const onManage = (url) => /\/dashboard\/orders\/v2\/manage/i.test(String(url || ""));
async function openBySearch(rec) {
  const cfg = lab.cfg;
  const me = await chrome.tabs.get(lab.tabId).catch(() => null);
  if (!me || !onManage(me.url)) await labNav(cfg.manage_url);
  let why = "";
  const box = await poll(() => inPage(pgSearchBox, "find").catch((e) => { why = errText(e); return null; }), 30000, 300);
  if (!box) throw new Error("The Search box was not found on Manage Orders" + (why ? ` (${why})` : ""));
  const text = "#" + rec.key;
  let typed = false;
  try {
    const f = await inPage(pgSearchBox, "focus");
    if (f && f.focused) { await realTypeFocused(text); typed = true; }
  } catch (e) { labLog(`row ${rec.row}: typing with real keys failed (${errText(e)}) - typing in the page`); }
  if (!typed) await inPage(pgSearchBox, "set", text);
  const started = Date.now();
  let emptySince = 0;
  const hit = await poll(async () => {
    const r = await inPage(pgFindOrder, rec.key);
    if (r && r.found) return r;
    if (r && r.empty && Date.now() - started > 2500) { emptySince = emptySince || Date.now(); if (Date.now() - emptySince > 3000) return { found: false }; }
    else emptySince = 0;
    return null;
  }, 25000, 250);
  if (!hit || !hit.found) throw new Error(`${rec.order} not found in Manage Orders (check the filters in the Manage Orders link)`);

  if (hit.href && /\/orders\/details\//.test(hit.href)) return hit.href;
  if (hit.rowId) return `${APP}/dashboard/orders/details/${hit.rowId}`;
  // no link to read: click it like a person and see where it goes
  const before = new Set((await chrome.tabs.query({})).map((t) => t.id));
  await realClick(hit.x, hit.y);
  const url = await poll(async () => {
    const me = await chrome.tabs.get(lab.tabId);
    if (/\/orders\/details\//.test(me.url || "")) return me.url;
    const t = (await chrome.tabs.query({})).find((x) => !before.has(x.id) && /\/orders\/details\//.test(x.url || x.pendingUrl || ""));
    if (t) { chrome.tabs.remove(t.id).catch(() => {}); return t.url || t.pendingUrl; }
    return null;
  }, 15000);
  if (!url) throw new Error("Clicking the order number did not open the order");
  return url;
}

// verify = check the page shows this order number (Order Id path); null when it does not
async function openDetails(url, rec, verify) {
  await labNav(url);
  const ok = (r) => r && r.head && (r.views || r.slips) && (!verify || r.match);
  const info = await poll(async () => { const r = await inPage(pgShip, rec.key); return ok(r) ? r : null; }, 25000, 300);
  if (info) return info;
  const last = await inPage(pgShip, rec.key).catch(() => null);
  if (verify && last && !last.match) return null;
  if (!last || !last.head) throw new Error("The order page has no Shipments box (not shipped yet?)");
  throw new Error("No shipment with View / Packing Slip on this order (no label yet?)");
}

// ── fast way (same as the Selenium scripts): read the links in #shipments_ajax, download them directly ──
// Runs on the order details page. First shipment that is not "- Voided"; label = its "View" link
// (li/div[6]/a[2]), packing slip = its "Packing Slip" link (or //*[@id="order_detail_page"]/div/div[2]/div[4]/div[2]/div[1]/a[3]).
// A link whose text says Void / Report is never used.
function pgShipLinks(num, oid) {
  // oid = the order's id in the address (/dashboard/orders/details/<oid>); ShipHero may add to the address
  const where = location.pathname + location.search;
  const seen = () => ({ where, title: document.title, text: ((document.body && document.body.innerText) || "").replace(/\s+/g, " ").trim().slice(0, 140) });
  if (oid && !where.includes(oid)) return { ready: false, wrongPage: true, ...seen() };
  const norm = (s) => String(s || "").replace(/[\s#]/g, "").replace(/^0+/, "");
  const want = norm(num);
  const match = !want || [...document.querySelectorAll("a, span, td, div, strong, b")]
    .some((e) => e.children.length === 0 && e.textContent.length < 40 && norm(e.textContent) === want);
  const box = document.querySelector("#shipments_ajax") || document.querySelector("[id*='shipments' i]");
  const ul = box && (box.querySelector(":scope > ul") || box.querySelector("ul"));
  if (!ul) return { ready: false, match, box: box ? `#${box.id} (${box.innerText.replace(/\s+/g, " ").trim().slice(0, 60) || "empty"})` : "", ...seen() };
  const lis = [...ul.children].filter((e) => e.tagName === "LI");
  let li = null, voided = 0;
  for (const x of lis) {
    const sp = x.querySelector(":scope > div:nth-of-type(1) > span:nth-of-type(2)");
    const head = sp ? sp.textContent : ((x.querySelector(":scope > div") || {}).textContent || "");
    if (/-\s*Voided/i.test(head)) { voided++; continue; }
    li = x;
    break;
  }
  if (!li) return { ready: true, match, shipments: lis.length, voided, label: "", slip: "" };
  const txt = (a) => (a ? a.textContent.replace(/\s+/g, " ").trim() : "");
  const href = (a) => {
    const h = a && (a.getAttribute("href") || "").trim();
    return h && !/^(#|javascript:)/i.test(h) && !/void|report/i.test(txt(a)) ? a.href : "";
  };
  const anchors = [...li.querySelectorAll("a")];
  const label = href(anchors.find((a) => /^view$/i.test(txt(a)))) || href(li.querySelector(":scope > div:nth-of-type(6) > a:nth-of-type(2)"));
  let slip = href(anchors.find((a) => /^packing\s*slips?$/i.test(txt(a))));
  if (!slip) {
    try {
      const a = document.evaluate('//*[@id="order_detail_page"]/div/div[2]/div[4]/div[2]/div[1]/a[3]', document, null, 9, null).singleNodeValue;
      if (a && (/packing/i.test(txt(a)) || !txt(a))) slip = href(a);
    } catch (e) { /* ignore */ }
  }
  return { ready: true, match, shipments: lis.length, voided, label, slip };
}

// runs a page function in the tab. If Chrome does not let the extension read the page (Site access),
// the same function is run through the debugger instead.
async function runIn(tabId, func, ...args) {
  if (!lab.noScripting) {
    try {
      const res = await chrome.scripting.executeScript({ target: { tabId }, func, args });
      return res && res[0] ? res[0].result : null;
    } catch (e) {
      const m = errText(e);
      if (!/permission|cannot access|host/i.test(m)) throw e;
      lab.noScripting = true;
      labLog(`Chrome does not let the extension read app.shiphero.com (${m}) - reading it through the debugger instead. ` +
        "To fix: chrome://extensions > this extension > Details > Site access: On all sites (or add app.shiphero.com).");
    }
  }
  await dbgAttach(tabId);
  return evalIn(tabId, `(${func.toString()})(...${JSON.stringify(args)})`);
}
async function tabNav(tabId, url) {
  await chrome.tabs.update(tabId, { url });
  await sleep(150);
  const end = Date.now() + 45000;
  for (;;) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) throw new Error("A bot tab was closed");
    if (t.status === "complete") {
      if (appLogin(t.url)) throw new Error("ShipHero asks for a login - log in in the bot window and run again");
      return t;
    }
    if (Date.now() > end) throw new Error("ShipHero page did not finish loading (45 s)");
    await sleep(150);
  }
}
// downloads a link with your ShipHero login (Chrome's own cookies) -> <base>.pdf
async function dlLink(url, base) {
  const id = await ourDownload(url, `${base}.pdf`);
  await waitDownload(id);
  const [d] = await chrome.downloads.search({ id });
  if (d && /html/i.test(d.mime || "")) {                       // a web page came back, not the PDF
    await chrome.downloads.removeFile(id).catch(() => {});
    throw new Error("ShipHero sent a web page instead of the PDF");
  }
  await keepPartFrom(base, url);
  return d && d.filename ? d.filename.split(/[\\/]/).pop() : `${base.split("/").pop()}.pdf`;
}

// one order the fast way, in its own tab. Returns the row result; needs = kinds that must be clicked instead
async function fastOne(rec, tabId) {
  const cfg = lab.cfg;
  const byId = cfg.use_id && /^\d{5,}$/.test(String(rec.id || "").trim());
  const url = byId ? `${APP}/dashboard/orders/details/${String(rec.id).trim()}` : rec.url;
  const oid = (/\/details\/([^/?#]+)/.exec(url) || [])[1] || "";
  labSet(rec.row, { state: "running", message: "Opening the order" });
  await tabNav(tabId, url);
  let info = null, lastErr = "";
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    if (lab.stopping) throw new Error("Stopped by you");
    info = await runIn(tabId, pgShipLinks, rec.key, oid).catch((e) => { lastErr = errText(e); return null; });
    if (info && info.ready) break;
    await sleep(250);
  }
  if (!info || !info.ready) {
    // say what the bot saw, so the cause is clear
    const why = !info ? `the page could not be read (${lastErr || "no answer"})`
      : info.wrongPage ? `ShipHero went to ${info.where} instead of the order ${oid} ("${info.title}")`
      : info.box ? `the shipment box is there but has no list: ${info.box}`
      : `no #shipments_ajax on ${info.where} - page shows: "${info.text}"`;
    labLog(`row ${rec.row} ${rec.order}: ${url} - ${why}`);
    throw new Error(`No shipment list in 20 s: ${why}`);
  }
  if (byId && !info.match) return { searchAgain: true };
  if (!info.label && !info.slip && info.shipments && info.voided >= info.shipments) throw new Error(`No valid shipment (all ${info.voided} voided)`);
  if (!info.shipments) throw new Error("No shipment on this order (not shipped yet?)");

  const out = { label: "", slip: "", problems: [], needs: [] };
  const jobs = [];
  const one = (on, link, kind, dir, suffix, field, what) => {
    if (!on) return;
    if (!link) { out.needs.push(kind); return; }
    const base = `${dir}/${cleanPart(rec.key)}-${suffix}`;
    jobs.push((labDir ? saveUrl(link, base, "application/pdf", tabId) : dlLink(link, base))
      .then((f) => { out[field] = f; labLog(`row ${rec.row} ${rec.order}: ${what} saved as ${f}`); })
      .catch((e) => {
        let host = "";
        try { host = new URL(link).host; } catch (x) { host = String(link).slice(0, 40); }
        labLog(`row ${rec.row} ${rec.order}: ${what} link on ${host} failed (${errText(e)}) - will click it`);
        out.needs.push(kind);
      }));
  };
  one(cfg.labels, info.label, "view", cfg.folderL, "L", "label", "label");
  one(cfg.slips, info.slip, "slip", cfg.folderP, "P", "slip", "packing slip");
  await Promise.all(jobs);                                       // label + slip download at the same time
  return out;
}

async function labOne(rec, only) {
  const cfg = lab.cfg;
  let url = null, info = null;
  if (cfg.use_id && /^\d{5,}$/.test(String(rec.id || "").trim())) {
    url = `${APP}/dashboard/orders/details/${String(rec.id).trim()}`;
    info = await openDetails(url, rec, true).catch((e) => { labLog(`row ${rec.row}: Order Id ${rec.id}: ${errText(e)} - searching instead`); return null; });
    if (!info) { labLog(`row ${rec.row}: Order Id ${rec.id} does not open ${rec.order} - searching Manage Orders`); url = null; }
  }
  if (!info) {
    url = rec.url;                                               // found in step 1 (Manage Orders)
    if (!url) { labSet(rec.row, { message: "Searching Manage Orders" }); url = await openBySearch(rec); }
    info = await openDetails(url, rec, false);
  }
  labSet(rec.row, { message: `Order opened - ${info.views || info.slips} shipment(s)` });
  labLog(`row ${rec.row} ${rec.order}: order page ${url} · ${info.views} label button(s), ${info.slips} packing slip button(s)`);

  let kinds = [];
  if (cfg.labels) kinds.push({ kind: "view", suffix: "L", count: info.views, field: "label", what: "label", dir: cfg.folderL });
  if (cfg.slips) kinds.push({ kind: "slip", suffix: "P", count: info.slips, field: "slip", what: "packing slip", dir: cfg.folderP });
  if (only) kinds = kinds.filter((k) => only.includes(k.kind)).map((k) => ({ ...k, count: Math.min(k.count, 1) }));   // backup for the fast way
  const saved = { label: [], slip: [] }, problems = [];
  for (const k of kinds) {
    if (!k.count) { problems.push(`no ${k.what} button`); continue; }
    for (let i = 0; i < k.count; i++) {
      if (lab.stopping) throw new Error("Stopped by you");
      const base = `${k.dir}/${cleanPart(rec.key)}-${k.suffix}${i ? `-${i + 1}` : ""}`;
      try {
        const me = await chrome.tabs.get(lab.tabId);
        if (!/\/orders\/details\//.test(me.url || "")) { await labNav(url); await poll(() => inPage(pgShip, rec.key).then((r) => (r && (r.views || r.slips) ? r : null)), 25000, 300); }
        const file = await clickAndSave(async () => {
          const pos = await inPage(pgShip, rec.key, k.kind, i);
          if (!pos || pos.missing) throw new Error(`${k.what} button ${i + 1} is gone`);
          await sleep(150);
          try { await realClick(pos.x, pos.y); } catch (e) { if (!(await inPage(pgClickEl, rec.key, k.kind, i))) throw e; }
        }, base, url);
        saved[k.field].push(file);
        labLog(`row ${rec.row} ${rec.order}: ${k.what} saved as ${file}`);
      } catch (e) {
        if (lab.stopping) throw e;
        problems.push(`${k.what}${k.count > 1 ? ` ${i + 1}` : ""}: ${errText(e)}`);
        labLog(`row ${rec.row} ${rec.order}: ${k.what} failed - ${errText(e)}`);
      }
      await sleep(150);
    }
  }
  const res = { label: saved.label.join(", "), slip: saved.slip.join(", ") };
  if (problems.length) return { ...res, state: "error", message: problems.join(" · ") };
  return { ...res, state: "completed", message: "Saved" };
}

// ── the run ─────────────────────────────────────────────────────────────────
async function labStart() {
  if (lab.active) throw new Error("Already downloading.");
  if (run.active) throw new Error("The order bot is running (Run tab) - wait for it or stop it first.");
  // the files go into a folder you choose (your extension project folder): no download, no Save As window.
  // No folder yet -> the folder chooser opens now (once; Chrome remembers it).
  if (!labDir && !lab.useDownloads) {
    try { await labPickDir(); } catch (e) {
      if (e && e.name === "AbortError") throw new Error("Choose the folder to save in (your extension project folder) - click Start again");
      throw new Error(`Cannot choose a folder here (${errText(e)}) - open the bot in a full tab (⤢) and click Start there`);
    }
  }
  if (!(await labDirAllowed())) throw new Error(`Chrome did not allow writing in "${labDir.name}" - click Start again and choose Allow`);
  const ls = labCollect();
  await store.set({ lab_settings: ls });
  const s = collectSettings();
  await saveSettings(s);
  const fr = parseInt(ls.lab_from, 10), to = parseInt(ls.lab_to, 10);
  if (!Number.isFinite(fr) || !Number.isFinite(to) || fr < 1 || to < fr) throw new Error("Starting row and Ending row must be numbers, Ending row not smaller");
  if (to - fr > 2000) throw new Error("At most 2001 rows at once");
  if (!ls.lab_labels && !ls.lab_slips) throw new Error("Tick Labels and/or Packing slips");
  const folderL = cleanFolder(ls.lab_folder_l), folderP = cleanFolder(ls.lab_folder_p);
  if (ls.lab_labels && !folderL) throw new Error("Type the Labels folder name");
  if (ls.lab_slips && !folderP) throw new Error("Type the Packing slips folder name");
  // Download saves the labels and packing slips only. Merging is done by the "Merge labels & slips" button.
  const folderM = cleanFolder(ls.lab_folder_m);
  if (!/^https:\/\/app\.shiphero\.com\//.test(ls.lab_manage_url)) throw new Error("The Manage Orders link must start with https://app.shiphero.com/");
  const tab = ls.lab_tab, oc = ls.lab_order_col, ic = ls.lab_id_col;
  if (!tab || !oc) throw new Error("Fill Sub sheet name and Order number column");

  lab.log = [];
  labLog(`Reading '${tab}' rows ${fr}-${to} from the sheet (order number col ${oc}${ic ? `, Order Id col ${ic}` : ""})`);
  // the sheet script also wants a status column: the order column is passed, nothing is written
  const data = await sheetOf(s).read(tab, fr, to, oc, oc, ic);
  lab.rows = [];
  for (const it of data.items || []) {
    const num = normOrder(it.order);
    if (!num) continue;                                          // the order number is needed for the file name
    const rec = { row: parseInt(it.row, 10), order: "#" + num, key: num, id: it.id || "", state: "queued", label: "", slip: "", message: "Waiting" };
    if (it.sci) Object.assign(rec, { state: "error", message: "Order number lost its digits in the sheet (5.78E+17) - format the column as Plain text" });
    lab.rows.push(rec);
  }
  const todo = lab.rows.filter((r) => r.state === "queued");
  if (!todo.length) throw new Error("No order numbers in these rows");
  Object.assign(lab, { active: true, stopping: false, error: null, finished: null, noScripting: false, message: "Opening the ShipHero window", parts: new Map(),
    cfg: { folderL, folderP, folderM, merge: false, errCol: ls.lab_err_col, tab, orderCol: oc, sheet: sheetOf(s), parallel: Math.min(6, Math.max(1, parseInt(ls.lab_par, 10) || 3)), manage_url: ls.lab_manage_url, labels: ls.lab_labels, slips: ls.lab_slips, use_id: ls.lab_use_id } });
  labLog(`${todo.length} order(s): ${labWhere(lab.cfg)}`);
  labLoop(todo);
  return todo.length;
}

async function labLoop(todo) {
  try {
    await chrome.scripting.unregisterContentScripts({ ids: [NOPRINT_ID] }).catch(() => {});
    await chrome.scripting.registerContentScripts([{ id: NOPRINT_ID, matches: [`${APP}/*`], js: ["noprint.js"],
      runAt: "document_start", world: "MAIN", allFrames: true, persistAcrossSessions: false }]).catch((e) => labLog(`Print blocker not set: ${errText(e)}`));
    chrome.downloads.onDeterminingFilename.addListener(onDetermine);
    chrome.downloads.onCreated.addListener(onDlCreated);
    await labOpenWindow(lab.cfg.manage_url);
    // step 1: find every order on Manage Orders, one search after the other on the same page
    const byId = (r) => lab.cfg.use_id && /^\d{5,}$/.test(String(r.id || "").trim());
    const toFind = todo.filter((r) => !byId(r));
    for (let i = 0; i < toFind.length; i++) {
      if (lab.stopping) break;
      const rec = toFind[i];
      lab.message = `Finding order ${i + 1} of ${toFind.length}: ${rec.order}`;
      labSet(rec.row, { state: "running", message: "Searching Manage Orders" });
      try {
        rec.url = await openBySearch(rec);
        labSet(rec.row, { state: "queued", message: "Found" });
        labLog(`row ${rec.row} ${rec.order}: found → ${rec.url}`);
      } catch (e) {
        if (lab.stopping) break;
        labSet(rec.row, { state: "error", message: errText(e) });
        labLog(`row ${rec.row} ${rec.order}: ERROR - ${errText(e)}`);
        if (/window was closed/i.test(errText(e))) { lab.tabId = null; await labOpenWindow(lab.cfg.manage_url); }
      }
    }
    // step 2 (fast): several orders at the same time, each in its own tab: open the order, read the
    // label / packing slip links, download them. The bot tab + (parallel - 1) extra tabs.
    const go = todo.filter((r) => r.state !== "error");
    const later = [];                                            // orders that need the slow way (clicking)
    lab.tabs = [lab.tabId];
    for (let i = 1; i < Math.min(lab.cfg.parallel, go.length); i++) {
      const t = await chrome.tabs.create({ windowId: lab.winId, url: "about:blank", active: false });
      lab.tabs.push(t.id);
    }
    // Fixed order -> tab: tab 1 takes order 1, tab 2 order 2 … tab N order N, then tab 1 order N+1, tab 2 order N+2, …
    let doneCount = 0;
    const N = lab.tabs.length;
    if (go.length) labLog(`${N} tab(s): tab 1 does orders 1, ${1 + N}, …${N > 1 ? `, tab 2 does orders 2, ${2 + N}, …` : ""}`);
    const t00 = Date.now();
    await Promise.all(lab.tabs.map(async (tabId, w) => {
      await sleep(w * 300);                                      // the tabs start one after the other
      for (let k = w; k < go.length && !lab.stopping; k += N) {
        const rec = go[k];
        rec.tab = w + 1;
        const t0 = Date.now();
        lab.message = `Saving: ${doneCount} of ${go.length} done (${N} tab(s) at once)`;
        let res;
        try {
          const r = await fastOne(rec, tabId);
          if (r.searchAgain) { labLog(`row ${rec.row}: Order Id ${rec.id} does not open ${rec.order} - will search it`); rec.id = ""; rec.url = ""; later.push({ rec }); continue; }
          if (r.needs.length) { Object.assign(rec, { label: r.label, slip: r.slip }); later.push({ rec, only: r.needs }); continue; }
          res = await labFinish(rec, { state: "completed", label: r.label, slip: r.slip, message: "Saved" });
        } catch (e) {
          if (lab.stopping) break;
          if (/bot tab was closed/i.test(errText(e))) {             // this tab is gone: its orders go to step 3
            for (let j = k; j < go.length; j += N) later.push({ rec: go[j] });
            break;
          }
          res = await labFinish(rec, { state: "error", message: errText(e) });
        }
        doneCount++;
        labSet(rec.row, res);
        labLog(`tab ${w + 1} · row ${rec.row} ${rec.order}: ${res.state === "completed" ? "DONE" : "ERROR"} - ${res.message} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      }
    }));
    for (const t of lab.tabs.slice(1)) await chrome.tabs.remove(t).catch(() => {});
    lab.tabs = [lab.tabId];
    if (go.length) labLog(`Fast step: ${go.length - later.length} order(s) in ${((Date.now() - t00) / 1000).toFixed(1)} s`);

    // step 3 (slow, only when needed): click View / Packing Slip like a person
    for (let i = 0; i < later.length && !lab.stopping; i++) {
      const { rec, only } = later[i];
      lab.message = `Clicking for order ${i + 1} of ${later.length}: ${rec.order} (row ${rec.row})`;
      labSet(rec.row, { state: "running", message: only ? `Clicking ${only.map((k) => (k === "view" ? "View" : "Packing Slip")).join(" + ")}` : "Searching" });
      const t0 = Date.now();
      let res;
      try {
        if (!lab.tabId || !(await chrome.tabs.get(lab.tabId).catch(() => null))) { lab.tabId = null; await labOpenWindow(lab.cfg.manage_url); }
        let needs = only;
        if (!needs) {                                            // Order Id was wrong (or its tab closed): search if needed, then the fast way
          if (!byId(rec) && !rec.url) rec.url = await openBySearch(rec);
          const r = await fastOne(rec, lab.tabId);
          if (r.searchAgain) throw new Error(`Order Id ${rec.id} does not open ${rec.order}`);
          Object.assign(rec, { label: r.label, slip: r.slip });
          needs = r.needs;
        }
        res = needs.length ? await labOne(rec, needs) : { state: "completed", label: "", slip: "", message: "Saved" };
        res.label = [rec.label, res.label].filter(Boolean).join(", ");
        res.slip = [rec.slip, res.slip].filter(Boolean).join(", ");
        res = await labFinish(rec, res);
      } catch (e) {
        if (lab.stopping) break;
        res = await labFinish(rec, { state: "error", message: errText(e) });
      }
      labSet(rec.row, res);
      labLog(`row ${rec.row} ${rec.order}: ${res.state === "completed" ? "DONE" : "ERROR"} - ${res.message} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    }
  } catch (e) {
    if (!lab.stopping) { lab.error = errText(e); labLog(`Stopped with an error: ${lab.error}`); }
  } finally {
    chrome.downloads.onDeterminingFilename.removeListener(onDetermine);
    chrome.downloads.onCreated.removeListener(onDlCreated);
    for (const t of (lab.tabs || []).slice(1)) await chrome.tabs.remove(t).catch(() => {});
    lab.tabs = [];
    await chrome.scripting.unregisterContentScripts({ ids: [NOPRINT_ID] }).catch(() => {});
    if (lab.tabId) await dbgDetach(lab.tabId);
    lab.rows.forEach((r) => { if (["queued", "running"].includes(r.state)) Object.assign(r, { state: "pending", message: lab.stopping ? "Stopped" : "Not finished" }); });
    await labWriteErrors();
    Object.assign(lab, { active: false, stopping: false, message: "", finished: now() });
    labLog("Finished");
  }
}

// the error message of every order that failed -> the "Error column" of the sheet (red cell).
// Rows that worked are not written. Empty Error column = nothing is written.
async function labWriteErrors() {
  const c = lab.cfg;
  if (!c || !c.errCol || !c.sheet) return;
  const writes = lab.rows.filter((r) => r.state === "error")
    .map((r) => ({ row: r.row, order: r.key, value: ("error: " + (r.message || "unknown")).slice(0, 300), red: true }));
  if (!writes.length) { labLog(`Sheet: no errors to write in column ${c.errCol}`); return; }
  try {
    const out = await c.sheet.write(c.tab, c.orderCol, c.errCol, writes);
    labLog(`Sheet: ${out.written || 0} error message(s) written in column ${c.errCol}` +
      ((out.missing || []).length ? ` - not found any more: ${out.missing.join(", ")}` : ""));
  } catch (e) {
    labLog(`Sheet: could not write the error messages (${errText(e)})`);
  }
}

$("labStart").onclick = async () => {
  msg($("labMsg"), "Reading the sheet…");
  try { msg($("labMsg"), `${await labStart()} order(s) queued`, "good"); } catch (e) { msg($("labMsg"), errText(e), "err"); }
  labRender();
};
$("labStop").onclick = () => {
  if (!lab.active) return;
  lab.stopping = true;
  labLog("Stop: stopped by you");
  msg($("labMsg"), "Stopping", "good");
};
chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === lab.tabId) { lab.tabId = null; if (lab.active && !lab.stopping) { lab.stopping = true; labLog("Stop: the bot's ShipHero window was closed"); } }
});
window.addEventListener("beforeunload", (e) => { if (lab.active) { e.preventDefault(); e.returnValue = ""; } });

// start up: a print blocker left over from a panel that was closed mid-run is removed
chrome.scripting.unregisterContentScripts({ ids: [NOPRINT_ID] }).catch(() => {});
labLoadSettings().then(labRender);
