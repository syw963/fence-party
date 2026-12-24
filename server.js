// FENCE PARTY 서버: 1대1 펜싱. 노트북은 큰 화면(서버 · 판정), 폰은 터치 컨트롤러.
// - 메인 화면(노트북): http://localhost:PORT/host
// - 폰: http://<노트북 주소>:PORT/ (터치) · https://<노트북 주소>:PORT+100/ (휘두르기)
//   다른 네트워크에서 허브의 문을 거쳐 온 폰은 주소 하나(https, 여기로는 http로 들어옴)로 둘 다 함 → 어느 모드인지는 폰이 말해 줌(hello · join의 motion)
// - 찌르기 · 막기 · 참가 · 점수는 빠지면 안 되니 웹소켓으로. 걷기 · 칼 기울기는 새것만 있으면 되니 빠른 길(허브 link/server.js)로, 번호를 붙여 계속 다시 보냄
// - 판정은 전부 서버가 함 (찌르기가 닿는 순간, 막기 시간 창, 점수). 폰은 '무엇을 눌렀는지'만 보냄.
// - 대기열: 들어온 순서대로 줄을 서고, 이긴 사람이 남아서 다음 도전자를 받음 (연승 제한 있음)
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { exec } = require('child_process');
const { WebSocketServer, WebSocket } = require('ws');
const qrcode = require('qrcode-generator');

const PUBLIC_DIR = path.join(__dirname, 'public');
let port = Number(process.env.PORT) || 3003;
const MAX_PLAYERS = 8;

// ---------- 규칙 (시간은 ms, 거리는 m) ----------
const TICK_MS = 1000 / 60;
const PISTE = 6.5;          // 피스트(경기장) 반 길이
const START_X = 2.0;        // 시작 자리 (가운데에서)
const MIN_GAP = 0.7;        // 두 사람이 이보다 가까워지지 않음
const BODY = 0.22;          // 몸 중심에서 앞면까지
const REACH0 = 1.5;         // 가만히 있을 때 몸 중심에서 칼끝까지
const SPEED_F = 2.2, SPEED_B = 1.7; // 앞으로 / 뒤로 걷는 빠르기 (m/s)
// wind: 준비 동작 · act: 칼이 뻗는 구간(이때만 닿음) · rec: 거두는 시간(빈틈) · ext: 팔이 더 뻗는 길이 · step: 몸이 앞으로 나가는 길이
const ATK = {
  lunge: { wind: 45, act: 140, rec: 300, ext: 0.45, step: 0.6 },
  riposte: { wind: 0, act: 130, rec: 260, ext: 0.45, step: 0.5 },
  heavy: { wind: 130, act: 170, rec: 560, ext: 0.6, step: 1.0 },
};
const PARRY_WIN = 150;      // 막기(패리): 찌르기가 닿기 전 이 시간 안에 쓸었으면 성공
const PARRY_LATE = 40;      // 닿은 뒤 이만큼 늦게 온 막기도 봐줌 (와이파이 지연 여유). 판정은 닿고 나서 이만큼 뒤에 내림
const LATE_MAX = 120;       // 막는 폰의 전파가 잠깐 끊겨 있으면 판정을 이만큼까지 더 기다림. 막기가 '제때 눌렀는데 늦게 온 것'이면 성공으로 침 (보통 때는 안 씀)
const PARRY_REC = 260;      // 막기 뒤 빈틈 (막기만 계속 누르지 못하게)
const STUN_PARRIED = 520;   // 막힌 쪽이 굳는 시간
const RIPOSTE_WIN = 700;    // 막은 쪽의 반격 찬스 (이 안에 찌르면 준비 동작 없이 바로 나감)
const RECOIL_MS = 260;      // 같은 높이 칼에 막혀 튕겨 나는 시간
const CHARGE_MIN = 450;     // 강한 찌르기: 이만큼 모아야 나감
const CHARGE_MAX = 2000;    // 이만큼 모으면 저절로 나감
const HOLD_SLACK = 50;      // 폰이 잰 '누르고 있던 시간'은 서버가 본 시간보다 이만큼까지만 길 수 있음
const SILENT_MS = 300, SILENT_WS = 500, SILENT_OUT = 800; // 경기 중인 폰이 이만큼 조용하면(전파 끊김) 걷기를 멈춤. 마지막 입력대로 계속 걸어가지 않게 (SILENT_WS: 빠른 길이 안 열린 폰. 웹소켓은 하나만 사라져도 0.2~0.3초쯤 멈추므로 더 기다림. SILENT_OUT: 다른 네트워크에서 멀리 돌아오는 폰)
const DOUBLE_MS = 40;       // 두 사람 칼이 이 안에 같이 닿으면 동시 찌르기 (점수 없음)
const HITSTOP_TOUCH = 100, HITSTOP_CLASH = 60; // 맞았을 때 / 칼끼리 부딪혔을 때 잠깐 멈춤
const TOUCH_PAUSE = 1500, READY_MS = 1100, OVER_MS = 4500;
const MAX_STREAK = 3;       // 이만큼 연속으로 이기면 (3명 이상일 때) 줄 뒤로 가서 쉬어요
// ---------- 기록 (허브 계정별) ----------
// 허브로 들어온 사람만 계정 아이디로 쌓임 (손님 · 로봇은 안 쌓임). 로봇과 한 경기는 연습이라 승패에 안 넣음.
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const REC_FILE = path.join(DATA_DIR, 'records.json');
let records = {};
try { const v = JSON.parse(fs.readFileSync(REC_FILE, 'utf8')); if (v && typeof v === 'object') records = v; } catch { /* 처음 */ }
let recTimer = null;
function saveRecords() {
  clearTimeout(recTimer);
  recTimer = setTimeout(() => {
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(REC_FILE + '.tmp', JSON.stringify(records, null, 1)); fs.renameSync(REC_FILE + '.tmp', REC_FILE); }
    catch (e) { console.log('  기록 저장 실패: ' + e.message); }
  }, 300);
}
const okAcct = (id) => typeof id === 'string' && id && id !== '__proto__' && id !== 'constructor';
function rec(acct) {
  if (!okAcct(acct)) return null;
  if (!Object.prototype.hasOwnProperty.call(records, acct)) records[acct] = { w: 0, l: 0, tf: 0, ta: 0, best: 0, streak: 0 };
  return records[acct];
}
const recOut = (acct) => { const r = okAcct(acct) && Object.prototype.hasOwnProperty.call(records, acct) ? records[acct] : null; return r ? { w: r.w, l: r.l, tf: r.tf, ta: r.ta, best: r.best } : null; };

const COLORS = ['#2f8bff', '#ff3d5a', '#3ddc5b', '#ffc21a', '#b05cff', '#ff8a1a', '#1fd6c8', '#ff5cc8'];

// ---------- 허브(party-hub) ----------
// 허브로 켜지면 HUB_URL이 넘어옴. 로그인은 허브에서 하고, 여기는 폰이 가져온 표(token)를 허브에 물어 누구인지 앎.
const HUB_URL = process.env.HUB_URL || null, HUB_PORT = Number(process.env.HUB_PORT) || 0, HUB_DIR = process.env.HUB_DIR || null;
// 빠른 길: 허브 폴더에 있는 것을 여섯 게임이 같이 씀. 허브 없이 켰으면 null이고 전부 웹소켓으로 감
const LINK = (() => { try { return require(path.join(HUB_DIR, 'link', 'server.js')); } catch { return null; } })();
function hubWho(token, cb) {
  if (!HUB_URL || typeof token !== 'string' || token.length < 10 || token.length > 100) return cb(null);
  let done = false; const fin = (v) => { if (!done) { done = true; cb(v); } };
  const req = http.get(HUB_URL + '/api/who?t=' + encodeURIComponent(token), (r) => { let b = ''; r.on('data', (c) => { b += c; }); r.on('end', () => { try { const j = JSON.parse(b); fin(typeof j.id === 'string' ? j.id : null); } catch { fin(null); } }); });
  req.on('error', () => fin(null)); req.setTimeout(3000, () => { req.destroy(); fin(null); });
}

// ---------- 네트워크 주소 ----------
const isV4 = (a) => a.family === 'IPv4' || a.family === 4;
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces() || {})) for (const a of list || []) if (isV4(a) && !a.internal && !a.address.startsWith('169.254.')) out.push({ name, address: a.address });
  // 맥이 인터넷 공유로 와이파이를 직접 만들면 폰들은 bridge100(보통 192.168.2.1) 쪽에 있음 → 맨 앞. (192.168.64부터는 가상 컴퓨터가 쓰는 자리라 뺌)
  // 아이폰을 USB로 꽂은 쪽(172.20.10.x)은 다른 폰이 닿을 수 없으니 뒤로. 단, en0이면 맥이 아이폰 핫스팟에 붙은 것이라 그대로
  const rank = ({ name: n, address: a }) => (/^bridge1\d\d$/.test(n) && /^192\.168\.([2-9]|[1-5]\d|6[0-3])\./.test(a) ? 0 : n === 'en0' ? 1 : a.startsWith('172.20.10.') ? 4 : /^en\d+$/.test(n) ? 2 : /^(eth|wl)/.test(n) ? 3 : 5);
  return out.sort((a, b) => rank(a) - rank(b));
}
function joinUrl() {
  const lan = lanAddresses();
  return `http://${process.env.HOST_IP || (lan[0] && lan[0].address) || 'localhost'}:${HUB_PORT || port}/`; // (허브로 켰으면 QR은 허브 주소)
}
function isLocal(addr) {
  const a = String(addr || '').replace(/^::ffff:/, '');
  if (!a) return false;
  if (a === '127.0.0.1' || a === '::1') return true;
  for (const list of Object.values(os.networkInterfaces() || {})) for (const i of list || []) if (i.address === a) return true;
  return false;
}

// ---------- 사람 · 대기열 ----------
const players = new Map(); // key(폰이 만든 비밀 값) → { key, id, name, color, ws, up, acct, bot, wins, streak, lostAt }
const byId = (id) => { for (const p of players.values()) if (p.id === id) return p; return null; };
let nextId = 1;
let order = [];             // 줄 선 순서 (아이디). [0] 대 [1]이 지금 경기
const hosts = new Set();
let phase = 'lobby';        // lobby → ready → fight → touch → (ready … ) → over → ready (다음 경기)
let phaseEnd = 0;
let target = 5;             // 몇 점 먼저 내면 이기는지
let bout = null;            // { L, R } 펜서 둘
let lastWin = null;         // 직전 경기 결과 (화면 표시용)
let simT = 0, lastReal = Date.now(), freezeUntil = 0;
const cleanName = (s) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 12);
const validKey = (k) => typeof k === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(k);
function freeColor() { const used = new Set([...players.values()].map((p) => p.color)); return COLORS.find((c) => !used.has(c)) || COLORS[nextId % COLORS.length]; }

// ---------- 펜서 ----------
function fencer(p, side) {
  return { id: p.id, p, side, face: side === 'L' ? 1 : -1, x: side === 'L' ? -START_X : START_X, mv: 0, line: 1, aim: null, st: 'idle', stT: 0, stEnd: 0, atk: null, parryAt: -1e9, parryLate: 0, ripUntil: -1e9, chgAt: 0, score: 0 };
}
function setSt(f, st, dur) { f.st = st; f.stT = simT; f.stEnd = dur ? simT + dur : 0; }
function other(f) { return bout && (f === bout.L ? bout.R : bout.L); }
const fighting = () => phase === 'fight' && bout;
// 칼이 지금 얼마나 뻗었는지 (0..1) — 공격 중일 때
function extK(f) {
  if (f.st !== 'atk' || !f.atk) return 0;
  const s = ATK[f.atk.type], e = simT - f.stT;
  if (f.atk.hold) return 1; // 닿아서 판정을 기다리는 중
  if (e < s.wind) return 0;
  if (e < s.wind + s.act) return Math.min(1, (e - s.wind) / (s.act * 0.6));
  return Math.max(0, 1 - (e - s.wind - s.act) / s.rec);
}
const tipX = (f) => f.x + f.face * (REACH0 + extK(f) * ATK[f.atk ? f.atk.type : 'lunge'].ext);

function startAttack(f, type) {
  f.atk = { type, line: f.line, contactAt: 0, done: false, hold: false, prevK: 0 }; // (찌르는 높이는 시작할 때 정해짐)
  setSt(f, 'atk');
  fxAll({ k: type === 'heavy' ? 'heavy' : 'swing', side: f.side });
}
// late: 평소보다 늦게 온 만큼(ms, lateness) · held: 폰이 잰 '누르고 있던 시간'(release에만)
function act(f, a, v, late = 0, held) {
  if (a === 'line') { const n = Number(v); if (n === 0 || n === 1 || n === 2) f.line = n; return; }
  if (!fighting()) return;
  const free = f.st === 'idle';
  if (a === 'lunge') {
    if (!free && f.st !== 'charge') return;
    startAttack(f, simT < f.ripUntil ? 'riposte' : 'lunge'); f.ripUntil = -1e9;
  } else if (a === 'parry') {
    if (!free && f.st !== 'charge') return;
    f.parryAt = simT; f.parryLate = Math.min(LATE_MAX, late); setSt(f, 'parry', PARRY_WIN + PARRY_REC);
    // 이미 닿아서 판정을 기다리는 상대 찌르기가 있으면 바로 확인 (늦게 온 막기 여유)
  } else if (a === 'charge') {
    if (!free) return;
    f.chgAt = simT - Math.min(500, late); setSt(f, 'charge'); // (늦게 온 만큼은 이미 누르고 있던 것)
    fxAll({ k: 'charge', side: f.side });
  } else if (a === 'release') {
    if (f.st !== 'charge') return;
    // 폰이 잰 시간을 씀: 폰에 금색이 보였으면 나감. (도착한 시각으로 재면 '누름'이 0.06초만 늦게 와도 안 나갔음)
    const here = simT - f.chgAt, hold = typeof held === 'number' ? Math.min(held, here + HOLD_SLACK) : here;
    if (hold >= CHARGE_MIN) startAttack(f, 'heavy');
    else { setSt(f, 'idle'); fxAll({ k: 'chargeoff', side: f.side }); }
  } else if (a === 'cancel') {
    if (f.st === 'charge') { setSt(f, 'idle'); fxAll({ k: 'chargeoff', side: f.side }); }
  }
}

function step(dt) {
  const { L, R } = bout;
  for (const f of [L, R]) {
    // 상태가 끝났는지
    if (f.stEnd && simT >= f.stEnd) setSt(f, 'idle');
    if (f.st === 'charge' && simT - f.chgAt >= CHARGE_MAX) startAttack(f, 'heavy');
    if (f.st === 'atk' && !f.atk.hold) {
      const s = ATK[f.atk.type];
      const k = extK(f), e = simT - f.stT;
      if (e < s.wind + s.act) { f.x += f.face * s.step * Math.max(0, k - f.atk.prevK); f.atk.prevK = Math.max(f.atk.prevK, k); }
      if (e >= s.wind + s.act + s.rec) { f.atk = null; setSt(f, 'idle'); }
    }
    // 걷기 (screen 방향: +1 오른쪽)
    let sp = 0;
    if (f.st === 'idle') sp = 1; else if (f.st === 'charge') sp = 0.45; else if (f.st === 'parry') sp = 0.6;
    if (sp && f.mv) f.x += f.mv * (f.mv * f.face > 0 ? SPEED_F : SPEED_B) * sp * dt;
    if (f.st === 'recoil') f.x -= f.face * 1.2 * dt;
  }
  // 겹치지 않게 · 피스트 밖으로 안 나가게
  if (R.x - L.x < MIN_GAP) { const mid = (L.x + R.x) / 2; L.x = mid - MIN_GAP / 2; R.x = mid + MIN_GAP / 2; }
  if (L.x < -PISTE) L.x = -PISTE; if (R.x > PISTE) R.x = PISTE;
  if (R.x - L.x < MIN_GAP) { if (L.x <= -PISTE) R.x = L.x + MIN_GAP; else L.x = R.x - MIN_GAP; }

  // 칼끝이 상대 몸에 닿았는지 (뻗는 구간에서만)
  for (const f of [L, R]) {
    if (f.st !== 'atk' || f.atk.done || f.atk.contactAt) continue;
    const s = ATK[f.atk.type], e = simT - f.stT;
    if (e < s.wind || e >= s.wind + s.act) continue;
    const o = other(f);
    if (f.face * (tipX(f) - (o.x - o.face * BODY)) >= 0) { f.atk.contactAt = simT; f.atk.hold = true; }
  }
  // 판정 (닿고 PARRY_LATE 뒤. 막기가 이미 들어와 있으면 바로. 막는 쪽 폰의 전파가 끊겨 있으면 LATE_MAX까지 더 기다림)
  const due = (f) => f.st === 'atk' && f.atk.hold && !f.atk.done && (parryOk(other(f), f.atk.contactAt) || (simT - f.atk.contactAt >= PARRY_LATE && !waitParry(f)));
  const dL = due(L), dR = due(R);
  if (dL || dR) {
    const pend = (f) => f.st === 'atk' && f.atk.hold && !f.atk.done;
    if (pend(L) && pend(R) && Math.abs(L.atk.contactAt - R.atk.contactAt) <= DOUBLE_MS) {
      // 둘 다 같이 닿음 → 동시 찌르기: 점수 없이 다시
      L.atk.done = R.atk.done = true;
      return point(null, 'double');
    }
    resolve(pend(L) && pend(R) ? (L.atk.contactAt <= R.atk.contactAt ? L : R) : dL ? L : R); // (기다리는 사이 둘 다 닿았으면 먼저 닿은 쪽부터)
  }
}
function parryOk(d, contactAt) { return d.parryAt >= contactAt - PARRY_WIN && d.parryAt - d.parryLate <= contactAt + PARRY_LATE; }
// 막기가 오는 중일 수도 있는지. 원래 판정할 순간의 막는 쪽 모습을 적어 둠 (기다리는 동안 바뀐 것이 '같은 높이로 막기'를 바꾸지 않게)
function waitParry(a) {
  const d = other(a), c = d.p.ws;
  if (!a.atk.seen) a.atk.seen = { st: d.st, line: d.line };
  return !!c && c.hush > 0 && a.atk.type !== 'heavy' && simT - a.atk.contactAt < PARRY_LATE + LATE_MAX && (a.atk.seen.st === 'idle' || a.atk.seen.st === 'charge');
}

function resolve(a) {
  const d = other(a), type = a.atk.type, al = a.atk.line;
  a.atk.done = true; a.atk.hold = false;
  const parried = parryOk(d, a.atk.contactAt), g = a.atk.seen || d; // g: 원래 판정할 순간의 막는 쪽
  if (type === 'heavy') {
    // 강한 찌르기는 막기 · 같은 높이 칼로 못 막음 (가드 브레이크). 대신 늦고, 빗나가면 빈틈이 큼
    const guarded = parried || (g.line === al && (g.st === 'idle' || g.st === 'parry'));
    return point(a, guarded ? 'break' : 'heavy');
  }
  if (parried) {
    setSt(a, 'stun', STUN_PARRIED); a.atk = null;
    setSt(d, 'idle'); d.ripUntil = simT + RIPOSTE_WIN;
    freezeUntil = Date.now() + HITSTOP_CLASH;
    fxAll({ k: 'parried', side: d.side, x: (a.x + d.x) / 2 });
    fxTo(d, 'parry_ok'); fxTo(a, 'parried');
    return;
  }
  if (g.line === al && (g.st === 'idle' || g.st === 'recoil')) {
    setSt(a, 'recoil', RECOIL_MS); a.atk = null;
    freezeUntil = Date.now() + HITSTOP_CLASH;
    fxAll({ k: 'blocked', side: d.side, x: (a.x + d.x) / 2, line: al });
    fxTo(d, 'block_ok'); fxTo(a, 'blocked');
    return;
  }
  point(a, type === 'riposte' ? 'riposte' : 'lunge');
}

function point(a, kind) {
  const now = Date.now();
  freezeUntil = now + HITSTOP_TOUCH;
  phase = 'touch'; phaseEnd = now + HITSTOP_TOUCH + TOUCH_PAUSE;
  if (!a) { fxAll({ k: 'double', x: (bout.L.x + bout.R.x) / 2 }); fxTo(bout.L, 'blocked'); fxTo(bout.R, 'blocked'); }
  else {
    a.score++;
    const d = other(a);
    fxAll({ k: 'touch', side: a.side, kind, x: d.x - d.face * BODY, line: a.atk ? a.atk.line : a.line, score: [bout.L.score, bout.R.score] });
    fxTo(a, 'hit'); fxTo(d, kind === 'break' ? 'broken' : 'hurt');
  }
  pushAll();
}

function resetBoutPositions() {
  for (const f of [bout.L, bout.R]) { f.x = f.side === 'L' ? -START_X : START_X; f.atk = null; setSt(f, 'idle'); f.ripUntil = -1e9; f.parryAt = -1e9; }
}

// ---------- 경기 진행 ----------
function startBout() {
  order = order.filter((id) => byId(id));
  if (order.length < 2) { bout = null; phase = 'lobby'; return pushAll(); }
  const a = byId(order[0]), b = byId(order[1]);
  for (const q of [a, b]) if (q.bot) { q.bot.jobs = []; q.bot.reacting = false; }
  bout = { L: fencer(a, 'L'), R: fencer(b, 'R') };
  phase = 'ready'; phaseEnd = Date.now() + READY_MS + 900;
  fxAll({ k: 'bout' });
  console.log(`  경기: ${a.name} 대 ${b.name}`);
  pushAll();
}
function endBout(winSide) {
  const W = bout[winSide], Lo = other(W);
  W.p.wins++; W.p.streak++; Lo.p.streak = 0;
  if (!W.p.bot && !Lo.p.bot) { // 사람끼리 한 경기만 기록
    const rw = rec(W.p.acct), rl = rec(Lo.p.acct);
    if (rw) { rw.w++; rw.streak++; rw.best = Math.max(rw.best, rw.streak); rw.tf += W.score; rw.ta += Lo.score; }
    if (rl) { rl.l++; rl.streak = 0; rl.tf += Lo.score; rl.ta += W.score; }
    if (rw || rl) saveRecords();
  }
  lastWin = { name: W.p.name, color: W.p.color, score: [bout.L.score, bout.R.score], streak: W.p.streak };
  console.log(`  ${W.p.name} 승 (${bout.L.score}:${bout.R.score})`);
  // 진 사람은 줄 맨 뒤로, 이긴 사람은 남음 (연승 제한에 걸리면 이긴 사람도 맨 뒤로)
  order = order.filter((id) => id !== W.id && id !== Lo.id);
  if (W.p.streak >= MAX_STREAK && order.length >= 1) { order.push(Lo.id, W.id); W.p.streak = 0; lastWin.rest = true; }
  else order = [W.id, ...order, Lo.id];
}
function forfeit(f) { // 경기 중인 사람이 오래 끊김 → 상대 승
  const o = other(f); o.score = Math.max(o.score, target);
  phase = 'over'; phaseEnd = Date.now() + OVER_MS;
  endBout(o.side); fxAll({ k: 'over', side: o.side, forfeit: true }); pushAll();
}

// ---------- 폰 연결 살피기 ----------
// 폰이 적어 보낸 시각(k)으로 이 소식이 평소보다 얼마나 늦게 왔는지 잼. 폰 시계가 몇 시인지는 몰라도, 최근 5~10초에 가장 빨리 온 것과 견주면 됨.
// 0.02초까지는 보통 흔들림으로 보고 0 → 평소의 판정은 예전과 똑같음
function lateness(c, k) {
  if (!Number.isFinite(k)) return 0; // (예전 화면)
  const t = performance.now(), d = t - k;
  if (!(t - c.lagAt < 5000)) { c.lagOld = c.lagMin === undefined ? d : c.lagMin; c.lagMin = d; c.lagAt = t; }
  c.lagMin = Math.min(c.lagMin, d);
  const late = d - Math.min(c.lagMin, c.lagOld); return late < 20 ? 0 : late;
}
// 경기 중인 폰은 안 바뀌어도 0.1초(움직이는 중엔 0.033초)마다 다시 보냄 → 조용하면 전파가 끊긴 것. (번호를 안 붙이는 예전 화면은 그대로 둠)
// 시간은 틱마다 최대 0.1초씩만 셈: 이 컴퓨터가 잠깐 버벅인 것을 폰 탓으로 보지 않게
function watchPhone(f, dt) {
  const c = f.p.ws; if (!c || !c.inN) return;
  c.quiet += dt;
  if (c.quiet > (LINK && c.link && LINK.path(c) === 'fast' ? SILENT_MS : c.link && c.link.out ? SILENT_OUT : SILENT_WS)) f.mv = 0;
  c.hush = c.quiet > c.gap + 45 && c.quiet < 1000 ? 30 : Math.max(0, c.hush - dt); // (돌아온 뒤 0.03초까지: 밀려 있던 막기가 조금 늦게 뒤따라옴)
}

function tick() {
  const real = Date.now(), dt = Math.min(100, real - lastReal); lastReal = real;
  if (bout && phase !== 'lobby') {
    for (const f of [bout.L, bout.R]) if (!f.p.bot && !f.p.up && real - f.p.lostAt > 10000 && phase !== 'over') return forfeit(f);
    for (const f of [bout.L, bout.R]) watchPhone(f, dt);
    if (real >= freezeUntil) {
      if (phase === 'fight') { simT += dt; bots(real); step(dt / 1000); }
      if (phase === 'touch' && real >= phaseEnd) {
        const w = bout.L.score >= target ? 'L' : bout.R.score >= target ? 'R' : null;
        if (w) { phase = 'over'; phaseEnd = real + OVER_MS; endBout(w); fxAll({ k: 'over', side: w }); }
        else { resetBoutPositions(); phase = 'ready'; phaseEnd = real + READY_MS; }
        pushAll();
      } else if (phase === 'ready' && real >= phaseEnd) { phase = 'fight'; fxAll({ k: 'go' }); pushAll(); }
      else if (phase === 'over' && real >= phaseEnd) startBout();
    }
  }
  hostFrame(real);
}
setInterval(tick, TICK_MS);

// ---------- 연습 상대 (봇) ----------
let botSeq = 0;
function addBot() {
  if (players.size >= MAX_PLAYERS) return;
  const id = nextId++; botSeq++;
  const p = { key: 'bot' + id, id, name: '연습 로봇 ' + botSeq, color: freeColor(), ws: null, up: true, acct: null, bot: { next: 0, jobs: [], want: 2.6 }, wins: 0, streak: 0, lostAt: 0 };
  players.set(p.key, p); order.push(id); pushAll();
}
function bots(real) {
  for (const f of [bout.L, bout.R]) {
    const B = f.p.bot; if (!B) continue;
    for (let i = B.jobs.length - 1; i >= 0; i--) if (real >= B.jobs[i].at) { const j = B.jobs.splice(i, 1)[0]; j.fn(); }
    if (real < B.next) continue;
    B.next = real + 60 + Math.random() * 60;
    const o = other(f), gap = Math.abs(o.x - f.x);
    const lungeReach = REACH0 + ATK.lunge.ext + ATK.lunge.step + BODY;
    if (simT < f.ripUntil && f.st === 'idle') { act(f, 'lunge'); continue; }
    // 상대가 찌르러 오면: 막기(시간 맞추기) 또는 같은 높이로 막기
    if (o.st === 'atk' && o.atk && !o.atk.done && !B.reacting) {
      B.reacting = true;
      const r = Math.random();
      if (o.atk.type === 'heavy') { f.mv = -f.face; B.jobs.push({ at: real + 400, fn: () => { B.reacting = false; } }); }
      else if (r < 0.4) B.jobs.push({ at: real + 40 + Math.random() * 90, fn: () => { act(f, 'parry'); B.reacting = false; } });
      else if (r < 0.65) { f.line = o.line; B.jobs.push({ at: real + 300, fn: () => { B.reacting = false; } }); }
      else B.jobs.push({ at: real + 300, fn: () => { B.reacting = false; } });
      continue;
    }
    if (o.st === 'charge') { // 모으는 중: 빈틈이면 찌르고, 아니면 물러남
      if (gap < lungeReach - 0.05 && Math.random() < 0.3 && f.st === 'idle') act(f, 'lunge'); else f.mv = -f.face;
      continue;
    }
    if (f.st === 'charge') continue;
    if (Math.random() < 0.02) f.line = Math.floor(Math.random() * 3);
    if (Math.random() < 0.04) B.want = lungeReach - 0.5 + Math.random() * 0.9; // (가끔은 찌를 수 있는 거리까지 들어감)
    const diff = gap - B.want;
    f.mv = Math.abs(diff) < 0.15 ? 0 : diff > 0 ? f.face : -f.face;
    const heavyReach = REACH0 + ATK.heavy.ext + ATK.heavy.step + BODY;
    if (f.st === 'idle' && gap > lungeReach && gap < heavyReach - 0.3 && o.st !== 'atk' && Math.random() < 0.012) { act(f, 'charge'); B.jobs.push({ at: real + 480 + Math.random() * 250, fn: () => act(f, 'release') }); }
    else if (f.st === 'idle' && gap < lungeReach - 0.08 && Math.random() < 0.13) {
      if (Math.random() < 0.1) { act(f, 'charge'); B.jobs.push({ at: real + 520 + Math.random() * 300, fn: () => act(f, 'release') }); }
      else act(f, 'lunge');
    } else if (f.st === 'idle' && o.st === 'atk' && o.atk && o.atk.done && gap < lungeReach && Math.random() < 0.5) act(f, 'lunge'); // 빗나간 상대를 벌함
  }
}

// ---------- 보내기 ----------
function send(ws, m) { if (ws && ws.readyState === 1) ws.send(typeof m === 'string' ? m : JSON.stringify(m)); }
function fxAll(m) { const s = JSON.stringify(Object.assign({ t: 'fx' }, m)); for (const ws of hosts) send(ws, s); }
function fxTo(f, k) { if (f.p.ws) send(f.p.ws, { t: 'fx', k }); }
function fv(f) {
  return { id: f.id, name: f.p.name, color: f.p.color, side: f.side, score: f.score, x: Math.round(f.x * 1000) / 1000, st: f.st, e: Math.round(simT - f.stT), ext: Math.round(extK(f) * 100) / 100, type: f.atk ? f.atk.type : null, line: f.line, aim: f.aim, chg: f.st === 'charge' ? Math.min(1, (simT - f.chgAt) / CHARGE_MIN) : 0, rip: simT < f.ripUntil, mv: f.mv, motion: !!f.p.motion };
}
function queueList() { return order.map((id) => byId(id)).filter(Boolean).map((p) => ({ id: p.id, name: p.name, color: p.color, bot: !!p.bot, up: !!p.up, wins: p.wins, streak: p.streak, acct: p.acct, rec: recOut(p.acct), motion: !!p.motion })); }
function hostSnap() {
  return { t: 'snap', phase, target, cd: Math.max(0, phaseEnd - Date.now()), queue: queueList(), bout: bout ? { L: fv(bout.L), R: fv(bout.R) } : null, last: lastWin, url: joinUrl(), max: MAX_PLAYERS };
}
let lastHost = 0;
function hostFrame(real) { // 경기 중엔 매 틱(초당 60번, 메인 화면은 같은 컴퓨터라 부담 없음), 아니면 바뀔 때만
  if (!hosts.size) return;
  if (bout && phase !== 'lobby' && real - lastHost >= 15) { lastHost = real; const s = JSON.stringify(hostSnap()); for (const ws of hosts) send(ws, s); }
}
let pushTimer = null;
function pushAll() { // 폰 · 메인 화면에 상태 알림 (모아서)
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    const s = JSON.stringify(hostSnap()); for (const ws of hosts) send(ws, s);
    for (const p of players.values()) if (p.ws) phoneState(p);
  }, 30);
}
function phoneState(p) {
  const pos = order.indexOf(p.id);
  const f = bout && (bout.L.id === p.id ? bout.L : bout.R.id === p.id ? bout.R : null);
  const o = f && other(f);
  const m = {
    t: 'me', phase, target, pos, n: order.length,
    side: f ? f.side : null, score: f ? f.score : 0, line: f ? f.line : 1,
    opp: o ? { name: o.p.name, color: o.p.color, score: o.score } : null,
    fight: bout ? [{ name: bout.L.p.name, color: bout.L.p.color, score: bout.L.score }, { name: bout.R.p.name, color: bout.R.p.color, score: bout.R.score }] : null,
    next: !f && order[2] === p.id, wins: p.wins, streak: p.streak, last: lastWin, acct: p.acct, rec: recOut(p.acct),
  };
  const s = JSON.stringify(m);
  if (s !== p.lastSent) { p.lastSent = s; send(p.ws, s); }
}

// ---------- 메시지 ----------
// ---------- WebRTC (휘두르기 모드: 폰 ↔ 큰 화면 브라우저 직접 연결) ----------
// 큰 화면 브라우저와 서버는 같은 컴퓨터라, 폰 → (WebRTC) → 큰 화면 → (같은 컴퓨터 웹소켓) → 서버로 와도 덧붙는 시간은 거의 없음.
// 서버는 연결 준비 신호만 중계하고, 큰 화면이 넘겨준 입력(찌르기 · 막기 · 걷기)을 그 폰이 보낸 것으로 처리함.
const rtcConns = new Map(); // rid → 폰 연결
const activeHost = () => { let a = null; for (const h of hosts) a = h; return a; };
const cleanIp = (a) => String(a || '').replace(/^::ffff:/, '');
// 브라우저는 자기 주소를 'xxxx.local' 이름으로 숨기는데, 와이파이가 그 이름 찾기를 막으면 연결이 안 됨 → 서버가 아는 실제 주소로 바꿔 넣음 (swing-party 방식)
const MDNS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.local/gi;
function rewrite(data, ip) {
  if (!ip || !data || typeof data !== 'object') return data;
  const out = Object.assign({}, data);
  if (typeof out.sdp === 'string') out.sdp = out.sdp.replace(MDNS, ip);
  if (out.candidate && typeof out.candidate === 'object' && typeof out.candidate.candidate === 'string') out.candidate = Object.assign({}, out.candidate, { candidate: out.candidate.candidate.replace(MDNS, ip) });
  return out;
}
const RELAY_OK = new Set(['act', 'in', 'cheer']);

function onHost(ws, m) {
  if (m.t === 'sig') { const c = rtcConns.get(m.rid); if (c && m.data && typeof m.data === 'object') send(c, { t: 'sig', data: rewrite(m.data, cleanIp(c.localAddr)) }); return; }
  if (m.t === 'relay') { const c = rtcConns.get(m.rid); if (c && m.m && typeof m.m === 'object' && RELAY_OK.has(m.m.t)) { if (process.env.RTC_DEBUG) console.log('  relay', m.m.t, m.m.a || ''); onPhone(c, m.m); } return; }
  if (m.t === 'start') { if (phase === 'lobby' && order.length >= 2) { if ([3, 5, 7].includes(m.target)) target = m.target; startBout(); } return; }
  if (m.t === 'target') { if ([3, 5, 7].includes(m.v) && phase === 'lobby') { target = m.v; pushAll(); } return; }
  if (m.t === 'stop') { bout = null; phase = 'lobby'; lastWin = null; pushAll(); return; }
  if (m.t === 'bot') { addBot(); return; }
  if (m.t === 'unbot') { // 대기열 뒤쪽 봇부터 뺌 (경기 중인 봇은 그대로)
    const ids = order.slice().reverse().map(byId).filter((p) => p && p.bot && !(bout && (bout.L.id === p.id || bout.R.id === p.id)));
    if (ids[0]) { players.delete(ids[0].key); order = order.filter((x) => x !== ids[0].id); pushAll(); }
    return;
  }
  if (m.t === 'kick') { // 끊긴 사람 빼기
    const p = byId(m.id); if (!p || (bout && (bout.L.id === p.id || bout.R.id === p.id))) return;
    players.delete(p.key); order = order.filter((x) => x !== p.id); pushAll();
  }
}
function onPhone(ws, m) {
  if (m.t === 'auth' && HUB_URL) return hubWho(m.hub, (id) => { ws.acct = id || null; if (ws.player) ws.player.acct = ws.acct; send(ws, { t: 'acct', ok: !!id, id: id || null }); pushAll(); });
  if ((m.t === 'hello' || m.t === 'join') && typeof m.motion === 'boolean') ws.motion = m.motion;
  if (m.t === 'hello') {
    const p = validKey(m.key) ? players.get(m.key) : null;
    if (p) attach(ws, p); else send(ws, { t: 'you', id: null, full: players.size >= MAX_PLAYERS });
    return;
  }
  if (m.t === 'join') {
    if (!validKey(m.key)) return;
    const name = cleanName(m.name);
    if (!name) return send(ws, { t: 'error', code: 'bad_name' });
    let p = players.get(m.key);
    if (!p) {
      if (players.size >= MAX_PLAYERS) return send(ws, { t: 'error', code: 'full' });
      if (ws.acct) for (const q of players.values()) if (q.acct === ws.acct && q.up) return send(ws, { t: 'error', code: 'acct_in_use' });
      p = { key: m.key, id: nextId++, name, color: freeColor(), ws: null, up: false, acct: ws.acct || null, bot: null, wins: 0, streak: 0, lostAt: 0 };
      players.set(m.key, p); order.push(p.id);
      console.log(`  + ${name}`);
    } else p.name = name;
    attach(ws, p); return;
  }
  if (m.t === 'sig') { // 폰 → 큰 화면 (연결 준비)
    if (!ws.rid) { ws.rid = Math.random().toString(36).slice(2, 12); rtcConns.set(ws.rid, ws); }
    const h = activeHost(); if (h && m.data && typeof m.data === 'object') send(h, { t: 'sig', rid: ws.rid, data: rewrite(m.data, cleanIp(ws.ip)) });
    return;
  }
  const p = ws.player; if (!p || p.ws !== ws) return; // (다시 붙은 폰의 예전 연결에 남아 있던 것은 버림)
  const f = bout && (bout.L.id === p.id ? bout.L : bout.R.id === p.id ? bout.R : null);
  if (m.t === 'in') { if (f) applyIn(ws, f, m); return; }
  if (m.t === 'act') {
    if (!f || typeof m.a !== 'string') return;
    // 동작에는 '누른 순간의' 걷기 · 기울기 · 높이가 같이 실려 옴 → 빠른 길의 in이 사라졌거나 더 늦게 와도 그 순간의 높이로 찌름
    if (m.n) applyIn(ws, f, m);
    const line = f.line, past = m.n < ws.inN && (m.l === 0 || m.l === 1 || m.l === 2); // past: 더 새 기울기가 앞질러 와 있음 → 이 찌르기만 누른 순간의 높이로, 칼은 지금 높이 그대로
    if (past) f.line = m.l;
    act(f, m.a, m.v, lateness(ws, m.k), m.h);
    if (past && m.a !== 'line') f.line = line;
    if (m.a === 'line') pushAll(); return;
  }
  if (m.t === 'cheer') { const now = Date.now(); if (!f && now - (p.cheerAt || 0) > 350) { p.cheerAt = now; fxAll({ k: 'cheer', side: m.side === 'R' ? 'R' : 'L', color: p.color }); } return; }
  if (m.t === 'leave') {
    if (f) return; // 경기 중엔 못 나감
    players.delete(p.key); order = order.filter((x) => x !== p.id); ws.player = null; send(ws, { t: 'you', id: null }); pushAll();
  }
}
// 걷기 · 칼 기울기 · 판정용 높이. 늘 가장 새것 하나만 있으면 되는 값.
// n은 폰이 하나씩 올리는 번호: 웹소켓 · 빠른 길 · HTTPS 요청 · 큰 화면을 거치는 WebRTC 중 어디로 오든, 뒤늦게 온 옛것(번호가 작은 것)은 버림
function applyIn(ws, f, m) {
  if (typeof m.n === 'number') {
    if (m.t === 'in') lateness(ws, m.k);
    if (!(m.n > (ws.inN || 0))) return;
    // gap: 폰이 요즘 몇 ms마다 보내는지. 폰은 안 바뀐 지 0.15초가 지나면 0.1초마다로 늦추니(play.html pumpIn), 곧 늦출 때면 미리 0.1초로 봄 → 멀쩡한 폰을 조용하다고 보고 판정을 늦추지 않게
    if (m.t === 'act' || ws.movK === undefined || m.mv !== ws.wasMv || m.l !== ws.wasL || Math.abs(m.aim - ws.wasAim) >= 1.5) { ws.movK = m.k; ws.wasMv = m.mv; ws.wasL = m.l; ws.wasAim = m.aim; }
    ws.gap = m.n === ws.inN + 1 && m.k - ws.movK < 100 ? Math.max(33, Math.min(100, m.k - ws.inK)) : 100;
    ws.inK = m.k; ws.inN = m.n; ws.quiet = 0; ws.hush = ws.hush || 0;
  }
  const v = Number(m.mv); f.mv = v > 0.3 ? 1 : v < -0.3 ? -1 : 0;
  // 휘두르기 모드: 폰 기울기(도)를 그대로 받아 큰 화면 칼이 따라 움직임. 판정용 높이(l)는 폰이 3단계로 나눠서 같이 보냄
  if (typeof m.aim === 'number' && isFinite(m.aim)) f.aim = Math.round(Math.max(-80, Math.min(80, m.aim)) * 10) / 10;
  if ((m.l === 0 || m.l === 1 || m.l === 2) && f.line !== m.l) { f.line = m.l; pushAll(); }
}
function attach(ws, p) {
  if (p.ws && p.ws !== ws) { try { p.ws.close(4001); } catch { /* 무시 */ } } // (4001: 같은 폰의 다른 화면이 이어받음)
  p.ws = ws; p.up = true; p.lastSent = ''; ws.player = p; p.motion = ws.motion === undefined ? !!(ws.sse || ws.secure) : ws.motion; // (말해 주지 않는 예전 화면은 HTTPS로 붙었으면 휘두르기 모드)
  if (ws.acct) p.acct = ws.acct;
  send(ws, { t: 'you', id: p.id, name: p.name, color: p.color });
  pushAll();
}

// ---------- 휘두르기 모드용 HTTPS (폰 센서는 HTTPS에서만 열림) ----------
// 인증서는 이 컴퓨터가 직접 만들어 data/cert.json에 둠 (폰에서 처음 한 번 '계속'). 노트북 주소가 바뀌면 새로 만듦.
// 아이폰 사파리는 이런 인증서로는 웹소켓(wss)을 못 써서, HTTPS 폰은 서버 → 폰 SSE, 폰 → 서버 POST로 주고받음.
let HTTPS_PORT = Number(process.env.HTTPS_PORT) || 0; // 0이면 PORT+100
let httpsUp = false, wssS = null;
const motionUrl = () => (httpsUp ? `https://${lanHost()}:${HTTPS_PORT}/` : null);
function lanHost() { const lan = lanAddresses(); return process.env.HOST_IP || (lan[0] && lan[0].address) || 'localhost'; }
function loadCert() {
  let selfsigned; try { selfsigned = require('selfsigned'); } catch { return null; } // (부품이 없으면 휘두르기 모드만 꺼짐)
  const ips = ['127.0.0.1', ...lanAddresses().map((a) => a.address)];
  if (process.env.HOST_IP && !ips.includes(process.env.HOST_IP)) ips.push(process.env.HOST_IP);
  const file = path.join(DATA_DIR, 'cert.json');
  let old = null; try { old = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 처음 */ }
  if (old && old.key && old.cert && Array.isArray(old.ips) && ips.every((ip) => old.ips.includes(ip))) return old;
  const all = [...new Set([...ips, ...((old && old.ips) || [])])].slice(-12);
  const pem = selfsigned.generate([{ name: 'commonName', value: 'FENCE PARTY ' + lanHost() }], {
    days: 3650, keySize: 2048, algorithm: 'sha256',
    extensions: [{ name: 'basicConstraints', cA: false }, { name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, ...all.map((ip) => ({ type: 7, ip }))] }],
  });
  const c = { key: pem.private, cert: pem.cert, ips: all, made: Date.now() };
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(file, JSON.stringify(c)); } catch (e) { console.log('  인증서 저장 실패: ' + e.message); }
  console.log('  휘두르기 모드용 인증서를 새로 만들었어요 (폰에서 처음 한 번 "계속"을 눌러야 해요)');
  return c;
}
// SSE로 붙은 폰을 웹소켓처럼 다룸 (send · close · readyState만 있으면 나머지 코드가 그대로 돌아감)
const sseConns = new Map(); // 연결 아이디 → conn
function sseOpen(req, res, cid) {
  const old = sseConns.get(cid); if (old) old.close();
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  try { req.socket.setNoDelay(true); } catch { /* 무시 */ }
  res.write('retry: 800\n\n');
  const conn = {
    sse: true, readyState: 1, local: false, ip: req.socket.remoteAddress, localAddr: req.socket.localAddress, player: null, role: null, acct: null,
    send(s) { if (conn.readyState === 1) try { res.write('data: ' + s + '\n\n'); } catch { /* 끊김 */ } },
    close() { if (conn.readyState !== 1) return; conn.readyState = 3; try { res.end(); } catch { /* 무시 */ } },
  };
  sseConns.set(cid, conn);
  const beat = setInterval(() => { try { res.write(': \n\n'); } catch { /* 무시 */ } }, 15000);
  req.on('close', () => { clearInterval(beat); conn.readyState = 3; if (sseConns.get(cid) === conn) sseConns.delete(cid); onClose(conn); });
}
function httpsHandler(req, res) {
  let u; try { u = new URL(req.url, 'https://x'); } catch { res.writeHead(400); return res.end(); }
  let p; try { p = decodeURIComponent(u.pathname); } catch { res.writeHead(400); return res.end(); } // (이상한 주소 하나로 서버가 꺼지지 않게)
  if (p.includes('\0')) { res.writeHead(400); return res.end(); }
  if (p === '/events') { const cid = u.searchParams.get('c'); if (!validKey(cid)) { res.writeHead(400); return res.end(); } return sseOpen(req, res, cid); }
  if (p === '/send' && req.method === 'POST') {
    let body = ''; req.setEncoding('utf8');
    req.on('data', (c) => { body += c; if (body.length > 16 * 1024) req.destroy(); });
    req.on('end', () => {
      res.writeHead(204, { 'Cache-Control': 'no-store' }); res.end();
      let m; try { m = JSON.parse(body); } catch { return; }
      const conn = m && validKey(m.c) && sseConns.get(m.c); if (!conn) return;
      for (const x of Array.isArray(m.ms) ? m.ms.slice(0, 32) : []) if (x && typeof x === 'object' && typeof x.t === 'string' && x.t !== 'host') safe(onPhone, conn, x);
    });
    return;
  }
  if (p === '/hub.js') { // HTTPS 쪽에서는 허브(http)와 웹소켓을 못 붙여서, 넘겨받은 표 · 닉네임만 꺼내 씀
    res.writeHead(200, { 'Content-Type': TYPES['.js'], 'Cache-Control': 'no-store' });
    if (!HUB_URL) return res.end('window.HUB = null;');
    return res.end(HUB_STUB.replace('__PORT__', String(HUB_PORT)) + linkOnly());
  }
  return route(req, res, p, false);
}
const HUB_STUB = `(function () {
  var g = function (k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }, s = function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} };
  if (location.hash.indexOf('hub=') >= 0) { var q = new URLSearchParams(location.hash.slice(1)); s('hub_token', q.get('hub') || ''); if (q.get('name')) s('hub_name', q.get('name')); }
  window.HUB = { game: 'fence', port: __PORT__, host: false, noLink: true, token: g('hub_token'), name: g('hub_name'), setName: function (n) { if (n) s('hub_name', n); }, home: function () {} };
})();`;

// 빠른 길(PartyLink)은 허브의 hubboot.js 안에 있음 → HTTPS 쪽에도 그대로 실어 줌. 단, 허브에 붙으려는 웹소켓은 빈 것으로 바꿈(http 허브라 어차피 안 되고 계속 다시 해 봄).
// 주소 뒤 정리(replaceState)와 window.HUB는 위에서 만든 것을 그대로 씀. 예전 허브라 PartyLink가 없으면 폰은 웹소켓 · SSE로 감
function linkOnly() {
  let boot = ''; try { boot = fs.readFileSync(path.join(HUB_DIR, 'public', 'hubboot.js'), 'utf8'); } catch { return ''; }
  return `
window.HUB_CFG = ${JSON.stringify({ port: HUB_PORT, game: process.env.HUB_GAME || 'fence' })};
(function (H, WebSocket, history) { try {
${boot}
} catch (e) { /* 빠른 길 없이 */ } window.HUB = H; })(window.HUB, function (u) { return u.indexOf(':${HUB_PORT}/ws') > 0 ? { readyState: 3, send: function () {}, close: function () {} } : new window.WebSocket(u); }, { replaceState: function () {} });`;
}

// ---------- HTTP ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
function sendFile(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}
const server = http.createServer((req, res) => {
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (p.includes('\0')) { res.writeHead(400); return res.end(); }
  route(req, res, p, true);
});
function route(req, res, p, plain) {
  if (p === '/') return sendFile(res, path.join(PUBLIC_DIR, 'play.html'));
  if (p === '/host') {
    if (!plain || !isLocal(req.socket.remoteAddress)) { res.writeHead(302, { Location: '/' }); return res.end(); }
    return sendFile(res, path.join(PUBLIC_DIR, 'host.html'));
  }
  if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (p === '/hub.js') { // 허브 연결 스크립트 (허브 없이 켰으면 window.HUB = null)
    res.writeHead(200, { 'Content-Type': TYPES['.js'], 'Cache-Control': 'no-store' });
    if (!HUB_URL) return res.end('window.HUB = null;');
    let boot = ''; try { boot = fs.readFileSync(path.join(HUB_DIR || '', 'public', 'hubboot.js'), 'utf8'); } catch { /* 허브 파일을 못 찾음 */ }
    return res.end('window.HUB_CFG = ' + JSON.stringify({ port: HUB_PORT, game: process.env.HUB_GAME || 'fence' }) + ';\n' + (boot || 'window.HUB = null;'));
  }
  if (p === '/api/info') { res.writeHead(200, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' }); return res.end(JSON.stringify({ url: joinUrl(), motion: motionUrl(), touch: `http://${lanHost()}:${port}/` })); }
  if (p === '/qr.svg') {
    const qr = qrcode(0, 'M'); qr.addData(joinUrl()); qr.make();
    res.writeHead(200, { 'Content-Type': TYPES['.svg'], 'Cache-Control': 'no-store' });
    return res.end(qr.createSvgTag({ cellSize: 8, margin: 0, scalable: true }));
  }
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  sendFile(res, file);
}

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8 * 1024 });
wss.on('error', () => {});
wss.on('connection', onWsConn);
function safe(f, ws, m) { try { f(ws, m); } catch (e) { console.error('메시지 처리 오류:', e && e.message); } } // 메시지 하나가 잘못돼도 서버는 계속
function onWsConn(ws, req) {
  if (LINK) LINK.attach(ws, req); // (폰이 빠른 길로 보낸 것도 아래 'message'로 똑같이 들어옴. 큰 화면은 쓰지 않으니 그대로 웹소켓)
  ws.ip = req.socket.remoteAddress; ws.localAddr = req.socket.localAddress;
  ws.secure = !!req.socket.encrypted; // (HTTPS 쪽 wss로 붙은 폰 = 휘두르기 모드, 안드로이드 등)
  ws.local = isLocal(req.socket.remoteAddress); ws.isAlive = true; ws.player = null; ws.role = null; ws.acct = null;
  try { req.socket.setNoDelay(true); } catch { /* 무시 */ }
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('error', () => {});
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(String(raw)); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    if (m.t === 'host') { if (!ws.local) return send(ws, { t: 'error', code: 'host_local_only' }); ws.role = 'host'; hosts.add(ws); send(ws, hostSnap()); for (const c of rtcConns.values()) send(c, { t: 'rtc_reset' }); return; } // (큰 화면이 새로 열리면 폰들이 WebRTC를 다시 붙음)
    if (ws.role === 'host') return safe(onHost, ws, m);
    safe(onPhone, ws, m);
  });
  ws.on('close', () => onClose(ws));
}
function onClose(ws) {
  {
    if (ws.rid && rtcConns.get(ws.rid) === ws) { rtcConns.delete(ws.rid); const h = activeHost(); if (h) send(h, { t: 'rtcbye', rid: ws.rid }); }
    const wasActive = ws.role === 'host' && ws === activeHost();
    hosts.delete(ws);
    if (wasActive) for (const c of rtcConns.values()) send(c, { t: 'rtc_reset' });
    const p = ws.player;
    if (p && p.ws === ws) {
      p.ws = null; p.up = false; p.lostAt = Date.now();
      const f = bout && (bout.L.id === p.id ? bout.L : bout.R.id === p.id ? bout.R : null);
      if (f) f.mv = 0;
      setTimeout(() => { // 경기 중이 아니면 30초 뒤에 줄에서 뺌
        if (p.up || players.get(p.key) !== p) return;
        if (bout && (bout.L.id === p.id || bout.R.id === p.id)) return;
        players.delete(p.key); order = order.filter((x) => x !== p.id); console.log(`  - ${p.name} (연결 끊김)`); pushAll();
      }, 30000);
      pushAll();
    }
  }
}
const wsAll = () => [...wss.clients, ...(wssS ? wssS.clients : [])];
setInterval(() => { for (const ws of wsAll()) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; try { ws.ping(); } catch { /* 무시 */ } } }, 5000).unref();

// ---------- 시작 ----------
let tries = 0;
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && tries < 10) { tries++; port++; server.listen(port, '0.0.0.0'); }
  else { console.error('서버를 켤 수 없어요:', err.message); process.exit(1); }
});
server.on('listening', () => {
  const hostUrl = `http://localhost:${port}/host`;
  console.log('');
  console.log('  FENCE PARTY 서버가 켜졌어요');
  console.log('');
  console.log(`  메인 화면 (이 컴퓨터) : ${hostUrl}`);
  console.log(`  폰 접속 주소          : ${joinUrl()}`);
  startHttps();
  if (!lanAddresses().length) console.log('  ! 와이파이 주소를 찾지 못했어요. 와이파이에 연결돼 있는지 확인해 주세요.');
  console.log('  끄려면 Ctrl + C');
  console.log('');
  if (process.platform === 'darwin' && !process.env.NO_OPEN) exec(`open "${hostUrl}"`);
});
server.listen(port, '0.0.0.0');
function startHttps() {
  const cert = loadCert();
  if (!cert) { console.log('  (휘두르기 모드 꺼짐: 이 폴더에서 npm install 을 한 번 해 주세요)'); return; }
  if (!HTTPS_PORT) HTTPS_PORT = port + 100;
  const hs = https.createServer({ key: cert.key, cert: cert.cert }, httpsHandler);
  // 안드로이드 크롬은 인증서를 한 번 '계속'하면 wss(웹소켓)가 돼서 가장 빠른 길로 붙음. 아이폰은 안 돼서 폰이 SSE + POST로 바꿈
  wssS = new WebSocketServer({ server: hs, path: '/ws', maxPayload: 8 * 1024 });
  wssS.on('error', () => {}); wssS.on('connection', onWsConn);
  hs.keepAliveTimeout = 65000;
  let n = 0;
  hs.on('error', (e) => { if (e.code === 'EADDRINUSE' && n++ < 10) { HTTPS_PORT++; hs.listen(HTTPS_PORT, '0.0.0.0'); } else console.log('  휘두르기 모드용 HTTPS를 못 켰어요: ' + e.message); });
  hs.on('listening', () => { httpsUp = true; console.log(`  휘두르기 모드 (폰)   : ${motionUrl()}  (처음 한 번 "안전하지 않음 → 계속")`); });
  hs.listen(HTTPS_PORT, '0.0.0.0');
}

// ---------- 허브 따라가기 (휘두르기 모드 폰용) ----------
// 터치 모드 폰은 허브에 직접 붙어 있어서 허브가 다른 게임을 고르면 알아서 넘어감.
// 휘두르기 모드 폰은 https 주소라 http 허브에 못 붙음 → 이 서버가 대신 허브에 붙어 있다가 '다른 게임으로' 소식을 그 폰들에 전해 줌.
function hubLink() {
  if (!HUB_PORT) return;
  const me = process.env.HUB_GAME || 'fence';
  let hw; try { hw = new WebSocket(`ws://127.0.0.1:${HUB_PORT}/ws`); } catch { setTimeout(hubLink, 3000); return; }
  hw.on('open', () => { try { hw.send(JSON.stringify({ t: 'hi', role: 'gh', game: me })); } catch { /* 무시 */ } });
  hw.on('message', (d) => {
    let m; try { m = JSON.parse(d); } catch { return; }
    if (m.t !== 'go' || m.game === me || !Number.isInteger(m.port)) return;
    const s = JSON.stringify({ t: 'hubgo', port: m.port });
    for (const c of [...sseConns.values(), ...(wssS ? wssS.clients : [])]) send(c, s);
  });
  hw.on('error', () => {});
  hw.on('close', () => setTimeout(hubLink, 3000));
}
hubLink();
