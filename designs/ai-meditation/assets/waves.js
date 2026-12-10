/* MIND BREEZE AI — 음성 반응 입자 3종 (시안용)
 * 공통 원칙
 *  - 조용할 때: 아주 작은 흔들림만(살짝 숨 쉬는 느낌)
 *  - 목소리가 나면: 진폭이 크게 출렁이고, 그 출렁임이 중심에서 바깥으로 '전해져' 퍼진다
 *    (음량 기록을 거리만큼 늦춰 읽음 → 방금 낸 소리가 물결처럼 번져 나감)
 *  - AI가 말함=라벤더, 내가 말함=민트, 준비 중=느린 호흡(6초 주기)
 * 종류: ribbon(가로 물결 리본) / orb(숨 쉬는 입자 구) / ripple(수면 동심원)
 */
(function () {
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const mix = (a, b, k) => a + (b - a) * k;
  function rng(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }

  // 말소리 흉내 가상 음량: 음절 ~5Hz, 구절 1.4~3s, 쉼 .4~1.2s
  function speechSim(seed, quiet = false) {
    const r = rng(seed * 31 + 7); const segs = []; let t = 0;
    while (t < 600) { const on = 1.4 + r() * 1.8; segs.push([t, t + on, .6 + r() * .4]); t += on + .4 + r() * .8; }
    const syl = Array.from({ length: 4000 }, () => .45 + r() * .55);
    return (time) => {
      const tt = time % 600; const s = segs.find(([a, b]) => tt >= a && tt < b);
      if (!s) return 0;
      const [a, b, amp] = s, edge = clamp((tt - a) / .12) * clamp((b - tt) / .2);
      const k = Math.floor(tt * 5.2), ph = tt * 5.2 - k;
      const v = Math.pow(Math.sin(Math.PI * ph), .7) * syl[k % 4000];
      return (quiet ? .35 : 1) * clamp(amp * edge * (.3 + .7 * v));
    };
  }
  let actx = null;
  function audioLevel(el) {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    if (!el._an) { const s = actx.createMediaElementSource(el); el._an = actx.createAnalyser(); el._an.fftSize = 1024; s.connect(el._an); el._an.connect(actx.destination); }
    const an = el._an, buf = new Float32Array(an.fftSize); if (actx.state === 'suspended') actx.resume();
    return () => { an.getFloatTimeDomainData(buf); let s = 0; for (const v of buf) s += v * v; return clamp((20 * Math.log10(Math.sqrt(s / buf.length) + 1e-6) + 46) / 34); };
  }

  const PAL = {
    speak: [[250, 247, 243], [226, 204, 252], [178, 132, 242]],
    listen: [[250, 247, 243], [198, 242, 229], [90, 224, 196]],
  };

  function build(o, r) {
    const P = [];
    const sz = () => (r() < .05 ? 2.6 + r() * 2 : .7 + r() * .9);
    const c = () => (r() < .45 ? 0 : r() < .75 ? 1 : 2);
    if (o.variant === 'ribbon') {
      const lanes = 9, n = o.count || 2200;
      for (let i = 0; i < n; i++) { const lane = i % lanes; P.push({ u: r() * 2 - 1, v: lane / (lanes - 1) * 2 - 1, ph: r() * 6.283, sz: sz(), a: .35 + r() * .55, c: c() }); }
    } else if (o.variant === 'orb') {
      const n = o.count || 1800, g = Math.PI * (3 - Math.sqrt(5));
      for (let i = 0; i < n; i++) { const y = 1 - (i + .5) / n * 2, rr = Math.sqrt(1 - y * y), th = g * i; P.push({ x: Math.cos(th) * rr, y, z: Math.sin(th) * rr, ph: r() * 6.283, sz: sz(), a: .45 + r() * .5, c: c() }); }
    } else {
      const rings = 26;
      for (let k = 0; k < rings; k++) { const rad = .06 + k / (rings - 1) * .94, m = Math.round(28 + 140 * rad);
        for (let i = 0; i < m; i++) P.push({ rad: rad + (r() - .5) * .012, th: (i + r() * .6) / m * 6.283, ph: r() * 6.283, sz: sz(), a: .4 + r() * .5, c: c() }); }
    }
    return P;
  }

  function mount(canvas, opt = {}) {
    const o = Object.assign({ variant: 'ribbon', mode: 'speak', scale: 1, calm: false, breath: false, seed: 7 }, opt);
    const ctx = canvas.getContext('2d'); const r = rng(o.seed * 977 + 13); const P = build(o, r);
    let W = 0, H = 0, dpr = 1, level = 0, mk = o.mode === 'listen' ? 1 : 0, raf = 0, still = false, fixed = null;
    let src = speechSim(o.seed, o.calm); const t0 = performance.now();
    const HN = 240, hist = new Float32Array(HN); let hi = 0;
    const past = sec => hist[(hi - Math.min(HN - 1, Math.round(sec * 60)) + HN) % HN];
    function resize() { const b = canvas.getBoundingClientRect(); dpr = Math.min(2, devicePixelRatio || 1); W = b.width; H = b.height; canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
    resize(); addEventListener('resize', resize);
    const col = (c, k) => { const A = PAL.speak[c], B = PAL.listen[c]; return `${mix(A[0], B[0], k) | 0},${mix(A[1], B[1], k) | 0},${mix(A[2], B[2], k) | 0}`; };
    function dot(x, y, s, a, rgb) {
      if (a < .012) return;
      if (s > 2.2) { ctx.fillStyle = `rgba(${rgb},${a * .28})`; ctx.beginPath(); ctx.arc(x, y, s * .5, 0, 6.283); ctx.fill(); }
      else { ctx.fillStyle = `rgba(${rgb},${a})`; ctx.fillRect(x - s / 2, y - s / 2, s, s); }
    }
    function frame(now) {
      const t = (now - t0) / 1000;
      let target;
      if (fixed !== null) target = fixed;
      else if (o.breath) target = .1 + .14 * (.5 - .5 * Math.cos(t * 6.283 / 6));      // 6초 호흡
      else if (o.mode === 'idle') target = .02;
      else target = src(t);
      level += (target - level) * (target > level ? .35 : .06);
      hist[hi = (hi + 1) % HN] = level;
      mk += ((o.mode === 'listen' ? 1 : 0) - mk) * .06;
      const L = level, cx = W / 2, cy = H / 2, rgbs = [col(0, mk), col(1, mk), col(2, mk)];
      const VA = o.calm ? .45 : 1;                       // 목소리 반응 세기
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H); ctx.globalCompositeOperation = 'lighter';
      const R0 = Math.min(W, H * 1.6) * .42 * o.scale;
      const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, R0 * (1 + .4 * L));
      gr.addColorStop(0, `rgba(${rgbs[1]},${.06 + .14 * L})`); gr.addColorStop(1, 'rgba(0,0,0,0)'); ctx.fillStyle = gr; ctx.fillRect(0, 0, W, H);

      if (o.variant === 'ribbon') {
        const HW = W * .5, A = H * .5 * o.scale;
        for (const p of P) {
          const env = Math.exp(-2.4 * p.u * p.u) * clamp((1 - Math.abs(p.u)) * 4), d = past(Math.abs(p.u) * 1.1) * VA;        // 중심→양끝으로 번짐
          const base = .07 * Math.sin(p.u * 3.2 - t * .55 + p.v * .5);                         // 평소: 느린 작은 물결
          const voice = d * (.62 * Math.sin(p.u * 5.4 - t * 2.4 + p.v * .7) + .16 * Math.sin(p.u * 15 - t * 7 + p.ph * .2));
          const y = cy + env * A * (base + voice) + p.v * A * env * (.05 + .16 * d);
          const x = cx + p.u * HW + Math.sin(t * .5 + p.ph) * 1.5;
          dot(x, y, p.sz, p.a * Math.pow(env, .6) * (1 - .45 * Math.abs(p.v)) * (.65 + .5 * d), rgbs[p.c]);
        }
      } else if (o.variant === 'orb') {
        const R = Math.min(W, H) * .36 * o.scale, ry = t * .18, cr = Math.cos(ry), sr = Math.sin(ry), tl = .35, ct = Math.cos(tl), st = Math.sin(tl);
        const breathe = 1 + .02 * Math.sin(t * .9);
        for (const p of P) {
          let x = p.x * cr + p.z * sr, z = -p.x * sr + p.z * cr, y = p.y;
          const y2 = y * ct - z * st; z = y * st + z * ct; y = y2;
          const d = past((1 - p.y) * .45) * VA;                                                   // 아래→위로 번짐
          const n = .6 * Math.sin(3.2 * p.y - t * 3.4 + 1.3 * Math.sin(2 * p.x + t * .7)) + .4 * Math.sin(2 * p.x + 1.6 * p.z - t * 1.9);
          const k = breathe * (1 + .012 * Math.sin(t * .8 + p.ph) + d * (.1 + .2 * n));
          const pz = 1 / (1.9 - z * .55), X = cx + x * R * k * pz * 1.5, Y = cy + y * R * k * pz * 1.5;
          dot(X, Y, p.sz * (.7 + .5 * (z + 1) / 2), p.a * (.22 + .78 * (z + 1) / 2), rgbs[p.c]);
        }
      } else {
        const RX = W * .46 * o.scale, RZ = H * .2 * o.scale, HH = H * .55;
        for (const p of P) {
          const d = past(p.rad * 1.3) * VA;                                                        // 중심→바깥 동심원
          const h = .025 * Math.sin(p.rad * 8 - t * 1.1 + p.th * 0) + d * .3 * Math.sin(p.rad * 16 - t * 6) * (1 - .55 * p.rad) * clamp(p.rad / .3);
          const X = cx + Math.cos(p.th) * p.rad * RX, Z = Math.sin(p.th) * p.rad;
          const Y = cy + Z * RZ - h * HH;
          const fade = Math.pow(1 - p.rad, .55) * (.55 + .45 * (Z + 1) / 2);
          dot(X, Y, p.sz * (.8 + .4 * (Z + 1) / 2), p.a * fade * (.7 + .5 * d), rgbs[p.c]);
        }
      }
      ctx.globalCompositeOperation = 'source-over';
      canvas.dataset.level = L.toFixed(2);
      if (!still) raf = requestAnimationFrame(frame);
    }
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) still = true;
    raf = requestAnimationFrame(frame);
    return { setSource(fn) { src = fn || speechSim(o.seed, o.calm); }, setFixed(v) { fixed = v; }, mode: o.mode, breath: o.breath };
  }
  window.MBWaves = { mount, audioLevel, speechSim };
})();
