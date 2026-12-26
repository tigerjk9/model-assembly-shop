// 시험에 쓰는 그림과 영상을 직접 그려서 만든다: node tools/make_fixtures.mjs
// 사진을 쓰지 않는다. 캔버스에 그린 그림을 test/fixtures/ 에 저장하고, ffmpeg 로 가짜 카메라용 영상과 시험용 영상을 만든다.
// 끝에 예시 모델(sample/)이 사과와 오렌지 그림을 90% 이상으로 맞히는지 확인한다(못 맞히면 종료 코드 1).
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT, startServer } from '../test/server.mjs';
import { poseModel, routeModel } from '../test/fake-model.mjs';

const require = createRequire(process.env.NODE_TOOLS || '/opt/node-tools/');
const { chromium } = require('playwright');
const OUT = join(ROOT, 'test', 'fixtures');
await mkdir(OUT, { recursive: true });

/** 브라우저 안에서 도는 그림 그리기. 이름 → 캔버스. */
function draw(name) {
  const make = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const table = (g, w, h, top, bottom) => {
    g.fillStyle = top; g.fillRect(0, 0, w, h);
    g.fillStyle = bottom; g.fillRect(0, h * 0.72, w, h * 0.28);
  };
  const shade = (g, x, y, r, light, mid, dark) => {
    const grad = g.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r * 1.05);
    grad.addColorStop(0, light); grad.addColorStop(0.55, mid); grad.addColorStop(1, dark);
    return grad;
  };
  if (name === 'apple') {
    const c = make(640, 480); const g = c.getContext('2d');
    table(g, 640, 480, '#E9E4DA', '#C9B79A');
    g.fillStyle = 'rgba(60, 40, 20, 0.25)'; g.beginPath(); g.ellipse(325, 398, 150, 22, 0, 0, Math.PI * 2); g.fill(); // 그림자
    g.fillStyle = shade(g, 320, 255, 150, '#FF6A5A', '#D81E1E', '#7E0B12');
    g.beginPath(); g.ellipse(268, 255, 108, 140, 0, 0, Math.PI * 2); g.fill(); // 왼쪽 볼
    g.beginPath(); g.ellipse(372, 255, 108, 140, 0, 0, Math.PI * 2); g.fill(); // 오른쪽 볼
    g.fillStyle = '#6E0A10'; g.beginPath(); g.ellipse(320, 128, 34, 14, 0, 0, Math.PI * 2); g.fill(); // 꼭지 자리
    g.strokeStyle = '#5A3A1C'; g.lineWidth = 9; g.lineCap = 'round';
    g.beginPath(); g.moveTo(320, 130); g.quadraticCurveTo(326, 96, 346, 74); g.stroke(); // 꼭지
    g.fillStyle = '#3F8F3A'; g.beginPath(); g.moveTo(338, 96); g.quadraticCurveTo(392, 52, 436, 84); g.quadraticCurveTo(386, 116, 338, 96); g.fill(); // 잎
    g.fillStyle = 'rgba(255, 255, 255, 0.55)'; g.beginPath(); g.ellipse(258, 196, 22, 40, -0.5, 0, Math.PI * 2); g.fill(); // 빛
    g.fillStyle = 'rgba(255, 220, 150, 0.5)';
    for (let i = 0; i < 70; i++) { const a = i * 2.399; const r = 20 + (i * 37) % 120; g.fillRect(320 + Math.cos(a) * r * 0.9, 262 + Math.sin(a) * r, 2, 2); } // 껍질의 점
    return c;
  }
  if (name === 'orange') {
    const c = make(640, 480); const g = c.getContext('2d');
    table(g, 640, 480, '#E6E9EC', '#B9C2C9');
    g.fillStyle = 'rgba(30, 30, 40, 0.25)'; g.beginPath(); g.ellipse(326, 400, 150, 22, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = shade(g, 320, 250, 158, '#FFC766', '#FF8C00', '#B85400');
    g.beginPath(); g.arc(320, 250, 156, 0, Math.PI * 2); g.fill();
    g.fillStyle = 'rgba(170, 80, 0, 0.35)';
    for (let i = 0; i < 260; i++) { const a = i * 2.399; const r = Math.sqrt(i / 260) * 148; g.beginPath(); g.arc(320 + Math.cos(a) * r, 250 + Math.sin(a) * r, 1.6, 0, Math.PI * 2); g.fill(); } // 껍질의 오톨도톨한 점
    g.fillStyle = '#4C7A2E'; g.beginPath(); g.arc(320, 108, 9, 0, Math.PI * 2); g.fill(); // 꼭지
    g.fillStyle = 'rgba(255, 255, 255, 0.5)'; g.beginPath(); g.ellipse(262, 186, 24, 40, -0.6, 0, Math.PI * 2); g.fill();
    return c;
  }
  if (name === 'orange-circle') { // 과일이 아닌 주황색 원: 예시 모델은 이것도 오렌지라고 확신한다
    const c = make(224, 224); const g = c.getContext('2d');
    g.fillStyle = '#FFFFFF'; g.fillRect(0, 0, 224, 224);
    g.fillStyle = '#FF8C00'; g.beginPath(); g.arc(112, 112, 80, 0, Math.PI * 2); g.fill();
    return c;
  }
  if (name === 'gray-paper') { // 아무것도 없는 회색 종이: 모델이 확신하지 못한다
    const c = make(224, 224); const g = c.getContext('2d');
    g.fillStyle = '#808080'; g.fillRect(0, 0, 224, 224);
    return c;
  }
  if (name === 'blue') { // 파랑 한 색: 세 색의 평균(110)과 흑백 가중합(약 73)이 크게 달라서 흑백 계산을 가려낸다
    const c = make(320, 240); const g = c.getContext('2d');
    g.fillStyle = 'rgb(40, 60, 230)'; g.fillRect(0, 0, 320, 240);
    return c;
  }
  if (name === 'left-bright') { // 왼쪽 절반은 흰색, 오른쪽 절반은 검정: 좌우 뒤집기를 가려낸다
    const c = make(640, 480); const g = c.getContext('2d');
    g.fillStyle = '#000000'; g.fillRect(0, 0, 640, 480);
    g.fillStyle = '#FFFFFF'; g.fillRect(0, 0, 320, 480);
    return c;
  }
  if (name === 'person' || name === 'empty-room') {
    // 직접 그린 사람 모양(사진이 아니다): 흰 벽 앞에 서 있는 인형. 자세 모델의 PoseNet 이 이 그림에서 어깨와 팔, 엉덩이를 0.5 이상으로 찾는다.
    // 크기와 자리는 여러 가지를 넣어 보고 가장 또렷하게 읽히는 것으로 골랐다(몸 단위 = 짧은 변의 8.5%, 머리 가운데 = 위에서 20%).
    // empty-room 은 같은 벽에 사람만 없는 그림이다(사람이 안 보일 때를 시험한다).
    const w = 640; const h = 480;
    const c = make(w, h); const g = c.getContext('2d');
    g.fillStyle = '#FFFFFF'; g.fillRect(0, 0, w, h);
    if (name === 'empty-room') return c;
    const u = h * 0.085; const cx = w * 0.5; const cy = h * 0.2; const lw = u * 0.62;
    const skin = '#ECBC96'; const shirt = '#2E5FB8'; const pants = '#32323C';
    const rad = (d) => d * Math.PI / 180;
    const shL = [cx - u * 1.15, cy + u * 1.6]; const shR = [cx + u * 1.15, cy + u * 1.6];
    const hipL = [cx - u * 0.7, cy + u * 4.4]; const hipR = [cx + u * 0.7, cy + u * 4.4];
    g.lineCap = 'round'; g.lineJoin = 'round';
    const limb = (p, a, l1, l2, col, end) => { // 두 마디로 된 팔다리. a: 윗마디와 아랫마디의 각도(도)
      const q = [p[0] + l1 * Math.cos(rad(a[0])), p[1] + l1 * Math.sin(rad(a[0]))];
      const s = [q[0] + l2 * Math.cos(rad(a[1])), q[1] + l2 * Math.sin(rad(a[1]))];
      g.strokeStyle = col; g.lineWidth = lw; g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(q[0], q[1]); g.lineTo(s[0], s[1]); g.stroke();
      g.fillStyle = end; g.beginPath(); g.arc(s[0], s[1], lw * 0.6, 0, 7); g.fill();
    };
    limb(hipL, [95, 92], u * 2.1, u * 2.1, pants, '#222222'); limb(hipR, [85, 88], u * 2.1, u * 2.1, pants, '#222222'); // 다리
    g.fillStyle = shirt; g.beginPath(); g.moveTo(shL[0] - lw * 0.3, shL[1] - lw * 0.3); g.lineTo(shR[0] + lw * 0.3, shR[1] - lw * 0.3); g.lineTo(hipR[0] + lw * 0.4, hipR[1]); g.lineTo(hipL[0] - lw * 0.4, hipL[1]); g.closePath(); g.fill(); // 몸통
    limb(shL, [100, 95], u * 1.6, u * 1.5, shirt, skin); limb(shR, [80, 85], u * 1.6, u * 1.5, shirt, skin); // 팔
    g.fillStyle = skin; g.fillRect(cx - u * 0.28, cy + u * 0.7, u * 0.56, u * 0.9); // 목
    g.beginPath(); g.ellipse(cx, cy, u * 0.85, u, 0, 0, 7); g.fill(); // 얼굴
    g.fillStyle = '#3C281E'; g.beginPath(); g.ellipse(cx, cy - u * 0.5, u * 0.92, u * 0.62, 0, Math.PI, 0); g.fill(); // 머리카락
    g.fillStyle = '#1E1E1E'; for (const sx of [-1, 1]) { g.beginPath(); g.ellipse(cx + sx * u * 0.34, cy + u * 0.05, u * 0.1, u * 0.12, 0, 0, 7); g.fill(); } // 눈
    g.strokeStyle = '#963C3C'; g.lineWidth = Math.max(1, u * 0.09); g.beginPath(); g.arc(cx, cy + u * 0.3, u * 0.32, rad(25), rad(155)); g.stroke(); // 입
    g.fillStyle = '#D9A07E'; g.beginPath(); g.ellipse(cx, cy + u * 0.22, u * 0.09, u * 0.14, 0, 0, 7); g.fill(); // 코
    return c;
  }
  throw new Error(name);
}

const NAMES = ['apple', 'orange', 'orange-circle', 'gray-paper', 'blue', 'left-bright', 'person', 'empty-room'];
const browser = await chromium.launch();
const page = await browser.newPage();
for (const name of NAMES) {
  const b64 = await page.evaluate(`(${draw.toString()})(${JSON.stringify(name)}).toDataURL('image/png').split(',')[1]`);
  await writeFile(join(OUT, `${name}.png`), Buffer.from(b64, 'base64'));
}

// 영상: 가짜 카메라용 MJPEG 두 개와, 사과 2초 다음 오렌지 2초가 이어지는 webm 하나(소리 없음).
const ff = (...args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
const still = (name) => ['-loop', '1', '-framerate', '10', '-i', join(OUT, `${name}.png`)];
ff(...still('apple'), '-frames:v', '10', '-pix_fmt', 'yuvj420p', '-q:v', '4', '-f', 'mjpeg', join(OUT, 'apple.mjpeg'));
ff(...still('left-bright'), '-frames:v', '10', '-pix_fmt', 'yuvj420p', '-q:v', '4', '-f', 'mjpeg', join(OUT, 'left-bright.mjpeg'));
// 바뀌는 가짜 카메라: 사과 다음 오렌지가 번갈아 나온다(조립 화면의 시험하기에서 적는 사이 답이 바뀌는 경우를 본다). 작게 줄여 둔다.
ff('-t', '8', ...still('apple'), '-t', '8', ...still('orange'), '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0,scale=320:-2,format=yuvj420p[v]', '-map', '[v]',
  '-r', '10', '-q:v', '9', '-f', 'mjpeg', join(OUT, 'apple-swap-orange.mjpeg'));
ff('-t', '2', ...still('apple'), '-t', '2', ...still('orange'), '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0,format=yuv420p[v]', '-map', '[v]',
  '-r', '10', '-c:v', 'libvpx', '-b:v', '400k', '-an', join(OUT, 'apple-then-orange.webm'));
ff('-t', '1.5', ...still('left-bright'), '-vf', 'format=yuv420p', '-r', '10', '-c:v', 'libvpx', '-b:v', '400k', '-an', join(OUT, 'left-bright.webm')); // 영상은 뒤집지 않는다는 것을 값으로 확인한다
ff('-t', '0.3', ...still('orange'), '-vf', 'format=yuv420p', '-r', '10', '-c:v', 'libvpx', '-b:v', '400k', '-an', join(OUT, 'orange-blink.webm')); // 판정이 서기 전에 끝나는 아주 짧은 영상

// 자세 모델용: 사람 모양을 비추는 가짜 카메라, 사람 모양 2.5초 다음 빈 벽 3초가 이어지는 영상.
ff(...still('person'), '-frames:v', '10', '-pix_fmt', 'yuvj420p', '-q:v', '3', '-f', 'mjpeg', join(OUT, 'person.mjpeg'));
ff('-t', '2.5', ...still('person'), '-t', '3', ...still('empty-room'), '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0,format=yuv420p[v]', '-map', '[v]',
  '-r', '10', '-c:v', 'libvpx', '-b:v', '600k', '-an', join(OUT, 'person-then-empty.webm'));

// 예시 모델이 그림을 맞히는지 확인한다.
const srv = await startServer();
await page.goto(`${srv.url}index.html`);
const probs = await page.evaluate(async (names) => {
  const { loadModel } = await import('./js/model.js');
  const model = await loadModel('sample');
  const out = {};
  for (const n of names) { const img = new Image(); img.src = `test/fixtures/${n}.png`; await img.decode(); out[n] = (await model.predict(img, false)).probs; }
  model.dispose();
  return out;
}, ['apple', 'orange', 'orange-circle', 'gray-paper']);
// 자세 모델이 사람 모양 그림에서는 사람을 찾고, 다른 그림에서는 찾지 못하는지 확인한다(분류기는 시험용, PoseNet 은 앱에 실린 것).
await routeModel(page, 'POSEfixture', poseModel({ hot: 0 }));
const seen = await page.evaluate(async (names) => {
  const { loadModel } = await import('./js/model.js');
  const model = await loadModel('tm:POSEfixture');
  const out = {};
  for (const n of names) { const img = new Image(); img.src = `test/fixtures/${n}.png`; await img.decode(); const r = await model.predict(img, false); out[n] = { joints: r.bones.dots.length, lines: r.bones.lines.length, best: r.keypoints ? Math.max(...r.keypoints.map((k) => k.score)) : 0 }; }
  model.dispose();
  return out;
}, ['person', 'empty-room', 'apple', 'orange', 'gray-paper']);
await browser.close();
await srv.close();
for (const [name, r] of Object.entries(seen)) console.log(`${name.padEnd(14)} 관절 ${r.joints}개  선 ${r.lines}개  가장 높은 점수 ${r.best.toFixed(2)}`);
const poseOk = seen.person.joints >= 6 && seen.person.lines >= 4 && seen.person.best >= 0.8 && ['empty-room', 'apple', 'orange', 'gray-paper'].every((n) => seen[n].joints === 0);
if (!poseOk) { console.log('자세 모델이 사람 모양 그림을 뜻한 대로 읽지 못합니다. 그림을 고쳐 주세요.'); process.exitCode = 1; }
for (const [name, p] of Object.entries(probs)) console.log(`${name.padEnd(14)} 사과 ${(p[0] * 100).toFixed(2)}%  오렌지 ${(p[1] * 100).toFixed(2)}%`);
const ok = probs.apple[0] >= 0.9 && probs.orange[1] >= 0.9 && probs['orange-circle'][1] >= 0.9 && Math.max(...probs['gray-paper']) < 0.9;
console.log(ok ? '그림이 모두 뜻한 대로 읽힙니다.' : '뜻한 대로 읽히지 않는 그림이 있습니다. 그림을 고쳐 주세요.');
if (!ok) process.exitCode = 1;
