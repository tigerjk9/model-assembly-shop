// 화면을 끝까지 눌러 보기: node test/e2e.mjs
// 정적 서버를 띄우고 크로미움으로 실행기와 들머리를 누른다. 실패가 하나라도 있으면 종료 코드 1.
// 남의 실제 티처블 머신 모델에는 기대지 않는다. 티처블 머신 주소는 가로채 sample/ 이나 시험용 모델을 내준다.
// 그림과 영상은 모두 직접 그린 것이다(tools/make_fixtures.mjs). 소리는 그때그때 만든 사인파와 잡음, 무음이다(tools/make_sounds.mjs).
import { createRequire } from 'node:module';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, startServer } from './server.mjs';
import { TM, audioModel, blockOutside, brightnessModel, fakeModel, grainModel, poseModel, routeModel, routePosenet, sampleFiles, sideModel, toneModel } from './fake-model.mjs';
import { makeSpectrograms, normalize64, scriptAnalyser } from './sound-inputs.mjs';
import { writeSounds } from '../tools/make_sounds.mjs';

const require = createRequire(process.env.NODE_TOOLS || '/opt/node-tools/');
const { chromium } = require('playwright');
const FIX = join(ROOT, 'test', 'fixtures');
const srv = await startServer();
const URL0 = srv.url;
const SAMPLE = await sampleFiles();
const fakeCamera = (file) => ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${join(FIX, file)}`];
const SCREENS = [[360, 640], [390, 844], [1024, 768], [1366, 768], [1920, 1080]]; // 기준 화면(DESIGN.md '배치')
const PICK = '사진·영상 고르기';

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail: String(detail) }); console.log(`${ok ? '  통과' : '  실패'}: ${name}${ok || detail === '' ? '' : `  [${detail}]`}`); };
const notes = [];
const ONLY = process.env.E2E_ONLY ? new RegExp(process.env.E2E_ONLY) : null; // 고치는 동안 일부 묶음만 돌릴 때: E2E_ONLY='자세' node test/e2e.mjs
const group = async (title, fn) => {
  if (ONLY && !ONLY.test(title)) return;
  console.log(`\n# ${title}`);
  try { await fn(); } catch (e) { check(`${title} (중간에 멈춤)`, false, e.message.split('\n')[0]); }
};

/** 새 쪽을 연다. 우리 서버 밖으로 가는 요청은 막고 적어 둔다. */
async function open(browser, path, { ctxOptions = {}, setup, expect404 = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'ko-KR', ...ctxOptions });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !(expect404 && m.location().url.startsWith(TM))) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`PAGE ${e.message}`));
  const outside = await blockOutside(page, URL0);
  const requests = []; // 이 쪽이 보낸 모든 요청의 주소
  page.on('request', (r) => requests.push(r.url()));
  // 카메라를 언제 몇 번 켰는지, 켠 스트림이 정말 멈췄는지, 만든 blob 주소를 모두 놓았는지 보려고 감싼다.
  await page.addInitScript(() => {
    window.__blobs = new Set();
    const make = URL.createObjectURL.bind(URL); const drop = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (o) => { const u = make(o); window.__blobs.add(u); return u; };
    URL.revokeObjectURL = (u) => { window.__blobs.delete(u); return drop(u); };
    // 모델을 불러오는 진행 표시가 지나간 값들
    window.__bar = [];
    new MutationObserver(() => { const b = document.querySelector('.bar'); if (!b) return; const v = Number(b.getAttribute('aria-valuenow')); if (window.__bar.at(-1) !== v) window.__bar.push(v); }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-valuenow'] });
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
const idle = (page) => page.waitForSelector('.machine[data-state="idle"]', { timeout: 60000 });
const text = (page, sel) => page.locator(sel).first().textContent();
const visible = (page, sel) => page.locator(sel).first().isVisible();
const pack = (page, spec, compress = true) => page.evaluate(async ([s, c]) => (await import('./js/spec.js')).encodeSpec(s, { compress: c }), [spec, compress]);
const rawLink = (spec) => `j${Buffer.from(JSON.stringify(spec), 'utf8').toString('base64url')}`; // 우리 부호화기를 거치지 않고 손으로 만든 링크
const liveTracks = (page) => page.evaluate(() => window.__gum.streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length);
const blobs = (page) => page.evaluate(() => window.__blobs.size);
const countFrames = (page) => page.evaluate(() => {
  if (!window.__frames) { window.__frames = { n: 0 }; const real = tf.tidy.bind(tf); tf.tidy = (...a) => { window.__frames.n++; return real(...a); }; }
  return window.__frames.n;
});
// 예측 한 장이 도는 동안에는 결과 텐서 하나가 잠깐 살아 있다. 그래서 0.6초 동안 여러 번 재서 가장 작은 값과 큰 값을 함께 본다.
const tensors = (page) => page.evaluate(async () => { let lo = Infinity; let hi = 0; for (let i = 0; i < 40; i++) { const n = tf.memory().numTensors; lo = Math.min(lo, n); hi = Math.max(hi, n); await new Promise((r) => setTimeout(r, 15)); } return { lo, hi }; });
const setHidden = (page, hidden) => page.evaluate((v) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); }, hidden);
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const acts = (page, where = '.controls') => page.locator(`${where} button`).allTextContents().then((t) => t.join('|'));
// M2 부터 들머리의 '내 모델 넣어 보기'는 빈 도감을 바로 열지 않고 조립 화면(make.html)으로 간다.
// 그래서 들머리에서 시작하는 시험은 조립 화면에서 아무것도 쓰지 않고 '다음'만 눌러 받은 링크로 실행기를 연다(빈 도감과 같은 뜻).
// 그렇게 받은 도감의 제목은 '내 모델 도감'이 아니라 '이름 없는 도감'이다. 조립 화면 자체는 test/e2e-make.mjs 가 본다.
const viaMake = async (page) => {
  await page.waitForURL(/make\.html/);
  await page.waitForSelector('#model-found:not([hidden])');
  await page.click('#model-found [data-go="2"]');
  await page.click('#step-2 [data-go="3"]');
  // M3 부터 조립 화면은 시험 기록 없이 링크를 내주지 않는다(시험하기와 링크 받기는 test/e2e-make.mjs 가 본다).
  // 여기서 보려는 것은 실행기이므로, 조립 화면이 보관한 내용으로 같은 설계서(설명서 없음)를 만들어 실행기를 연다.
  await page.waitForFunction(() => { try { const d = JSON.parse(localStorage.getItem('ssmo.make.v1')); return d.step === 3 && Boolean(d.model); } catch { return false; } });
  const link = await page.evaluate(async () => {
    const { loadDraft, buildSpec } = await import('./js/make-state.js');
    const { encodeSpec } = await import('./js/spec.js');
    return `run.html#s=${await encodeSpec(buildSpec(loadDraft(localStorage.getItem('ssmo.make.v1'))))}`;
  });
  await page.goto(new URL(link, page.url()).href);
};
const tmSpec = (id, over = {}) => ({ v: 1, kind: 'dogam', title: '가로챈 모델 도감', by: '시험', model: `tm:${id}`, min: 0.9, unsure: '', items: [{ label: '사과', name: '사과', text: '사과 설명' }, { label: '오렌지', name: '오렌지', text: '' }], ...over });
/** 쪽지에 차례로 나온 글을 적어 둔다(같은 글이 이어지면 한 번만). */
const watchSlips = (page) => page.evaluate(() => {
  window.__slips = [];
  window.__slipRenders = 0; // 읽어 주는 영역(aria-live)의 내용이 바뀐 횟수
  const slot = document.querySelector('.slot');
  const note = () => { const t = slot.querySelector('.slip-name, .slip-wait')?.textContent; if (t && window.__slips.at(-1) !== t) window.__slips.push(t); };
  note();
  new MutationObserver((records) => { window.__slipRenders += records.filter((r) => [...r.addedNodes].some((n) => n.classList?.contains('slip-head'))).length; note(); }).observe(slot, { childList: true, subtree: true });
});
/** 파일이나 글이 든 DataTransfer 를 쪽 안에서 만든다(끌어다 놓기와 붙여 넣기 시험용). */
const transfer = (page, files = [], data = {}) => page.evaluateHandle(async ([files, data]) => {
  const dt = new DataTransfer();
  for (const f of files) dt.items.add(new File([f.url ? await (await fetch(f.url)).arrayBuffer() : f.text ?? ''], f.name, { type: f.type }));
  for (const [type, value] of Object.entries(data)) dt.setData(type, value);
  return dt;
}, [files, data]);
const fire = (page, sel, type, dt, at = { x: 60, y: 60 }) => page.evaluate(([sel, type, dt, at]) => {
  const init = { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y };
  const ev = type === 'paste' ? new ClipboardEvent('paste', { ...init, clipboardData: dt }) : new DragEvent(type, { ...init, dataTransfer: dt });
  document.querySelector(sel).dispatchEvent(ev);
  return ev.defaultPrevented;
}, [sel, type, dt, at]);
const isPoseFile = (u) => /\/lib\/posenet\/|model-pose\.js|savedmodel\/posenet/.test(u);
const POSENET_FILES = ['model-stride16.json', 'group1-shard1of2.bin', 'group1-shard2of2.bin'];
const NOBODY = '사람이 창 안에 다 들어오게 서 주세요.';
const POSE_ITEMS = [{ label: '서기', name: '서기', text: '두 발로 곧게 선 자세입니다.' }, { label: '앉기', name: '앉기', text: '' }];
const PERSON_FILE = { url: '/test/fixtures/person.png', name: 'person.png', type: 'image/png' };
/** 뼈대 판에 그려진 것: 숨김 여부, 판 크기, 불투명한 점의 수, 그 가운데 종이색과 잉크색인 점의 수, 두 색이 섞인 경계의 점(mix)과 그 밖의 색(other), 창과 같은 자리인가. */
const bonesInk = (page) => page.evaluate(() => {
  const c = document.querySelector('.window-bones');
  const out = { hidden: c.hidden, side: c.width, solid: 0, paper: 0, ink: 0, mix: 0, other: 0, fits: false };
  if (c.hidden || !c.width) return out;
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] !== 255) continue;
    out.solid++;
    if (d[i] === 242 && d[i + 1] === 244 && d[i + 2] === 241) out.paper++;
    else if (d[i] === 22 && d[i + 1] === 38 && d[i + 2] === 74) out.ink++;
    else { // 종이색과 잉크색 사이를 잇는 선 위의 색인가(선의 가장자리가 부드럽게 섞인 점. 반올림으로 1쯤 어긋날 수 있다)
      const t = (242 - d[i]) / 220;
      if (t >= -0.02 && t <= 1.02 && Math.abs(244 - 206 * t - d[i + 1]) <= 3 && Math.abs(241 - 167 * t - d[i + 2]) <= 3) out.mix++; else out.other++;
    }
  }
  const a = c.getBoundingClientRect(); const w = document.querySelector('.window');
  out.fits = Math.abs(a.width - w.clientWidth) < 1 && Math.abs(a.height - w.clientHeight) < 1 && getComputedStyle(c).pointerEvents === 'none';
  return out;
});
const APPLE_FILE = { url: '/test/fixtures/apple.png', name: 'apple.png', type: 'image/png' };
const ORANGE_FILE = { url: '/test/fixtures/orange.png', name: 'orange.png', type: 'image/png' };
const VIDEO_FILE = { url: '/test/fixtures/apple-then-orange.webm', name: 'fruit.webm', type: 'video/webm' };

// =====================================================================
let browser = await chromium.launch({ args: fakeCamera('apple.mjpeg') });

await group('예시 서비스: 로딩, 카메라, 사진, 도감, 새로 고침, 비우기', async () => {
  const { ctx, page, errors, outside, requests } = await open(browser, 'run.html', { ctxOptions: { permissions: ['camera'] } });
  check('불러오는 동안 진행 표시가 보인다', await page.locator('.bar[role="progressbar"]').count() === 1 && (await text(page, '.panel-msg')).includes('불러오고'));
  await idle(page);
  check('이름판에 제목과 만든 사람', (await text(page, 'h1.plate-title')) === '사과와 오렌지 도감' && (await text(page, '.plate-by')).includes('닷커넥터'));
  check('문서 제목이 서비스 이름', (await page.title()).startsWith('사과와 오렌지 도감'));
  check(`창 안에 카메라 켜기와 ${PICK}`, await acts(page, '.window-panel') === `카메라 켜기|${PICK}`);
  check('파일 고르기는 사진과 영상을 받는다', await page.locator('input[type=file]').getAttribute('accept') === 'image/*,video/*');
  check('누르기 전에는 카메라를 켜지 않는다', await page.evaluate(() => window.__gum.calls) === 0);
  check('정직한 한 줄(이름표로 자동 생성)', (await text(page, '.limit')) === '이 모델은 사과, 오렌지 2가지만 배웠습니다. 다른 것을 비춰도 이 중 하나로 답합니다.');
  const privacy = await text(page, '.privacy');
  check('개인정보 한 줄: 사진과 영상, 붙여 넣은 그림도 기기 밖으로 나가지 않음, 예시에는 구글 문구 없음', privacy.includes('밖으로 보내지 않습니다') && privacy.includes('영상') && privacy.includes('붙여 넣은 그림') && !privacy.includes('구글'));
  check('도감 칸 0 / 2, 비우기 단추는 숨김', (await text(page, '.dogam-count')) === '찾은 것 0 / 2' && !(await visible(page, 'text=도감 비우기')));
  check('실행기 맨 아래에 조립소 안내와 들머리 링크', (await text(page, '.made')).includes('쓸모 조립소로 만들었습니다') && await page.locator('.made a[href="index.html"]').count() === 1);
  check('푸터 브랜딩(닷커넥터, 블로그, 소개, 질문 중심 수업과 학습과학)', await page.locator('.foot').evaluate((f) => f.textContent.includes('닷커넥터(김진관)') && f.textContent.includes('질문 중심 수업') && f.textContent.includes('학습과학') && Boolean(f.querySelector('a[href="https://tigerjk9.github.io/"]')) && Boolean(f.querySelector('a[href="https://tigerjk9.github.io/about/"]')) && f.querySelector('img').getAttribute('src') === 'icons/profile-caricature.jpg'));
  check('예시 서비스(이미지 모델)는 자세 쪽 파일을 하나도 받지 않는다(PoseNet 요청 0)', requests.length > 5 && requests.filter(isPoseFile).length === 0, requests.filter(isPoseFile).join(' '));
  check('계산 장치는 webgl 이고 느림 안내가 없다', await page.evaluate(() => tf.getBackend()) === 'webgl' && await page.locator('[data-note="slow"]').count() === 0);
  check('마우스 기기의 대기 화면에는 끌어다 놓기와 붙여 넣기 안내 한 줄이 보인다', await visible(page, '.panel-tip') && (await text(page, '.panel-tip')).includes('끌어다 놓거나'));

  // 카메라 켜기 → 사과 쪽지와 도장
  await countFrames(page);
  const base = await page.evaluate(() => tf.memory().numTensors); // 아무것도 돌지 않을 때의 텐서 수
  await page.click('[data-act="camera-on"]');
  await page.waitForSelector('.machine[data-verdict="answer"]', { timeout: 30000 });
  check('사과 영상에 사과 쪽지', (await text(page, '.slip-name')) === '사과' && (await text(page, '.slip-text')).includes('사과나무'));
  check('쪽지 머리에 사과의 색(빨강)', await page.locator('.slip').getAttribute('data-color') === 'red');
  check('도감에 사과 도장, 찾은 것 1 / 2', (await text(page, '.dogam-count')) === '찾은 것 1 / 2' && (await text(page, '.cell[data-found="true"]')).includes('찾음') && await page.locator('.cell[data-found="true"]').count() === 1);
  check('확신 눈금이 기준선을 넘고 이름과 %가 보인다', await page.locator('.gauge').getAttribute('data-over') === 'true' && (await text(page, '.gauge-name')) === '사과' && /^\d+%$/.test(await text(page, '.gauge-pct')));
  check('창에는 가운데 정사각형만(가로세로 같음, 덮어 채우기)', await page.locator('.window').evaluate((w) => { const r = w.getBoundingClientRect(); return Math.abs(r.width - r.height) < 1 && getComputedStyle(w.querySelector('video')).objectFit === 'cover'; }));
  check('뒷카메라가 아니므로 화면을 좌우로 뒤집는다', await page.locator('.window').evaluate((w) => w.classList.contains('is-mirror') && getComputedStyle(w.querySelector('video')).transform.startsWith('matrix(-1')));
  check('카메라가 하나라 카메라 바꾸기는 없다', await acts(page) === `카메라 끄기|${PICK}`);

  // 예측을 오래 돌려도 텐서가 늘지 않는다. 도는 동안에는 결과 텐서 하나가 더 있을 수 있으므로 '쉬는 값 + 1' 까지가 정상이다.
  const f0 = await countFrames(page);
  await page.waitForTimeout(10000);
  const f1 = await countFrames(page);
  const m1 = await tensors(page);
  notes.push(`10초 예측: ${f1 - f0}장(초당 ${((f1 - f0) / 10).toFixed(1)}장), 텐서 수 쉬는 값 ${base}, 도는 동안 ${m1.lo}~${m1.hi}`);
  check('10초 예측 뒤 텐서 수가 늘지 않는다(쉬는 값 + 1 이하)', m1.hi <= base + 1 && f1 - f0 > 10, `쉬는 값 ${base}, ${JSON.stringify(m1)}, ${f1 - f0}장`);
  await page.waitForTimeout(30000);
  const m2 = await tensors(page);
  notes.push(`30초 더 돌린 뒤 ${m2.lo}~${m2.hi}`);
  check('30초 더 돌려도 텐서 수가 늘지 않는다', m2.hi <= base + 1 && m2.hi <= m1.hi, `쉬는 값 ${base}, ${JSON.stringify(m1)} → ${JSON.stringify(m2)}`);

  // 탭이 가려지면 멈추고 돌아오면 잇는다
  await setHidden(page, true);
  await page.waitForTimeout(400);
  const h0 = await countFrames(page);
  await page.waitForTimeout(1200);
  const h1 = await countFrames(page);
  check('탭이 가려지면 예측을 멈춘다', h1 === h0, `${h0} → ${h1}`);
  check('가려진 동안에는 돌고 있는 예측이 없다(텐서 수가 쉬는 값)', await page.evaluate(() => tf.memory().numTensors) === base);
  await setHidden(page, false);
  await page.waitForTimeout(1500);
  check('돌아오면 예측을 잇는다', (await countFrames(page)) > h1 && await page.locator('.machine').getAttribute('data-verdict') === 'answer');

  // 탭을 아주 빠르게 여러 번 가렸다 돌아와도 예측 고리가 겹쳐 남지 않는다
  for (let i = 0; i < 12; i++) { await setHidden(page, true); await page.waitForTimeout(15); await setHidden(page, false); await page.waitForTimeout(15); }
  await page.waitForTimeout(600);
  const m3 = await tensors(page);
  const g0 = await countFrames(page);
  await page.waitForTimeout(3000);
  const rate = ((await countFrames(page)) - g0) / 3;
  check('탭을 12번 빠르게 가렸다 돌아와도 고리가 겹치지 않는다(텐서 수 쉬는 값 + 1 이하)', m3.hi <= base + 1, `쉬는 값 ${base}, ${JSON.stringify(m3)}`);
  check('그 뒤에도 예측은 이어진다', rate > 1 && await page.locator('.machine').getAttribute('data-verdict') === 'answer', `초당 ${rate.toFixed(1)}장`);

  // 모델의 생각 모두 보기
  await page.click('summary');
  check('모델의 생각 모두 보기: 답 전체의 막대', await page.locator('.all[open] .row').count() === 2 && /^\d+%$/.test(await text(page, '.row-num')));

  // 사진 고르기로 오렌지 → 2 / 2, 카메라는 실제로 멈춤
  await page.setInputFiles('input[type=file]', join(FIX, 'orange.png'));
  await page.waitForSelector('.machine[data-state="photo"][data-verdict="answer"]');
  await page.waitForFunction(() => document.querySelector('.slip-name')?.textContent === '오렌지');
  check('고른 그림으로 오렌지 쪽지', (await text(page, '.slip-text')).includes('감귤류'));
  check('도감 2 / 2', (await text(page, '.dogam-count')) === '찾은 것 2 / 2' && await page.locator('.cell[data-found="true"]').count() === 2);
  check('사진을 고르면 카메라 스트림이 멈춘다', await liveTracks(page) === 0 && await page.evaluate(() => document.querySelector('video').srcObject === null));
  check('사진을 다 읽은 뒤에는 남은 blob 주소가 없고 텐서 수도 쉬는 값이다', await blobs(page) === 0 && await page.evaluate(() => tf.memory().numTensors) === base);
  check('찾은 답 이름만 localStorage 에 남는다', await page.evaluate(() => { const keys = Object.keys(localStorage); return keys.length === 1 && keys[0].startsWith('ssmo.found.v1.') && localStorage.getItem(keys[0]) === '["사과","오렌지"]'; }));

  // 새로 고침 뒤에도 도장 유지
  await page.reload();
  await idle(page);
  check('새로 고침 뒤에도 도장 2 / 2', (await text(page, '.dogam-count')) === '찾은 것 2 / 2' && await page.locator('.cell[data-found="true"]').count() === 2);

  // 정직성: 주황색 공도 오렌지라고 확신한다, 엉뚱한 그림은 모름
  await page.setInputFiles('input[type=file]', join(FIX, 'orange-circle.png'));
  await page.waitForSelector('.machine[data-state="photo"][data-verdict="answer"]');
  check('예시 문구대로 주황색 원도 오렌지라고 확신한다', (await text(page, '.slip-name')) === '오렌지' && Number.parseInt(await text(page, '.gauge-pct'), 10) >= 90);
  await page.setInputFiles('input[type=file]', join(FIX, 'gray-paper.png'));
  await page.waitForSelector('.machine[data-verdict="unsure"]');
  check('기준선 아래면 모르겠어요 쪽지(색 없음)', (await text(page, '.slip-name')) === '모르겠어요' && (await text(page, '.slip-text')).includes('창 가운데에 크게') && await page.locator('.slip').getAttribute('data-color') === null && await page.locator('.gauge').getAttribute('data-over') === 'false');
  check('모름일 때 % 숫자가 기준선보다 작다', Number.parseInt(await text(page, '.gauge-pct'), 10) < 90);

  // 사진이나 영상으로 읽을 수 없는 파일
  const dir = await mkdtemp(join(tmpdir(), 'ssmo-'));
  await writeFile(join(dir, 'broken.png'), '사진이 아닌 글자입니다');
  await writeFile(join(dir, 'memo.txt'), '메모');
  await page.setInputFiles('input[type=file]', join(dir, 'broken.png'));
  await page.waitForSelector('.alert:not([hidden])');
  check('깨진 사진 파일: 읽을 수 없다는 안내', (await text(page, '.alert-title')) === '사진이나 영상으로 읽을 수 없는 파일입니다' && (await text(page, '.alert-body')).includes('jpg') && await blobs(page) === 0);
  const sideNow = () => page.evaluate(async () => { window.dispatchEvent(new Event('resize')); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return document.querySelector('.window').getBoundingClientRect().width; });
  const sideWithAlert = await sideNow();
  await page.setInputFiles('input[type=file]', join(FIX, 'apple.png'));
  await page.waitForFunction(() => document.querySelector('.slip-name')?.textContent === '사과');
  check('다른 사진을 고르면 안내가 사라진다', !(await visible(page, '.alert')));
  const sideWithout = await sideNow();
  check('안내가 떠 있을 때 화면 크기가 바뀌어도 창의 크기는 그대로다', sideWithAlert === sideWithout, `${sideWithAlert} / ${sideWithout}`);
  await page.setInputFiles('input[type=file]', join(dir, 'memo.txt'));
  await page.waitForSelector('.alert:not([hidden])');
  check('사진도 영상도 아닌 파일(txt): 읽을 수 없다는 안내', (await text(page, '.alert-title')).includes('읽을 수 없는'));

  // 카메라 끄기로 스트림을 실제로 멈춘다
  await page.click('.controls [data-act="camera-on"]');
  await page.waitForSelector('.machine[data-state="camera"]');
  check('카메라가 켜지면 살아 있는 트랙 1개', await liveTracks(page) === 1);
  await page.click('[data-act="camera-off"]');
  await page.waitForSelector('.machine[data-state="idle"]');
  check('카메라 끄기: 트랙이 멈추고 대기 화면으로', await liveTracks(page) === 0 && (await text(page, '.gauge-name')) === '아직 본 것이 없습니다' && await page.locator('.slip').getAttribute('data-kind') === 'idle');

  // 키보드로 켜고 끌 때 초점이 새로 나타난 단추로 간다
  await page.focus('.window-panel [data-act="camera-on"]');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.machine[data-state="camera"]');
  const afterOn = await page.evaluate(() => ({ tag: document.activeElement.tagName, t: document.activeElement.textContent }));
  check('키보드로 카메라를 켜면 초점이 카메라 끄기 단추로 간다', afterOn.tag === 'BUTTON' && afterOn.t === '카메라 끄기', JSON.stringify(afterOn));
  await page.keyboard.press('Enter');
  await page.waitForSelector('.machine[data-state="idle"]');
  const afterOff = await page.evaluate(() => ({ tag: document.activeElement.tagName, t: document.activeElement.textContent }));
  check('키보드로 카메라를 끄면 초점이 카메라 켜기 단추로 간다', afterOff.tag === 'BUTTON' && afterOff.t === '카메라 켜기' && await liveTracks(page) === 0, JSON.stringify(afterOff));

  // 도감 비우기
  await page.focus('text=도감 비우기');
  await page.keyboard.press('Enter');
  check('도감을 비운 뒤 키보드 초점이 도감 칸에 남는다', await page.evaluate(() => document.activeElement.classList.contains('dogam-count')));
  check('도감 비우기: 0 / 2, 저장도 지움', (await text(page, '.dogam-count')) === '찾은 것 0 / 2' && await page.locator('.cell[data-found="true"]').count() === 0 && await page.evaluate(() => Object.keys(localStorage).length) === 0);

  // 키보드와 터치 대상
  await page.keyboard.press('Tab');
  const focus = await page.evaluate(() => { const s = getComputedStyle(document.activeElement); return { tag: document.activeElement.tagName, w: s.outlineWidth, st: s.outlineStyle, off: s.outlineOffset }; });
  check('키보드 포커스 테두리가 보인다(3px 실선, 3px 띄움)', ['A', 'BUTTON', 'SUMMARY'].includes(focus.tag) && focus.w === '3px' && focus.st === 'solid' && focus.off === '3px', JSON.stringify(focus));
  check('우리 서버 밖으로 나간 요청 0', outside.length === 0, outside.join(' '));
  check('콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await ctx.close();
});

await group('첫 화면: 카메라를 켠 직후 창과 확신 눈금 막대, 쪽지 이름이 스크롤 없이 들어온다(기준 화면 5개, 실행기와 들머리)', async () => {
  for (const [w, h] of SCREENS) for (const path of ['run.html', 'index.html']) {
    const narrow = w < 700;
    const { ctx, page } = await open(browser, path, { ctxOptions: { viewport: { width: w, height: h }, hasTouch: narrow, isMobile: narrow, permissions: ['camera'] } });
    await idle(page);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(150);
    const before = await page.evaluate(() => { const p = document.querySelector('.window-panel'); return { side: Math.round(document.querySelector('.window').getBoundingClientRect().width), spill: p.scrollHeight - p.clientHeight }; });
    await page.click('[data-act="camera-on"]');
    await page.waitForSelector('.machine[data-verdict="answer"]', { timeout: 30000 });
    await page.waitForTimeout(250);
    const m = await page.evaluate(() => {
      const b = (s) => Math.round(document.querySelector(s).getBoundingClientRect().bottom);
      const win = document.querySelector('.window').getBoundingClientRect();
      return { ih: window.innerHeight, sy: window.scrollY, top: Math.round(win.top), side: Math.round(win.width), track: b('.gauge-track'), name: b('.slip-name'), over: document.documentElement.scrollWidth - window.innerWidth };
    });
    const where = `${w}×${h} ${path === 'run.html' ? '실행기' : '들머리'}`;
    notes.push(`${where}: 창 ${m.side}px, 눈금 막대 아래 끝 ${m.track}px, 쪽지 이름 아래 끝 ${m.name}px (화면 높이 ${m.ih}px)`);
    check(`${where}: 창 위 끝이 보이고 눈금 막대와 쪽지 이름의 아래 끝이 화면 안`, m.sy === 0 && m.top >= 0 && m.track <= m.ih && m.name <= m.ih && m.over <= 0, JSON.stringify(m));
    check(`${where}: 창은 200px 이상이고, 켜기 전과 크기가 같고, 대기 화면의 단추가 창 안에 다 들어간다`, m.side >= 200 && m.side === before.side && before.spill <= 0, JSON.stringify({ before, after: m.side }));
    await ctx.close();
  }
});

await group('영상 파일: 소리 없이 재생하며 계속 분류, 멈춤과 이어 보기, 처음부터, 닫기', async () => {
  const { ctx, page, errors, outside } = await open(browser, 'run.html', { ctxOptions: { permissions: ['camera'] } });
  await idle(page);
  await countFrames(page);
  const base = await page.evaluate(() => tf.memory().numTensors);
  // 카메라가 켜진 채로 영상을 고른다
  await page.click('[data-act="camera-on"]');
  await page.waitForSelector('.machine[data-state="camera"]');
  await page.setInputFiles('input[type=file]', join(FIX, 'apple-then-orange.webm'));
  await page.waitForSelector('.machine[data-state="video"]');
  await watchSlips(page);
  check('영상을 고르면 카메라를 끄고 연다', await liveTracks(page) === 0 && await page.evaluate(() => document.querySelector('video').srcObject === null));
  const v = await page.evaluate(() => { const el = document.querySelector('video'); return { src: el.src.slice(0, 5), muted: el.muted, loop: el.loop, controls: el.controls, mirror: document.querySelector('.window').classList.contains('is-mirror'), label: el.getAttribute('aria-label') }; });
  check('영상은 blob 주소로만 열고, 소리가 없고, 되풀이하지 않고, 뒤집지 않는다', v.src === 'blob:' && v.muted && !v.loop && !v.controls && !v.mirror && v.label.includes('영상'), JSON.stringify(v));
  check('재생 중 단추: 멈춤, 처음부터, 영상 닫기', await acts(page) === '멈춤|처음부터|영상 닫기');
  await page.waitForFunction(() => document.querySelector('.slip-name')?.textContent === '사과', null, { timeout: 15000 });
  check('영상의 앞부분(사과)에 사과 쪽지', await page.locator('.machine').getAttribute('data-verdict') === 'answer');

  // 멈춤과 이어 보기
  await page.click('[data-act="toggle"]');
  await page.waitForFunction(() => document.querySelector('video').paused);
  await page.waitForTimeout(300);
  const p0 = await countFrames(page);
  const t0 = await page.evaluate(() => document.querySelector('video').currentTime);
  await page.waitForTimeout(700);
  check('멈춤: 영상과 예측이 함께 멈추고 단추가 이어 보기로 바뀐다', await countFrames(page) === p0 && await page.evaluate(() => document.querySelector('video').currentTime) === t0 && await acts(page) === '이어 보기|처음부터|영상 닫기' && await page.evaluate(() => tf.memory().numTensors) === base);
  check('멈춘 동안에도 앞의 쪽지는 남는다', (await text(page, '.slip-name')) === '사과');
  // 탭이 가려지면 영상도 멈추고, 돌아오면 잇는다
  await page.click('[data-act="toggle"]');
  await page.waitForFunction(() => !document.querySelector('video').paused);
  await setHidden(page, true);
  await page.waitForFunction(() => document.querySelector('video').paused);
  await page.waitForTimeout(300);
  const q0 = await countFrames(page);
  await page.waitForTimeout(500);
  check('탭이 가려지면 영상과 예측이 함께 멈춘다', await countFrames(page) === q0);
  await setHidden(page, false);
  await page.waitForFunction(() => !document.querySelector('video').paused);
  check('돌아오면 보던 곳부터 잇는다', await page.evaluate(() => document.querySelector('video').currentTime) > 0);

  // 끝까지: 오렌지로 넘어가고, 모르겠어요가 끼어들지 않고, 마지막 판정을 남기고 멈춘다
  await page.waitForFunction(() => document.querySelector('video').ended, null, { timeout: 20000 });
  await page.waitForTimeout(400);
  const slips = await page.evaluate(() => window.__slips);
  check('사과에서 오렌지로 넘어갈 때 모르겠어요가 끼어들지 않는다(쪽지가 한 번만 바뀐다)', slips.join('>').endsWith('사과>오렌지') && !slips.includes('모르겠어요'), slips.join(' > '));
  const live = await page.evaluate(() => { const slot = document.querySelector('.slot'); return { renders: window.__slipRenders, live: slot.getAttribute('aria-live'), atomic: slot.getAttribute('aria-atomic'), others: document.querySelectorAll('.gauge [aria-live], .gauge[aria-live], .dogam [aria-live]').length }; });
  check('읽어 주는 영역은 쪽지가 바뀔 때 한 번씩만 바뀐다(같은 쪽지를 두 번 읽지 않는다)', live.renders === slips.length - 1 && live.live === 'polite' && live.atomic === 'true' && live.others === 0, JSON.stringify({ live, slips }));
  const e0 = await countFrames(page);
  await page.waitForTimeout(700);
  check('끝나면 마지막 장면의 판정(오렌지)을 남기고 멈춘다(다시 돌지 않음)', (await text(page, '.slip-name')) === '오렌지' && await countFrames(page) === e0 && await page.evaluate(() => { const el = document.querySelector('video'); return el.ended && el.paused; }) && await page.evaluate(() => tf.memory().numTensors) === base);
  check('끝난 뒤 단추: 처음부터, 영상 닫기', await acts(page) === '처음부터|영상 닫기');
  check('영상만으로 도감 2 / 2', (await text(page, '.dogam-count')) === '찾은 것 2 / 2');

  // 처음부터
  await page.click('[data-act="restart"]');
  await page.waitForFunction(() => !document.querySelector('video').paused && document.querySelector('.slip-name')?.textContent === '사과', null, { timeout: 15000 });
  check('처음부터: 처음으로 돌아가 다시 사과부터 살핀다', await page.evaluate(() => document.querySelector('video').currentTime) < 2.2 && await acts(page) === '멈춤|처음부터|영상 닫기');

  // 영상 닫기
  await page.focus('[data-act="close"]');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.machine[data-state="idle"]');
  await page.waitForTimeout(400);
  const c0 = await countFrames(page);
  await page.waitForTimeout(500);
  check('영상 닫기: 대기 화면으로 돌아가고 blob 주소와 예측 고리, 텐서가 남지 않는다', await blobs(page) === 0 && await countFrames(page) === c0 && await page.evaluate(() => tf.memory().numTensors) === base && await page.evaluate(() => { const el = document.querySelector('video'); return !el.hasAttribute('src') && el.hidden; }));
  check('키보드로 영상을 닫으면 초점이 카메라 켜기 단추로 간다', await page.evaluate(() => document.activeElement.textContent) === '카메라 켜기');

  // 영상 → 사진 → 카메라 → 영상으로 바꿔 가도 남는 것이 없다
  const playing = (old = '') => page.waitForFunction((old) => { const el = document.querySelector('video'); return document.querySelector('.machine').dataset.state === 'video' && el.src.startsWith('blob:') && el.src !== old && !el.paused; }, old, { timeout: 15000 });
  await page.setInputFiles('input[type=file]', join(FIX, 'apple-then-orange.webm'));
  await playing();
  await page.setInputFiles('input[type=file]', join(FIX, 'orange.png'));
  await page.waitForFunction(() => document.querySelector('.machine').dataset.state === 'photo' && document.querySelector('.slip-name')?.textContent === '오렌지');
  await page.waitForTimeout(200);
  check('영상을 보다가 사진을 넣으면 영상을 닫는다', await blobs(page) === 0 && await page.evaluate(() => !document.querySelector('video').hasAttribute('src')));
  await page.setInputFiles('input[type=file]', join(FIX, 'apple-then-orange.webm'));
  await playing();
  const first = await page.evaluate(() => document.querySelector('video').src);
  await page.setInputFiles('input[type=file]', join(FIX, 'apple-then-orange.webm'));
  await playing(first);
  check('영상을 보다가 다른 영상을 넣으면 앞의 blob 주소를 놓는다(남은 주소 1개)', await blobs(page) === 1);
  await page.evaluate(() => document.querySelector('video').pause());
  await page.waitForFunction(() => document.querySelector('video').paused);
  await page.waitForTimeout(200);
  check('단추가 아니라 브라우저가 영상을 멈춰도 단추 글이 따라간다', await acts(page) === '이어 보기|처음부터|영상 닫기');
  // 영상 화면에는 카메라 켜기 단추가 없다. 닫은 뒤 켠다.
  await page.click('[data-act="close"]');
  await page.click('[data-act="camera-on"]');
  await page.waitForSelector('.machine[data-state="camera"][data-verdict="answer"]', { timeout: 30000 });
  await page.click('[data-act="camera-off"]');
  await page.waitForTimeout(300);
  check('카메라와 사진, 영상을 오간 뒤: 스트림 0, blob 주소 0, 텐서 수 쉬는 값', await liveTracks(page) === 0 && await blobs(page) === 0 && await page.evaluate(() => tf.memory().numTensors) === base);

  // 판정이 서기 전에 끝나는 아주 짧은 영상
  await page.setInputFiles('input[type=file]', join(FIX, 'orange-blink.webm'));
  await page.waitForFunction(() => document.querySelector('video').ended && document.querySelector('.slip-name')?.textContent === '오렌지', null, { timeout: 15000 });
  check('아주 짧은 영상도 마지막 장면의 판정을 남긴다', await page.locator('.machine').getAttribute('data-verdict') === 'answer');
  await page.click('[data-act="close"]');

  // 재생할 수 없는 영상
  const dir = await mkdtemp(join(tmpdir(), 'ssmo-'));
  await writeFile(join(dir, 'broken.mp4'), '영상이 아닌 글자입니다');
  await page.setInputFiles('input[type=file]', join(dir, 'broken.mp4'));
  await page.waitForSelector('.alert:not([hidden])');
  check('재생할 수 없는 영상: 무엇이 문제이고 어떻게 하면 되는지(mp4, webm) 알린다', (await text(page, '.alert-title')) === '이 영상은 재생할 수 없습니다' && (await text(page, '.alert-body')).includes('mp4') && (await text(page, '.alert-body')).includes('webm'));
  check('재생할 수 없는 영상 뒤: 대기 화면, blob 주소 0', await page.locator('.machine').getAttribute('data-state') === 'idle' && await blobs(page) === 0 && await acts(page, '.window-panel') === `카메라 켜기|${PICK}`);
  check('우리 서버 밖으로 나간 요청 0', outside.length === 0, outside.join(' '));
  check('콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await ctx.close();
});

await group('끌어다 놓기와 붙여 넣기', async () => {
  const { ctx, page, errors, outside } = await open(browser, 'index.html', { ctxOptions: { permissions: ['camera'] } });
  await idle(page);
  const apple = await transfer(page, [APPLE_FILE]);
  // 끌어다 놓기
  check('파일을 창 위로 끌면 브라우저 기본 동작을 막고 "여기에 놓으세요"를 보인다', await fire(page, '.window', 'dragover', apple) === true && await visible(page, '.window-drop') && (await text(page, '.window-drop')) === '여기에 놓으세요' && await page.locator('.machine').getAttribute('data-drop') === 'on');
  const dropStyle = await page.locator('.window-drop').evaluate((d) => { const s = getComputedStyle(d); return { outline: s.outlineStyle, color: s.outlineColor, bg: s.backgroundColor, events: s.pointerEvents }; });
  check('놓을 자리 표시는 잉크 점선과 종이색뿐이다(새 색 없음)', dropStyle.outline === 'dashed' && dropStyle.color === 'rgb(22, 38, 74)' && dropStyle.bg === 'rgb(242, 244, 241)' && dropStyle.events === 'none', JSON.stringify(dropStyle));
  check('기계 밖(푸터)으로 끌고 가면 표시가 사라지고, 거기서도 기본 동작은 막는다', await fire(page, '.foot', 'dragover', apple) === true && !(await visible(page, '.window-drop')));
  check('기계 밖에 떨어뜨려도 브라우저가 파일을 열지 않고(기본 동작 막음) 아무 일도 없다', await fire(page, '.foot', 'drop', apple) === true && await page.locator('.machine').getAttribute('data-state') === 'idle' && page.url().endsWith('index.html'));
  await fire(page, '.gauge', 'dragover', apple);
  check('창이 아니라 기계의 다른 곳 위여도 놓을 자리 표시가 뜬다', await visible(page, '.window-drop'));
  await fire(page, '.gauge', 'dragleave', apple, { x: 0, y: 0 });
  check('끌던 것이 브라우저 창 밖으로 나가면 표시가 사라진다', !(await visible(page, '.window-drop')));
  await fire(page, '.window', 'dragover', apple);
  check('창에 놓으면 기본 동작을 막는다', await fire(page, '.window', 'drop', apple) === true);
  await page.waitForSelector('.machine[data-state="photo"][data-verdict="answer"]');
  check('놓은 그림을 사진 고르기와 같은 길로 판정한다(사과)', (await text(page, '.slip-name')) === '사과' && !(await visible(page, '.window-drop')) && await blobs(page) === 0);

  // 웹 페이지에서 끌어온 그림(주소만 온다)
  const fromWeb = await transfer(page, [], { 'text/uri-list': 'https://example.com/apple.jpg', 'text/html': '<img src="https://example.com/apple.jpg">' });
  await fire(page, '.window', 'dragover', fromWeb);
  check('주소만 오는 끌기에는 놓을 자리 표시를 띄우지 않는다', !(await visible(page, '.window-drop')));
  await fire(page, '.window', 'drop', fromWeb);
  check('웹 페이지에서 끌어온 그림: 가져오지 않고 내려받아 넣으라고 알린다', (await text(page, '.tell')).includes('그림을 내려받은 뒤 파일로 넣어 주세요') && outside.length === 0, `${await text(page, '.tell')} ${outside.join(' ')}`);
  check('안내 줄은 role=status 로 읽힌다', await page.locator('.tell').getAttribute('role') === 'status');

  // 영상 파일을 끌어다 놓기
  const video = await transfer(page, [VIDEO_FILE]);
  await fire(page, '.window', 'drop', video);
  await page.waitForSelector('.machine[data-state="video"]');
  check('영상 파일을 놓으면 영상으로 열고 안내 줄을 비운다', (await text(page, '.tell')) === '' && await blobs(page) === 1);
  await page.waitForFunction(() => document.querySelector('.slip-name')?.textContent === '사과', null, { timeout: 15000 });

  // 붙여 넣기
  const orange = await transfer(page, [ORANGE_FILE]);
  check('그림을 붙여 넣으면 가로채서(기본 동작 막음) 판정한다', await fire(page, 'body', 'paste', orange) === true);
  await page.waitForFunction(() => document.querySelector('.machine').dataset.state === 'photo' && document.querySelector('.slip-name')?.textContent === '오렌지');
  check('붙여 넣은 그림으로 오렌지 쪽지, 보던 영상은 닫힌다', await blobs(page) === 0 && await page.evaluate(() => !document.querySelector('video').hasAttribute('src')));
  const words = await transfer(page, [], { 'text/plain': '사과' });
  check('그림이 아닌 것을 붙여 넣으면 기본 동작은 그대로 두고', await fire(page, 'body', 'paste', words) === false);
  check('창 아래 안내 줄에 한 문장으로 알린다', (await text(page, '.tell')) === '붙여 넣은 것이 그림이 아닙니다. 그림을 복사한 뒤 다시 붙여 넣어 주세요.' && await visible(page, '.tell') && (await text(page, '.slip-name')) === '오렌지');
  await page.setInputFiles('.machine input[type=file]', join(FIX, 'apple.png'));
  await page.waitForFunction(() => document.querySelector('.slip-name')?.textContent === '사과');
  check('다음 것을 넣으면 안내 줄이 비워지고 자리도 차지하지 않는다', (await text(page, '.tell')) === '' && await page.locator('.tell').evaluate((t) => t.getBoundingClientRect().height <= 1 && getComputedStyle(t).position === 'absolute'));

  // 글자 입력 칸에서는 가로채지 않는다
  await page.focus('#entry-link');
  check('링크 입력 칸에 붙여 넣는 그림은 가로채지 않는다', await fire(page, '#entry-link', 'paste', orange) === false && (await text(page, '.slip-name')) === '사과');
  check('링크 입력 칸에 붙여 넣는 글도 건드리지 않는다(안내 줄 없음)', await fire(page, '#entry-link', 'paste', words) === false && (await text(page, '.tell')) === '');
  check('글을 입력 칸으로 끌어오는 것도 막지 않는다', await fire(page, '#entry-link', 'dragover', words) === false && await fire(page, '#entry-link', 'drop', words) === false);
  check('파일을 입력 칸에 떨어뜨리면 브라우저가 열지 않게 막는다', await fire(page, '#entry-link', 'drop', apple) === true && page.url().endsWith('index.html'));
  check('우리 서버 밖으로 나간 요청 0', outside.length === 0, outside.join(' '));
  check('콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await ctx.close();

  // 모델을 아직 못 불러온 화면에서는 받지 않는다
  const bad = await open(browser, 'index.html', { setup: (p) => routeModel(p, 'GONE404xyz', {}), expect404: true });
  const packed = await pack(bad.page, tmSpec('GONE404xyz'));
  await bad.page.goto(`${URL0}run.html#s=${packed}`);
  await bad.page.waitForSelector('.machine[data-state="error"]');
  const file = await transfer(bad.page, [APPLE_FILE]);
  check('모델이 없는 오류 화면: 끌어도 표시가 없고, 놓아도 붙여도 파일을 열지 않는다', await fire(bad.page, '.window', 'dragover', file) === true && !(await visible(bad.page, '.window-drop')) && await fire(bad.page, '.window', 'drop', file) === true && await fire(bad.page, 'body', 'paste', file) === false && await bad.page.locator('.machine').getAttribute('data-state') === 'error');
  await bad.ctx.close();
});

await group('늦게 읽힌 사진이 화면을 덮지 않는다: 큰 사진을 읽는 사이에 카메라를 켜거나 다른 것을 넣은 경우(고르기, 끌어다 놓기, 붙여 넣기, 영상)', async () => {
  // 사진 읽기(img.decode)를 일부러 늦춘다. window.__slow 가 0이면 바로 읽는다.
  const slowDecode = (p) => p.addInitScript(() => {
    window.__slow = 0;
    const real = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = async function decode() { const ms = window.__slow; if (ms) await new Promise((r) => setTimeout(r, ms)); return real.call(this); };
  });
  const { ctx, page, errors } = await open(browser, 'index.html', { ctxOptions: { permissions: ['camera'] }, setup: slowDecode });
  await idle(page);
  const state = () => page.locator('.machine').getAttribute('data-state');
  const photoSize = () => page.locator('.window-photo').evaluate((c) => c.width);
  const slow = (ms) => page.evaluate((ms) => { window.__slow = ms; }, ms);
  const orange = await transfer(page, [ORANGE_FILE]);
  const ways = {
    '고르기': () => page.setInputFiles('input[type=file]', join(FIX, 'orange.png')),
    '끌어다 놓기': () => fire(page, '.window', 'drop', orange),
    '붙여 넣기': () => fire(page, 'body', 'paste', orange),
  };
  for (const [way, put] of Object.entries(ways)) {
    await slow(1500);
    await put();
    await page.waitForTimeout(100);
    check(`${way}: 사진을 읽는 동안에는 아직 대기 화면이다`, await state() === 'idle' && await photoSize() === 0);
    await page.click('[data-act="camera-on"]');
    await page.waitForSelector('.machine[data-state="camera"][data-verdict="answer"]', { timeout: 30000 });
    await page.waitForTimeout(2200); // 늦춘 사진 읽기가 끝나고도 남을 시간
    check(`${way}: 사진을 읽는 사이에 카메라를 켜면 카메라가 그대로 남는다(늦게 읽힌 사진으로 돌아가지 않는다)`, await state() === 'camera' && await photoSize() === 0 && await liveTracks(page) === 1 && (await text(page, '.slip-name')) === '사과' && (await acts(page)).startsWith('카메라 끄기') && !(await visible(page, '.alert')), `${await state()} ${await text(page, '.slip-name')} ${await acts(page)}`);
    await page.click('[data-act="camera-off"]');
    await page.waitForSelector('.machine[data-state="idle"]');
    await page.waitForTimeout(100);
    check(`${way}: 버려진 사진의 임시 주소는 놓아 준다`, await blobs(page) === 0 && await liveTracks(page) === 0, String(await blobs(page)));
  }
  // 늦게 읽히는 사진 뒤에 바로 읽히는 다른 사진을 넣으면 나중에 넣은 것이 남는다
  await slow(1500);
  await page.setInputFiles('input[type=file]', join(FIX, 'orange.png'));
  await page.waitForTimeout(100);
  await slow(0);
  await page.setInputFiles('input[type=file]', join(FIX, 'apple.png'));
  await page.waitForSelector('.machine[data-state="photo"][data-verdict="answer"]');
  await page.waitForTimeout(2200);
  check('늦게 읽히는 사진 뒤에 다른 사진을 넣으면 나중에 넣은 사진이 남는다', await state() === 'photo' && (await text(page, '.slip-name')) === '사과', await text(page, '.slip-name'));
  // 늦게 읽히는 사진 뒤에 영상을 넣으면 영상이 남는다
  await slow(1500);
  await page.setInputFiles('input[type=file]', join(FIX, 'orange.png'));
  await page.waitForTimeout(100);
  await slow(0);
  await page.setInputFiles('input[type=file]', join(FIX, 'apple-then-orange.webm'));
  await page.waitForSelector('.machine[data-state="video"]', { timeout: 15000 });
  await page.waitForTimeout(2200);
  check('늦게 읽히는 사진 뒤에 영상을 넣으면 영상이 남는다', await state() === 'video' && await photoSize() === 0, await state());
  // 영상을 불러오는 사이에 카메라를 켜면 카메라가 남는다(영상 길은 시작할 때 번호를 받는다)
  await page.click('[data-act="close"]');
  await page.waitForSelector('.machine[data-state="idle"]');
  await page.evaluate(() => { const v = document.querySelector('.machine video'); const add = v.addEventListener.bind(v); v.addEventListener = (type, fn, o) => add(type, type === 'loadeddata' ? (e) => setTimeout(() => fn(e), 1200) : fn, o); }); // 영상의 첫 장면 알림을 1.2초 늦춘다
  await page.setInputFiles('input[type=file]', join(FIX, 'apple-then-orange.webm'));
  await page.waitForTimeout(100);
  await page.click('[data-act="camera-on"]');
  await page.waitForSelector('.machine[data-state="camera"][data-verdict="answer"]', { timeout: 30000 });
  await page.waitForTimeout(1800);
  check('영상을 불러오는 사이에 카메라를 켜면 카메라가 그대로 남는다', await state() === 'camera' && await liveTracks(page) === 1 && (await acts(page)).startsWith('카메라 끄기') && await blobs(page) === 0, `${await state()} ${await acts(page)} ${await blobs(page)}`);
  await page.click('[data-act="camera-off"]');
  await page.waitForSelector('.machine[data-state="idle"]');
  // 읽지 못하는 사진을 읽는 사이에 카메라를 켰다면, 늦게 난 "읽지 못했습니다" 안내가 카메라 화면을 덮지 않는다
  await slow(1200);
  const broken = await transfer(page, [{ text: '그림이 아닌 글', name: 'broken.png', type: 'image/png' }]);
  await fire(page, '.window', 'drop', broken);
  await page.waitForTimeout(100);
  await page.click('[data-act="camera-on"]');
  await page.waitForSelector('.machine[data-state="camera"][data-verdict="answer"]', { timeout: 30000 });
  await page.waitForTimeout(1800);
  check('읽지 못하는 사진을 읽는 사이에 카메라를 켰다면 늦은 오류 안내가 뜨지 않는다', await state() === 'camera' && !(await visible(page, '.alert')));
  await page.click('[data-act="camera-off"]');
  await slow(0);
  check('콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await ctx.close();
});

await group('기준선 세모: 눈금 막대 위의 세모 가운데가 막대 안의 기준선과 같은 자리다(기준선 50·90·99, 1366px 와 360px)', async () => {
  for (const [w, h] of [[1366, 768], [360, 640]]) for (const min of [0.5, 0.9, 0.99]) {
    const { ctx, page, errors } = await open(browser, 'index.html', { ctxOptions: { viewport: { width: w, height: h } }, setup: (p) => routeModel(p, 'MARKline01', SAMPLE) });
    await page.goto(`${URL0}run.html#s=${await pack(page, tmSpec('MARKline01', { min }))}`);
    await idle(page);
    await page.evaluate(() => document.fonts.ready);
    const m = await page.evaluate(() => {
      const mid = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return (r.left + r.right) / 2; };
      const track = document.querySelector('.gauge-track'); const box = track.getBoundingClientRect();
      const label = document.querySelector('.gauge-mark-label').getBoundingClientRect();
      return { tri: mid('.gauge-mark-tri'), line: mid('.gauge-line'), inner: [box.left + track.clientLeft, box.left + track.clientLeft + track.clientWidth], label: [label.left, label.right], text: document.querySelector('.gauge-mark-label').textContent, iw: window.innerWidth, over: document.documentElement.scrollWidth - window.innerWidth };
    });
    const want = m.inner[0] + (m.inner[1] - m.inner[0]) * min;
    notes.push(`기준선 ${Math.round(min * 100)}% (${w}px): 세모 가운데 ${m.tri.toFixed(1)}px, 기준선 ${m.line.toFixed(1)}px, 차 ${Math.abs(m.tri - m.line).toFixed(2)}px`);
    check(`${w}px 기준선 ${Math.round(min * 100)}%: 세모 가운데와 기준선의 차가 1px 이하이고, 기준선은 막대 안쪽 너비의 그 자리다`, Math.abs(m.tri - m.line) <= 1 && Math.abs(m.line - want) <= 1, JSON.stringify(m));
    check(`${w}px 기준선 ${Math.round(min * 100)}%: 이름표("${m.text}")가 화면 안에 다 보이고 가로 넘침이 없다`, m.text === `기준선 ${Math.round(min * 100)}%` && m.label[0] >= 0 && m.label[1] <= m.iw && m.over <= 0 && errors.length === 0, JSON.stringify(m));
    await ctx.close();
  }
});

await group('움직임: 쪽지는 180ms 로 밀려 나오고, 줄이기 설정이면 바로 바뀐다', async () => {
  for (const reduce of [false, true]) {
    const { ctx, page } = await open(browser, 'run.html', { ctxOptions: { reducedMotion: reduce ? 'reduce' : 'no-preference' } });
    await idle(page);
    await page.setInputFiles('input[type=file]', join(FIX, 'apple.png'));
    await page.waitForSelector('.slip.is-out');
    const a = await page.locator('.slip').evaluate((s) => { const c = getComputedStyle(s); return { name: c.animationName, dur: c.animationDuration }; });
    if (reduce) check('prefers-reduced-motion: 쪽지 움직임 없음', a.name === 'none', JSON.stringify(a));
    else check('쪽지 움직임 180ms', a.name === 'slip-out' && a.dur === '0.18s', JSON.stringify(a));
    const others = await page.evaluate(() => [...document.querySelectorAll('*')].filter((e) => { const c = getComputedStyle(e); return !e.classList.contains('slip') && (c.animationName !== 'none' || (c.transitionDuration !== '0s' && c.transitionProperty !== 'none')); }).length);
    check(`쪽지 말고는 움직이는 것이 없다(${reduce ? '줄이기' : '보통'})`, others === 0, others);
    await ctx.close();
  }
});

await group('설계서 왕복: 압축과 비압축, 글은 글자 그대로', async () => {
  const nasty = '<img src=x onerror="window.__xss=1"> 도감';
  const spec = { v: 1, kind: 'dogam', title: nasty, by: '<b>굵게</b>', model: 'sample', min: 0.7, unsure: '<script>window.__xss=1</script>모르겠어요', items: [{ label: '사과', name: '<i>빨간</i> 사과', text: '<img src=x onerror="window.__xss=1">설명', color: 'purple' }, { label: '오렌지', name: '오렌지', text: '오렌지 설명' }] };
  for (const compress of [true, false]) {
    const { ctx, page, errors } = await open(browser, 'index.html');
    const packed = await pack(page, spec, compress);
    check(`부호화 앞 글자(${compress ? '압축 z' : '그대로 j'})`, packed[0] === (compress ? 'z' : 'j') && /^[A-Za-z0-9_-]+$/.test(packed));
    await page.goto(`${URL0}run.html#s=${packed}`);
    await idle(page);
    check('제목과 만든 사람이 글자 그대로 보인다', (await text(page, '.plate-title')) === nasty && (await text(page, '.plate-by')).includes('<b>굵게</b>'));
    check('기준선 70%가 눈금에 선다', (await text(page, '.gauge-mark-label')) === '기준선 70%' && await page.locator('.machine').evaluate((m) => m.style.getPropertyValue('--min')) === '70%');
    await page.setInputFiles('input[type=file]', join(FIX, 'apple.png'));
    await page.waitForSelector('.machine[data-verdict="answer"]');
    check('답 이름과 설명도 글자 그대로, 정한 색(보라)', (await text(page, '.slip-name')) === '<i>빨간</i> 사과' && (await text(page, '.slip-text')).startsWith('<img') && await page.locator('.slip').getAttribute('data-color') === 'purple');
    check('HTML 로 해석된 것이 없다', await page.evaluate(() => !window.__xss && document.querySelectorAll('.machine img, .machine script, .machine b, .machine i').length === 0));
    check('콘솔 오류 0', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
});

await group('망가진 설계서, 모르는 버전, 너무 큰 값', async () => {
  const base = { v: 1, kind: 'dogam', title: '시험', model: 'sample', items: [{ label: '사과' }, { label: '오렌지' }] };
  const cases = [
    ['잘린 링크', 'zAAAA-broken', '다시 복사'],
    ['형식 글자가 없는 값', 'hello', '다시 복사'],
    ['모르는 버전', rawLink({ ...base, v: 2 }), '더 새로운'],
    ['모르는 틀', rawLink({ ...base, kind: 'quiz' }), '틀만 열 수 있습니다'],
    ['제목 61자', rawLink({ ...base, title: '가'.repeat(61) }), '60자'],
    ['답 31개', rawLink({ ...base, items: Array.from({ length: 31 }, (_, i) => ({ label: `답${i}` })) }), '30개'],
    ['남의 서버 주소를 모델로', rawLink({ ...base, model: 'https://evil.example/m/' }), '모델 주소'],
  ];
  for (const [name, packed, needle] of cases) {
    const { ctx, page, errors, outside } = await open(browser, `run.html#s=${packed}`);
    await page.waitForSelector('.alert-page');
    const body = await text(page, '.alert-page');
    check(`${name}: 한국어 안내와 예시로 돌아갈 길`, body.includes('이 링크로는 서비스를 열 수 없습니다') && body.includes(needle) && await page.locator('.alert-page a[href="run.html"]').count() === 1 && await page.locator('.machine').count() === 0, body.slice(0, 80));
    check(`${name}: 밖으로 나간 요청 0, 콘솔 오류 0`, outside.length === 0 && errors.length === 0, [...outside, ...errors].join(' | '));
    if (name === '잘린 링크') {
      await page.click('text=예시 기계 열기');
      await idle(page);
      check('예시 기계 열기를 누르면 예시 서비스가 돈다', (await text(page, '.plate-title')) === '사과와 오렌지 도감');
    }
    await ctx.close();
  }
});

await group('tm: 설계서(티처블 머신 주소를 가로채 sample 을 내줌)', async () => {
  const hits = [];
  const { ctx, page, errors, outside, requests } = await open(browser, 'index.html', { setup: (p) => routeModel(p, 'SAMPLEtm01', SAMPLE, hits) });
  const packed = await pack(page, tmSpec('SAMPLEtm01'));
  hits.length = 0;
  await page.goto(`${URL0}run.html#s=${packed}`);
  await idle(page);
  check('티처블 머신 주소에서 metadata, model, 가중치를 받는다', ['metadata.json', 'model.json', 'group1-shard1of1.bin'].every((f) => hits.includes(f)), hits.join(','));
  check('개인정보 한 줄에 구글 서버 문구가 붙는다', (await text(page, '.privacy')).includes('모델 파일은 구글 서버에서 받아 옵니다'));
  check('이름표가 같으면 모델이 바뀌었다는 안내가 없다', await page.locator('[data-note="changed"]').count() === 0);
  await page.setInputFiles('input[type=file]', join(FIX, 'apple.png'));
  await page.waitForSelector('.machine[data-verdict="answer"]');
  check('가로챈 모델로 사과 쪽지', (await text(page, '.slip-name')) === '사과' && (await text(page, '.slip-text')) === '사과 설명');
  await page.setInputFiles('input[type=file]', join(FIX, 'orange.png'));
  await page.waitForFunction(() => document.querySelector('.slip-name')?.textContent === '오렌지');
  check('설명이 빈 답은 빈 설명 안내를 보인다', (await text(page, '.slip-text')).includes('아직 설명을 쓰지 않았습니다'));
  check('티처블 머신의 이미지 모델도 자세 쪽 파일을 받지 않는다(PoseNet 요청 0)', requests.filter(isPoseFile).length === 0, requests.filter(isPoseFile).join(' '));
  check('사진을 넣은 뒤에도 티처블 머신 주소 말고는 나간 요청이 없다', outside.length === 0 && hits.every((f) => ['metadata.json', 'model.json', 'group1-shard1of1.bin'].includes(f)), outside.join(' '));
  check('콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await ctx.close();
});

await group('모델이 바뀐 경우: 이름표가 설계서와 다르면 모델을 우선하고 알린다', async () => {
  const { ctx, page, errors } = await open(browser, 'index.html', { setup: (p) => routeModel(p, 'CHANGED001', SAMPLE) });
  const packed = await pack(page, tmSpec('CHANGED001', { items: [{ label: '사과', name: '빨간 사과', text: '사과 설명' }, { label: '배', name: '배', text: '배 설명' }, { label: '감', name: '감', text: '' }] }));
  await page.goto(`${URL0}run.html#s=${packed}`);
  await idle(page);
  check('모델이 바뀐 것 같습니다 안내', (await text(page, '[data-note="changed"]')).startsWith('모델이 바뀐 것 같습니다'));
  check('도감 칸은 모델의 이름표대로(사과는 설계서의 이름을 살림)', await page.locator('.cell-name').allTextContents().then((t) => t.join('|') === '빨간 사과|오렌지'));
  check('정직한 한 줄도 모델의 이름표로', (await text(page, '.limit')).includes('사과, 오렌지 2가지만'));
  check('콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await ctx.close();
});

await group('이름표 끝의 빈칸과 아주 긴 이름표: 모델이 바뀌었다고 잘못 알리지 않는다', async () => {
  const long = `${'아주긴이름표'.repeat(20)} 끝`; // 122자
  const labels = ['고양이 ', '  강아지', long];
  const { ctx, page, errors } = await open(browser, 'index.html', { setup: (p) => routeModel(p, 'SPACEY0001', fakeModel({ labels, hot: 0, bias: 6 })) });
  await idle(page);
  // 1) 손으로 만든 링크: 설계서의 이름표에도 빈칸이 그대로 들어 있다
  await page.goto(`${URL0}run.html#s=${rawLink({ v: 1, kind: 'dogam', title: '우리 반 동물 도감', by: '3모둠', model: 'tm:SPACEY0001', items: [{ label: '고양이 ', name: '우리 반 고양이', text: '교실 창가에 자주 오는 고양이입니다.' }, { label: '  강아지', name: '우리 반 강아지', text: '' }, { label: long, name: '긴 이름표', text: '' }] })}`);
  await idle(page);
  check('이름표 끝에 빈칸이 있어도 모델이 바뀌었다는 안내가 뜨지 않는다', await page.locator('[data-note="changed"]').count() === 0);
  check('만든 사람이 정한 이름과 설명이 그대로 남는다', await page.locator('.cell-name').allTextContents().then((t) => t.join('|') === '우리 반 고양이|우리 반 강아지|긴 이름표'));
  await page.setInputFiles('input[type=file]', join(FIX, 'apple.png'));
  await page.waitForSelector('.machine[data-verdict="answer"]');
  check('쪽지에도 만든 사람의 이름과 설명이 나온다', (await text(page, '.slip-name')) === '우리 반 고양이' && (await text(page, '.slip-text')).includes('창가'));
  check('정직한 한 줄의 이름표는 다듬은 것이다', (await text(page, '.limit')).startsWith('이 모델은 고양이, 강아지, 아주긴이름표'));
  // 2) 내 모델 넣어 보기로 방금 만든 도감
  await page.goto(`${URL0}index.html`);
  await idle(page);
  await page.fill('#entry-link', `${TM}SPACEY0001/`);
  await page.click('#entry-go');
  await viaMake(page);
  await idle(page);
  check('내 모델 넣어 보기로 만든 도감에서도 안내가 뜨지 않는다', await page.locator('[data-note="changed"]').count() === 0 && await page.locator('.cell').count() === 3);
  check('80자를 넘는 이름표는 80자까지만 쓰고, 그래도 같은 답으로 맞춘다', await page.locator('.cell-name').nth(2).textContent().then((t) => Array.from(t).length === 30) && await page.locator('.cell-name').first().textContent() === '고양이');
  check('가로 넘침 0, 콘솔 오류 0', await overflow(page) <= 0 && errors.length === 0, errors.join(' | '));
  await ctx.close();
});

await group('이상한 글자(글자 방향 뒤집기, 쌓인 결합 문자, 아주 넓은 글자)로도 가로로 넘치지 않는다', async () => {
  const marks = '\u0301'.repeat(20);
  const spec = {
    v: 1, kind: 'dogam', title: `거${marks}`.repeat(3).slice(0, 60), by: `\u202E만든이${marks}`, model: 'tm:WEIRDchars', min: 0.9, unsure: `\u2067모름${marks}`,
    items: [{ label: '가', name: `\u202E거꾸로${marks}`, text: `설명${marks}\u202E뒤집힌 설명` }, { label: '나', name: '\uFDFD\uFDFD\uFDFD\uFDFD', text: 'W'.repeat(300) }, { label: '다', name: `Z${'\u0489\u0353\u0346'.repeat(9)}`, text: '' }],
  };
  for (const [w, h] of SCREENS) {
    const narrow = w < 700;
    const { ctx, page, errors } = await open(browser, 'index.html', {
      ctxOptions: { viewport: { width: w, height: h }, hasTouch: narrow, isMobile: narrow },
      setup: (p) => routeModel(p, 'WEIRDchars', fakeModel({ labels: ['가', '나', '다'], hot: w % 3, bias: 6 })),
    });
    await page.goto(`${URL0}run.html#s=${rawLink(spec)}`);
    await idle(page);
    const o1 = await overflow(page);
    await page.setInputFiles('input[type=file]', join(FIX, 'apple.png'));
    await page.waitForSelector('.machine[data-verdict="answer"]');
    await page.click('summary');
    const o2 = await overflow(page);
    const inside = await page.evaluate(() => { const m = document.querySelector('.machine').getBoundingClientRect(); return [...document.querySelectorAll('.plate-title, .slip-name, .cell, .row-name, .gauge-name, .limit')].every((e) => { const r = e.getBoundingClientRect(); return r.left >= m.left - 1 && r.right <= m.right + 1; }); });
    check(`${w}px: 가로 넘침 0(대기 화면과 쪽지가 나온 화면), 칸이 기계 밖으로 나가지 않는다`, o1 <= 0 && o2 <= 0 && inside && errors.length === 0, `${o1} ${o2} ${inside} ${errors.join(' | ')}`);
    if (w === 360) {
      const shown = await page.evaluate(() => document.querySelector('.machine').textContent);
      check('글자 방향 제어 문자는 화면에 들어가지 않고, 한 글자에 붙는 결합 문자는 셋까지다', !/[\u202A-\u202E\u2066-\u2069]/.test(shown) && !/\p{M}{4,}/u.test(shown) && (await text(page, '.cell-name')) === '거꾸로\u0301\u0301\u0301', JSON.stringify(await text(page, '.cell-name')));
    }
    await ctx.close();
  }
  // 모델의 이름표 쪽에 이상한 글자가 든 경우(내 모델 넣어 보기)
  const labels = [`\u202E사과${marks}`, `오렌지\u0000\u200B${marks}`];
  const { ctx, page, errors } = await open(browser, 'index.html', { ctxOptions: { viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true }, setup: (p) => routeModel(p, 'WEIRDlabel', fakeModel({ labels, hot: 1, bias: 6 })) });
  await idle(page);
  await page.fill('#entry-link', `${TM}WEIRDlabel/`);
  await page.click('#entry-go');
  await viaMake(page);
  await idle(page);
  check('모델의 이름표에 든 이상한 글자도 다듬고, 모델이 바뀌었다고 하지 않는다', (await text(page, '.limit')).startsWith('이 모델은 사과\u0301\u0301\u0301, 오렌지\u0301\u0301\u0301 2가지만') && await page.locator('[data-note="changed"]').count() === 0 && await overflow(page) <= 0 && errors.length === 0, await text(page, '.limit'));
  await ctx.close();
});

await group('없는 모델(404)과 다시 시도', async () => {
  const files = {};
  const { ctx, page, errors } = await open(browser, 'index.html', { setup: (p) => routeModel(p, 'GONE404xyz', files), expect404: true });
  const packed = await pack(page, tmSpec('GONE404xyz'));
  await page.goto(`${URL0}run.html#s=${packed}`);
  await page.waitForSelector('.machine[data-state="error"]');
  check('모델을 찾지 못했습니다 안내와 고치는 법', (await text(page, '.alert-title')) === '모델을 찾지 못했습니다' && (await text(page, '.alert-body')).includes('새 공유 링크'));
  check('예시로 돌아갈 길과 다시 시도 단추', await page.locator('.alert a[href="run.html"]').count() === 1 && (await text(page, '.window-panel button')) === '다시 시도');
  check('오류 상태에서는 카메라와 파일 단추가 없다', await page.locator('[data-act="camera-on"]').count() === 0 && await page.locator('[data-act="pick"]').count() === 0);
  Object.assign(files, SAMPLE); // 모델을 다시 올린 셈
  await page.focus('[data-act="retry"]');
  await page.keyboard.press('Enter');
  await idle(page);
  check('다시 시도하면 불러온다', !(await visible(page, '.alert')) && await page.locator('.cell').count() === 2);
  check('키보드로 다시 시도한 뒤 초점이 카메라 켜기 단추로 간다', await page.evaluate(() => document.activeElement.textContent) === '카메라 켜기');
  check('일부러 낸 404 말고는 콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await ctx.close();
});

await group('통신망 차단과 끊김', async () => {
  let blocked = true;
  const { ctx, page } = await open(browser, 'index.html', {
    setup: (p) => p.route(`${TM}NETDOWN001/**`, (route) => {
      if (blocked) return route.abort('connectionrefused');
      const name = new URL(route.request().url()).pathname.split('/').pop();
      return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, body: SAMPLE[name] });
    }),
  });
  const packed = await pack(page, tmSpec('NETDOWN001'));
  await page.goto(`${URL0}run.html#s=${packed}`);
  await page.waitForSelector('.machine[data-state="error"]');
  check('모델을 받아 오지 못했습니다 안내(통신망)', (await text(page, '.alert-title')) === '모델을 받아 오지 못했습니다' && (await text(page, '.alert-body')).includes('통신망') && (await text(page, '.alert-body')).includes('다시 시도'));
  blocked = false;
  await page.click('[data-act="retry"]');
  await idle(page);
  check('연결이 돌아온 뒤 다시 시도하면 불러온다', await page.locator('.cell').count() === 2);
  await ctx.close();
});

await group('돌릴 수 없는 모델(모르는 종류, 설정이 다른 자세 모델, 속이 안 맞는 소리 모델)과 안 맞는 모델', async () => {
  const poseMeta = (posenet) => Buffer.from(JSON.stringify({ packageName: '@teachablemachine/pose', labels: ['서기', '앉기'], modelSettings: { posenet } }));
  const pose = { ...SAMPLE, 'metadata.json': poseMeta({}) }; // 자세 모델이라고 적혀 있지만 안에 든 것은 이미지 분류기
  const other = { ...SAMPLE, 'metadata.json': Buffer.from(JSON.stringify({ packageName: '@teachablemachine/other', labels: ['가', '나'] })) };
  const audioMeta = (wordLabels) => Buffer.from(JSON.stringify({ tfjsSpeechCommandsVersion: '0.4.0', modelName: 'TMv2', wordLabels }));
  const mismatch = { ...SAMPLE, 'metadata.json': Buffer.from(JSON.stringify({ packageName: '@teachablemachine/image', labels: ['가', '나', '다'], imageSize: 224 })) };
  for (const [name, id, files, title, needle] of [
    ['이름표가 없는 소리 모델', 'AUDIOnolab', { 'metadata.json': audioMeta([]) }, '모델을 읽지 못했습니다', '다시 내보내'],
    ['소리 모델이라 적혔지만 안에 든 것이 이미지 분류기인 모델', 'AUDIOimage', { ...SAMPLE, 'metadata.json': audioMeta(['가', '나']) }, '모델을 읽지 못했습니다', '다시 내보내'],
    ['이름표 수와 출력 수가 다른 소리 모델', 'AUDIOcount', { ...toneModel(), 'metadata.json': audioMeta(['가', '나']) }, '모델을 읽지 못했습니다', '다시 내보내'],
    ['모르는 종류의 모델', 'OTHERkind1', other, '이미지, 자세, 소리 모델이 아닙니다', '이미지 프로젝트나 자세 프로젝트, 오디오 프로젝트'],
    ['ResNet50 자세 모델', 'POSEres501', { 'metadata.json': poseMeta({ architecture: 'ResNet50', outputStride: 32, inputResolution: 257 }) }, '이 자세 모델은 돌릴 수 없습니다', 'ResNet50 방식'],
    ['간격 32 자세 모델', 'POSEstr321', { 'metadata.json': poseMeta({ architecture: 'MobileNetV1', outputStride: 32, multiplier: 0.75 }) }, '이 자세 모델은 돌릴 수 없습니다', '간격(outputStride)이 32'],
    ['자세 모델이라 적혔지만 분류기가 안 맞는 모델', 'POSEmodel1', pose, '모델을 읽지 못했습니다', '다시 내보내'],
    ['이름표 수와 출력 수가 다른 모델', 'MISMATCH01', mismatch, '모델을 읽지 못했습니다', '다시 내보내'],
  ]) {
    const { ctx, page } = await open(browser, 'index.html', { setup: (p) => routeModel(p, id, files) });
    const packed = await pack(page, tmSpec(id));
    await page.goto(`${URL0}run.html#s=${packed}`);
    await page.waitForSelector('.machine[data-state="error"]');
    check(`${name}: ${title}`, (await text(page, '.alert-title')) === title && (await text(page, '.alert-body')).includes(needle), await text(page, '.alert'));
    await ctx.close();
  }
});

await group('흑백 모델: 공식 라이브러리(TensorFlow.js 1.3.1, image 0.8.5)와 같은 그림에 같은 확률을 낸다', async () => {
  // 밝기로 가르는 1채널 모델 둘(날카로운 것과 무딘 것), 좌우에 민감한 모델 둘. 곱하는 값이 0이 아니어서 계산이 틀리면 확률이 달라진다.
  const models = { GRAYsharp1: brightnessModel(), GRAYsoft01: brightnessModel({ gain: 2, cut: -0.2 }), SIDEsharp1: sideModel(), SIDEsoft01: sideModel({ gain: 0.0002 }), GRAINmid01: grainModel() };
  const setup = async (p) => { for (const [id, files] of Object.entries(models)) await routeModel(p, id, files); };
  const app = await open(browser, 'index.html', { setup });
  const official = await open(browser, 'test/vendor/official.html', { setup });
  const pictures = ['blue', 'apple', 'orange', 'left-bright', 'orange-circle', 'gray-paper'];
  const cases = Object.keys(models).flatMap((id) => pictures.flatMap((pic) => [[id, pic, false], [id, pic, true]]));
  const mine = await app.page.evaluate(async (cases) => {
    const { loadModel } = await import('./js/model.js');
    const cache = {}; const out = [];
    for (const [id, pic, flip] of cases) { const m = cache[id] ??= await loadModel(`tm:${id}`); const img = new Image(); img.src = `test/fixtures/${pic}.png`; await img.decode(); out.push((await m.predict(img, flip)).probs); }
    const info = Object.fromEntries(Object.entries(cache).map(([id, m]) => [id, { grayscale: m.grayscale, size: m.size }]));
    for (const m of Object.values(cache)) m.dispose();
    return { out, info };
  }, cases);
  const theirs = await official.page.evaluate(async ([cases, TM]) => {
    const cache = {}; const out = [];
    for (const [id, pic, flip] of cases) { const m = cache[id] ??= await tmImage.load(`${TM}${id}/model.json`, `${TM}${id}/metadata.json`); const img = new Image(); img.src = `/test/fixtures/${pic}.png`; await img.decode(); out.push((await m.predict(img, flip)).map((x) => x.probability)); }
    return { out, tf: tf.version.tfjs };
  }, [cases, TM]);
  check('공식 쪽은 TensorFlow.js 1.3.1 로 돌았다', theirs.tf === '1.3.1', theirs.tf);
  check('흑백 모델로 읽었다(1채널, 96)', mine.info.GRAYsharp1.grayscale === true && mine.info.GRAYsharp1.size === 96, JSON.stringify(Object.fromEntries(Object.entries(mine.info).map(([k, v]) => [k, v.size]))));
  let worst = 0; let worstCase = '';
  cases.forEach((c, i) => mine.out[i].forEach((v, k) => { const d = Math.abs(v - theirs.out[i][k]); if (d > worst) { worst = d; worstCase = c.join(' '); } }));
  notes.push(`공식 라이브러리와 견준 ${cases.length}가지(모델 5 × 그림 6 × 뒤집기 2): 확률 차 최대 ${worst.toExponential(2)}`);
  // 뒤집어 넣는 순서까지 공식과 같은가: 점마다 다른 값을 곱하는 모델(확률이 0이나 1에 붙지 않는다)로, 뒤집기를 켠 경우만 따로 본다.
  let flipWorst = 0; let flipCase = ''; let spread = 1; let moved = 0;
  cases.forEach((c, i) => {
    if (c[0] !== 'GRAINmid01') return;
    spread = Math.min(spread, Math.max(...theirs.out[i]));
    if (!c[2]) { const j = cases.findIndex((d) => d[0] === c[0] && d[1] === c[1] && d[2]); moved = Math.max(moved, ...theirs.out[i].map((v, k) => Math.abs(v - theirs.out[j][k]))); return; }
    mine.out[i].forEach((v, k) => { const d = Math.abs(v - theirs.out[i][k]); if (d > flipWorst) { flipWorst = d; flipCase = c.join(' '); } });
  });
  notes.push(`뒤집기를 켠 경우(점마다 민감한 모델, 그림 6): 공식과 확률 차 최대 ${flipWorst.toExponential(2)} (뒤집으면 확률이 최대 ${moved.toFixed(3)} 달라지는 모델)`);
  check('점마다 민감한 모델은 둔하지 않다(가장 확신이 낮은 그림의 1등 확률이 0.9 아래이고, 뒤집으면 확률이 0.05 넘게 달라진다)', spread < 0.9 && moved > 0.05, JSON.stringify({ spread, moved }));
  check('뒤집기를 켠 경우에도 공식 라이브러리와 확률 차가 0.0005 보다 작다(점마다 민감한 모델)', flipWorst < 5e-4, `${flipWorst} @ ${flipCase}`);
  check(`공식 라이브러리와 확률 차가 0.0005 보다 작다(${cases.length}가지)`, worst < 5e-4, `${worst} @ ${worstCase}`);
  const at = (id, pic, flip) => { const i = cases.findIndex((c) => c[0] === id && c[1] === pic && c[2] === flip); return { mine: mine.out[i], theirs: theirs.out[i] }; };
  // 파랑(40, 60, 230): 가중합이면 0.2989×40 + 0.5870×60 + 0.1140×230 = 73.4, 단순 평균이면 110. 무딘 모델(gain 2, cut −0.2)에서 기대 확률을 손으로 셈한다.
  const expect = (gray) => 1 / (1 + Math.exp(-2 * 2 * ((gray / 127 - 1) - -0.2)));
  const blue = at('GRAYsoft01', 'blue', false);
  notes.push(`파랑 한 색, 무딘 흑백 모델의 '밝음': 앱 ${(blue.mine[0] * 100).toFixed(2)}%, 공식 ${(blue.theirs[0] * 100).toFixed(2)}%, 가중합으로 셈한 값 ${(expect(73.396) * 100).toFixed(2)}%, 단순 평균이었다면 ${(expect(110) * 100).toFixed(2)}%`);
  check('파랑 그림의 확률이 R·G·B 가중합(0.2989, 0.5870, 0.1140)으로 셈한 값과 같고 단순 평균의 값과는 다르다', Math.abs(blue.mine[0] - expect(73.396)) < 0.004 && Math.abs(blue.mine[0] - expect(110)) > 0.2, JSON.stringify(blue));
  const sharp = at('GRAYsharp1', 'blue', false);
  check('날카로운 흑백 모델: 파랑은 어두움(앱과 공식 모두 밝음 1% 미만)', sharp.mine[0] < 0.01 && sharp.theirs[0] < 0.01, JSON.stringify(sharp));
  // 좌우 뒤집기를 값으로: 왼쪽이 밝은 그림을 그대로 넣으면 '왼쪽이 밝음', 뒤집어 넣으면 '오른쪽이 밝음'
  const plain = at('SIDEsharp1', 'left-bright', false); const flipped = at('SIDEsharp1', 'left-bright', true);
  check('좌우에 민감한 모델: 그대로 넣으면 왼쪽이 밝음, 뒤집어 넣으면 오른쪽이 밝음(공식과 같음)', plain.mine[0] > 0.99 && flipped.mine[1] > 0.99 && plain.theirs[0] > 0.99 && flipped.theirs[1] > 0.99, JSON.stringify({ plain, flipped }));
  await official.ctx.close();

  // 화면으로도: 파랑 그림에 '어두움' 쪽지
  const packed = await pack(app.page, tmSpec('GRAYsharp1', { items: [{ label: '밝음' }, { label: '어두움' }] }));
  await app.page.goto(`${URL0}run.html#s=${packed}`);
  await idle(app.page);
  await app.page.setInputFiles('input[type=file]', join(FIX, 'blue.png'));
  await app.page.waitForSelector('.machine[data-verdict="answer"]');
  check('화면에서도 파랑 그림은 어두움 쪽지(단순 평균이었다면 밝음)', (await text(app.page, '.slip-name')) === '어두움' && Number.parseInt(await text(app.page, '.gauge-pct'), 10) >= 99, `${await text(app.page, '.slip-name')} ${await text(app.page, '.gauge-pct')}`);
  await app.page.setInputFiles('input[type=file]', join(FIX, 'orange-circle.png'));
  await app.page.waitForFunction(() => document.querySelector('.slip-name')?.textContent !== '어두움', null, { timeout: 10000 });
  check('밝은 그림(흰 바탕의 주황 원)은 밝음 쪽지', (await text(app.page, '.slip-name')) === '밝음');
  check('콘솔 오류 0', app.errors.length === 0, app.errors.join(' | '));
  await app.ctx.close();
});

await group('답 12개 모델(시험용으로 만든 작은 모델)과 주소만 바꿔 다시 열기', async () => {
  const labels12 = Array.from({ length: 12 }, (_, i) => `풀꽃 ${i + 1}`);
  const { ctx, page, errors } = await open(browser, 'index.html', {
    setup: async (p) => {
      await routeModel(p, 'GRAY96mod1', fakeModel({ labels: ['밝음', '어두움'], hot: 1, bias: 6, channels: 1, size: 96, meta: { grayscale: true } }));
      await routeModel(p, 'TWELVE0012', fakeModel({ labels: labels12, hot: 7, bias: 6 }));
    },
  });
  const gray = await pack(page, tmSpec('GRAY96mod1', { items: [{ label: '밝음' }, { label: '어두움' }] }));
  const twelve = await pack(page, tmSpec('TWELVE0012', { min: 0.8, items: labels12.map((label) => ({ label })) }));
  await page.goto(`${URL0}run.html#s=${gray}`);
  await idle(page);
  await page.setInputFiles('input[type=file]', join(FIX, 'apple.png'));
  await page.waitForSelector('.machine[data-verdict="answer"]');
  check('흑백 96 모델: 입력을 맞춰 넣어 답이 나온다', (await text(page, '.slip-name')) === '어두움');
  // 같은 화면에서 주소 뒤(#s)만 바꾸면 실행기가 스스로 새로 고쳐 새 서비스를 연다.
  await page.evaluate((s) => { location.hash = `s=${s}`; }, twelve);
  await page.waitForFunction(() => document.querySelectorAll('.cell').length === 12 && document.querySelector('.machine')?.dataset.state === 'idle', null, { timeout: 60000 });
  check('주소 뒤의 설계서만 바꿔도 새 서비스로 다시 선다', (await text(page, '.gauge-mark-label')) === '기준선 80%');
  await page.setInputFiles('input[type=file]', join(FIX, 'apple.png'));
  await page.waitForSelector('.machine[data-verdict="answer"]');
  check('답 12개: 도감 칸 12개, 색은 8색을 돌려 쓴다', await page.locator('.cell').count() === 12 && (await text(page, '.dogam-count')) === '찾은 것 1 / 12' && await page.locator('.cell').nth(8).getAttribute('data-color') === 'red');
  check('답 12개: 정직한 한 줄에 12가지', (await text(page, '.limit')).includes('12가지만 배웠습니다'));
  check('콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await ctx.close();
});

await group('들머리: 첫 화면이 예시 기계, 내 모델 넣어 보기 성공과 실패', async () => {
  const audio = { 'metadata.json': Buffer.from(JSON.stringify({ tfjsSpeechCommandsVersion: '0.4.0', modelName: 'TMv2', wordLabels: [] })) };
  const resnet = { 'metadata.json': Buffer.from(JSON.stringify({ packageName: '@teachablemachine/pose', labels: ['서기', '앉기'], modelSettings: { posenet: { architecture: 'ResNet50' } } })) };
  const many = { 'metadata.json': Buffer.from(JSON.stringify({ packageName: '@teachablemachine/image', labels: Array.from({ length: 31 }, (_, i) => `c${i}`) })) };
  const { ctx, page, errors, outside } = await open(browser, 'index.html', {
    expect404: true,
    setup: async (p) => {
      await routeModel(p, 'MYMODEL123', SAMPLE);
      await routeModel(p, 'NOPE404abc', {});
      await routeModel(p, 'AUDIOnolab', audio);
      await routeModel(p, 'POSEres501', resnet);
      await routeModel(p, 'MANY31abcd', many);
      await p.route(`${TM}NETDOWN001/**`, (route) => route.abort('connectionrefused'));
    },
  });
  await idle(page);
  check('들머리 첫 화면에서 예시 기계가 바로 돈다', (await text(page, 'h1')) === '쓸모 조립소' && (await text(page, 'h2.plate-title')) === '사과와 오렌지 도감' && await page.locator('.machine').evaluate((m) => m.getBoundingClientRect().top < 200));
  await page.setInputFiles('.machine input[type=file]', join(FIX, 'apple.png'));
  await page.waitForSelector('.machine[data-verdict="answer"]');
  check('들머리의 예시 기계로 사과 쪽지', (await text(page, '.slip-name')) === '사과');
  const entry = await text(page, '.entry');
  check('되는 모델 종류를 사실대로 적는다(이미지, 자세, 소리)', entry.includes('이미지 모델과 자세 모델, 소리 모델이 됩니다.') && !entry.includes('준비 중'));
  check('얼굴 모델 금지와 공유 링크 얻는 법 안내', entry.includes('사람 얼굴을 구분하는 모델은 넣지 마세요') && entry.includes("'모델 내보내기'") && entry.includes("'모델 업로드'"));
  check('들머리의 통신 안내에 영상도, 마이크 소리도 보내지 않는다고 적혀 있다', entry.includes('카메라 화면과 넣은 사진, 영상은 어디로도 보내지 않습니다') && entry.includes('마이크 소리도 보내거나 저장하지 않습니다'));

  const submit = async (value) => { await page.fill('#entry-link', value); await page.click('#entry-go'); };
  await submit('');
  check('빈 칸: 먼저 붙여 넣으라는 안내', (await text(page, '#entry-status')).includes('먼저 붙여 넣어'));
  await submit('https://example.com/models/abcdef123/');
  check('티처블 머신 링크가 아님', (await text(page, '#entry-status')).startsWith('티처블 머신 링크가 아닙니다') && await page.locator('#entry-link').getAttribute('aria-invalid') === 'true');
  await page.fill('#entry-link', 'h');
  check('다시 쓰기 시작하면 안내가 사라진다', !(await visible(page, '#entry-status')));
  for (const [name, id, needle] of [['없는 링크(404)', 'NOPE404abc', '링크의 모델을 찾지 못했습니다'], ['이름표가 없는 소리 모델', 'AUDIOnolab', '다시 내보내'], ['돌릴 수 없는 설정의 자세 모델', 'POSEres501', 'ResNet50 방식'], ['답 31개 모델', 'MANY31abcd', '30가지를 넘는'], ['통신망 차단', 'NETDOWN001', '통신망']]) {
    await submit(`${TM}${id}/`);
    await page.waitForSelector('#entry-status:not([hidden])');
    check(`링크 넣기 실패: ${name}`, (await text(page, '#entry-status')).includes(needle) && page.url().endsWith('index.html') && await page.locator('#entry-go').isEnabled(), await text(page, '#entry-status'));
  }
  // 성공: 코드 조각째 붙여 넣어도 된다
  await page.fill('#entry-link', `const URL = "${TM}MYMODEL123/"; let model, webcam;`);
  await page.keyboard.press('Enter');
  await viaMake(page);
  await idle(page);
  check('링크 넣기 성공: 조립 화면을 거쳐 받은 링크로 실행기가 열리고 제목은 이름 없는 도감', (await text(page, 'h1.plate-title')) === '이름 없는 도감' && await page.locator('.plate-by').count() === 0);
  check('그 모델의 이름표로 빈 도감', await page.locator('.cell-name').allTextContents().then((t) => t.join('|') === '사과|오렌지') && (await text(page, '.dogam-count')) === '찾은 것 0 / 2');
  check('주소에 모델 ID 만 든 설계서가 실린다', await page.evaluate(async () => { const { decodeSpec, readHash } = await import('./js/spec.js'); const s = await decodeSpec(readHash(location.hash)); return s.model === 'tm:MYMODEL123' && s.items.every((i) => i.text === ''); }));
  await page.setInputFiles('input[type=file]', join(FIX, 'orange.png'));
  await page.waitForSelector('.machine[data-verdict="answer"]');
  check('내 모델 도감에서 오렌지 쪽지(설명은 빈 안내)', (await text(page, '.slip-name')) === '오렌지' && (await text(page, '.slip-text')).includes('아직 설명을 쓰지 않았습니다'));
  check('티처블 머신 주소 말고는 나간 요청이 없다', outside.every((u) => u.startsWith(TM)), outside.join(' '));
  check('일부러 낸 404 말고는 콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await ctx.close();
});

await group('터치 대상 44px, 가로 넘침, 터치 화면에는 끌어다 놓기 안내 없음(360px 휴대폰)', async () => {
  const { ctx, page } = await open(browser, 'index.html', { ctxOptions: { viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true, permissions: ['camera'] } });
  await idle(page);
  const small = () => page.evaluate(() => [...document.querySelectorAll('button, a, summary, input:not([type=file])')].filter((e) => e.offsetParent !== null).map((e) => { const r = e.getBoundingClientRect(); return { t: (e.textContent || e.id).trim().slice(0, 14), w: Math.round(r.width), h: Math.round(r.height) }; }).filter((x) => x.h < 44 || x.w < 44));
  let bad = await small();
  check('대기 화면: 누르는 것이 모두 44px 이상', bad.length === 0, JSON.stringify(bad));
  check('터치 화면의 대기 화면에는 끌어다 놓기 안내를 드러내지 않는다', !(await visible(page, '.panel-tip')));
  await page.click('[data-act="camera-on"]');
  await page.waitForSelector('.machine[data-verdict="answer"]', { timeout: 30000 });
  bad = await small();
  check('카메라 작동 중: 누르는 것이 모두 44px 이상', bad.length === 0, JSON.stringify(bad));
  await page.setInputFiles('.machine input[type=file]', join(FIX, 'apple-then-orange.webm'));
  await page.waitForSelector('.machine[data-state="video"]');
  bad = await small();
  const row = await page.evaluate(() => { const tops = [...document.querySelectorAll('.controls button')].map((b) => Math.round(b.getBoundingClientRect().top)); return { n: tops.length, oneRow: new Set(tops).size === 1 }; });
  check('영상 재생 중: 단추 셋이 한 줄에 들어가고 모두 44px 이상', bad.length === 0 && row.n === 3 && row.oneRow, JSON.stringify({ bad, row }));
  check('가로 넘침 0', await overflow(page) <= 0);
  check('터치 기기에는 hover 규칙이 걸리지 않는다', await page.evaluate(() => !window.matchMedia('(hover: hover)').matches));
  await ctx.close();
});
await browser.close();

// =====================================================================
await group('좌우 뒤집기를 값으로: 카메라(앞카메라)는 뒤집어 넣고, 사진과 영상은 그대로 넣는다', async () => {
  const b = await chromium.launch({ args: fakeCamera('left-bright.mjpeg') }); // 왼쪽 절반이 흰 그림을 비추는 가짜 카메라
  const { page, errors } = await open(b, 'index.html', { ctxOptions: { permissions: ['camera'] }, setup: (p) => routeModel(p, 'SIDEsharp1', sideModel()) });
  const packed = await pack(page, tmSpec('SIDEsharp1', { items: [{ label: '왼쪽이 밝음' }, { label: '오른쪽이 밝음' }] }));
  await page.goto(`${URL0}run.html#s=${packed}`);
  await idle(page);
  await page.click('[data-act="camera-on"]');
  await page.waitForSelector('.machine[data-verdict="answer"]', { timeout: 30000 });
  const raw = await page.evaluate(() => { const v = document.querySelector('video'); const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; const g = c.getContext('2d'); g.drawImage(v, 0, 0); const px = (x) => g.getImageData(Math.round(c.width * x), c.height >> 1, 1, 1).data[0]; return { left: px(0.25), right: px(0.75) }; });
  check('가짜 카메라의 원래 그림은 왼쪽이 밝다', raw.left > 200 && raw.right < 60, JSON.stringify(raw));
  check('카메라: 거울처럼 뒤집어 넣으므로 모델은 오른쪽이 밝다고 답한다(화면도 뒤집혀 보인다)', (await text(page, '.slip-name')) === '오른쪽이 밝음' && await page.locator('.window').evaluate((w) => w.classList.contains('is-mirror')), await text(page, '.slip-name'));
  await page.setInputFiles('input[type=file]', join(FIX, 'left-bright.png'));
  await page.waitForSelector('.machine[data-state="photo"][data-verdict="answer"]');
  check('사진: 뒤집지 않으므로 왼쪽이 밝다고 답한다', (await text(page, '.slip-name')) === '왼쪽이 밝음');
  await page.setInputFiles('input[type=file]', join(FIX, 'left-bright.webm'));
  await page.waitForSelector('.machine[data-state="video"][data-verdict="answer"]', { timeout: 15000 });
  check('영상: 뒤집지 않으므로 왼쪽이 밝다고 답한다', (await text(page, '.slip-name')) === '왼쪽이 밝음' && await page.locator('.window').evaluate((w) => !w.classList.contains('is-mirror')));
  check('콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await b.close();
});

await group('카메라 거부', async () => {
  const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream=deny'] }); // 허락 창에서 '차단'을 누른 것과 같다
  const { page, errors } = await open(b, 'run.html');
  await idle(page);
  await page.focus('[data-act="camera-on"]');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.alert:not([hidden])', { timeout: 15000 });
  check('카메라를 허락받지 못했습니다 안내와 고치는 법', (await text(page, '.alert-title')) === '카메라를 허락받지 못했습니다' && (await text(page, '.alert-body')).includes('허용한 뒤') && (await text(page, '.alert-body')).includes(`${PICK}는 지금도`) && !(await text(page, '.alert')).includes('null'), await text(page, '.alert'));
  check('거부 뒤에도 대기 화면의 단추가 그대로 있고 초점도 카메라 켜기에 남는다', await page.locator('.machine').getAttribute('data-state') === 'idle' && await page.locator('.window-panel button').count() === 2 && await page.evaluate(() => document.activeElement.textContent) === '카메라 켜기');
  await page.setInputFiles('input[type=file]', join(FIX, 'apple.png'));
  await page.waitForSelector('.machine[data-verdict="answer"]');
  check('거부해도 사진은 넣을 수 있다', (await text(page, '.slip-name')) === '사과' && !(await visible(page, '.alert')));
  check('콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await b.close();
});

await group('카메라 없음', async () => {
  const b = await chromium.launch({ args: ['--use-fake-ui-for-media-stream'] }); // 허락은 하지만 장치가 없다
  const { page } = await open(b, 'run.html', { ctxOptions: { permissions: ['camera'] } });
  await idle(page);
  await page.click('[data-act="camera-on"]');
  await page.waitForSelector('.alert:not([hidden])', { timeout: 15000 });
  check('카메라를 찾지 못했습니다 안내', (await text(page, '.alert-title')) === '카메라를 찾지 못했습니다' && (await text(page, '.alert-body')).includes(PICK), await text(page, '.alert'));
  await b.close();
});

await group('http 주소라서 카메라를 쓸 수 없음', async () => {
  const b = await chromium.launch({ args: [...fakeCamera('apple.mjpeg'), '--host-resolver-rules=MAP shop.test 127.0.0.1'] });
  const ctx = await b.newContext({ locale: 'ko-KR' });
  const page = await ctx.newPage();
  await page.goto(`http://shop.test:${srv.port}/run.html`);
  await idle(page);
  check('보안 연결이 아닌 주소로 열렸다', await page.evaluate(() => window.isSecureContext === false && !navigator.mediaDevices));
  await page.click('[data-act="camera-on"]');
  await page.waitForSelector('.alert:not([hidden])');
  check('https 가 아니라서 켤 수 없다는 안내', (await text(page, '.alert-title')) === '이 주소에서는 카메라를 켤 수 없습니다' && (await text(page, '.alert-body')).includes('https://'), await text(page, '.alert'));
  await page.setInputFiles('input[type=file]', join(FIX, 'orange.png'));
  await page.waitForSelector('.machine[data-verdict="answer"]');
  check('http 에서도 사진은 넣을 수 있다', (await text(page, '.slip-name')) === '오렌지');
  await b.close();
});

await group('WebGL 이 없는 기기', async () => {
  const b = await chromium.launch({ args: ['--use-gl=disabled'] });
  const { page, errors } = await open(b, 'run.html');
  await idle(page);
  const backend = await page.evaluate(() => tf.getBackend());
  check('WebGL 이 없으면 cpu 로 돌고 느리다는 안내가 보인다', backend === 'cpu' && (await text(page, '[data-note="slow"]')).includes('천천히'), backend);
  const t = Date.now();
  await page.setInputFiles('input[type=file]', join(FIX, 'apple.png'));
  await page.waitForSelector('.machine[data-verdict="answer"]', { timeout: 60000 });
  notes.push(`WebGL 없이(cpu) 사진 한 장: ${Date.now() - t}ms`);
  check('cpu 로도 사과 쪽지가 나온다', (await text(page, '.slip-name')) === '사과');
  check('콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await b.close();
});

await group('카메라가 둘 이상이면 카메라 바꾸기', async () => {
  const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream=device-count=2', '--use-fake-ui-for-media-stream'] });
  const { page } = await open(b, 'run.html', { ctxOptions: { viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true, permissions: ['camera'] } });
  await idle(page);
  await page.click('[data-act="camera-on"]');
  await page.waitForSelector('.machine[data-state="camera"]');
  const n = await page.evaluate(async () => (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput').length);
  if (n < 2) { notes.push(`카메라 바꾸기: 가짜 장치가 ${n}개뿐이라 확인하지 못함`); await b.close(); return; }
  check('카메라가 2개면 카메라 바꾸기 단추가 보인다', await acts(page) === `카메라 끄기|카메라 바꾸기|${PICK}`);
  const row = await page.evaluate(() => { const r = [...document.querySelectorAll('.controls button')].map((x) => x.getBoundingClientRect()); return { oneRow: new Set(r.map((x) => Math.round(x.top))).size === 1, minH: Math.min(...r.map((x) => Math.round(x.height))), maxH: Math.max(...r.map((x) => Math.round(x.height))), over: document.documentElement.scrollWidth - window.innerWidth }; });
  check('360px 에서도 단추 셋이 한 줄에 들어간다(44px 이상, 넘침 0)', row.oneRow && row.minH >= 44 && row.over <= 0, JSON.stringify(row));
  const id0 = await page.evaluate(() => document.querySelector('video').srcObject.getVideoTracks()[0].getSettings().deviceId);
  await page.focus('[data-act="switch"]');
  await page.keyboard.press('Enter');
  await page.waitForFunction((old) => { const s = document.querySelector('video').srcObject; return s && s.getVideoTracks()[0].getSettings().deviceId !== old; }, id0);
  await page.waitForTimeout(600);
  check('누르면 다른 카메라로 바뀌고 앞 스트림은 멈춘다', await liveTracks(page) === 1 && await page.locator('.machine').getAttribute('data-state') === 'camera');
  check('키보드로 바꾼 뒤 초점이 카메라 바꾸기 단추에 남는다', await page.evaluate(() => document.activeElement.textContent) === '카메라 바꾸기');
  await b.close();
});

// =====================================================================
// 자세 모델. 분류기는 시험용으로 만든 것(test/fake-model.mjs 의 poseModel), PoseNet 은 앱에 실린 진짜 가중치다.
// 사람은 직접 그린 사람 모양 그림(test/fixtures/person.png)이고, 가짜 카메라도 그 그림을 비춘다.
await group('자세 모델: 공식 라이브러리(TensorFlow.js 1.3.1, pose 0.8.6)와 같은 그림에 같은 확률과 같은 뼈대를 낸다', async () => {
  const b = await chromium.launch();
  // 0 이 아닌 값으로 채운 분류기 둘(답 2개와 답 4개). 분류기에 들어가는 값이 조금만 달라도 확률이 달라진다.
  const models = { POSErand02: poseModel({ seed: 7 }), POSErand04: poseModel({ labels: ['서기', '앉기', '만세', '기울기'], seed: 11 }) };
  const posenetHits = [];
  const setup = async (p) => { for (const [id, files] of Object.entries(models)) await routeModel(p, id, files); await routePosenet(p, posenetHits); };
  const app = await open(b, 'index.html', { setup });
  const official = await open(b, 'test/vendor/official-pose.html', { setup });
  const pictures = ['person', 'empty-room', 'apple', 'orange', 'left-bright', 'blue', 'gray-paper', 'orange-circle'];
  const cases = pictures.flatMap((pic) => [[pic, false], [pic, true]]);
  const ids = Object.keys(models);
  await idle(app.page); // 들머리의 예시 기계(이미지 모델)가 먼저 다 올라온 뒤에 잰다
  const mine = await app.page.evaluate(async ([ids, cases]) => {
    const { loadModel } = await import('./js/model.js');
    const before = tf.memory().numTensors;
    const ms = []; for (const id of ids) ms.push(await loadModel(`tm:${id}`));
    const out = [];
    for (const [pic, flip] of cases) {
      const img = new Image(); img.src = `test/fixtures/${pic}.png`; await img.decode();
      const rs = []; for (const m of ms) rs.push(await m.predict(img, flip));
      out.push({ probs: rs.map((r) => r.probs), pose: rs[0].keypoints && rs[0].keypoints.map((k) => [k.x, k.y, k.score]), lines: rs[0].bones.lines.length });
    }
    const info = { kind: ms[0].kind, size: ms[0].size, backend: ms[0].backend, tensors: tf.memory().numTensors - before };
    for (const m of ms) m.dispose();
    return { out, info, left: tf.memory().numTensors - before };
  }, [ids, cases]);
  const theirs = await official.page.evaluate(async ([ids, cases, TM]) => {
    const ms = []; for (const id of ids) ms.push(await tmPose.load(`${TM}${id}/model.json`, `${TM}${id}/metadata.json`));
    const out = [];
    for (const [pic, flip] of cases) {
      const img = new Image(); img.src = `/test/fixtures/${pic}.png`; await img.decode();
      // 공식 내보내기 예제와 같은 길: tmPose.Webcam(200, 200, flip) 이 그림을 자르고 뒤집어 캔버스에 그린다 → estimatePose → predict
      const cam = new tmPose.Webcam(200, 200, flip);
      cam.webcam = img; cam.canvas = document.createElement('canvas'); cam.canvas.width = cam.canvas.height = 200; cam.update();
      const { pose, posenetOutput } = await ms[0].estimatePose(cam.canvas);
      const probs = []; for (const m of ms) probs.push((await m.predict(posenetOutput)).map((x) => x.probability));
      out.push({ probs, pose: pose ? pose.keypoints.map((k) => [k.position.x / 200, k.position.y / 200, k.score]) : null });
    }
    return { out, tf: tf.version.tfjs, tm: tmPose.version, backend: tf.getBackend() };
  }, [ids, cases, TM]);
  check('공식 쪽은 TensorFlow.js 1.3.1 과 pose 0.8.6 으로 돌았고, PoseNet 은 앱에 실은 것과 같은 파일을 받았다', theirs.tf === '1.3.1' && theirs.tm === '0.8.6' && POSENET_FILES.every((f) => posenetHits.includes(`mobilenet/float/075/${f}`)), `${theirs.tf} ${theirs.tm} ${posenetHits.join(',')}`);
  check('앱 쪽은 자세 모델로 읽었다(200×200, webgl)', mine.info.kind === 'pose' && mine.info.size === 200 && mine.info.backend === 'webgl', JSON.stringify(mine.info));
  let worst = 0; let worstCase = ''; let answers = 0; let total = 0;
  cases.forEach((c, i) => mine.out[i].probs.forEach((p, m) => {
    p.forEach((v, k) => { const d = Math.abs(v - theirs.out[i].probs[m][k]); if (d > worst) { worst = d; worstCase = `${c.join(' ')} ${ids[m]}`; } });
    total++; if (p.indexOf(Math.max(...p)) === theirs.out[i].probs[m].indexOf(Math.max(...theirs.out[i].probs[m]))) answers++;
  }));
  const spread = new Set(mine.out.map((o) => o.probs[1].map((v) => v.toFixed(3)).join(','))).size;
  check(`공식 라이브러리와 확률 차가 0.0005 보다 작고 답이 모두 같다(그림 8 × 뒤집기 2 × 모델 2 = ${total}가지)`, worst < 5e-4 && answers === total, `${worst} @ ${worstCase}, 답 일치 ${answers}/${total}`);
  check('시험용 분류기는 그림마다 다른 확률을 낸다(값이 0 이 아니어서 계산을 가려낸다)', spread >= 8, `서로 다른 확률 ${spread}가지`);
  let both = 0; let neither = 0; let differ = 0; let worstXY = 0; let worstScore = 0;
  cases.forEach((c, i) => {
    const a = mine.out[i].pose; const o = theirs.out[i].pose;
    if (!a && !o) { neither++; return; }
    if (!a || !o) { differ++; return; }
    both++;
    a.forEach((k, j) => { worstXY = Math.max(worstXY, Math.abs(k[0] - o[j][0]), Math.abs(k[1] - o[j][1])); worstScore = Math.max(worstScore, Math.abs(k[2] - o[j][2])); });
  });
  notes.push(`자세 모델을 공식 라이브러리와 견줌(${total}가지): 확률 차 최대 ${worst.toExponential(2)}, 답 일치 ${answers}/${total}, 뼈대는 둘 다 찾음 ${both}·둘 다 없음 ${neither}·어긋남 ${differ}, 관절 자리 차 최대 ${(worstXY * 200).toExponential(2)}px(200px 기준), 점수 차 최대 ${worstScore.toExponential(2)}`);
  check('사람을 찾았는지가 공식과 모두 같다(사람 모양 그림에서는 둘 다 찾고, 다른 그림에서는 둘 다 못 찾는다)', differ === 0 && both === 2 && neither === cases.length - 2, JSON.stringify({ both, neither, differ }));
  check('관절 17개의 자리(200px 기준 0.05px 안)와 점수(0.0005 안)가 공식과 같다', worstXY * 200 < 0.05 && worstScore < 5e-4, `${worstXY * 200}px, ${worstScore}`);
  const at = (pic, flip) => mine.out[cases.findIndex((c) => c[0] === pic && c[1] === flip)];
  // 좌우가 다른 그림(왼쪽 절반만 흰 그림)은 뒤집어 넣으면 분류기에 들어가는 값이 달라진다. 그 달라진 값도 공식과 같다(위의 확률 견주기에 들어 있다).
  const flipGap = Math.max(...at('left-bright', false).probs[1].map((v, k) => Math.abs(v - at('left-bright', true).probs[1][k])));
  check('좌우가 다른 그림은 뒤집어 넣으면 확률이 달라진다(뒤집기가 실제로 입력에 들어간다)', flipGap > 0.01, flipGap);
  check('사람 모양 그림에서 그릴 선이 4개 이상 나온다', at('person', false).lines >= 4, at('person', false).lines);
  check('모델을 놓으면 텐서가 하나도 남지 않는다', mine.info.tensors > 0 && mine.left === 0, `${mine.info.tensors} → ${mine.left}`);
  check('콘솔 오류 0(앱 쪽)', app.errors.length === 0, app.errors.join(' | '));
  await b.close();
});

let poseBrowser = await chromium.launch({ args: fakeCamera('person.mjpeg') });

await group('자세 모델: 링크 넣기, 로딩, 카메라와 뼈대 선, 사진, 끌어다 놓기, 붙여 넣기, 영상, 정리', async () => {
  const hits = [];
  const { ctx, page, errors, outside, requests } = await open(poseBrowser, 'index.html', { ctxOptions: { permissions: ['camera'] }, setup: (p) => routeModel(p, 'POSEstand1', poseModel({ hot: 0 }), hits) });
  await idle(page);
  check('들머리의 예시 기계를 여는 동안에는 자세 쪽 파일을 받지 않는다', requests.filter(isPoseFile).length === 0);
  // 들머리에 자세 모델 링크를 넣으면 도감이 열린다
  await page.fill('#entry-link', `${TM}POSEstand1/`);
  await page.click('#entry-go');
  await viaMake(page);
  await idle(page);
  check('들머리에 자세 모델 링크를 넣으면 조립 화면을 거쳐 그 이름표로 빈 도감이 열린다', (await text(page, 'h1.plate-title')) === '이름 없는 도감' && await page.locator('.cell-name').allTextContents().then((t) => t.join('|') === '서기|앉기'));
  check('주소의 설계서에는 모델 종류가 없다(v1 그대로, 종류는 metadata 로 안다)', await page.evaluate(async () => { const { decodeSpec, readHash } = await import('./js/spec.js'); const s = await decodeSpec(readHash(location.hash)); return s.v === 1 && s.model === 'tm:POSEstand1' && Object.keys(s).sort().join(',') === 'by,items,kind,min,model,title,unsure,v' && s.kind === 'dogam'; }));

  // 설명을 붙인 설계서로 다시 연다
  const packed = await pack(page, tmSpec('POSEstand1', { title: '서기와 앉기 도감', items: POSE_ITEMS }));
  await page.goto('about:blank'); // 주소의 # 뒤만 바뀌면 앱이 스스로 새로 고친다. 그것과 겹치지 않게 빈 쪽을 거쳐 연다.
  hits.length = 0; requests.length = 0;
  await page.goto(`${URL0}run.html#s=${packed}`);
  await idle(page);
  const bar = await page.evaluate(() => window.__bar);
  check('분류기는 티처블 머신 주소에서(metadata, model, model.weights.bin), PoseNet 세 파일은 이 앱에서 받는다', ['metadata.json', 'model.json', 'model.weights.bin'].every((f) => hits.includes(f)) && POSENET_FILES.every((f) => requests.some((u) => u === `${URL0}lib/posenet/mobilenet/float/075/${f}`)) && outside.length === 0, `${hits.join(',')} | ${requests.filter(isPoseFile).join(' ')} | ${outside.join(' ')}`);
  check('진행 표시가 PoseNet 을 받는 동안에도 뒤로 가지 않고 100% 까지 간다', bar.length >= 4 && bar.every((v, i) => i === 0 || v >= bar[i - 1]) && bar.at(-1) === 100 && bar.some((v) => v > 35 && v < 95), bar.join(','));
  check('정직한 한 줄은 자세라고 말한다', (await text(page, '.limit')) === '이 모델은 서기, 앉기 2가지 자세만 배웠습니다. 다른 자세를 해도 이 중 하나로 답합니다.');
  const privacy = await text(page, '.privacy');
  check('개인정보 한 줄은 그대로다(기기 밖으로 보내지 않음, 모델 파일은 구글 서버에서)', privacy.includes('밖으로 보내지 않습니다') && privacy.includes('저장하지도 않습니다') && privacy.includes('모델 파일은 구글 서버에서 받아 옵니다'));
  check('창에 넣는 길은 이미지 모델과 같다(카메라 켜기, 사진·영상 고르기, 끌어다 놓기와 붙여 넣기 안내)', await acts(page, '.window-panel') === `카메라 켜기|${PICK}` && (await text(page, '.panel-tip')).includes('끌어다 놓거나'));
  check('대기 화면에는 뼈대 판이 숨어 있고 비어 있다', await bonesInk(page).then((k) => k.hidden && k.side === 0));
  await countFrames(page);
  const base = await page.evaluate(() => tf.memory().numTensors);
  notes.push(`자세 모델: 계산 장치 ${await page.evaluate(() => tf.getBackend())}, 쉬는 텐서 수 ${base}, 느림 안내 ${await page.locator('[data-note="slow"]').count() ? '보임' : '없음'}`);

  // 카메라
  await page.click('[data-act="camera-on"]');
  await page.waitForSelector('.machine[data-verdict="answer"]', { timeout: 60000 });
  check('사람 모양을 비추면 서기 쪽지가 나오고 도감에 도장이 찍힌다', (await text(page, '.slip-name')) === '서기' && (await text(page, '.slip-text')) === '두 발로 곧게 선 자세입니다.' && (await text(page, '.dogam-count')) === '찾은 것 1 / 2' && await page.locator('.gauge').getAttribute('data-over') === 'true');
  check('자세 모델은 앞카메라를 먼저 청하고, 화면과 입력을 거울처럼 뒤집는다', await page.evaluate(() => window.__gum.asked.at(-1).video.facingMode.ideal) === 'user' && await page.locator('.window').evaluate((w) => w.classList.contains('is-mirror')));
  await page.waitForFunction(() => !document.querySelector('.window-bones').hidden);
  const ink = await bonesInk(page);
  check('창에 뼈대 선이 그려진다(창과 같은 자리, 누르는 것을 막지 않음)', !ink.hidden && ink.side >= 200 && ink.solid > 300 && ink.fits, JSON.stringify(ink));
  check('뼈대 선은 종이색 굵은 선 위에 잉크 가는 선뿐이다(새 색 없음)', ink.paper > 100 && ink.ink > 100 && ink.other === 0, JSON.stringify(ink));
  // 예측마다 다시 그린다: 판을 지워 두면 다음 예측이 다시 채운다
  await page.evaluate(() => { const c = document.querySelector('.window-bones'); c.getContext('2d').clearRect(0, 0, c.width, c.height); });
  await page.waitForFunction(() => { const c = document.querySelector('.window-bones'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4) if (d[i]) return true; return false; }, null, { timeout: 15000 });
  check('예측마다 뼈대를 다시 그린다', true);
  const f0 = await countFrames(page);
  await page.waitForTimeout(10000);
  const f1 = await countFrames(page);
  const m1 = await tensors(page);
  notes.push(`자세 모델 10초 예측: ${f1 - f0}장(초당 ${((f1 - f0) / 10).toFixed(1)}장), 텐서 수 쉬는 값 ${base}, 도는 동안 ${m1.lo}~${m1.hi}`);
  check('10초 예측 뒤 텐서 수가 늘지 않는다(쉬는 값 + 2 이하: 도는 동안에는 결과 텐서 둘이 잠깐 있다)', m1.hi <= base + 2 && f1 - f0 >= 5, `쉬는 값 ${base}, ${JSON.stringify(m1)}, ${f1 - f0}장`);
  await page.click('[data-act="camera-off"]');
  await page.waitForSelector('.machine[data-state="idle"]');
  await page.waitForTimeout(1500); // 돌고 있던 예측 한 장이 끝날 때까지
  check('카메라를 끄면 뼈대를 지우고, 스트림을 멈추고, 텐서를 남기지 않는다', await bonesInk(page).then((k) => k.hidden && k.side === 0) && await liveTracks(page) === 0 && await page.evaluate(() => tf.memory().numTensors) === base && (await text(page, '.gauge-name')) === '아직 본 것이 없습니다');

  // 사진: 뒤집지 않는다. 사람이 없는 사진에는 답을 내지 않는다.
  await page.setInputFiles('input[type=file]', join(FIX, 'person.png'));
  await page.waitForSelector('.machine[data-state="photo"][data-verdict="answer"]', { timeout: 30000 });
  const photoInk = await bonesInk(page);
  check('사진: 서기 쪽지와 뼈대 선, 뒤집지 않는다', (await text(page, '.slip-name')) === '서기' && !photoInk.hidden && photoInk.ink > 100 && await page.locator('.window').evaluate((w) => !w.classList.contains('is-mirror')), JSON.stringify(photoInk));
  await page.setInputFiles('input[type=file]', join(FIX, 'apple.png'));
  await page.waitForSelector('.slip[data-why="nobody"]', { timeout: 30000 });
  const gone = await page.evaluate(() => ({ verdict: document.querySelector('.machine').dataset.verdict, name: document.querySelector('.slip-name').textContent, body: document.querySelector('.slip-text').textContent, gauge: document.querySelector('.gauge-name').textContent, pct: document.querySelector('.gauge-pct').textContent, over: document.querySelector('.gauge').dataset.over, fill: document.querySelector('.gauge-fill').style.width, hatch: getComputedStyle(document.querySelector('.gauge-hatch')).backgroundImage.includes('repeating-linear-gradient'), count: document.querySelector('.dogam-count').textContent }));
  check('사람이 없는 사진: 분류기가 99%로 답해도 답 쪽지를 내지 않고 모르겠어요 쪽지에 서 달라는 안내를 적는다', gone.verdict === 'unsure' && gone.name === '모르겠어요' && gone.body === NOBODY, JSON.stringify(gone));
  check('그때 확신 눈금은 빈 채로 잉크 빗금만 남고(숫자 없음), 도감 도장도 늘지 않는다', gone.gauge === '사람이 보이지 않습니다' && gone.pct === '' && gone.over === 'none' && gone.fill === '0%' && gone.hatch && gone.count === '찾은 것 1 / 2', JSON.stringify(gone));
  check('사람이 없으면 뼈대 판도 비운다', await bonesInk(page).then((k) => k.hidden && k.side === 0));

  // 끌어다 놓기와 붙여 넣기
  const person = await transfer(page, [PERSON_FILE]);
  await fire(page, '.window', 'dragover', person);
  check('사람 모양 그림을 끌어다 놓으면 받는다', await fire(page, '.window', 'drop', person) === true);
  await page.waitForSelector('.machine[data-state="photo"][data-verdict="answer"]', { timeout: 30000 });
  check('끌어다 놓은 그림: 서기 쪽지와 뼈대 선', (await text(page, '.slip-name')) === '서기' && await bonesInk(page).then((k) => k.ink > 100) && await blobs(page) === 0);
  await page.setInputFiles('input[type=file]', join(FIX, 'apple.png'));
  await page.waitForSelector('.slip[data-why="nobody"]', { timeout: 30000 });
  await fire(page, 'body', 'paste', await transfer(page, [PERSON_FILE]));
  await page.waitForSelector('.machine[data-state="photo"][data-verdict="answer"]', { timeout: 30000 });
  check('붙여 넣은 그림: 서기 쪽지와 뼈대 선', (await text(page, '.slip-name')) === '서기' && await bonesInk(page).then((k) => k.ink > 100));

  // 영상: 사람 모양 2.5초 다음 빈 벽 3초
  await page.setInputFiles('input[type=file]', join(FIX, 'person-then-empty.webm'));
  await page.waitForSelector('.machine[data-state="video"]');
  await watchSlips(page);
  await page.waitForSelector('.machine[data-state="video"][data-verdict="answer"]', { timeout: 20000 });
  check('영상의 앞부분(사람 모양)에 서기 쪽지와 뼈대 선, 뒤집지 않는다', (await text(page, '.slip-name')) === '서기' && await bonesInk(page).then((k) => k.ink > 100) && await page.locator('.window').evaluate((w) => !w.classList.contains('is-mirror')));
  await page.waitForSelector('.slip[data-why="nobody"]', { timeout: 20000 });
  check('영상에서 사람이 사라지면 모르겠어요 쪽지로 바뀌고 뼈대가 지워진다', (await text(page, '.slip-text')) === NOBODY && await bonesInk(page).then((k) => k.hidden && k.side === 0));
  await page.waitForFunction(() => document.querySelector('video').ended, null, { timeout: 20000 });
  await page.waitForTimeout(800);
  const slips = await page.evaluate(() => window.__slips);
  check('쪽지는 살펴보는 중, 서기, 모르겠어요 차례로 한 번씩 바뀐다', slips.join('>') === '살펴보고 있습니다>서기>모르겠어요', slips.join('>'));
  await page.click('[data-act="close"]');
  await page.waitForSelector('.machine[data-state="idle"]');
  await page.waitForTimeout(600);
  check('영상을 닫으면 blob 주소, 스트림, 텐서, 뼈대가 남지 않는다', await blobs(page) === 0 && await liveTracks(page) === 0 && await page.evaluate(() => tf.memory().numTensors) === base && await bonesInk(page).then((k) => k.hidden && k.side === 0));

  // 카메라를 켠 채로 다른 쪽으로 떠나면(pagehide) 스트림을 놓는다
  await page.click('[data-act="camera-on"]');
  await page.waitForSelector('.machine[data-state="camera"]');
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await page.waitForTimeout(1500);
  check('쪽을 떠날 때 카메라와 뼈대, 텐서를 놓는다', await liveTracks(page) === 0 && await bonesInk(page).then((k) => k.hidden) && await page.evaluate(() => tf.memory().numTensors) === base);
  check('티처블 머신 주소 말고는 나간 요청이 없다(PoseNet 을 구글 서버에서 받지 않는다)', outside.length === 0, outside.join(' '));
  check('콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await ctx.close();
});

await group('자세 모델 첫 화면: 카메라를 켠 직후 창과 확신 눈금 막대, 쪽지 이름이 스크롤 없이 들어온다(기준 화면 5개)', async () => {
  for (const [w, h] of SCREENS) {
    const narrow = w < 700;
    const { ctx, page } = await open(poseBrowser, 'index.html', { ctxOptions: { viewport: { width: w, height: h }, hasTouch: narrow, isMobile: narrow, permissions: ['camera'] }, setup: (p) => routeModel(p, 'POSEstand1', poseModel({ hot: 0 })) });
    const packed = await pack(page, tmSpec('POSEstand1', { title: '서기와 앉기 도감', items: POSE_ITEMS }));
    await page.goto(`${URL0}run.html#s=${packed}`);
    await idle(page);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(150);
    const before = await page.evaluate(() => { const p = document.querySelector('.window-panel'); return { side: Math.round(document.querySelector('.window').getBoundingClientRect().width), spill: p.scrollHeight - p.clientHeight }; });
    await page.click('[data-act="camera-on"]');
    await page.waitForSelector('.machine[data-verdict="answer"]', { timeout: 60000 });
    await page.waitForFunction(() => !document.querySelector('.window-bones').hidden);
    await page.waitForTimeout(250);
    const m = await page.evaluate(() => {
      const b = (s) => Math.round(document.querySelector(s).getBoundingClientRect().bottom);
      const win = document.querySelector('.window').getBoundingClientRect();
      return { ih: window.innerHeight, sy: window.scrollY, top: Math.round(win.top), side: Math.round(win.width), track: b('.gauge-track'), name: b('.slip-name'), over: document.documentElement.scrollWidth - window.innerWidth, slow: document.querySelectorAll('[data-note="slow"]').length };
    });
    notes.push(`자세 ${w}×${h}: 창 ${m.side}px, 눈금 막대 아래 끝 ${m.track}px, 쪽지 이름 아래 끝 ${m.name}px (화면 높이 ${m.ih}px)${m.slow ? ', 느림 안내 보임' : ''}`);
    check(`자세 ${w}×${h}: 창 위 끝이 보이고 눈금 막대와 쪽지 이름의 아래 끝이 화면 안, 가로 넘침 0`, m.sy === 0 && m.top >= 0 && m.track <= m.ih && m.name <= m.ih && m.over <= 0, JSON.stringify(m));
    check(`자세 ${w}×${h}: 창은 200px 이상이고 대기 화면의 단추가 창 안에 다 들어간다`, m.side >= 200 && before.spill <= 0 && (m.slow > 0 || m.side === before.side), JSON.stringify({ before, after: m.side }));
    await ctx.close();
  }
});
await poseBrowser.close();

await group('자세 모델: 사람이 안 보일 때(사과를 비추는 카메라)와 확신이 낮을 때', async () => {
  const b = await chromium.launch({ args: fakeCamera('apple.mjpeg') });
  const { ctx, page, errors } = await open(b, 'index.html', { ctxOptions: { permissions: ['camera'] }, setup: async (p) => { await routeModel(p, 'POSEstand1', poseModel({ hot: 0 })); await routeModel(p, 'POSEflat01', poseModel({ hot: 0, bias: 0 })); } });
  const mine = '만든 사람이 쓴 모름 문구입니다.';
  await page.goto(`${URL0}run.html#s=${await pack(page, tmSpec('POSEstand1', { items: POSE_ITEMS, unsure: mine }))}`);
  await idle(page);
  await page.click('[data-act="camera-on"]');
  await page.waitForSelector('.machine[data-state="camera"]');
  const t0 = Date.now();
  await watchSlips(page);
  await page.waitForSelector('.slip[data-why="nobody"]', { timeout: 30000 });
  const waited = Date.now() - t0;
  await page.waitForTimeout(2500);
  const slips = await page.evaluate(() => window.__slips);
  notes.push(`사람이 안 보일 때: 카메라를 켜고 ${waited}ms 뒤에 안내 쪽지`);
  check('사람이 안 보이면 분류기가 99%로 답해도 답 쪽지가 한 번도 나오지 않는다', !slips.includes('서기') && slips.at(-1) === '모르겠어요' && (await text(page, '.dogam-count')) === '찾은 것 0 / 2', slips.join('>'));
  check('약 1초 뒤에 모르겠어요 쪽지에 서 달라는 안내가 나온다(만든 사람의 모름 문구 대신)', waited >= 800 && (await text(page, '.slip-text')) === NOBODY && await page.locator('.machine').getAttribute('data-verdict') === 'unsure', `${waited}ms ${await text(page, '.slip-text')}`);
  check('확신 눈금은 빈 채로 빗금만 남고, 뼈대 판은 비어 있다', (await text(page, '.gauge-name')) === '사람이 보이지 않습니다' && (await text(page, '.gauge-pct')) === '' && await page.locator('.gauge').getAttribute('data-over') === 'none' && await bonesInk(page).then((k) => k.hidden));
  const renders = await page.evaluate(() => window.__slipRenders);
  await page.waitForTimeout(2000);
  check('같은 안내를 프레임마다 다시 읽어 주지 않는다', await page.evaluate(() => window.__slipRenders) === renders);
  // 사람이 보이면 바로 돌아온다
  await page.setInputFiles('input[type=file]', join(FIX, 'person.png'));
  await page.waitForSelector('.machine[data-state="photo"][data-verdict="answer"]', { timeout: 30000 });
  check('사람 모양 사진을 넣으면 서기 쪽지로 돌아온다', (await text(page, '.slip-name')) === '서기' && await page.locator('.slip').getAttribute('data-why') === null);

  // 사람은 보이는데 확신이 낮을 때: 자세 모델의 모름 문구
  const flat = await pack(page, tmSpec('POSEflat01', { items: POSE_ITEMS }));
  await page.goto('about:blank');
  await page.goto(`${URL0}run.html#s=${flat}`);
  await idle(page);
  await page.setInputFiles('input[type=file]', join(FIX, 'person.png'));
  await page.waitForSelector('.machine[data-verdict="unsure"]', { timeout: 30000 });
  check('사람은 보이는데 확신이 낮으면 자세에 맞는 모름 문구와 50% 눈금이 나온다(뼈대 선은 그대로 보인다)', (await text(page, '.slip-text')).includes('배운 자세 가운데 하나를') && (await text(page, '.gauge-pct')) === '50%' && await page.locator('.slip').getAttribute('data-why') === null && await bonesInk(page).then((k) => k.ink > 100), await text(page, '.slip-text'));
  check('콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await ctx.close();
  await b.close();
});

await group('자세 모델: WebGL 이 없는 느린 기기', async () => {
  const b = await chromium.launch({ args: ['--use-gl=disabled'] });
  const { page, errors } = await open(b, 'index.html', { setup: (p) => routeModel(p, 'POSEstand1', poseModel({ hot: 0 })) });
  await page.goto(`${URL0}run.html#s=${await pack(page, tmSpec('POSEstand1', { items: POSE_ITEMS }))}`);
  await page.waitForSelector('.machine[data-state="idle"]', { timeout: 120000 });
  const backend = await page.evaluate(() => tf.getBackend());
  check('느린 기기에서는 자세를 읽는 데 시간이 걸린다고 한 줄로 알린다', backend === 'cpu' && (await text(page, '[data-note="slow"]')) === '이 기기에서는 자세를 읽는 데 시간이 걸립니다. 천천히 움직여 주세요.' && await page.locator('.note').count() === 1, backend);
  const t = Date.now();
  await page.setInputFiles('input[type=file]', join(FIX, 'person.png'));
  await page.waitForSelector('.machine[data-verdict="answer"]', { timeout: 120000 });
  notes.push(`WebGL 없이(cpu) 자세 사진 한 장: ${Date.now() - t}ms`);
  check('cpu 로도 서기 쪽지와 뼈대 선이 나온다', (await text(page, '.slip-name')) === '서기' && await bonesInk(page).then((k) => k.ink > 100));
  check('콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await b.close();
});

await group('자세 모델 첫 화면, 느림 알림 줄이 떠 있을 때: 카메라를 켠 직후 창과 확신 눈금 막대, 쪽지 이름이 스크롤 없이 들어온다(기준 화면 5개, WebGL 없음)', async () => {
  const b = await chromium.launch({ args: [...fakeCamera('person.mjpeg'), '--use-gl=disabled'] });
  for (const [w, h] of SCREENS) {
    const narrow = w < 700;
    const { ctx, page, errors } = await open(b, 'index.html', { ctxOptions: { viewport: { width: w, height: h }, hasTouch: narrow, isMobile: narrow, permissions: ['camera'] }, setup: (p) => routeModel(p, 'POSEstand1', poseModel({ hot: 0 })) });
    await page.goto(`${URL0}run.html#s=${await pack(page, tmSpec('POSEstand1', { title: '서기와 앉기 도감', items: POSE_ITEMS }))}`);
    await page.waitForSelector('.machine[data-state="idle"]', { timeout: 120000 });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(150);
    const before = await page.evaluate(() => { const p = document.querySelector('.window-panel'); return { side: Math.round(document.querySelector('.window').getBoundingClientRect().width), spill: p.scrollHeight - p.clientHeight, slow: document.querySelectorAll('[data-note="slow"]').length }; });
    await page.click('[data-act="camera-on"]');
    await page.waitForSelector('.machine[data-state="camera"][data-verdict="answer"]', { timeout: 120000 });
    await page.waitForTimeout(250);
    const m = await page.evaluate(() => {
      const bottom = (s) => Math.round(document.querySelector(s).getBoundingClientRect().bottom);
      const win = document.querySelector('.window').getBoundingClientRect();
      return { ih: window.innerHeight, sy: window.scrollY, top: Math.round(win.top), side: Math.round(win.width), track: bottom('.gauge-track'), name: bottom('.slip-name'), over: document.documentElement.scrollWidth - window.innerWidth, notes: document.querySelectorAll('.note').length, slow: document.querySelectorAll('[data-note="slow"]').length };
    });
    notes.push(`자세(느림 알림) ${w}×${h}: 창 ${m.side}px, 눈금 막대 아래 끝 ${m.track}px, 쪽지 이름 아래 끝 ${m.name}px (화면 높이 ${m.ih}px, 알림 줄 ${m.notes})`);
    check(`자세(느림 알림) ${w}×${h}: 알림 줄이 떠 있어도 창 위 끝이 보이고 눈금 막대와 쪽지 이름의 아래 끝이 화면 안, 가로 넘침 0`, before.slow === 1 && m.slow === 1 && m.notes === 1 && m.sy === 0 && m.top >= 0 && m.track <= m.ih && m.name <= m.ih && m.over <= 0, JSON.stringify(m));
    check(`자세(느림 알림) ${w}×${h}: 창은 200px 이상이고 켜기 전과 크기가 같고, 대기 화면의 단추가 창 안에 다 들어간다`, m.side >= 200 && m.side === before.side && before.spill <= 0 && errors.length === 0, JSON.stringify({ before, after: m.side, errors }));
    await ctx.close();
  }
  await b.close();
});

// =====================================================================
// 소리 모델. 마이크는 크로미움의 가짜 장치이고, 들려주는 소리는 직접 만든 사인파와 잡음, 무음뿐이다(tools/make_sounds.mjs).
const SND = await writeSounds(await mkdtemp(join(tmpdir(), 'ssmo-sounds-')));
const fakeMic = (file, ...more) => ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${file}`, ...more];
const isSoundFile = (u) => /model-audio\.js|speech-commands/.test(u);
const SOUND_ITEMS = [{ label: '배경 소음' }, { label: '낮은 삐', name: '낮은 삐', text: '낮게 삐 하고 우는 소리입니다.' }, { label: '높은 삐' }];
const soundSpec = (id, over = {}) => tmSpec(id, { title: '삐 소리 도감', items: SOUND_ITEMS, ...over });
/** 만든 소리 장치(AudioContext)를 모두 적어 둔다. rate 를 주면 그 표본화 주파수로 만든다(기기마다 다른 마이크 설정 흉내). */
const watchAudio = (page, rate = 0) => page.addInitScript((rate) => {
  window.__acs = [];
  const Real = window.AudioContext;
  if (!Real) return;
  window.AudioContext = class extends Real { constructor(o) { super(rate ? { ...o, sampleRate: rate } : o); window.__acs.push(this); } };
}, rate);
const audioStates = (page) => page.evaluate(() => window.__acs.map((c) => c.state).join(','));
/** 소리 그림에 그려진 것: 숨김 여부, 칸 수, 종이색과 잉크색, 두 색을 섞은 색(mix), 그 밖의 색(other)의 수, 가장 진한 줄(아래에서부터 센 칸), 창과 같은 자리인가. */
const soundInk = (page) => page.evaluate(() => {
  const c = document.querySelector('.window-sound');
  const out = { hidden: c.hidden, w: c.width, h: c.height, paper: 0, ink: 0, mix: 0, other: 0, darkRow: -1, fits: false };
  if (!c.width) return out;
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  const rows = new Float64Array(c.height);
  for (let i = 0; i < d.length; i += 4) {
    const t = (242 - d[i]) / 220;
    rows[Math.floor(i / 4 / c.width)] += t;
    if (d[i] === 242 && d[i + 1] === 244 && d[i + 2] === 241) out.paper++;
    else if (d[i] === 22 && d[i + 1] === 38 && d[i + 2] === 74) out.ink++;
    else if (d[i + 3] === 255 && t >= -0.02 && t <= 1.02 && Math.abs(244 - 206 * t - d[i + 1]) <= 3 && Math.abs(241 - 167 * t - d[i + 2]) <= 3) out.mix++; else out.other++;
  }
  let top = 0; for (let y = 1; y < rows.length; y++) if (rows[y] > rows[top]) top = y;
  out.darkRow = c.height - 1 - top;
  const a = c.getBoundingClientRect(); const w = document.querySelector('.window');
  out.fits = Math.abs(a.width - w.clientWidth) < 1 && Math.abs(a.height - w.clientHeight) < 1;
  return out;
});
/** 답 쪽지와 눈금에 차례로 나온 것을 시각과 함께 적어 둔다. */
const watchSound = (page) => page.evaluate(() => {
  window.__heard = []; let last = '';
  const note = () => {
    const m = document.querySelector('.machine');
    const now = { t: Math.round(performance.now()), verdict: m.dataset.verdict, slip: document.querySelector('.slip-name, .slip-wait')?.textContent ?? '', gauge: document.querySelector('.gauge-name').textContent, over: document.querySelector('.gauge').dataset.over };
    const key = `${now.verdict}|${now.slip}|${now.gauge}|${now.over}`;
    if (key !== last) { last = key; window.__heard.push(now); }
  };
  note();
  new MutationObserver(note).observe(document.querySelector('.machine'), { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-verdict', 'data-over'] });
});
const slipsHeard = (page) => page.evaluate(() => window.__heard.map((x) => x.slip).filter((s, i, all) => s !== all[i - 1]));
const openSound = async (b, id, files, spec, options = {}) => {
  const opened = await open(b, 'index.html', { ...options, setup: async (p) => { await watchAudio(p, options.rate); await routeModel(p, id, files, options.hits); if (options.setup) await options.setup(p); } });
  const packed = await pack(opened.page, spec);
  await opened.page.goto('about:blank');
  opened.requests.length = 0;
  await opened.page.goto(`${URL0}run.html#s=${packed}`);
  await idle(opened.page);
  return opened;
};

let micBrowser = await chromium.launch({ args: fakeMic(SND.tour) });

await group('소리 모델 동등성: 공식 라이브러리(TensorFlow.js 1.3.1, speech-commands 0.4.0)와 같은 소리 그림에 같은 확률을 낸다', async () => {
  const pictures = makeSpectrograms();
  const raw = pictures.map((x) => Array.from(x.data)); const pre = pictures.map((x) => Array.from(normalize64(x.data)));
  let worst = 0; let cases = 0;
  for (const [id, labels, seed] of [['AUDIOpar01', ['_background_noise_', '가', '나', '다'], 1], ['AUDIOpar02', ['Background Noise', '종', '박수', '휘파람', '북', '물소리', '바람', '문'], 2]]) {
    const files = audioModel({ labels, seed });
    const app = await open(micBrowser, 'index.html', { setup: (p) => routeModel(p, id, files) });
    const off = await open(micBrowser, 'test/vendor/official-audio.html', { setup: (p) => routeModel(p, id, files) });
    await idle(app.page);
    for (const backend of ['webgl', 'cpu']) {
      const mine = await app.page.evaluate(async ([id, backend, raw, pre]) => {
        await tf.setBackend(backend); await tf.ready();
        const before = tf.memory().numTensors;
        const m = await (await import('./js/model.js')).loadModel(`tm:${id}`);
        const a = []; const b = [];
        for (const x of pre) a.push(await m.classifyRaw(new Float32Array(x)));
        for (const x of raw) b.push(await m.classify(new Float32Array(x)));
        const held = tf.memory().numTensors;
        for (const x of raw.slice(0, 6)) await m.classify(new Float32Array(x));
        const out = { backend: tf.getBackend(), version: tf.version.tfjs, eps: m.epsilon, labels: m.labels, shape: [m.numFrames, m.numBins], a, b, leak: tf.memory().numTensors - held };
        m.dispose();
        out.left = tf.memory().numTensors - before;
        return out;
      }, [id, backend, raw, pre]);
      const theirs = await off.page.evaluate(async ([base, backend, raw, pre]) => {
        await tf.setBackend(backend); await tf.ready();
        const rec = speechCommands.create('BROWSER_FFT', undefined, `${base}model.json`, `${base}metadata.json`);
        await rec.ensureModelLoaded();
        const shape = rec.modelInputShape().slice(1); const EPS = tf.backend().epsilon();
        // speech-commands 0.4.0 의 normalize(dist/browser_fft_utils.js)를 그대로 옮긴 것
        const normalize = (x) => tf.tidy(() => { const { mean, variance } = tf.moments(x); return x.sub(mean).div(variance.sqrt().add(EPS)); });
        const a = []; const b = [];
        for (const x of pre) a.push(Array.from((await rec.recognize(new Float32Array(x))).scores));
        for (const x of raw) { const t = tf.tensor(new Float32Array(x), [1].concat(shape)); const n = normalize(t); b.push(Array.from((await rec.recognize(n)).scores)); tf.dispose([t, n]); }
        return { backend: tf.getBackend(), version: `${tf.version.tfjs}+${speechCommands.version}`, eps: EPS, labels: rec.wordLabels(), shape, a, b };
      }, [`${TM}${id}/`, backend, raw, pre]);
      const gap = (x, y) => { let d = 0; let same = 0; x.forEach((p, i) => { p.forEach((v, k) => { d = Math.max(d, Math.abs(v - y[i][k])); }); if (p.indexOf(Math.max(...p)) === y[i].indexOf(Math.max(...y[i]))) same++; }); return { d, same }; };
      const A = gap(mine.a, theirs.a); const B = gap(mine.b, theirs.b);
      const tops = new Set(mine.b.map((p) => p.indexOf(Math.max(...p)))); const peak = mine.b.map((p) => Math.max(...p));
      worst = Math.max(worst, A.d, B.d); cases += raw.length * 2;
      const where = `${labels.length}가지 모델, ${backend}`;
      check(`${where}: 앱은 4.22.0, 공식은 1.3.1+0.4.0 으로 같은 계산 장치에서 돌고, 이름표와 입력 크기, epsilon 이 같다`, mine.version === '4.22.0' && theirs.version === '1.3.1+0.4.0' && mine.backend === backend && theirs.backend === backend && JSON.stringify(mine.labels) === JSON.stringify(theirs.labels) && theirs.shape.join() === '43,232,1' && mine.shape.join() === '43,232' && mine.eps === theirs.eps, JSON.stringify([mine.version, theirs.version, mine.backend, theirs.backend, mine.eps, theirs.eps]));
      check(`${where}: 미리 정규화한 소리 그림 24장의 확률 차가 0.00001 아래이고 가장 높은 답이 모두 같다`, A.d < 1e-5 && A.same === raw.length, `${A.d.toExponential(2)} ${A.same}/${raw.length}`);
      check(`${where}: 정규화까지 포함해도 확률 차가 0.00001 아래이고 가장 높은 답이 모두 같다`, B.d < 1e-5 && B.same === raw.length && mine.b.flat().every((v) => v === v), `${B.d.toExponential(2)} ${B.same}/${raw.length}`);
      check(`${where}: 시험이 헛돌지 않는다(답이 두 가지 이상으로 갈리고 확률이 그림마다 다르다)`, tops.size >= 2 && Math.max(...peak) - Math.min(...peak) > 0.05, `${[...tops]} ${Math.min(...peak).toFixed(3)}~${Math.max(...peak).toFixed(3)}`);
      check(`${where}: 분류를 되풀이해도 텐서가 늘지 않고, 모델을 놓으면 모두 돌아온다`, mine.leak === 0 && mine.left === 0, JSON.stringify([mine.leak, mine.left]));
    }
    check(`${labels.length}가지 모델: 양쪽 모두 콘솔 오류 0`, app.errors.length === 0 && off.errors.length === 0, [...app.errors, ...off.errors].join(' | '));
    await app.ctx.close(); await off.ctx.close();
  }
  notes.push(`소리 동등성: ${cases}번 견준 확률의 최대 차 ${worst.toExponential(2)}`);
});

await group('소리 모델 대본 시험: 같은 프레임을 받은 공식 listen 과 앱의 listen 이 같은 때에 같은 확률을 알린다', async () => {
  const labels = ['_background_noise_', '_unknown_', '종', '박수', '휘파람'];
  const script = [11, 330, [[60, 71], [200, 203]], 8]; // 씨앗, 프레임 수, 무음 구간, 타이머 간격(ms)
  const OPTIONS = {
    '티처블 머신 예시 코드의 설정': { probabilityThreshold: 0.75, invokeCallbackOnNoiseAndUnknown: true, overlapFactor: 0.5 },
    '공식 기본 설정': { probabilityThreshold: 0, invokeCallbackOnNoiseAndUnknown: false, overlapFactor: 0.5 },
    '앱의 설정(모든 창)': { probabilityThreshold: 0, invokeCallbackOnNoiseAndUnknown: true, overlapFactor: 0.5 },
    '겹침 0.75, 문턱 0.4': { probabilityThreshold: 0.4, invokeCallbackOnNoiseAndUnknown: true, overlapFactor: 0.75 },
  };
  let worst = 0; let total = 0; const counts = {};
  // 값이 다른 두 모델로 본다: 하나는 문턱에 걸리는 창이 있고, 다른 하나는 배경 소음이 가장 높은 창이 있다.
  for (const [id, seed] of [['AUDIOscr01', 3], ['AUDIOscr02', 4]]) {
    const files = audioModel({ labels, seed });
    const app = await open(micBrowser, 'index.html', { setup: (p) => routeModel(p, id, files) });
    const off = await open(micBrowser, 'test/vendor/official-audio.html', { setup: (p) => routeModel(p, id, files) });
    await idle(app.page);
    await app.page.evaluate(scriptAnalyser, script); await off.page.evaluate(scriptAnalyser, script);
    // 두 쪽이 그림 계산 장치를 같이 쓴다. 준비 계산을 먼저 끝내 둔다(안 그러면 첫 회에 계산이 밀린다).
    await app.page.evaluate(async (id) => { window.__m = await (await import('./js/model.js')).loadModel(`tm:${id}`); await window.__m.classify(new Float32Array(43 * 232).fill(-50)); }, id);
    await off.page.evaluate(async (base) => { window.__rec = speechCommands.create('BROWSER_FFT', undefined, `${base}model.json`, `${base}metadata.json`); await window.__rec.ensureModelLoaded(); await window.__rec.recognize(new Float32Array(43 * 232)); }, `${TM}${id}/`);
    for (const [name, option] of Object.entries(OPTIONS)) {
      const mine = await app.page.evaluate(async (option) => {
        window.__script.reset(); const got = []; const before = tf.memory().numTensors;
        // skipPadded: 앱은 앞을 0 으로 채운 첫 창을 알리지 않는다. 공식과 견줄 때는 그 창도 알리게 한다.
        const h = await window.__m.listen((w) => got.push({ probs: w.probs, data: Array.from(w.data) }), { ...option, skipPadded: false });
        await window.__script.done();
        const stats = h.stats(); await h.stop();
        return { got, stats, leak: tf.memory().numTensors - before };
      }, option).catch((e) => ({ error: e.message }));
      const theirs = await off.page.evaluate(async (option) => {
        window.__script.reset(); const got = [];
        await window.__rec.listen(async (r) => { got.push({ probs: Array.from(r.scores), data: Array.from(r.spectrogram.data) }); }, { includeSpectrogram: true, ...option });
        await window.__script.done();
        await window.__rec.stopListening();
        return { got };
      }, option);
      const where = `모델 ${seed - 2}, ${name}`;
      if (mine.error) { check(`${where}: 앱 쪽이 끝까지 돈다`, false, mine.error); continue; }
      let d = 0; let pictures = 0; let same = 0; const n = Math.min(mine.got.length, theirs.got.length);
      for (let k = 0; k < n; k++) {
        mine.got[k].probs.forEach((v, j) => { d = Math.max(d, Math.abs(v - theirs.got[k].probs[j])); });
        if (mine.got[k].data.every((v, j) => v === theirs.got[k].data[j])) pictures++;
        if (mine.got[k].probs.indexOf(Math.max(...mine.got[k].probs)) === theirs.got[k].probs.indexOf(Math.max(...theirs.got[k].probs))) same++;
      }
      worst = Math.max(worst, d); total += n; counts[`${seed}:${name}`] = mine.got.length;
      check(`${where}: 알린 횟수가 같고(${theirs.got.length}번), 창마다 소리 그림이 한 칸도 다르지 않고, 확률 차가 0.00001 아래다`, mine.got.length === theirs.got.length && pictures === n && same === n && d < 1e-5, `앱 ${mine.got.length} 공식 ${theirs.got.length} 그림 ${pictures}/${n} 답 ${same}/${n} 차 ${d.toExponential(2)}`);
      check(`${where}: 무음 프레임 14개를 버리고, 밀린 창이 없고, 텐서가 늘지 않는다`, mine.stats.skipped >= 14 && mine.stats.frames === 316 && mine.stats.dropped === 0 && mine.leak === 0, JSON.stringify([mine.stats, mine.leak]));
    }
    check(`모델 ${seed - 2}: 양쪽 모두 콘솔 오류 0`, app.errors.length === 0 && off.errors.length === 0, [...app.errors, ...off.errors].join(' | '));
    await app.ctx.close(); await off.ctx.close();
  }
  const all = '앱의 설정(모든 창)';
  check('시험이 헛돌지 않는다: 문턱에 걸려 빠진 창과 배경 소음이라 빠진 창이 실제로 있고, 모든 창을 받으면 14번이다', counts[`3:${all}`] === 14 && counts[`4:${all}`] === 14 && counts['3:티처블 머신 예시 코드의 설정'] > 0 && counts['3:티처블 머신 예시 코드의 설정'] < 14 && counts['4:공식 기본 설정'] > 0 && counts['4:공식 기본 설정'] < 14 && total > 60, JSON.stringify(counts));
  notes.push(`소리 대본: 알림 ${total}번의 확률 최대 차 ${worst.toExponential(2)}`);
});

await group('소리 모델: 링크 넣기, 로딩, 마이크 켜기, 소리 그림, 답 쪽지, 조용한 상태, 모름, 끄기와 정리, 탭 가림', async () => {
  const hits = [];
  const { ctx, page, errors, outside, requests } = await open(micBrowser, 'index.html', { ctxOptions: { permissions: ['microphone'] }, setup: async (p) => { await watchAudio(p); await routeModel(p, 'TONEmodel1', toneModel(), hits); } });
  await idle(page);
  check('들머리의 예시 기계를 여는 동안에는 소리 쪽 파일을 받지 않고 마이크도 묻지 않는다', requests.filter(isSoundFile).length === 0 && await page.evaluate(() => window.__gum.calls === 0 && window.__acs.length === 0));
  await page.fill('#entry-link', `${TM}TONEmodel1/`);
  await page.click('#entry-go');
  await viaMake(page);
  await idle(page);
  check('들머리에 소리 모델 링크를 넣으면 조립 화면을 거쳐 그 이름표로 빈 도감이 열린다(배경 소음은 찾을 칸이 아니다)', (await text(page, 'h1.plate-title')) === '이름 없는 도감' && await page.locator('.cell-name').allTextContents().then((t) => t.join('|') === '낮은 삐|높은 삐') && (await text(page, '.dogam-count')) === '찾은 것 0 / 2');
  check('주소의 설계서는 v1 그대로다(모델 종류는 없다. 조립 화면이 이름표로 짐작한 배경 소음을 quiet 로 적어 준다)', await page.evaluate(async () => { const { decodeSpec, readHash } = await import('./js/spec.js'); const s = await decodeSpec(readHash(location.hash)); return s.v === 1 && s.model === 'tm:TONEmodel1' && Object.keys(s).sort().join(',') === 'by,items,kind,min,model,quiet,title,unsure,v' && s.quiet === '배경 소음' && s.items.map((i) => i.label).join('|') === '배경 소음|낮은 삐|높은 삐'; }));

  const packed = await pack(page, soundSpec('TONEmodel1'));
  await page.goto('about:blank');
  hits.length = 0; requests.length = 0;
  await page.goto(`${URL0}run.html#s=${packed}`);
  await idle(page);
  check('모델 파일 셋은 티처블 머신 주소에서 받고, 소리 모듈은 이 앱에서 한 번 받는다. 자세 쪽 파일은 받지 않는다', ['metadata.json', 'model.json', 'model.weights.bin'].every((f) => hits.includes(f)) && requests.filter((u) => u === `${URL0}js/model-audio.js`).length === 1 && requests.filter(isPoseFile).length === 0 && outside.length === 0, `${hits.join(',')} | ${outside.join(' ')}`);
  check('창에 넣는 길은 마이크 하나다(카메라, 사진·영상 고르기, 끌어다 놓기 안내가 없다)', await acts(page, '.window-panel') === '마이크 켜기' && await page.locator('.panel-tip').count() === 0 && (await text(page, '.panel-msg')) === '모델은 소리를 약 1초씩 듣습니다' && !(await visible(page, '.controls')));
  check('정직한 한 줄은 소리라고 말하고 배경 소음은 세지 않는다', (await text(page, '.limit')) === '이 모델은 낮은 삐, 높은 삐 2가지 소리만 배웠습니다. 다른 소리를 들어도 이 중 하나로 답합니다.');
  check('개인정보 한 줄: 마이크 소리는 이 기기 안에서만 쓰고 보내거나 저장하지 않는다', (await text(page, '.privacy')) === '마이크 소리는 이 기기 안에서만 쓰고 어디에도 보내거나 저장하지 않습니다. 이 기기에 남는 것은 찾은 답의 이름뿐입니다. 모델 파일은 구글 서버에서 받아 옵니다.');
  check('대기 화면의 말이 소리에 맞다(눈금, 쪽지, 조용한 답 설명)', (await text(page, '.gauge-name')) === '아직 들은 것이 없습니다' && (await text(page, '.slip-text')) === '마이크를 켜면 여기로 답 쪽지가 나옵니다.' && (await text(page, '.gauge-help')).endsWith("가장 높은 답이 '배경 소음'일 때는 조용한 것으로 보고 쪽지를 내지 않습니다."));
  check('모델의 생각 모두 보기에는 배경 소음까지 세 줄이 다 있다', await page.locator('.row-name').allTextContents().then((t) => t.join('|') === '배경 소음|낮은 삐|높은 삐'));
  check('누르기 전에는 마이크를 묻지 않고 소리 장치도 만들지 않는다', await page.evaluate(() => window.__gum.calls === 0 && window.__acs.length === 0));
  const resting = await tensors(page);

  // 파일을 떨어뜨리거나 붙여 넣으면 한 문장으로 알린다
  const dt = await transfer(page, [APPLE_FILE]);
  const over = await fire(page, '.window', 'dragover', dt);
  check('파일을 끌어 올려도 놓을 자리를 보이지 않는다(브라우저가 파일을 열지 않게는 막는다)', over === true && !(await visible(page, '.window-drop')));
  const dropped = await fire(page, '.window', 'drop', dt);
  check('파일을 떨어뜨리면 소리를 듣는 모델이라고 알린다', dropped === true && (await text(page, '.tell')) === '이 모델은 소리를 듣습니다. 마이크를 켜 주세요.' && await page.locator('.machine').getAttribute('data-state') === 'idle' && !(await visible(page, '.alert')));
  await page.evaluate(() => { document.querySelector('.tell').textContent = ''; });
  await fire(page, 'body', 'paste', await transfer(page, [APPLE_FILE]));
  check('그림을 붙여 넣어도 같은 말로 알린다', (await text(page, '.tell')) === '이 모델은 소리를 듣습니다. 마이크를 켜 주세요.' && await page.evaluate(() => window.__blobs.size === 0));

  // 마이크 켜기(키보드로)
  await watchSound(page);
  await page.focus('[data-act="mic-on"]');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.machine[data-state="mic"]', { timeout: 15000 });
  const started = Date.now();
  check('마이크만 청한다(영상 없이, 브라우저 기본 설정으로)', await page.evaluate(() => window.__gum.calls === 1 && window.__gum.asked[0].audio === true && window.__gum.asked[0].video === false && window.__acs.length === 1 && window.__acs[0].state === 'running'));
  check('켜면 단추는 마이크 끄기 하나이고 키보드 초점이 그 단추로 옮겨 간다', await acts(page) === '마이크 끄기' && await page.evaluate(() => document.activeElement?.dataset.act) === 'mic-off' && (await text(page, '.tell')) === '');
  check('듣는 동안의 말: 듣고 있습니다', (await text(page, '.slip-wait')) === '듣고 있습니다' && (await text(page, '.slip-text')).includes('창의 그림은 모델이 듣는 소리입니다') && (await text(page, '.gauge-name')) === '듣고 있습니다');
  const rate = await page.evaluate(() => window.__acs[0].sampleRate);
  check('마이크 설정이 모델과 같은 기기(44100Hz)에서는 기기 차이 알림이 없고, 다르면 있다', (await page.locator('[data-note="rate"]').count() === 1) === (rate !== 44100), String(rate));

  // 조용함: 배경 소음이 가장 높다 → 쪽지 없음, 눈금은 빗금만
  await page.waitForSelector('.machine[data-verdict="quiet"]', { timeout: 15000 });
  const hush = await page.evaluate(() => ({ gauge: document.querySelector('.gauge-name').textContent, pct: document.querySelector('.gauge-pct').textContent, over: document.querySelector('.gauge').dataset.over, fill: document.querySelector('.gauge-fill').style.width, slip: document.querySelector('.slip').dataset.kind, rows: [...document.querySelectorAll('.row')].map((r) => `${r.querySelector('.row-num').textContent}:${r.dataset.over}`), found: document.querySelector('.dogam-count').textContent }));
  check('조용할 때(배경 소음이 가장 높을 때): 답 쪽지 없이 듣고 있습니다, 눈금은 비우고 빗금만 남긴다', hush.gauge === '듣고 있습니다' && hush.pct === '' && hush.over === 'none' && hush.fill === '0%' && hush.slip === 'watching' && hush.found === '찾은 것 0 / 2', JSON.stringify(hush));
  check('모델의 생각 모두 보기에는 배경 소음의 확률이 그대로 적히고, 조용한 답에는 색을 입히지 않는다', parseInt(hush.rows[0], 10) >= 50 && hush.rows[0].endsWith(':false'), hush.rows.join(' '));
  const quietInk = await soundInk(page);
  check('소리 그림: 43×232칸이 창에 가득 그려지고, 색은 종이와 잉크를 섞은 것뿐이다', !quietInk.hidden && quietInk.w === 43 && quietInk.h === 232 && quietInk.fits && quietInk.other === 0 && quietInk.mix > 1000 && await page.locator('.window-sound').getAttribute('role') === 'img' && (await page.locator('.window-sound').getAttribute('aria-label')).includes('소리 그림'), JSON.stringify(quietInk));
  check('듣는 동안 카메라 화면과 뼈대 판, 대기 판은 숨는다', !(await visible(page, '.window-video')) && !(await visible(page, '.window-bones')) && !(await visible(page, '.window-panel')));

  // 낮은 삐 → 답 쪽지
  await page.waitForFunction(() => document.querySelector('.slip-name')?.textContent === '낮은 삐', null, { timeout: 15000 });
  notes.push(`소리: 마이크를 켠 뒤 첫 답 쪽지까지 ${Date.now() - started}ms(소리는 3초에 시작한다)`);
  const low = await page.evaluate(() => ({ verdict: document.querySelector('.machine').dataset.verdict, gauge: document.querySelector('.gauge-name').textContent, pct: parseInt(document.querySelector('.gauge-pct').textContent, 10), over: document.querySelector('.gauge').dataset.over, color: document.querySelector('.slip').dataset.color, text: document.querySelector('.slip-text').textContent, found: document.querySelector('.dogam-count').textContent }));
  check('낮은 삐 소리가 나면 낮은 삐 쪽지가 나오고 눈금이 기준선을 넘는다', low.verdict === 'answer' && low.gauge === '낮은 삐' && low.pct >= 90 && low.over === 'true' && low.color === 'orange' && low.text === '낮게 삐 하고 우는 소리입니다.' && low.found === '찾은 것 1 / 2', JSON.stringify(low));
  const lowInk = await soundInk(page);
  const bin = Math.round(440 / (rate / 2048));
  check('소리 그림에 그 높이의 줄이 가장 진하게 그려진다(아래에서 440Hz 자리)', Math.abs(lowInk.darkRow - bin) <= 2 && lowInk.other === 0, `${lowInk.darkRow} / ${bin}`);
  const busy = await tensors(page);
  check('듣는 동안 텐서가 쌓이지 않는다', busy.hi - resting.lo <= 4, JSON.stringify([resting, busy]));

  // 한 바퀴: 조용함 → 낮은 삐 → 조용함 → 높은 삐 → 조용함 → 모르겠어요 → 조용함
  const want = ['듣고 있습니다', '낮은 삐', '듣고 있습니다', '높은 삐', '듣고 있습니다', '모르겠어요', '듣고 있습니다'];
  await page.waitForFunction((n) => window.__heard.map((x) => x.slip).filter((s, i, all) => s !== all[i - 1]).length >= n, want.length + 1, { timeout: 30000 });
  const tour = await slipsHeard(page);
  check('소리가 바뀌는 대로 쪽지가 바뀐다: 조용함, 낮은 삐, 조용함, 높은 삐, 조용함, 모르겠어요, 조용함', tour.slice(1, 1 + want.length).join('|') === want.join('|'), tour.join('|'));
  const heard = await page.evaluate(() => window.__heard);
  const unsure = heard.find((x) => x.slip === '모르겠어요');
  check('배운 적 없는 소리에는 모르겠어요 쪽지와 소리에 맞는 안내가 나온다', unsure?.verdict === 'unsure' && unsure.over === 'false' && heard.some((x) => x.verdict === 'unsure'), JSON.stringify(unsure));
  // 답 쪽지는 소리가 지나간 뒤에도 잠깐 남는다: 눈금이 조용해진 뒤에도 쪽지가 남아 있던 시간
  const gone = heard.findIndex((x, i) => i > 0 && x.slip === '듣고 있습니다' && heard[i - 1].slip === '낮은 삐');
  const hushed = heard.find((x, i) => i < gone && x.slip === '낮은 삐' && x.gauge === '듣고 있습니다');
  check('답 쪽지는 소리가 지나간 뒤에도 잠깐 남는다(눈금이 먼저 조용해지고 쪽지는 약 1초 더 남는다)', hushed && heard[gone].t - hushed.t >= 700 && heard[gone].t - hushed.t <= 1600, hushed ? String(heard[gone].t - hushed.t) : '없음');
  check('도감에 두 소리를 모두 찾았다고 남는다', (await text(page, '.dogam-count')) === '찾은 것 2 / 2' && await page.evaluate((key) => Object.keys(localStorage).filter((k) => k.startsWith('ssmo.found.')).some((k) => JSON.parse(localStorage.getItem(k)).join('|') === key), '낮은 삐|높은 삐'));

  // 마이크 끄기 → 모두 놓는다
  await page.click('[data-act="mic-off"]');
  await page.waitForSelector('.machine[data-state="idle"]');
  await page.waitForFunction(() => window.__acs.every((c) => c.state === 'closed'));
  const off = await soundInk(page);
  check('마이크 끄기: 트랙이 멈추고(ended) 소리 장치가 닫히고(closed) 소리 그림이 지워진다', await liveTracks(page) === 0 && await audioStates(page) === 'closed' && off.hidden && off.w === 0);
  check('끈 뒤의 화면: 마이크 켜기 단추로 초점이 돌아오고 쪽지와 눈금이 대기로 돌아간다', await page.evaluate(() => document.activeElement?.dataset.act) === 'mic-on' && (await text(page, '.slip-wait')) === '아직 나온 쪽지가 없습니다' && (await text(page, '.gauge-name')) === '아직 들은 것이 없습니다' && await page.locator('.machine').getAttribute('data-verdict') === 'none');
  const n0 = await page.evaluate(() => window.__heard.length);
  await page.waitForTimeout(1300);
  const rested = await tensors(page);
  check('끈 뒤에는 늦게 오는 답이 없고 텐서가 쉬는 값으로 돌아온다', await page.evaluate(() => window.__heard.length) === n0 && rested.lo === resting.lo && rested.hi === resting.lo, JSON.stringify([resting, rested]));

  // 다시 켜기 → 탭이 가려지면 끄고, 돌아와도 스스로 켜지 않는다
  await page.click('[data-act="mic-on"]');
  await page.waitForSelector('.machine[data-verdict="quiet"]', { timeout: 15000 });
  check('다시 켜면 새 마이크와 새 소리 장치로 듣는다', await page.evaluate(() => window.__gum.calls === 2 && window.__acs.length === 2 && window.__acs[1].state === 'running') && await liveTracks(page) === 1);
  await setHidden(page, true);
  await page.waitForFunction(() => window.__acs.every((c) => c.state === 'closed'));
  check('탭이 가려지면 듣기를 멈춘다(트랙 ended, 소리 장치 closed)', await liveTracks(page) === 0 && await page.locator('.machine').getAttribute('data-state') === 'idle');
  await setHidden(page, false);
  await page.waitForTimeout(700);
  check('돌아와도 스스로 다시 켜지 않고, 왜 꺼졌는지 한 줄로 알린다', await page.evaluate(() => window.__gum.calls === 2 && window.__acs.length === 2) && await page.locator('.machine').getAttribute('data-state') === 'idle' && (await text(page, '.tell')) === '화면이 가려져서 마이크를 껐습니다. 다시 들으려면 마이크 켜기를 눌러 주세요.' && await acts(page, '.window-panel') === '마이크 켜기');
  await page.click('[data-act="mic-on"]');
  await page.waitForSelector('.machine[data-state="mic"]');
  check('다시 누르면 안내가 사라지고 듣기 시작한다', (await text(page, '.tell')) === '' && await page.evaluate(() => window.__gum.calls === 3));
  // 쪽을 떠날 때
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await page.waitForFunction(() => window.__acs.every((c) => c.state === 'closed'));
  check('쪽을 떠날 때도 마이크를 놓는다', await liveTracks(page) === 0);
  check('가로 넘침 0, 티처블 머신 주소 말고는 나간 요청 없음, 콘솔 오류 0', await overflow(page) <= 0 && outside.length === 0 && errors.length === 0, `${outside.join(' ')} ${errors.join(' | ')}`);
  await ctx.close();
});

await group('소리 모델: 조용한 답을 설계서로 정하기(quiet), 정하지 않기, 짐작을 끄기', async () => {
  const plain = toneModel({ labels: ['교실 소리', '낮은 삐', '높은 삐'] }); // 이름표로는 배경 소음인지 짐작할 수 없다
  const items = [{ label: '교실 소리' }, { label: '낮은 삐' }, { label: '높은 삐' }];
  // 1. 짐작도 못 하고 설계서에도 없으면 모든 답이 보통 답이다
  let s = await openSound(micBrowser, 'TONEplain1', plain, tmSpec('TONEplain1', { items }));
  check('짐작할 수 없는 이름표: 모든 답이 도감 칸에 있고 조용한 답 설명이 없다', await s.page.locator('.cell-name').allTextContents().then((t) => t.join('|') === '교실 소리|낮은 삐|높은 삐') && !(await text(s.page, '.gauge-help')).includes('조용한') && (await text(s.page, '.limit')).startsWith('이 모델은 교실 소리, 낮은 삐, 높은 삐 3가지 소리만'));
  await s.page.click('[data-act="mic-on"]');
  await s.page.waitForSelector('.machine[data-verdict="answer"]', { timeout: 15000 });
  check('그때는 조용할 때의 답도 보통 답처럼 쪽지가 나온다', (await text(s.page, '.slip-name')) === '교실 소리' && (await text(s.page, '.gauge-name')) === '교실 소리' && await s.page.locator('.gauge').getAttribute('data-over') === 'true');
  check('콘솔 오류 0', s.errors.length === 0, s.errors.join(' | '));
  await s.ctx.close();
  // 2. 설계서의 quiet 로 정해 주면 그 이름표가 조용한 답이다
  s = await openSound(micBrowser, 'TONEplain1', plain, tmSpec('TONEplain1', { items, quiet: '교실 소리' }));
  check('quiet 를 적은 설계서: 그 답은 도감 칸에서 빠지고 설명에 이름이 나온다', await s.page.locator('.cell-name').allTextContents().then((t) => t.join('|') === '낮은 삐|높은 삐') && (await text(s.page, '.gauge-help')).includes("가장 높은 답이 '교실 소리'일 때는") && (await text(s.page, '.limit')).startsWith('이 모델은 낮은 삐, 높은 삐 2가지 소리만'));
  check('주소의 설계서에 quiet 가 실려 있고 여전히 v1 이다', await s.page.evaluate(async () => { const { decodeSpec, readHash } = await import('./js/spec.js'); const x = await decodeSpec(readHash(location.hash)); return x.v === 1 && x.quiet === '교실 소리'; }));
  await watchSound(s.page);
  await s.page.click('[data-act="mic-on"]');
  await s.page.waitForFunction(() => document.querySelector('.slip-name')?.textContent === '낮은 삐', null, { timeout: 15000 });
  const seen = await slipsHeard(s.page);
  check('조용할 때는 쪽지 없이 듣고 있다가, 삐 소리에만 쪽지를 낸다', seen.join('|') === '아직 나온 쪽지가 없습니다|듣고 있습니다|낮은 삐' && !(await s.page.evaluate(() => window.__heard.some((x) => x.gauge === '교실 소리'))), seen.join('|'));
  await s.ctx.close();
  // 3. quiet 를 빈 글로 적으면 짐작을 끈다: '배경 소음'도 보통 답이 된다
  s = await openSound(micBrowser, 'TONEmodel1', toneModel(), soundSpec('TONEmodel1', { quiet: '' }));
  check('quiet 가 빈 글이면 배경 소음도 도감 칸에 있다', await s.page.locator('.cell-name').allTextContents().then((t) => t.join('|') === '배경 소음|낮은 삐|높은 삐') && !(await text(s.page, '.gauge-help')).includes('조용한'));
  await s.page.click('[data-act="mic-on"]');
  await s.page.waitForSelector('.machine[data-verdict="answer"]', { timeout: 15000 });
  check('그때는 배경 소음 쪽지가 나온다', (await text(s.page, '.slip-name')) === '배경 소음');
  await s.ctx.close();
  // 4. 설계서의 quiet 가 모델에 없는 이름표면 짐작으로 돌아간다
  s = await openSound(micBrowser, 'TONEmodel1', toneModel(), soundSpec('TONEmodel1', { quiet: '없는 이름표' }));
  check('quiet 가 모델에 없는 이름표면 이름표로 짐작한다', await s.page.locator('.cell-name').allTextContents().then((t) => t.join('|') === '낮은 삐|높은 삐'));
  await s.ctx.close();
  // 5. 옛 이름표(_background_noise_)도 조용한 답으로 안다
  s = await openSound(micBrowser, 'TONEolder1', toneModel({ labels: ['_background_noise_', '낮은 삐', '높은 삐'] }), tmSpec('TONEolder1', { items: [{ label: '_background_noise_' }, { label: '낮은 삐' }, { label: '높은 삐' }] }));
  check('옛 모델의 이름표 _background_noise_ 도 조용한 답으로 안다', await s.page.locator('.cell-name').allTextContents().then((t) => t.join('|') === '낮은 삐|높은 삐'));
  await s.ctx.close();
});
await micBrowser.close();

await group('소리 모델: 짧은 소리의 답 쪽지는 소리가 지나간 뒤에도 약 1.5초 남는다. 마이크 설정이 다른 기기 알림', async () => {
  const b = await chromium.launch({ args: fakeMic(SND.blip) });
  const { ctx, page, errors } = await openSound(b, 'TONEmodel1', toneModel(), soundSpec('TONEmodel1'), { rate: 48000 });
  await watchSound(page);
  await page.click('[data-act="mic-on"]');
  await page.waitForSelector('.machine[data-state="mic"]', { timeout: 15000 });
  check('마이크 설정이 모델을 만든 기기와 다르면(48000Hz) 오류가 아니라 한 줄 알림으로 알린다', await page.evaluate(() => window.__acs[0].sampleRate) === 48000 && (await text(page, '[data-note="rate"]')) === '이 기기의 마이크 설정이 모델을 만든 기기와 달라 답이 덜 정확할 수 있습니다.' && !(await visible(page, '.alert')));
  await page.waitForFunction(() => { const h = window.__heard; const i = h.findIndex((x) => x.slip === '낮은 삐'); return i > 0 && h.slice(i).some((x) => x.slip === '듣고 있습니다'); }, null, { timeout: 20000 });
  const heard = await page.evaluate(() => window.__heard);
  const from = heard.find((x) => x.slip === '낮은 삐'); const to = heard.find((x) => x.t > from.t && x.slip === '듣고 있습니다');
  const loud = heard.filter((x) => x.gauge === '낮은 삐'); const loudFor = loud.length ? heard[heard.indexOf(loud.at(-1)) + 1].t - loud[0].t : 0;
  notes.push(`소리: 0.4초짜리 삐의 답 쪽지가 보인 시간 ${to.t - from.t}ms(눈금이 그 답을 가리킨 시간 ${loudFor}ms)`);
  check('0.4초짜리 소리의 답 쪽지가 1.5초 넘게 보인다(눈금이 조용해진 뒤에도 남는다)', to.t - from.t >= 1450 && to.t - from.t <= 3600 && to.t - from.t > loudFor, `${to.t - from.t} / ${loudFor}`);
  check('48000Hz 로 들어도 같은 답이 나온다(시험용 모델은 높이의 폭을 넉넉히 본다)', from.verdict === 'answer' && (await text(page, '.dogam-count')) === '찾은 것 1 / 2');
  check('콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await ctx.close();
  await b.close();
});

await group('소리 모델: 소리가 들어오지 않을 때(꺼진 마이크, 음소거)', async () => {
  const b = await chromium.launch({ args: fakeMic(SND.silence) });
  const { ctx, page, errors } = await openSound(b, 'TONEmodel1', toneModel(), soundSpec('TONEmodel1'));
  await page.click('[data-act="mic-on"]');
  await page.waitForSelector('.machine[data-state="mic"]', { timeout: 15000 });
  const t = Date.now();
  await page.waitForFunction(() => document.querySelector('.tell').textContent !== '', null, { timeout: 15000 });
  const took = Date.now() - t;
  notes.push(`소리: 무음 안내까지 ${took}ms`);
  check('완전한 무음만 들어오면 약 2초 뒤에 마이크를 확인하라고 알린다', (await text(page, '.tell')) === '소리가 들어오지 않습니다. 마이크가 꺼져 있거나 음소거인지 확인해 주세요.' && took >= 1500 && took <= 5000 && (await text(page, '.gauge-name')) === '소리가 들어오지 않습니다', String(took));
  check('무음 안내가 떠 있는 동안에는 쪽지도 같은 말을 한다("듣고 있습니다"가 아니다)', (await text(page, '.slip-wait')) === '소리가 들어오지 않습니다' && (await text(page, '.slip-text')).startsWith('마이크가 꺼져 있거나 음소거인지 확인해 주세요.') && !(await text(page, '.slip')).includes('듣고 있습니다'), await text(page, '.slip'));
  check('그동안 답 쪽지는 나오지 않고 마이크는 켜진 채다(끄기 단추가 그대로 있다)', await page.locator('.slip').getAttribute('data-kind') === 'watching' && await acts(page) === '마이크 끄기' && await liveTracks(page) === 1 && !(await visible(page, '.alert')));
  await page.click('[data-act="mic-off"]');
  check('마이크를 끄면 안내도 사라지고 쪽지도 대기 문구로 돌아간다', (await text(page, '.tell')) === '' && await page.locator('.machine').getAttribute('data-state') === 'idle' && await liveTracks(page) === 0 && (await text(page, '.slip-wait')) === '아직 나온 쪽지가 없습니다', await text(page, '.slip'));
  check('콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await ctx.close();
  await b.close();
});

await group('소리 모델: 마이크를 켜지 못할 때의 안내와 다시 시도', async () => {
  // 허락 창에서 '차단'을 누른 것과 같다
  let b = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream=deny'] });
  let s = await openSound(b, 'TONEmodel1', toneModel(), soundSpec('TONEmodel1'));
  await s.page.focus('[data-act="mic-on"]');
  await s.page.keyboard.press('Enter');
  await s.page.waitForSelector('.alert:not([hidden])', { timeout: 15000 });
  check('거부: 마이크를 허락받지 못했습니다 안내와 고치는 법, 다시 시도 단추', (await text(s.page, '.alert-title')) === '마이크를 허락받지 못했습니다' && (await text(s.page, '.alert-body')).includes('마이크를 허용한 뒤') && await acts(s.page, '.alert') === '다시 시도' && !(await text(s.page, '.alert')).includes('null'), await text(s.page, '.alert'));
  check('거부 뒤에도 대기 화면이 그대로이고 초점이 마이크 켜기에 남고, 열린 소리 장치가 없다', await s.page.locator('.machine').getAttribute('data-state') === 'idle' && await s.page.evaluate(() => document.activeElement?.dataset.act) === 'mic-on' && await s.page.evaluate(() => window.__acs.every((c) => c.state === 'closed')));
  await s.page.focus('[data-act="mic-retry"]');
  await s.page.keyboard.press('Enter');
  await s.page.waitForFunction(() => window.__gum.calls === 2);
  await s.page.waitForSelector('.alert:not([hidden])');
  check('다시 시도는 마이크를 한 번 더 청하고, 또 거부되면 같은 안내를 다시 보인다(초점은 마이크 켜기로)', (await text(s.page, '.alert-title')) === '마이크를 허락받지 못했습니다' && await s.page.evaluate(() => document.activeElement?.dataset.act) === 'mic-on');
  const touch = await s.page.evaluate(() => [...document.querySelectorAll('.look button')].map((x) => Math.round(x.getBoundingClientRect().height)));
  check('마이크 켜기와 다시 시도 단추는 44px 이상이다', touch.length === 2 && touch.every((v) => v >= 44), touch.join(','));
  check('콘솔 오류 0', s.errors.length === 0, s.errors.join(' | '));
  await b.close();

  // 마이크가 없거나, 다른 곳에서 쓰이거나, 소리 장치가 막혔거나, 듣다가 끊겼을 때. 브라우저가 내는 오류를 그대로 흉내 낸다.
  b = await chromium.launch({ args: fakeMic(SND.tour) });
  const failing = (p) => p.addInitScript(() => {
    window.__fail = null; // 오류 이름을 넣으면 getUserMedia 가 그 오류로 거절한다
    window.__stuck = false; // 참이면 새 소리 장치가 멈춘 채 깨어나지 않는다
    const md = navigator.mediaDevices;
    if (!md?.getUserMedia) return; // 빈 쪽(about:blank)에는 없다
    const real = md.getUserMedia.bind(md);
    md.getUserMedia = async (c) => { if (window.__fail) throw new DOMException('시험', window.__fail); return real(c); };
    const Real = window.AudioContext;
    window.AudioContext = class extends Real {
      constructor(o) { super(o); this.__stuck = window.__stuck; window.__acs.push(this); }
      get state() { return this.__stuck && super.state === 'running' ? 'suspended' : super.state; }
      resume() { return this.__stuck ? Promise.reject(new DOMException('시험', 'NotAllowedError')) : super.resume(); }
    };
  });
  s = await openSound(b, 'TONEmodel1', toneModel(), soundSpec('TONEmodel1'), { setup: failing });
  for (const [name, title, needle] of [['NotFoundError', '마이크를 찾지 못했습니다', '마이크를 연결한 뒤'], ['NotReadableError', '마이크가 다른 곳에서 쓰이고 있습니다', '다른 앱이나 탭을 닫은 뒤'], ['TypeError', '마이크를 켜지 못했습니다', '잠시 뒤']]) {
    await s.page.evaluate((n) => { window.__fail = n; }, name);
    await s.page.click('[data-act="mic-on"]');
    await s.page.waitForFunction((t) => document.querySelector('.alert-title')?.textContent === t, title, { timeout: 15000 });
    check(`${name}: ${title}`, (await text(s.page, '.alert-body')).includes(needle) && await acts(s.page, '.alert') === '다시 시도' && await s.page.locator('.machine').getAttribute('data-state') === 'idle', await text(s.page, '.alert'));
  }
  await s.page.evaluate(() => { window.__fail = null; window.__stuck = true; });
  await s.page.click('[data-act="mic-retry"]');
  await s.page.waitForFunction(() => document.querySelector('.alert-title')?.textContent === '브라우저가 소리 장치를 열지 못했습니다', null, { timeout: 15000 });
  check('소리 장치가 막혔을 때: 무엇이 문제인지 알리고, 받아 둔 마이크는 바로 놓는다', (await text(s.page, '.alert-body')).includes('다시 시도를 한 번 더') && await liveTracks(s.page) === 0 && await s.page.evaluate(() => window.__acs.every((c) => c.__stuck ? true : c.state === 'closed')));
  await s.page.evaluate(() => { window.__stuck = false; });
  await s.page.focus('[data-act="mic-retry"]');
  await s.page.keyboard.press('Enter');
  await s.page.waitForSelector('.machine[data-state="mic"]', { timeout: 15000 });
  check('문제가 풀린 뒤 다시 시도를 누르면 안내가 사라지고 듣기 시작한다(초점은 마이크 끄기로)', !(await visible(s.page, '.alert')) && await liveTracks(s.page) === 1 && await s.page.evaluate(() => document.activeElement?.dataset.act) === 'mic-off');
  await s.page.evaluate(() => { const t = window.__gum.streams.at(-1).getAudioTracks()[0]; t.stop(); t.dispatchEvent(new Event('ended')); });
  await s.page.waitForSelector('.alert:not([hidden])');
  check('듣다가 마이크가 끊기면 끊겼다고 알리고 대기 화면으로 돌아간다', (await text(s.page, '.alert-title')) === '마이크가 끊겼습니다' && await s.page.locator('.machine').getAttribute('data-state') === 'idle' && await acts(s.page, '.window-panel') === '마이크 켜기');
  // 허락을 기다리는 사이에 화면이 가려지면: 허락이 나도 듣지 않는다
  await s.page.evaluate(() => { const md = navigator.mediaDevices; const real = md.getUserMedia.bind(md); md.getUserMedia = (c) => new Promise((resolve, reject) => { window.__answer = () => real(c).then(resolve, reject); }); });
  await s.page.click('[data-act="mic-on"]');
  await setHidden(s.page, true);
  await s.page.evaluate(() => window.__answer());
  await s.page.waitForTimeout(600);
  await setHidden(s.page, false);
  check('허락을 기다리는 사이에 화면이 가려지면, 허락이 나도 듣지 않고 마이크를 바로 놓는다', await s.page.locator('.machine').getAttribute('data-state') === 'idle' && await liveTracks(s.page) === 0 && (await text(s.page, '.tell')).startsWith('화면이 가려져서 마이크를 껐습니다'));
  check('콘솔 오류 0', s.errors.length === 0, s.errors.join(' | '));
  await b.close();

  // https 가 아닌 주소
  b = await chromium.launch({ args: [...fakeMic(SND.tour), '--host-resolver-rules=MAP shop.test 127.0.0.1'] });
  const ctx = await b.newContext({ locale: 'ko-KR' });
  const page = await ctx.newPage();
  await routeModel(page, 'TONEmodel1', toneModel());
  await page.goto(`http://shop.test:${srv.port}/run.html#s=${rawLink(soundSpec('TONEmodel1'))}`);
  await idle(page);
  await page.click('[data-act="mic-on"]');
  await page.waitForSelector('.alert:not([hidden])');
  check('https 가 아닌 주소: 왜 못 켜는지와 https 주소로 열라는 안내(다시 시도 단추는 없다)', await page.evaluate(() => window.isSecureContext === false) && (await text(page, '.alert-title')) === '이 주소에서는 마이크를 켤 수 없습니다' && (await text(page, '.alert-body')).includes('https://') && await page.locator('.alert button').count() === 0, await text(page, '.alert'));
  await b.close();
});

await group('소리 모델 첫 화면: 마이크를 켠 직후 창과 확신 눈금 막대, 쪽지 이름이 스크롤 없이 들어온다(기준 화면 5개, 44100Hz 와 알림 줄이 끼어드는 48000Hz)', async () => {
  const b = await chromium.launch({ args: fakeMic(SND.steady) });
  for (const rate of [44100, 48000]) for (const [w, h] of SCREENS) {
    const narrow = w < 700;
    const { ctx, page, errors } = await openSound(b, 'TONEmodel1', toneModel(), soundSpec('TONEmodel1'), { rate, ctxOptions: { viewport: { width: w, height: h }, hasTouch: narrow, isMobile: narrow, permissions: ['microphone'] } });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(150);
    const before = await page.evaluate(() => { const p = document.querySelector('.window-panel'); return { side: Math.round(document.querySelector('.window').getBoundingClientRect().width), spill: p.scrollHeight - p.clientHeight, button: Math.round(document.querySelector('[data-act="mic-on"]').getBoundingClientRect().height), notes: document.querySelectorAll('.note').length }; });
    await (narrow ? page.tap('[data-act="mic-on"]') : page.click('[data-act="mic-on"]'));
    const measure = () => page.evaluate(() => {
      const bottom = (s) => Math.round(document.querySelector(s)?.getBoundingClientRect().bottom ?? -1);
      const win = document.querySelector('.window').getBoundingClientRect();
      return { ih: window.innerHeight, sy: window.scrollY, top: Math.round(win.top), side: Math.round(win.width), track: bottom('.gauge-track'), head: bottom('.slip-head'), name: bottom('.slip-name'), over: document.documentElement.scrollWidth - window.innerWidth, off: Math.round(document.querySelector('[data-act="mic-off"]')?.getBoundingClientRect().height ?? 0), notes: document.querySelectorAll('.note').length, rate: document.querySelectorAll('[data-note="rate"]').length, hz: window.__acs.at(-1)?.sampleRate };
    });
    // 켠 바로 그때(알림 줄이 막 끼어든 뒤 두 장면): 답 쪽지가 나오기 전에도 창과 눈금 막대가 화면 안이어야 한다.
    await page.waitForSelector('.machine[data-state="mic"]', { timeout: 15000 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const first = await measure();
    await page.waitForSelector('.machine[data-verdict="answer"]', { timeout: 30000 });
    await page.waitForTimeout(250);
    const m = await measure();
    const tag = `소리 ${w}×${h} ${rate}Hz`;
    notes.push(`${tag}: 창 ${before.side}→${m.side}px, 눈금 막대 아래 끝 ${m.track}px, 쪽지 이름 아래 끝 ${m.name}px (화면 높이 ${m.ih}px, 알림 줄 ${m.notes}; 켠 직후 창 ${first.side}px, 눈금 ${first.track}px)`);
    check(`${tag}: 켠 직후(답이 나오기 전)에도 창 위 끝이 보이고 눈금 막대의 아래 끝이 화면 안`, first.sy === 0 && first.top >= 0 && first.track > 0 && first.track <= first.ih && first.over <= 0, JSON.stringify(first));
    check(`${tag}: 창 위 끝이 보이고 눈금 막대와 쪽지 이름의 아래 끝이 화면 안, 가로 넘침 0`, m.hz === rate && m.sy === 0 && m.top >= 0 && m.track > 0 && m.track <= m.ih && m.name > 0 && m.name <= m.ih && m.over <= 0, JSON.stringify(m));
    if (rate === 44100) check(`${tag}: 알림 줄이 없고 창은 200px 이상이며 켜기 전과 크기가 같다`, m.notes === 0 && m.side >= 200 && m.side === before.side, JSON.stringify({ before, m }));
    else check(`${tag}: 마이크 설정 알림 한 줄이 끼어들고, 그만큼 창을 다시 맞춘다(200px 이상, 켜기 전보다 크지 않음)`, before.notes === 0 && m.notes === 1 && m.rate === 1 && first.rate === 1 && m.side >= 200 && m.side <= before.side && first.side === m.side, JSON.stringify({ before, first, m }));
    check(`${tag}: 대기 화면의 단추가 창 안에 다 들어가고, 단추는 44px 이상이다`, before.spill <= 0 && before.button >= 44 && m.off >= 44 && errors.length === 0, JSON.stringify({ before, m, errors }));
    await ctx.close();
  }
  await b.close();
});

await group('다른 종류의 모델과 예시 서비스는 소리 쪽 파일을 받지 않고 마이크를 묻지 않는다', async () => {
  const b = await chromium.launch({ args: fakeCamera('person.mjpeg') });
  // 예시 서비스(이미지 모델): 카메라까지 켠다
  const img = await open(b, 'run.html', { ctxOptions: { permissions: ['camera'] }, setup: (p) => watchAudio(p) });
  await idle(img.page);
  await img.page.click('[data-act="camera-on"]');
  await img.page.waitForSelector('.machine[data-state="camera"]');
  await img.page.waitForTimeout(500);
  check('예시 서비스: 소리 모듈 요청 0, 마이크를 청하지 않음(카메라만), 소리 장치를 만들지 않음', img.requests.length > 5 && img.requests.filter(isSoundFile).length === 0 && await img.page.evaluate(() => window.__gum.calls === 1 && window.__gum.asked.every((c) => c.audio === false) && window.__acs.length === 0 && window.__gum.streams.every((s) => s.getAudioTracks().length === 0)), img.requests.filter(isSoundFile).join(' '));
  check('예시 서비스의 말은 그대로다(카메라 켜기, 사진·영상 고르기)', (await text(img.page, '.privacy')).startsWith('카메라 화면과 넣은 사진, 영상, 붙여 넣은 그림은') && await img.page.locator('[data-act^="mic"]').count() === 0 && await img.page.locator('.window-sound').isHidden());
  await img.ctx.close();
  // 자세 모델
  const pose = await open(b, 'index.html', { ctxOptions: { permissions: ['camera'] }, setup: async (p) => { await watchAudio(p); await routeModel(p, 'POSEstand1', poseModel({ hot: 0 })); } });
  await pose.page.goto(`${URL0}run.html#s=${await pack(pose.page, tmSpec('POSEstand1', { items: POSE_ITEMS }))}`);
  await idle(pose.page);
  await pose.page.click('[data-act="camera-on"]');
  await pose.page.waitForSelector('.machine[data-state="camera"]', { timeout: 30000 });
  await pose.page.waitForTimeout(500);
  check('자세 모델: 소리 모듈 요청 0, 마이크를 청하지 않음, 소리 장치를 만들지 않음', pose.requests.filter(isSoundFile).length === 0 && await pose.page.evaluate(() => window.__gum.asked.every((c) => c.audio === false) && window.__acs.length === 0), pose.requests.filter(isSoundFile).join(' '));
  await pose.ctx.close();
  await b.close();
});

// =====================================================================
// 다듬기(M1 재검수가 남긴 것): 좁은 화면의 알림 줄 자리, 깨진 사진이 하던 일을 망가뜨리지 않기, 무음 안내를 한 번만 읽기
await group('좁은 화면(360×640)과 48000Hz 마이크: 알림 줄은 답 쪽지 아래에 놓이고, 제목이 가장 길어도(60자, 네 줄) 쪽지 이름이 첫 화면에 들어온다', async () => {
  const b = await chromium.launch({ args: fakeMic(SND.steady) });
  const TITLES = [['한 줄 제목', '삐 소리 도감', 1], ['두 줄 제목', '우리 반이 함께 모은 여러 가지 삐 소리 도감', 2], ['세 줄 제목', '우리 반이 함께 모은 여러 가지 삐 소리와 교실 둘레에서 들리는 갖가지 소리를 담은 도감 첫 묶음', 3], ['네 줄 제목(60자를 띄어쓰기 없이 꽉 채움)', '가나다라마바사아자차카타파하가나다라마바사아자차카타파하가나다라마바사아자차카타파하가나다라마바사아자차카타파하가나다라', 4]];
  for (const changed of [false, true]) for (const [what, title, lines] of TITLES) {
    // changed: 설계서의 답 이름표가 모델과 달라 '모델이 바뀐 것 같습니다' 알림까지 겹치는 경우
    const items = changed ? [{ label: '배경 소음' }, { label: '낮은 삐' }, { label: '옛 이름표' }] : SOUND_ITEMS;
    const { ctx, page, errors } = await openSound(b, 'TONEmodel1', toneModel(), soundSpec('TONEmodel1', { title, items }), { rate: 48000, ctxOptions: { viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true, permissions: ['microphone'] } });
    await page.evaluate(() => document.fonts.ready);
    await page.tap('[data-act="mic-on"]');
    await page.waitForSelector('.machine[data-verdict="answer"]', { timeout: 30000 });
    await page.waitForTimeout(250);
    const m = await page.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect(); const t = document.querySelector('.plate-title');
      return { sy: window.scrollY, lines: Math.round(t.getBoundingClientRect().height / parseFloat(getComputedStyle(t).lineHeight)), top: Math.round(r('.window').top), side: Math.round(r('.window').width), track: Math.round(r('.gauge-track').bottom),
        name: Math.round(r('.slip-name').bottom), slip: Math.round(r('.out-slip').bottom), notes: [...document.querySelectorAll('.note')].map((n) => n.dataset.note).join(','), noteTop: Math.round(r('.notes').top), help: Math.round(r('.gauge-help').top), over: document.documentElement.scrollWidth - window.innerWidth };
    });
    const tag = `360×640 48000Hz ${what}${changed ? ' + 모델이 바뀜 알림' : ''}`;
    notes.push(`${tag}: 제목 ${m.lines}줄, 창 ${m.side}px, 눈금 아래 끝 ${m.track}px, 쪽지 이름 아래 끝 ${m.name}px, 알림 줄 위 끝 ${m.noteTop}px`);
    check(`${tag}: 제목이 ${lines}줄이고 알림 줄(${changed ? '둘' : '하나'})이 떠 있다`, m.lines === lines && m.notes === (changed ? 'changed,rate' : 'rate'), JSON.stringify(m));
    check(`${tag}: 알림 줄은 답 쪽지 아래, 눈금 설명 위에 놓인다`, m.noteTop >= m.slip && m.noteTop <= m.help && m.over <= 0, JSON.stringify(m));
    check(`${tag}: 창 위 끝과 눈금 막대가 첫 화면 안이다`, m.sy === 0 && m.top >= 0 && m.track <= 640, JSON.stringify(m));
    check(`${tag}: 쪽지 이름의 아래 끝이 첫 화면 안이고 창은 200px 이상이다`, m.name > 0 && m.name <= 640 && m.side >= 200, JSON.stringify(m));
    check(`${tag}: 콘솔 오류 0`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  // 넓은 화면에서는 알림 줄이 그대로 창 아래(답 쪽지와 다른 칸)에 있다
  const wide = await openSound(b, 'TONEmodel1', toneModel(), soundSpec('TONEmodel1'), { rate: 48000, ctxOptions: { viewport: { width: 1024, height: 768 }, permissions: ['microphone'] } });
  await wide.page.click('[data-act="mic-on"]');
  await wide.page.waitForSelector('[data-note="rate"]', { timeout: 15000 });
  check('폭 480px 이상에서는 알림 줄이 창 묶음 안(단추 아래)에 그대로 있다', await wide.page.evaluate(() => getComputedStyle(document.querySelector('.look')).display !== 'contents' && document.querySelector('.notes').getBoundingClientRect().top >= document.querySelector('.controls').getBoundingClientRect().bottom && document.querySelector('.notes').getBoundingClientRect().bottom <= document.querySelector('.gauge').getBoundingClientRect().top));
  await wide.ctx.close();
  await b.close();
});

await group('깨진 사진을 하던 일 도중에 넣어도 상태가 어긋나지 않는다(카메라 바꾸는 중, 앞 사진 판정 중, 영상 여는 중)', async () => {
  const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream=device-count=2', '--use-fake-ui-for-media-stream'] });
  const { ctx, page, errors } = await open(b, 'run.html', { ctxOptions: { permissions: ['camera'] }, setup: (p) => p.addInitScript(() => {
    // getUserMedia 와 예측을 일부러 늦춰, 그 사이에 깨진 사진을 넣을 틈을 만든다
    window.__lag = { gum: 0, predict: 0 };
    const md = navigator.mediaDevices; const real = md.getUserMedia.bind(md);
    md.getUserMedia = async (c) => { const s = await real(c); if (window.__lag.gum) await new Promise((r) => setTimeout(r, window.__lag.gum)); return s; };
  }) });
  await idle(page);
  const BAD = [{ text: '깨진 사진', name: 'bad.png', type: 'image/png' }];
  const dropBad = async () => fire(page, '.window', 'drop', await transfer(page, BAD));
  const state = () => page.evaluate(() => ({ state: document.querySelector('.machine').dataset.state, live: window.__gum.streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length, video: Boolean(document.querySelector('.window-video').srcObject), src: document.querySelector('.window-video').hasAttribute('src'),
    blobs: window.__blobs.size, alert: document.querySelector('.alert-title')?.textContent ?? '', slip: document.querySelector('.slip').dataset.kind, verdict: document.querySelector('.machine').dataset.verdict, acts: [...document.querySelectorAll('.controls button')].map((x) => x.textContent).join('|') }));
  const UNREADABLE = '사진이나 영상으로 읽을 수 없는 파일입니다';
  const unreadable = await page.evaluate(async () => { const dt = new DataTransfer(); dt.items.add(new File(['x'], 'b.png', { type: 'image/png' })); document.querySelector('.window').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); await new Promise((r) => setTimeout(r, 400)); return document.querySelector('.alert-title')?.textContent; });

  // (가) 카메라를 바꾸는 도중
  await page.click('[data-act="camera-on"]');
  await page.waitForSelector('.machine[data-state="camera"]');
  const n = await page.evaluate(async () => (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput').length);
  if (n >= 2) {
    await page.evaluate(() => { window.__lag.gum = 500; });
    await page.click('[data-act="switch"]');
    await page.waitForTimeout(150);
    await dropBad();
    await page.waitForTimeout(1500);
    const s = await state();
    check('카메라를 바꾸는 도중에 깨진 사진: 카메라는 그대로 바뀌어 켜져 있고(스트림 1개) 까닭을 알린다', s.state === 'camera' && s.live === 1 && s.video && s.alert === unreadable && s.blobs === 0, JSON.stringify(s));
    await page.evaluate(() => { window.__lag.gum = 0; });
  } else notes.push('깨진 사진 틈: 가짜 카메라가 1개뿐이라 카메라 바꾸는 도중은 확인하지 못함');
  // 카메라를 켜는 도중(허락을 기다리는 중)
  await page.click('[data-act="camera-off"]');
  await page.evaluate(() => { window.__lag.gum = 500; });
  await page.click('[data-act="camera-on"]');
  await page.waitForTimeout(120);
  await dropBad();
  await page.waitForTimeout(1500);
  let s = await state();
  check('카메라를 켜는 도중에 깨진 사진: 카메라는 그대로 켜지고 스트림 없는 카메라 화면이 되지 않는다', s.state === 'camera' && s.live === 1 && s.video && s.alert === unreadable, JSON.stringify(s));
  await page.evaluate(() => { window.__lag.gum = 0; });
  await page.click('[data-act="camera-off"]');

  // (나) 앞 사진을 판정하는 중: 예측을 늦춘다
  await page.evaluate(() => { const real = tf.LayersModel.prototype.predict; window.__slowPredict = (ms) => { tf.LayersModel.prototype.predict = function predict(...a) { const out = real.apply(this, a); const data = out.data.bind(out); out.data = async () => { await new Promise((r) => setTimeout(r, ms)); return data(); }; return out; }; }; window.__fastPredict = () => { tf.LayersModel.prototype.predict = real; }; });
  await page.evaluate(() => window.__slowPredict(700));
  await fire(page, '.window', 'drop', await transfer(page, [APPLE_FILE]));
  await page.waitForSelector('.machine[data-state="photo"]');
  await page.waitForTimeout(100);
  await dropBad();
  await page.waitForTimeout(1800);
  s = await state();
  check('앞 사진을 판정하는 중에 깨진 사진: 앞 사진의 답 쪽지가 그대로 나온다(쪽지 없는 사진으로 남지 않는다)', s.state === 'photo' && s.verdict === 'answer' && s.slip === 'answer' && s.alert === unreadable && s.blobs === 0, JSON.stringify(s));
  await page.evaluate(() => window.__fastPredict());
  await page.click('[data-act="close"]').catch(() => {});

  // (다) 영상을 여는 중
  for (const wait of [0, 5, 20]) {
    await fire(page, '.window', 'drop', await transfer(page, [VIDEO_FILE]));
    await page.waitForTimeout(wait);
    await dropBad();
    await page.waitForSelector('.machine[data-state="video"]', { timeout: 15000 });
    await page.waitForTimeout(600);
    s = await state();
    check(`영상을 여는 중(${wait}ms 뒤)에 깨진 사진: 영상은 그대로 열리고 blob 주소는 그 영상 하나뿐이다`, s.state === 'video' && s.blobs === 1 && s.src && s.alert === unreadable, JSON.stringify(s));
    await page.locator('.controls button', { hasText: '영상 닫기' }).click();
    s = await state();
    check(`영상을 닫으면(${wait}ms) blob 주소가 남지 않는다`, s.state === 'idle' && s.blobs === 0 && !s.src, JSON.stringify(s));
  }
  // 깨진 사진 뒤에 바로 좋은 사진, 좋은 사진 뒤에 바로 깨진 사진
  await dropBad();
  await fire(page, '.window', 'drop', await transfer(page, [APPLE_FILE]));
  await page.waitForSelector('.machine[data-state="photo"][data-verdict="answer"]', { timeout: 15000 });
  s = await state();
  check('깨진 사진 뒤에 바로 좋은 사진을 넣으면 좋은 사진을 판정하고 알림은 없다', s.slip === 'answer' && s.alert === '' && s.blobs === 0, JSON.stringify(s));
  check('깨진 사진 틈 시험 동안 콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await ctx.close();
  await b.close();
});

await group('소리 모델: 무음 안내는 한 곳(답 쪽지 자리)만 읽어 준다', async () => {
  const b = await chromium.launch({ args: fakeMic(SND.silence) });
  const { ctx, page } = await openSound(b, 'TONEmodel1', toneModel(), soundSpec('TONEmodel1'));
  check('보통 때 안내 줄은 읽어 주는 영역(status)이다', await page.locator('.tell').getAttribute('role') === 'status' && await page.locator('.tell').getAttribute('aria-live') === null);
  await page.click('[data-act="mic-on"]');
  await page.waitForFunction(() => document.querySelector('.tell').textContent !== '', null, { timeout: 15000 });
  const live = await page.evaluate(() => ({ tell: document.querySelector('.tell').getAttribute('aria-live'), slot: document.querySelector('.slot').getAttribute('aria-live'), wait: document.querySelector('.slip-wait')?.textContent }));
  check('무음일 때 안내 줄은 읽지 않게 하고(aria-live off) 같은 말을 하는 쪽지 자리만 알린다', live.tell === 'off' && live.slot === 'polite' && live.wait === '소리가 들어오지 않습니다', JSON.stringify(live));
  await page.click('[data-act="mic-off"]');
  await fire(page, '.window', 'drop', await transfer(page, [APPLE_FILE]));
  await page.waitForFunction(() => document.querySelector('.tell').textContent !== '');
  check('다른 안내(소리 모델은 파일을 받지 않는다)는 다시 읽어 준다', await page.locator('.tell').getAttribute('aria-live') === null);
  await ctx.close();
  await b.close();
});

await group('멈춘 영상의 첫 장면: 켜자마자 멈춤, 답이 나오기 전에 멈춤, 자동 재생이 막힘, 멈춘 채 다른 영상, 가려졌다 돌아옴', async () => {
  const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const { ctx, page, errors } = await open(b, 'run.html');
  await idle(page);
  const put = (f) => page.setInputFiles('.machine input[type=file]', join(FIX, f));
  const look = () => page.evaluate(() => { const m = document.querySelector('.machine'); return { verdict: m.dataset.verdict, name: m.querySelector('.slip-name')?.textContent ?? '', pct: m.querySelector('.gauge-pct').textContent, paused: m.querySelector('video').paused, at: m.querySelector('video').currentTime }; });
  const judged = () => page.waitForFunction(() => document.querySelector('.machine').dataset.verdict !== 'none', null, { timeout: 8000 }).catch(() => {});
  // window.__stop: 'now' 켜지는 순간 멈춤, 숫자면 그만큼(ms) 뒤에 멈춤, 'seen' 이면 멈출 때의 판정을 적어 둔다
  await page.evaluate(() => {
    const v = document.querySelector('.machine video');
    const m = document.querySelector('.machine');
    v.addEventListener('play', () => { const stop = () => { window.__at = m.dataset.verdict; v.pause(); }; if (window.__stop === 'now') stop(); else if (window.__stop !== undefined) setTimeout(stop, window.__stop); });
  });
  const seen = [];
  for (let i = 0; i < 8; i += 1) {
    await page.evaluate(() => { window.__stop = 'now'; });
    await put('apple-then-orange.webm');
    await page.waitForFunction(() => document.querySelector('.machine').dataset.state === 'video' && document.querySelector('.machine video').paused);
    await judged();
    seen.push(await look());
    await page.click('[data-act="close"]');
  }
  check('영상이 켜지자마자 멈춰도 빈 그림이 아니라 첫 장면(사과)을 읽는다(여덟 번)', seen.every((s) => s.paused && s.verdict === 'answer' && s.name === '사과' && parseInt(s.pct, 10) >= 90), JSON.stringify(seen));

  await page.evaluate(() => { window.__stop = 90; });
  await put('apple-then-orange.webm');
  await page.waitForFunction(() => document.querySelector('.machine').dataset.state === 'video' && document.querySelector('.machine video').paused && document.querySelector('.machine video').currentTime > 0);
  await judged();
  const early = { ...(await look()), before: await page.evaluate(() => window.__at) };
  check("첫 그림이 나온 뒤, 답이 나오기 전에 멈추면 그 장면을 한 번 판정한다('처음부터'를 거치지 않고)", early.before === 'none' && early.paused && early.verdict === 'answer' && early.name === '사과', JSON.stringify(early));
  await page.click('[data-act="close"]');

  // 첫 그림이 나왔다는 알림이 늦으면 그때까지 판정을 미룬다. 알림이 아예 없는 브라우저에서는 조금 기다렸다 판정한다.
  await page.evaluate(() => { window.__stop = 'now'; const v = document.querySelector('.machine video'); v.requestVideoFrameCallback = (fn) => { window.__drawn = fn; return 1; }; });
  await put('apple-then-orange.webm');
  await page.waitForFunction(() => document.querySelector('.machine').dataset.state === 'video' && document.querySelector('.machine video').paused);
  await page.waitForTimeout(700);
  const waiting = await look();
  await page.evaluate(() => window.__drawn());
  await judged();
  const told = await look();
  check('첫 그림이 나오기 전에는 판정하지 않고, 나오면 판정한다', waiting.paused && waiting.verdict === 'none' && told.verdict === 'answer' && told.name === '사과', JSON.stringify([waiting, told]));
  await page.click('[data-act="close"]');
  await page.evaluate(() => { document.querySelector('.machine video').requestVideoFrameCallback = undefined; });
  await put('apple-then-orange.webm');
  await page.waitForFunction(() => document.querySelector('.machine').dataset.state === 'video' && document.querySelector('.machine video').paused);
  await judged();
  const old = await look();
  check('첫 그림을 알려 주지 않는 브라우저에서도 첫 장면을 읽는다', old.paused && old.verdict === 'answer' && old.name === '사과', JSON.stringify(old));
  await page.click('[data-act="close"]');
  await page.evaluate(() => { delete document.querySelector('.machine video').requestVideoFrameCallback; });

  // 자동 재생이 막힌 기기: 두 영상 모두 0초에 멈춰 있다. 앞 영상의 확률을 다음 영상에 쓰면 안 된다.
  await page.evaluate(() => { window.__stop = undefined; const v = document.querySelector('.machine video'); v.play = () => Promise.reject(new DOMException('blocked', 'NotAllowedError')); });
  await put('apple-then-orange.webm');
  await judged();
  const first = await look();
  await put('orange-blink.webm');
  await page.waitForFunction(() => document.querySelector('.slip-name')?.textContent === '오렌지', null, { timeout: 8000 }).catch(() => {});
  const second = await look();
  check('자동 재생이 막혀도 첫 장면을 판정해 둔다', first.paused && first.at === 0 && first.verdict === 'answer' && first.name === '사과', JSON.stringify(first));
  check('멈춘 채 같은 때(0초)의 다른 영상을 넣으면 새 영상을 읽는다', second.paused && second.at === 0 && second.name === '오렌지', JSON.stringify(second));

  // 가려진 동안에는 판정하지 않고, 돌아오면 판정한다
  await page.click('[data-act="close"]');
  await page.evaluate(() => { delete document.querySelector('.machine video').play; window.__stop = 'now'; });
  await put('apple-then-orange.webm');
  await page.waitForFunction(() => document.querySelector('.machine').dataset.state === 'video' && document.querySelector('.machine video').paused);
  await judged();
  await page.evaluate(() => { window.__stop = undefined; document.querySelector('[data-act="restart"]').click(); document.querySelector('.machine video').pause(); Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(500);
  const away = await look();
  await setHidden(page, false);
  await judged();
  const back = await look();
  check('멈춘 순간 화면이 가려졌다 돌아오면 그 장면을 판정한다', away.verdict === 'none' && back.paused && back.verdict === 'answer' && back.name === '사과', JSON.stringify([away, back]));
  check('콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await ctx.close();
  await b.close();
});

await srv.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n참고: ${notes.join(' / ')}`);
console.log(`\n결과: ${results.length}개 중 통과 ${results.length - failed.length}, 실패 ${failed.length}`);
for (const f of failed) console.log(`  실패: ${f.name}  ${f.detail}`);
process.exit(failed.length ? 1 : 0);
