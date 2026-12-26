// 화면 찍기
//   node tools/shoot.mjs               대표 8장(들머리, 답, 모름, 조립 화면의 시험하기, 맛보기, 수업 안내. 390px 과 1366px 에서 골라)을 1배 밀도로 screenshots/ 에 둔다.
//   node tools/shoot.mjs --all [폴더]  기준 화면 5개에서 모든 장면을 찍는다(검수용). 폴더를 안 주면 임시 폴더에 둔다.
// 가로 넘침과 콘솔 오류 수도 함께 적는다. 하나라도 있으면 종료 코드 1.
// 카메라는 직접 그린 사과 그림을 비추는 가짜 장치(test/fixtures/apple.mjpeg)이고, 티처블 머신 주소는 가로채 시험용 모델을 내준다.
// 자세 모델 장면(--all)은 직접 그린 사람 모양을 비추는 가짜 장치(person.mjpeg)로 찍는다. 뼈대 선은 앱에 실린 PoseNet 이 그 그림에서 읽은 것이다.
// 소리 모델 장면(--all)은 그때 만든 사인파와 잡음을 가짜 마이크로 들려주며 찍는다(tools/make_sounds.mjs). 소리 그림은 앱이 그 소리에서 그린 것이다.
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ROOT, startServer } from '../test/server.mjs';
import { TM, blockOutside, coverProfilePicture, fakeModel, poseModel, routeModel, toneModel } from '../test/fake-model.mjs';
import { writeSounds } from './make_sounds.mjs';

const require = createRequire(process.env.NODE_TOOLS || '/opt/node-tools/');
const { chromium } = require('playwright');
const FIX = join(ROOT, 'test', 'fixtures');
const ALL = process.argv[2] === '--all';
const OUT = ALL ? resolve(process.argv[3] ?? join(tmpdir(), 'ssmo-shots')) : join(ROOT, 'screenshots');
// 기준 화면(DESIGN.md '배치'). 대표 그림은 그중 둘만 쓰고, 장면마다 아래 KEEP 에 적은 폭만 남긴다(저장소에 두는 그림은 8장, 2MB 아래. test/logic.test.mjs).
const KEEP = new Set(['390-1-idle', '1366-2-answer', '390-3-unsure', '390-4-make-test', '1366-4-make-test', '1366-5-taste', '390-6-lesson', '1366-6-lesson-flow']);
const SCREENS = ALL ? [[360, 640], [390, 844], [1024, 768], [1366, 768], [1920, 1080]] : [[390, 844], [1366, 768]];
await mkdir(OUT, { recursive: true });
if (!ALL) for (const f of await readdir(OUT)) if (f.endsWith('.png')) await rm(join(OUT, f));

// 실제 규모: 답 12개, 이름과 설명이 길다.
const LONG_LABELS = ['서양민들레', '토끼풀', '큰개불알풀', '애기똥풀', '강아지풀', '쇠뜨기', '질경이', '냉이', '꽃마리', '괭이밥', '닭의장풀', '우리 학교 화단에서 가장 늦게 피는 보라색 꽃'];
const LONG_SPEC = {
  v: 1, kind: 'dogam', title: '우리 학교 화단과 운동장 가장자리에서 찾은 풀꽃 열두 가지 도감', by: '6학년 3반 풀꽃 탐사 모둠', model: 'tm:LONG12abc', min: 0.8,
  unsure: '어떤 풀꽃인지 잘 모르겠어요. 꽃이나 잎 하나를 창 가운데에 크게, 그림자 없이 비춰 주세요. 손가락이 같이 찍히면 헷갈릴 수 있습니다.',
  items: LONG_LABELS.map((label, i) => ({
    label,
    name: i === 11 ? '우리 학교 화단에서 가장 늦게 피는 보라색 꽃' : label,
    text: i === 4
      ? '강아지풀은 여름부터 가을까지 길가와 빈터에서 흔히 볼 수 있는 한해살이풀입니다. 이삭이 강아지 꼬리처럼 생겨서 이런 이름이 붙었습니다. 이삭에는 긴 털이 촘촘히 나 있고, 익으면 작은 씨가 떨어져 이듬해에 다시 싹이 틉니다. 우리 모둠은 운동장 철봉 옆에서 처음 찾았고, 구월 둘째 주에 가장 많이 보였습니다. 손으로 쥐었다 폈다 하면 이삭이 앞으로 기어가는 것처럼 움직입니다.'
      : `${label}에 대해 우리 모둠이 조사한 내용입니다.`,
  })),
};

const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${join(FIX, 'apple.mjpeg')}`] });
const fake = (file) => ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${join(FIX, file)}`];
const poseBrowser = ALL ? await chromium.launch({ args: fake('person.mjpeg') }) : null;
const POSE_SPEC = { v: 1, kind: 'dogam', title: '서기와 앉기 도감', by: '5학년 2반 몸짓 모둠', model: 'tm:POSEshot01', min: 0.9, unsure: '', items: [{ label: '서기', name: '서기', text: '두 발로 곧게 선 자세입니다. 팔은 몸 옆에 내립니다.' }, { label: '앉기', name: '앉기', text: '의자에 앉은 자세입니다.' }] };
const SND = ALL ? await writeSounds(await mkdtemp(join(tmpdir(), 'ssmo-sounds-')), ['tour', 'silence']) : null;
const mic = (file) => ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${file}`];
const soundBrowser = ALL ? await chromium.launch({ args: mic(SND.tour) }) : null;
const silentBrowser = ALL ? await chromium.launch({ args: mic(SND.silence) }) : null;
const SOUND_SPEC = { v: 1, kind: 'dogam', title: '삐 소리 도감', by: '6학년 1반 소리 모둠', model: 'tm:TONEshot01', min: 0.9, unsure: '', items: [{ label: '배경 소음' }, { label: '낮은 삐', name: '낮은 삐', text: '낮게 삐 하고 우는 소리입니다. 시험용으로 만든 사인파입니다.' }, { label: '높은 삐', name: '높은 삐', text: '높게 삐 하고 우는 소리입니다.' }] };
const srv = await startServer();
const report = [];

for (const [w, h] of SCREENS) {
  const narrow = w < 700;
  const options = { viewport: { width: w, height: h }, locale: 'ko-KR', hasTouch: narrow, isMobile: narrow, deviceScaleFactor: 1, permissions: ['camera'] };
  let ctx = await browser.newContext(options);
  const errors = [];
  let overflow = 0;
  const open = async (path, setup) => {
    const page = await ctx.newPage();
    // 일부러 만든 404(없는 모델 장면)는 브라우저가 스스로 적는 줄이라 세지 않는다.
    page.on('console', (m) => { if (m.type() === 'error' && !m.location().url.startsWith(TM)) errors.push(`${path}: ${m.text()}`); });
    page.on('pageerror', (e) => errors.push(`${path}: ${e.message}`));
    await blockOutside(page, srv.url);
    await coverProfilePicture(page);
    if (setup) await setup(page);
    await page.goto(srv.url + path);
    return page;
  };
  // full 이 false 면 스크롤하지 않은 첫 화면만 찍는다.
  const shot = async (page, name, { full = true, keep = false } = {}) => {
    await page.mouse.move(0, 0); // 누른 단추 위에 남은 hover 모양이 찍히지 않게
    await page.evaluate(() => document.fonts.ready);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (over > 0) { overflow++; console.log(`  넘침 ${w} ${name}: ${over}px`); }
    // 푸터의 프로필 그림 자리는 잉크색 네모로 찍힌다(coverProfilePicture).
    if (ALL || KEEP.has(`${w}-${name}`)) await page.screenshot({ path: join(OUT, `${w}-${name}.png`), fullPage: full });
    if (!keep) await page.close();
  };
  const packed = (page, spec) => page.evaluate(async (s) => (await import('./js/spec.js')).encodeSpec(s), spec);
  const ready = (page) => page.waitForSelector('.machine[data-state="idle"]', { timeout: 60000 });
  const dragFile = (page, type) => page.evaluate(async (type) => {
    const dt = new DataTransfer();
    dt.items.add(new File([await (await fetch('/test/fixtures/orange.png')).arrayBuffer()], 'orange.png', { type: 'image/png' }));
    document.querySelector('.window').dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: 80, clientY: 200 }));
  }, type);

  // 1. 대기: 들머리(전체 장면에서는 실행기의 첫 화면도)
  let page = await open('index.html');
  await ready(page);
  await shot(page, '1-idle', { keep: ALL });
  if (ALL) { await shot(page, '1-idle-first', { full: false }); page = await open('run.html'); await ready(page); await shot(page, '1-run-idle-first', { full: false }); }

  // 2. 답: 카메라 작동 중, 사과 쪽지
  page = await open('run.html');
  await ready(page);
  await page.click('[data-act="camera-on"]');
  await page.waitForSelector('.machine[data-verdict="answer"]', { timeout: 30000 });
  await page.waitForTimeout(400);
  if (ALL) await shot(page, '2-answer-first', { full: false, keep: true });
  await shot(page, '2-answer');

  // 3. 모름: 사진, 모델의 생각 펼침
  page = await open('run.html');
  await ready(page);
  await page.setInputFiles('input[type=file]', join(FIX, 'gray-paper.png'));
  await page.waitForSelector('.machine[data-verdict="unsure"]');
  await page.click('summary');
  await page.waitForTimeout(300);
  await shot(page, '3-unsure');

  // 4. 조립 화면의 시험하기: 예시 모델로 사과 그림을 넣어 답을 붙잡은 채(물음에 붙잡은 답의 이름이 들어간다)
  page = await open('make.html');
  await page.click('#model-sample');
  await page.waitForSelector('#step-2:not([hidden])');
  await page.click('#step-2 [data-go="3"]');
  await page.waitForSelector('#step-3:not([hidden])');
  await page.click('#step-3 [data-go="4"]');
  await page.waitForSelector('#test-machine .machine[data-state="idle"]', { timeout: 60000 });
  await page.setInputFiles('#test-machine input[type=file]', join(FIX, 'apple.png'));
  await page.waitForFunction(() => document.getElementById('test-form').dataset.ready === 'true', null, { timeout: 60000 });
  await page.check('#t-known', { force: true });
  await shot(page, '4-make-test');

  // 5. 맛보기: 직접 그린 그림(벽시계와 정지 표지판)을 넣어 상자가 쳐진 채
  page = await open('taste.html');
  await page.waitForSelector('.taste[data-state="idle"]', { timeout: 120000 });
  await page.setInputFiles('.taste input[type=file]', join(FIX, 'things.png'));
  await page.waitForFunction(() => Number(document.querySelector('.taste').dataset.found) > 0, null, { timeout: 60000 });
  await shot(page, '5-taste');

  // 6. 수업 안내: 첫 화면과, 1차시의 시간 눈금과 흐름 표가 보이는 자리(끝까지 찍으면 그림이 너무 길다)
  page = await open('lesson.html');
  await page.waitForSelector('#lesson-print:not([hidden])');
  await shot(page, '6-lesson', { full: false, keep: true });
  await page.evaluate(() => window.scrollTo(0, document.getElementById('one-title').getBoundingClientRect().top + window.scrollY - 12));
  await shot(page, '6-lesson-flow', { full: false });

  if (ALL) {
    // 2b. 들머리에서 카메라를 켠 첫 화면
    page = await open('index.html');
    await ready(page);
    await page.click('[data-act="camera-on"]');
    await page.waitForSelector('.machine[data-verdict="answer"]', { timeout: 30000 });
    await page.waitForTimeout(400);
    await shot(page, '2-home-answer-first', { full: false });

    // 4. 오류: 없는 모델
    page = await open('index.html', (p) => routeModel(p, 'GONE404xyz', {}));
    const gone = await packed(page, { v: 1, kind: 'dogam', title: '사라진 모델 도감', by: '시험', model: 'tm:GONE404xyz', min: 0.9, unsure: '', items: [{ label: '가' }, { label: '나' }] });
    await page.goto(`${srv.url}run.html#s=${gone}`);
    await page.waitForSelector('.machine[data-state="error"]');
    await shot(page, '4-error-model');

    // 5. 오류: 망가진 설계서
    page = await open('run.html#s=zAAAA-broken');
    await page.waitForSelector('.alert-page');
    await shot(page, '5-error-link');

    // 6. 답 12개, 긴 이름과 긴 설명
    page = await open('index.html', (p) => routeModel(p, 'LONG12abc', fakeModel({ labels: LONG_LABELS, hot: 4, bias: 5.2 })));
    const long = await packed(page, LONG_SPEC);
    await page.evaluate(async ([spec, some]) => {
      const { specKey, validateSpec } = await import('./js/spec.js');
      localStorage.setItem(specKey(validateSpec(spec)), JSON.stringify(some));
    }, [LONG_SPEC, [LONG_LABELS[0], LONG_LABELS[2], LONG_LABELS[7], LONG_LABELS[11]]]);
    await page.goto(`${srv.url}run.html#s=${long}`);
    await ready(page);
    await page.setInputFiles('input[type=file]', join(FIX, 'apple.png'));
    await page.waitForSelector('.machine[data-verdict="answer"]');
    await page.click('summary');
    await page.waitForTimeout(300);
    await shot(page, '6-long-12');

    // 7. 들머리: 링크 넣기 실패
    page = await open('index.html');
    await ready(page);
    await page.fill('#entry-link', 'https://example.com/my-model');
    await page.click('#entry-go');
    await page.waitForSelector('#entry-status:not([hidden])');
    await shot(page, '7-entry-error');

    // 8. 카메라 거부
    page = await open('run.html', (p) => p.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
    }));
    await ready(page);
    await page.click('[data-act="camera-on"]');
    await page.waitForSelector('.alert:not([hidden])');
    await shot(page, '8-camera-denied');

    // 9. 그림 파일을 창 위로 끌고 있는 중(대기 화면에서, 그리고 사진을 보던 중에)
    page = await open('run.html');
    await ready(page);
    await dragFile(page, 'dragover');
    await page.waitForSelector('.window-drop:not([hidden])');
    await shot(page, '9-dragging-idle', { full: false });
    page = await open('run.html');
    await ready(page);
    await page.setInputFiles('input[type=file]', join(FIX, 'apple.png'));
    await page.waitForSelector('.machine[data-verdict="answer"]');
    await dragFile(page, 'dragover');
    await page.waitForSelector('.window-drop:not([hidden])');
    await shot(page, '9-dragging-photo', { full: false });

    // 10. 영상 재생 중, 그리고 끝난 뒤
    page = await open('run.html');
    await ready(page);
    await page.setInputFiles('input[type=file]', join(FIX, 'apple-then-orange.webm'));
    await page.waitForSelector('.machine[data-state="video"][data-verdict="answer"]', { timeout: 20000 });
    await shot(page, '10-video-playing', { full: false, keep: true });
    await page.waitForFunction(() => document.querySelector('video').ended, null, { timeout: 20000 });
    await page.waitForTimeout(400);
    await shot(page, '10-video-ended', { full: false });

    // 11. 그림이 아닌 것을 붙여 넣었을 때의 안내 줄, 재생할 수 없는 영상
    page = await open('run.html');
    await ready(page);
    await page.evaluate(() => { const dt = new DataTransfer(); dt.setData('text/plain', '사과'); document.body.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt })); });
    await page.waitForFunction(() => document.querySelector('.tell').textContent !== '');
    await shot(page, '11-paste-not-picture', { full: false, keep: true });
    await page.setInputFiles('input[type=file]', { name: 'broken.mp4', mimeType: 'video/mp4', buffer: Buffer.from('영상이 아닙니다') });
    await page.waitForSelector('.alert:not([hidden])');
    await shot(page, '11-video-unplayable');

    // 12~14. 자세 모델: 대기, 카메라(뼈대 선과 답 쪽지), 사진, 사람이 안 보일 때
    await ctx.close();
    ctx = await poseBrowser.newContext(options);
    page = await open('index.html', (p) => routeModel(p, 'POSEshot01', poseModel({ hot: 0 })));
    const pose = await packed(page, POSE_SPEC);
    await page.goto(`${srv.url}run.html#s=${pose}`);
    await ready(page);
    await shot(page, '12-pose-idle-first', { full: false, keep: true });
    await page.click('[data-act="camera-on"]');
    await page.waitForSelector('.machine[data-verdict="answer"]', { timeout: 60000 });
    await page.waitForFunction(() => !document.querySelector('.window-bones').hidden);
    await page.waitForTimeout(400);
    await shot(page, '12-pose-answer-first', { full: false, keep: true });
    await shot(page, '12-pose-answer', { keep: true });
    await page.setInputFiles('input[type=file]', join(FIX, 'person.png'));
    await page.waitForSelector('.machine[data-state="photo"][data-verdict="answer"]', { timeout: 30000 });
    await page.waitForTimeout(300);
    await shot(page, '13-pose-photo-first', { full: false, keep: true });
    await page.setInputFiles('input[type=file]', join(FIX, 'apple.png'));
    await page.waitForSelector('.slip[data-why="nobody"]', { timeout: 30000 });
    await page.waitForTimeout(300);
    await shot(page, '14-pose-nobody-first', { full: false, keep: true });
    await shot(page, '14-pose-nobody');

    // 15~19. 소리 모델: 대기, 조용할 때, 답 쪽지, 모르겠어요, 소리가 들어오지 않을 때, 마이크 거부, 파일을 떨어뜨렸을 때
    await ctx.close();
    ctx = await soundBrowser.newContext({ ...options, permissions: ['microphone'] });
    page = await open('index.html', (p) => routeModel(p, 'TONEshot01', toneModel()));
    const tone = await packed(page, SOUND_SPEC);
    await page.goto(`${srv.url}run.html#s=${tone}`);
    await ready(page);
    await shot(page, '15-sound-idle-first', { full: false, keep: true });
    await shot(page, '15-sound-idle', { keep: true });
    await dragFile(page, 'drop');
    await page.waitForFunction(() => document.querySelector('.tell').textContent !== '');
    await shot(page, '15-sound-dropped-file-first', { full: false, keep: true });
    await page.click('[data-act="mic-on"]');
    await page.waitForSelector('.machine[data-verdict="quiet"]', { timeout: 30000 });
    await page.waitForTimeout(700);
    await shot(page, '16-sound-quiet-first', { full: false, keep: true });
    await page.waitForFunction(() => document.querySelector('.slip-name')?.textContent === '낮은 삐', null, { timeout: 30000 });
    await page.waitForTimeout(900);
    await shot(page, '17-sound-answer-first', { full: false, keep: true });
    await page.click('summary');
    await shot(page, '17-sound-answer', { keep: true });
    await page.click('summary');
    await page.evaluate(() => window.scrollTo(0, 0)); // 펼치고 접느라 내려간 화면을 첫 화면으로 되돌린다
    await page.waitForSelector('.machine[data-verdict="unsure"]', { timeout: 30000 });
    await page.waitForTimeout(300);
    await shot(page, '18-sound-unsure-first', { full: false });
    // 마이크 거부
    page = await open('index.html', async (p) => { await routeModel(p, 'TONEshot01', toneModel()); await p.addInitScript(() => { if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError')); }); });
    await page.goto(`${srv.url}run.html#s=${tone}`);
    await ready(page);
    await page.click('[data-act="mic-on"]');
    await page.waitForSelector('.alert:not([hidden])');
    await shot(page, '19-sound-mic-denied-first', { full: false, keep: true });
    await page.focus('[data-act="mic-retry"]');
    await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab'); // 키보드 초점 테두리가 보이게
    await shot(page, '19-sound-mic-denied-focus');
    // 소리가 들어오지 않을 때(무음만 보내는 마이크)
    await ctx.close();
    ctx = await silentBrowser.newContext({ ...options, permissions: ['microphone'] });
    page = await open('index.html', (p) => routeModel(p, 'TONEshot01', toneModel()));
    await page.goto(`${srv.url}run.html#s=${tone}`);
    await ready(page);
    await page.click('[data-act="mic-on"]');
    await page.waitForFunction(() => document.querySelector('.tell').textContent !== '', null, { timeout: 30000 });
    await shot(page, '20-sound-silent-first', { full: false });
  }

  report.push({ w, h, overflow, errors });
  await ctx.close();
}
await browser.close();
await poseBrowser?.close();
await soundBrowser?.close();
await silentBrowser?.close();
await srv.close();
console.log(`찍은 곳: ${OUT}`);
for (const r of report) console.log(`${r.w}×${r.h}  가로 넘침 ${r.overflow}  콘솔 오류 ${r.errors.length}${r.errors.length ? `\n  ${r.errors.join('\n  ')}` : ''}`);
if (report.some((r) => r.overflow || r.errors.length)) process.exitCode = 1;
