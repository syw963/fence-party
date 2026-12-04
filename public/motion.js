// 폰 휘두르기 모드: 폰 센서로 찌르기 · 막기 · 칼 기울기를 알아냄 (폰 안에서 돌림)
// 폰 쥐는 법: 세로로 칼 손잡이처럼 쥐고, 폰 윗쪽이 앞(큰 화면 · 상대 쪽)을 향하게.
//  - 찌르기: 폰 윗쪽(+y)으로 쭉 밀기. 회전이 작은 채로 +y 가속이 세게 올랐다가 꺾이는 순간 바로 보냄 (끝까지 기다리지 않음 → 빠름)
//            앞으로 '움직이는 중'일 때만 찌르기로 침 (찌른 뒤 팔을 당겨 멈출 때 생기는 +y 가속을 찌르기로 잘못 보지 않게)
//  - 막기(패리): 손목을 휙 꺾기. 회전 속도가 650°/s를 넘는 순간 보냄
//  - 칼 기울기: 폰 윗쪽이 수평에서 몇 도 들렸는지를 계속 보냄 (큰 화면 칼이 그대로 따라감). 판정용 높이는 3단계(위 · 가운데 · 아래)로 나눔
// 기준 숫자는 swing-party에서 실제 갤럭시 · 아이폰 기록으로 맞춘 값을 참고함 (찌르기 15 m/s² · 미는 동안 회전 350°/s 아래 · 휘두르기 650°/s).
// 찌르기가 잘 안 먹는다는 의견이 있어 '보통'은 11 m/s²로 낮추고, 대신 '앞으로 움직이는 중' 조건을 더해 헛찌르기를 막음.
(function (root) {
  'use strict';
  var D = Math.PI / 180;
  // 감도 3단계 (찌르기에 필요한 힘)
  var LEVELS = {
    easy: { PUSH_START: 3.5, THRUST_A: 8, V_MIN: 0.25 },
    mid: { PUSH_START: 4.5, THRUST_A: 11, V_MIN: 0.35 },
    hard: { PUSH_START: 6, THRUST_A: 15, V_MIN: 0.45 }
  };
  var CFG = {
    PUSH_START: 4.5,    // +y 가속이 이보다 크면 '미는 중'으로 봄 (m/s²)
    THRUST_A: 11,       // 찌르기로 치는 최소 +y 가속
    V_MIN: 0.35,        // 찌르기로 보낼 때 앞(+y)으로 움직이는 속도가 이 이상이어야 함 (m/s, 대충 어림. 진짜 찌르기는 0.9쯤, 당겼다 멈출 땐 0.2 아래)
    V_TAU: 0.6,         // 속도 어림이 쌓이지 않게 이 시간(초)마다 줄여 감 (가만히 있으면 0으로 맞춤)
    PUSH_MAX_R: 450,    // 미는 동안 회전이 이보다 크면 찌르기 아님
    FIRE_DROP: 0.8,     // 미는 힘이 최고점에서 이만큼(80%)으로 꺾이면 바로 찌르기로 보냄 (빨리 보내려고 최고점 바로 뒤)
    PUSH_MAX_MS: 350,   // 이보다 오래 밀면 찌르기 아님 (그냥 팔 움직임)
    PARRY_R: 650,       // 막기로 치는 회전 속도 (°/s)
    COOL_MS: 280,       // 동작 하나 뒤 쉬는 시간 (찌른 뒤 멈추며 손목이 튀는 걸 막기로 잘못 보지 않게)
    HI: 22, LO: -18, HYS: 7, // 판정용 높이 나누는 기준 각도 (°)와 흔들림 여유
    LINE_R: 300         // 이보다 빨리 돌리는 중(막기 등)에는 판정용 높이를 안 바꿈
  };
  function create(h) {
    var cfg = Object.assign({}, CFG, h.cfg || {});
    var sign = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ? -1 : 1, vote = 0;
    var ori = [0, 0, 0], grav = null, push = null, cool = 0, line = 1, hz = 0, n = 0, n0 = 0, t0 = 0, lastT = 0, vy = 0, stillAt = 0, aim = null;
    function expectG(b, g) { b *= D; g *= D; return [9.81 * Math.cos(b) * Math.sin(-g), 9.81 * Math.sin(b), 9.81 * Math.cos(b) * Math.cos(g)]; }
    function onOri(e) { ori = [+e.alpha || 0, +e.beta || 0, +e.gamma || 0]; }
    function onMotion(e) {
      var t = performance.now(), a = e.acceleration, gi = e.accelerationIncludingGravity || {}, r = e.rotationRate || {};
      var dt = lastT ? Math.min(0.05, Math.max(0.004, (t - lastT) / 1000)) : 0.016; lastT = t;
      var gx = +gi.x || 0, gy = +gi.y || 0, gz = +gi.z || 0, ax, ay, az, Gx, Gy, Gz;
      if (a && a.x != null) {
        ax = +a.x || 0; ay = +a.y || 0; az = +a.z || 0;
        Gx = gx - ax; Gy = gy - ay; Gz = gz - az; // 중력만 (폰이 센서를 섞어서 계산해 둔 값이라 움직이는 중에도 기울기가 안정적)
      } else {
        if (!grav) grav = [gx, gy, gz]; grav[0] += (gx - grav[0]) * 0.08; grav[1] += (gy - grav[1]) * 0.08; grav[2] += (gz - grav[2]) * 0.08;
        ax = gx - grav[0]; ay = gy - grav[1]; az = gz - grav[2]; Gx = grav[0]; Gy = grav[1]; Gz = grav[2];
      }
      var R = Math.sqrt((+r.alpha || 0) * (+r.alpha || 0) + (+r.beta || 0) * (+r.beta || 0) + (+r.gamma || 0) * (+r.gamma || 0));
      var A = Math.sqrt(ax * ax + ay * ay + az * az);
      // 가속도 부호 확인 (아이폰은 반대): 가만히 있을 때 폰 방향으로 예상한 중력과 비교
      if (R < 15 && A < 0.6 && (ori[1] || ori[2])) {
        var ex = expectG(ori[1], ori[2]), dot = ex[0] * gx + ex[1] * gy + ex[2] * gz;
        if (Math.abs(dot) > 40) { vote = Math.max(-20, Math.min(20, vote + (dot > 0 ? 1 : -1))); if (Math.abs(vote) >= 5) sign = vote > 0 ? 1 : -1; }
      }
      ay *= sign; Gx *= sign; Gy *= sign; Gz *= sign;
      vy = vy * Math.exp(-dt / cfg.V_TAU) + ay * dt; // 앞(+y)으로 움직이는 속도 어림
      if (A < 0.5 && R < 20) { if (!stillAt) stillAt = t; else if (t - stillAt > 250) vy *= 0.5; } else stillAt = 0; // (0.25초 넘게 가만히 있으면 쌓인 오차를 빨리 지움)
      n++; if (t - t0 > 1000) { hz = Math.round((n - n0) * 1000 / (t - t0)); n0 = n; t0 = t; }
      // 칼 기울기: 폰 윗쪽이 수평에서 몇 도 들렸나 (부드럽게)
      var gl = Math.sqrt(Gx * Gx + Gy * Gy + Gz * Gz);
      if (gl > 4) {
        var pitch = Math.atan2(Gy, Math.sqrt(Gx * Gx + Gz * Gz)) / D;
        aim = aim == null ? pitch : aim + (pitch - aim) * 0.35;
        if (R < cfg.LINE_R) {
          var nl = line;
          if (line === 1) { if (aim > cfg.HI) nl = 0; else if (aim < cfg.LO) nl = 2; }
          else if (line === 0 && aim < cfg.HI - cfg.HYS) nl = aim < cfg.LO ? 2 : 1;
          else if (line === 2 && aim > cfg.LO + cfg.HYS) nl = aim > cfg.HI ? 0 : 1;
          if (nl !== line) { line = nl; if (h.onLine) h.onLine(line); }
        }
        if (h.onAim) h.onAim(aim, line);
      }
      if (h.onSample) h.onSample({ ay: ay, R: R, A: A, vy: vy });
      if (t < cool) return;
      // 찌르기
      if (!push && ay > cfg.PUSH_START && R < cfg.PUSH_MAX_R) push = { t: t, peak: ay, rMax: R };
      if (push) {
        push.peak = Math.max(push.peak, ay); push.rMax = Math.max(push.rMax, R);
        if (push.rMax >= cfg.PUSH_MAX_R || t - push.t > cfg.PUSH_MAX_MS) push = null;
        else if (push.peak >= cfg.THRUST_A && ay < push.peak * cfg.FIRE_DROP) {
          var pk = push.peak; push = null;
          if (vy >= cfg.V_MIN) { cool = t + cfg.COOL_MS; h.onThrust(pk); return; }
        }
      }
      // 막기
      if (R > cfg.PARRY_R && !(push && push.peak >= cfg.THRUST_A * 0.7)) { push = null; cool = t + cfg.COOL_MS; h.onParry(R); return; }
    }
    var on = false;
    // 아이폰은 버튼을 누르는 순간에만 센서 권한을 물어볼 수 있음 → 버튼 click 안에서 부르기
    function enable() {
      var asks = [];
      if (window.DeviceMotionEvent && typeof DeviceMotionEvent.requestPermission === 'function') asks.push(DeviceMotionEvent.requestPermission());
      if (window.DeviceOrientationEvent && typeof DeviceOrientationEvent.requestPermission === 'function') asks.push(DeviceOrientationEvent.requestPermission());
      // (권한 답이 '거절'이어도 일단 붙여 보고, 실제로 센서 값이 오는지로 판단: 브라우저마다 답이 달라서)
      return Promise.all(asks.map(function (p) { return p.catch(function () { return 'error'; }); })).then(function (res) {
        if (!window.DeviceMotionEvent) throw new Error('nosensor');
        if (!on) { window.addEventListener('devicemotion', onMotion); window.addEventListener('deviceorientation', onOri); on = true; }
        var n1 = n;
        return new Promise(function (ok, no) {
          setTimeout(function () {
            if (n > n1) return ok();
            window.removeEventListener('devicemotion', onMotion); window.removeEventListener('deviceorientation', onOri); on = false;
            no(new Error(res.some(function (x) { return x !== 'granted'; }) ? 'denied' : 'nosensor'));
          }, 1200);
        });
      });
    }
    function setLevel(k) { if (LEVELS[k]) Object.assign(cfg, LEVELS[k]); }
    return { enable: enable, on: function () { return on; }, hz: function () { return hz; }, line: function () { return line; }, aim: function () { return aim; }, setLine: function (l) { line = l; }, setLevel: setLevel, cfg: cfg };
  }
  root.FenceMotion = { create: create, CFG: CFG, LEVELS: LEVELS };
})(this);
