// Runs before first paint so a saved Day choice does not flash Night first.
try {
  if (localStorage.getItem('lv-mode') === 'day') document.documentElement.dataset.mode = 'day';
} catch (e) { /* storage blocked: stay on Night */ }
