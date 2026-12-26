// 조립 화면과 틀 두 가지(찾기 미션, 안내원)의 화면 찍기(검수용. 저장소에는 넣지 않는다)
//   node tools/shoot-make.mjs [폴더]   기준 화면 5개에서 찍는다. 폴더를 안 주면 임시 폴더에 둔다.
// 가로 넘침과 콘솔 오류 수도 함께 적는다. 하나라도 있으면 종료 코드 1.
// 카메라는 직접 그린 사과 그림을 비추는 가짜 장치(test/fixtures/apple.mjpeg)다. 푸터의 사진은 가리고 찍는다.
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ROOT, startServer } from '../test/server.mjs';
import { TM, blockOutside, coverProfilePicture, fakeModel, routeModel } from '../test/fake-model.mjs';

const require = createRequire(process.env.NODE_TOOLS || '/opt/node-tools/');
const { chromium } = require('playwright');
const FIX = join(ROOT, 'test', 'fixtures');
const OUT = resolve(process.argv[2] ?? join(tmpdir(), 'ssmo-make-shots'));
const SCREENS = [[360, 640], [390, 844], [1024, 768], [1366, 768], [1920, 1080]]; // 기준 화면(DESIGN.md '배치')
await mkdir(OUT, { recursive: true });

const LABELS = ['서양민들레', '토끼풀', '큰개불알풀', '애기똥풀', '강아지풀', '쇠뜨기', '질경이', '냉이', '꽃마리', '괭이밥', '닭의장풀', '제비꽃'];
const long = (kind) => ({
  v: 1, kind, title: '우리 학교 화단과 운동장 가장자리에서 찾은 풀꽃 열두 가지', by: '6학년 3반 풀꽃 탐사 모둠', model: 'tm:LONG12abc', min: 0.8,
  unsure: '어떤 풀꽃인지 잘 모르겠어요. 꽃이나 잎 하나를 창 가운데에 크게, 그림자 없이 비춰 주세요.',
  goal: '화단과 운동장 가장자리를 돌며 풀꽃 열두 가지를 모두 찾아 도장을 받아라',
  items: LABELS.map((label, i) => ({ label, name: label, text: `${label}에 대해 우리 모둠이 조사한 내용입니다. 잎과 꽃의 모양을 잘 보세요.`, hint: i % 3 === 2 ? '' : '잎이 땅에 붙어 둥글게 퍼져 있어요', do: i === 3 ? '줄기를 꺾으면 노란 물이 나오니 만지지 말고 눈으로만 보기' : '뽑지 말고 사진만 찍기' })),
});
const raw = (spec) => `j${Buffer.from(JSON.stringify(spec), 'utf8').toString('base64url')}`;

const browser = await chromium.launch({ env: { ...process.env, LANG: process.env.LANG || 'C.UTF-8' }, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${join(FIX, 'apple.mjpeg')}`] });
const srv = await startServer();
const report = [];

for (const [w, h] of SCREENS) {
  const narrow = w < 700;
  const errors = [];
  let overflow = 0;
  const fresh = async () => {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, locale: 'ko-KR', hasTouch: narrow, isMobile: narrow, deviceScaleFactor: 1, permissions: ['camera'] });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error' && !m.location().url.startsWith(TM)) errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(`PAGE ${e.message}`));
    await blockOutside(page, srv.url);
    await coverProfilePicture(page);
    await routeModel(page, 'LONG12abc', fakeModel({ labels: LABELS, hot: 3 }));
    await routeModel(page, 'NOPE404abc', {});
    return { ctx, page };
  };
  const shot = async (page, name, fullPage = true) => {
    overflow = Math.max(overflow, await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth));
    await page.screenshot({ path: join(OUT, `${w}-${name}.png`), fullPage });
  };

  /**
   * 내용 쓰기에서 시험하기를 거쳐 링크 받기까지 간다. 시험 기록 셋(배운 것, 배우지 않은 것 둘)을 사진으로 남긴다.
   * tag 를 주면 시험 단계와 링크 단계의 화면(m3-*)도 찍는다.
   */
  const toOut = async (page, tag = '') => {
    await page.click('#step-3 [data-go="4"]');
    await page.waitForSelector('#test-machine .machine[data-state="idle"]', { timeout: 60000 });
    if (tag) {
      await shot(page, `m3-test-idle-${tag}`);
      await page.click('#step-4 [data-go="5"]');
      await shot(page, `m3-link-locked-${tag}`);
      await page.click('#out-locked [data-go="4"]');
      await page.waitForSelector('#test-machine .machine[data-state="idle"]', { timeout: 60000 });
    }
    const files = [['apple.png', false, '빨간 사과 그림'], ['orange-circle.png', true, '주황색 동그라미'], ['gray-paper.png', true, '회색 종이']];
    const done = await page.locator('#test-gate').getAttribute('data-ok') === 'true'; // 글만 고쳤으면 앞의 기록이 남아 있다
    for (const [i, [file, odd, what]] of (done ? [] : files).entries()) {
      await page.setInputFiles('#test-machine input[type=file]', join(FIX, file));
      await page.waitForFunction(() => document.getElementById('test-form').dataset.ready === 'true', null, { timeout: 60000 });
      await page.check(odd ? '#t-odd' : '#t-known', { force: true });
      await page.fill('#t-what', what);
      if (await page.locator('#t-right').isEnabled()) await page.check('#t-right', { force: true });
      if (tag && i === 1) await shot(page, `m3-test-answer-${tag}`); // 답을 붙잡은 채 적는 모습
      await page.click('#test-add');
      await page.waitForFunction((n) => document.querySelectorAll('#test-list .trial').length === n, i + 1);
      if (tag && i === 0) await shot(page, `m3-test-one-${tag}`);
    }
    if (tag) await shot(page, `m3-test-three-${tag}`);
    await page.click('#step-4 [data-go="5"]');
    await page.waitForFunction(() => document.getElementById('out-link').value.includes('#s='));
    if (tag) {
      await page.fill('#f-trust', '주황색 동그라미도 오렌지라고 합니다. 과일이 아닌 것을 비추면 믿지 마세요.');
      await page.waitForFunction(() => document.querySelector('#sheet .sheet-trust p'));
      await shot(page, `m3-link-open-${tag}`);
      await page.click('#grow > summary');
      await shot(page, `m3-grow-${tag}`);
      await page.locator('#grow').scrollIntoViewIfNeeded();
      await shot(page, `m3-grow-view-${tag}`, false);
      await page.click('#grow > summary');
      // 인쇄 화면: A4 에서 여백을 뺀 넓이로 본다
      const size = page.viewportSize();
      await page.emulateMedia({ media: 'print' });
      await page.setViewportSize({ width: 703, height: 1032 });
      await page.screenshot({ path: join(OUT, `${w}-m3-print-${tag}.png`), fullPage: true });
      await page.emulateMedia({ media: 'screen' });
      await page.setViewportSize(size);
    }
  };

  // ---- 조립 화면: 예시 모델로 다섯 단계(틀 세 가지)
  for (const kind of ['dogam', 'mission', 'guide']) {
    const { ctx, page } = await fresh();
    await page.goto(`${srv.url}make.html`);
    if (kind === 'dogam') {
      await shot(page, 'make-1-빈화면', false);
      await page.fill('#model-link', 'https://example.com/models/abc/');
      await page.click('#model-go');
      await shot(page, 'make-1-잘못된링크', false);
      await page.fill('#model-link', '');
    }
    await page.click('#model-sample');
    await page.waitForSelector('#step-2:not([hidden])');
    await page.check(`#kind-${kind}`, { force: true });
    await shot(page, `make-2-${kind}`);
    await page.click('.rail-step[data-step="1"]');
    if (kind === 'dogam') await shot(page, 'make-1-예시모델넣음');
    await page.click('.rail-step[data-step="3"]');
    await shot(page, `make-3-${kind}`);
    await shot(page, `make-3-${kind}-첫화면`, false);
    await toOut(page, kind);
    await shot(page, `make-5-${kind}`);
    if (kind === 'dogam') {
      await page.click('#reset');
      await page.locator('#reset-no').scrollIntoViewIfNeeded();
      await shot(page, 'make-5-처음부터다시묻기', false);
    }
    await ctx.close();
  }
  // ---- 조립 화면: 답 12개와 긴 글, 넘친 칸, QR 에 담지 못하는 링크
  {
    const { ctx, page } = await fresh();
    await page.goto(`${srv.url}make.html#s=${raw(long('guide'))}`);
    await page.waitForSelector('#step-3:not([hidden])');
    await page.waitForFunction(() => document.querySelector('.pv-model'));
    await shot(page, 'make-3-긴내용-guide');
    await page.fill('#f-item-0-name', '이름을 서른 자보다 길게 쓰면 어떻게 되는지 보려고 일부러 길게 쓴 이름');
    await page.fill('#f-item-0-do', '할 일을 마흔 자보다 길게 쓰면 어떻게 되는지 보려고 일부러 아주 길게 써 본 할 일 한 줄입니다');
    await page.click('#step-3 [data-go="4"]');
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, 'make-3-넘친칸', false);
    await page.locator('#f-item-0-name').scrollIntoViewIfNeeded();
    await shot(page, 'make-3-넘친칸-그칸', false);
    await page.fill('#f-item-0-name', '서양민들레');
    await page.fill('#f-item-0-do', '뽑지 말고 사진만 찍기');
    await toOut(page);
    await shot(page, 'make-5-긴내용-촘촘한QR');
    await page.click('#out-ready [data-go="3"]');
    for (let i = 0; i < 12; i++) await page.fill(`#f-item-${i}-text`, Array.from({ length: 290 }, (_, k) => String.fromCharCode(0xAC00 + ((i * 977 + k * 131) % 11172))).join(''));
    await toOut(page);
    await shot(page, 'make-5-QR불가');
    await ctx.close();
  }
  // ---- 실행기: 찾기 미션과 안내원(예시 모델, 가짜 카메라)
  const base = { v: 1, title: '사과와 오렌지', by: '초록 모둠', model: 'sample', min: 0.9, unsure: '' };
  {
    const { ctx, page } = await fresh();
    await page.goto(`${srv.url}run.html#s=${raw({ ...base, kind: 'mission', title: '과일 찾기 미션', goal: '우리 교실에서 과일 두 가지를 찾아라', items: [{ label: '사과', hint: '빨갛고 둥글어요', text: '사과나무의 열매입니다.' }, { label: '오렌지', hint: '주황색이고 껍질이 두꺼워요' }] })}`);
    await page.waitForSelector('.machine[data-state="idle"]');
    await shot(page, 'run-mission-대기');
    await page.click('[data-act="camera-on"]');
    await page.waitForSelector('.target[data-found="true"]');
    await page.waitForTimeout(400);
    await shot(page, 'run-mission-도장-첫화면', false);
    await shot(page, 'run-mission-도장');
    await page.setInputFiles('input[type=file]', join(FIX, 'gray-paper.png'));
    await page.waitForSelector('.machine[data-verdict="unsure"]');
    await shot(page, 'run-mission-모름');
    await page.setInputFiles('input[type=file]', join(FIX, 'orange.png'));
    await page.waitForSelector('.mission-now[data-kind="done"]');
    await page.waitForTimeout(300);
    await shot(page, 'run-mission-모두찾음');
    await page.goto('about:blank');
    await page.goto(`${srv.url}run.html#s=${raw(long('mission'))}`);
    await page.waitForSelector('.machine[data-state="idle"]');
    await page.click('[data-act="camera-on"]');
    await page.waitForSelector('.target[data-found="true"]');
    await page.waitForTimeout(400);
    await shot(page, 'run-mission-긴내용');
    await ctx.close();
  }
  {
    const { ctx, page } = await fresh();
    await page.goto(`${srv.url}run.html#s=${raw({ ...base, kind: 'guide', title: '과일 보관 안내원', items: [{ label: '사과', do: '신문지에 싸서 냉장고 아래 칸에', text: '사과는 다른 과일을 빨리 익게 하므로 따로 둡니다.' }, { label: '오렌지', do: '그늘지고 바람이 통하는 곳에' }] })}`);
    await page.waitForSelector('.machine[data-state="idle"]');
    await shot(page, 'run-guide-대기');
    await page.click('[data-act="camera-on"]');
    await page.waitForSelector('.board[data-kind="answer"]');
    await page.waitForTimeout(300);
    await shot(page, 'run-guide-답-첫화면', false);
    await shot(page, 'run-guide-답');
    await page.setInputFiles('input[type=file]', join(FIX, 'gray-paper.png'));
    await page.waitForSelector('.board[data-kind="unsure"]');
    await shot(page, 'run-guide-모름');
    await page.goto('about:blank');
    await page.goto(`${srv.url}run.html#s=${raw(long('guide'))}`);
    await page.waitForSelector('.machine[data-state="idle"]');
    await page.click('[data-act="camera-on"]');
    await page.waitForSelector('.board[data-kind="answer"]');
    await page.waitForTimeout(300);
    await shot(page, 'run-guide-긴내용');
    await ctx.close();
  }
  report.push({ w, overflow, errors });
  console.log(`${w}px: 가로 넘침 ${overflow}px, 콘솔 오류 ${errors.length}개${errors.length ? `  ${errors.join(' | ')}` : ''}`);
}
await browser.close();
await srv.close();
console.log(`찍은 곳: ${OUT}`);
process.exit(report.some((r) => r.overflow > 0 || r.errors.length) ? 1 : 0);
