// 맛보기의 계산을 확인한다: node --test test/*.test.mjs
// 겹친 상자 걷어 내기(pick), 한국어 이름 80가지, 창 크기와 이름표 자리, 화면 글. 브라우저 없이 돈다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { NAMES_EN, pick } from '../js/detect.js';
import { COCO, GROUPS, NAMES_KO, nameOf } from '../js/coco-names.js';
import { KNOWN_COUNT, MAX_BOXES, MIN_SCORE, SLOW_MS, drawOrder, imageRect, labelText, nowLine, nowParts, nowShort, placeLabel, placeLabels, windowSize } from '../js/taste.js';

const ROOT = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, ROOT), 'utf8');

/** 상자 n개의 점수표를 만든다: rows[i] = [칸 번호, 점수]. 나머지 칸은 0.01. */
function scoreTable(rows, numClasses = 90) {
  const s = new Float32Array(rows.length * numClasses).fill(0.01);
  rows.forEach(([cls, score], i) => { s[i * numClasses + cls] = score; });
  return s;
}
const boxesOf = (list) => Float32Array.from(list.flat()); // [ymin, xmin, ymax, xmax]

test('pick: 기준 점수를 넘는 상자만, 점수 높은 순으로 고른다', () => {
  const scores = scoreTable([[46, 0.6], [52, 0.95], [84, 0.5], [0, 0.3]]);
  const boxes = boxesOf([[0, 0, 0.2, 0.2], [0.3, 0.3, 0.5, 0.5], [0.6, 0.6, 0.8, 0.8], [0.8, 0, 1, 0.2]]);
  const got = pick(scores, boxes, 90, { minScore: 0.5 });
  assert.deepEqual(got.map((d) => [d.i, d.cls]), [[1, 52], [0, 46]]); // 0.5 는 넘지 않은 것이다(초과만)
  assert.ok(Math.abs(got[0].score - 0.95) < 1e-6);
});

test('pick: 많이 겹친 상자는 점수 높은 것만 남긴다(이름이 달라도)', () => {
  const scores = scoreTable([[52, 0.9], [54, 0.8], [52, 0.7]]);
  const boxes = boxesOf([[0, 0, 0.5, 0.5], [0.02, 0.02, 0.5, 0.5], [0.5, 0.5, 1, 1]]);
  assert.deepEqual(pick(scores, boxes, 90).map((d) => d.i), [0, 2]);
  // 겹침이 기준(0.5)에 못 미치면 둘 다 남는다
  const apart = boxesOf([[0, 0, 0.5, 0.5], [0, 0.3, 0.5, 0.8], [0.5, 0.5, 1, 1]]);
  assert.deepEqual(pick(scores, apart, 90).map((d) => d.i), [0, 1, 2]);
});

test('pick: 상자 수를 넘기지 않고, 점수가 같으면 앞의 것을 먼저 고른다', () => {
  const rows = Array.from({ length: 12 }, (_, i) => [i, i < 2 ? 0.9 : 0.8 - i * 0.01]);
  const boxes = boxesOf(rows.map((_, i) => [0, i * 0.08, 0.05, i * 0.08 + 0.05]));
  const got = pick(scoreTable(rows), boxes, 90, { maxBoxes: MAX_BOXES, minScore: MIN_SCORE });
  assert.equal(got.length, 8);
  assert.deepEqual(got.slice(0, 3).map((d) => d.i), [0, 1, 2]);
  assert.deepEqual(pick(scoreTable([]), boxesOf([]), 90), []);
});

test('pick: 좌표가 뒤집힌 상자와 넓이가 없는 상자도 계산이 깨지지 않는다', () => {
  const scores = scoreTable([[1, 0.9], [1, 0.8], [1, 0.7]]);
  const boxes = boxesOf([[0.5, 0.5, 0, 0], [0, 0, 0.5, 0.5], [0.2, 0.2, 0.2, 0.2]]);
  assert.deepEqual(pick(scores, boxes, 90).map((d) => d.i), [0, 2]); // 뒤집힌 것은 같은 상자로 본다. 넓이 없는 것은 겹침 0
});

test('이름: 80가지가 모두 한국어 이름을 갖고 겹치지 않는다', () => {
  assert.equal(COCO.length, 80);
  assert.equal(KNOWN_COUNT, 80);
  assert.equal(new Set(COCO.map((c) => c[0])).size, 80);
  assert.equal(new Set(COCO.map((c) => c[2])).size, 80);
  for (const [id, en, ko] of COCO) {
    assert.equal(NAMES_EN[id - 1], en, `${id}번의 영어 이름`);
    assert.match(ko, /^[가-힣]+( [가-힣]+)?$/, `${id}번 ${ko}`);
    assert.equal(nameOf(id), ko);
  }
  // 모델이 이름을 가진 칸과 우리 이름표가 있는 칸이 꼭 같다
  assert.deepEqual(NAMES_KO.map(Boolean), NAMES_EN.map(Boolean));
  assert.equal(NAMES_KO.length, 90);
  assert.equal(nameOf(12), ''); // 빈 번호
});

test('이름: 관제가 정한 낱말(유리잔, 탁자, 사람)', () => {
  assert.equal(nameOf(46), '유리잔');
  assert.equal(nameOf(67), '탁자');
  assert.equal(nameOf(1), '사람');
  assert.equal(nameOf(55), '오렌지');
  assert.equal(nameOf(72), '텔레비전');
  assert.ok(!COCO.some((c) => /와인|식탁/.test(c[2])));
});

test('이름: 목록의 묶음에 80가지가 한 번씩 들어 있다', () => {
  const ids = GROUPS.flatMap((g) => g[1]);
  assert.equal(ids.length, 80);
  assert.deepEqual([...ids].sort((a, b) => a - b), COCO.map((c) => c[0]));
  for (const [title, list] of GROUPS) { assert.ok(title.length > 0 && list.length > 0); }
});

test('창 크기: 비율을 지키고, 높이가 모자라면 너비를 줄인다', () => {
  assert.deepEqual(windowSize(600, 1000, 4 / 3), { w: 600, h: 450 });
  assert.deepEqual(windowSize(600, 300, 4 / 3), { w: 400, h: 300 });
  assert.deepEqual(windowSize(2000, 2000, 4 / 3), { w: 720, h: 540 }); // 가장 큰 너비
  assert.deepEqual(windowSize(310, 400, 3 / 4), { w: 300, h: 400 }); // 세로로 든 휴대폰
  assert.deepEqual(windowSize(310, 40, 4 / 3), { w: 200, h: 150 }); // 너무 작아지지 않는다
  assert.deepEqual(windowSize(310, 300, NaN), windowSize(310, 300, 4 / 3));
  for (const r of [0.8, 1, 4 / 3, 16 / 9]) {
    const s = windowSize(332, 260, r);
    assert.ok(s.w <= 332 && Math.abs(s.w / s.h - r) < 0.02, `${r}: ${s.w}×${s.h}`);
  }
});

test('창 크기: 아주 길쭉한 그림도 너비와 높이가 범위 안이다', () => {
  assert.deepEqual(windowSize(332, 500, 20 / 9000), { w: 200, h: 500 }); // 세로로 긴 사진: 너비 200 을 지키고 높이는 쓸 수 있는 만큼만
  assert.deepEqual(windowSize(332, 500, 9000 / 20), { w: 332, h: 150 }); // 가로로 긴 사진: 높이 150 을 지킨다
  assert.deepEqual(windowSize(150, 500, 20 / 9000), { w: 150, h: 500 }); // 쓸 수 있는 너비가 200 보다 좁으면 그 너비
  for (const r of [1e-6, 0.002, 0.05, 0.2, 5, 20, 450, 1e6]) for (const [aw, mh] of [[310, 233], [332, 400], [568, 426], [700, 60]]) {
    const s = windowSize(aw, mh, r);
    assert.ok(s.w >= Math.min(200, aw) && s.w <= aw && s.h >= 150 && s.h <= Math.max(150, mh), `${r} ${aw}×${mh} → ${s.w}×${s.h}`);
  }
});

test('그림 자리: 창 안에 비율대로 가운데에 담는다', () => {
  assert.deepEqual(imageRect(400, 300, 4 / 3), { x: 0, y: 0, w: 400, h: 300 });
  assert.deepEqual(imageRect(200, 500, 0.1), { x: 75, y: 0, w: 50, h: 500 });
  assert.deepEqual(imageRect(300, 150, 10), { x: 0, y: 60, w: 300, h: 30 });
  const thin = imageRect(200, 500, 20 / 9000);
  assert.ok(thin.w > 1 && thin.w < 1.2 && thin.h === 500 && Math.abs(thin.x + thin.w / 2 - 100) < 1e-9);
  assert.deepEqual(imageRect(200, 100, NaN), { x: 0, y: 0, w: 200, h: 100 });
});

const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const noHits = (list) => list.every((a, i) => list.every((b, j) => i >= j || !hit(a, b)));

test('이름표 여럿: 하나뿐이거나 멀리 떨어져 있으면 제자리 그대로', () => {
  const far = [{ box: { x: 20, y: 80, w: 100, h: 90 }, tw: 70, th: 24 }, { box: { x: 250, y: 150, w: 100, h: 90 }, tw: 70, th: 24 }];
  assert.deepEqual(placeLabels(far, 400, 300), [{ x: 20, y: 56, w: 70, h: 24 }, { x: 250, y: 126, w: 70, h: 24 }]);
  assert.deepEqual(placeLabels([], 400, 300), []);
});

test('이름표 여럿: 겹치면 뒤의 것(점수 낮은 것)이 상자 안쪽 위로 비킨다', () => {
  const near = [{ box: { x: 100, y: 80, w: 120, h: 90 }, tw: 90, th: 24 }, { box: { x: 130, y: 84, w: 120, h: 90 }, tw: 90, th: 24 }];
  const at = placeLabels(near, 400, 300);
  assert.deepEqual(at[0], { x: 100, y: 56, w: 90, h: 24 }); // 앞의 것은 그대로
  assert.deepEqual(at[1], { x: 130, y: 86, w: 90, h: 24 }); // 상자 안쪽 위(틈 2px)
  assert.ok(noHits(at));
});

test('이름표 여럿: 안쪽 위도 막히면 안쪽 아래, 그다음은 세로로 비켜 쌓는다', () => {
  const same = { x: 100, y: 80, w: 120, h: 90 };
  const at = placeLabels(Array.from({ length: 6 }, () => ({ box: same, tw: 90, th: 24 })), 400, 300);
  assert.deepEqual(at.slice(0, 4).map((p) => p.y), [56, 82, 144, 172]); // 바깥 위, 안쪽 위, 안쪽 아래, 상자 아래 바깥
  assert.ok(noHits(at), JSON.stringify(at));
  for (const p of at) assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.w <= 400 && p.y + p.h <= 300);
});

test('이름표 여럿: 어떻게 놓아도 창 밖으로 나가지 않고, 5개까지는 가장 작은 창에서도 겹치지 않는다', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const W = 310; const H = 233; // 360px 화면의 창
  for (let round = 0; round < 400; round++) {
    const n = round % 2 ? 8 : 5;
    const items = Array.from({ length: n }, () => ({ box: { x: rnd() * W - 20, y: rnd() * H - 20, w: 20 + rnd() * 200, h: 20 + rnd() * 150 }, tw: 60 + Math.floor(rnd() * 80), th: 23 }));
    const at = placeLabels(items, W, H);
    assert.equal(at.length, n);
    for (const p of at) assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.w <= W + 1e-9 && p.y + p.h <= H + 1e-9, JSON.stringify(p));
    // 23px 이름표 4개가 어디에 놓여 있어도 233px 안에는 27px(이름표와 틈) 넘는 빈 곳이 남는다. 그래서 5개까지는 반드시 비킬 수 있다.
    if (n === 5) assert.ok(noHits(at), `${round}: ${JSON.stringify(at)}`);
  }
});

test("'지금 찾은 것' 줄 줄이기: 앞의 이름을 남기고 나머지 상자 수를 적는다", () => {
  const dets = [{ name: '사과', score: 0.9 }, { name: '컵', score: 0.8 }, { name: '사과', score: 0.7 }, { name: '책', score: 0.6 }, { name: '시계', score: 0.55 }];
  assert.deepEqual(nowParts(dets), [{ text: '사과 2개', n: 2 }, { text: '컵', n: 1 }, { text: '책', n: 1 }, { text: '시계', n: 1 }]);
  assert.equal(nowShort(dets, 4), '사과 2개, 컵, 책, 시계');
  assert.equal(nowShort(dets, 9), nowLine(dets));
  assert.equal(nowShort(dets, 3), '사과 2개, 컵, 책 외 1개');
  assert.equal(nowShort(dets, 1), '사과 2개 외 3개');
  assert.equal(nowShort(dets, 0), '사과 2개 외 3개'); // 이름 하나는 늘 남긴다
  assert.equal(nowShort([{ name: '컵', score: 0.8 }, { name: '사과', score: 0.9 }, { name: '사과', score: 0.7 }], 1), '사과 2개 외 1개');
});

test('이름표 자리: 보통은 상자 왼쪽 위 바깥', () => {
  assert.deepEqual(placeLabel({ x: 100, y: 80, w: 120, h: 90 }, 70, 24, 400, 300), { x: 100, y: 56, inside: false });
});

test('이름표 자리: 위로 나가면 상자 안쪽으로 뒤집는다', () => {
  assert.deepEqual(placeLabel({ x: 100, y: 10, w: 120, h: 90 }, 70, 24, 400, 300), { x: 100, y: 10, inside: true });
  assert.deepEqual(placeLabel({ x: 100, y: 0, w: 120, h: 300 }, 70, 24, 400, 300), { x: 100, y: 0, inside: true });
});

test('이름표 자리: 오른쪽·왼쪽·아래로 나가면 안으로 민다', () => {
  assert.deepEqual(placeLabel({ x: 370, y: 80, w: 30, h: 90 }, 70, 24, 400, 300), { x: 330, y: 56, inside: false });
  assert.deepEqual(placeLabel({ x: -20, y: 80, w: 60, h: 90 }, 70, 24, 400, 300), { x: 0, y: 56, inside: false });
  assert.deepEqual(placeLabel({ x: 10, y: 310, w: 60, h: 20 }, 70, 24, 400, 300), { x: 10, y: 276, inside: false });
});

test('이름표 자리: 어떤 상자든 이름표가 창 밖으로 나가지 않는다', () => {
  const W = 310; const H = 233; const tw = 118; const th = 23;
  for (let x = -40; x <= W + 40; x += 17) for (let y = -40; y <= H + 40; y += 13) for (const [w, h] of [[10, 10], [80, 60], [400, 300]]) {
    const at = placeLabel({ x, y, w, h }, tw, th, W, H);
    assert.ok(at.x >= 0 && at.y >= 0 && at.x + tw <= W && at.y + th <= H, `${x},${y} ${w}×${h} → ${at.x},${at.y}`);
  }
});

test('그리는 차례: 점수 높은 것이 나중에(위에) 그려진다', () => {
  const dets = [{ name: '컵', score: 0.9 }, { name: '책', score: 0.6 }, { name: '시계', score: 0.99 }];
  assert.deepEqual(drawOrder(dets).map((d) => d.name), ['책', '컵', '시계']);
  assert.equal(dets[0].name, '컵'); // 받은 것은 건드리지 않는다
});

test("이름표와 '지금 찾은 것' 줄의 글", () => {
  assert.equal(labelText({ name: '컵', score: 0.874 }), '컵 87%');
  assert.equal(labelText({ name: '정지 표지판', score: 0.999 }), '정지 표지판 100%');
  assert.equal(nowLine([]), '');
  assert.equal(nowLine([{ name: '책', score: 0.6 }, { name: '컵', score: 0.9 }]), '컵, 책');
  assert.equal(nowLine([{ name: '사과', score: 0.6 }, { name: '컵', score: 0.7 }, { name: '사과', score: 0.9 }, { name: '사과', score: 0.8 }]), '사과 3개, 컵');
});

test('기준 값: 상자 8개, 점수 50%, 느림 0.7초', () => {
  assert.equal(MAX_BOXES, 8);
  assert.equal(MIN_SCORE, 0.5);
  assert.equal(SLOW_MS, 700);
});

test('맛보기 쪽: 보안 정책과 푸터가 들머리와 같고, 실행기에는 맛보기가 없다', async () => {
  const [index, taste, run] = await Promise.all([read('index.html'), read('taste.html'), read('run.html')]);
  const csp = (html) => html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)[1];
  const foot = (html) => html.match(/<footer class="foot">[\s\S]*?<\/footer>/)[0];
  assert.equal(csp(taste), csp(index));
  assert.equal(foot(taste), foot(index));
  assert.doesNotMatch(foot(taste), /SUITE|TensorFlow/);
  assert.match(taste, /<html lang="ko">/);
  assert.match(taste, /href="index\.html#entry-title"/);
  assert.match(index, /id="entry-title"/);
  assert.equal(index.split('href="taste.html"').length - 1, 1);
  assert.ok(index.indexOf('href="taste.html"') > index.indexOf('id="machine"'), '예시 기계보다 앞서지 않는다');
  assert.doesNotMatch(run, /taste|coco/);
  for (const p of ['og:title', 'og:description', 'og:type', 'og:url', 'og:image', 'og:image:alt', 'og:locale']) assert.match(taste, new RegExp(`property="${p}" content="[^"]+"`), p);
  for (const file of ['js/machine.js', 'js/entry.js', 'js/run.js', 'js/model.js']) assert.doesNotMatch(await read(file), /coco-ssd|detect\.js|taste\.js/, `${file} 는 탐지 모델을 모른다`);
});

test('맛보기 스타일: 새 색을 만들지 않는다', async () => {
  const css = await read('css/style.css');
  const part = css.slice(css.indexOf('/* ---- 맛보기'), css.indexOf('/* ---- 푸터 */'));
  assert.ok(part.length > 500);
  assert.doesNotMatch(part, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|gradient|box-shadow|text-shadow|transition|animation/);
  const used = new Set([...part.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]));
  for (const v of used) assert.ok(['--ink', '--paper', '--line', '--frame', '--win-h', '--win-w', '--now'].includes(v), v);
  const js = await read('js/taste.js');
  assert.doesNotMatch(js, /#[0-9a-fA-F]{6}\b|rgba?\(/);
});

test('실린 탐지 모델: 파일 4개가 docs/TASTE.md 에 적은 해시와 같다', async () => {
  const doc = await read('docs/TASTE.md');
  let total = 0;
  for (const name of ['model.json', 'group1-shard1of3.bin', 'group1-shard2of3.bin', 'group1-shard3of3.bin']) {
    const url = new URL(`lib/coco-ssd/${name}`, ROOT);
    const sha = createHash('sha256').update(await readFile(url)).digest('hex');
    total += (await stat(url)).size;
    assert.ok(doc.includes(sha), `${name} ${sha}`);
  }
  assert.equal(total, 9268632);
  const model = JSON.parse(await read('lib/coco-ssd/model.json'));
  assert.deepEqual(model.weightsManifest.map((g) => g.paths.length), [3]);
  assert.ok(model.weightsManifest[0].weights.some((w) => w.quantization?.dtype === 'float16'));
  assert.match(await read('lib/LICENSE-coco-ssd.txt'), /Apache License/);
});
