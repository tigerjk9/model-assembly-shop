// 시험용 가짜 티처블 머신 모델. 남의 실제 모델에 기대지 않으려고, 주소를 가로채 이 파일들을 내준다.
// - routeSample: sample/ 의 예시 모델을 티처블 머신 주소인 것처럼 내준다.
// - fakeModel: 답 개수를 마음대로 정한 아주 작은 모델(평균 색 → Dense)을 만든다. 정해 둔 답 하나를 높은 확신으로 낸다.
// - brightnessModel, sideModel: 넣은 그림의 값에 따라 답이 달라지는 작은 모델(흑백 계산과 좌우 뒤집기를 값으로 확인한다).
// - grainModel: 점 하나하나에 민감한 모델(공식 라이브러리와 그림 넣는 순서까지 같은지 확인한다).
// - poseModel: 티처블 머신 자세 모델과 같은 구조의 분류기(Dense 14739 → 100 → 답). PoseNet 은 앱에 실린 것을 그대로 쓴다.
// - audioModel: 티처블 머신 소리 모델과 같은 구조(씨앗으로 채운 값). toneModel: 소리의 높이로 가르는 작은 소리 모델.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT } from './server.mjs';

export const TM = 'https://teachablemachine.withgoogle.com/models/';
const CORS = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };

function pack({ labels, size, channels, layers, weights, meta = {} }) {
  const model = {
    format: 'layers-model', generatedBy: 'keras v2.4.0', convertedBy: 'test',
    modelTopology: { keras_version: '2.4.0', backend: 'tensorflow', model_config: { class_name: 'Sequential', config: { name: 'fake', layers } } },
    weightsManifest: [{ paths: ['w.bin'], weights: [{ name: 'out/kernel', shape: [weights.length / labels.length - 1, labels.length], dtype: 'float32' }, { name: 'out/bias', shape: [labels.length], dtype: 'float32' }] }],
  };
  return {
    'metadata.json': Buffer.from(JSON.stringify({ tfjsVersion: '1.3.1', tmVersion: '2.4.7', packageVersion: '0.8.5', packageName: '@teachablemachine/image', modelName: 'fake', labels, imageSize: size, ...meta })),
    'model.json': Buffer.from(JSON.stringify(model)),
    'w.bin': Buffer.from(weights.buffer),
  };
}
const input = (size, channels) => ({ trainable: true, batch_input_shape: [null, size, size, channels], dtype: 'float32', data_format: 'channels_last' });
const dense = (n) => ({ class_name: 'Dense', config: { name: 'out', trainable: true, dtype: 'float32', units: n, activation: 'softmax', use_bias: true } });

/** 그림과 상관없이 정해 둔 답(hot) 하나를 높은 확신으로 내는 모델(평균 색 → Dense, 곱하는 값은 0). */
export function fakeModel({ labels, hot = 0, bias = 5, channels = 3, size = 224, meta = {} }) {
  const n = labels.length;
  const weights = new Float32Array(channels * n + n);
  weights[channels * n + hot] = bias;
  return pack({ labels, size, channels, meta, weights, layers: [{ class_name: 'GlobalAveragePooling2D', config: { name: 'gap', ...input(size, channels) } }, dense(n)] });
}

/**
 * 밝기로 가르는 흑백(1채널) 모델. 곱하는 값이 0이 아니어서 흑백으로 바꾸는 계산이 틀리면 답이 달라진다.
 * 평균 밝기(−1~1)가 cut 보다 크면 첫 답(밝음), 작으면 둘째 답(어두움).
 */
export function brightnessModel({ labels = ['밝음', '어두움'], size = 96, gain = 20, cut = -0.28, meta = { grayscale: true } } = {}) {
  const weights = new Float32Array([gain, -gain, -gain * cut, gain * cut]);
  return pack({ labels, size, channels: 1, meta, weights, layers: [{ class_name: 'GlobalAveragePooling2D', config: { name: 'gap', ...input(size, 1) } }, dense(2)] });
}

/** 좌우에 민감한 모델: 그림의 왼쪽 절반이 오른쪽보다 밝으면 첫 답, 반대면 둘째 답. 입력을 뒤집으면 답이 뒤바뀐다. */
export function sideModel({ labels = ['왼쪽이 밝음', '오른쪽이 밝음'], size = 32, gain = 0.02 } = {}) {
  const cells = size * size * 3;
  const weights = new Float32Array(cells * 2 + 2);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) for (let c = 0; c < 3; c++) {
    const i = ((y * size + x) * 3 + c) * 2;
    const w = x < size / 2 ? gain : -gain;
    weights[i] = w; weights[i + 1] = -w;
  }
  return pack({ labels, size, channels: 3, weights, layers: [{ class_name: 'Flatten', config: { name: 'flat', ...input(size, 3) } }, dense(2)] });
}

/**
 * 점 하나하나에 민감한 모델: 모든 점에 씨앗으로 만든 서로 다른 값을 곱한다(Flatten → Dense). 확률이 0이나 1에 붙지 않아서,
 * 넣는 그림이 조금만 달라도(줄이는 방법, 뒤집는 순서) 확률이 눈에 띄게 달라진다. 공식 라이브러리와 견주는 데 쓴다.
 */
export function grainModel({ labels = ['가', '나', '다'], size = 224, seed = 7, gain = 0.004 } = {}) {
  const cells = size * size * 3; const n = labels.length;
  const rand = mulberry32(seed);
  const weights = new Float32Array(cells * n + n);
  for (let i = 0; i < cells * n; i++) weights[i] = (rand() * 2 - 1) * gain;
  return pack({ labels, size, channels: 3, weights, layers: [{ class_name: 'Flatten', config: { name: 'flat', ...input(size, 3) } }, dense(n)] });
}

/**
 * 시험용 자세 분류기. 티처블 머신이 내보내는 것과 같은 구조다: Dense(14739 → hidden, relu, 치우침 있음) → Dropout → Dense(답 수, softmax, 치우침 없음).
 * 파일 이름도 같다(metadata.json, model.json, model.weights.bin). PoseNet 은 들어 있지 않다(앱은 lib/posenet/ 의 것을 쓴다).
 * - hot 을 주면: PoseNet 출력과 상관없이 그 답을 높은 확신으로 낸다(bias 0 이면 모든 답이 같은 확률이라 '모르겠어요').
 * - hot 이 없으면: 씨앗(seed)으로 만든 0 이 아닌 값을 채운다. 계산이 조금만 달라도 확률이 달라지므로 공식 라이브러리와 견주는 데 쓴다.
 */
export function poseModel({ labels = ['서기', '앉기'], hidden = 100, hot = null, bias = 5, seed = 1, posenet = { architecture: 'MobileNetV1', outputStride: 16, inputResolution: 257, multiplier: 0.75 }, meta = {} } = {}) {
  const IN = 17 * 17 * 51; const n = labels.length;
  const weights = new Float32Array(IN * hidden + hidden + hidden * n);
  if (hot === null) {
    let a = seed >>> 0;
    const rand = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 * 2 - 1; };
    for (let i = 0; i < IN * hidden; i++) weights[i] = rand() * 0.004;
    for (let i = 0; i < hidden; i++) weights[IN * hidden + i] = rand() * 0.5;
    for (let i = 0; i < hidden * n; i++) weights[IN * hidden + hidden + i] = rand() * 0.25;
  } else {
    for (let i = 0; i < hidden; i++) { weights[IN * hidden + i] = 1; weights[IN * hidden + hidden + i * n + hot] = bias / hidden; }
  }
  const layers = [
    { class_name: 'Dense', config: { name: 'dense_1', trainable: true, batch_input_shape: [null, IN], dtype: 'float32', units: hidden, activation: 'relu', use_bias: true } },
    { class_name: 'Dropout', config: { name: 'dropout_1', trainable: true, rate: 0.5 } },
    { class_name: 'Dense', config: { name: 'dense_2', trainable: true, dtype: 'float32', units: n, activation: 'softmax', use_bias: false } },
  ];
  const model = {
    format: 'layers-model', generatedBy: 'TensorFlow.js tfjs-layers v1.3.1', convertedBy: 'test',
    modelTopology: { keras_version: 'tfjs-layers 1.3.1', backend: 'tensor_flow.js', config: { name: 'sequential_1', layers }, class_name: 'Sequential' },
    weightsManifest: [{ paths: ['model.weights.bin'], weights: [
      { name: 'dense_1/kernel', shape: [IN, hidden], dtype: 'float32' }, { name: 'dense_1/bias', shape: [hidden], dtype: 'float32' }, { name: 'dense_2/kernel', shape: [hidden, n], dtype: 'float32' },
    ] }],
  };
  return {
    'metadata.json': Buffer.from(JSON.stringify({ tfjsVersion: '1.3.1', tmVersion: '2.4.7', packageVersion: '0.8.6', packageName: '@teachablemachine/pose', timeStamp: '2024-01-01T00:00:00.000Z', userMetadata: {}, modelName: 'fake-pose', labels, modelSettings: { posenet }, ...meta })),
    'model.json': Buffer.from(JSON.stringify(model)),
    'model.weights.bin': Buffer.from(weights.buffer),
  };
}

const mulberry32 = (a) => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const audioMeta = (labels, meta = {}) => Buffer.from(JSON.stringify({ tfjsSpeechCommandsVersion: '0.4.0', modelName: 'TMv2', timeStamp: '2024-01-01T00:00:00.000Z', wordLabels: labels, ...meta }));
/** 소리 모델의 입력: 약 1초(43줄) × 주파수 232칸 */
export const SOUND_FRAMES = 43;
export const SOUND_BINS = 232;

/**
 * 시험용 소리 모델. 티처블 머신이 내보내는 소리 모델과 층의 구성, 크기, 파일 이름, metadata 모양이 같다
 * (Conv2D 넷과 MaxPooling 넷 → Flatten → Dropout → Dense 2000 → 안에 든 Sequential 의 Dense softmax. 입력 [43, 232, 1]).
 * 값은 씨앗(seed)으로 채운 것이라 아무것도 배우지 않았다. 계산이 조금만 달라도 확률이 달라지므로 공식 라이브러리와 견주는 데 쓴다.
 */
export function audioModel({ labels = ['_background_noise_', '가', '나', '다'], seed = 1, meta = {} } = {}) {
  const n = labels.length;
  const rand = mulberry32(seed);
  const specs = [
    ['NewHeadDense/kernel', [2000, n], 0.06], ['NewHeadDense/bias', [n], 0.3],
    ['conv2d_1/kernel', [2, 8, 1, 8], 0.5], ['conv2d_1/bias', [8], 0.2],
    ['conv2d_2/kernel', [2, 4, 8, 32], 0.25], ['conv2d_2/bias', [32], 0.1],
    ['conv2d_3/kernel', [2, 4, 32, 32], 0.14], ['conv2d_3/bias', [32], 0.1],
    ['conv2d_4/kernel', [2, 4, 32, 32], 0.14], ['conv2d_4/bias', [32], 0.1],
    ['dense_1/kernel', [704, 2000], 0.06], ['dense_1/bias', [2000], 0.1],
  ];
  const total = specs.reduce((s, [, shape]) => s + shape.reduce((a, b) => a * b, 1), 0);
  const weights = new Float32Array(total);
  let at = 0;
  for (const [, shape, scale] of specs) { const len = shape.reduce((a, b) => a * b, 1); for (let i = 0; i < len; i++) weights[at + i] = (rand() * 2 - 1) * scale; at += len; }
  const conv = (i, filters, kernel, first) => ({ class_name: 'Conv2D', name: `conv2d_${i}`, inbound_nodes: [[[first ? 'conv2d_1_input' : `max_pooling2d_${i - 1}`, 0, 0, {}]]],
    config: { filters, kernel_size: kernel, strides: [1, 1], padding: 'valid', data_format: 'channels_last', dilation_rate: [1, 1], activation: 'relu', use_bias: true, name: `conv2d_${i}`, trainable: false, ...(first ? { batch_input_shape: [null, SOUND_FRAMES, SOUND_BINS, 1], dtype: 'float32' } : {}) } });
  const pool = (i, strides) => ({ class_name: 'MaxPooling2D', name: `max_pooling2d_${i}`, inbound_nodes: [[[`conv2d_${i}`, 0, 0, {}]]],
    config: { pool_size: [2, 2], padding: 'valid', strides, data_format: 'channels_last', name: `max_pooling2d_${i}`, trainable: false } });
  const layers = [
    { class_name: 'InputLayer', name: 'conv2d_1_input', inbound_nodes: [], config: { batch_input_shape: [null, SOUND_FRAMES, SOUND_BINS, 1], dtype: 'float32', sparse: false, name: 'conv2d_1_input' } },
    conv(1, 8, [2, 8], true), pool(1, [2, 2]), conv(2, 32, [2, 4]), pool(2, [2, 2]), conv(3, 32, [2, 4]), pool(3, [2, 2]), conv(4, 32, [2, 4]), pool(4, [1, 2]),
    { class_name: 'Flatten', name: 'flatten_1', inbound_nodes: [[['max_pooling2d_4', 0, 0, {}]]], config: { name: 'flatten_1', trainable: false } },
    { class_name: 'Dropout', name: 'dropout_1', inbound_nodes: [[['flatten_1', 0, 0, {}]]], config: { rate: 0.25, noise_shape: null, seed: null, name: 'dropout_1', trainable: false } },
    { class_name: 'Dense', name: 'dense_1', inbound_nodes: [[['dropout_1', 0, 0, {}]]], config: { units: 2000, activation: 'relu', use_bias: true, name: 'dense_1', trainable: false } },
    { class_name: 'Sequential', name: 'sequential_8', inbound_nodes: [[['dense_1', 0, 0, {}]]], config: { name: 'sequential_8', layers: [
      { class_name: 'Dense', config: { units: n, activation: 'softmax', use_bias: true, name: 'NewHeadDense', trainable: true, batch_input_shape: [null, 2000], dtype: 'float32' } }] } },
  ];
  const model = {
    modelTopology: { class_name: 'Model', config: { name: 'model1', layers, input_layers: [['conv2d_1_input', 0, 0]], output_layers: [['sequential_8', 1, 0]] }, keras_version: 'tfjs-layers 1.3.1', backend: 'tensor_flow.js' },
    format: 'layers-model', generatedBy: 'TensorFlow.js tfjs-layers v1.3.1', convertedBy: null,
    weightsManifest: [{ paths: ['./model.weights.bin'], weights: specs.map(([name, shape]) => ({ name, shape, dtype: 'float32' })) }],
  };
  return { 'metadata.json': audioMeta(labels, meta), 'model.json': Buffer.from(JSON.stringify(model)), 'model.weights.bin': Buffer.from(weights.buffer) };
}

/**
 * 소리의 높이로 가르는 작은 소리 모델(Flatten → Dense softmax). 화면을 끝까지 누르는 시험에서 가짜 마이크의 합성 소리를 가른다.
 * bands: 답마다 [그 답이 듣는 높이(Hz)…]. 빈 목록인 답은 듣는 높이가 없다(아무 소리도 두드러지지 않을 때의 답: 배경 소음).
 * odd: 배운 적 없는 높이(Hz). 이 소리가 나면 조용한 답만 내려가고 나머지 답은 비슷하게 남아, 어느 쪽도 기준선을 넘지 못한다('모르겠어요').
 * 입력은 정규화된 값(평균 0, 표준편차 1)이라 소리의 크기가 아니라 '어느 높이가 두드러지는가'로 가른다.
 * 44100Hz 와 48000Hz 어느 쪽으로 들어도 같은 답이 나오게 높이마다 앞뒤로 넉넉한 폭(width 칸)을 본다.
 */
export function toneModel({ labels = ['배경 소음', '낮은 삐', '높은 삐'], bands = [[], [440], [2000]], odd = [3500], gain = 0.012, cut = 450, width = 9, meta = {} } = {}) {
  const n = labels.length; const cells = SOUND_FRAMES * SOUND_BINS;
  const weights = new Float32Array(cells * n + n);
  const paint = (k, hz, g) => {
    const lo = Math.max(0, Math.floor(hz / (48000 / 2048)) - width); const hi = Math.min(SOUND_BINS - 1, Math.ceil(hz / (44100 / 2048)) + width);
    for (let f = 0; f < SOUND_FRAMES; f++) for (let b = lo; b <= hi; b++) weights[(f * SOUND_BINS + b) * n + k] = g;
  };
  bands.forEach((list, k) => {
    if (!list.length) { for (const hz of odd) paint(k, hz, -gain); return; }
    weights[cells * n + k] = -gain * cut; // 두드러진 값의 합이 cut 을 넘어야 이 답이 조용한 답을 이긴다
    for (const hz of list) paint(k, hz, gain);
  });
  const model = {
    format: 'layers-model', generatedBy: 'TensorFlow.js tfjs-layers v1.3.1', convertedBy: 'test',
    modelTopology: { keras_version: 'tfjs-layers 1.3.1', backend: 'tensor_flow.js', class_name: 'Sequential', config: { name: 'tones', layers: [
      { class_name: 'Flatten', config: { name: 'flat', trainable: false, batch_input_shape: [null, SOUND_FRAMES, SOUND_BINS, 1], dtype: 'float32' } },
      { class_name: 'Dense', config: { name: 'out', trainable: true, dtype: 'float32', units: n, activation: 'softmax', use_bias: true } }] } },
    weightsManifest: [{ paths: ['./model.weights.bin'], weights: [{ name: 'out/kernel', shape: [cells, n], dtype: 'float32' }, { name: 'out/bias', shape: [n], dtype: 'float32' }] }],
  };
  return { 'metadata.json': audioMeta(labels, meta), 'model.json': Buffer.from(JSON.stringify(model)), 'model.weights.bin': Buffer.from(weights.buffer) };
}

/** 공식 자세 라이브러리는 PoseNet 을 구글 서버에서 받는다. 시험에서는 그 주소를 가로채 앱에 실은 같은 파일(lib/posenet/)을 내준다. */
export async function routePosenet(page, hits = []) {
  await page.route('https://storage.googleapis.com/tfjs-models/savedmodel/posenet/**', async (route) => {
    const path = new URL(route.request().url()).pathname.split('/savedmodel/posenet/')[1];
    hits.push(path);
    try {
      const body = await readFile(join(ROOT, 'lib', 'posenet', ...path.split('/').filter((x) => x && x !== '..')));
      return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': path.endsWith('.json') ? 'application/json' : 'application/octet-stream' }, body });
    } catch { return route.fulfill({ status: 404, headers: CORS, body: '' }); }
  });
  return hits;
}

export async function sampleFiles() {
  const out = {};
  for (const f of ['metadata.json', 'model.json', 'group1-shard1of1.bin']) out[f] = await readFile(join(ROOT, 'sample', f));
  return out;
}

/** 티처블 머신 주소 <id> 로 오는 요청에 files 를 내준다. files 에 없는 이름은 저장소처럼 404. */
export async function routeModel(page, id, files, hits = []) {
  await page.route(`${TM}${id}/**`, (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop();
    hits.push(name);
    const body = files[name];
    if (!body) return route.fulfill({ status: 404, headers: { ...CORS, 'content-type': 'application/xml' }, body: '<Error><Code>NoSuchKey</Code></Error>' });
    return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': name.endsWith('.json') ? 'application/json' : 'application/octet-stream' }, body });
  });
  return hits;
}

/** 우리 서버가 아닌 곳으로 가는 요청을 모두 막고 적어 둔다(가로챈 티처블 머신 주소는 따로 등록한다). */
export async function blockOutside(page, origin, log = []) {
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    log.push(url);
    return route.abort('internetdisconnected');
  });
  return log;
}

/** 화면을 찍을 때 푸터의 프로필 그림 자리에 잉크색 네모를 내준다(사람 얼굴 그림은 화면 확인 대상이 아니다). */
export const coverProfilePicture = (page) => page.route('**/icons/profile-caricature.jpg', (route) => route.fulfill({
  status: 200, contentType: 'image/svg+xml',
  body: '<svg xmlns="http://www.w3.org/2000/svg" width="112" height="112"><rect width="112" height="112" fill="#16264A"/></svg>',
}));
