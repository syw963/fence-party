// 배경음악 연주기. 소리 파일 없이 악기 소리를 코드로 만들어서 악보(bgm-songs.js)를 연주해요.
// 페인트볼 · 범퍼 · 펜싱이 같은 파일을 하나씩 가지고 있어요. 고치면 세 저장소에 똑같이 넣어 주세요. (곡은 게임마다 다름)
//
// 짜임
//   1) 악기: 음 하나하나의 소리를 숫자로 계산해 짧은 소리 조각으로 만들어 둠. 뒤에서 도는 일꾼(Web Worker)이 하니까 화면이 안 멈춤
//   2) 악보 읽기: 글자로 적은 악보 → 마디마다 "언제 · 어떤 악기 · 어떤 음"
//   3) 연주: 만들어 둔 조각을 제시간에 틀기만 함. 음 하나에 노드 두 개라 폰에서 3D 게임과 같이 돌려도 가벼움
//
// 쓰는 법 (게임 화면)
//   BGM.setup({ songs, key, trim, lite, pauseHidden })  맨 처음 한 번. key: 음악 크기를 저장할 이름, trim: 전체 크기, lite: 울림 끔(폰), pauseHidden: 화면을 가리면 멈춤(폰)
//   BGM.start(ctx)          소리가 허락된 뒤(화면을 한 번 누른 뒤) 효과음과 같은 AudioContext를 넘겨 줌. 여러 번 불러도 됨
//   BGM.auto(cb)            누르지 않아도 소리가 허락된 상태면(허브에서 넘어온 경우 등) cb(ctx)를 부름
//   BGM.scene('play', { at: 'A', fade: 0.1, wait: 0 })   곡 바꾸기. 같은 곡이면 아무 일도 안 함(at을 주면 그 절부터 다시). null이면 끔
//   BGM.load('play')        곧 쓸 곡을 미리 준비 (안 불러도 되지만, 부르면 곡이 바로 시작됨)
//   BGM.heat(0~1)           긴장도. 올라가면 악기가 하나씩 더 들어오고 조금 빨라짐
//   BGM.muffle(true/false)  옆방에서 들리는 것처럼 먹먹하게 (점수판이 떠 있을 때)
//   BGM.duck(0.6, 0.5, 0.8) 큰 효과음이 날 때 음악을 잠깐 줄임 (줄이는 양, 유지 초, 돌아오는 초)
//   BGM.button(el)          누를 때마다 보통 → 작게 → 꺼짐 으로 바뀌는 단추로 만듦
//   BGM.mute(true/false)    전체 소리 끄기를 따라감
(function (root) {
  'use strict';
  let SR = 44100; const TAU = Math.PI * 2;
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);

  // ==================== 1) 악기 ====================
  function rng(seed) { let s = (seed * 2654435761) >>> 0 || 1; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  // 각진 파형이 지글거리지 않게 모서리를 다듬는 계산 (polyBLEP)
  const blep = (p, d) => { if (p < d) { p /= d; return p + p - p * p - 1; } if (p > 1 - d) { p = (p - 1) / d; return p * p + p + p + 1; } return 0; };
  const saw = (p, d) => 2 * p - 1 - blep(p, d);
  const pulse = (p, d, w) => (p < w ? 1 : -1) + blep(p, d) - blep((p + 1 - w) % 1, d) - (2 * w - 1);
  // 거르기 (상태 변수 필터): low · band · high
  function svf() {
    let a = 0, b = 0, g = 0, k = 1, a1 = 1, a2 = 0, a3 = 0; const o = { l: 0, b: 0, h: 0 };
    o.set = (f, q) => { g = Math.tan(Math.PI * Math.min(f, SR * 0.45) / SR); k = 1 / (q || 0.707); a1 = 1 / (1 + g * (g + k)); a2 = g * a1; a3 = g * a2; return o; };
    o.run = (x) => { const v3 = x - b, v1 = a1 * a + a2 * v3, v2 = b + a2 * a + a3 * v3; a = 2 * v1 - a; b = 2 * v2 - b; o.l = v2; o.b = v1 * k; o.h = x - k * v1 - v2; return o; };
    return o;
  }
  const att = (t, a) => (t < a ? t / a : 1);                       // 곧게 올라가기
  const soft = (t, a) => { const u = t < a ? t / a : 1; return u * u * (3 - 2 * u); };
  const E = Math.exp;
  // 뜯는 줄 (Karplus-Strong). bright 0~1, sus: 크기가 1/e로 줄어드는 초, pick: 뜯는 자리
  function string(f, n, R, bright, sus, pick) {
    const s = 0.5 * bright + 0.45, P = SR / f - (1 - s), N = Math.max(2, Math.floor(P - 0.5)), frac = P - N, C = (1 - frac) / (1 + frac), buf = new Float32Array(N), out = new Float32Array(n);
    let lp = 0; const kb = 0.12 + 0.88 * bright;
    for (let i = 0; i < N; i++) { lp += ((R() * 2 - 1) - lp) * kb; buf[i] = lp; }
    const q = Math.max(1, Math.round(N * pick)), ex = new Float32Array(N); let m = 0;
    for (let i = 0; i < N; i++) { ex[i] = buf[i] - 0.9 * buf[(i + N - q) % N]; m += ex[i]; } m /= N;
    for (let i = 0; i < N; i++) buf[i] = ex[i] - m;
    const loss = E(-P / SR / sus); let prev = 0, ax = 0, ay = 0, j = 0;
    for (let i = 0; i < n; i++) {
      const x = buf[j]; out[i] = x;
      const y = loss * (s * x + (1 - s) * prev); prev = x;           // 돌 때마다 높은 소리부터 줄어듦
      const z = C * y + ax - C * ay; ax = y; ay = z;                 // 소수점 길이 맞추기 (음정)
      buf[j] = z; if (++j >= N) j = 0;
    }
    return out;
  }
  // 여러 대가 함께 켜는 톱니 (현악 · 금관). 줄마다 조금씩 어긋나게
  function saws(f, n, R, cnt, cents, vibHz, vibC, vibAt) {
    const out = new Float32Array(n), v = [];
    for (let k = 0; k < cnt; k++) v.push({ p: R(), d: Math.pow(2, (cnt > 1 ? (k / (cnt - 1) * 2 - 1) * cents : 0) / 1200), h: vibHz * (0.9 + 0.2 * R()), o: R() * TAU });
    for (let i = 0; i < n; i++) {
      const t = i / SR, dep = vibC ? vibC * soft(t - (vibAt || 0) < 0 ? 0 : t - (vibAt || 0), 0.3) : 0; let s = 0;
      for (let k = 0; k < cnt; k++) { const q = v[k], fr = f * q.d * (dep ? 1 + dep * 0.000578 * Math.sin(TAU * q.h * t + q.o) : 1), d = fr / SR; q.p += d; if (q.p >= 1) q.p -= 1; s += saw(q.p, d); }
      out[i] = s / Math.sqrt(cnt);
    }
    return out;
  }
  const METAL = [2050, 3072, 3690, 4527, 5400, 6260]; // 심벌의 어긋난 배음
  function metal(i, R0) { let s = 0; for (let k = 0; k < 6; k++) { const p = (i * METAL[k] / SR + R0 * k) % 1; s += p < 0.5 ? 1 : -1; } return s / 6; }

  // 악기 표. z: 몇 반음마다 하나씩 만들지(사이 음은 빠르기로 맞춤), s: 끄는 악기(길이만큼 만듦), d: 울리다 저절로 꺼지는 길이(초), rel: 손을 뗀 뒤 사라지는 시간, w: 양쪽 스피커에 다르게
  // f(주파수, 샘플 수, 난수, 결과 배열)
  const I = {
    // ---------- 타악기 ----------
    kick: { d: 0.42, f(f, n, R, o) { let p = 0; const c = svf().set(3500, 0.7); for (let i = 0; i < n; i++) { const t = i / SR, fr = 47 + 95 * E(-t * 32) + 160 * E(-t * 220); p += fr / SR; o[i] = Math.tanh(1.7 * Math.sin(TAU * p) * E(-t * 8.5)) * 0.85 + c.run((R() * 2 - 1) * E(-t * 420)).l * 0.5; } } },
    kickl: { d: 0.3, f(f, n, R, o) { let p = 0; const c = svf().set(2500, 0.7); for (let i = 0; i < n; i++) { const t = i / SR, fr = 58 + 80 * E(-t * 38); p += fr / SR; o[i] = Math.sin(TAU * p) * E(-t * 13) + c.run((R() * 2 - 1) * E(-t * 500)).l * 0.35; } } },
    cajon: { d: 0.36, f(f, n, R, o) { let p = 0; const c = svf().set(420, 1.4), w = svf().set(1800, 1); for (let i = 0; i < n; i++) { const t = i / SR, x = R() * 2 - 1; p += (72 + 60 * E(-t * 45)) / SR; o[i] = 0.9 * Math.sin(TAU * p) * E(-t * 13) + c.run(x * E(-t * 28)).b * 0.9 + w.run(x * E(-t * 260)).l * 0.3; } } },
    slapc: { d: 0.2, f(f, n, R, o) { const a = svf().set(1500, 0.9), b = svf().set(4200, 0.8); for (let i = 0; i < n; i++) { const t = i / SR, x = R() * 2 - 1; o[i] = a.run(x * E(-t * 45)).b * 0.9 + b.run(x * (E(-t * 60) + 0.25 * E(-t * 18))).b * 0.7 + Math.sin(TAU * 210 * t) * E(-t * 50) * 0.5; } } }, // 카혼 윗부분을 손끝으로
    snare: { d: 0.3, f(f, n, R, o) { const a = svf().set(1400, 0.6), b = svf().set(5200, 0.7); for (let i = 0; i < n; i++) { const t = i / SR, x = R() * 2 - 1; const body = Math.sin(TAU * (188 * t + 1.6 * (1 - E(-t * 60)))) * E(-t * 22) * 0.75 + Math.sin(TAU * 334 * t) * E(-t * 34) * 0.4; o[i] = Math.tanh(1.3 * (body + a.run(x * E(-t * 17)).h * 0.62 + b.run(x * E(-t * 60)).b * 0.5)); } } },
    snrl: { d: 0.2, f(f, n, R, o) { const a = svf().set(2200, 0.6); for (let i = 0; i < n; i++) { const t = i / SR, x = R() * 2 - 1; o[i] = Math.sin(TAU * 230 * t) * E(-t * 38) * 0.5 + a.run(x * E(-t * 27)).h * 0.6; } } }, // 가벼운 작은북
    clap: { d: 0.3, w: 1, f(f, n, R, o) { const a = svf().set(1250, 1.1), b = svf().set(2600, 0.8); for (let i = 0; i < n; i++) { const t = i / SR, x = R() * 2 - 1; let e = 0; for (const s of [0, 0.011, 0.021]) if (t >= s) e = Math.max(e, E(-(t - s) * 190)); if (t >= 0.03) e = Math.max(e, 0.75 * E(-(t - 0.03) * 20)); const y = x * e; o[i] = a.run(y).b + b.run(y).b * 0.6; } } },
    palma: { d: 0.12, w: 1, f(f, n, R, o) { const a = svf().set(1900 + 300 * R(), 1.4), b = svf().set(900, 1.2); for (let i = 0; i < n; i++) { const t = i / SR, x = (R() * 2 - 1) * (E(-t * 75) + (t > 0.007 ? 0.6 * E(-(t - 0.007) * 90) : 0)); o[i] = a.run(x).b + b.run(x).b * 0.5; } } }, // 플라멩코 손뼉
    hat: { d: 0.075, f(f, n, R, o) { const a = svf().set(7600, 0.8), r = R(); for (let i = 0; i < n; i++) { const t = i / SR; o[i] = a.run(metal(i, r) * 0.7 + (R() * 2 - 1) * 0.6).h * E(-t * 62) * att(t, 0.001); } } },
    ohat: { d: 0.36, f(f, n, R, o) { const a = svf().set(6800, 0.8), r = R(); for (let i = 0; i < n; i++) { const t = i / SR; o[i] = a.run(metal(i, r) * 0.7 + (R() * 2 - 1) * 0.6).h * E(-t * 11) * att(t, 0.001); } } },
    crash: { d: 2.0, w: 1, f(f, n, R, o) { const a = svf().set(3200, 0.6), b = svf().set(6000, 0.6), r = R(); for (let i = 0; i < n; i++) { const t = i / SR, x = metal(i, r) * 0.55 + (R() * 2 - 1) * 0.75; o[i] = a.run(x * E(-t * 3.4)).h * 0.5 + b.run(x * E(-t * 9)).h * 0.7; } } },
    shk: { d: 0.1, f(f, n, R, o) { const a = svf().set(6200, 0.9); for (let i = 0; i < n; i++) { const t = i / SR; o[i] = a.run(R() * 2 - 1).h * soft(t, 0.018) * E(-t * 42); } } },
    tamb: { d: 0.22, f(f, n, R, o) { const a = svf().set(7200, 1.2), J = [6100, 7350, 8800, 10400]; for (let i = 0; i < n; i++) { const t = i / SR; let s = 0; for (const j of J) s += Math.sin(TAU * j * t + j); o[i] = (a.run(R() * 2 - 1).h * 0.7 + s * 0.12) * (E(-t * 55) + 0.45 * (t > 0.028 ? E(-(t - 0.028) * 26) : 0)) * att(t, 0.001); } } },
    cow: { d: 0.26, f(f, n, R, o) { const a = svf().set(900, 1.2); let p = 0, q = 0; for (let i = 0; i < n; i++) { const t = i / SR; p = (p + 562 / SR) % 1; q = (q + 845 / SR) % 1; o[i] = a.run(pulse(p, 562 / SR, 0.5) + pulse(q, 845 / SR, 0.5)).b * (0.7 * E(-t * 60) + 0.35 * E(-t * 14)); } } },
    wood: { d: 0.12, z: 1, f(f, n, R, o) { for (let i = 0; i < n; i++) { const t = i / SR; o[i] = (Math.sin(TAU * f * t) + 0.35 * Math.sin(TAU * f * 2.7 * t) * E(-t * 80)) * E(-t * 48) * att(t, 0.0008); } } }, // 나무 블록 (음 높이 있음)
    cast: { d: 0.07, f(f, n, R, o) { const a = svf().set(2350, 7), b = svf().set(3900, 6); for (let i = 0; i < n; i++) { const t = i / SR, x = (R() * 2 - 1) * E(-t * 330); o[i] = a.run(x).b + b.run(x).b * 0.6; } } }, // 캐스터네츠
    tom: { d: 0.4, z: 3, f(f, n, R, o) { let p = 0; const c = svf().set(1500, 0.7); for (let i = 0; i < n; i++) { const t = i / SR; p += f * (1 + 0.55 * E(-t * 26)) / SR; o[i] = Math.sin(TAU * p) * E(-t * 9) + c.run((R() * 2 - 1) * E(-t * 90)).l * 0.35; } } },
    timp: { d: 1.5, z: 4, f(f, n, R, o) { const c = svf().set(700, 0.8), P = [[1, 1, 2.6], [1.5, 0.6, 3.6], [1.98, 0.42, 4.6], [2.44, 0.22, 6]]; for (let i = 0; i < n; i++) { const t = i / SR; let s = 0; for (const q of P) s += Math.sin(TAU * f * q[0] * t * (1 + 0.004 * E(-t * 14))) * q[1] * E(-t * q[2]); o[i] = s * att(t, 0.003) + c.run((R() * 2 - 1) * E(-t * 70)).l * 0.7; } } },
    rise: { d: 2.0, w: 1, f(f, n, R, o) { const a = svf(), T = n / SR; for (let i = 0; i < n; i++) { const u = i / n; if (!(i & 15)) a.set(400 * Math.pow(16, u), 1.6); o[i] = a.run(R() * 2 - 1).b * u * u * (u > 0.985 ? (1 - u) / 0.015 : 1) * (T > 0 ? 1 : 0); } } }, // 솟아오르는 바람 소리

    // ---------- 베이스 ----------
    slap: { d: 0.9, z: 4, rel: 0.035, f(f, n, R, o) { // 엄지로 튕기는 펑크 베이스
      const s = string(f, n, R, 0.62, 0.9, 0.14), a = svf(), c = svf().set(2600, 1.2); let p = 0; const d = f / SR;
      for (let i = 0; i < n; i++) { const t = i / SR; p += d; if (p >= 1) p -= 1; if (!(i & 15)) a.set(260 + 2100 * E(-t * 13), 1.5); o[i] = Math.tanh(1.3 * (a.run(s[i] * 1.1 + saw(p, d) * 0.42 * E(-t * 2.2)).l + Math.sin(TAU * f * t) * 0.5 * E(-t * 2) + c.run((R() * 2 - 1) * E(-t * 300)).b * 0.45)) * att(t, 0.0015); } } },
    upb: { d: 1.0, z: 4, rel: 0.05, f(f, n, R, o) { // 둥근 콘트라베이스 튕김
      const s = string(f, n, R, 0.3, 0.7, 0.22), a = svf().set(900, 0.8); for (let i = 0; i < n; i++) { const t = i / SR; o[i] = (a.run(s[i]).l * 1.1 + Math.sin(TAU * f * t) * 0.65 * E(-t * 3.2) + Math.sin(TAU * 2 * f * t) * 0.18 * E(-t * 6)) * att(t, 0.004); } } },
    tuba: { s: 1, z: 4, rel: 0.05, f(f, n, R, o) { // 뿜빠뿜빠 튜바
      let p = 0; const a = svf(), b = svf().set(900, 0.8); for (let i = 0; i < n; i++) { const t = i / SR, d = f * (1 - 0.02 * E(-t * 45)) / SR; p += d; if (p >= 1) p -= 1; if (!(i & 15)) a.set(f * (3 + 6 * E(-t * 14)), 0.9); o[i] = (a.run(saw(p, d)).l + Math.sin(TAU * p) * 0.35 + b.run((R() * 2 - 1) * E(-t * 60)).b * 0.12) * soft(t, 0.014) * (0.55 + 0.45 * E(-t * 7)); } } },

    // ---------- 화음 악기 ----------
    clav: { d: 0.5, z: 3, rel: 0.02, f(f, n, R, o) { // 짤막하게 긁는 클라비넷
      const s = string(f, n, R, 0.95, 0.42, 0.09), a = svf(), h = svf().set(260, 0.7); let p = 0; const d = f / SR;
      for (let i = 0; i < n; i++) { const t = i / SR; p += d; if (p >= 1) p -= 1; if (!(i & 15)) a.set(1500 + 3400 * E(-t * 22), 1.3); o[i] = h.run(a.run(s[i] + pulse(p, d, 0.22) * 0.35 * E(-t * 6)).l).h * att(t, 0.001); } } },
    ep: { d: 1.9, z: 4, rel: 0.12, w: 1, f(f, n, R, o) { // 몽글한 전자 피아노
      const ph = R() * TAU; for (let i = 0; i < n; i++) { const t = i / SR, m = Math.sin(TAU * f * t + 0.1) * (1.15 * E(-t * 4.5) + 0.12), tine = Math.sin(TAU * f * 7.02 * t) * E(-t * 22) * 0.13; o[i] = (Math.sin(TAU * f * t + m + tine) * E(-t * 1.7) + Math.sin(TAU * f * 1.003 * t + ph) * 0.18 * E(-t * 1.4)) * att(t, 0.003); } } },
    organ: { s: 1, z: 4, rel: 0.02, f(f, n, R, o) { // 스카 뒷박 오르간
      const H = [[0.5, 0.35], [1, 1], [1.5, 0.45], [2, 0.6], [3, 0.22], [4, 0.2]]; for (let i = 0; i < n; i++) { const t = i / SR, v = 1 + 0.0022 * Math.sin(TAU * 6.4 * t) / 6.4; let s = 0; for (const q of H) s += Math.sin(TAU * f * q[0] * t * v + q[0]) * q[1]; o[i] = (s + (R() * 2 - 1) * E(-t * 350) * 0.5) * att(t, 0.004); } } },
    pizz: { d: 0.5, z: 4, rel: 0.06, w: 1, f(f, n, R, o) { // 손가락으로 튕기는 현악
      const s = string(f, n, R, 0.42, 0.24, 0.3), s2 = string(f * 1.003, n, R, 0.35, 0.2, 0.26), b = svf().set(420, 1.6); for (let i = 0; i < n; i++) { const t = i / SR, x = s[i] + 0.7 * s2[i]; o[i] = (x + b.run(x).b * 0.6 + Math.sin(TAU * f * t) * 0.35 * E(-t * 12)) * att(t, 0.002); } } },
    gtr: { d: 1.4, z: 3, rel: 0.05, f(f, n, R, o) { // 나일론줄 기타
      const s = string(f, n, R, 0.6, 0.75, 0.2), a = svf().set(3600, 0.7), b1 = svf().set(115, 2.5), b2 = svf().set(230, 2.5); for (let i = 0; i < n; i++) { const t = i / SR, x = s[i]; o[i] = (a.run(x).l + b1.run(x).b * 0.7 + b2.run(x).b * 0.55) * att(t, 0.001) + (R() * 2 - 1) * E(-t * 500) * 0.05; } } },
    harp: { d: 1.3, z: 3, rel: 0.04, w: 1, f(f, n, R, o) { // 하프시코드 (쳄발로): 본음 줄 + 옥타브 줄
      const s = string(f, n, R, 0.97, 0.7, 0.13), s2 = string(f * 2.002, n, R, 0.95, 0.45, 0.1), h = svf().set(180, 0.7), l = svf().set(7500, 0.7); for (let i = 0; i < n; i++) { const t = i / SR; o[i] = l.run(h.run(s[i] + 0.55 * s2[i] + (R() * 2 - 1) * E(-t * 700) * 0.4).h).l * att(t, 0.0006); } } },
    pad: { s: 1, z: 4, rel: 0.35, w: 1, f(f, n, R, o) { // 넓게 깔리는 화음
      const s = saws(f, n, R, 4, 11, 0.6, 5, 0), a = svf().set(1500, 0.6); for (let i = 0; i < n; i++) { const t = i / SR; o[i] = a.run(s[i]).l * soft(t, 0.28); } } },
    strs: { s: 1, z: 4, rel: 0.09, w: 1, f(f, n, R, o) { // 짧고 힘 있게 켜는 현악
      const s = saws(f, n, R, 5, 13, 5.6, 9, 0.12), a = svf(), h = svf().set(200, 0.7), b = svf().set(3000, 1.2); for (let i = 0; i < n; i++) { const t = i / SR; if (!(i & 15)) a.set(2300 + 2600 * E(-t * 16), 0.8); o[i] = (h.run(a.run(s[i]).l).h + b.run((R() * 2 - 1) * E(-t * 55)).b * 0.25) * soft(t, 0.02) * (0.62 + 0.38 * E(-t * 7)); } } },
    brass: { s: 1, z: 4, rel: 0.05, w: 1, f(f, n, R, o) { // 빰! 하는 금관 묶음
      const c = 4, v = []; for (let k = 0; k < c; k++) v.push([R(), Math.pow(2, (k / 1.5 - 1) * 8 / 1200)]);
      const a = svf(), h = svf().set(170, 0.7); for (let i = 0; i < n; i++) { const t = i / SR, bend = 1 - 0.028 * E(-t * 42); let s = 0; for (const q of v) { const d = f * q[1] * bend / SR; q[0] += d; if (q[0] >= 1) q[0] -= 1; s += saw(q[0], d); } if (!(i & 15)) a.set(650 + 3900 * soft(t, 0.035) * (0.45 + 0.55 * E(-t * 6)), 0.95); o[i] = h.run(a.run(s / 2).l).h * soft(t, 0.016) * (0.7 + 0.3 * E(-t * 5)); } } },
    choir: { s: 1, z: 4, rel: 0.3, w: 1, f(f, n, R, o) { // '아' 합창
      const s = saws(f, n, R, 5, 15, 5.1, 14, 0.1), F = [[720, 7, 1], [1160, 9, 0.55], [2700, 9, 0.22]].map((x) => [svf().set(x[0], x[1]), x[2]]), l = svf().set(900, 0.7); for (let i = 0; i < n; i++) { const t = i / SR; let y = l.run(s[i]).l * 0.22; for (const q of F) y += q[0].run(s[i]).b * q[1]; o[i] = y * soft(t, 0.11); } } },

    // ---------- 가락 악기 ----------
    lead: { s: 1, z: 3, rel: 0.05, f(f, n, R, o) { // 도톰한 신시사이저
      let p = 0, q = 0.3; const a = svf(); for (let i = 0; i < n; i++) { const t = i / SR, vb = 1 + 0.0085 * soft(Math.max(0, t - 0.2), 0.25) * Math.sin(TAU * 5.6 * t), d = f * vb * (1 - 0.012 * E(-t * 55)) / SR; p += d; if (p >= 1) p -= 1; q += d * 1.0045; if (q >= 1) q -= 1; if (!(i & 15)) a.set(Math.min(9000, f * 3 + 1500 + 2600 * E(-t * 11)), 1.1); o[i] = a.run(pulse(p, d, 0.36) * 0.8 + saw(q, d) * 0.5).l * soft(t, 0.006) * (0.75 + 0.25 * E(-t * 6)); } } },
    trp: { s: 1, z: 3, rel: 0.06, f(f, n, R, o) { // 트럼펫
      let p = 0; const a = svf(), b = svf().set(1300, 1.6), c = svf().set(2600, 2), w = svf().set(2200, 0.8); for (let i = 0; i < n; i++) { const t = i / SR, vb = 1 + 0.0065 * soft(Math.max(0, t - 0.22), 0.3) * Math.sin(TAU * 5.3 * t), d = f * vb * (1 - 0.018 * E(-t * 50)) / SR; p += d; if (p >= 1) p -= 1; if (!(i & 15)) a.set(Math.min(9500, 900 + 4300 * soft(t, 0.04) * (0.72 + 0.28 * E(-t * 5))), 0.8); const x = a.run(saw(p, d)).l; o[i] = (x * 0.75 + b.run(x).b * 0.5 + c.run(x).b * 0.35 + w.run((R() * 2 - 1) * E(-t * 90)).b * 0.12) * soft(t, 0.02) * (0.8 + 0.2 * E(-t * 7)); } } },
    whis: { s: 1, z: 3, rel: 0.06, f(f, n, R, o) { // 휘파람
      let p = 0; const b = svf(); b.set(f, 9); for (let i = 0; i < n; i++) { const t = i / SR, vb = 1 + 0.011 * soft(Math.max(0, t - 0.12), 0.2) * Math.sin(TAU * 5.8 * t), d = f * vb * (1 - 0.045 * E(-t * 38)) / SR; p += d; const s = Math.sin(TAU * p); o[i] = (s + 0.09 * Math.sin(TAU * 2 * p) + 0.03 * Math.sin(TAU * 3 * p) + b.run(R() * 2 - 1).b * 0.16) * soft(t, 0.022); } } },
    xylo: { d: 0.65, z: 3, rel: 0.2, f(f, n, R, o) { const c = svf().set(3200, 1); for (let i = 0; i < n; i++) { const t = i / SR; o[i] = (Math.sin(TAU * f * t) * E(-t * 8) + 0.42 * Math.sin(TAU * 3.01 * f * t) * E(-t * 20) + (f * 6.1 < 16000 ? 0.18 * Math.sin(TAU * 6.1 * f * t) * E(-t * 45) : 0)) * att(t, 0.0008) + c.run((R() * 2 - 1) * E(-t * 380)).b * 0.35; } } }, // 실로폰
    glock: { d: 1.5, z: 4, rel: 0.3, f(f, n, R, o) { for (let i = 0; i < n; i++) { const t = i / SR; o[i] = (Math.sin(TAU * f * t) * E(-t * 3) + (f * 2.76 < 17000 ? 0.35 * Math.sin(TAU * 2.76 * f * t) * E(-t * 7) : 0) + (f * 5.4 < 17000 ? 0.15 * Math.sin(TAU * 5.4 * f * t) * E(-t * 18) : 0)) * att(t, 0.0008); } } }, // 글로켄슈필 (작은 종)
    acc: { s: 1, z: 3, rel: 0.05, f(f, n, R, o) { // 아코디언
      const v = [[R(), 1], [R(), 1.0065], [R(), 0.994]], a = svf().set(Math.min(7000, f * 2 + 2600), 0.7), h = svf().set(250, 0.7); for (let i = 0; i < n; i++) { const t = i / SR; let s = 0; for (const q of v) { const d = f * q[1] / SR; q[0] += d; if (q[0] >= 1) q[0] -= 1; s += pulse(q[0], d, 0.32) * 0.6 + saw(q[0], d) * 0.25; } o[i] = h.run(a.run(s / 1.7).l).h * soft(t, 0.028); } } },
  };
  const DRUM = new Set(['kick', 'kickl', 'cajon', 'slapc', 'snare', 'snrl', 'clap', 'palma', 'hat', 'ohat', 'crash', 'shk', 'tamb', 'cow', 'cast', 'rise', 'wood', 'tom', 'timp']);
  const LOW = new Set(['brass', 'trp', 'strs', 'kick', 'kickl', 'tom', 'timp', 'tuba', 'upb', 'slap', 'pad', 'choir', 'ep', 'organ', 'whis', 'rise']); // 높은 소리가 거의 없는 악기: 촘촘함을 반으로 줄여 메모리를 아낌
  const rate = (key) => (LOW.has(key.split('@')[0]) ? 22050 : 44100);
  // 음 하나를 만듦 → [왼쪽] 또는 [왼쪽, 오른쪽]. 크기는 악기끼리 고르게 맞춤 (타악기는 최고값, 음 있는 악기는 가장 큰 0.1초의 평균)
  function make(name, m, dur, mono) {
    const D = I[name]; if (!D) throw new Error('없는 악기: ' + name);
    SR = LOW.has(name) ? 22050 : 44100;
    const n = Math.floor((D.s ? dur + 6 * (D.rel || 0.05) : D.d) * SR), out = [];
    for (let c = 0; c < (D.w && !mono ? 2 : 1); c++) { const o = new Float32Array(n); D.f(hz(m), n, rng(m * 7 + name.length * 131 + name.charCodeAt(0) * 17 + c * 977 + 3), o); out.push(o); }
    let k = 0;
    if (DRUM.has(name)) { for (const o of out) for (let i = 0; i < n; i++) k = Math.max(k, Math.abs(o[i])); k = 0.9 / (k || 1); }
    else { const W = Math.min(n, SR / 10 | 0); for (const o of out) { let e = 0; for (let i = 0; i < n; i++) { e += o[i] * o[i]; if (i >= W) e -= o[i - W] * o[i - W]; if (i >= W - 1 && e > k) k = e; } } k = 0.25 / Math.sqrt((k || 1) / W); }
    const F = Math.min(n >> 1, SR / 200 | 0);
    for (const o of out) { let dc = 0, y = 0; for (let i = 0; i < n; i++) { const x = o[i]; y = x - dc + 0.9985 * y; dc = x; o[i] = y * k; } for (let i = 0; i < F; i++) o[n - 1 - i] *= i / F; } // 치우침(DC) 빼기 + 끝에서 딸깍이지 않게
    return out;
  }

  // ==================== 2) 악보 읽기 ====================
  const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  function noteNum(s) { const r = /^([A-G])([#b]?)(-?\d)$/.exec(s); if (!r) throw new Error('음 이름: ' + s); return 12 * (+r[3] + 1) + PC[r[1]] + (r[2] === '#' ? 1 : r[2] === 'b' ? -1 : 0); }
  const QUAL = { '': [0, 4, 7], m: [0, 3, 7], 7: [0, 4, 7, 10], m7: [0, 3, 7, 10], maj7: [0, 4, 7, 11], 9: [0, 4, 7, 10, 14], m9: [0, 3, 7, 10, 14], maj9: [0, 4, 7, 11, 14], add9: [0, 4, 7, 14], 6: [0, 4, 7, 9], m6: [0, 3, 7, 9], sus4: [0, 5, 7], '7sus4': [0, 5, 7, 10], sus2: [0, 2, 7], m7b5: [0, 3, 6, 10], dim7: [0, 3, 6, 9], 5: [0, 7], '7b9': [0, 4, 7, 10, 13] };
  function chord(s) {
    const r = /^([A-G])([#b]?)([^/]*)(?:\/([A-G])([#b]?))?$/.exec(s); if (!r || !QUAL[r[3]]) throw new Error('화음: ' + s);
    const pc = (a, b) => (PC[a] + (b === '#' ? 1 : b === 'b' ? 11 : 0)) % 12, root = pc(r[1], r[2]);
    return { name: s, root, bass: r[4] ? pc(r[4], r[5]) : root, iv: QUAL[r[3]] };
  }
  const bars = (s) => s.split('|').map((x) => x.trim());
  // 화음을 가운데 음(at) 둘레에 모아 잡음. 다섯 음이면 뿌리음은 베이스에 맡기고 뺌
  function voicing(c, at, cnt) { let iv = c.iv; if (iv.length > (cnt || 4)) iv = iv.filter((x) => x !== 0 && (iv.length <= 4 || x !== 7)); const o = []; for (const x of iv) { let m = c.root + x; while (m < at - 6) m += 12; while (m >= at + 6) m -= 12; if (!o.includes(m)) o.push(m); } return o.sort((a, b) => a - b); }
  // 'E5:3! .:1 G5' → [{ s, x, l, v }]. ':' 뒤는 길이(16분음표 몇 칸, 안 적으면 2), '!' 세게, ',' 여리게
  function tokens(txt, steps, where) {
    const out = []; let s = 0;
    for (const w of txt.split(/\s+/)) { if (!w) continue; const r = /^([^:!,]+)(?::(\d+))?([!,]?)$/.exec(w); if (!r) throw new Error(where + ': ' + w); const l = r[2] ? +r[2] : 2; if (r[1] !== '.') out.push({ s, x: r[1], l, v: r[3] === '!' ? 1.18 : r[3] === ',' ? 0.72 : 1 }); s += l; }
    if (s !== steps) throw new Error(`${where}: 마디 길이가 ${s}칸 (${steps}칸이어야 함) — ${txt}`);
    return out;
  }
  const BASSIV = { r: 0, o: 12, 5: 7, 4: 5, 6: 9, 2: 2, b7: 10, L5: -5 };
  function compile(song, name) {
    if (song.ok) return song;
    const steps = song.steps || 16, parts = Object.entries(song.parts).map(([k, p]) => ({ k, ...p })), need = new Map(), sd = 60 / song.bpm / 4;
    const want = (ins, m, l) => { // 필요한 소리 조각을 적어 두고 [조각 이름, 빠르기]를 돌려줌
      const D = I[ins]; if (!D) throw new Error(name + ': 없는 악기 ' + ins);
      const z = D.z || 0, r = z ? Math.round(m / z) * z : 0, d = D.s ? [0.25, 0.5, 1, 2, 4].find((x) => x >= l * sd * 1.02) || 6 : 0, key = `${ins}@${r}@${d}`;
      if (!need.has(key)) need.set(key, [key, ins, r, d]); return [key, z ? Math.pow(2, (m - r) / 12) : 1];
    };
    const secs = {};
    for (const [sn, S] of Object.entries(song.sections)) {
      const W = `${name} ${sn}절`, chs = bars(S.ch).map((b) => b.split(/\s+/).map(chord)), nb = chs.length, list = [];
      const at = (b, s) => { const c = chs[((b % nb) + nb) % nb]; return c[Math.min(c.length - 1, Math.floor(s / steps * c.length))]; };
      const nextCh = (b, s) => { const c = chs[b], i = Math.floor(s / steps * c.length); return i + 1 < c.length ? c[i + 1] : chs[(b + 1) % nb][0]; };
      for (let b = 0; b < nb; b++) {
        const ev = [];
        parts.forEach((p, pi) => {
          const last = b === nb - 1 && S.fill && S.fill[p.k] != null;
          let pat = last ? S.fill[p.k] : S[p.k] != null ? S[p.k] : p.d || p.b || p.c || p.a || ''; if (!pat) return;
          const pb = bars(pat); pat = last ? pb[0] : p.m && pb.length !== nb && pb.length > 1 && nb % pb.length ? null : pb[b % pb.length];
          if (pat == null) throw new Error(`${W} ${p.k}: 마디 수 ${pb.length} (화음은 ${nb})`); if (!pat) return;
          const wh = `${W} ${p.k} ${b + 1}마디`, add = (s, m, l, v, dt) => { const w = want(p.i, m, l), w2 = p.alt ? want(p.alt, m + (p.altUp || 0), l) : null; ev.push({ s, p: pi, k: w[0], r: w[1], k2: w2 && w2[0], r2: w2 && w2[1], l: l * (p.gate || 1), v, m, dt: dt || 0 }); };
          if (p.d != null) { // 타악기: 한 칸에 숫자 하나 (세기 1~9)
            if (pat.length !== steps) throw new Error(`${wh}: ${pat.length}칸 (${steps}칸이어야 함) — ${pat}`);
            for (let s = 0; s < steps; s++) { const c = pat.charCodeAt(s) - 48; if (c >= 1 && c <= 9) add(s, p.n ? noteNum(p.n) + (p.nx && c < 6 ? p.nx : 0) : 60, 1, Math.pow(c / 9, 1.4)); }
          } else if (p.b != null) { // 베이스: 화음 뿌리음에서 몇째 음인지 (r 뿌리, o 옥타브, 3 5 b7 …, < 다음 화음으로 반음 아래에서, > 반음 위에서)
            for (const t of tokens(pat, steps, wh)) {
              const c = at(b, t.s), lo = p.lo || 28, root = lo + ((c.bass - lo) % 12 + 12) % 12; let m;
              if (t.x === '<' || t.x === '>') { const nx = lo + ((nextCh(b, t.s).bass - lo) % 12 + 12) % 12; m = nx + (t.x === '<' ? -1 : 1); if (m < lo - 1) m += 12; }
              else if (/^[A-G][#b]?\d$/.test(t.x)) m = noteNum(t.x);
              else if (t.x === '3') m = root + (c.iv[1] === 3 ? 3 : 4); else if (t.x === '7') m = root + (c.iv[3] || 10); else { if (BASSIV[t.x] == null) throw new Error(wh + ': ' + t.x); m = root + BASSIV[t.x]; }
              if (t.x === '5' && c.iv.includes(6)) m--; ev.length < 400 && add(t.s, m, t.l, t.v);
            }
          } else if (p.c != null) { // 화음 치기: x 다 같이, 1~5 아래에서 몇째 음 하나, u · n 훑기(내려치기 · 올려치기)
            for (const t of tokens(pat, steps, wh)) {
              const v = voicing(at(b, t.s), p.at || 60, p.cnt);
              if (/^[1-6]$/.test(t.x)) add(t.s, v[(+t.x - 1) % v.length] + (+t.x > v.length ? 12 : 0), t.l, t.v);
              else v.forEach((m, i) => add(t.s, m, t.l, t.v / Math.sqrt(v.length) * 1.3, t.x === 'n' ? i * 0.011 : t.x === 'u' ? (v.length - 1 - i) * 0.009 : 0));
            }
          } else for (const t of tokens(pat, steps, wh)) add(t.s, noteNum(t.x) + (p.up || 0), t.l, t.v); // 가락: 음 이름 그대로
        });
        ev.sort((a, c) => a.s - c.s); list.push(ev);
      }
      secs[sn] = { bars: list, ch: chs };
    }
    for (const f of song.form) if (!secs[f]) throw new Error(name + ': 없는 절 ' + f);
    song.ok = true; song.P = parts; song.N = steps; song.S = secs; song.need = [...need.values()];
    return song;
  }

  // ==================== 일꾼 (소리 조각 만들기) ====================
  if (typeof document === 'undefined' && typeof root.importScripts === 'function') {
    root.onmessage = (e) => { for (const q of e.data) { let ch = []; try { ch = make(q[1], q[2], q[3], q[4]); } catch (err) { /* 빈 소리 */ } root.postMessage({ k: q[0], ch }, ch.map((x) => x.buffer)); } };
    return;
  }
  const lib = { I, rate, make, compile, voicing, noteNum, hz };
  if (typeof module !== 'undefined' && module.exports) { module.exports = lib; return; }

  // ==================== 3) 연주 (브라우저) ====================
  const SRC = document.currentScript && document.currentScript.src;
  const LOOK = 0.6;         // 몇 초 앞까지 음을 잡아 두나 (게임이 잠깐 멈칫해도 음악이 안 끊기게 넉넉히)
  const LEVELS = [0, 0.5, 1]; // 꺼짐 · 작게 · 보통
  const O = { songs: null, key: 'bgm', trim: 1, lite: false, pauseHidden: false }, BASE = 0.17; // BASE: 모든 곡의 기준 크기 (효과음 뒤로 물러나게)
  let ctx = null, bus = null, worker = null, timer = 0, deck = null, scene = null, heat = 0.3, muf = false, muted = false, level = 2, btn = null, startAt = 0;
  const bufs = new Map(), asked = new Set(); // 소리 조각: 이름 → AudioBuffer
  const old = [];                              // 줄어드는 중인 옛 곡

  function toBuf(ch, key) { const b = new AudioBuffer({ numberOfChannels: ch.length || 1, length: ch[0] ? ch[0].length : 1, sampleRate: rate(key) }); ch.forEach((x, i) => b.copyToChannel(x, i)); return b; }
  function ask(name) { // 곡에 필요한 소리 조각을 미리 만들어 달라고 함
    const s = O.songs[name]; if (!s) return; compile(s, name);
    const list = s.need.filter((q) => !asked.has(q[0])); if (!list.length) return; for (const q of list) asked.add(q[0]);
    if (!worker) {
      try { worker = new Worker(SRC); worker.onmessage = (e) => bufs.set(e.data.k, toBuf(e.data.ch, e.data.k)); worker.onerror = () => { worker = 'no'; slow([...asked].filter((k) => !bufs.has(k)).map((k) => { const a = k.split('@'); return [k, a[0], +a[1], +a[2]]; })); }; }
      catch (e) { worker = 'no'; }
    }
    if (worker === 'no') slow(list); else worker.postMessage(list.map((q) => [...q, O.lite]));
  }
  function slow(list) { let i = 0; (function go() { if (i >= list.length) return; const q = list[i++]; if (!bufs.has(q[0])) bufs.set(q[0], toBuf(make(q[1], q[2], q[3], O.lite), q[0])); setTimeout(go, 8); })(); } // 일꾼을 못 쓰는 브라우저: 쉬엄쉬엄
  const ready = (s) => s.need.every((q) => bufs.has(q[0]));

  // 곡 하나를 트는 판. 게임(진짜 시계)과 미리 그려 보기(OfflineAudioContext)가 같이 씀
  function Deck(c, song, out, rev, h, t0, at) {
    const D = { song, g: c.createGain(), t: t0, bar: 0, fi: 0, cyc: 0, i: 0, h, bpm: song.bpm, live: true };
    if (at) { const i = song.form.indexOf(at); if (i >= 0) D.fi = i; }
    D.g.gain.value = song.gain || 1; D.g.connect(out);
    D.duck = c.createGain(); D.duck.connect(D.g); // 큰북이 칠 때 다른 악기가 살짝 비켜 줌
    const send = c.createGain(); send.gain.value = 1; if (rev) send.connect(rev); D.send = send; D.revG = c.createGain(); D.revG.gain.value = 1;
    const lay = (p, x) => { const a = p.min == null ? 1 : clamp((x - p.min) / 0.12 + 0.5, 0, 1), b = p.max == null ? 1 : clamp((p.max - x) / 0.12 + 0.5, 0, 1); return a * b; };
    D.st = song.P.map((p) => {
      const g = c.createGain(), v = p.vol == null ? 0.5 : p.vol; g.gain.value = v * lay(p, h); let e = g;
      if (p.pan && c.createStereoPanner) { const q = c.createStereoPanner(); q.pan.value = p.pan; g.connect(q); e = q; }
      e.connect(p.d != null ? D.g : D.duck); if (rev && p.rev) { const s = c.createGain(); s.gain.value = p.rev; e.connect(s); s.connect(send); }
      return { g, v, on: lay(p, h) };
    });
    D.heat = (x, t) => { D.h = x; song.P.forEach((p, i) => { const q = D.st[i], n = lay(p, x); if (n !== q.on) { q.on = n; q.g.gain.setTargetAtTime(q.v * n, t, 0.45); } }); };
    const sec = () => song.S[song.form[D.fi]];
    const sd = () => 60 / D.bpm / 4;
    D.fire = (e, t) => {
      const p = song.P[e.p], q = D.st[e.p]; if (q.on <= 0) return;
      const two = e.k2 && (D.cyc & 1), b = bufs.get(two ? e.k2 : e.k); if (!b) return;
      const def = I[two ? p.alt : p.i], s = c.createBufferSource(), g = c.createGain(), v = e.v * (p.d != null ? 0.92 + 0.16 * Math.random() : 0.96 + 0.08 * Math.random()), len = e.l * sd();
      s.buffer = b; s.playbackRate.value = two ? e.r2 : e.r; g.gain.setValueAtTime(v, t); s.connect(g); g.connect(q.g); s.start(t);
      if (def.rel && !(p.ring)) { const r = def.rel; g.gain.setTargetAtTime(0, t + Math.max(0.02, len), r / 1.6); s.stop(t + len + r * 4); }
      s.onended = () => g.disconnect();
      if (p.pump) { const d = D.duck.gain; d.setTargetAtTime(1 - p.pump * e.v, t, 0.006); d.setTargetAtTime(1, t + 0.07, 0.07); }
    };
    // until까지의 음을 잡음. now보다 늦은 음은 버림(밀린 소리를 한꺼번에 내지 않게)
    D.run = (now, until) => {
      for (let guard = 0; guard < 4000; guard++) {
        const S = sec(), ev = S.bars[D.bar], w = sd(), sw = song.swing || 0;
        while (D.i < ev.length) { const e = ev[D.i], t = D.t + (e.s + (e.s % 2 === 1 ? sw : 0)) * w + e.dt; if (t >= until) return; if (t >= now - 0.01) D.fire(e, Math.max(t, now)); D.i++; }
        const end = D.t + song.N * w; if (end >= until) return;
        D.t = end; D.i = 0; D.bar++;
        if (D.bar >= S.bars.length) { D.bar = 0; D.fi++; if (D.fi >= song.form.length) { D.fi = song.loop || 0; D.cyc++; } }
        D.bpm = song.bpm * (1 + (song.up || 0) * clamp((D.h - 0.5) * 2, 0, 1)); // 빠르기는 마디가 바뀔 때만
      }
    };
    D.stop = (t, f) => { D.live = false; D.g.gain.cancelScheduledValues(t); D.g.gain.setValueAtTime(D.g.gain.value, t); D.g.gain.linearRampToValueAtTime(0, t + f); send.gain.setTargetAtTime(0, t, f / 3 + 0.01); D.gone = t + f + 0.1; };
    return D;
  }
  // 울림(ConvolverNode)은 소리 장치와 속도가 똑같은 소리만 받음. 맥은 보통 48000이라 44100으로 고정하면 오류가 남
  function impulse(c, T) { const SR = c.sampleRate, n = Math.floor(T * SR), b = c.createBuffer(2, n, SR), R = rng(11); for (let k = 0; k < 2; k++) { const d = b.getChannelData(k); let l = 0; for (let i = 0; i < n; i++) { const u = i / n, x = (R() * 2 - 1) * E(-u * 6.2) * (i < 500 ? i / 500 : 1); l += (x - l) * (0.75 - 0.6 * u); d[i] = l; } } return b; }
  function wire(c, dest, lite) { // 음악 묶음 → 먹먹하게 → 잠깐 줄이기 → 크기 → 스피커
    const w = { in: c.createGain(), lp: c.createBiquadFilter(), duck: c.createGain(), vol: c.createGain(), rev: null };
    w.lp.type = 'lowpass'; w.lp.frequency.value = 18000; w.lp.Q.value = 0.5;
    w.in.connect(w.lp); w.in.gain.value = BASE; w.lp.connect(w.duck); w.duck.connect(w.vol); w.vol.connect(dest);
    if (!lite) { w.rev = c.createConvolver(); w.rev.buffer = impulse(c, 1.5); const g = c.createGain(); g.gain.value = 0.9; w.rev.connect(g); g.connect(w.in); }
    return w;
  }
  const volNow = () => (muted ? 0 : LEVELS[level] * O.trim);

  function tick() {
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    for (let i = old.length - 1; i >= 0; i--) if (now > old[i].gone) { old[i].g.disconnect(); old[i].send.disconnect(); old.splice(i, 1); }
    if (scene && !deck && level > 0) { const s = O.songs[scene.name]; if (s && ready(s)) { deck = Deck(ctx, s, bus.in, bus.rev, heat, Math.max(now + 0.06, startAt), scene.at); } }
    if (deck) deck.run(now, now + (document.hidden ? 1.8 : LOOK)); // 가려진 탭은 브라우저가 1초에 한 번만 깨워 줌
  }
  function drop(f) { if (deck) { deck.stop(ctx.currentTime, f); old.push(deck); deck = null; } }

  const BGM = root.BGM = {
    lib, Deck, wire, bufs, toBuf, // (시험 도구용)
    setup(o) {
      Object.assign(O, o); O.songs = o.songs || root.BGM_SONGS || {};
      try { const v = localStorage.getItem(O.key); if (v !== null && LEVELS[+v] != null) level = +v; else if (o.level != null) level = o.level; } catch (e) { /* 저장 못 씀 */ }
      const go = () => { for (const n of o.first || Object.keys(O.songs)) ask(n); };
      if (level > 0) { if (root.requestIdleCallback) requestIdleCallback(go, { timeout: 1500 }); else setTimeout(go, 300); }
      document.addEventListener('visibilitychange', () => { if (!O.pauseHidden || !ctx) return; if (document.hidden) ctx.suspend(); else ctx.resume(); });
    },
    start(c) {
      if (!c) return; if (c.state === 'suspended' && !document.hidden) { try { c.resume(); } catch (e) { /* 다음에 누를 때 */ } }
      if (ctx) return;
      try { bus = wire(c, c.destination, O.lite); } catch (e) { console.warn('배경음악을 켤 수 없어요:', e); return; } // 음악이 안 나와도 게임 화면은 멈추지 않게
      ctx = c; bus.vol.gain.value = volNow(); if (muf) bus.lp.frequency.value = 520;
      timer = setInterval(tick, 60);
    },
    auto(cb) {
      const AC = root.AudioContext || root.webkitAudioContext; if (!AC) return;
      let c; try { c = new AC(); } catch (e) { return; }
      let done = false; const chk = () => { if (!done && c.state === 'running') { done = true; if (ctx) c.close(); else cb(c); } };
      c.onstatechange = chk; chk(); setTimeout(() => { chk(); if (!done) { done = true; c.onstatechange = null; c.close(); } }, 500);
    },
    load(name) { if (level > 0) ask(name); }, // 곧 쓸 곡의 소리 조각을 미리 만들어 둠
    scene(name, o) {
      o = o || {}; if (scene && name === scene.name && !o.at) return; if (!name && !scene) return;
      scene = name ? { name, at: o.at } : null; if (name) { startAt = ctx ? ctx.currentTime + (o.wait || 0) : 0; if (level > 0) ask(name); }
      if (ctx) { drop(o.fade == null ? 0.5 : o.fade); tick(); }
    },
    heat(x) { x = clamp(+x || 0, 0, 1); if (Math.abs(x - heat) < 0.015 && x !== 0 && x !== 1) return; if (x === heat) return; heat = x; if (deck) deck.heat(x, ctx.currentTime); },
    muffle(on) { on = !!on; if (on === muf) return; muf = on; if (!bus) return; const f = bus.lp.frequency, t = ctx.currentTime; f.cancelScheduledValues(t); f.setValueAtTime(f.value, t); f.exponentialRampToValueAtTime(on ? 520 : 18000, t + (on ? 0.35 : 0.25)); },
    duck(a, hold, back) { if (!bus) return; const p = bus.duck.gain, t = ctx.currentTime; p.cancelScheduledValues(t); p.setTargetAtTime(1 - a, t, 0.03); p.setTargetAtTime(1, t + (hold || 0.4), (back || 0.8) / 3); },
    mute(m) { muted = !!m; if (bus) bus.vol.gain.setTargetAtTime(volNow(), ctx.currentTime, 0.04); },
    level(v) {
      if (v == null) return level; level = clamp(v | 0, 0, 2); try { localStorage.setItem(O.key, String(level)); } catch (e) { /* 저장 못 씀 */ }
      if (bus) bus.vol.gain.setTargetAtTime(volNow(), ctx.currentTime, 0.05); if (!level) { if (ctx) drop(0.2); } else if (scene) { ask(scene.name); tick(); } paint(); return level;
    },
    button(el) { btn = el; el.addEventListener('click', () => BGM.level(level ? level - 1 : 2)); paint(); },
    state() { return { scene: scene && scene.name, playing: !!deck, sec: deck && deck.song.form[deck.fi], bar: deck && deck.bar, heat, muf, level, muted, ctx: ctx && ctx.state, bufs: bufs.size, asked: asked.size }; },
  };
  function paint() { if (btn) btn.textContent = ['🎵 음악 꺼짐', '🎵 음악 작게', '🎵 음악 보통'][level]; }
})(typeof self !== 'undefined' ? self : globalThis);
