// 맛보기 시험에 쓰는 그림을 직접 그려서 만든다: node tools/make_taste_fixtures.mjs
// 사진을 쓰지 않는다. 캔버스에 벽시계와 정지 표지판을 그려 test/fixtures/things.png 로 두고, ffmpeg 로 가짜 카메라용 things.mjpeg 를 만든다.
// 끝에 앱에 실린 탐지 모델(lib/coco-ssd/)이 이 그림에서 시계와 정지 표지판을 찾고, 회색 종이에서는 아무것도 찾지 않는지 확인한다(아니면 종료 코드 1).
// (다른 그림은 tools/make_fixtures.mjs 가 만든다. 그쪽을 다시 돌리지 않아도 되게 따로 두었다.)
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT, startServer } from '../test/server.mjs';

const require = createRequire(process.env.NODE_TOOLS || '/opt/node-tools/');
const { chromium } = require('playwright');
const OUT = join(ROOT, 'test', 'fixtures');

/** 브라우저 안에서 도는 그림 그리기: 벽 앞의 벽시계(왼쪽)와 정지 표지판(오른쪽). 640×480. */
function draw() {
  const c = document.createElement('canvas'); c.width = 640; c.height = 480;
  const g = c.getContext('2d');
  g.fillStyle = '#DCC9A6'; g.fillRect(0, 0, 640, 480);
  g.fillStyle = '#8C8C92'; g.fillRect(0, 400, 640, 80);
  // 벽시계
  const cx = 190; const cy = 190; const r = 120;
  g.fillStyle = '#28282D'; g.beginPath(); g.arc(cx, cy, r, 0, 7); g.fill();
  g.fillStyle = '#FCFCF8'; g.beginPath(); g.arc(cx, cy, r * 0.88, 0, 7); g.fill();
  g.strokeStyle = '#1E1E1E'; g.lineCap = 'butt';
  for (let k = 0; k < 12; k++) {
    const a = (k * Math.PI) / 6;
    g.lineWidth = k % 3 === 0 ? 7 : 4;
    g.beginPath(); g.moveTo(cx + r * 0.7 * Math.sin(a), cy - r * 0.7 * Math.cos(a)); g.lineTo(cx + r * 0.84 * Math.sin(a), cy - r * 0.84 * Math.cos(a)); g.stroke();
  }
  g.lineCap = 'round';
  g.lineWidth = 9; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + r * 0.36, cy - r * 0.36); g.stroke(); // 짧은 바늘
  g.lineWidth = 5; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx - r * 0.1, cy - r * 0.68); g.stroke(); // 긴 바늘
  g.fillStyle = '#1E1E1E'; g.beginPath(); g.arc(cx, cy, 8, 0, 7); g.fill();
  // 정지 표지판
  const sx = 490; const sy = 200; const sr = 92;
  g.fillStyle = '#787878'; g.fillRect(sx - 6, sy + sr * 0.9, 12, 480);
  g.beginPath();
  for (let k = 0; k < 8; k++) { const a = Math.PI / 8 + (k * Math.PI) / 4; g[k ? 'lineTo' : 'moveTo'](sx + sr * Math.cos(a), sy + sr * Math.sin(a)); }
  g.closePath();
  g.fillStyle = '#C81E1E'; g.fill();
  g.strokeStyle = '#FFFFFF'; g.lineWidth = 6; g.lineJoin = 'miter'; g.stroke();
  g.fillStyle = '#FFFFFF'; g.font = 'bold 52px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('STOP', sx, sy + 3);
  return c;
}

const browser = await chromium.launch();
const page = await browser.newPage();
const b64 = await page.evaluate(`(${draw.toString()})().toDataURL('image/png').split(',')[1]`);
await writeFile(join(OUT, 'things.png'), Buffer.from(b64, 'base64'));
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-loop', '1', '-framerate', '10', '-i', join(OUT, 'things.png'), '-frames:v', '10', '-pix_fmt', 'yuvj420p', '-q:v', '3', '-f', 'mjpeg', join(OUT, 'things.mjpeg')]);

const srv = await startServer();
await page.goto(`${srv.url}index.html`);
const found = await page.evaluate(async (names) => {
  const { ensureTf } = await import('./js/model.js');
  const { loadDetector } = await import('./js/detect.js');
  const { NAMES_KO } = await import('./js/coco-names.js');
  const det = await loadDetector('lib/coco-ssd/model.json', { tf: await ensureTf(), names: NAMES_KO });
  const out = {};
  for (const n of names) { const img = new Image(); img.src = `test/fixtures/${n}.png`; await img.decode(); out[n] = (await det.detect(img, { maxBoxes: 8, minScore: 0.5 })).map((d) => `${d.name} ${d.score.toFixed(2)}`); }
  det.dispose();
  return out;
}, ['things', 'gray-paper', 'apple', 'blue']);
await browser.close();
await srv.close();
for (const [name, list] of Object.entries(found)) console.log(`${name.padEnd(12)} ${list.length ? list.join(', ') : '(없음)'}`);
const score = (name) => Math.max(0, ...found.things.filter((t) => t.startsWith(`${name} `)).map((t) => Number(t.split(' ').at(-1))));
const ok = found.things.length === 2 && score('시계') >= 0.8 && score('정지 표지판') >= 0.8 && found['gray-paper'].length === 0 && found.blue.length === 0;
console.log(ok ? '그림이 모두 뜻한 대로 읽힙니다.' : '뜻한 대로 읽히지 않는 그림이 있습니다. 그림을 고쳐 주세요.');
if (!ok) process.exitCode = 1;
