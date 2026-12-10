// 아이콘 주입 + 입자 캔버스 마운트 + 실제 음성 데모
const IC = {
  mic: '<path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"/><path d="M19 11a7 7 0 0 1-14 0M12 18v3"/>',
  kbd: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  send: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  pause: '<rect x="7" y="5" width="3.5" height="14" rx="1"/><rect x="13.5" y="5" width="3.5" height="14" rx="1"/>',
  back15: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  fwd15: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  chev: '<path d="m15 18-6-6 6-6"/>',
  cc: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 10.5a2 2 0 1 0 0 3M16 10.5a2 2 0 1 0 0 3"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
};
document.querySelectorAll('[data-ic]').forEach(el => {
  el.insertAdjacentHTML('afterbegin', `<svg class="ic${el.classList.contains('s') ? ' s' : ''}" viewBox="0 0 24 24" aria-hidden="true">${IC[el.dataset.ic]}</svg>`);
});

const engines = [];
document.querySelectorAll('canvas.pf').forEach((cv, i) => {
  const d = cv.dataset;
  engines.push(MBWaves.mount(cv, { variant: d.v || 'ripple', mode: d.mode, scale: +d.scale || 1, breath: d.breath === '1', calm: d.calm === '1', seed: i * 3 + 1 }));
});
const live = engines.filter(e => !e.breath);
const btn = document.getElementById('playAi'), au = document.getElementById('aiAudio'), st = document.getElementById('demoState');
btn.addEventListener('click', () => {
  if (!au.paused) { au.pause(); return; }
  const lv = MBWaves.audioLevel(au); live.forEach(e => e.setSource(lv));
  au.play(); btn.textContent = '❚❚ 멈추기'; st.textContent = '시험 대화 v2 실제 음성 크기로 움직이는 중';
});
au.addEventListener('pause', () => { btn.textContent = '▶ 실제 대화 음성으로 움직여 보기'; st.textContent = '말소리를 흉내 낸 가상 음량으로 움직이는 중'; live.forEach(e => e.setSource(null)); });
