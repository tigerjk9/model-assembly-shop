// 소리 모델: 마이크 소리를 약 1초씩 잘라 주파수 그림(스펙트로그램)으로 바꿔 넣고 확률을 받는다.
// 공식 방식(@tensorflow-models/speech-commands 0.4.0 + TensorFlow.js 1.3.1)의 계산 순서를 그대로 옮겼다(docs/M0.md '소리 모델 검증').
//   마이크 → AudioContext(기기 기본 표본화 주파수) → AnalyserNode(fftSize 2048, smoothing 0)
//   → 23.22ms 마다 getFloatFrequencyData(dB)의 앞 232칸 → 최근 43줄(약 1초)을 뒤로 붙여 [1, 43, 232, 1]
//   → (x − 평균) ÷ (표준편차 + epsilon) → 모델 → 확률
// 다른 종류와 달리 그림 한 장을 받는 predict 가 없고, 듣기를 시작하는 listen 이 있다(js/model.js 머리말).
// 소리는 어디로도 보내지 않고 저장하지도 않는다. 받는 것은 모델 파일뿐이다.
import { ModelError, loadError } from './model.js';

/** 옛 티처블 머신 모델(2019~2020)이 배경 소음에 붙이는 이름표와, 공식 라이브러리가 함께 다루는 이름표. */
export const BACKGROUND_NOISE_TAG = '_background_noise_';
export const UNKNOWN_TAG = '_unknown_';
/** 공식 라이브러리가 못박아 둔 값. 모델 파일에는 들어 있지 않다. */
export const SAMPLE_RATE_HZ = 44100;
export const FFT_SIZE = 1024;
/** 프레임 간격(ms). 실제 표본화 주파수와 상관없이 이 값으로 잰다(공식과 같다). */
export const FRAME_MS = FFT_SIZE / SAMPLE_RATE_HZ * 1e3;

/** listen() 의 기본값. 겹침 0.5 는 공식 기본값이자 티처블 머신 내보내기 코드의 값이다(약 0.5초마다 한 창). */
export const LISTEN_DEFAULTS = Object.freeze({
  overlapFactor: 0.5,
  probabilityThreshold: 0,                // 최고 확률이 이보다 낮은 창은 알리지 않는다(앱은 모든 창을 받아 js/judge.js 로 판정한다)
  invokeCallbackOnNoiseAndUnknown: true,  // false 면 최고 답이 _background_noise_ 나 _unknown_ 인 창은 알리지 않는다
  suppressionTimeMillis: 0,
  skipPadded: true,                       // 듣기 시작 직후, 앞쪽을 0 으로 채운 창은 알리지 않는다(공식은 알린다. 소리가 아닌 값이 섞여 있어서 뺀다)
  audioTrackConstraints: true,            // getUserMedia({ audio: 이것 }). 공식과 같게 브라우저 기본 처리
});

/** 마이크를 켜다가 난 문제. code: insecure | denied | none | busy | blocked | other */
export class MicError extends Error {
  constructor(code, detail = '') {
    super(`mic ${code}`);
    this.name = 'MicError';
    this.code = code;
    this.detail = String(detail ?? '');
  }
}

/**
 * 배경 소음 답의 자리를 이름표로 짐작한다(없으면 -1). 이름표는 글자 순으로 정렬돼 있어 자리가 모델마다 다르다.
 * 옛 모델은 '_background_noise_', 새 모델은 만든 사람의 화면 언어로 된 이름이다. 목록에 없는 말이면 짐작하지 못한다
 * (그때는 설계서의 quiet 로 정해 준다).
 */
const NOISE_NAMES = /^(background\s*noise|배경\s*소음|배경\s*소리|배경음|주변\s*소음|ruido\s+de\s+fondo|ruído\s+de\s+fundo|bruit\s+de\s+fond|hintergrundger[aä]usche?|rumore\s+di\s+fondo|背景噪音|背景雜音|背景杂音|背景ノイズ|バックグラウンド\s*ノイズ)$/i;
export function guessNoiseIndex(labels) {
  const exact = labels.indexOf(BACKGROUND_NOISE_TAG);
  if (exact >= 0) return exact;
  return labels.findIndex((s) => NOISE_NAMES.test(String(s).trim()));
}

/**
 * 조용한 답(배경 소음)의 자리를 정한다. quiet: 설계서의 값.
 * 없으면(undefined) 이름표로 짐작하고, 빈 글이면 '조용한 답 없음', 이름표면 그 자리. 적힌 이름표가 모델에 없으면 짐작으로 돌아간다.
 */
export function quietIndex(labels, quiet) {
  if (quiet === '') return -1;
  if (typeof quiet === 'string') { const i = labels.indexOf(quiet); if (i >= 0) return i; }
  return guessNoiseIndex(labels);
}

/** 공식 Tracker 와 같은 계산: 쓸 수 있는 프레임마다 tick, period 의 배수이고 쉬는 중이 아니면 발사. */
export class Tracker {
  constructor(period, suppressionFrames = 0) {
    this.period = period;
    this.suppressionTime = suppressionFrames;
    this.counter = 0;
    this.suppressionOnset = null;
  }
  tick() {
    this.counter++;
    return (this.counter % this.period === 0)
      && (this.suppressionOnset == null || this.counter - this.suppressionOnset > this.suppressionTime);
  }
  suppress() { this.suppressionOnset = this.counter; }
}

/** 최근 프레임들(오래된 것부터)을 [numFrames*numBins] 배열의 뒤쪽에 붙인다. 모자란 앞은 0 이다(공식 getInputTensorFromFrequencyData 와 같다). */
export function packFrames(queue, numFrames, numBins) {
  const vals = new Float32Array(numFrames * numBins);
  let off = vals.length - queue.length * numBins;
  for (const f of queue) { vals.set(f, off); off += numBins; }
  return vals;
}

/** 소리 그림에서 dB 값 하나가 칠해질 잉크의 진하기(0~1). 큰 소리일수록 진하다. 0 으로 채운 자리(아직 듣지 않은 때)는 비워 둔다. */
export const INK_RANGE = Object.freeze({ min: -100, max: -30 });
export function inkOf(db, { min = INK_RANGE.min, max = INK_RANGE.max } = {}) {
  if (db === 0 || !(db > min)) return 0; // -Infinity 와 NaN 도 0
  return db >= max ? 1 : (db - min) / (max - min);
}

/**
 * 소리 그림(창 하나)을 캔버스에 그린다. 가로는 시간(왼쪽이 먼저 난 소리), 세로는 높낮이(아래가 낮은 소리). 모델이 받는 칸만 그린다.
 * 색을 새로 만들지 않는다: paper 바탕에 ink 를 진하기만큼 섞는다. paper, ink 는 [r, g, b].
 * 캔버스는 numFrames×numBins 칸이고, 화면 크기로 늘리는 일은 CSS 가 한다.
 */
export function drawSound(canvas, data, numFrames, numBins, paper, ink) {
  if (canvas.width !== numFrames) canvas.width = numFrames;
  if (canvas.height !== numBins) canvas.height = numBins;
  const g = canvas.getContext('2d');
  const img = g.createImageData(numFrames, numBins);
  const px = img.data;
  for (let f = 0; f < numFrames; f++) {
    for (let b = 0; b < numBins; b++) {
      const t = inkOf(data[f * numBins + b]);
      const p = ((numBins - 1 - b) * numFrames + f) * 4;
      px[p] = paper[0] + (ink[0] - paper[0]) * t;
      px[p + 1] = paper[1] + (ink[1] - paper[1]) * t;
      px[p + 2] = paper[2] + (ink[2] - paper[2]) * t;
      px[p + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
}

function micErrorCode(e) {
  switch (e?.name) {
    case 'NotAllowedError': case 'SecurityError': return 'denied';
    case 'NotFoundError': case 'OverconstrainedError': case 'DevicesNotFoundError': return 'none';
    case 'NotReadableError': case 'AbortError': case 'TrackStartError': return 'busy';
    default: return 'other';
  }
}

/** base: 모델 폴더 주소. meta: readMetadata 가 읽은 것. tf: 올려 둔 TensorFlow.js. onProgress(0~1): 모델 파일을 받는 진행. */
export async function load({ base, meta, tf, onProgress = () => {} }) {
  let net;
  try {
    net = await tf.loadLayersModel(`${base}model.json`, {
      requestInit: { credentials: 'omit', referrerPolicy: 'no-referrer' },
      onProgress,
    });
  } catch (e) {
    throw loadError(e);
  }
  // 공식 ensureModelLoaded 와 같은 검사: 입력 하나 [null, 프레임, 칸, 1], 출력 [null, 이름표 수]
  const inShape = net.inputs?.length === 1 ? net.inputs[0].shape : [];
  const outShape = net.outputs?.[0]?.shape ?? [];
  const bad = (why) => { net.dispose(); return new ModelError('bad-model', why); };
  if (inShape.length !== 4 || inShape[3] !== 1 || !(inShape[1] > 0) || !(inShape[2] > 0) || inShape[2] > FFT_SIZE) throw bad(`audio input ${inShape}`);
  if (outShape.length !== 2 || outShape[1] !== meta.labels.length) throw bad(`labels ${meta.labels.length} vs ${outShape[1]}`);

  const numFrames = inShape[1]; // 티처블 머신 모델은 43
  const numBins = inShape[2];   // 티처블 머신 모델은 232
  const shape = [1, numFrames, numBins, 1];
  const backend = tf.getBackend();
  // 공식과 같은 epsilon: webgl 은 32비트 실수 텍스처가 되면 1e-7, 안 되면 1e-4. cpu 는 1e-7.
  const epsilon = tf.backend().epsilon();

  /** 정규화하지 않은 dB 창 → 확률 텐서. 공식 normalize 와 같은 연산 순서. */
  const run = (vals) => tf.tidy(() => {
    const x = tf.tensor(vals, shape);
    const { mean, variance } = tf.moments(x);
    return net.predict(x.sub(mean).div(variance.sqrt().add(epsilon)));
  });
  const readScores = async (vals) => { const y = run(vals); try { return await y.data(); } finally { y.dispose(); } };

  // 첫 계산은 준비 때문에 느리다. 사용자가 누르기 전에 돌려 둔다.
  const warm = new Float32Array(numFrames * numBins);
  for (let i = 0; i < warm.length; i++) warm[i] = -80 + (i % 7);
  await readScores(warm); // 처음 한 번은 계산 준비가 섞여 있어 재지 않는다
  const t0 = performance.now();
  await readScores(warm);
  const warmMs = performance.now() - t0;

  let disposed = false;
  let session = null;

  /**
   * 마이크를 듣기 시작한다. 반드시 단추 누름 같은 사용자 동작 안에서 부른다(아이폰 사파리는 그래야 소리 장치를 연다).
   * onWindow({ probs, top, data, time }): 창마다(약 0.5초마다) 부른다. probs 는 이름표 순서의 확률, data 는 그 창의 dB 값(정규화 전).
   * options.onFrames(data): 프레임이 두 번 올 때마다 지금까지의 최근 1초를 준다(소리 그림을 부드럽게 흘려 그릴 때).
   * options.onEnded(): 마이크가 끊겼을 때(뽑힘, 허락이 풀림).
   * 돌려주는 것: { sampleRate, sampleRateMismatch, stats(), stop() }. 못 켜면 MicError.
   */
  async function listen(onWindow, options = {}) {
    if (disposed) throw new ModelError('bad-model', 'disposed');
    if (session) throw new MicError('other', 'already listening');
    const o = { ...LISTEN_DEFAULTS, ...options };
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!navigator.mediaDevices?.getUserMedia || !AC) throw new MicError(globalThis.isSecureContext === false ? 'insecure' : 'none');

    const s = { stopped: false, stream: null, ctx: null, source: null, analyser: null, timer: null, busy: false, frames: 0, skipped: 0, windows: 0, dropped: 0, ms: 0, stop: null };
    session = s; // 허락 창이 떠 있는 동안 또 부르지 못하게
    const close = async () => {
      s.stopped = true;
      if (s.timer !== null) { clearInterval(s.timer); s.timer = null; }
      try { s.source?.disconnect(); } catch { /* 이미 끊김 */ }
      try { s.analyser?.disconnect(); } catch { /* 이미 끊김 */ }
      if (s.stream) for (const t of s.stream.getTracks()) { t.onended = null; t.stop(); } // 마이크 표시등이 꺼진다
      if (s.ctx && s.ctx.state !== 'closed') { try { await s.ctx.close(); } catch { /* 이미 닫힘 */ } }
      if (session === s) session = null;
    };
    s.stop = close;
    try {
      try {
        s.stream = await navigator.mediaDevices.getUserMedia({ audio: o.audioTrackConstraints ?? true, video: false });
      } catch (e) {
        throw new MicError(micErrorCode(e), `${e?.name}: ${e?.message}`);
      }
      if (s.stopped) { await close(); return null; } // 허락을 기다리는 사이에 멈췄다
      s.ctx = new AC(); // 공식과 같이 표본화 주파수를 정하지 않는다(기기 기본값)
      if (s.ctx.state === 'suspended') { try { await s.ctx.resume(); } catch { /* 아래에서 상태로 가린다 */ } }
      if (s.ctx.state !== 'running') throw new MicError('blocked', s.ctx.state);
      s.source = s.ctx.createMediaStreamSource(s.stream);
      s.analyser = s.ctx.createAnalyser();
      s.analyser.fftSize = FFT_SIZE * 2; // 2048 → 주파수 칸 1024개
      s.analyser.smoothingTimeConstant = 0;
      s.source.connect(s.analyser); // 스피커로는 내보내지 않는다
    } catch (e) { await close(); throw e; }
    if (s.stopped) { await close(); return null; }
    const track = s.stream.getAudioTracks()[0];
    if (track) track.onended = () => { if (!s.stopped) { close(); o.onEnded?.(); } };

    const freq = new Float32Array(FFT_SIZE);
    const queue = [];
    const period = Math.max(1, Math.round(numFrames * (1 - o.overlapFactor)));
    const tracker = new Tracker(period, Math.round(o.suppressionTimeMillis / FRAME_MS));

    const onFrame = async () => {
      if (s.stopped) return;
      s.analyser.getFloatFrequencyData(freq);
      if (freq[0] === -Infinity) { s.skipped++; return; } // 완전한 무음(꺼진 마이크, 멈춘 소리 장치): 공식도 이 프레임을 세지 않는다
      s.frames++;
      queue.push(freq.slice(0, numBins));
      if (queue.length > numFrames) queue.shift();
      if (o.onFrames && s.frames % 2 === 0) o.onFrames(packFrames(queue, numFrames, numBins));
      if (!tracker.tick()) return;
      if (o.skipPadded && queue.length < numFrames) return;
      if (s.busy) { s.dropped++; return; } // 앞 창의 계산이 안 끝났으면 건너뛴다(공식은 겹쳐 돈다. 아주 느린 기기에서만 다르다)
      s.busy = true;
      try {
        const data = packFrames(queue, numFrames, numBins);
        const at = performance.now();
        const scores = await readScores(data);
        if (s.stopped) return;
        s.windows++; s.ms += performance.now() - at;
        let top = 0; let ok = true;
        for (let i = 0; i < scores.length; i++) { if (!(scores[i] === scores[i])) ok = false; if (scores[i] > scores[top]) top = i; }
        if (!ok) return; // 일부 칸만 -Infinity 인 드문 경우(공식은 NaN 을 그대로 알린다)
        if (scores[top] < o.probabilityThreshold) return;
        if (!o.invokeCallbackOnNoiseAndUnknown && (meta.labels[top] === BACKGROUND_NOISE_TAG || meta.labels[top] === UNKNOWN_TAG)) return;
        tracker.suppress(); // suppressionTimeMillis 가 0 이면 아무 일도 없다
        onWindow({ probs: Array.from(scores), top, data, time: performance.now() });
      } catch (e) {
        if (!s.stopped) { close(); o.onEnded?.(e); }
      } finally { s.busy = false; }
    };
    s.timer = setInterval(onFrame, FRAME_MS);

    return {
      sampleRate: s.ctx.sampleRate,
      /** 참이면 기대한 44100Hz 와 다르다. 공식은 경고만 찍고 그대로 돈다(주파수 칸의 폭이 sampleRate÷2048 로 달라진다). */
      sampleRateMismatch: s.ctx.sampleRate !== SAMPLE_RATE_HZ,
      /** frames: 받은 프레임, skipped: 무음이라 버린 프레임, windows: 계산한 창, dropped: 계산이 밀려 건너뛴 창, avgMs: 창 하나의 계산 시간 */
      stats: () => ({ frames: s.frames, skipped: s.skipped, windows: s.windows, dropped: s.dropped, avgMs: s.windows ? s.ms / s.windows : 0, state: s.ctx.state }),
      /** 타이머를 멈추고 마이크와 소리 장치를 닫는다. 여러 번 불러도 된다. */
      stop: close,
    };
  }

  return {
    kind: 'audio',
    labels: meta.labels,
    backend,
    slow: backend !== 'webgl' && backend !== 'webgpu',
    warmMs,
    numFrames,
    numBins,
    epsilon,
    windowMs: numFrames * FRAME_MS,
    /** 소리 모델은 그림을 받지 않는다. */
    async predict() { throw new ModelError('bad-model', 'audio model has no predict'); },
    /** 정규화하지 않은 dB 창(Float32Array[numFrames*numBins]) 하나를 분류한다. 공식 listen() 안의 계산과 같다. */
    async classify(vals) {
      if (disposed) throw new ModelError('bad-model', 'disposed');
      return Array.from(await readScores(vals));
    },
    /** 이미 정규화한 입력을 그대로 모델에 넣는다(공식 recognize() 와 같다. 시험에서 쓴다). */
    async classifyRaw(vals) {
      if (disposed) throw new ModelError('bad-model', 'disposed');
      const y = tf.tidy(() => net.predict(tf.tensor(vals, shape)));
      try { return Array.from(await y.data()); } finally { y.dispose(); }
    },
    listen,
    isListening: () => session !== null,
    /** 듣기를 멈춘다(허락을 기다리는 중이어도 된다). */
    stopListening() { session?.stop(); },
    /** 조용한 답의 자리. quiet: 설계서의 값(없으면 이름표로 짐작한다). */
    quietIndex: (quiet) => quietIndex(meta.labels, quiet),
    /** 소리 그림을 그린다(drawSound). */
    draw: (canvas, data, paper, ink) => drawSound(canvas, data, numFrames, numBins, paper, ink),
    dispose() {
      if (disposed) return;
      disposed = true;
      session?.stop();
      net.dispose();
    },
  };
}
