'use strict';
/* Splash: animation per DESIGN.md §5; bar and status move only on real startup steps from main. */
(() => {
  const q = new URLSearchParams(location.search);
  const body = document.body, sp = document.getElementById('splash');
  body.dataset.theme = q.get('theme') || 'graphite';
  body.dataset.accent = q.get('accent') || 'amber';
  document.documentElement.style.setProperty('--text-scale', q.get('scale') || '1');
  const bar = document.getElementById('sbar'), status = document.getElementById('sstatus');

  function play() { sp.className = 'splash'; void sp.offsetWidth; sp.classList.add('play'); }
  document.fonts.ready.then(play);

  window.tape.onSplash(msg => {
    if (msg.pct != null) bar.style.width = msg.pct + '%';
    if (msg.text) status.textContent = msg.text;
    if (msg.fade) sp.classList.add('gone');
    if (msg.error) {
      document.getElementById('serrText').textContent = msg.error.human;
      sp.classList.add('failed');
      document.getElementById('splashRetry').focus();
    }
  });

  function retry() {
    bar.style.width = '0'; status.textContent = 'Starting…';
    play();
    window.tape.splashRetry();
  }
  document.getElementById('splashRetry').addEventListener('click', retry);
  document.getElementById('splashCopy').addEventListener('click', () => window.tape.diagnostics().then(() => {
    document.querySelector('#splashCopy span').textContent = 'Copied';
  }));
  document.addEventListener('keydown', e => { if (e.key === 'Enter' && sp.classList.contains('failed')) { e.preventDefault(); retry(); } });
})();
