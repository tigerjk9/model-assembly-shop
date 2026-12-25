// QR: 서비스 링크를 QR 칸으로 바꾸고 그린다. 칸 계산은 앱에 실은 qrcode-generator(lib/qrcode.js, MIT)가 한다. 외부 서비스에 링크를 보내지 않는다.
// 링크는 주소 글자(ASCII)뿐이다. 설계서의 한글은 이미 base64url 로 바뀌어 있다.
// 칸 계산과 점 채우기(qrMatrix, qrPixels)는 화면을 모르는 순수 함수라 node --test 로 읽기 시험까지 한다(test/make.test.mjs).

import qrcode from '../lib/qrcode.js';

/** 이보다 긴 링크는 QR 로 만들지 않는다. 칸이 너무 촘촘해져 교실 화면에서 카메라로 읽기 어렵다(2,000자면 한 변 149칸). */
export const QR_MAX = 2000;
/** 이보다 길면 만들기는 하되 "촘촘해서 잘 안 읽힐 수 있다"고 알린다(한 변 100칸쯤부터). */
export const QR_DENSE = 900;
/** 둘레의 빈 여백(칸). QR 규격이 정한 최소가 4칸이다. */
export const QR_QUIET = 4;

/**
 * 글을 QR 칸으로 바꾼다. 돌려주는 것: { size(한 변의 칸 수), level, dark(r, c) }. 못 만들면 null(너무 길거나 주소 글자가 아닌 것이 섞임).
 * 오류 정정은 짧은 링크면 M(약 15% 가려져도 읽힘), 길면 칸을 아끼려고 L(약 7%).
 */
export function qrMatrix(text, max = QR_MAX) {
  const s = String(text ?? '');
  if (!s || s.length > max || !/^[\x20-\x7E]+$/.test(s)) return null;
  const level = s.length <= 600 ? 'M' : 'L';
  try {
    const qr = qrcode(0, level); // 0: 들어가는 가장 작은 크기를 고른다
    qr.addData(s, 'Byte');
    qr.make();
    const size = qr.getModuleCount();
    return { size, level, dark: (r, c) => qr.isDark(r, c) };
  } catch { return null; }
}

/** QR 칸을 점 그림(RGBA)으로 채운다. scale: 한 칸의 점 수. 여백은 quiet 칸. 색은 [r, g, b]. */
export function qrPixels(m, scale = 4, { quiet = QR_QUIET, ink = [22, 38, 74], paper = [242, 244, 241] } = {}) {
  const side = (m.size + quiet * 2) * scale;
  const data = new Uint8ClampedArray(side * side * 4);
  for (let y = 0; y < side; y++) {
    const r = Math.floor(y / scale) - quiet;
    for (let x = 0; x < side; x++) {
      const c = Math.floor(x / scale) - quiet;
      const on = r >= 0 && c >= 0 && r < m.size && c < m.size && m.dark(r, c);
      const [R, G, B] = on ? ink : paper;
      const i = (y * side + x) * 4;
      data[i] = R; data[i + 1] = G; data[i + 2] = B; data[i + 3] = 255;
    }
  }
  return { width: side, height: side, data };
}

/** 한 변이 target 점에 가장 가깝게(넘지 않게) 되는 칸 크기. 적어도 min 점. */
export function qrScale(m, target = 1024, min = 3, quiet = QR_QUIET) {
  return Math.max(min, Math.floor(target / (m.size + quiet * 2)));
}

/** 캔버스에 QR 을 그린다. 칸 하나가 정수 점이라 흐려지지 않는다. */
export function drawQr(canvas, m, { scale = qrScale(m), quiet = QR_QUIET, ink = '#16264A', paper = '#F2F4F1' } = {}) {
  const side = (m.size + quiet * 2) * scale;
  canvas.width = canvas.height = side;
  const g = canvas.getContext('2d');
  g.fillStyle = paper;
  g.fillRect(0, 0, side, side);
  g.fillStyle = ink;
  for (let r = 0; r < m.size; r++) {
    for (let c = 0; c < m.size; c++) if (m.dark(r, c)) g.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
  }
  return side;
}
