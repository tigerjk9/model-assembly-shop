// 자세 모델: 그림 한 장(카메라, 영상, 사진)에서 PoseNet 으로 몸의 관절을 읽고, 그 값을 분류기에 넣어 확률을 받는다.
// 공식 라이브러리(@teachablemachine/pose 0.8.6 + @tensorflow-models/posenet 2.2 + TensorFlow.js 1.3.1)의 계산을
// TensorFlow.js 4.x 하나로 그대로 옮겼다. 같은 그림에 같은 확률과 같은 뼈대를 내는지는 test/e2e.mjs 가 공식 라이브러리와 견준다.
//
// 계산 순서(공식 내보내기 예제와 같음):
//   1) 가운데 정사각형으로 잘라 200×200 캔버스에 그린다(공식 Webcam, cropTo). 카메라는 그 캔버스를 좌우로 뒤집어 덧그린다.
//   2) 픽셀(정수 0~255) → resizeBilinear 로 257×257 → ÷127.5 −1
//   3) PoseNet(MobileNetV1 0.75, 간격 16) → offsets, heatmap, displacementFwd, displacementBwd. heatmap 에만 sigmoid.
//   4) [sigmoid(heatmap) 17칸, offsets 34칸] 을 이어 붙여 편 배열(17×17×51 = 14739)을 분류기에 넣는다.
//   5) 뼈대는 decodeMultiplePoses(최대 3명, 점수 0.5, 반경 20)의 첫 번째. 없으면 사람이 안 보이는 것이다(keypoints: null).
//
// 지켜야 할 것(기술 검증에서 확인):
//   - 캔버스 한 변은 200 그대로 둔다. 201 로만 바꿔도 분류기 입력이 달라져 답이 바뀌는 그림이 있었다.
//   - 좌우 뒤집기는 좌표가 아니라 넣는 그림을 뒤집는다(공식 예제가 그렇게 학습시킨다).
//   - 분류기 가중치 파일 이름은 model.json 이 가리키는 대로 받는다(model.weights.bin).
// PoseNet 가중치는 앱에 실었다(lib/posenet/, Apache 2.0, lib/LICENSE-posenet.txt). 자세 모델을 열 때에만 받는다.
// 모델 종류별 모듈의 공통 모양은 js/model.js 머리말에 적혀 있다.
import { ModelError, cropBox, loadError } from './model.js';

/** 공식 내보내기 예제의 캔버스 크기. 바꾸지 않는다. */
export const POSE_SIZE = 200;
/** 이 점수 이상인 관절만 뼈대로 그린다(공식 예제의 minPartConfidence). */
export const MIN_PART = 0.5;
const POSENET_BASE = new URL('../lib/posenet/', import.meta.url).href;
const REQUEST = { credentials: 'omit', referrerPolicy: 'no-referrer' };

export const PART_NAMES = [
  'nose', 'leftEye', 'rightEye', 'leftEar', 'rightEar', 'leftShoulder', 'rightShoulder', 'leftElbow', 'rightElbow',
  'leftWrist', 'rightWrist', 'leftHip', 'rightHip', 'leftKnee', 'rightKnee', 'leftAnkle', 'rightAnkle',
];
const NUM_KEYPOINTS = PART_NAMES.length;
const ID = Object.fromEntries(PART_NAMES.map((n, i) => [n, i]));

/** 선으로 잇는 관절 쌍(공식 connectedPartIndices 와 같은 순서). 번호는 PART_NAMES 의 자리. */
export const SKELETON = [
  ['leftHip', 'leftShoulder'], ['leftElbow', 'leftShoulder'], ['leftElbow', 'leftWrist'], ['leftHip', 'leftKnee'],
  ['leftKnee', 'leftAnkle'], ['rightHip', 'rightShoulder'], ['rightElbow', 'rightShoulder'], ['rightElbow', 'rightWrist'],
  ['rightHip', 'rightKnee'], ['rightKnee', 'rightAnkle'], ['leftShoulder', 'rightShoulder'], ['leftHip', 'rightHip'],
].map(([a, b]) => [ID[a], ID[b]]);

// 여러 사람 풀이에서 관절을 따라가는 순서(공식 poseChain)
const POSE_CHAIN = [
  ['nose', 'leftEye'], ['leftEye', 'leftEar'], ['nose', 'rightEye'], ['rightEye', 'rightEar'], ['nose', 'leftShoulder'],
  ['leftShoulder', 'leftElbow'], ['leftElbow', 'leftWrist'], ['leftShoulder', 'leftHip'], ['leftHip', 'leftKnee'],
  ['leftKnee', 'leftAnkle'], ['nose', 'rightShoulder'], ['rightShoulder', 'rightElbow'], ['rightElbow', 'rightWrist'],
  ['rightShoulder', 'rightHip'], ['rightHip', 'rightKnee'], ['rightKnee', 'rightAnkle'],
].map(([a, b]) => [ID[a], ID[b]]);
const PARENT_TO_CHILD = POSE_CHAIN.map(([, c]) => c);
const CHILD_TO_PARENT = POSE_CHAIN.map(([p]) => p);

const shown = (v) => String(typeof v === 'object' ? JSON.stringify(v) : v).replace(/[^\w.,:{}" -]/g, '').slice(0, 24);
const AGAIN = '티처블 머신의 자세 프로젝트에서 새로 학습한 모델을 넣어 주세요.';

/**
 * metadata 의 modelSettings.posenet 을 공식 fillConfig, posenet.load 와 같은 규칙으로 채운다.
 * 앱에 실은 것은 티처블 머신이 늘 쓰는 MobileNetV1, 0.75, 간격 16 하나다. 다른 설정이면 무엇이 다른지 알린다.
 * 돌려주는 것: { architecture, outputStride, multiplier, resolution:[높이, 너비], grid:[행, 열] }
 */
export function poseSettings(posenet) {
  const p = posenet && typeof posenet === 'object' ? posenet : {};
  const architecture = p.architecture || 'MobileNetV1';
  const outputStride = p.outputStride || 16;
  const inputResolution = p.inputResolution || 257;
  const multiplier = p.multiplier || 0.75;
  const no = (what, message) => new ModelError('pose-setting', what, `${message} ${AGAIN}`);
  if (architecture !== 'MobileNetV1') throw no(`architecture ${shown(architecture)}`, `이 자세 모델은 ${shown(architecture)} 방식으로 만들어졌습니다. 이 앱은 티처블 머신의 기본 방식(MobileNetV1)으로 만든 자세 모델만 돌릴 수 있습니다.`);
  if (outputStride !== 16) throw no(`outputStride ${shown(outputStride)}`, `이 자세 모델은 몸을 읽는 간격(outputStride)이 ${shown(outputStride)} 입니다. 이 앱은 기본값인 16 만 돌릴 수 있습니다.`);
  if (multiplier !== 0.75) throw no(`multiplier ${shown(multiplier)}`, `이 자세 모델은 몸을 읽는 모델의 크기(multiplier)가 ${shown(multiplier)} 입니다. 이 앱은 기본값인 0.75 만 돌릴 수 있습니다.`);
  const bad = () => no(`inputResolution ${shown(inputResolution)}`, `이 자세 모델에 적힌 입력 크기(inputResolution: ${shown(inputResolution)})를 읽을 수 없습니다.`);
  const valid = (r) => {
    if (typeof r !== 'number' || !(r >= 129) || !(r <= 801)) throw bad();
    return (r - 1) % outputStride === 0 ? r : Math.floor(r / outputStride) * outputStride + 1;
  };
  const resolution = typeof inputResolution === 'object'
    ? [valid(inputResolution.height), valid(inputResolution.width)]
    : [valid(inputResolution), valid(inputResolution)];
  return { architecture, outputStride, multiplier, resolution, grid: resolution.map((r) => (r - 1) / outputStride + 1) };
}

/** 파일을 받기 전에: 돌릴 수 없는 설정이면 ModelError('pose-setting'). */
export function check(meta) { poseSettings(meta.posenet); }

/** PoseNet 그래프 파일 주소(구글이 올려 둔 폴더 구조 그대로 앱의 lib/posenet/ 아래에 있다). */
export function posenetUrl(settings, base = POSENET_BASE) {
  return `${base}mobilenet/float/${{ 0.5: '050', 0.75: '075', 1: '100' }[settings.multiplier]}/model-stride${settings.outputStride}.json`;
}

/** 공식 padAndResizeTo 의 덧대기 계산. [높이, 너비] 입력을 목표 비율에 맞추려면 어느 쪽에 몇 픽셀을 0 으로 덧대는가. */
export function padFor(height, width, [targetH, targetW]) {
  const targetAspect = targetW / targetH;
  const aspect = width / height;
  let top = 0, bottom = 0, left = 0, right = 0;
  if (aspect < targetAspect) {
    left = right = Math.round(0.5 * (targetAspect * height - width));
  } else {
    top = bottom = Math.round(0.5 * ((1.0 / targetAspect) * width - height));
  }
  return { top, bottom, left, right };
}

// ---- 뼈대 풀이: posenet 의 multi_pose 를 그대로 옮김 ----

class MaxHeap { // 공식과 같은 구현(뿌리가 0 번, 부모 = floor(k/2)). 같은 점수일 때 꺼내는 순서까지 같게 하려고 그대로 둔다.
  constructor(maxSize) { this.q = new Array(maxSize); this.n = -1; }
  enqueue(x) { this.q[++this.n] = x; this.swim(this.n); }
  dequeue() { const max = this.q[0]; this.exchange(0, this.n--); this.sink(0); this.q[this.n + 1] = null; return max; }
  empty() { return this.n === -1; }
  swim(k) { while (k > 0 && this.less(Math.floor(k / 2), k)) { this.exchange(k, Math.floor(k / 2)); k = Math.floor(k / 2); } }
  sink(k) {
    while (2 * k <= this.n) {
      let j = 2 * k;
      if (j < this.n && this.less(j, j + 1)) j++;
      if (!this.less(k, j)) break;
      this.exchange(k, j);
      k = j;
    }
  }
  less(i, j) { return this.q[i].score < this.q[j].score; }
  exchange(i, j) { const t = this.q[i]; this.q[i] = this.q[j]; this.q[j] = t; }
}

const clamp = (a, min, max) => (a < min ? min : a > max ? max : a);

/**
 * 한 덩어리 배열에서 네 출력을 읽는 함수 묶음을 만든다.
 * data: [H, W, C] 를 편 Float32Array, C = 17(점수) + 34(offsets) + 32(fwd) + 32(bwd) 순서.
 */
function readers(data, H, W) {
  const C = NUM_KEYPOINTS * 3 + 64;
  const at = (base) => (y, x, c) => data[(y * W + x) * C + base + c];
  return { H, W, score: at(0), offset: at(NUM_KEYPOINTS), fwd: at(NUM_KEYPOINTS * 3), bwd: at(NUM_KEYPOINTS * 3 + 32) };
}

function isLocalMax(k, score, hy, hx, radius, r) {
  const yEnd = Math.min(hy + radius + 1, r.H);
  for (let y = Math.max(hy - radius, 0); y < yEnd; ++y) {
    const xEnd = Math.min(hx + radius + 1, r.W);
    for (let x = Math.max(hx - radius, 0); x < xEnd; ++x) if (r.score(y, x, k) > score) return false;
  }
  return true;
}

function imageCoords(part, stride, r) {
  return {
    x: part.heatmapX * stride + r.offset(part.heatmapY, part.heatmapX, part.id + NUM_KEYPOINTS),
    y: part.heatmapY * stride + r.offset(part.heatmapY, part.heatmapX, part.id),
  };
}

const stridedIndex = (pt, stride, r) => ({ y: clamp(Math.round(pt.y / stride), 0, r.H - 1), x: clamp(Math.round(pt.x / stride), 0, r.W - 1) });

function traverse(edge, source, targetId, stride, r, disp) {
  const si = stridedIndex(source.position, stride, r);
  let target = { x: source.position.x + disp(si.y, si.x, 16 + edge), y: source.position.y + disp(si.y, si.x, edge) };
  for (let i = 0; i < 2; i++) { // offsetRefineStep = 2
    const ti = stridedIndex(target, stride, r);
    target = { x: ti.x * stride + r.offset(ti.y, ti.x, targetId + NUM_KEYPOINTS), y: ti.y * stride + r.offset(ti.y, ti.x, targetId) };
  }
  const ti = stridedIndex(target, stride, r);
  return { position: target, part: PART_NAMES[targetId], score: r.score(ti.y, ti.x, targetId) };
}

function decodePose(root, stride, r) {
  const kp = new Array(NUM_KEYPOINTS);
  kp[root.part.id] = { score: root.score, part: PART_NAMES[root.part.id], position: imageCoords(root.part, stride, r) };
  for (let edge = POSE_CHAIN.length - 1; edge >= 0; --edge) {
    const s = PARENT_TO_CHILD[edge], t = CHILD_TO_PARENT[edge];
    if (kp[s] && !kp[t]) kp[t] = traverse(edge, kp[s], t, stride, r, r.bwd);
  }
  for (let edge = 0; edge < POSE_CHAIN.length; ++edge) {
    const s = CHILD_TO_PARENT[edge], t = PARENT_TO_CHILD[edge];
    if (kp[s] && !kp[t]) kp[t] = traverse(edge, kp[s], t, stride, r, r.fwd);
  }
  return kp;
}

const withinNms = (poses, sq, { x, y }, id) => poses.some(({ keypoints }) => {
  const c = keypoints[id].position;
  return (c.y - y) * (c.y - y) + (c.x - x) * (c.x - x) <= sq;
});

/**
 * 공식 decodeMultiplePoses. 좌표는 PoseNet 입력(예: 257×257) 픽셀 기준.
 * data 는 [H, W, 115] 를 편 배열(점수 17, offsets 34, fwd 32, bwd 32).
 */
export function decodeMultiplePoses(data, H, W, stride, maxDetections = 3, scoreThreshold = 0.5, nmsRadius = 20) {
  const r = readers(data, H, W);
  const queue = new MaxHeap(H * W * NUM_KEYPOINTS);
  for (let y = 0; y < H; ++y) {
    for (let x = 0; x < W; ++x) {
      for (let k = 0; k < NUM_KEYPOINTS; ++k) {
        const score = r.score(y, x, k);
        if (score < scoreThreshold) continue;
        if (isLocalMax(k, score, y, x, 1, r)) queue.enqueue({ score, part: { heatmapY: y, heatmapX: x, id: k } });
      }
    }
  }
  const poses = [];
  const sq = nmsRadius * nmsRadius;
  while (poses.length < maxDetections && !queue.empty()) {
    const root = queue.dequeue();
    if (withinNms(poses, sq, imageCoords(root.part, stride, r), root.part.id)) continue;
    const keypoints = decodePose(root, stride, r);
    let sum = 0.0;
    keypoints.forEach(({ position, score }, id) => { if (!withinNms(poses, sq, position, id)) sum += score; });
    poses.push({ keypoints, score: sum / keypoints.length });
  }
  return poses;
}

/**
 * PoseNet 출력에서 첫 사람의 뼈대를 푼다(공식 poseOutputsToKeypoints, scaleAndFlipPoses).
 * data: [H, W, 115] 를 편 배열. pad: 정사각형이 아닐 때 덧댄 픽셀. width, height: 넣은 그림 크기.
 * 돌려주는 것: [{ part, x, y, score }] (x, y 는 넣은 그림 기준 0~1) 또는 사람이 없으면 null.
 */
export function poseFrom(data, { grid: [H, W], outputStride, resolution }, { pad, width, height }) {
  const pose = decodeMultiplePoses(data, H, W, outputStride)[0];
  if (!pose) return null;
  const scaleY = (height + pad.top + pad.bottom) / resolution[0];
  const scaleX = (width + pad.left + pad.right) / resolution[1];
  return pose.keypoints.map(({ part, score, position }) => ({ part, score, x: (position.x * scaleX - pad.left) / width, y: (position.y * scaleY - pad.top) / height }));
}

/**
 * 화면에 그릴 뼈대 선과 관절 점. 점수가 minScore 이상인 관절만, 선은 이웃한 12쌍 가운데 양 끝이 모두 그런 것만(공식 drawSkeleton).
 * 돌려주는 것: { lines: [[x1, y1, x2, y2]], dots: [[x, y]] } (0~1 좌표)
 */
export function bonesOf(keypoints, minScore = MIN_PART) {
  if (!keypoints) return { lines: [], dots: [] };
  const ok = (k) => k.score >= minScore;
  return {
    lines: SKELETON.filter(([a, b]) => ok(keypoints[a]) && ok(keypoints[b])).map(([a, b]) => [keypoints[a].x, keypoints[a].y, keypoints[b].x, keypoints[b].y]),
    dots: keypoints.filter(ok).map((k) => [k.x, k.y]),
  };
}

/** base: 모델 폴더 주소. meta: readMetadata 가 읽은 것. tf: 올려 둔 TensorFlow.js. onProgress(0~1): 분류기와 PoseNet 을 받는 진행. */
export async function load({ base, meta, tf, onProgress = () => {} }) {
  const settings = poseSettings(meta.posenet);
  const [H, W] = settings.grid;
  const featureLength = H * W * NUM_KEYPOINTS * 3;

  // 분류기(구글 서버)와 PoseNet(이 앱)을 함께 받는다. 한쪽만 실패하면 먼저 끝난 쪽을 치우고 알린다.
  const part = [0, 0];
  const step = (i) => (f) => { part[i] = f; onProgress((part[0] + part[1]) / 2); };
  const [c, p] = await Promise.allSettled([
    tf.loadLayersModel(`${base}model.json`, { requestInit: REQUEST, onProgress: step(0) }),
    tf.loadGraphModel(posenetUrl(settings), { requestInit: REQUEST, onProgress: step(1) }),
  ]);
  if (c.status !== 'fulfilled' || p.status !== 'fulfilled') {
    if (c.status === 'fulfilled') c.value.dispose();
    if (p.status === 'fulfilled') p.value.dispose();
    throw c.status !== 'fulfilled' ? loadError(c.reason) : new ModelError('tf', `posenet ${p.reason?.message}`);
  }
  const classifier = c.value;
  const net = p.value;
  const free = () => { classifier.dispose(); net.dispose(); };
  // 출력은 순서가 아니라 이름으로 고른다(TensorFlow.js 판에 따라 순서가 달라질 수 있다).
  const names = net.outputNodes ?? net.outputs.map((o) => o.name);
  const outputs = [/offset/, /heatmap/, /displacement_fwd/, /displacement_bwd/].map((re) => names.find((n) => re.test(n)));
  if (outputs.some((n) => !n)) { free(); throw new ModelError('tf', `posenet outputs ${names.join(',')}`); }
  const inShape = classifier.inputs?.[0]?.shape ?? [];
  const outShape = classifier.outputs?.[0]?.shape ?? [];
  if (inShape.length !== 2 || inShape[1] !== featureLength) { free(); throw new ModelError('bad-model', `input ${inShape} vs ${featureLength}`); }
  if (outShape[1] !== meta.labels.length) { free(); throw new ModelError('bad-model', `labels ${meta.labels.length} vs ${outShape[1]}`); }

  const size = POSE_SIZE;
  const backend = tf.getBackend();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d', backend === 'webgl' ? undefined : { willReadFrequently: true });
  const pad = padFor(size, size, settings.resolution);

  // [분류 확률, PoseNet 의 네 출력을 이어 붙인 것] 텐서 둘을 돌려준다. 네 출력을 한 번에 읽어 오려고 하나로 잇는다.
  const forward = () => tf.tidy(() => {
    let img = tf.browser.fromPixels(canvas); // 정수 [200, 200, 3]
    if (pad.top || pad.bottom || pad.left || pad.right) img = tf.pad(img, [[pad.top, pad.bottom], [pad.left, pad.right], [0, 0]]);
    const resized = tf.image.resizeBilinear(img, settings.resolution); // alignCorners, halfPixelCenters 모두 끔(옛 TensorFlow.js 와 같은 방식)
    const x = tf.sub(tf.div(tf.cast(resized, 'float32'), 127.5), 1.0).expandDims(0);
    const [offsets, heatmap, fwd, bwd] = net.execute(x, outputs).map((t) => tf.squeeze(t, [0]));
    const feature = tf.concat([tf.sigmoid(heatmap), offsets], 2); // 공식 poseOutputsToAray
    return [classifier.predict(tf.reshape(feature, [1, featureLength])), tf.concat([feature, fwd, bwd], 2)];
  });
  const read = async (out) => { try { return await Promise.all(out.map((t) => t.data())); } finally { out.forEach((t) => t.dispose()); } };

  // 첫 예측은 준비 때문에 느리다. 사용자가 누르기 전에 빈 그림으로 미리 돌려 둔다.
  await read(forward());
  const t0 = performance.now();
  await read(forward());
  const warmMs = performance.now() - t0; // 준비가 끝난 뒤의 한 장. 느린 기기인지 가리는 데 쓴다.

  let disposed = false;
  return {
    kind: 'pose',
    labels: meta.labels,
    size,
    backend,
    slow: backend !== 'webgl' && backend !== 'webgpu',
    warmMs,
    /**
     * source: video, img, canvas. mirror 가 참이면 좌우를 뒤집어 넣는다(뼈대도 뒤집힌 화면 기준으로 나온다).
     * 돌려주는 것: { probs, keypoints, bones }. keypoints 는 [{ part, x, y, score }] 또는 사람이 안 보이면 null.
     * bones 는 화면에 그릴 선과 점({ lines, dots }, 가운데 정사각형 기준 0~1).
     */
    async predict(source, mirror = false) {
      if (disposed) throw new ModelError('bad-model', 'disposed');
      const w = source.videoWidth || source.naturalWidth || source.width;
      const h = source.videoHeight || source.naturalHeight || source.height;
      if (!w || !h) throw new ModelError('bad-model', 'empty source');
      // 공식 cropTo: 줄여 그린 뒤, 뒤집을 때는 그 캔버스를 자기 위에 반전해 덧그린다.
      const { dx, dy, dw, dh } = cropBox(w, h, size);
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, size, size);
      g.drawImage(source, dx, dy, dw, dh);
      if (mirror) { g.setTransform(-1, 0, 0, 1, 0, 0); g.drawImage(canvas, size * -1, 0); }
      const [probs, all] = await read(forward()); // forward 까지는 기다림 없이 한 번에 돈다(캔버스를 같이 써도 섞이지 않는다)
      const keypoints = poseFrom(all, settings, { pad, width: size, height: size });
      return { probs: Array.from(probs), keypoints, bones: bonesOf(keypoints) };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      free();
      canvas.width = canvas.height = 0;
    },
  };
}
