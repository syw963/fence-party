// 배경음악 악보 검사: node tools/bgmcheck.js
//  - public/bgm-songs.js의 악보를 읽어 마디 길이 · 음 이름 · 없는 악기를 확인함 (틀린 곳이 있으면 어느 곡 어느 마디인지 알려 주고 실패로 끝남)
//  - 화음과 반음으로 부딪히는 긴 가락 음을 알려 줌 (일부러 넣은 지나가는 음도 나오니 참고만)
//  - 곡마다 길이, 소리 조각이 차지하는 메모리(큰 화면은 스테레오, 폰은 lite라 모노)를 보여 줌
const path = require('path'), PUB = path.join(__dirname, '..', 'public');
const B = require(path.join(PUB, 'bgm.js')); require(path.join(PUB, 'bgm-songs.js'));
const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'], mod = (x) => ((x % 12) + 12) % 12;
const need = new Map();
for (const [name, song] of Object.entries(globalThis.BGM_SONGS)) {
  try { B.compile(song, name); } catch (e) { console.log(`✗ ${name}: ${e.message}`); process.exitCode = 1; continue; }
  for (const q of song.need) need.set(q[0], q);
  const bars = song.form.reduce((n, f) => n + song.S[f].bars.length, 0), notes = song.form.reduce((n, f) => n + song.S[f].bars.reduce((a, b) => a + b.length, 0), 0), sec = bars * song.N * 15 / song.bpm;
  console.log(`✓ ${name}: ${song.form.join(' ')} · ${bars}마디 ${sec.toFixed(0)}초 · 1초에 음 최대 ${(notes / sec).toFixed(0)}개`);
  for (const [sn, S] of Object.entries(song.S)) S.bars.forEach((ev, b) => ev.forEach((e) => {
    const p = song.P[e.p]; if (p.m == null || (e.l < 3 && e.s % 4)) return;
    const c = S.ch[b], ch = c[Math.min(c.length - 1, Math.floor(e.s / song.N * c.length))], rel = mod(e.m - ch.root), tones = ch.iv.map(mod);
    if (!tones.includes(rel) && tones.some((x) => mod(rel - x) === 1)) console.log(`    ${sn}절 ${b + 1}마디 ${p.k}: ${ch.name} 위의 ${NAMES[mod(e.m)]}`);
  }));
}
for (const mono of [false, true]) { let n = 0; for (const q of need.values()) for (const o of B.make(q[1], q[2], q[3], mono)) { n += o.length * 4; if (o.some((x) => x !== x)) { console.log('✗ 소리가 깨짐:', q[0]); process.exitCode = 1; } } console.log(`소리 조각 ${need.size}개 · ${mono ? '폰' : '큰 화면'} ${(n / 1e6).toFixed(1)}MB`); }
