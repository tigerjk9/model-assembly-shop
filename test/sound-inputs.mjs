// 소리 모델 시험에 넣는 값. 모두 씨앗이 정해진 난수와 식으로 직접 만든 것이다(녹음한 소리에서 온 값이 없다).
// - makeSpectrograms: 소리 그림 24장(dB 비슷한 값, 43×232). 공식 라이브러리와 확률을 견주는 데 쓴다.
// - normalize64: 64비트로 계산한 정규화. 양쪽에 똑같이 정규화된 입력을 줄 때 쓴다.
// - scriptAnalyser: 쪽 안에서 AnalyserNode 가 정해진 프레임을 차례로 내놓게 바꾼다(대본). 마이크에서 무엇이 들어오든 양쪽이 같은 값을 받는다.
export function mulberry32(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

export function makeSpectrograms(F = 43, B = 232) {
  const out = [];
  for (let k = 0; k < 4; k++) {
    const r = mulberry32(1000 + k);
    const mk = (fn) => { const a = new Float32Array(F * B); for (let f = 0; f < F; f++) for (let b = 0; b < B; b++) a[f * B + b] = fn(f, b); return a; };
    out.push({ kind: '고른 잡음', data: mk(() => -120 + 100 * r()) });
    out.push({ kind: '물결', data: mk((f, b) => -90 + 30 * Math.sin(b / (6 + 5 * k)) * Math.cos(f / (3 + k)) + 4 * r()) });
    const c = 20 + 45 * k;
    out.push({ kind: '한 높이의 띠', data: mk((f, b) => (Math.abs(b - c) < 4 ? -32 : -104) + 6 * r()) });
    const t0 = 5 + 9 * k;
    out.push({ kind: '짧게 튀는 소리', data: mk((f, b) => (f >= t0 && f < t0 + 3 ? -40 - b / 12 : -98) + 8 * r()) });
    const pad = [42, 21, 10, 1][k];
    out.push({ kind: `앞을 0 으로 채운 ${pad}줄`, data: mk((f) => (f < pad ? 0 : -100 + 50 * r())) });
    out.push({ kind: k === 0 ? '모두 같은 값' : '거의 같은 값', data: mk(() => -80 + (k === 0 ? 0 : 10 ** (-k) * r())) });
  }
  return out;
}

export function normalize64(a, eps = 1e-7) {
  let m = 0; for (const v of a) m += v; m /= a.length;
  let s = 0; for (const v of a) s += (v - m) * (v - m); s = Math.sqrt(s / a.length);
  return Float32Array.from(a, (v) => (v - m) / (s + eps));
}

/**
 * 쪽 안에서 실행한다(page.evaluate). AnalyserNode.getFloatFrequencyData 가 씨앗으로 만든 프레임 count 개를 차례로 돌려주게 바꾼다.
 * 프레임: 잡음 바닥 위에 띠 소리와 짧게 튀는 소리가 번갈아 나온다. holes 구간의 프레임은 첫 칸이 -Infinity 다(완전한 무음 흉내).
 * 다 내놓은 뒤에는 무음만 돌려준다. window.__script.done() 으로 끝을 기다린다. fast 를 주면 23ms 타이머를 그 간격으로 바꿔 빨리 돌린다.
 */
export function scriptAnalyser([seed, count, holes, fast]) {
  let a = seed | 0;
  const rand = () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const frames = new Float32Array(count * 1024);
  for (let f = 0; f < count; f++) {
    const phase = Math.floor(f / 40) % 4; // 40프레임(약 0.9초)마다 장면이 바뀐다
    const band = 15 + 50 * (Math.floor(f / 160) % 4);
    for (let b = 0; b < 1024; b++) {
      let v = -100 + 12 * rand();
      if (phase === 1 && Math.abs(b - band) < 5) v = -35 + 6 * rand();
      if (phase === 3 && f % 40 < 4) v = -45 - b / 20 + 8 * rand();
      frames[f * 1024 + b] = v;
    }
  }
  let i = 0;
  window.__script = {
    count, get i() { return i; }, reset() { i = 0; },
    /** 대본이 끝나고 마지막 계산까지 마칠 때까지 기다린다. */
    async done() { while (i < count) await new Promise((r) => setTimeout(r, 40)); await new Promise((r) => setTimeout(r, 600)); },
  };
  AnalyserNode.prototype.getFloatFrequencyData = function (arr) {
    if (i >= count) { arr.fill(-Infinity); return; }
    arr.set(frames.subarray(i * 1024, i * 1024 + arr.length));
    if (holes.some(([from, to]) => i >= from && i < to)) arr[0] = -Infinity;
    i++;
  };
  if (fast) { const real = window.setInterval.bind(window); window.setInterval = (fn, ms, ...rest) => real(fn, ms > 20 && ms < 25 ? fast : ms, ...rest); }
}
