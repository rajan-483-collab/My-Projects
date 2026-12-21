// Google Sheet access through the Apps Script web app (SheetScript.gs) - same actions as sheet_client.py.
(function (g) {
  "use strict";
  class SheetClient {
    constructor(webappUrl, token, spreadsheetUrl) {
      this.url = String(webappUrl || "").trim();
      this.token = String(token || "").trim();
      this.ss = String(spreadsheetUrl || "").trim();
      if (!this.url) throw new Error("Google Sheet web app link is empty (Settings)");
      if (!this.url.startsWith("https://script.google.com/")) throw new Error("The web app link must start with https://script.google.com/");
    }
    async call(action, extra = {}, timeout = 60000) {
      const body = { token: this.token, action };
      if (this.ss) body.ss = this.ss;
      for (const [k, v] of Object.entries(extra)) if (v !== null && v !== undefined && v !== "") body[k] = v;
      let last = null;
      for (let i = 0; i < 3; i++) {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), timeout);
        let r, text;
        try {
          r = await fetch(this.url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" },
            body: JSON.stringify(body), redirect: "follow", signal: ctl.signal });
          text = await r.text();
        } catch (e) {
          last = `cannot reach the sheet script: ${e.name === "AbortError" ? "timed out" : e.message}`;
          continue;
        } finally { clearTimeout(timer); }
        if (!r.ok) { last = `sheet script answered HTTP ${r.status}`; continue; }
        let data;
        try { data = JSON.parse(text); } catch (e) {
          if (text.includes("accounts.google.com") || text.includes("Sign in")) {
            throw new Error("The web app asks for a Google sign-in: deploy it with 'Who has access: Anyone'");
          }
          throw new Error(`sheet script did not answer JSON: ${text.slice(0, 200).replace(/\n/g, " ")}`);
        }
        if (!data.ok) {
          const err = data.error || "unknown error";
          if (err.includes("busy")) { last = err; continue; }
          throw new Error(err);
        }
        return data;
      }
      throw new Error(last || "sheet script did not answer");
    }
    tabs() { return this.call("soTabs"); }
    read(tab, from, to, orderCol, statusCol, idCol) {
      return this.call("soRead", { tab, from: Number(from), to: Number(to), orderCol, statusCol, idCol }, 90000);
    }
    write(tab, orderCol, statusCol, writes) {
      if (!writes.length) return Promise.resolve({ written: 0 });
      return this.call("soWrite", { tab, orderCol, statusCol, writes });
    }
  }
  g.SheetClient = SheetClient;
})(self);
