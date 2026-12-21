// Dark / light mode: one moon button switches between them. Loaded in <head> so the page never
// flashes in the wrong colours. Until you click it, the page follows your Windows / Chrome setting.
(function () {
  const KEY = "sob_theme";
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  let current = null;      // used when localStorage is not available
  const saved = () => { try { return localStorage.getItem(KEY) || current; } catch (e) { return current; } };
  const theme = () => { const s = saved(); return s === "dark" || s === "light" ? s : (media.matches ? "dark" : "light"); };
  function apply() {
    const t = theme();
    document.documentElement.dataset.theme = t;
    const b = document.getElementById("themeBtn");
    if (b) {
      b.classList.toggle("active", t === "dark");
      b.title = t === "dark" ? "Switch to light mode" : "Switch to dark mode";
      b.setAttribute("aria-pressed", String(t === "dark"));
    }
  }
  apply();
  media.addEventListener("change", apply);
  document.addEventListener("DOMContentLoaded", () => {
    const b = document.getElementById("themeBtn");
    if (b) b.addEventListener("click", () => {
      current = theme() === "dark" ? "light" : "dark";
      try { localStorage.setItem(KEY, current); } catch (e) { /* ignore */ }
      apply();
    });
    apply();
  });
})();
