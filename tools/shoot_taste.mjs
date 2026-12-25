// 맛보기 화면 찍기: node tools/shoot_taste.mjs [폴더]
// 기준 화면 5개에서 대기, 카메라(시계와 정지 표지판을 그린 그림을 비추는 가짜 장치), 사진, 아는 물건 없음, 화면 전체를 찍는다. 폴더를 안 주면 임시 폴더에 둔다.
// 가로 넘침, 콘솔 오류 수, 카메라를 켠 직후 '지금 찾은 것' 줄의 아래 끝이 화면 높이 안인지(첫 화면)도 함께 적는다. 하나라도 어긋나면 종료 코드 1.
// 푸터의 프로필 그림은 가리고 찍는다(test/fake-model.mjs 의 coverProfilePicture).
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ROOT, startServer } from '../test/server.mjs';
import { blockOutside, coverProfilePicture } from '../test/fake-model.mjs';

const require = createRequire(process.env.NODE_TOOLS || '/opt/node-tools/');
const { chromium } = require('playwright');
const FIX = join(ROOT, 'test', 'fixtures');
const OUT = resolve(process.argv[2] ?? join(tmpdir(), 'ssmo-taste-shots'));
const SCREENS = [[360, 640], [390, 844], [1024, 768], [1366, 768], [1920, 1080]];
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${join(FIX, 'things.mjpeg')}`] });
const srv = await startServer();
let bad = 0;
for (const [w, h] of SCREENS) {
  const narrow = w < 700;
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, locale: 'ko-KR', hasTouch: narrow, isMobile: narrow, deviceScaleFactor: 1, permissions: ['camera'] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`PAGE ${e.message}`));
  await blockOutside(page, srv.url);
  await coverProfilePicture(page);
  await page.goto(`${srv.url}taste.html`);
  let overflow = 0;
  const shot = async (name, fullPage = false) => {
    await page.evaluate(() => document.fonts.ready);
    overflow = Math.max(overflow, await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth));
    await page.screenshot({ path: join(OUT, `${w}-${name}.png`), fullPage });
  };
  await page.waitForSelector('.taste[data-state="idle"]', { timeout: 120000 });
  await shot('1-idle');
  await page.click('[data-act="camera-on"]');
  await page.waitForSelector('.taste[data-state="camera"][data-found="2"]', { timeout: 60000 });
  await page.waitForTimeout(300);
  const first = await page.evaluate(() => ({ now: Math.round(document.querySelector('.now').getBoundingClientRect().bottom), win: document.querySelector('.window').getBoundingClientRect().toJSON(), y: window.scrollY }));
  await shot('2-camera');
  await shot('3-camera-full', true);
  if (narrow) { await page.click('.known > summary'); await shot('4-known-open-full', true); }
  const put = async (file) => {
    if (await page.locator('[data-act="close"]').count()) await page.click('[data-act="close"]'); // 앞 사진의 결과를 지우고 넣는다
    await page.setInputFiles('.taste input[type=file]', join(FIX, file));
    await page.waitForSelector('.taste[data-state="photo"][data-found]', { timeout: 60000 });
    await page.waitForTimeout(200);
  };
  await put('gray-paper.png');
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot('5-photo-none');
  await put('apple.png');
  await shot('6-photo-wrong-name');
  await page.evaluate(() => document.querySelector('.handoff').scrollIntoView());
  await shot('7-handoff');
  const ok = overflow <= 0 && errors.length === 0 && first.now <= h && first.y === 0;
  if (!ok) bad++;
  console.log(`${w}×${h}  넘침 ${overflow}  콘솔 오류 ${errors.length}  창 ${Math.round(first.win.width)}×${Math.round(first.win.height)}  '지금 찾은 것' 아래 끝 ${first.now}/${h}  ${ok ? '통과' : '어긋남'}${errors.length ? `\n  ${errors.join('\n  ')}` : ''}`);
  await ctx.close();
}
await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 4000))]);
await srv.close();
console.log(`찍은 곳: ${OUT}`);
process.exit(bad ? 1 : 0);
