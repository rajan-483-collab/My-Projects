// Box rules - the same logic as rules.py + product_resolver.py of the Python bot.
// Order of checks: 1. your product rules  2. DRMTLGY fallback JSON  3. units rules,
// then the box prefix ("DRM ") and the built-in order-status ending (YHC / LTD / BFCM / GFS, see ORDER_STATUSES).
(function (g) {
  "use strict";

  const DEFAULT_RULES = {
    version: 1,
    box_prefix: "DRM ",
    use_fallback_json: true,
    fallback_json_scope: "all",         // all | off  ("single_line" = old setting, now read as "all")
    unit_rules: [
      { min: 1, max: 2, box: "6 x 4 x 3", note: "1 to 2 products" },
      { min: 3, max: null, box: "9.5 x 7.5 x 4", note: "above 2 products" },
    ],
    product_rules: [],
  };

  // The order status pill on the ShipHero order decides the end of the box name (built in, not editable):
  //   DRMTLGY / Priority / any other status -> "DRM <box>"            e.g. DRM 6 x 4 x 3
  //   YHC  -> "DRM <box>_Insert_YHC"     LTD  -> "DRM <box>_Insert_LTD"
  //   BFCM -> "DRM <box>_insert_Drm_bfcm"  GFS -> "DRM <box>_Insert-GFS"
  const ORDER_STATUSES = [
    { label: "YHC", contains: "yhc", suffix: "_Insert_YHC" },
    { label: "LTD", contains: "ltd", suffix: "_Insert_LTD" },
    { label: "BFCM", contains: "bfcm", suffix: "_insert_Drm_bfcm" },
    { label: "GFS", contains: "gfs", suffix: "_Insert-GFS" },
    { label: "DRMTLGY", contains: "drmtlgy", suffix: "" },
    { label: "Priority", contains: "priority", suffix: "" },
  ];
  function statusOf(status) {
    const s = String(status || "").toLowerCase();
    return ORDER_STATUSES.find((x) => s.includes(x.contains)) || { label: status ? String(status) : "Normal", suffix: "" };
  }

  const clone = (o) => JSON.parse(JSON.stringify(o));
  const int = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
  const qtyOf = (i) => Math.max(1, int(i && i.qty, 1) || 1);

  function normName(text) {
    let t = String(text == null ? "" : text).replace(/[™®©]/g, "");
    t = t.replace(/\((?:TM|R|C)\)/gi, "");
    t = t.replace(/(?<=[A-Za-z0-9])TM\b/g, "");
    t = t.replace(/\.\.\./g, "").replace(/…/g, "");
    t = t.replace(/[^\x00-\x7F]+/g, " ");
    return t.replace(/\s+/g, " ").trim().toLowerCase();
  }
  const normSku = (s) => String(s == null ? "" : s).replace(/\s+/g, "").toLowerCase();

  // ── quantity specs: "1", "2", "1 to 3", "3 or more", "*" ─────────────────────
  function qtySpecOk(spec) {
    return spec === "*" || /^\d+$/.test(spec) || /^\d+\s*to\s*\d+$/.test(spec) ||
      /^\d+\s*(\+|or more|and more|more)$/.test(spec);
  }
  function qtyMatches(spec, qty) {
    spec = String(spec == null ? "*" : spec).trim().toLowerCase();
    qty = int(qty, 1);
    if (spec === "*" || spec === "") return true;
    if (/^\d+$/.test(spec)) return qty === int(spec);
    let m = spec.match(/^(\d+)\s*to\s*(\d+)$/);
    if (m) return int(m[1]) <= qty && qty <= int(m[2]);
    m = spec.match(/^(\d+)/);
    return !!(m && qty >= int(m[1]));
  }

  // ── DRMTLGY fallback JSON resolver (product_resolver.py) ─────────────────────
  class Resolver {
    constructor(rows) {
      this.mappings = (rows || []).map((it) => ({
        item_name: String(it.item_name || "").trim(),
        sku: String(it.sku == null ? "" : it.sku).trim(),
        qty_spec: String(it.quantity == null ? "1" : it.quantity).trim().toLowerCase(),
        box_type: String(it.box_type || "").trim(),
      }));
    }
    static matchQuantity(spec, actual) {
      actual = int(actual, 1);
      spec = String(spec).toLowerCase().trim();
      if (spec === String(actual)) return true;
      if (spec.includes("to")) {
        const p = spec.split("to").map((x) => x.trim());
        if (p.length === 2 && /^\d+$/.test(p[0]) && /^\d+$/.test(p[1]) && int(p[0]) <= actual && actual <= int(p[1])) return true;
      }
      if (spec.includes("more")) {
        const n = spec.match(/\d+/);
        if (n && actual >= int(n[0])) return true;
      }
      return false;
    }
    static canonical(box) {
      if (!box) return "6 x 4 x 3";
      const b = String(box).toLowerCase().replace(/drm/g, "").trim();
      if (b.includes("11") && b.includes("4")) return "11 x 9 x 4";
      if (b.includes("11") && b.includes("3")) return "11 x 9 x 3";
      if (b.includes("9.5") || b.includes("7.5")) return "9.5 x 7.5 x 4";
      if (b.includes("6") && b.includes("4") && b.includes("3")) return "6 x 4 x 3";
      if (b.includes("small") && (b.includes("bubble") || b.includes("mailer"))) return "small bubble mailer";
      if (b.includes("large") && (b.includes("bubble") || b.includes("mailer") || b.includes("maile"))) return "Large Bubble mailer";
      if (b.includes("bubble") || b.includes("mailer")) return "Large Bubble mailer";
      return "6 x 4 x 3";
    }
    boxFor(name, quantity, sku) {
      if (!name && !sku) return null;
      const nn = normName(name);
      const ns = normSku(sku);
      const M = Resolver.matchQuantity;
      let hit = null;
      if (ns) {
        const rows = this.mappings.filter((m) => m.sku && normSku(m.sku) === ns);
        hit = (rows.find((m) => M(m.qty_spec, quantity)) || rows.find((m) => M(m.qty_spec, 1)) || {}).box_type || null;
      }
      if (!hit && !nn) return null;
      if (!hit && nn) hit = (this.mappings.find((m) => normName(m.item_name) === nn && M(m.qty_spec, quantity)) || {}).box_type || null;
      if (!hit) hit = (this.mappings.find((m) => normName(m.item_name) === nn && M(m.qty_spec, 1)) || {}).box_type || null;
      if (!hit && name && /\.\.\.|…/.test(name) && nn) {
        const c = this.mappings.filter((m) => m.item_name && normName(m.item_name).startsWith(nn));
        if (new Set(c.map((m) => normName(m.item_name))).size === 1) {
          hit = (c.find((m) => M(m.qty_spec, quantity) || M(m.qty_spec, 1)) || {}).box_type || null;
        }
      }
      return hit ? Resolver.canonical(hit) : null;
    }
    explicitQtyBox(name, sku, qty) {
      if (qty <= 1) return null;
      const ns = normSku(sku), nn = normName(name);
      for (const m of this.mappings) {
        if (String(m.qty_spec || "1").trim() === "1") continue;
        const same = (ns && m.sku && normSku(m.sku) === ns) || (nn && m.item_name && normName(m.item_name) === nn);
        if (same && Resolver.matchQuantity(m.qty_spec, qty)) return Resolver.canonical(m.box_type);
      }
      return null;
    }
    combined(items) {
      if (!items.length) return "6 x 4 x 3";
      if (items.length === 1) {
        const b = this.explicitQtyBox(items[0].name || "", items[0].sku, qtyOf(items[0]));
        if (b) return b;
      }
      const boxes = [];
      for (const it of items) {
        const b = this.boxFor(it.name || "", 1, it.sku);
        if (!b) return null;
        for (let i = 0; i < qtyOf(it); i++) boxes.push(b);
      }
      const n = (k) => boxes.filter((b) => b === k).length;
      const sbm = n("small bubble mailer"), lbm = n("Large Bubble mailer"), s6 = n("6 x 4 x 3");
      const m95 = n("9.5 x 7.5 x 4"), b3 = n("11 x 9 x 3"), b4 = n("11 x 9 x 4");
      const mail = sbm + lbm;
      if (b4 > 0) return "11 x 9 x 4";
      if (b3 >= 2) return "11 x 9 x 4";
      if (b3 === 1) return (m95 === 0 && s6 === 0 && mail === 0) ? "11 x 9 x 3" : "11 x 9 x 4";
      if (m95 >= 3) return "11 x 9 x 4";
      if (m95 === 2) return (s6 === 0 && mail === 0) ? "11 x 9 x 3" : "11 x 9 x 4";
      if (m95 === 1) {
        if (s6 >= 2) return "11 x 9 x 4";
        if (s6 === 1) return mail === 0 ? "11 x 9 x 3" : "11 x 9 x 4";
        if (mail <= 1) return "9.5 x 7.5 x 4";
        return mail === 2 ? "11 x 9 x 3" : "11 x 9 x 4";
      }
      if (s6 >= 5) return "11 x 9 x 4";
      if (s6 === 4) return mail === 0 ? "11 x 9 x 3" : "11 x 9 x 4";
      if (s6 === 3) return mail <= 1 ? "11 x 9 x 3" : "11 x 9 x 4";
      if (s6 === 2) return mail <= 1 ? "9.5 x 7.5 x 4" : (mail === 2 ? "11 x 9 x 3" : "11 x 9 x 4");
      if (s6 === 1) {
        if (mail <= 1) return "6 x 4 x 3";
        if (mail <= 3) return "9.5 x 7.5 x 4";
        return mail === 4 ? "11 x 9 x 3" : "11 x 9 x 4";
      }
      const w = lbm + sbm / 2;
      if (w <= 0.5) return sbm === 1 ? "small bubble mailer" : "6 x 4 x 3";
      if (w <= 1) return "Large Bubble mailer";
      if (w <= 3) return "6 x 4 x 3";
      if (w <= 5) return "9.5 x 7.5 x 4";
      if (w <= 6) return "11 x 9 x 3";
      return "11 x 9 x 4";
    }
  }

  // ── validation (Save rules) ──────────────────────────────────────────────────
  function validateRules(data) {
    if (!data || typeof data !== "object") throw new Error("Rules must be an object");
    const r = clone(DEFAULT_RULES);
    r.box_prefix = String(data.box_prefix == null ? r.box_prefix : data.box_prefix);
    r.use_fallback_json = data.use_fallback_json !== false;
    let scope = String(data.fallback_json_scope || "all");
    if (scope === "single_line") scope = "all";      // the one-product-line option was removed
    if (!["single_line", "all", "off"].includes(scope)) throw new Error("Box rule must be the fallback JSON file or unit rules only");
    r.fallback_json_scope = scope;
    // (the "KIT counting" setting was removed: a KIT row never counts when its items are listed)

    const units = [];
    (data.unit_rules || []).forEach((u, i) => {
      const box = String(u.box || "").trim();
      if (!box) throw new Error(`Units rule ${i + 1}: box is empty`);
      const mn = u.min === "" || u.min == null ? 1 : parseInt(u.min, 10);
      const mx = [null, undefined, "", "*"].includes(u.max) ? null : parseInt(u.max, 10);
      if (!Number.isFinite(mn) || (mx !== null && !Number.isFinite(mx))) throw new Error(`Units rule ${i + 1}: min / max must be numbers (max empty = no limit)`);
      if (mx !== null && mx < mn) throw new Error(`Units rule ${i + 1}: max (${mx}) is smaller than min (${mn})`);
      units.push({ min: mn, max: mx, box, note: String(u.note || "") });
    });
    if (!units.length) throw new Error("At least one units rule is needed");
    r.unit_rules = units.sort((a, b) => a.min - b.min);

    r.product_rules = (data.product_rules || []).map((p, i) => {
      const match = String(p.match || "sku");
      if (!["sku", "name", "name_contains"].includes(match)) throw new Error(`Product rule ${i + 1}: match must be sku, name or name_contains`);
      const value = String(p.value || "").trim(), box = String(p.box || "").trim();
      if (!value || !box) throw new Error(`Product rule ${i + 1}: product and box are both needed`);
      const qty = String(p.qty || "*").trim().toLowerCase();
      if (!qtySpecOk(qty)) throw new Error(`Product rule ${i + 1}: quantity '${qty}' - use 1, 2, '1 to 3', '3 or more' or *`);
      const sc = String(p.scope || "only");
      if (!["only", "contains"].includes(sc)) throw new Error(`Product rule ${i + 1}: scope must be only or contains`);
      return { match, value, qty, scope: sc, box, note: String(p.note || ""), enabled: p.enabled !== false };
    });

    delete r.status_suffix;          // built in now (ORDER_STATUSES)
    return r;
  }

  // ── box for one order ────────────────────────────────────────────────────────
  // items: [{name, sku, qty, kit}]  (KIT component rows are plain rows with kit=false)
  // A KIT row counts 0: its items (the rows below it) are what gets packed. Only when an order
  // has KIT rows and nothing else are the KIT rows counted.
  function splitItems(items) {
    const kits = items.filter((i) => i.kit), plain = items.filter((i) => !i.kit);
    const lines = plain.length ? plain : kits;
    return { lines, units: lines.reduce((a, i) => a + qtyOf(i), 0) };
  }
  function ruleHit(rule, item) {
    if (rule.match === "sku") return normSku(item.sku) === normSku(rule.value);
    if (rule.match === "name") return normName(item.name) === normName(rule.value);
    return normName(item.name).includes(normName(rule.value));
  }

  function resolveBox(items, status, rules, fallbackRows) {
    rules = Object.assign(clone(DEFAULT_RULES), rules || {});
    const { lines, units } = splitItems(items);
    let base = null, why = "";

    for (const [idx, r] of (rules.product_rules || []).entries()) {
      if (r.enabled === false) continue;
      const hits = lines.filter((i) => ruleHit(r, i));
      if (!hits.length) continue;
      if ((r.scope || "only") === "only" && lines.length !== 1) continue;
      const q = hits.reduce((a, i) => a + qtyOf(i), 0);
      if (qtyMatches(r.qty || "*", q)) {
        base = r.box; why = `product rule ${idx + 1} (${r.match} '${r.value}', qty ${r.qty || "*"})`;
        break;
      }
    }

    const scope = rules.use_fallback_json !== false ? (rules.fallback_json_scope || "all") : "off";
    if (base === null && scope !== "off" && fallbackRows && fallbackRows.length) {
      const res = new Resolver(fallbackRows);
      if (scope === "single_line" && lines.length === 1) {
        const it = lines[0], q = qtyOf(it);
        const b = q === 1 ? res.boxFor(it.name || "", 1, it.sku) : res.explicitQtyBox(it.name || "", it.sku, q);
        if (b) { base = b; why = `DRMTLGY fallback JSON (${q} x ${it.sku || it.name})`; }
      } else if (scope === "all") {
        const b = res.combined(lines);
        if (b) { base = b; why = "DRMTLGY fallback JSON (combined formula)"; }
      }
    }

    if (base === null) {
      for (const r of rules.unit_rules || []) {
        const mx = [null, undefined, ""].includes(r.max) ? null : int(r.max);
        if (units >= int(r.min, 1) && (mx === null || units <= mx)) {
          base = r.box; why = `units rule ${mx === null ? r.min + "+" : r.min + "-" + mx} (${units} unit(s))`;
          break;
        }
      }
    }
    if (base === null) throw new Error(`No rule gives a box for ${units} unit(s) - add a units rule`);

    const prefix = rules.box_prefix || "";
    let full = prefix && base.toLowerCase().startsWith(prefix.trim().toLowerCase()) ? base : `${prefix}${base}`;
    const st = statusOf(status);
    if (st.suffix) {
      full += st.suffix;
      why += ` + ${st.label} order -> '${st.suffix}'`;
    }
    return { box: full, base, units, rule: why, statusLabel: st.label };
  }

  // "2 x 5503", "1 x Peptide Night Cream", "1 x 2471 kit" -> items (Test the rules)
  function parseTestItems(text) {
    const items = [];
    for (let line of String(text || "").split(/\r?\n/)) {
      line = line.trim();
      if (!line) continue;
      const kit = /\(?\bkit\)?\s*$/i.test(line);
      line = line.replace(/\(?\bkit\)?\s*$/i, "").trim();
      const m = line.match(/^(\d+)\s*[x*×]\s*(.+)$/i);
      const qty = m ? int(m[1], 1) : 1, prod = m ? m[2].trim() : line;
      const isSku = /^[A-Za-z]{0,3}-?\d[\w-]*$/.test(prod);
      items.push({ qty, sku: isSku ? prod : "", name: isSku ? "" : prod, kit });
    }
    if (!items.length) throw new Error("Type at least one product line, e.g. 2 x 5503");
    return items;
  }

  g.SOBRules = { DEFAULT_RULES, ORDER_STATUSES, statusOf, validateRules, resolveBox, parseTestItems, normName, normSku, Resolver };
})(typeof self !== "undefined" ? self : this);
