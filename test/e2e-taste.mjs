// 맛보기 화면을 끝까지 눌러 보기: node test/e2e-taste.mjs
// 정적 서버를 띄우고 크로미움으로 taste.html 을 누른다. 실패가 하나라도 있으면 종료 코드 1.
// 카메라는 직접 그린 그림(벽시계와 정지 표지판, tools/make_taste_fixtures.mjs)을 비추는 가짜 장치다. 사진도 모두 직접 그린 것이다. 사람 사진은 쓰지 않는다.
// 탐지 모델은 앱에 실린 것(lib/coco-ssd/)을 그대로 돌린다. 그래서 쪽을 열 때마다 몇 초씩 걸린다.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { ROOT, startServer } from './server.mjs';
import { blockOutside } from './fake-model.mjs';

const require = createRequire(process.env.NODE_TOOLS || '/opt/node-tools/');
const { chromium } = require('playwright');
const FIX = join(ROOT, 'test', 'fixtures');
const srv = await startServer();
const URL0 = srv.url;
const SCREENS = [[360, 640], [390, 844], [1024, 768], [1366, 768], [1920, 1080]]; // 기준 화면(DESIGN.md '배치')
const LONG = 120000; // 모델을 받아 첫 계산을 마칠 때까지 기다리는 시간

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail: String(detail) }); console.log(`${ok ? '  통과' : '  실패'}: ${name}${ok || detail === '' ? '' : `  [${detail}]`}`); };
const ONLY = process.env.E2E_ONLY ? new RegExp(process.env.E2E_ONLY) : null;
const group = async (title, fn) => {
  if (ONLY && !ONLY.test(title)) return;
  console.log(`\n# ${title}`);
  try { await fn(); } catch (e) { check(`${title} (중간에 멈춤)`, false, e.message.split('\n')[0]); }
};

async function open(browser, path, { ctxOptions = {}, setup } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'ko-KR', permissions: ['camera'], ...ctxOptions });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`PAGE ${e.message}`));
  const outside = await blockOutside(page, URL0);
  const requests = [];
  page.on('request', (r) => requests.push(r.url()));
  await page.addInitScript(() => {
    window.__blobs = new Set();
    const make = URL.createObjectURL.bind(URL); const drop = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (o) => { const u = make(o); window.__blobs.add(u); return u; };
    URL.revokeObjectURL = (u) => { window.__blobs.delete(u); return drop(u); };
    window.__bar = [];
    new MutationObserver(() => { const b = document.querySelector('.bar'); if (!b) return; const v = Number(b.getAttribute('aria-valuenow')); if (window.__bar.at(-1) !== v) window.__bar.push(v); }).observe(document, { subtree: true, childList: true, attributes: true });
    // 상자 판에 무엇을 그렸는지 적어 둔다: 이름표의 글(fillText)과 바탕(fillRect)
    window.__draw = { texts: [], rects: [] };
    const ft = CanvasRenderingContext2D.prototype.fillText; const fr = CanvasRenderingContext2D.prototype.fillRect;
    CanvasRenderingContext2D.prototype.fillText = function fillText(t, x, y, ...r) { if (this.canvas.classList.contains('window-boxes')) window.__draw.texts.push({ t, x, y, style: this.fillStyle }); return ft.call(this, t, x, y, ...r); };
    CanvasRenderingContext2D.prototype.fillRect = function fillRect(x, y, w, h) { if (this.canvas.classList.contains('window-boxes')) window.__draw.rects.push({ x, y, w, h, style: this.fillStyle }); return fr.call(this, x, y, w, h); };
    window.__gum = { calls: 0, streams: [], asked: [] };
    const md = navigator.mediaDevices;
    if (!md?.getUserMedia) return;
    const real = md.getUserMedia.bind(md);
    md.getUserMedia = async (c) => { window.__gum.calls++; window.__gum.asked.push(c); const s = await real(c); window.__gum.streams.push(s); return s; };
  });
  if (setup) await setup(page);
  await page.goto(URL0 + path);
  return { ctx, page, errors, outside, requests };
}
const idle = (page) => page.waitForSelector('.taste[data-state="idle"]', { timeout: LONG });
const found = (page, state, n) => page.waitForSelector(`.taste[data-state="${state}"][data-found="${n}"]`, { timeout: 60000 });
const text = (page, sel) => page.locator(sel).first().textContent();
const acts = (page, where = '.controls') => page.locator(`${where} button`).allTextContents().then((t) => t.join('|'));
const liveTracks = (page) => page.evaluate(() => window.__gum.streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length);
const tensors = (page) => page.evaluate(async () => { let lo = Infinity; let hi = 0; for (let i = 0; i < 40; i++) { const n = tf.memory().numTensors; lo = Math.min(lo, n); hi = Math.max(hi, n); await new Promise((r) => setTimeout(r, 15)); } return { lo, hi }; });
const countFrames = (page) => page.evaluate(() => {
  if (!window.__frames) { window.__frames = { n: 0 }; const real = tf.tidy.bind(tf); tf.tidy = (...a) => { window.__frames.n++; return real(...a); }; }
  return window.__frames.n;
});
const setHidden = (page, hidden) => page.evaluate((v) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); }, hidden);
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const nowOn = (page) => page.locator('.known-group li[data-now]').allTextContents().then((t) => t.join('|'));
const isCoco = (u) => /coco-ssd|\/js\/(detect|taste|coco-names)\.js/.test(u);
const transfer = (page, files = [], data = {}) => page.evaluateHandle(async ([files, data]) => {
  const dt = new DataTransfer();
  for (const f of files) dt.items.add(new File([f.url ? await (await fetch(f.url)).arrayBuffer() : f.text ?? ''], f.name, { type: f.type }));
  for (const [type, value] of Object.entries(data)) dt.setData(type, value);
  return dt;
}, [files, data]);
const fire = (page, sel, type, dt) => page.evaluate(([sel, type, dt]) => {
  const init = { bubbles: true, cancelable: true, clientX: 60, clientY: 60 };
  const ev = type === 'paste' ? new ClipboardEvent('paste', { ...init, clipboardData: dt }) : new DragEvent(type, { ...init, dataTransfer: dt });
  document.querySelector(sel).dispatchEvent(ev);
  return ev.defaultPrevented;
}, [sel, type, dt]);
/**
 * 상자 판에 그려진 것. 색은 종이색과 잉크색, 그 둘이 섞인 경계뿐이어야 한다(other 0).
 * lines: 세로로 길게 이어진 잉크 선(상자의 왼쪽·오른쪽 변)의 자리를 창 너비에 대한 비율로.
 */
const boxInk = (page) => page.evaluate(() => {
  const c = document.querySelector('.window-boxes');
  const out = { hidden: c.hidden, w: c.width, h: c.height, paper: 0, ink: 0, mix: 0, other: 0, lines: [], fits: false };
  if (c.hidden || !c.width) return out;
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  const cols = new Uint32Array(c.width);
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    if (d[i + 3] < 255) { out.mix++; continue; } // 반투명한 가장자리는 색을 되돌려 읽을 때 어긋나므로 세기만 한다
    if (d[i + 3] === 255 && d[i] === 242 && d[i + 1] === 244 && d[i + 2] === 241) out.paper++;
    else if (d[i + 3] === 255 && d[i] === 22 && d[i + 1] === 38 && d[i + 2] === 74) { out.ink++; cols[(i / 4) % c.width]++; } else {
      const t = (242 - d[i]) / 220; // 종이색과 잉크색을 잇는 선 위의 색인가(글자와 선의 가장자리)
      if (t >= -0.03 && t <= 1.03 && Math.abs(244 - 206 * t - d[i + 1]) <= 4 && Math.abs(241 - 167 * t - d[i + 2]) <= 4) out.mix++; else out.other++;
    }
  }
  let run = null;
  for (let x = 0; x <= c.width; x++) {
    const on = x < c.width && cols[x] > c.height * 0.22;
    if (on && run === null) run = x;
    if (!on && run !== null) { out.lines.push(Number((((run + x - 1) / 2) / c.width).toFixed(3))); run = null; }
  }
  const a = c.getBoundingClientRect(); const w = document.querySelector('.window');
  out.fits = Math.abs(a.width - w.clientWidth) < 1 && Math.abs(a.height - w.clientHeight) < 1 && getComputedStyle(c).pointerEvents === 'none';
  return out;
});
/** 마지막으로 그린 이름표들: 글과 잉크 바탕의 자리(px), 그 바탕 안의 종이색 점(글자) 수. 먼저 clearDraw 로 비우고 새로 그리기를 기다린 뒤 부른다. */
const clearDraw = (page) => page.evaluate(() => { window.__draw.texts.length = 0; window.__draw.rects.length = 0; });
const labels = (page) => page.evaluate(() => {
  const c = document.querySelector('.window-boxes');
  const n = new Set(window.__draw.texts.map((t) => t.t)).size || 0;
  const texts = window.__draw.texts.slice(-n); // 가장 최근 한 번의 그리기
  const inks = window.__draw.rects.filter((r) => r.style === '#16264a').slice(-n);
  const u = c.width / c.clientWidth;
  const g = c.getContext('2d');
  return texts.map((t, i) => {
    const r = inks[i];
    const d = g.getImageData(Math.round(r.x * u) + 2, Math.round(r.y * u) + 2, Math.max(1, Math.round(r.w * u) - 4), Math.max(1, Math.round(r.h * u) - 4)).data;
    let paper = 0;
    for (let k = 0; k < d.length; k += 4) if (d[k] === 242 && d[k + 1] === 244 && d[k + 2] === 241) paper++;
    return { t: t.t, x: r.x, y: r.y, w: r.w, h: r.h, paper, style: t.style, W: c.clientWidth, H: c.clientHeight };
  });
});
const apart = (list) => list.every((a, i) => list.every((b, j) => i >= j || a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y));
const inside = (list) => list.every((r) => r.x >= 0 && r.y >= 0 && r.x + r.w <= r.W && r.y + r.h <= r.H);
/**
 * 탐지 모듈을 시험용으로 바꿔 끼운다(화면만 볼 때). window.__fake = { dets, slow, fail, wait } 가 답을 정한다.
 * 진짜 모델로는 만들기 어려운 장면(긴 이름 8개, 붙어 있는 상자, 탐지 실패, 느린 기기)을 본다.
 */
const fakeDetect = (state) => async (page) => {
  await page.addInitScript((st) => { window.__fake = st; }, state);
  await page.route('**/js/detect.js', (route) => route.fulfill({ contentType: 'text/javascript', body: `
    export const NAMES_EN = []; export const pick = () => [];
    export async function loadDetector(url, { onProgress = () => {} } = {}) {
      onProgress(1);
      const s = window.__fake;
      return { backend: 'fake', slow: Boolean(s.slow), warmMs: 1, count: 80, dispose() {},
        async detect(source, { flip = false } = {}) {
          if (s.fail) throw new Error('fake');
          if (s.wait) await new Promise((r) => setTimeout(r, s.wait));
          return s.dets.map((d) => ({ ...d, box: flip ? { ...d.box, x: 1 - d.box.x - d.box.w } : d.box }));
        } };
    }` }));
};
const LONG8 = ['정지 표지판', '주차 요금기', '야구 글러브', '테니스 라켓', '스케이트보드', '헤어드라이어', '전자레인지', '여행 가방']
  .map((name, i) => ({ id: i + 1, name, score: 0.95 - i * 0.05, box: { x: 0.04 + (i % 4) * 0.24, y: 0.12 + Math.floor(i / 4) * 0.45, w: 0.2, h: 0.3 } }));
const SLOW_TEXT = '이 기기에서는 찾는 데 시간이 걸립니다. 천천히 움직여 주세요.';
/** 쪽 안에서 한 색 그림을 만들어 붙여 넣는다(아주 길쭉한 사진 시험용). */
const pasteDrawn = (page, w, h) => page.evaluate(async ([w, h]) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); g.fillStyle = '#808080'; g.fillRect(0, 0, w, h);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const dt = new DataTransfer(); dt.items.add(new File([blob], 'long.png', { type: 'image/png' }));
  document.body.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
}, [w, h]);

// 그림(things.png, 640×480)에서 시계는 x 70~310, 정지 표지판은 x 398~582 에 있다.
const SEEN = [0.109, 0.484, 0.622, 0.909];
const MIRRORED = SEEN.map((v) => 1 - v).reverse();
const near = (got, want, tol = 0.05) => got.length === want.length && got.every((v, i) => Math.abs(v - want[i]) <= tol);
const fakeCamera = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${join(FIX, 'things.mjpeg')}`];
const THINGS = { url: '/test/fixtures/things.png', name: 'things.png', type: 'image/png' };
const APPLE = { url: '/test/fixtures/apple.png', name: 'apple.png', type: 'image/png' };
const IDLE_TEXT = '카메라를 켜거나 사진을 고르면 찾은 것이 여기에 나옵니다.';
const NONE_TEXT = '아는 물건이 안 보입니다';

// =====================================================================
const browser = await chromium.launch({ args: fakeCamera });

await group('맛보기: 로딩, 카메라, 상자와 이름, 끄기', async () => {
  const { ctx, page, errors, outside, requests } = await open(browser, 'taste.html');
  await page.waitForSelector('.taste');
  check('열자마자 불러오는 중이라고 알린다', await text(page, '.panel-msg') === '기계를 불러오고 있습니다' || await page.locator('.taste').getAttribute('data-state') === 'idle');
  await idle(page);
  const bar = await page.evaluate(() => window.__bar);
  check('진행 표시가 뒤로 가지 않고 100까지 간다', bar.length >= 3 && bar.every((v, i) => i === 0 || v >= bar[i - 1]) && bar.at(-1) === 100, bar.join(','));
  const coco = requests.filter((u) => u.includes('/lib/coco-ssd/')).map((u) => u.split('/').pop()).sort();
  check('탐지 모델 파일 4개를 한 번씩만 받는다', coco.join(',') === 'group1-shard1of3.bin,group1-shard2of3.bin,group1-shard3of3.bin,model.json', coco.join(','));
  check('우리 서버 밖으로 가는 요청이 없다', outside.length === 0, outside.join(' '));
  check('누르기 전에는 카메라를 켜지 않는다', await page.evaluate(() => window.__gum.calls) === 0);
  check('대기 화면의 단추는 카메라 켜기와 사진 고르기', await acts(page, '.window-panel') === '카메라 켜기|사진 고르기', await acts(page, '.window-panel'));
  check('대기 중 안내', await text(page, '.now-line') === IDLE_TEXT, await text(page, '.now-line'));
  check('제목과 설명', await text(page, 'h1') === '맛보기: 남이 가르친 기계' && (await text(page, '.lead')).includes('미리 가르쳐 둔 기계'));
  check('얼굴 안내 한 줄', await text(page, '.care') === '카메라 화면은 이 기기 밖으로 나가지 않습니다. 친구 얼굴이 찍히지 않게 물건을 비춰 주세요.');
  check('정직한 한 줄', await text(page, '.honest') === "이 기계는 80가지 이름만 압니다. 모르는 물건은 아무것도 안 뜨거나 아는 이름 중 하나로 잘못 부릅니다(귤도 '오렌지', 모니터도 '텔레비전').");
  const list = await page.locator('.known-group li').allTextContents();
  check('아는 것 목록은 80가지이고 겹치지 않는다', list.length === 80 && new Set(list).size === 80, list.length);
  check('목록 이름: 유리잔과 탁자로 적고 사람은 그대로', list.includes('유리잔') && list.includes('탁자') && list.includes('사람') && !list.includes('와인잔') && !list.includes('식탁'));
  check('넓은 화면에서는 목록이 펼쳐져 있다', await page.locator('.known').evaluate((d) => d.open));
  const base = await tensors(page);

  await page.focus('[data-act="camera-on"]');
  await page.keyboard.press('Enter');
  await found(page, 'camera', 2);
  const asked = await page.evaluate(() => window.__gum.asked[0]);
  check('뒷카메라를 먼저 청하고 소리는 청하지 않는다', asked.audio === false && asked.video?.facingMode?.ideal === 'environment', JSON.stringify(asked));
  check('켠 뒤 단추는 카메라 끄기와 사진 고르기', (await acts(page)).startsWith('카메라 끄기') && (await acts(page)).endsWith('사진 고르기'), await acts(page));
  check('키보드로 켜면 초점이 카메라 끄기로 간다', await page.evaluate(() => document.activeElement?.dataset.act) === 'camera-off');
  const line = await text(page, '.now-line');
  check("'지금 찾은 것' 줄에 시계와 정지 표지판", line.split(', ').sort().join(',') === '시계,정지 표지판', line);
  check('목록에서 지금 찾은 둘만 표시된다', (await nowOn(page)).split('|').sort().join(',') === '시계,정지 표지판', await nowOn(page));
  const ink = await boxInk(page);
  check('상자 판이 창을 꼭 덮고 누르기를 가로채지 않는다', ink.fits && !ink.hidden);
  check('상자와 이름표는 종이색과 잉크색뿐이다', ink.ink > 500 && ink.paper > 500 && ink.other === 0, JSON.stringify({ ...ink, lines: undefined }));
  await clearDraw(page);
  await page.waitForFunction(() => window.__draw.texts.length >= 2, null, { timeout: 30000 });
  const tags = await labels(page);
  check('이름표에 "이름 점수%" 글을 종이색으로 실제로 그린다', tags.length === 2 && tags.map((t) => t.t.replace(/ \d+%$/, '')).sort().join(',') === '시계,정지 표지판' && tags.every((t) => /^.+ \d{2,3}%$/.test(t.t) && t.style === '#f2f4f1' && t.paper > 30), JSON.stringify(tags));
  check('이름표는 창 안에 있고 서로 겹치지 않는다', inside(tags) && apart(tags), JSON.stringify(tags));
  const mirrored = await page.locator('.window').evaluate((w) => w.classList.contains('is-mirror'));
  check('앞카메라(가짜 장치)는 화면을 뒤집고 상자도 뒤집힌 자리에 놓인다', mirrored && near(ink.lines, MIRRORED), `${mirrored} ${ink.lines}`);
  const ratio = await page.locator('.window').evaluate((w) => w.clientWidth / w.clientHeight);
  check('창은 카메라 그림의 가로세로 비율을 따른다(자르지 않는다)', Math.abs(ratio - 4 / 3) < 0.02, ratio.toFixed(3));
  const during = await tensors(page);
  check('도는 동안 텐서가 쌓이지 않는다', during.hi - base.lo <= 4, `${base.lo} → ${during.lo}~${during.hi}`);

  // 탭을 가리면 멈추고, 돌아오면 다시 돈다
  await countFrames(page);
  await setHidden(page, true);
  await page.waitForTimeout(900);
  const f1 = await countFrames(page);
  await page.waitForTimeout(1600);
  const f2 = await countFrames(page);
  check('탭을 가리면 탐지를 멈춘다', f2 === f1, `${f1} → ${f2}`);
  check('가려도 상자와 이름은 그대로 둔다', (await boxInk(page)).ink > 500 && await text(page, '.now-line') === line);
  await setHidden(page, false);
  await page.waitForFunction((n) => window.__frames.n > n, f2, { timeout: 30000 });
  check('탭으로 돌아오면 다시 찾는다', true);

  await page.click('[data-act="camera-off"]');
  await page.waitForSelector('.taste[data-state="idle"]');
  check('끄면 카메라 스트림이 모두 멈춘다', await liveTracks(page) === 0);
  check('끄면 영상 연결을 놓는다', await page.evaluate(() => document.querySelector('.window-video').srcObject === null));
  const cleared = await boxInk(page);
  check('끄면 상자를 지운다', cleared.hidden && cleared.w === 0);
  check('끄면 줄과 목록 표시가 처음으로 돌아간다', await text(page, '.now-line') === IDLE_TEXT && await nowOn(page) === '');
  await page.waitForTimeout(1500); // 돌던 탐지 하나가 끝날 때까지
  const after = await tensors(page);
  check('끈 뒤 텐서 수가 켜기 전과 같다', after.lo === base.lo && after.hi === base.lo, `${base.lo} → ${after.lo}~${after.hi}`);
  const gumBefore = await page.evaluate(() => window.__gum.calls);
  await page.waitForTimeout(600);
  check('끈 뒤에는 카메라를 다시 켜지 않는다', await page.evaluate(() => window.__gum.calls) === gumBefore && gumBefore === 1);
  check('콘솔 오류가 없다', errors.length === 0, errors.join(' | '));
  await ctx.close();
});

await group('맛보기: 뒷카메라는 뒤집지 않는다', async () => {
  const { ctx, page, errors } = await open(browser, 'taste.html', { setup: (page) => page.addInitScript(() => {
    const real = MediaStreamTrack.prototype.getSettings;
    MediaStreamTrack.prototype.getSettings = function getSettings() { return { ...real.call(this), facingMode: 'environment' }; };
  }) });
  await idle(page);
  await page.click('[data-act="camera-on"]');
  await found(page, 'camera', 2);
  const ink = await boxInk(page);
  const mirrored = await page.locator('.window').evaluate((w) => w.classList.contains('is-mirror'));
  check('뒷카메라는 화면을 뒤집지 않고 상자도 본 자리에 놓인다', !mirrored && near(ink.lines, SEEN), `${mirrored} ${ink.lines}`);
  check('영상에 뒤집기가 걸려 있지 않다', await page.locator('.window-video').evaluate((v) => getComputedStyle(v).transform) === 'none');
  // 쪽을 떠나면 카메라를 놓는다
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  check('쪽을 떠나면 카메라를 끈다', await liveTracks(page) === 0);
  check('콘솔 오류가 없다', errors.length === 0, errors.join(' | '));
  await ctx.close();
});

await group('맛보기: 사진 고르기, 끌어다 놓기, 붙여 넣기', async () => {
  const { ctx, page, errors, outside } = await open(browser, 'taste.html');
  await idle(page);
  const base = await tensors(page);
  await page.click('[data-act="camera-on"]');
  await found(page, 'camera', 2);

  await page.setInputFiles('.taste input[type=file]', join(FIX, 'gray-paper.png'));
  await found(page, 'photo', 0);
  check('아는 물건이 없으면 그렇다고 적는다', await text(page, '.now-line') === NONE_TEXT, await text(page, '.now-line'));
  check('아는 물건이 없으면 목록 표시도 없다', await nowOn(page) === '');
  check('사진을 넣으면 카메라를 끈다', await liveTracks(page) === 0);
  check('사진일 때 단추', await acts(page) === '카메라 켜기|사진 고르기|사진 닫기', await acts(page));
  const none = await boxInk(page);
  check('아는 물건이 없으면 상자를 그리지 않는다', none.ink === 0 && none.paper === 0);
  const sq = await page.locator('.window').evaluate((w) => w.clientWidth / w.clientHeight);
  check('창이 사진의 비율(정사각형)을 따른다', Math.abs(sq - 1) < 0.02, sq.toFixed(3));

  await page.setInputFiles('.taste input[type=file]', join(FIX, 'things.png'));
  await found(page, 'photo', 2);
  const ink = await boxInk(page);
  check('사진에서도 상자와 이름을 붙인다(뒤집지 않는다)', near(ink.lines, SEEN) && ink.other === 0 && !(await page.locator('.window').evaluate((w) => w.classList.contains('is-mirror'))), ink.lines);
  check('사진에서 찾은 것을 목록에 표시한다', (await nowOn(page)).split('|').sort().join(',') === '시계,정지 표지판', await nowOn(page));
  check('사진의 blob 주소를 남기지 않는다', await page.evaluate(() => window.__blobs.size) === 0);

  // 끌어다 놓기: 직접 그린 사과를 이 기계는 다른 이름으로 부른다(정직한 한 줄이 말하는 그대로)
  let dt = await transfer(page, [APPLE]);
  check('끌고 오면 브라우저가 파일을 열지 않게 막는다', await fire(page, '.window', 'dragover', dt));
  check('끌고 오는 동안 놓을 곳을 알린다', await page.locator('.window-drop').isVisible());
  await fire(page, '.window', 'drop', dt);
  await page.waitForFunction(() => /꽃병/.test(document.querySelector('.now-line').textContent), null, { timeout: 60000 });
  check("끌어다 놓은 그림도 살핀다: 그린 사과를 아는 이름 '꽃병'으로 잘못 부른다", await text(page, '.now-line') === '꽃병' && await nowOn(page) === '꽃병', await text(page, '.now-line'));

  dt = await transfer(page, [THINGS]);
  await fire(page, 'body', 'paste', dt);
  await found(page, 'photo', 2);
  check('붙여 넣은 그림도 살핀다', (await text(page, '.now-line')).includes('시계'));

  dt = await transfer(page, [{ text: '글', name: 'memo.txt', type: 'text/plain' }]);
  await fire(page, '.window', 'drop', dt);
  await page.waitForSelector('.taste .alert:not([hidden])');
  check('사진이 아닌 파일은 까닭을 알린다', await text(page, '.alert-title') === '사진으로 읽을 수 없는 파일입니다');
  check('잘못된 파일을 넣어도 보던 사진은 그대로다', await page.locator('.taste').getAttribute('data-state') === 'photo' && (await text(page, '.now-line')).includes('시계'));
  dt = await transfer(page, [{ url: '/test/fixtures/orange-blink.webm', name: 'a.webm', type: 'video/webm' }]);
  await fire(page, '.window', 'drop', dt);
  await page.waitForFunction(() => document.querySelector('.alert-title')?.textContent === '맛보기에는 사진만 넣을 수 있습니다');
  check('영상은 넣을 수 없다고 알린다', true);
  dt = await transfer(page, [], { 'text/uri-list': 'https://example.com/a.png', 'text/html': '<img src="https://example.com/a.png">' });
  await fire(page, '.window', 'drop', dt);
  check('웹 그림을 끌어 오면 내려받아 넣으라고 알리고 그 주소로 요청하지 않는다', (await text(page, '.tell')).includes('내려받은 뒤') && outside.length === 0, outside.join(' '));
  dt = await transfer(page, [THINGS]);
  check('기계 밖에 떨어뜨려도 브라우저가 파일을 열지 않는다', await fire(page, '.foot', 'drop', dt) && await page.url() === `${URL0}taste.html`);

  await page.click('[data-act="close"]');
  await page.waitForSelector('.taste[data-state="idle"]');
  check('사진을 닫으면 사진을 남기지 않는다', await page.evaluate(() => document.querySelector('.window-photo').width) === 0 && await text(page, '.now-line') === IDLE_TEXT);
  const after = await tensors(page);
  check('사진을 여러 장 본 뒤에도 텐서 수가 같다', after.lo === base.lo && after.hi === base.lo, `${base.lo} → ${after.lo}~${after.hi}`);
  check('콘솔 오류가 없다', errors.length === 0, errors.join(' | '));
  await ctx.close();
});

await group('맛보기: 카메라와 불러오기가 안 될 때', async () => {
  let a = await open(browser, 'taste.html', { setup: (page) => page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('시험', 'NotAllowedError'));
  }) });
  await idle(a.page);
  await a.page.click('[data-act="camera-on"]');
  await a.page.waitForSelector('.taste .alert:not([hidden])');
  check('카메라를 허락받지 못하면 까닭과 다음 할 일을 알린다', await text(a.page, '.alert-title') === '카메라를 허락받지 못했습니다' && (await text(a.page, '.alert-body')).includes('사진 고르기'));
  check('카메라가 안 돼도 대기 화면에 머문다', await a.page.locator('.taste').getAttribute('data-state') === 'idle');
  await a.page.setInputFiles('.taste input[type=file]', join(FIX, 'things.png'));
  await found(a.page, 'photo', 2);
  check('카메라가 안 돼도 사진은 살필 수 있고 알림은 걷힌다', await a.page.locator('.taste .alert').isHidden());
  await a.ctx.close();

  let fail = true;
  a = await open(browser, 'taste.html', { setup: (page) => page.route('**/lib/coco-ssd/group1-shard2of3.bin', (route) => (fail ? route.abort() : route.continue())) });
  await a.page.waitForSelector('.taste[data-state="error"]', { timeout: LONG });
  check('모델 조각을 못 받으면 멈췄다고 알린다', await text(a.page, '.alert-title') === '기계를 받아 오지 못했습니다' && await acts(a.page, '.window-panel') === '다시 시도', await text(a.page, '.alert-title'));
  check('불러오지 못했을 때 텐서를 남기지 않는다', await a.page.evaluate(() => tf.memory().numTensors) === 0);
  fail = false;
  await a.page.click('[data-act="retry"]');
  await idle(a.page);
  check('다시 시도하면 불러온다', await a.page.locator('.taste .alert').isHidden() && await acts(a.page, '.window-panel') === '카메라 켜기|사진 고르기');
  await a.ctx.close();
});

await group('맛보기: 들머리와 실행기는 탐지 모델을 받지 않는다, 오가는 길', async () => {
  const a = await open(browser, 'index.html');
  await a.page.waitForSelector('.machine[data-state="idle"]', { timeout: 60000 });
  await a.page.waitForTimeout(500);
  check('들머리는 탐지 모델과 맛보기 코드를 요청하지 않는다', a.requests.filter(isCoco).length === 0, a.requests.filter(isCoco).join(' '));
  const link = a.page.locator('a[href="taste.html"]');
  check('들머리에 맛보기로 가는 길이 하나 있다', await link.count() === 1 && (await link.textContent()).includes('맛보기'));
  check('맛보기 길은 예시 기계보다 뒤, 내 모델 넣어 보기 구역 안에 있다', await a.page.evaluate(() => {
    const l = document.querySelector('a[href="taste.html"]');
    return Boolean(document.querySelector('#machine').compareDocumentPosition(l) & Node.DOCUMENT_POSITION_FOLLOWING) && Boolean(l.closest('section')?.querySelector('#entry-title'));
  }));
  const box = await link.boundingBox();
  check('맛보기 길의 누르는 자리는 44px 이상', box.height >= 44, box.height);
  const indexFoot = await a.page.locator('footer.foot').innerHTML();
  const indexCsp = await a.page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  await link.click();
  await a.page.waitForSelector('.taste');
  check('길을 누르면 맛보기가 열린다', a.page.url() === `${URL0}taste.html`);
  check('맛보기의 푸터는 들머리와 같다', await a.page.locator('footer.foot').innerHTML() === indexFoot && !/SUITE|TensorFlow/.test(indexFoot));
  check('맛보기의 보안 정책(CSP)은 들머리와 같다', await a.page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content') === indexCsp);
  const og = await a.page.evaluate(() => Object.fromEntries([...document.querySelectorAll('meta[property^="og:"]')].map((m) => [m.getAttribute('property'), m.content])));
  check('맛보기의 OG 태그', og['og:title']?.includes('맛보기') && og['og:url'] === 'https://model-assembly-shop.vercel.app/taste.html' && og['og:image'] === 'https://model-assembly-shop.vercel.app/icons/og.png' && Boolean(og['og:description']), JSON.stringify(og));
  check('넘김 구역의 물음', await text(a.page, '.handoff h2') === '우리 반 실내화, 급식판, 화단의 꽃은 이 목록에 없습니다. 누가 가르쳐야 할까요?');
  const go = a.page.locator('.handoff a.btn');
  check('넘김 단추는 동작 이름이다', await go.textContent() === '내 모델 넣어 보기로 가기');
  await go.click();
  await a.page.waitForURL(`${URL0}index.html#entry-title`);
  await a.page.waitForFunction(() => { const r = document.querySelector('#entry-title').getBoundingClientRect(); return r.top >= 0 && r.top < window.innerHeight; });
  check('넘김 단추를 누르면 들머리의 내 모델 넣어 보기 구역이 보인다', true);
  check('들머리와 맛보기를 오가도 콘솔 오류가 없다', a.errors.length === 0, a.errors.join(' | '));
  await a.ctx.close();

  const b = await open(browser, 'run.html');
  await b.page.waitForSelector('.machine[data-state="idle"]', { timeout: 60000 });
  await b.page.click('[data-act="camera-on"]');
  await b.page.waitForSelector('.machine[data-state="camera"]', { timeout: 60000 });
  await b.page.waitForTimeout(800);
  check('실행기는 카메라를 켜도 탐지 모델과 맛보기 코드를 요청하지 않는다', b.requests.filter(isCoco).length === 0, b.requests.filter(isCoco).join(' '));
  check('실행기에는 맛보기로 가는 길이 없다', await b.page.locator('a[href*="taste"]').count() === 0);
  await b.ctx.close();
});

await group('맛보기: 기준 화면 5개(넘침, 첫 화면, 누르는 자리)', async () => {
  for (const [w, h] of SCREENS) {
    const narrow = w < 700;
    const { ctx, page, errors } = await open(browser, 'taste.html', { ctxOptions: { viewport: { width: w, height: h }, hasTouch: narrow, isMobile: narrow } });
    await idle(page);
    const tag = `${w}×${h}`;
    check(`${tag} 대기: 가로 넘침이 없다`, await overflow(page) <= 0, await overflow(page));
    check(`${tag} 목록은 ${narrow ? '접혀' : '펼쳐져'} 있다`, await page.locator('.known').evaluate((d) => d.open) === !narrow);
    await page.click('[data-act="camera-on"]');
    await found(page, 'camera', 2);
    await page.waitForTimeout(250);
    const first = await page.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      return { y: window.scrollY, winTop: r('.window').top, winW: r('.window').width, winH: r('.window').height, now: r('.now').bottom, line: r('.now-line').bottom, ctl: r('.controls').bottom };
    });
    check(`${tag} 첫 화면: 카메라를 켠 직후 창과 '지금 찾은 것' 줄이 스크롤 없이 보인다`, first.y === 0 && first.winTop >= 0 && first.now <= h && first.line <= h, JSON.stringify(first));
    check(`${tag} 창이 너무 작지 않다`, first.winH >= 150 && first.winW >= 200, `${first.winW}×${first.winH}`);
    const ink = await boxInk(page);
    check(`${tag} 상자가 창 안에 그려진다`, ink.fits && ink.lines.length === 4 && ink.other === 0, JSON.stringify(ink.lines));
    if (narrow) {
      await page.click('.known > summary');
      check(`${tag} 목록을 펴면 80가지가 보이고 찾은 것이 표시된다`, await page.locator('.known-group li').first().isVisible() && (await nowOn(page)).split('|').length === 2);
    }
    check(`${tag} 카메라: 가로 넘침이 없다`, await overflow(page) <= 0, await overflow(page));
    const small = await page.evaluate(() => [...document.querySelectorAll('.taste button:not([hidden]), .known > summary, .handoff a.btn')]
      .filter((e) => e.offsetParent !== null).map((e) => [e.textContent.trim().slice(0, 12), Math.round(e.getBoundingClientRect().height), Math.round(e.getBoundingClientRect().width)]).filter((e) => e[1] < 44 || e[2] < 44));
    check(`${tag} 누르는 자리는 모두 44px 이상`, small.length === 0, JSON.stringify(small));
    const clipped = await page.evaluate(() => [...document.querySelectorAll('.known-group li, .now-line, .handoff h2, .honest, .care')].filter((e) => e.offsetParent !== null && e.scrollWidth > e.clientWidth + 1).length);
    check(`${tag} 글이 잘리지 않는다`, clipped === 0, clipped);
    await page.setInputFiles('.taste input[type=file]', join(FIX, 'gray-paper.png'));
    await found(page, 'photo', 0);
    check(`${tag} 사진: 가로 넘침이 없다`, await overflow(page) <= 0, await overflow(page));
    check(`${tag} 콘솔 오류가 없다`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
});

await group('맛보기 다듬기: 긴 이름 8개와 느림 안내가 함께여도 첫 화면', async () => {
  for (const [w, h] of SCREENS) {
    const narrow = w < 700;
    const { ctx, page, errors } = await open(browser, 'taste.html', { ctxOptions: { viewport: { width: w, height: h }, hasTouch: narrow, isMobile: narrow }, setup: fakeDetect({ dets: LONG8, slow: true }) });
    await idle(page);
    const tag = `${w}×${h}`;
    check(`${tag} 대기할 때에는 느림 안내를 보이지 않는다`, await page.locator('.taste .notes').isHidden());
    await page.click('[data-act="camera-on"]');
    await found(page, 'camera', 8);
    await page.waitForTimeout(250);
    const m = await page.evaluate(() => {
      const line = document.querySelector('.now-line'); const r = (s) => document.querySelector(s).getBoundingClientRect();
      return { y: window.scrollY, text: line.textContent, all: document.querySelector('.now-all').textContent, lines: line.getBoundingClientRect().height / parseFloat(getComputedStyle(line).lineHeight),
        lineBottom: r('.now-line').bottom, now: r('.now').bottom, winTop: r('.window').top, winH: r('.window').height, note: document.querySelector('.note')?.textContent, noteShown: !document.querySelector('.notes').hidden, cut: document.querySelector('.now').dataset.cut ?? '' };
    });
    check(`${tag} 느림 안내는 카메라일 때 보인다`, m.noteShown && m.note === SLOW_TEXT);
    check(`${tag} '지금 찾은 것' 줄은 두 줄을 넘지 않는다`, m.lines <= 2.1, `${m.lines.toFixed(2)}줄 "${m.text}"`);
    const rest = Number((m.text.match(/ 외 (\d+)개$/) ?? [])[1] ?? 0);
    const shown = m.text.replace(/ 외 \d+개$/, '').split(', ');
    check(`${tag} 넘치면 앞의 이름을 적고 "외 N개"로 줄인다(이름 수 + N = 8)`, shown.length + rest === 8 && shown.every((n, i) => n === LONG8[i].name) && (rest === 0) === (m.cut === ''), m.text);
    check(`${tag} 읽어 주는 줄에는 8개가 모두 있다`, m.all === LONG8.map((d) => d.name).join(', ') && await page.locator('.now-line').getAttribute('aria-hidden') === 'true', m.all);
    check(`${tag} 목록에는 8개가 모두 표시된다`, (await nowOn(page)).split('|').length === 8);
    check(`${tag} 첫 화면: 긴 이름 8개와 느림 안내가 있어도 창과 줄이 스크롤 없이 보인다`, m.y === 0 && m.winTop >= 0 && m.now <= h && m.lineBottom <= h, JSON.stringify(m));
    await clearDraw(page);
    await page.waitForFunction(() => window.__draw.texts.length >= 8);
    const tags = await labels(page);
    check(`${tag} 이름표 8개가 창 안에 있고 서로 가리지 않는다`, tags.length === 8 && inside(tags) && apart(tags) && tags.every((t) => t.paper > 20), JSON.stringify(tags.map((t) => [t.t, Math.round(t.x), Math.round(t.y), Math.round(t.w)])));
    check(`${tag} 가로 넘침이 없다`, await overflow(page) <= 0);
    await page.setInputFiles('.taste input[type=file]', join(FIX, 'gray-paper.png'));
    await found(page, 'photo', 8);
    check(`${tag} 사진을 볼 때에는 느림 안내를 보이지 않는다`, await page.locator('.taste .notes').isHidden());
    check(`${tag} 콘솔 오류가 없다`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
});

await group('맛보기 다듬기: 붙어 있는 상자의 이름표, 아주 길쭉한 사진', async () => {
  const close = [0, 1, 2].map((i) => ({ id: 47 + i, name: ['컵', '유리잔', '그릇'][i], score: 0.9 - i * 0.1, box: { x: 0.3 + i * 0.04, y: 0.3 + i * 0.01, w: 0.3, h: 0.4 } }));
  const { ctx, page, errors } = await open(browser, 'taste.html', { ctxOptions: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, setup: fakeDetect({ dets: close }) });
  await idle(page);
  await page.setInputFiles('.taste input[type=file]', join(FIX, 'gray-paper.png'));
  await found(page, 'photo', 3);
  let tags = await labels(page);
  check('가까운 상자 셋: 이름표가 서로 글자를 가리지 않는다', tags.length === 3 && apart(tags) && inside(tags), JSON.stringify(tags.map((t) => [t.t, Math.round(t.x), Math.round(t.y), Math.round(t.w), Math.round(t.h)])));
  const top = tags.find((t) => t.t.startsWith('컵'));
  check('점수가 가장 높은 이름표는 제자리(상자 왼쪽 위 바깥)에 둔다', Math.abs(top.y + top.h - 0.3 * top.H) < 6, JSON.stringify(top));

  // 20×9000: 창이 실처럼 가늘어지거나 끝없이 길어지지 않는다
  await page.evaluate(() => { window.__fake.dets = [{ id: 85, name: '시계', score: 0.9, box: { x: 0, y: 0.4, w: 1, h: 0.2 } }]; });
  await page.click('[data-act="close"]');
  await clearDraw(page);
  await pasteDrawn(page, 20, 9000);
  await found(page, 'photo', 1);
  await page.waitForTimeout(200);
  let win = await page.evaluate(() => { const w = document.querySelector('.window'); const r = w.getBoundingClientRect(); return { w: r.width, h: r.height, boxed: w.classList.contains('is-boxed'), fit: getComputedStyle(document.querySelector('.window-photo')).objectFit, pw: document.querySelector('.window-photo').width, ph: document.querySelector('.window-photo').height }; });
  check('세로로 아주 긴 사진: 창 너비 200px 이상, 높이는 화면 안', win.w >= 200 && win.h >= 150 && win.h <= 844 && win.boxed && win.fit === 'contain', JSON.stringify(win));
  let ink = await boxInk(page);
  check('세로로 아주 긴 사진: 상자는 창 가운데의 그림 자리에 그린다', ink.lines.length >= 1 && ink.lines.every((x) => Math.abs(x - 0.5) < 0.06) && ink.other === 0, JSON.stringify(ink.lines));
  check('세로로 아주 긴 사진: 가로 넘침이 없다', await overflow(page) <= 0);

  await page.evaluate(() => { window.__fake.dets = [{ id: 85, name: '시계', score: 0.9, box: { x: 0.4, y: 0, w: 0.2, h: 1 } }]; });
  await page.click('[data-act="close"]');
  await pasteDrawn(page, 9000, 20);
  await found(page, 'photo', 1);
  await page.waitForTimeout(200);
  win = await page.evaluate(() => { const w = document.querySelector('.window'); const r = w.getBoundingClientRect(); return { w: r.width, h: r.height, boxed: w.classList.contains('is-boxed') }; });
  check('가로로 아주 긴 사진: 창 높이 150px 이상, 너비는 화면 안', win.h >= 150 && win.w <= 390 && win.boxed, JSON.stringify(win));
  tags = await labels(page);
  check('가로로 아주 긴 사진: 이름표가 창 안에 있다', tags.length >= 1 && inside(tags.slice(-1)), JSON.stringify(tags.slice(-1)));
  await page.click('[data-act="close"]');
  await page.setInputFiles('.taste input[type=file]', join(FIX, 'gray-paper.png'));
  await found(page, 'photo', 1);
  win = await page.evaluate(() => { const w = document.querySelector('.window'); const r = w.getBoundingClientRect(); return { ratio: r.width / r.height, boxed: w.classList.contains('is-boxed') }; });
  check('보통 사진으로 돌아오면 창이 다시 그림 비율을 따른다', !win.boxed && Math.abs(win.ratio - 1) < 0.02, JSON.stringify(win));
  check('콘솔 오류가 없다', errors.length === 0, errors.join(' | '));
  await ctx.close();
});

await group('맛보기 다듬기: 탐지 실패 안내, 늦게 온 카메라', async () => {
  let a = await open(browser, 'taste.html', { setup: fakeDetect({ dets: [], fail: true }) });
  await idle(a.page);
  await a.page.click('[data-act="camera-on"]');
  await a.page.waitForSelector('.taste .alert:not([hidden])');
  check('카메라는 켜졌는데 찾다가 실패하면 카메라 탓으로 말하지 않는다', await text(a.page, '.alert-title') === '물건을 찾는 중에 문제가 생겼습니다' && (await text(a.page, '.alert-body')).includes('새로 고친'), await text(a.page, '.alert-title'));
  check('찾다가 실패하면 카메라를 끄고 대기로 돌아간다', await liveTracks(a.page) === 0 && await a.page.locator('.taste').getAttribute('data-state') === 'idle');
  await a.ctx.close();

  // 허락을 기다리는 동안(getUserMedia 가 아직 답하지 않음) 쪽을 떠나거나 탭이 가려진 경우
  const slowGum = (page) => page.addInitScript(() => {
    const md = navigator.mediaDevices; const real = md.getUserMedia.bind(md);
    md.getUserMedia = async (c) => { await new Promise((r) => { window.__allow = r; }); return real(c); };
  });
  for (const [how, leave] of [['쪽을 떠나면', (page) => page.evaluate(() => window.dispatchEvent(new Event('pagehide')))], ['탭이 가려지면', (page) => setHidden(page, true)]]) {
    a = await open(browser, 'taste.html', { setup: async (page) => { await slowGum(page); await fakeDetect({ dets: LONG8.slice(0, 1) })(page); } });
    await idle(a.page);
    await a.page.click('[data-act="camera-on"]');
    await a.page.waitForFunction(() => typeof window.__allow === 'function');
    await leave(a.page);
    await a.page.evaluate(() => window.__allow());
    await a.page.waitForFunction(() => window.__gum.streams.length === 1);
    await a.page.waitForTimeout(400);
    check(`허락을 기다리는 동안 ${how} 늦게 온 카메라를 멈춘다`, await liveTracks(a.page) === 0, await liveTracks(a.page));
    check(`허락을 기다리는 동안 ${how} 카메라 화면으로 넘어가지 않는다`, await a.page.locator('.taste').getAttribute('data-state') === 'idle' && await a.page.evaluate(() => document.querySelector('.window-video').srcObject === null));
    if (how === '탭이 가려지면') {
      await setHidden(a.page, false);
      await a.page.waitForTimeout(300);
      check('탭으로 돌아와도 스스로 켜지 않고, 다시 누르면 켜진다', await liveTracks(a.page) === 0);
      await a.page.click('[data-act="camera-on"]');
      await a.page.waitForFunction(() => typeof window.__allow === 'function');
      await a.page.evaluate(() => window.__allow());
      await found(a.page, 'camera', 1);
      check('다시 누르면 카메라가 켜진다', await liveTracks(a.page) === 1);
    }
    check(`${how}: 콘솔 오류가 없다`, a.errors.length === 0, a.errors.join(' | '));
    await a.ctx.close();
  }
});

await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 4000))]);
await srv.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n결과: ${results.length}개 중 통과 ${results.length - failed.length}, 실패 ${failed.length}`);
for (const f of failed) console.log(`  실패: ${f.name}  ${f.detail}`);
process.exit(failed.length ? 1 : 0);
