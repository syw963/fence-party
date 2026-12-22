// 펜싱 파티: 게임 상태를 보고 어떤 곡을 얼마나 긴장되게 틀지 정함. 큰 화면(host.html)이 씀.
//   BgmGame.update(v)  상태가 올 때마다 부르면 됨. 바뀐 게 없으면 아무 일도 안 함
//   v = { phase: 'lobby'|'ready'|'fight'|'touch'|'over', a: 왼쪽 점수, b: 오른쪽 점수, goal: 몇 점 먼저 }
//   곡: 대기실 lobby / 겨루는 동안 play / 이긴 순간 result (악보는 bgm-songs.js)
(function () {
  'use strict';
  // 긴장도 0~1: 점수가 쌓일수록. 한 점만 더 따면 끝날 때 0.9, 둘 다 그러면 끝까지
  function heatOf(v) {
    var hi = Math.max(v.a, v.b), lo = Math.min(v.a, v.b), g = v.goal || 5;
    if (hi >= g - 1) return lo >= g - 1 ? 1 : 0.9;
    return 0.4 + 0.35 * (hi / Math.max(1, g - 1)) + 0.05 * (lo / Math.max(1, g - 1));
  }
  window.BgmGame = {
    update: function (v) {
      if (!window.BGM) return;
      if (v.phase === 'lobby') { BGM.scene('lobby', { fade: 0.6 }); BGM.heat(0.3); }
      else if (v.phase === 'over') { BGM.scene('result', { fade: 0.4, wait: 0.75 }); BGM.heat(0.5); } // 이긴 소리 뒤에
      else { BGM.scene('play', { fade: 0.3 }); BGM.heat(heatOf(v)); }
    },
    heatOf: heatOf
  };
})();
