// 수업 안내 화면과 들머리의 네 길, 그리고 모든 화면의 마지막 점검: node test/e2e-lesson.mjs
// 정적 서버를 띄우고 크로미움으로 lesson.html, index.html, run.html, taste.html, make.html 을 연다. 실패가 하나라도 있으면 종료 코드 1.
// 남의 실제 모델과 바깥 서버에는 기대지 않는다(우리 서버 밖으로 가는 요청은 모두 막는다). 넣는 사진은 모두 직접 그린 것이다. 사람 사진은 쓰지 않는다.
// 인쇄는 page.pdf() 로 실제 쪽수를 센다. 일부 묶음만: E2E_ONLY='인쇄' node test/e2e-lesson.mjs
import { createRequire } from 'node:module';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT, startServer } from './server.mjs';
import { blockOutside, coverProfilePicture } from './fake-model.mjs';

const require = createRequire(process.env.NODE_TOOLS || '/opt/node-tools/');
const { chromium } = require('playwright');
const FIX = join(ROOT, 'test', 'fixtures');
const SHOTS = process.env.E2E_SHOTS ? `${process.env.E2E_SHOTS.replace(/\/$/, '')}/` : ''; // 화면 그림을 남길 폴더(없으면 남기지 않는다)
const srv = await startServer();
const URL0 = srv.url;
const SCREENS = [[360, 640], [390, 844], [1024, 768], [1366, 768], [1920, 1080]]; // 기준 화면(DESIGN.md '배치')
const HTMLS = ['index.html', 'run.html', 'make.html', 'taste.html', 'lesson.html'];
const SITE = 'https://model-assembly-shop.vercel.app/';
const LONG = 120000;

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail: String(detail) }); console.log(`${ok ? '  통과' : '  실패'}: ${name}${ok || detail === '' ? '' : `  [${detail}]`}`); };
const ONLY = process.env.E2E_ONLY ? new RegExp(process.env.E2E_ONLY) : null;
const group = async (title, fn) => {
  if (ONLY && !ONLY.test(title)) return;
  console.log(`\n# ${title}`);
  try { await fn(); } catch (e) { check(`${title} (중간에 멈춤)`, false, `${e.message.split('\n')[0]} ${(e.stack.match(/e2e-lesson\.mjs:\d+/) ?? [''])[0]}`); }
};

async function open(browser, path, { ctxOptions = {}, setup, cover = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'ko-KR', permissions: ['camera'], ...ctxOptions });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`PAGE ${e.message}`));
  const outside = await blockOutside(page, URL0);
  if (cover) await coverProfilePicture(page);
  if (setup) await setup(page);
  await page.goto(URL0 + path);
  return { ctx, page, errors, outside };
}
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const fontsReady = (page) => page.evaluate(() => document.fonts.ready.then(() => true));
const read = (name) => readFile(join(ROOT, name), 'utf8');

/** 누를 곳 가운데 44px 보다 작은 것. 바닥글의 만든 사람 문단 속 글은 누를 곳이 아니다. */
const small = (page) => page.evaluate(() => [...document.querySelectorAll('button, a, summary, select, textarea, input:not([type=file]):not([type=radio]):not([type=checkbox]), label.swatch, label.chip, label.kind')]
  .filter((e) => e.offsetParent !== null && !e.closest('.foot p:first-child') && !e.disabled)
  .map((e) => { const r = e.getBoundingClientRect(); return { t: (e.textContent || e.id).trim().slice(0, 14), w: Math.round(r.width), h: Math.round(r.height) }; }).filter((x) => x.h < 44 || x.w < 44));

/**
 * 보이는 글자 가운데 바탕과의 명암비가 4.5:1 에 못 미치는 것. 글자색은 계산된 값, 바탕은 위로 올라가며 처음 만나는 불투명한 바탕색이다.
 * 투명도(opacity)는 글자색에 곱해 섞는다. 글자가 상자 밖에 그려져 있으면 그 상자의 바탕은 세지 않는다. 쓰지 못하게 잠근 단추와 칸(disabled)은 빼고 센다(WCAG 도 뺀다).
 */
const faint = (page) => page.evaluate(() => {
  const parse = (c) => { const m = /rgba?\(([^)]+)\)/.exec(c); if (!m) return null; const p = m[1].split(/[,\s/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p[3] === undefined ? 1 : p[3] }; };
  const lin = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
  const bad = []; const seen = new Set(); let unknown = 0; let counted = 0;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.textContent.trim()) continue;
    const el = n.parentElement;
    if (!el || seen.has(el) || ['SCRIPT', 'STYLE', 'OPTION'].includes(el.tagName)) continue;
    seen.add(el);
    const range = document.createRange(); range.selectNodeContents(n);
    const r = range.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || el.closest('[hidden], [disabled], [aria-disabled="true"]')) continue;
    if (el.closest('label')?.querySelector('input:disabled')) continue;
    // 글자만 가린 것(화면 읽기용 글)은 뺀다
    let clipped = false;
    for (let a = el; a && a !== document.body; a = a.parentElement) { const s = getComputedStyle(a); const b = a.getBoundingClientRect(); if ((s.overflow === 'hidden' || s.clipPath !== 'none') && (b.width <= 1 || b.height <= 1)) clipped = true; }
    if (clipped) continue;
    let fg = parse(cs.color);
    if (!fg) { unknown++; continue; }
    let alpha = 1; let bg = null;
    for (let a = el; a; a = a.parentElement) {
      const s = getComputedStyle(a);
      alpha *= Number(s.opacity);
      // 글자가 그 상자 밖에 그려져 있으면(눈금 숫자처럼 칸 아래로 뺀 글) 그 상자의 바탕은 글자 뒤에 없다
      const box = a.getBoundingClientRect(); const mx = r.left + r.width / 2; const my = r.top + r.height / 2;
      const behind = a === document.body || a === document.documentElement || (mx >= box.left && mx <= box.right && my >= box.top && my <= box.bottom);
      if (!bg && behind) { const c = parse(s.backgroundColor); if (c && c.a === 1) bg = c; else if (c && c.a > 0) unknown++; }
    }
    bg ??= { r: 255, g: 255, b: 255, a: 1 };
    fg = over({ ...fg, a: fg.a * alpha }, bg);
    const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x);
    const ratio = (hi + 0.05) / (lo + 0.05);
    counted++;
    if (ratio < 4.5) bad.push(`${n.textContent.trim().slice(0, 12)} ${ratio.toFixed(2)}`);
  }
  return { bad, unknown, counted };
});

/** Tab 으로 옮겨 가며, 초점을 받았는데 테두리(outline)가 보이지 않는 것을 모은다. */
async function dimFocus(page, steps = 14) {
  const out = [];
  await page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo(0, 0); });
  for (let i = 0; i < steps; i++) {
    await page.keyboard.press('Tab');
    const f = await page.evaluate(() => {
      const e = document.activeElement;
      if (!e || e === document.body) return null;
      const s = getComputedStyle(e);
      // 가려 둔 고르기 칸(라디오·체크)은 짝인 label 이 초점 테를 대신 보여 준다
      const shown = e.labels?.length && (s.opacity === '0' || e.getBoundingClientRect().width <= 1) ? getComputedStyle(e.labels[0]) : s;
      return { t: (e.textContent || e.id || e.name || e.tagName).trim().slice(0, 14), ok: shown.outlineStyle !== 'none' && parseFloat(shown.outlineWidth) >= 2 };
    });
    if (f && !f.ok) out.push(f.t);
  }
  return out;
}

const browser = await chromium.launch();

// ---------------------------------------------------------------- 수업 안내
await group('수업 안내: 다섯 폭에서 넘침 0, 콘솔 오류 0, 누를 곳 44px, 명암비, 시간 눈금', async () => {
  for (const [w, h] of SCREENS) {
    const { ctx, page, errors, outside } = await open(browser, 'lesson.html', { ctxOptions: { viewport: { width: w, height: h } }, cover: Boolean(SHOTS) });
    await page.waitForSelector('#lesson-print:not([hidden])');
    await fontsReady(page);
    check(`${w}×${h}: 가로 넘침 0`, await overflow(page) === 0, await overflow(page));
    const tiny = await small(page);
    check(`${w}×${h}: 누를 곳이 모두 44px 이상`, tiny.length === 0, JSON.stringify(tiny));
    const dim = await faint(page);
    check(`${w}×${h}: 글자와 바탕의 명암비가 모두 4.5:1 이상(잰 글 ${dim.counted}곳)`, dim.bad.length === 0 && dim.unknown === 0 && dim.counted > 80, JSON.stringify(dim).slice(0, 300));
    // 시간 눈금: 칸의 너비가 분에 비례하고, 칸 이름이 칸 밖으로 나가지 않고, 눈금 숫자가 겹치지 않는다
    const clocks = await page.evaluate(() => [...document.querySelectorAll('.clock-track')].map((track) => {
      const tr = track.getBoundingClientRect();
      const segs = [...track.querySelectorAll('.seg')].map((s) => {
        const r = s.getBoundingClientRect(); const name = s.querySelector('.seg-name').getBoundingClientRect();
        return { min: Number(s.dataset.min), share: r.width / tr.width, spill: name.left < r.left - 0.5 || name.right > r.right + 0.5, at: s.querySelector('.seg-at').textContent, end: s.querySelector('.seg-end')?.textContent ?? null, core: s.hasAttribute('data-core') };
      });
      const marks = [...track.querySelectorAll('.seg-at, .seg-end')].map((m) => m.getBoundingClientRect()).sort((a, b) => a.left - b.left);
      const clash = marks.some((m, i) => i > 0 && m.left < marks[i - 1].right + 1);
      const edge = marks[0].left < -0.5 || marks.at(-1).right > window.innerWidth + 0.5;
      const rows = [...track.closest('.part').querySelectorAll('.flow tbody tr')].map((row) => ({ time: row.querySelector('.flow-time').textContent, core: row.hasAttribute('data-core') }));
      return { segs, clash, edge, rows };
    }));
    check(`${w}×${h}: 시간 눈금이 차시마다 하나씩 있다`, clocks.length === 2, clocks.length);
    for (const [i, c] of clocks.entries()) {
      const total = c.segs.reduce((n, s) => n + s.min, 0);
      let sum = 0; const starts = c.segs.map((s) => { const at = sum; sum += s.min; return at; });
      check(`${w}×${h}: ${i + 1}차시 눈금의 칸을 더하면 40분이다`, total === 40, total);
      check(`${w}×${h}: ${i + 1}차시 눈금의 칸 너비가 걸리는 시간에 비례한다`, c.segs.every((s) => Math.abs(s.share - s.min / 40) < 0.02), c.segs.map((s) => `${s.min}:${s.share.toFixed(3)}`).join(' '));
      check(`${w}×${h}: ${i + 1}차시 눈금 숫자가 칸이 시작하는 분이고 끝은 40 이다`, c.segs.every((s, k) => s.at === String(starts[k])) && c.segs.at(-1).end === '40', c.segs.map((s) => s.at).join(','));
      check(`${w}×${h}: ${i + 1}차시 칸 이름이 칸 밖으로 나가지 않고 눈금 숫자가 겹치지 않는다`, c.segs.every((s) => !s.spill) && !c.clash && !c.edge, JSON.stringify({ spill: c.segs.map((s) => s.spill), clash: c.clash, edge: c.edge }));
      check(`${w}×${h}: ${i + 1}차시 흐름 표의 시간이 눈금과 같고, 중심 활동이 같은 칸이다`,
        c.rows.length === c.segs.length && c.rows.every((r, k) => r.time === `${starts[k]}~${starts[k] + c.segs[k].min}분` && r.core === c.segs[k].core) && c.segs.filter((s) => s.core).length === 1, JSON.stringify(c.rows));
    }
    check(`${w}×${h}: 우리 서버 밖으로 나간 요청이 없다`, outside.length === 0, outside.join(' '));
    check(`${w}×${h}: 콘솔 오류 0`, errors.length === 0, errors.join(' | '));
    if (SHOTS && (w === 360 || w === 1366)) await page.screenshot({ path: `${SHOTS}lesson-${w}.png`, fullPage: true });
    await ctx.close();
  }
});

await group('수업 안내: 단추 네 개가 맞는 곳으로 간다', async () => {
  const { ctx, page, errors } = await open(browser, 'lesson.html', { setup: (p) => p.addInitScript(() => { window.__printed = 0; window.print = () => { window.__printed++; }; }) });
  await page.waitForSelector('#lesson-print:not([hidden])');
  const names = await page.evaluate(() => [...document.querySelectorAll('.lesson-actions > *')].map((e) => `${e.tagName}:${e.textContent.trim()}:${e.getAttribute('href') ?? ''}`));
  check('단추 줄에 네 개가 이 순서로 있다', JSON.stringify(names) === JSON.stringify(['BUTTON:수업 안내 인쇄하기:', 'A:예시 기계 써 보기:run.html', 'A:조립 화면 열기:make.html', 'A:맛보기 열기:taste.html']), names.join(' / '));
  await page.click('#lesson-print');
  check("'수업 안내 인쇄하기'를 누르면 인쇄 창을 한 번 연다", await page.evaluate(() => window.__printed) === 1);
  const goes = [['예시 기계 써 보기', 'run.html', '.machine'], ['조립 화면 열기', 'make.html', '#step-1:not([hidden])'], ['맛보기 열기', 'taste.html', '.taste']];
  for (const [name, file, mark] of goes) {
    await page.goto(`${URL0}lesson.html`);
    await page.getByRole('link', { name, exact: true }).click();
    await page.waitForSelector(mark, { timeout: LONG });
    check(`'${name}'를 누르면 ${file} 이 열린다`, new URL(page.url()).pathname === `/${file}`, page.url());
  }
  await page.goto(`${URL0}lesson.html`);
  await page.click('.brand a');
  await page.waitForSelector('#machine .machine', { timeout: LONG });
  check('이름(쓸모 조립소)을 누르면 들머리로 간다', new URL(page.url()).pathname === '/index.html', page.url());
  check('콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await ctx.close();

  // 스크립트가 꺼진 브라우저: 눌러도 아무 일 없는 인쇄 단추는 보이지 않고, 나머지 길과 글은 그대로다
  const off = await open(browser, 'lesson.html', { ctxOptions: { javaScriptEnabled: false } });
  check('스크립트가 꺼지면 인쇄 단추는 숨고 세 길은 남는다', !(await off.page.locator('#lesson-print').isVisible()) && await off.page.locator('.lesson-actions a:visible').count() === 3);
  check('스크립트가 꺼져도 두 차시의 흐름 표가 보인다', await off.page.locator('.flow tbody tr:visible').count() === 10);
  await off.ctx.close();
});

await group('수업 안내: 인쇄하면 A4 두 쪽 이내이고 흑백으로 읽힌다', async () => {
  const { ctx, page, errors } = await open(browser, 'lesson.html', { cover: true });
  await page.waitForSelector('#lesson-print:not([hidden])');
  await fontsReady(page);
  const pdf = await page.pdf({ preferCSSPageSize: true, ...(SHOTS ? { path: `${SHOTS}lesson-print.pdf` } : {}) });
  const raw = pdf.toString('latin1');
  const pages = (raw.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
  check(`인쇄 쪽수가 두 쪽 이내다(${pages}쪽)`, pages >= 1 && pages <= 2, pages);
  const box = /\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(raw);
  check('종이는 A4 세로다', box && Math.abs(Number(box[3]) - 595) < 2 && Math.abs(Number(box[4]) - 842) < 2, box?.[0]);
  // 바탕색 인쇄를 켜도(색을 찍는 프린터) 쪽수가 같다
  const colored = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  check('바탕 인쇄를 켜도 두 쪽 이내다', (colored.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length <= 2);

  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize({ width: 703, height: 1039 }); // A4 에서 여백을 뺀 너비(186mm)
  const seen = await page.evaluate(() => {
    const shown = (sel) => [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length > 0).length;
    const colors = new Set(); let least = 99;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!n.textContent.trim() || !el.getClientRects().length || el.closest('caption, thead')?.getBoundingClientRect().width <= 1) continue;
      const cs = getComputedStyle(el); colors.add(cs.color); least = Math.min(least, parseFloat(cs.fontSize));
    }
    const core = [...document.querySelectorAll('.seg[data-core], .core-tag')].map((e) => { const s = getComputedStyle(e); return { bg: s.backgroundColor, edge: Math.max(parseFloat(s.outlineWidth) || 0, parseFloat(s.borderTopWidth) || 0), style: `${s.outlineStyle}/${s.borderTopStyle}` }; });
    return {
      buttons: shown('.lesson-actions, .lesson-actions *'), pictures: shown('.kpic'), footExtras: shown('.foot img, .foot-links'), where: shown('.print-only'),
      colors: [...colors], least, core, body: getComputedStyle(document.body).backgroundColor, ask: getComputedStyle(document.querySelector('.lesson-ask')).backgroundColor,
      wide: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  check('인쇄에서는 단추 줄과 틀 그림, 바닥글의 그림·링크가 빠진다', seen.buttons === 0 && seen.pictures === 0 && seen.footExtras === 0, JSON.stringify(seen).slice(0, 200));
  check('인쇄에서는 주소 줄이 대신 나온다', seen.where === 1, seen.where);
  check('인쇄의 글자는 모두 검정이고 바탕은 흰색이다', seen.colors.length === 1 && seen.colors[0] === 'rgb(0, 0, 0)' && seen.body === 'rgb(255, 255, 255)' && seen.ask === 'rgb(255, 255, 255)', JSON.stringify([seen.colors, seen.body, seen.ask]));
  check('인쇄에서 중심 활동은 바탕색이 아니라 굵은 테로 표시한다(바탕을 찍지 않는 프린터에서도 보인다)',
    seen.core.length === 4 && seen.core.every((c) => c.bg === 'rgb(255, 255, 255)' && c.edge >= 1.5 && /solid/.test(c.style)), JSON.stringify(seen.core));
  check(`인쇄의 가장 작은 글자가 7pt 이상이다(${(seen.least * 0.75).toFixed(1)}pt)`, seen.least >= 9.3, seen.least);
  check('인쇄 너비에서 가로로 넘치지 않는다', seen.wide <= 0, seen.wide);
  check('콘솔 오류 0', errors.length === 0, errors.join(' | '));
  await ctx.close();
});

await group('수업 안내: CSP 메타·OG·바닥글이 다른 화면과 같고, 배포에 실린다', async () => {
  const html = Object.fromEntries(await Promise.all(HTMLS.map(async (name) => [name, await read(name)])));
  const csp = (s) => (/<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(s) ?? [''])[0];
  check('CSP 메타가 다섯 HTML 에서 글자까지 같다', csp(html['index.html']).length > 100 && HTMLS.every((n) => csp(html[n]) === csp(html['index.html'])), HTMLS.filter((n) => csp(html[n]) !== csp(html['index.html'])).join(' '));
  check('CSP 메타가 머리의 글자 인코딩·화면 폭 다음, 다른 것보다 앞에 있다', HTMLS.every((n) => html[n].indexOf('Content-Security-Policy') < html[n].indexOf('<title>') && html[n].indexOf('Content-Security-Policy') < html[n].indexOf('<link')));
  const lesson = html['lesson.html'];
  check('수업 안내에 인라인 스타일·인라인 스크립트·on 속성이 없다(CSP 가 막는 것)', !/\sstyle=/.test(lesson) && !/<style/.test(lesson) && !/<script(?![^>]*\ssrc=)/.test(lesson) && !/\son[a-z]+=/.test(lesson));
  check('수업 안내가 바깥에서 받아 오는 것이 없다(src, link 의 주소가 모두 상대 주소)', [...lesson.matchAll(/<(?:script|img|link)[^>]*\s(?:src|href)="([^"]+)"/g)].every((m) => !/^(https?:)?\/\//.test(m[1])));
  const meta = (s, key) => (new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`).exec(s) ?? [])[1];
  for (const name of HTMLS) {
    const s = html[name];
    check(`${name}: og:title, og:description, og:image(절대 주소), twitter:card 가 있다`,
      meta(s, 'og:title')?.length > 3 && meta(s, 'og:description')?.length > 20 && meta(s, 'og:image') === `${SITE}icons/og.png` && meta(s, 'twitter:card') === 'summary_large_image',
      JSON.stringify([meta(s, 'og:title'), meta(s, 'og:image'), meta(s, 'twitter:card')]));
  }
  check('수업 안내의 og:url 이 제 주소다', meta(lesson, 'og:url') === `${SITE}lesson.html`, meta(lesson, 'og:url'));
  check('og.png 가 저장소에 있다', (await readdir(join(ROOT, 'icons'))).includes('og.png'));
  const foot = (s) => (/<footer class="foot">[\s\S]*?<\/footer>/.exec(s) ?? [''])[0].replace(/\s+/g, ' ');
  check('바닥글이 다섯 HTML 에서 같다', foot(html['index.html']).includes('닷커넥터') && HTMLS.every((n) => foot(html[n]) === foot(html['index.html'])), HTMLS.filter((n) => foot(html[n]) !== foot(html['index.html'])).join(' '));
  check('바닥글에 글꼴·모델 계산 줄을 다시 넣지 않았다', HTMLS.every((n) => !/SIL OFL|TensorFlow/.test(foot(html[n]))));
  const ignore = (await read('.vercelignore')).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  check('수업 안내의 파일이 배포에서 빠지지 않는다', ['lesson.html', 'css/lesson.css', 'js/lesson.js'].every((f) => !ignore.some((p) => f === p || f.startsWith(p.replace(/\/?$/, '/')) || p === f.split('/')[0])), ignore.join(' '));

  // 스타일 규칙: 모든 CSS 의 hover 는 @media (hover: hover) 안에만, 그림자와 그라데이션·바깥 주소는 없다
  for (const name of (await readdir(join(ROOT, 'css'))).filter((f) => f.endsWith('.css'))) {
    const css = (await read(`css/${name}`)).replace(/\/\*[\s\S]*?\*\//g, '');
    let rest = '';
    for (let i = 0; i < css.length;) {
      const at = css.indexOf('@media (hover: hover)', i);
      if (at < 0) { rest += css.slice(i); break; }
      rest += css.slice(i, at);
      let depth = 0; let k = css.indexOf('{', at);
      for (; k < css.length; k++) { if (css[k] === '{') depth++; if (css[k] === '}' && --depth === 0) break; }
      i = k + 1;
    }
    check(`css/${name}: hover 규칙이 hover 미디어 밖에 없고, 그림자·둥근 그라데이션·바깥 주소가 없다`, !/:hover/.test(rest) && !/box-shadow|text-shadow|backdrop-filter|radial-gradient|https?:\/\//.test(css));
  }
  const lcss = (await read('css/lesson.css')).replace(/\/\*[\s\S]*?\*\//g, '');
  check('css/lesson.css 는 새 색을 만들지 않는다(인쇄의 흰색·검정만 직접 쓴다)', [...lcss.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].every((m) => ['#fff', '#000'].includes(m[0])) && !/rgb\(|hsl\(/.test(lcss));
  check('css/lesson.css 에 움직임(transition, animation)이 없다', !/transition|animation|@keyframes/.test(lcss));
});

// ---------------------------------------------------------------- 들머리
await group('들머리: 조립 화면·맛보기·예시 기계·수업 안내 네 길이 한 번에 닿는다', async () => {
  const ways = [['make.html', '#step-1:not([hidden])'], ['taste.html', '.taste'], ['run.html', '.machine'], ['lesson.html', '#lesson-title']];
  for (const [w, h] of SCREENS) {
    const { ctx, page, errors } = await open(browser, 'index.html', { ctxOptions: { viewport: { width: w, height: h } }, cover: Boolean(SHOTS) });
    await page.waitForSelector('#machine .machine[data-state="idle"]', { timeout: LONG });
    const links = await page.evaluate((files) => {
      const machine = document.getElementById('machine');
      return files.map((f) => {
        const all = [...document.querySelectorAll(`main a[href="${f}"]`)];
        const a = all[0]; const r = a?.getBoundingClientRect();
        return { f, n: all.length, h: r ? Math.round(r.height) : 0, shown: Boolean(a?.offsetParent), after: a ? Boolean(machine.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING) : false, text: a?.textContent.trim() };
      });
    }, ways.map((x) => x[0]));
    check(`${w}×${h}: 네 길이 하나씩 있고 보이며 높이가 44px 이상이다`, links.every((l) => l.n === 1 && l.shown && l.h >= 44), JSON.stringify(links));
    check(`${w}×${h}: 네 길은 모두 예시 기계 뒤에 온다(첫 화면은 바로 해 보는 기계다)`, links.every((l) => l.after) && await page.evaluate(() => document.getElementById('machine').getBoundingClientRect().top < window.innerHeight));
    check(`${w}×${h}: 교사용 길은 '수업에 쓰려는 선생님께' 아래의 '수업 안내 보기' 단추다`, links[3].text === '수업 안내 보기' && await page.evaluate(() => document.querySelector('a[href="lesson.html"]').closest('section')?.querySelector('h2')?.textContent) === '수업에 쓰려는 선생님께', links[3].text);
    check(`${w}×${h}: 가로 넘침 0`, await overflow(page) === 0, await overflow(page));
    const tiny = await small(page);
    check(`${w}×${h}: 누를 곳이 모두 44px 이상`, tiny.length === 0, JSON.stringify(tiny));
    if (SHOTS && (w === 360 || w === 1366)) await page.screenshot({ path: `${SHOTS}index-${w}.png`, fullPage: true });
    if (w === 360 || w === 1366) {
      for (const [file, mark] of ways) {
        await page.goto(`${URL0}index.html`);
        await page.waitForSelector('#machine .machine[data-state="idle"]', { timeout: LONG });
        await page.click(`main a[href="${file}"]`);
        await page.waitForSelector(mark, { timeout: LONG });
        check(`${w}×${h}: 들머리에서 한 번 눌러 ${file} 에 닿는다`, new URL(page.url()).pathname === `/${file}`, page.url());
      }
    }
    check(`${w}×${h}: 콘솔 오류 0`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
});

// ---------------------------------------------------------------- 마지막 점검
/** 지금 화면을 다섯 폭으로 바꿔 가며 넘침, 누를 곳, 명암비를 잰다. 접어 둔 것(details)은 모두 펴고 잰다. */
async function sweep(page, what, { focus = true } = {}) {
  await page.evaluate(() => { for (const d of document.querySelectorAll('details')) d.open = true; });
  for (const [w, h] of SCREENS) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(120);
    const over = await overflow(page); const tiny = await small(page); const dim = await faint(page);
    check(`${what} ${w}×${h}: 가로 넘침 0, 누를 곳 44px 이상, 명암비 4.5:1 이상(잰 글 ${dim.counted}곳)`, over === 0 && tiny.length === 0 && dim.bad.length === 0 && dim.unknown === 0 && dim.counted >= 20, JSON.stringify({ over, tiny, dim }).slice(0, 400));
  }
  if (focus) { const dark = await dimFocus(page); check(`${what}: Tab 으로 옮긴 초점이 모두 테두리로 보인다`, dark.length === 0, dark.join(' / ')); }
}
/** 사용자가 아무것도 하지 않았는데 끝없이 도는 움직임. */
const restless = (page) => page.evaluate(() => document.getAnimations().filter((a) => a.effect?.getTiming().iterations === Infinity).map((a) => a.animationName || a.transitionProperty || '?'));

await group('마지막 점검: 들머리·맛보기·수업 안내의 다섯 폭', async () => {
  const a = await open(browser, 'index.html');
  await a.page.waitForSelector('#machine .machine[data-state="idle"]', { timeout: LONG });
  check('들머리: 아무것도 하지 않았을 때 끝없이 도는 움직임이 없다', (await restless(a.page)).length === 0, (await restless(a.page)).join(' '));
  await sweep(a.page, '들머리(기다림)');
  await a.page.setInputFiles('#machine input[type=file]', join(FIX, 'apple.png'));
  await a.page.waitForSelector('#machine .machine[data-verdict="answer"]', { timeout: LONG });
  await sweep(a.page, '들머리(답이 나옴)', { focus: false });
  check('들머리: 콘솔 오류 0', a.errors.length === 0, a.errors.join(' | '));
  await a.ctx.close();

  const t = await open(browser, 'taste.html');
  await t.page.waitForSelector('.taste[data-state="idle"]', { timeout: LONG });
  check('맛보기: 아무것도 하지 않았을 때 끝없이 도는 움직임이 없다', (await restless(t.page)).length === 0, (await restless(t.page)).join(' '));
  await sweep(t.page, '맛보기(기다림)');
  await t.page.setInputFiles('.taste input[type=file]', join(FIX, 'things.png'));
  await t.page.waitForFunction(() => Number(document.querySelector('.taste').dataset.found) > 0, null, { timeout: LONG });
  await sweep(t.page, '맛보기(찾음)', { focus: false });
  check('맛보기: 콘솔 오류 0', t.errors.length === 0, t.errors.join(' | '));
  await t.ctx.close();

  const l = await open(browser, 'lesson.html');
  await l.page.waitForSelector('#lesson-print:not([hidden])');
  check('수업 안내: 움직임이 하나도 없다', await l.page.evaluate(() => document.getAnimations().length) === 0);
  await sweep(l.page, '수업 안내');
  check('수업 안내: 콘솔 오류 0', l.errors.length === 0, l.errors.join(' | '));
  await l.ctx.close();
});

await group('마지막 점검: 조립 화면 다섯 단계와 실행기(틀 세 가지, 설명서가 든 링크)의 다섯 폭', async () => {
  const m = await open(browser, 'make.html');
  const page = m.page;
  await page.waitForSelector('#step-1:not([hidden])');
  await sweep(page, '조립 1단계(모델 넣기)');
  await page.click('#model-sample');
  await page.waitForSelector('#step-2:not([hidden])');
  await sweep(page, '조립 2단계(틀 고르기)');
  await page.click('#step-2 [data-go="3"]');
  await page.waitForSelector('#step-3:not([hidden])');
  await page.waitForSelector('#pv > *'); // 조립 중인 기계의 모형(모델은 돌지 않는다)
  await sweep(page, '조립 3단계(내용 쓰기)');
  await page.click('#step-3 [data-go="4"]');
  await page.waitForSelector('#step-4:not([hidden])');
  await page.waitForSelector('#test-machine .machine[data-state="idle"]', { timeout: LONG });
  await sweep(page, '조립 4단계(시험하기, 답을 기다림)');
  const files = ['orange-circle.png', 'apple.png', 'gray-paper.png'];
  for (let i = 0; i < 3; i++) {
    await page.setInputFiles('#test-machine input[type=file]', join(FIX, files[i]));
    await page.waitForFunction(() => document.getElementById('test-form').dataset.ready === 'true', null, { timeout: LONG });
    await page.check(i === 0 ? '#t-odd' : '#t-known', { force: true });
    if (i === 1) await sweep(page, '조립 4단계(시험하기, 답을 붙잡음)', { focus: false });
    if (await page.locator('#t-right').isEnabled()) await page.check('#t-right', { force: true });
    await page.click('#test-add');
    await page.waitForFunction((n) => document.querySelectorAll('#test-list .trial').length === n, i + 1);
  }
  await sweep(page, '조립 4단계(시험하기, 기록 세 개)', { focus: false });
  await page.click('#step-4 [data-go="5"]');
  await page.waitForFunction(() => document.getElementById('out-link').value.includes('#s='), null, { timeout: LONG });
  await page.fill('#f-trust', '빨간 공을 비추면 사과라고 합니다. 어두운 곳에서는 믿지 마세요.');
  await page.waitForFunction(async () => (await import('./js/spec.js')).decodeSpec(document.getElementById('out-link').value.split('#s=')[1]).card?.trust?.startsWith('빨간 공'), null, { timeout: 10000 });
  await sweep(page, '조립 5단계(링크 받기)');
  const link = await page.inputValue('#out-link');
  const spec = await page.evaluate(async (l) => (await import('./js/spec.js')).decodeSpec(l.split('#s=')[1]), link);
  check('조립 화면: 콘솔 오류 0', m.errors.length === 0, m.errors.join(' | '));
  check('만든 링크에 설명서(믿으면 안 되는 때와 시험 기록 세 개)가 들어 있다', spec.card?.tests.length === 3 && spec.card.trust.length > 10, JSON.stringify(spec.card ?? null).slice(0, 120));
  await m.ctx.close();

  const raw = (s) => `j${Buffer.from(JSON.stringify(s), 'utf8').toString('base64url')}`;
  const kinds = [['도감', 'dogam'], ['찾기 미션', 'mission'], ['안내원', 'guide']];
  for (const [name, kind] of kinds) {
    const r = await open(browser, `run.html#s=${raw({ ...spec, kind })}`);
    await r.page.waitForSelector('.machine[data-state="idle"]', { timeout: LONG });
    check(`실행기(${name}): 아무것도 하지 않았을 때 끝없이 도는 움직임이 없다`, (await restless(r.page)).length === 0, (await restless(r.page)).join(' '));
    await sweep(r.page, `실행기(${name}, 기다림)`);
    await r.page.setInputFiles('.machine input[type=file]', join(FIX, 'apple.png'));
    await r.page.waitForSelector('.machine[data-verdict="answer"]', { timeout: LONG });
    check(`실행기(${name}): 설명서가 든 링크라 '이 기계의 설명서'가 있다`, await r.page.locator('details.card').count() === 1);
    await sweep(r.page, `실행기(${name}, 답이 나오고 설명서를 폄)`, { focus: false });
    check(`실행기(${name}): 편 설명서에 믿으면 안 되는 때가 보인다`, await r.page.locator('details.card').getByText('빨간 공을 비추면').isVisible());
    check(`실행기(${name}): 콘솔 오류 0`, r.errors.length === 0, r.errors.join(' | '));
    await r.ctx.close();
  }
  // 움직임 줄이기를 켠 기기: 답이 나와도 움직임이 0.01초를 넘지 않는다
  const calm = await open(browser, `run.html#s=${raw(spec)}`, { ctxOptions: { reducedMotion: 'reduce' } });
  await calm.page.waitForSelector('.machine[data-state="idle"]', { timeout: LONG });
  await calm.page.setInputFiles('.machine input[type=file]', join(FIX, 'apple.png'));
  await calm.page.waitForSelector('.machine[data-verdict="answer"]', { timeout: LONG });
  const slow = await calm.page.evaluate(() => [...document.querySelectorAll('*')].map((e) => { const s = getComputedStyle(e); return Math.max(...s.transitionDuration.split(',').map(parseFloat), ...(s.animationName === 'none' ? [0] : s.animationDuration.split(',').map(parseFloat))); }).filter((d) => d > 0.011).length);
  check('움직임 줄이기를 켜면 0.01초를 넘는 움직임이 하나도 없다', slow === 0, slow);
  await calm.ctx.close();
});

await group('수업 안내의 말이 앱과 같다: 단추와 칸의 이름, 설명서 인쇄가 되는 곳', async () => {
  const guide = await read('lesson.html');
  const named = guide.replace(/<head>[\s\S]*?<\/head>/, '').match(/'[^'<>]{2,30}'/g).map((s) => s.slice(1, -1));
  // 이 앱의 이름이 아닌 것: 티처블 머신의 단추와 브라우저의 허용, 기계의 말과 학생이 쓰는 칸은 아래에서 따로 본다
  const elsewhere = ['모델 내보내기', '모델 업로드', '허용', '이럴 때는 이렇게']; // 마지막 것은 단추 이름이 아니라 틀을 풀어 쓴 말이다
  const app = (await Promise.all(['make.html', 'run.html', 'taste.html', 'js/make.js', 'js/make-test.js', 'js/make-preview.js', 'js/machine.js', 'js/run.js', 'js/spec.js', 'js/card.js'].map((f) => read(f).catch(() => '')))).join('\n');
  const mine = [...new Set(named)].filter((n) => !elsewhere.includes(n));
  const lost = mine.filter((n) => !app.includes(n));
  check(`안내에 적은 이름 ${mine.length}개가 모두 앱에 있다`, mine.length >= 12 && lost.length === 0, lost.join(' / '));
  const printers = [];
  for (const f of ['run.html', 'taste.html', 'make.html']) if ((await read(f)).includes('id="sheet-print"')) printers.push(f);
  check('설명서 인쇄 단추는 조립 화면에만 있고, 안내도 그렇게 적는다', printers.join() === 'make.html' && guide.includes('설명서는 만든 기기의 조립 화면에서만 인쇄됩니다.'), printers.join());
  const { QR_MAX } = await import('../js/qr.js');
  const { NEED_TESTS } = await import('../js/trial.js');
  check('안내에 적은 숫자(QR 의 글자 수, 링크가 열리는 기록 수)가 앱의 값과 같다', guide.includes(`링크가 ${QR_MAX.toLocaleString('ko-KR')}자를 넘으면`) && guide.includes(`시험 기록이 ${NEED_TESTS}개 이상`) && guide.includes(`시험 기록이 ${NEED_TESTS}개보다 적거나`), `${QR_MAX} ${NEED_TESTS}`);
  // 링크로 이어 고칠 때 비워지는 것을 안내가 모두 적는다
  const { draftFromSpec } = await import('../js/make-state.js');
  const kept = draftFromSpec({ v: 1, model: 'sample', kind: 'dogam', title: '제목', by: '', items: [{ label: '사과', name: '사과', text: '', color: 'red' }], min: 0.9, unsure: '', card: { trust: '빨간 공', tests: [{ what: '공', got: 0, pct: 99, result: 'wrong', odd: true }] } });
  check("링크로 이어 가면 시험 기록과 '믿으면 안 되는 때'가 비고, 안내도 그렇게 적는다", kept.title === '제목' && kept.tests.length === 0 && kept.trust === '' && guide.includes("이때 시험 기록과 '믿으면 안 되는 때'는 따라오지 않으니 새로 적습니다."), JSON.stringify([kept.title, kept.tests, kept.trust]));
});

await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 4000))]);
await srv.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n결과: ${results.length}개 중 통과 ${results.length - failed.length}, 실패 ${failed.length}`);
for (const f of failed) console.log(`  실패: ${f.name}  ${f.detail}`);
process.exit(failed.length ? 1 : 0);
