// 브라우저 안에서 돌리는 검증 함수들
async function prep(src, size, backendCanvas) {
  // 사진을 가운데 정사각형으로 잘라 size 로 줄이고 /127-1
  const img = new Image(); img.src = src; await img.decode();
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d');
  if (window.TMSTYLE) { // 공식 라이브러리 cropTo 와 같은 계산
    const w = img.width, h = img.height, sc = size / Math.min(w, h), sw = Math.ceil(w * sc), sh = Math.ceil(h * sc);
    g.drawImage(img, ~~((sw - size) / 2) * -1, ~~((sh - size) / 2) * -1, sw, sh);
  } else {
    g.imageSmoothingQuality = 'high';
    const s = Math.min(img.naturalWidth, img.naturalHeight);
    g.drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, size, size);
  }
  return tf.tidy(() => tf.browser.fromPixels(c).toFloat().div(127).sub(1).expandDims(0));
}
async function evalModel(url, items, mode) {
  const t0 = performance.now(); const model = await tf.loadLayersModel(url); const tLoad = performance.now() - t0;
  const out = []; let tFirst = 0, tRest = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const x = await prep(mode === 'px' ? `px/${it.n}.png` : `photos/${it.n}${it.ext}`, 224);
    const t = performance.now(); const y = model.predict(x); const p = Array.from(await y.data()); const dt = performance.now() - t;
    if (i === 0) tFirst = dt; else tRest += dt;
    x.dispose(); y.dispose(); out.push(p);
  }
  return { backend: tf.getBackend(), tLoad, tFirst, tAvg: tRest / Math.max(1, items.length - 1), out, inputs: model.inputs[0].shape, outputs: model.outputs[0].shape };
}
