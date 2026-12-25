// 이미지 모델: 그림 한 장(카메라, 영상, 사진)을 가운데 정사각형으로 잘라 넣고 확률을 받는다.
// 모델 종류마다 이런 모듈이 하나씩 있고 모두 같은 모양이다(js/model.js 머리말 '종류를 가르는 자리').
import { GRAY_WEIGHTS, ModelError, cropBox, loadError } from './model.js';

/** base: 모델 폴더 주소. meta: readMetadata 가 읽은 것. tf: 올려 둔 TensorFlow.js. onProgress(0~1): 이 종류의 파일을 받는 진행. */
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

  const inShape = net.inputs?.[0]?.shape ?? [];
  const outShape = net.outputs?.[0]?.shape ?? [];
  if (inShape.length !== 4 || outShape.length !== 2) { net.dispose(); throw new ModelError('not-image', `shape ${inShape}`); }
  if (outShape[1] !== meta.labels.length) { net.dispose(); throw new ModelError('bad-model', `labels ${meta.labels.length} vs ${outShape[1]}`); }

  const size = meta.imageSize ?? (Number.isInteger(inShape[1]) ? inShape[1] : 224) ?? 224;
  const grayscale = meta.grayscale || inShape[3] === 1;
  const backend = tf.getBackend();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const g = canvas.getContext('2d', backend === 'webgl' ? undefined : { willReadFrequently: true });

  // 공식 라이브러리 0.8.5 의 capture 와 cropTensor(dist/utils/tf.js)와 같은 순서로 계산한다.
  // 흑백 모델: 정수 픽셀 [size*size, 1, 3] 에 R 0.2989, G 0.5870, B 0.1140 을 곱하고 마지막 축으로 더해 [size, size, 1].
  // (세 색의 단순 평균이 아니다. 파랑처럼 한 색이 센 그림에서 답이 크게 달라진다.)
  // 그다음 묶음 차원을 붙이고 실수로 바꿔 127 로 나눈 뒤 1 을 뺀다.
  const run = () => tf.tidy(() => {
    let x = tf.browser.fromPixels(canvas);
    if (grayscale) {
      x = tf.mul(x.reshape([size * size, 1, 3]), GRAY_WEIGHTS).reshape([size, size, 3]);
      x = tf.expandDims(tf.sum(x, -1), -1);
    }
    return net.predict(x.expandDims(0).toFloat().div(tf.scalar(127)).sub(tf.scalar(1)));
  });

  // 첫 예측은 준비 때문에 느리다. 사용자가 누르기 전에 빈 그림으로 한 번 돌려 둔다.
  const t0 = performance.now();
  { const y = run(); await y.data(); y.dispose(); }
  { const y = run(); await y.data(); y.dispose(); }
  const warmMs = (performance.now() - t0) / 2;

  let disposed = false;
  return {
    kind: 'image',
    labels: meta.labels,
    size,
    grayscale,
    backend,
    slow: backend !== 'webgl' && backend !== 'webgpu',
    warmMs,
    /** source: video, img, canvas, ImageBitmap. mirror 가 참이면 좌우를 뒤집어 넣는다. { probs } 를 돌려준다. */
    async predict(source, mirror = false) {
      if (disposed) throw new ModelError('bad-model', 'disposed');
      const w = source.videoWidth || source.naturalWidth || source.width;
      const h = source.videoHeight || source.naturalHeight || source.height;
      if (!w || !h) throw new ModelError('bad-model', 'empty source');
      const { dx, dy, dw, dh } = cropBox(w, h, size);
      // 공식 라이브러리와 같은 순서: 잘라서 그린 다음, 그 그림을 자기 위에 뒤집어 덧그린다(한 번에 뒤집어 그리면 값이 조금 달라진다).
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, size, size);
      g.drawImage(source, dx, dy, dw, dh);
      if (mirror) { g.setTransform(-1, 0, 0, 1, 0, 0); g.drawImage(canvas, size * -1, 0); g.setTransform(1, 0, 0, 1, 0, 0); }
      const y = run();
      try { return { probs: Array.from(await y.data()) }; } finally { y.dispose(); }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      net.dispose();
      canvas.width = canvas.height = 0;
    },
  };
}
