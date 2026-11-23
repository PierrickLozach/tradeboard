// Applied before the page draws, so there is no white flash in dark mode.
// Stored choice: localStorage tb.theme = "light" | "dark"; no value = follow the system.
(function () {
  try { var t = localStorage.getItem('tb.theme'); if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; } catch (e) {}
})();
