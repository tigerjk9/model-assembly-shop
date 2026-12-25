// 공유 미리보기 그림 만들기: node tools/make_og.mjs
// 실제 화면(예시 서비스에서 카메라를 켜 사과 쪽지가 나온 첫 화면)을 1200×630 으로 찍어 icons/og.png 에 둔다.
// 카메라는 직접 그린 사과 그림을 비추는 가짜 장치다(test/fixtures/apple.mjpeg).
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { ROOT, startServer } from '../test/server.mjs';
import { blockOutside, coverProfilePicture } from '../test/fake-model.mjs';

const require = createRequire(process.env.NODE_TOOLS || '/opt/node-tools/');
const { chromium } = require('playwright');
const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${join(ROOT, 'test', 'fixtures', 'apple.mjpeg')}`] });
const srv = await startServer();
const ctx = await browser.newContext({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1, locale: 'ko-KR', permissions: ['camera'] });
const page = await ctx.newPage();
await blockOutside(page, srv.url);
await coverProfilePicture(page);
await page.goto(`${srv.url}run.html`);
await page.waitForSelector('.machine[data-state="idle"]', { timeout: 60000 });
await page.click('[data-act="camera-on"]');
await page.waitForSelector('.machine[data-verdict="answer"]', { timeout: 30000 });
await page.evaluate(() => document.fonts.ready);
await page.mouse.move(0, 0);
await page.waitForTimeout(500);
await page.screenshot({ path: join(ROOT, 'icons', 'og.png') });
await browser.close();
await srv.close();
console.log('icons/og.png (1200×630) 을 만들었습니다.');
