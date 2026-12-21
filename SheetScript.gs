/**
 * Single Orders Sheet Bot  ->  Google Sheet   (script version 1)
 *
 * SET UP ONCE
 *   1. Open the spreadsheet (e.g. DRMTLGY_SHIPHERO) > Extensions > Apps Script.
 *   2. Make a NEW script file (+ > Script), name it "SingleOrdersBot", paste this whole file, Save.
 *      (If the project already has a doPost - e.g. the ShipCube Bot script - make a separate
 *       Apps Script project instead: script.google.com > New project, paste this file there.
 *       It works on any spreadsheet from its link.)
 *   3. Deploy > New deployment > type "Web app"
 *        Execute as: Me      Who has access: Anyone
 *      Deploy, allow the permissions, copy the Web app URL (https://script.google.com/macros/s/.../exec).
 *   4. In the bot page > Settings: paste the URL, the password below and the spreadsheet link,
 *      click "Test connection".
 *   After changing this file: Deploy > Manage deployments > edit (pencil) > Version: New version > Deploy.
 *
 * WHAT IT DOES
 *   soTabs  : list of the tabs (sub sheets) of the spreadsheet
 *   soRead  : rows from..to of one tab: order number + status (+ order id)
 *   soWrite : writes "completed" / "error: ..." in the status column. Before writing it checks the
 *             order number is still on that row (if rows were moved it finds the new row).
 *             Error cells turn red; the red is removed when the order is completed later.
 *   Columns can be letters (B, C, PS) or the heading text in the first 5 rows (Order Number, STATUS).
 */

const SCRIPT_VERSION = 1;
const TOKEN = 'shipcube';          // password - must match "Password" in the bot's Settings
const SO_RED = '#ff0000';

function doGet() { return reply({ ok: true, version: SCRIPT_VERSION, info: 'Single Orders Sheet Bot script - use POST' }); }

function doPost(e) {
  try {
    const data = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (data.token !== TOKEN) return reply({ ok: false, error: 'Wrong password (TOKEN in the sheet script)' });
    if (data.action === 'version' || data.action === 'ping') return reply({ ok: true, version: SCRIPT_VERSION });
    if (data.action === 'soTabs') {
      const ss = openSs_(data);
      return reply({ ok: true, version: SCRIPT_VERSION, file: ss.getName(),
        tabs: ss.getSheets().filter(function (x) { return !x.isSheetHidden(); })
          .map(function (x) { return { name: x.getName(), gid: String(x.getSheetId()) }; }) });
    }
    if (data.action === 'soRead' || data.action === 'soWrite') return reply(singleOrders_(data));
    return reply({ ok: false, error: 'Unknown action ' + data.action });
  } catch (err) {
    return reply({ ok: false, error: String(err && err.message || err) });
  }
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function openSs_(data) {
  if (data.ss) return SpreadsheetApp.openByUrl(String(data.ss));
  const a = SpreadsheetApp.getActiveSpreadsheet();
  if (!a) throw new Error('No spreadsheet link given (bot Settings > Spreadsheet link)');
  return a;
}

function soSheet_(data) {
  const ss = openSs_(data);
  if (data.tab) {
    const want = String(data.tab).trim().toLowerCase();
    const t = ss.getSheets().filter(function (x) { return x.getName().trim().toLowerCase() === want; })[0];
    if (!t) throw new Error('Sub sheet "' + data.tab + '" not found');
    return t;
  }
  const gid = (String(data.ss || '').match(/[#&?]gid=(\d+)/) || [])[1];
  if (gid) { const g = ss.getSheets().filter(function (x) { return String(x.getSheetId()) === gid; })[0]; if (g) return g; }
  return ss.getSheets()[0];
}

function colLetter_(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
function soKey_(v) { return String(v == null ? '' : v).replace(/^#+/, '').replace(/\s+/g, '').toUpperCase(); }

// "C" / "PS" -> column number; "STATUS" / "Order Number" -> column of that heading (first 5 rows)
function colOf_(sh, spec) {
  const s = String(spec || '').trim();
  if (!s) return 0;
  if (/^[A-Za-z]{1,3}$/.test(s)) {
    const u = s.toUpperCase(); let n = 0;
    for (let i = 0; i < u.length; i++) n = n * 26 + (u.charCodeAt(i) - 64);
    return n;
  }
  const H = function (v) { return String(v).toLowerCase().replace(/[_\s]+/g, ' ').trim(); };
  const want = H(s);
  const hr = Math.min(5, Math.max(sh.getLastRow(), 1)), lc = Math.max(sh.getLastColumn(), 1);
  const grid = sh.getRange(1, 1, hr, lc).getDisplayValues();
  for (let r = 0; r < grid.length; r++) for (let c = 0; c < grid[r].length; c++) if (H(grid[r][c]) === want) return c + 1;
  throw new Error('Column "' + s + '" not found (use a letter like C, or the heading text in the first 5 rows)');
}

function singleOrders_(data) {
  const sh = soSheet_(data);
  const oc = colOf_(sh, data.orderCol), sc = colOf_(sh, data.statusCol), ic = colOf_(sh, data.idCol);
  if (!oc || !sc) return { ok: false, error: 'Order number column and Status column are needed' };
  const cols = { order: colLetter_(oc), status: colLetter_(sc), id: ic ? colLetter_(ic) : '' };
  const last = sh.getLastRow();

  if (data.action === 'soRead') {
    const from = Math.max(1, parseInt(data.from, 10) || 1);
    const to = Math.min(last, parseInt(data.to, 10) || last);
    if (to < from) return { ok: true, items: [], sheet: sh.getName(), last: last, cols: cols };
    const n = to - from + 1;
    const ord = sh.getRange(from, oc, n, 1).getDisplayValues();
    const st = sh.getRange(from, sc, n, 1).getDisplayValues();
    const ids = ic ? sh.getRange(from, ic, n, 1).getDisplayValues() : null;
    const items = [];
    for (let i = 0; i < n; i++) {
      const o = String(ord[i][0]).trim();
      const id = ids ? String(ids[i][0]).trim() : '';
      if (!o && !id) continue;
      if (/^order\s*(number|no|id|#)/i.test(o)) continue;          // a heading row
      items.push({ row: from + i, order: o, id: /^\d{5,}$/.test(id) ? id : '', status: String(st[i][0]).trim(), sci: /e\+\d+$/i.test(o) });
    }
    return { ok: true, version: SCRIPT_VERSION, items: items, sheet: sh.getName(), last: last, cols: cols, file: sh.getParent().getName() };
  }

  // soWrite
  const writes = data.writes || [];
  if (!writes.length) return { ok: true, written: 0 };
  const col = sh.getRange(1, oc, Math.max(last, 1), 1).getDisplayValues();
  const where = {};
  for (let i = 0; i < col.length; i++) { const k = soKey_(col[i][0]); if (k && !(k in where)) where[k] = i + 1; }
  const moved = [], missing = [], byRow = {};
  writes.forEach(function (w) {
    let r = parseInt(w.row, 10) || 0;
    const k = soKey_(w.order);
    if (k && (!r || soKey_((col[r - 1] || [''])[0]) !== k)) {
      if (where[k]) { moved.push(r + '->' + where[k]); r = where[k]; } else { missing.push(w.order); return; }
    }
    if (!r) return;
    byRow[r] = { v: w.value, red: !!(w.red || /^error\b/i.test(String(w.value))) };
  });
  const rows = Object.keys(byRow).map(Number).sort(function (a, b) { return a - b; });
  rows.forEach(function (r) {
    const cell = sh.getRange(r, sc);
    cell.setValue(byRow[r].v);
    const bg = String(cell.getBackground()).toLowerCase();
    if (byRow[r].red) { if (bg !== SO_RED) cell.setBackground(SO_RED); }
    else if (bg === SO_RED) cell.setBackground(null);
  });
  return { ok: true, written: rows.length, moved: moved, missing: missing };
}
