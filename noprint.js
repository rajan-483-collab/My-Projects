// Registered only while "Download labels & slips" runs (labels.js): stops app.shiphero.com pages and the
// windows they open from showing Chrome's print dialog, which would block saving the label / packing slip.
(function () {
  try {
    window.print = function () {};
    const open = window.open;
    window.open = function () {
      const w = open.apply(this, arguments);
      try { if (w) w.print = function () {}; } catch (e) { /* other origin */ }
      return w;
    };
  } catch (e) { /* ignore */ }
})();
