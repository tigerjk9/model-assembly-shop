// 조립 화면의 순수 부분: 쓰던 내용 → 설계서, 글자 수 제한, 보관과 복원, QR 왕복.
// node --test test/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { COLORS, EXAMPLE, LIMITS, decodeSpec, encodeSpec, validateSpec } from '../js/spec.js';
import { guessNoiseIndex } from '../js/model-audio.js';
import { COLOR_NAMES, KIND_LINES, buildSpec, draftFromSpec, emptyDraft, fields, hasWork, loadDraft, maxStep, measure, overText, problems, saveDraft, specFromDraft, titleOf, withModel } from '../js/make-state.js';
import { QR_DENSE, QR_MAX, QR_QUIET, qrMatrix, qrPixels, qrScale } from '../js/qr.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const jsQR = createRequire(import.meta.url)('./vendor/jsQR-1.4.0.cjs');
const model = (labels, kind = 'image', ref = 'tm:abcdef123') => ({ ref, kind, labels });
const made = (over = {}) => ({ ...withModel(emptyDraft(), model(['Class 1', 'Class 2'])), ...over });

// ---------- 쓰던 내용 → 설계서
test('처음 상태: 모델이 없으면 설계서를 만들지 않고 1단계에 머문다', () => {
  const d = emptyDraft();
  assert.equal(d.step, 1);
  assert.equal(d.min, 90);
  assert.equal(specFromDraft(d), null);
  assert.equal(buildSpec(d), null);
  assert.equal(maxStep(d), 1);
  assert.equal(hasWork(d), false);
});

test('모델을 넣으면 이름표마다 답 칸이 생기고 색을 8색에서 돌려 준다', () => {
  const d = withModel(emptyDraft(), model(Array.from({ length: 10 }, (_, i) => ` 답${i} `)));
  assert.equal(d.items.length, 10);
  assert.equal(d.items[0].label, '답0'); // 이름표는 설계서와 같은 함수로 다듬는다
  assert.equal(d.items[0].name, '답0');
  assert.deepEqual(d.items.map((it) => it.color), [...COLORS, COLORS[0], COLORS[1]]);
  assert.equal(d.quiet, null);
  assert.equal(maxStep(d), 5); // 단계가 하나 늘었다(시험하기). 링크는 시험을 마쳐야 나온다(test/trial.test.mjs)
  assert.equal(hasWork(d), true);
});

test('도감: 쓴 내용이 그대로 설계서가 되고 다른 틀의 항목은 실리지 않는다', () => {
  const d = made({ title: ' 우리 반 도감 ', by: '초록 모둠', min: 80, unsure: '다시 비춰 주세요', goal: '안 쓰는 목표' });
  Object.assign(d.items[0], { name: '고양이', text: '야옹', color: 'teal', hint: '안 쓰는 실마리', do: '안 쓰는 할 일' });
  const s = buildSpec(d);
  assert.deepEqual(s, {
    v: 1, kind: 'dogam', title: '우리 반 도감', by: '초록 모둠', model: 'tm:abcdef123', min: 0.8, unsure: '다시 비춰 주세요',
    items: [{ label: 'Class 1', name: '고양이', text: '야옹', color: 'teal' }, { label: 'Class 2', name: 'Class 2', text: '', color: 'orange' }],
  });
});

test('찾기 미션과 안내원: 그 틀의 항목만 실린다', () => {
  const d = made({ kind: 'mission', goal: '두 가지를 찾아라' });
  Object.assign(d.items[0], { hint: '빨간 것', do: '할 일' });
  const m = buildSpec(d);
  assert.equal(m.kind, 'mission');
  assert.equal(m.goal, '두 가지를 찾아라');
  assert.equal(m.items[0].hint, '빨간 것');
  assert.equal('do' in m.items[0], false);
  assert.equal('hint' in m.items[1], false);
  const g = buildSpec({ ...d, kind: 'guide' });
  assert.equal(g.kind, 'guide');
  assert.equal(g.items[0].do, '할 일');
  assert.equal('hint' in g.items[0], false);
  assert.equal('goal' in g, false);
  // 틀을 바꿔도 쓴 내용은 남는다(쓰던 내용에는 세 틀의 항목이 다 들어 있다)
  assert.equal(d.items[0].do, '할 일');
});

test('빈 제목과 빈 이름: 실행기에 나올 말로 채워진다', () => {
  const d = made({ kind: 'guide' });
  d.items[0].name = '   ';
  assert.equal(titleOf(d), '이름 없는 안내원');
  const s = buildSpec(d);
  assert.equal(s.title, '이름 없는 안내원');
  assert.equal(s.items[0].name, 'Class 1'); // 이름표로
});

test('만든 설계서는 링크로 왕복한다(조립 화면 → 실행기)', async () => {
  for (const kind of ['dogam', 'mission', 'guide']) {
    const d = made({ kind, title: '한글 제목 <b>', goal: '목표', by: '별명' });
    Object.assign(d.items[1], { name: '둘째', text: '줄\n바꿈', hint: '실마리', do: '할 일' });
    const s = buildSpec(d);
    assert.deepEqual(await decodeSpec(await encodeSpec(s)), s);
    assert.deepEqual(validateSpec(s), s);
  }
});

// ---------- 모델 바꾸기와 소리 모델
test('모델을 바꾸면 이름표가 같은 답에 쓴 내용은 남고, 없어진 답은 버린다', () => {
  let d = made();
  Object.assign(d.items[1], { name: '개', text: '멍멍', color: 'pink' });
  d = withModel(d, model(['새 답', 'Class 2'], 'image', 'tm:zzzzzz999'));
  assert.equal(d.model, 'tm:zzzzzz999');
  assert.deepEqual(d.items.map((it) => it.label), ['새 답', 'Class 2']);
  assert.deepEqual([d.items[1].name, d.items[1].text, d.items[1].color], ['개', '멍멍', 'pink']);
  assert.equal(d.items[0].text, '');
});

test('소리 모델: 배경 소음을 이름표로 짐작해 두고, 고른 값은 설계서의 quiet 가 된다', () => {
  let d = withModel(emptyDraft(), model(['배경 소음', '박수', '휘파람'], 'audio'), guessNoiseIndex);
  assert.equal(d.quiet, '배경 소음');
  assert.equal(buildSpec(d).quiet, '배경 소음');
  assert.equal(fields(d).some((f) => f.id.startsWith('item-0-')), false); // 배경 소음에는 쓸 칸이 없다
  d = { ...d, quiet: '' }; // '없음'을 골랐다
  assert.equal(buildSpec(d).quiet, '');
  d = withModel(d, model(['배경 소음', '박수', '휘파람'], 'audio'), guessNoiseIndex); // 같은 모델을 다시 확인해도 고른 것은 그대로
  assert.equal(d.quiet, '');
  const none = withModel(emptyDraft(), model(['가', '나'], 'audio'), guessNoiseIndex); // 짐작할 이름표가 없으면 '없음'
  assert.equal(none.quiet, '');
  const image = withModel(d, model(['가', '나'], 'image', 'tm:other12345'), guessNoiseIndex); // 이미지 모델로 바꾸면 quiet 를 싣지 않는다
  assert.equal(image.quiet, null);
  assert.equal('quiet' in buildSpec(image), false);
});

test('답이 30개를 넘는 이름표 목록은 30개까지만 쓴다', () => {
  assert.equal(withModel(emptyDraft(), model(Array.from({ length: 40 }, (_, i) => `c${i}`))).items.length, LIMITS.items);
});

// ---------- 글자 수 제한
test('글자 수는 설계서와 같은 방식으로 센다(다듬은 뒤의 글자 수, 이모지는 한 글자)', () => {
  assert.deepEqual(measure('  가나  다 ', 30), { len: 4, max: 30, over: false, left: 26 });
  assert.equal(measure('🙂🙂', 30).len, 2);
  assert.equal(measure('가'.repeat(31), 30).over, true);
  assert.equal(measure('줄\n바꿈', 300, true).len, 4);
  assert.equal(overText(measure('가'.repeat(34), 30)), '30자까지 쓸 수 있습니다. 지금 34자입니다. 4자를 줄여 주세요.');
});

test('넘친 칸이 있으면 링크를 만들지 않고 3단계에 머문다. 줄이면 다시 된다', () => {
  const d = made({ kind: 'guide', title: '가'.repeat(61) });
  d.items[1].do = '가'.repeat(41);
  assert.deepEqual(problems(d).map((f) => f.id), ['title', 'item-1-do']);
  assert.equal(maxStep(d), 3);
  assert.equal(buildSpec(d), null);
  d.title = '가'.repeat(60); d.items[1].do = '가'.repeat(40);
  assert.equal(problems(d).length, 0);
  assert.equal(Array.from(buildSpec(d).items[1].do).length, 40);
});

test('틀에 없는 칸은 세지 않는다: 도감에서는 넘친 할 일과 목표가 걸림돌이 아니다', () => {
  const d = made({ kind: 'dogam', goal: '가'.repeat(200) });
  d.items[0].do = '가'.repeat(200); d.items[0].hint = '가'.repeat(200);
  assert.equal(problems(d).length, 0);
  assert.ok(buildSpec(d));
  assert.deepEqual(problems({ ...d, kind: 'mission' }).map((f) => f.id), ['goal', 'item-0-hint']);
  assert.deepEqual(fields(d).map((f) => f.id), ['title', 'by', 'item-0-name', 'item-0-text', 'item-1-name', 'item-1-text', 'unsure']);
  assert.deepEqual(fields(d).map((f) => f.max), [60, 30, 30, 300, 30, 300, 300]);
});

// ---------- 고쳐 쓰기
test('설계서를 가져와 고쳐 쓴다: 내용이 그대로 옮겨지고 다시 만들면 같은 설계서다', () => {
  const guide = validateSpec({ v: 1, kind: 'guide', title: '분리배출 안내원', by: '별명', model: 'tm:abcdef123', min: 0.75, unsure: '모름', quiet: '', items: [{ label: 'a', name: '플라스틱', text: '설명', do: '통에 넣기', color: 'blue' }, { label: 'b' }] });
  const d = draftFromSpec(guide);
  assert.equal(d.step, 3);
  assert.equal(d.min, 75);
  assert.equal(d.link, 'https://teachablemachine.withgoogle.com/models/abcdef123/');
  assert.deepEqual(buildSpec(d), { ...guide, items: [guide.items[0], { ...guide.items[1], color: 'orange' }] }); // 색은 순서대로 정해 적는다
  const ex = draftFromSpec(validateSpec(EXAMPLE));
  assert.equal(ex.link, '');
  assert.deepEqual(buildSpec(ex), validateSpec(EXAMPLE));
});

// ---------- 보관과 복원
test('보관한 내용은 그대로 돌아온다', () => {
  const d = made({ kind: 'mission', title: '제목', by: '별명', goal: '목표', min: 77, unsure: '모름', step: 3, link: 'https://teachablemachine.withgoogle.com/models/abcdef123/' });
  Object.assign(d.items[0], { name: '가', text: '설명', hint: '실마리', do: '할 일', color: 'pink' });
  assert.deepEqual(loadDraft(saveDraft(d)), d);
});

test('보관한 것이 망가졌거나 누가 고쳤으면: 못 쓰는 값은 버리고 넘치는 값은 자른다', () => {
  assert.equal(loadDraft('{'), null);
  assert.equal(loadDraft('null'), null);
  assert.equal(loadDraft('[]'), null);
  assert.equal(loadDraft('{"v":2}'), null);
  const d = loadDraft(JSON.stringify({
    v: 1, step: 4, kind: 'quiz', title: 7, by: ['x'], goal: null, min: 500, unsure: '가'.repeat(5000), quiet: 'nope', model: 'tm:abcdef123', modelKind: 'video',
    items: [{ label: ' a ', name: '<img onerror=x>', text: 3, color: 'black', hint: {}, do: null }, null, { name: '이름표 없음' }, 'x', ...Array.from({ length: 40 }, (_, i) => ({ label: `c${i}` }))],
  }));
  assert.equal(d.kind, 'dogam');
  assert.equal(d.title, '');
  assert.equal(d.by, '');
  assert.equal(d.min, 99);
  assert.equal(Array.from(d.unsure).length, 2000);
  assert.equal(d.quiet, 'nope'); // 조용한 답은 다듬은 이름표면 받는다. 답 칸에 없는 이름표여도 된다(실행기는 모델에 없는 이름표면 짐작으로 돌아간다)
  assert.equal(d.modelKind, null);
  assert.deepEqual(d.items[0], { label: 'a', name: '<img onerror=x>', text: '', color: 'red', hint: '', do: '' }); // 글은 글자 그대로 둔다(화면에는 textContent 와 value 로만 넣는다)
  assert.ok(d.items.length <= LIMITS.items && d.items.every((it) => typeof it.label === 'string'));
  assert.equal(d.step, 3); // 넘친 칸(모름 문구)이 있어 4단계로는 못 간다
  const bad = loadDraft(JSON.stringify({ v: 1, step: 3, model: 'https://evil.example/', items: [{ label: 'a' }] }));
  assert.equal(bad.model, null);
  assert.equal(bad.items.length, 0);
  assert.equal(bad.step, 1);
  assert.equal(loadDraft(JSON.stringify({ v: 1, step: -3 })).step, 1);
});

test('색 이름과 틀의 한 문장이 모두 있다', () => {
  assert.deepEqual(Object.keys(COLOR_NAMES), COLORS);
  assert.deepEqual(Object.values(COLOR_NAMES), ['빨강', '주황', '노랑', '초록', '청록', '파랑', '보라', '분홍']);
  assert.deepEqual(Object.keys(KIND_LINES), ['dogam', 'mission', 'guide']);
});

// ---------- QR
const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const longLink = (n) => { let s = 'https://model-assembly-shop.vercel.app/run.html#s=z'; let a = 7; while (s.length < n) { a = (Math.imul(a, 1103515245) + 12345) >>> 0; s += abc[(a >>> 8) % 64]; } return s; };
const read = (m, scale = 4) => { const px = qrPixels(m, scale); return jsQR(px.data, px.width, px.height)?.data ?? null; };

test('QR 왕복: 만든 QR 을 읽으면 같은 링크가 나온다(한글이 든 설계서의 실제 링크)', async () => {
  for (const kind of ['dogam', 'mission', 'guide']) {
    const d = draftFromSpec(validateSpec({ ...EXAMPLE, kind, goal: '사과와 오렌지를 모두 찾아라' }));
    for (const it of d.items) { it.hint = '빨갛고 둥근 과일'; it.do = '깨끗이 씻어서 껍질째 먹기'; }
    const link = `https://model-assembly-shop.vercel.app/run.html#s=${await encodeSpec(buildSpec(d))}`;
    const m = qrMatrix(link);
    assert.ok(m, kind);
    assert.equal(read(m), link);
    assert.deepEqual(await decodeSpec(read(m).split('#s=')[1]), buildSpec(d)); // QR 에서 읽은 링크로 같은 설계서가 열린다
  }
});

test('QR 왕복: 길이 60자부터 한도 2,000자까지. 짧으면 오류 정정 M, 길면 L', () => {
  for (const [n, level] of [[60, 'M'], [300, 'M'], [600, 'M'], [601, 'L'], [QR_DENSE, 'L'], [1500, 'L'], [QR_MAX, 'L']]) {
    const link = longLink(n);
    const m = qrMatrix(link);
    assert.equal(m.level, level, String(n));
    assert.equal(read(m, 3), link, String(n));
  }
  assert.equal(qrMatrix(longLink(QR_MAX)).size, 149);
});

test('QR 에 담지 못하는 것: 한도를 넘는 링크, 빈 글, 주소 글자가 아닌 것', () => {
  assert.equal(qrMatrix(longLink(QR_MAX + 1)), null);
  assert.equal(qrMatrix(''), null);
  assert.equal(qrMatrix('https://example.com/한글'), null);
  assert.equal(qrMatrix('a\nb'), null);
  // 한도를 풀어 주면 칸 계산기는 2,953자까지 담는다(가장 큰 크기 177칸, 오류 정정 L)
  assert.equal(qrMatrix(longLink(2953), 99999).size, 177);
  assert.equal(qrMatrix(longLink(2954), 99999), null);
});

test('QR 그림: 둘레 여백 4칸, 잉크와 종이 두 색, 명암비 7:1 이상', () => {
  assert.equal(QR_QUIET, 4);
  const m = qrMatrix('https://model-assembly-shop.vercel.app/run.html');
  const scale = 5;
  const px = qrPixels(m, scale);
  assert.equal(px.width, (m.size + 8) * scale);
  const at = (x, y) => Array.from(px.data.slice((y * px.width + x) * 4, (y * px.width + x) * 4 + 4));
  const colors = new Set();
  for (let y = 0; y < px.height; y++) for (let x = 0; x < px.width; x++) {
    const c = at(x, y).join(',');
    colors.add(c);
    const inQuiet = x < 4 * scale || y < 4 * scale || x >= px.width - 4 * scale || y >= px.height - 4 * scale;
    if (inQuiet) assert.equal(c, '242,244,241,255');
  }
  assert.deepEqual([...colors].sort(), ['22,38,74,255', '242,244,241,255']);
  assert.equal(at(4 * scale, 4 * scale).join(','), '22,38,74,255'); // 위치 찾기 무늬의 모서리
  const lum = ([r, g, b]) => [r, g, b].map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
  assert.ok((lum([242, 244, 241]) + 0.05) / (lum([22, 38, 74]) + 0.05) >= 7);
  assert.equal(qrScale(m, 1200, 4), Math.floor(1200 / (m.size + 8)));
  assert.equal(qrScale(qrMatrix(longLink(2000)), 300, 3), 3); // 아무리 촘촘해도 칸 하나는 3점 이상
});

test('QR 칸 계산기는 앱에 실은 파일이고 라이선스 표기가 있다', async () => {
  const lib = await readFile(join(ROOT, 'lib', 'qrcode.js'), 'utf8');
  assert.match(lib, /Kazuhiko Arase/);
  assert.match(lib, /MIT license/);
  assert.doesNotMatch(lib, /https?:\/\/(?!www\.d-project\.com|www\.opensource\.org|www\.denso-wave\.com|www\.w3\.org)/); // 설명 주석과 SVG 이름공간 말고는 바깥 주소가 없다
  assert.doesNotMatch(lib, /fetch\(|XMLHttpRequest|import\(/); // 통신하지 않는다
  assert.match(await readFile(join(ROOT, 'lib', 'LICENSE-qrcode-generator.txt'), 'utf8'), /The MIT License/);
  const ignore = await readFile(join(ROOT, '.vercelignore'), 'utf8');
  assert.match(ignore, /^test\/$/m); // 읽기 시험용 jsQR 은 test/vendor 에만 있고 배포에서 빠진다
});
