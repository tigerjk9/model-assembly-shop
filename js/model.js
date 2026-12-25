// 티처블 머신 모델: 링크 해석, metadata 읽기, 모델 종류 가르기, 불러오기.
// 밖으로 나가는 요청은 여기와 종류별 모듈에서만 만들고, 가는 곳은 티처블 머신 모델 주소뿐이다(사진과 카메라 화면, 마이크 소리는 보내지 않는다).
//
// ---- 종류를 가르는 자리 ----
// 모델 종류는 설계서에 적지 않는다. metadata.json 을 보고 알아낸다(modelKind).
//   image  js/model-image.js   그림 한 장 → 확률
//   pose   js/model-pose.js    그림 한 장 → PoseNet → 확률과 뼈대
//   audio  js/model-audio.js   마이크 소리 약 1초 → 주파수 그림 → 확률. 그림을 받는 predict 대신 listen(onWindow) 이 있다
// 종류별 모듈은 모두 같은 모양이다.
//   export async function load({ base, meta, tf, onProgress })   onProgress(0~1) 은 그 종류의 파일을 받는 진행
//     → { kind, labels, backend, slow, warmMs, predict(source, mirror) → { probs, … }, dispose() }
//     (소리는 predict 가 없고 listen(onWindow, options) → { sampleRate, sampleRateMismatch, stats(), stop() })
//   export function check(meta)   (있으면) 돌릴 수 없는 설정을 ModelError 로 알린다. 파일을 받기 전에 부른다.
// predict 가 돌려주는 것에서 probs(이름표 순서의 확률 배열)는 꼭 있어야 하고, 나머지는 종류마다 덧붙인다(자세는 keypoints).
// 화면(js/machine.js)은 kind 를 보고 그 종류에만 있는 것(뼈대 선, 소리 그림과 마이크 단추, 안내 문구)을 고른다.
// 새 종류를 넣으려면: ① modelKind 와 readMetadata 가 그 종류를 읽게 하고 ② KINDS 에 모듈을 잇고 ③ 모듈에 load 를 만든다.

import { cleanLabel } from './spec.js';

const TM_MODELS = 'https://teachablemachine.withgoogle.com/models/';
const TIMEOUT_MS = 25000;
/** 흑백 모델에 넣을 때 R, G, B 에 곱하는 값(공식 라이브러리 0.8.5 의 rgb_weights 그대로). */
export const GRAY_WEIGHTS = Object.freeze([0.2989, 0.5870, 0.1140]);

/** 붙여 넣은 글에서 티처블 머신 모델 주소를 찾아 기준 주소로 바꾼다(docs/m0/link.js 그대로). */
export function tmBase(text) {
  const m = String(text).trim().match(/(?:teachablemachine\.withgoogle\.com\/models|storage\.googleapis\.com\/tm-model)\/([A-Za-z0-9_-]{6,20})(?:[\/?#]|$)/);
  return m ? { id: m[1], base: `${TM_MODELS}${m[1]}/` } : null;
}

/** 설계서의 model 값("sample" 또는 "tm:<ID>")을 파일이 있는 기준 주소로 바꾼다. */
export function modelBase(ref) {
  if (ref === 'sample') return new URL('../sample/', import.meta.url).href;
  const m = /^tm:([A-Za-z0-9_-]{6,20})$/.exec(String(ref));
  return m ? `${TM_MODELS}${m[1]}/` : null;
}

/**
 * 공식 라이브러리 cropTo 와 같은 계산(docs/m0/run.js 의 TMSTYLE).
 * 짧은 변을 size 에 맞춰 줄이고 가운데 정사각형을 남긴다. drawImage(src, dx, dy, dw, dh) 에 그대로 넣는다.
 */
export function cropBox(w, h, size) {
  const sc = size / Math.min(w, h);
  const dw = Math.ceil(w * sc);
  const dh = Math.ceil(h * sc);
  return { dx: ~~((dw - size) / 2) * -1, dy: ~~((dh - size) / 2) * -1, dw, dh };
}

const MESSAGES = {
  'not-found': '링크의 모델을 찾지 못했습니다. 티처블 머신에서 모델을 다시 올리고 새 공유 링크를 받아 주세요.',
  network: '모델 파일을 받아 오지 못했습니다. 인터넷이 끊겼거나, 지금 쓰는 통신망이 구글 서버를 막고 있을 수 있습니다. 연결을 확인한 뒤 다시 시도해 주세요.',
  'not-image': '이미지 모델도 자세 모델도 소리 모델도 아닙니다. 티처블 머신의 이미지 프로젝트나 자세 프로젝트, 오디오 프로젝트로 만든 모델을 넣어 주세요.',
  'pose-setting': '이 자세 모델은 이 앱이 돌릴 수 없는 설정으로 만들어졌습니다. 티처블 머신의 자세 프로젝트에서 새로 학습한 모델을 넣어 주세요.',
  'bad-model': '모델 파일을 읽었지만 내용이 맞지 않습니다. 티처블 머신에서 모델을 다시 내보내 새 링크를 받아 주세요.',
  'too-many': '답이 30가지를 넘는 모델은 아직 넣을 수 없습니다.',
  'not-tm': '티처블 머신 링크가 아닙니다. https://teachablemachine.withgoogle.com/models/ 로 시작하는 공유 링크를 붙여 넣어 주세요.',
  tf: '기계를 움직이는 파일을 불러오지 못했습니다. 화면을 새로 고쳐 주세요.',
};

export class ModelError extends Error {
  /** message 를 주면 그 문장을 쓴다(무엇이 문제인지 구체로 알릴 때). */
  constructor(code, detail = '', message = '') {
    super(message || (MESSAGES[code] ?? MESSAGES['bad-model']));
    this.name = 'ModelError';
    this.code = code;
    this.detail = String(detail);
  }
}

/** TensorFlow.js 가 모델 파일을 받다가 낸 오류를 우리 안내로 바꾼다(종류별 모듈이 같이 쓴다). */
export function loadError(e) {
  if (e instanceof ModelError) return e;
  const text = String(e?.message);
  return new ModelError(/404/.test(text) ? 'not-found' : /fetch|network|load failed/i.test(text) ? 'network' : 'bad-model', e?.message);
}

/** metadata.json 을 보고 모델 종류를 가린다: 'image' | 'pose' | 'audio' | 'other'. */
export function modelKind(meta) {
  if (meta === null || typeof meta !== 'object') return 'other';
  if (Array.isArray(meta.wordLabels) || Array.isArray(meta.words) || 'tfjsSpeechCommandsVersion' in meta) return 'audio'; // 소리 모델에는 labels 와 packageName 이 없다
  const pkg = typeof meta.packageName === 'string' ? meta.packageName : '';
  if (/pose/i.test(pkg) || (meta.modelSettings && typeof meta.modelSettings === 'object' && meta.modelSettings.posenet)) return 'pose';
  if (!pkg || /image/i.test(pkg)) return 'image'; // 옛 이미지 모델에는 packageName 이 없다
  return 'other';
}

/** 종류별 모듈. 그 종류의 모델을 열 때에만 내려받는다(이미지 모델을 여는 사람은 자세 쪽 파일을 받지 않는다). */
const KINDS = {
  image: () => import('./model-image.js'),
  pose: () => import('./model-pose.js'),
  audio: () => import('./model-audio.js'),
};

/**
 * metadata.json 내용을 읽어 종류와 이름표를 돌려준다. 돌릴 수 없는 종류면 ModelError.
 * 돌려주는 것: { kind, labels } 에 종류마다 필요한 값(이미지: imageSize, grayscale. 자세: posenet). 소리는 이름표가 wordLabels 에 있다.
 */
export function readMetadata(meta) {
  if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) throw new ModelError('bad-model', 'metadata');
  const kind = modelKind(meta);
  if (kind === 'audio') {
    const words = Array.isArray(meta.wordLabels) ? meta.wordLabels : meta.words; // 아주 옛 모델은 words
    if (!Array.isArray(words) || words.length === 0) throw new ModelError('bad-model', 'wordLabels');
    return { kind, labels: words.map((x) => cleanLabel(x)) };
  }
  if (kind === 'other') throw new ModelError('not-image', meta.packageName);
  if (!Array.isArray(meta.labels) || meta.labels.length === 0) throw new ModelError('bad-model', 'labels');
  const labels = meta.labels.map((x) => cleanLabel(x)); // 설계서의 이름표와 같은 함수로 다듬는다
  if (kind === 'pose') return { kind, labels, posenet: { ...(meta.modelSettings?.posenet ?? {}) } };
  const n = Number(meta.imageSize);
  return {
    kind,
    labels,
    imageSize: Number.isInteger(n) && n >= 32 && n <= 1024 ? n : null, // 옛 모델에는 imageSize 가 없다
    grayscale: meta.grayscale === true,
  };
}

async function getJson(url, fetchFn) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetchFn(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: ctl.signal });
  } catch (e) {
    throw new ModelError('network', e?.message);
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 404 || res.status === 403 || res.status === 410) throw new ModelError('not-found', res.status);
  if (!res.ok) throw new ModelError('network', res.status);
  try { return await res.json(); } catch { throw new ModelError('bad-model', 'json'); }
}

/** 기준 주소의 metadata.json 을 받아 읽는다. 그 종류가 돌릴 수 없는 설정이면 여기서 알린다. */
export async function fetchMetadata(base, fetchFn = globalThis.fetch.bind(globalThis)) {
  const meta = readMetadata(await getJson(`${base}metadata.json`, fetchFn));
  (await KINDS[meta.kind]()).check?.(meta);
  return meta;
}

let tfReady = null;
/** TensorFlow.js(앱에 들어 있는 lib/tf.min.js)를 필요할 때 한 번만 올린다. */
export function ensureTf() {
  if (!tfReady) {
    tfReady = new Promise((resolve, reject) => {
      if (globalThis.tf) { resolve(); return; }
      // tf.min.js 안의 regenerator 는 이 전역 이름이 없으면 Function() 으로 만들려 한다.
      // 그러면 'unsafe-eval' 을 막아 둔 보안 정책(CSP)에 걸리므로, 이름을 먼저 마련해 둔다.
      if (!('regeneratorRuntime' in globalThis)) globalThis.regeneratorRuntime = undefined;
      const s = document.createElement('script');
      s.src = new URL('../lib/tf.min.js', import.meta.url).href;
      s.onload = () => (globalThis.tf ? resolve() : reject(new ModelError('tf', 'no global')));
      s.onerror = () => reject(new ModelError('tf', 'script'));
      document.head.append(s);
    }).then(() => globalThis.tf.ready()).then(() => globalThis.tf).catch((e) => { tfReady = null; throw e instanceof ModelError ? e : new ModelError('tf', e?.message); });
  }
  return tfReady;
}

/**
 * 모델을 불러온다. onProgress(0~1, 단계 이름) 으로 진행을 알린다.
 * 종류는 metadata 로 알아내고, 그 종류의 모듈(KINDS)에 맡긴다.
 * 돌려주는 것: { kind, labels, backend, slow, warmMs, predict(source, mirror) → { probs, … }, dispose() } (소리는 listen)
 */
export async function loadModel(ref, onProgress = () => {}) {
  const base = modelBase(ref);
  if (!base) throw new ModelError('not-tm', ref);
  onProgress(0.05, 'lib');
  const [tf, meta] = await Promise.all([ensureTf(), fetchMetadata(base)]);
  const kind = await KINDS[meta.kind]();
  onProgress(0.35, 'weights');
  let last = 0; // 파일 여러 개를 함께 받을 때에도 진행 표시가 뒤로 가지 않게 한다
  const model = await kind.load({ base, meta, tf, onProgress: (f) => { last = Math.max(last, Math.min(1, f)); onProgress(0.35 + 0.6 * last, last < 1 ? 'weights' : 'warm'); } });
  onProgress(1, 'ready');
  return model;
}
