// 맛보기(taste.html)의 눈: 남이 미리 가르친 탐지 모델(COCO-SSD, 물건 80가지)을 돌린다. 그림 한 장 → 물건마다 상자와 이름, 점수.
// 앱에 실린 TensorFlow.js(lib/tf.min.js)만 쓴다. 계산은 공식 꾸러미 @tensorflow-models/coco-ssd 2.2.3 과 같다
// (원본 가중치로 견주면 상자 614개에서 차이 0. 앱에 실은 것은 16비트로 줄인 가중치라 점수가 0.011 까지 다르다. docs/TASTE.md).
// 모델 파일은 lib/coco-ssd/ 에 있고, 이 모듈을 부르는 화면(맛보기)에서만 받는다. 넣은 그림은 어디로도 보내지 않는다.

/** 모델이 내는 칸 번호(0~89) → COCO 번호(1~90)의 영어 이름. 빈 칸은 COCO 에서 빠진 번호다. 이름이 있는 칸은 80개. */
export const NAMES_EN = Object.freeze(('person,bicycle,car,motorcycle,airplane,bus,train,truck,boat,traffic light,fire hydrant,,stop sign,parking meter,bench,'
  + 'bird,cat,dog,horse,sheep,cow,elephant,bear,zebra,giraffe,,backpack,umbrella,,,handbag,tie,suitcase,frisbee,skis,snowboard,sports ball,kite,'
  + 'baseball bat,baseball glove,skateboard,surfboard,tennis racket,bottle,,wine glass,cup,fork,knife,spoon,bowl,banana,apple,sandwich,orange,'
  + 'broccoli,carrot,hot dog,pizza,donut,cake,chair,couch,potted plant,bed,,dining table,,,toilet,,tv,laptop,mouse,remote,keyboard,cell phone,'
  + 'microwave,oven,toaster,sink,refrigerator,,book,clock,vase,scissors,teddy bear,hair drier,toothbrush').split(','));

const SIZE = 300; // 모델이 보는 크기(그래프 안의 Preprocessor 가 300x300 으로 줄인다)
const FEED = 'Preprocessor/sub'; // 줄이고 -1~1 로 바꾼 그림이 들어가는 자리
const OUT = ['Postprocessor/Slice', 'Postprocessor/ExpandDims_1']; // 점수 [1, N, 90], 상자 [1, N, 1, 4](위, 왼쪽, 아래, 오른쪽. 0~1)

/** 두 상자가 겹치는 비율(tf.image.nonMaxSuppression 과 같은 계산). b 는 [위, 왼쪽, 아래, 오른쪽] 이 4개씩 이어진 배열. */
function iou(b, i, j) {
  const y1 = Math.min(b[i * 4], b[i * 4 + 2]), x1 = Math.min(b[i * 4 + 1], b[i * 4 + 3]);
  const y2 = Math.max(b[i * 4], b[i * 4 + 2]), x2 = Math.max(b[i * 4 + 1], b[i * 4 + 3]);
  const v1 = Math.min(b[j * 4], b[j * 4 + 2]), u1 = Math.min(b[j * 4 + 1], b[j * 4 + 3]);
  const v2 = Math.max(b[j * 4], b[j * 4 + 2]), u2 = Math.max(b[j * 4 + 1], b[j * 4 + 3]);
  const a = (y2 - y1) * (x2 - x1), c = (v2 - v1) * (u2 - u1);
  if (a <= 0 || c <= 0) return 0;
  const inter = Math.max(Math.min(y2, v2) - Math.max(y1, v1), 0) * Math.max(Math.min(x2, u2) - Math.max(x1, u1), 0);
  return inter / (a + c - inter);
}

/**
 * 점수와 상자에서 답을 고른다(순수 계산. 화면도 tf 도 쓰지 않는다).
 * 상자마다 가장 높은 점수의 종류 하나만 남기고, 점수 높은 순으로 보면서 이미 고른 상자와 overlap 이상 겹치면 버린다.
 */
export function pick(scores, boxes, numClasses, { maxBoxes = 20, minScore = 0.5, overlap = 0.5 } = {}) {
  const n = boxes.length / 4;
  const cand = [];
  for (let i = 0; i < n; i++) {
    let best = Number.MIN_VALUE, cls = -1; // 공식 꾸러미 calculateMaxScores 와 같은 시작값
    for (let j = 0, o = i * numClasses; j < numClasses; j++) if (scores[o + j] > best) { best = scores[o + j]; cls = j; }
    if (best > minScore) cand.push({ i, cls, score: best });
  }
  cand.sort((p, q) => (q.score - p.score) || (p.i - q.i));
  const kept = [];
  for (const c of cand) {
    if (kept.length >= maxBoxes) break;
    let drop = false;
    for (let k = kept.length - 1; k >= 0; k--) if (iou(boxes, c.i, kept[k].i) >= overlap) { drop = true; break; }
    if (!drop) kept.push(c);
  }
  return kept;
}

/**
 * 모델을 불러온다. url 은 model.json 주소. tf 는 올려 둔 TensorFlow.js(js/model.js 의 ensureTf).
 * names: 칸 번호 → 이름 배열(없으면 영어). onProgress(0~1). requestInit 은 fetch 에 그대로 넘긴다.
 * 돌려주는 것: { backend, slow, warmMs, count, detect(source, opts), dispose() }
 */
export async function loadDetector(url, { tf = globalThis.tf, names = NAMES_EN, onProgress = () => {}, requestInit = { credentials: 'omit', referrerPolicy: 'no-referrer' } } = {}) {
  if (!tf) throw new Error('tf 가 없습니다. lib/tf.min.js 를 먼저 올려 주세요.');
  await tf.ready();
  const net = await tf.loadGraphModel(url, { requestInit, onProgress: (f) => onProgress(0.9 * f) });

  // 그래프 앞쪽의 '한 장씩 줄이기'(while 반복문)를 건너뛰고, 같은 계산(쌍선형 줄이기, ×2/255, −1)을 여기서 한 뒤 바로 다음 자리에 넣는다.
  // 반복문이 빠지므로 executeAsync 가 아니라 execute 로 한 번에 돌고, 결과는 공식 꾸러미와 같다.
  const run = (source) => tf.tidy(() => {
    const img = source instanceof tf.Tensor ? source : tf.browser.fromPixels(source);
    const x = tf.image.resizeBilinear(tf.expandDims(tf.cast(img, 'float32')), [SIZE, SIZE], false);
    return net.execute({ [FEED]: tf.sub(tf.mul(tf.scalar(2 / 255), x), tf.scalar(1)) }, OUT);
  });
  const read = async (source) => {
    const [s, b] = run(source);
    try {
      const [scores, boxes] = await Promise.all([s.data(), b.data()]);
      return { scores, boxes, numClasses: s.shape[2] };
    } finally { s.dispose(); b.dispose(); }
  };

  // 첫 실행은 준비(셰이더 만들기) 때문에 느리다. 빈 그림으로 두 번 돌려 둔다.
  const blank = tf.zeros([SIZE, SIZE, 3], 'int32');
  await read(blank);
  const t0 = performance.now();
  await read(blank);
  const warmMs = performance.now() - t0;
  blank.dispose();
  onProgress(1);

  const backend = tf.getBackend();
  let disposed = false;
  let busy = false;
  return {
    backend,
    slow: backend !== 'webgl' && backend !== 'webgpu',
    warmMs,
    count: names.filter(Boolean).length,
    /**
     * source: video, img, canvas, ImageBitmap, ImageData. 크기 그대로 넣는다(모델이 알아서 300x300 으로 줄인다. 가로세로 비율은 눌린다).
     * 돌려주는 것: [{ id(COCO 번호), name, score(0~1), box: { x, y, w, h }(0~1, 왼쪽 위 기준) }] 점수 높은 순.
     * flip 이 참이면 상자의 좌우만 뒤집는다(거울처럼 보여 주는 카메라 화면 위에 그릴 때. 모델에는 뒤집지 않은 그림을 넣는다).
     * 앞의 탐지가 끝나기 전에 또 부르면 null 을 돌려준다(카메라 반복에서 밀리지 않게).
     */
    async detect(source, { maxBoxes = 20, minScore = 0.5, overlap = 0.5, flip = false, clamp = true } = {}) {
      if (disposed) throw new Error('이미 해제한 모델입니다.');
      if (busy) return null;
      busy = true;
      try {
        const { scores, boxes, numClasses } = await read(source);
        return pick(scores, boxes, numClasses, { maxBoxes, minScore, overlap }).map(({ i, cls, score }) => {
          let y1 = boxes[i * 4], x1 = boxes[i * 4 + 1], y2 = boxes[i * 4 + 2], x2 = boxes[i * 4 + 3];
          if (clamp) { y1 = Math.max(0, y1); x1 = Math.max(0, x1); y2 = Math.min(1, y2); x2 = Math.min(1, x2); }
          if (flip) [x1, x2] = [1 - x2, 1 - x1];
          return { id: cls + 1, name: names[cls] || NAMES_EN[cls] || '', score, box: { x: x1, y: y1, w: x2 - x1, h: y2 - y1 } };
        });
      } finally { busy = false; }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      net.dispose();
    },
  };
}
