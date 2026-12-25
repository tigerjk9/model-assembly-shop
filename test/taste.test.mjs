// 맛보기의 계산을 확인한다: node --test test/*.test.mjs
// 겹친 상자 걷어 내기(pick), 한국어 이름 80가지, 창 크기와 이름표 자리, 화면 글. 브라우저 없이 돈다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { NAMES_EN, pick } from '../js/detect.js';
import { COCO, GROUPS, NAMES_KO, nameOf } from '../js/coco-names.js';
import { KNOWN_COUNT, MAX_BOXES, MIN_SCORE, SLOW_MS, drawOrder, labelText, nowLine, placeLabel, windowSize } from '../js/taste.js';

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
  for (const r of [0.5, 0.75, 1, 4 / 3, 16 / 9]) {
    const s = windowSize(332, 260, r);
    assert.ok(s.w <= 332 && Math.abs(s.w / s.h - r) < 0.02, `${r}: ${s.w}×${s.h}`);
  }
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
  for (const v of used) assert.ok(['--ink', '--paper', '--line', '--frame', '--ratio', '--win-w', '--now'].includes(v), v);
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
