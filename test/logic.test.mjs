// 화면 없이 도는 단위 시험: 설계서, 링크 해석과 자르기, 판정, 기계의 순수 함수, 색과 CSS 규칙.
// node --test test/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { COLORS, EXAMPLE, LIMITS, SpecError, cleanLabel, cleanText, colorOf, decodeSpec, encodeSpec, readHash, specFromLabels, specKey, validateSpec } from '../js/spec.js';
import { GRAY_WEIGHTS, ModelError, cropBox, fetchMetadata, loadError, modelBase, modelKind, readMetadata, tmBase } from '../js/model.js';
import { MIN_PART, PART_NAMES, POSE_SIZE, SKELETON, bonesOf, decodeMultiplePoses, padFor, poseFrom, poseSettings, posenetUrl } from '../js/model-pose.js';
import { BACKGROUND_NOISE_TAG, FRAME_MS, LISTEN_DEFAULTS, MicError, Tracker, guessNoiseIndex, inkOf, packFrames, quietIndex } from '../js/model-audio.js';
import { JUDGE_DEFAULTS, SOUND_JUDGE, argmax, createJudge, judgeOnce } from '../js/judge.js';
import { createAbsence, fileKind, limitLine, pickFile, resolveItems, shouldMirror, showPct, windowSide } from '../js/machine.js';
import { table } from '../tools/contrast.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const spec = (over = {}) => ({ v: 1, kind: 'dogam', title: '시험 도감', by: '시험', model: 'sample', min: 0.9, unsure: '', items: [{ label: '가', name: '가', text: '' }], ...over });
const rejects = async (fn, code) => { await assert.rejects(fn, (e) => e instanceof SpecError && e.code === code && /[가-힣]/.test(e.message)); };
const b64url = (s) => Buffer.from(s, 'utf8').toString('base64url');

// ---------- 설계서
test('예시 설계서는 그대로 통과하고 사실만 적은 두 답을 가진다', () => {
  const s = validateSpec(EXAMPLE);
  assert.equal(s.title, '사과와 오렌지 도감');
  assert.deepEqual(s.items.map((i) => i.label), ['사과', '오렌지']);
  assert.match(s.items[1].text, /주황색 공/); // 예시 모델의 한계를 숨기지 않는다
});

test('설계서 왕복: 압축(z)과 비압축(j) 모두 같은 내용으로 돌아온다', async () => {
  const s = spec({ title: '한글 제목 🙂 <b>굵게</b>', items: [{ label: 'Class 1', name: '고양이', text: '줄\n바꿈 "따옴표" & 꺾쇠 <img src=x onerror=alert(1)>', color: 'teal' }, { label: 'Class 2', name: '개', text: '' }] });
  const z = await encodeSpec(s);
  const j = await encodeSpec(s, { compress: false });
  assert.equal(z[0], 'z');
  assert.equal(j[0], 'j');
  assert.match(z, /^[A-Za-z0-9_-]+$/);
  assert.match(j, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(await decodeSpec(z), validateSpec(s));
  assert.deepEqual(await decodeSpec(j), validateSpec(s));
  assert.equal((await decodeSpec(z)).items[0].text, s.items[0].text); // 글은 한 글자도 바꾸지 않는다(화면에서는 textContent 로만 넣는다)
});

test('긴 설계서(답 30개, 설명 300자)는 압축하면 짧아진다', async () => {
  const items = Array.from({ length: 30 }, (_, i) => ({ label: `답${i}`, name: `답${i}`, text: '가나다라마바사아자차'.repeat(30) }));
  const z = await encodeSpec(spec({ items }));
  const j = await encodeSpec(spec({ items }), { compress: false });
  assert.ok(z.length < j.length / 5, `${z.length} vs ${j.length}`);
  assert.equal((await decodeSpec(z)).items.length, 30);
});

test('망가진 설계서는 한국어 안내가 든 SpecError 로 거절한다', async () => {
  const good = await encodeSpec(spec());
  for (const bad of ['', 'z', 'x' + good.slice(1), good.slice(0, 8), good.slice(0, -3) + '!!!', 'zAAAA', 'j' + b64url('{"v":1,'), 'j' + b64url('[1,2]'), 'j' + b64url('"글"'), 'j' + b64url('null')]) {
    await rejects(() => decodeSpec(bad), 'broken');
  }
  await rejects(() => decodeSpec(undefined), 'broken');
  await rejects(() => decodeSpec('j' + b64url(JSON.stringify(spec({ items: 'x' })))), 'broken');
  await rejects(() => decodeSpec('j' + b64url(JSON.stringify(spec({ items: [{ name: '이름표 없음' }] })))), 'broken');
  await rejects(() => decodeSpec('j' + b64url(JSON.stringify(spec({ title: 123 })))), 'broken');
});

test('모르는 버전, 모르는 틀, 잘못된 모델 주소를 가려 안내한다', async () => {
  await rejects(() => decodeSpec('j' + b64url(JSON.stringify(spec({ v: 2 })))), 'version');
  await rejects(() => decodeSpec('j' + b64url(JSON.stringify(spec({ v: 0 })))), 'broken');
  await rejects(() => decodeSpec('j' + b64url(JSON.stringify(spec({ kind: 'quiz' })))), 'kind');
  for (const model of ['https://evil.example/model/', 'tm:', 'tm:../../x', 'tm:abc', 'file', 7]) {
    await rejects(() => decodeSpec('j' + b64url(JSON.stringify(spec({ model })))), 'model');
  }
  assert.equal(validateSpec(spec({ model: 'tm:aBcD1234x' })).model, 'tm:aBcD1234x');
});

test('지나치게 큰 값은 거절하고, 딱 한계까지는 받는다', async () => {
  const item = (o) => ({ label: '가', name: '가', text: '', ...o });
  assert.doesNotThrow(() => validateSpec(spec({ title: '가'.repeat(LIMITS.title) })));
  assert.doesNotThrow(() => validateSpec(spec({ items: [item({ name: '가'.repeat(LIMITS.name), text: '가'.repeat(LIMITS.text) })] })));
  assert.doesNotThrow(() => validateSpec(spec({ items: Array.from({ length: LIMITS.items }, () => item()) })));
  const tooBig = [
    spec({ title: '가'.repeat(LIMITS.title + 1) }),
    spec({ items: [item({ name: '가'.repeat(LIMITS.name + 1) })] }),
    spec({ items: [item({ text: '가'.repeat(LIMITS.text + 1) })] }),
    spec({ unsure: '가'.repeat(LIMITS.text + 1) }),
    spec({ items: Array.from({ length: LIMITS.items + 1 }, () => item()) }),
  ];
  for (const s of tooBig) await rejects(() => decodeSpec('j' + b64url(JSON.stringify(s))), 'too-big');
  await rejects(() => decodeSpec('j' + 'A'.repeat(LIMITS.encoded + 10)), 'too-big');
});

test('압축 폭탄(작게 눌러 둔 아주 큰 내용)은 다 풀지 않고 거절한다', async () => {
  const huge = new Uint8Array(4_000_000).fill(32);
  const packed = new Uint8Array(await new Response(new Blob([huge]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
  assert.ok(packed.length < LIMITS.encoded);
  await rejects(() => decodeSpec('z' + Buffer.from(packed).toString('base64url')), 'too-big');
});

test('기준선은 0.5~0.99 로 다듬고, 색은 8색 이름만 받는다', () => {
  assert.equal(validateSpec(spec({ min: 0.2 })).min, 0.5);
  assert.equal(validateSpec(spec({ min: 3 })).min, 0.99);
  assert.equal(validateSpec(spec({ min: 'x' })).min, 0.9);
  assert.equal(validateSpec(spec({ min: 0.75 })).min, 0.75);
  const s = validateSpec(spec({ items: [{ label: '가', color: 'red' }, { label: '나', color: 'javascript:alert(1)' }, { label: '다' }] }));
  assert.equal(s.items[0].color, 'red');
  assert.equal('color' in s.items[1], false);
  assert.deepEqual(s.items.map((it, i) => colorOf(it, i)), ['red', 'orange', 'yellow']);
  assert.equal(colorOf(undefined, 9), COLORS[1]); // 8색을 넘으면 처음부터 다시
  assert.equal(s.items[1].name, '나'); // 이름이 없으면 이름표를 쓴다
});

test('이름표로 빈 도감 설계서를 만든다', async () => {
  const s = specFromLabels('aBcD1234x', ['nighttime', 'daytime', '']);
  assert.equal(s.title, '내 모델 도감');
  assert.equal(s.model, 'tm:aBcD1234x');
  assert.deepEqual(s.items.map((i) => [i.label, i.name, i.text]), [['nighttime', 'nighttime', ''], ['daytime', 'daytime', ''], ['', '답 3', '']]);
  assert.deepEqual(await decodeSpec(await encodeSpec(s)), s);
});

test('글 다듬기: 글자 방향 제어 문자와 제어 문자를 지우고, 쌓인 결합 문자를 셋까지로 줄인다', () => {
  const marks = '\u0301'.repeat(20);
  assert.equal(cleanText(`\u202E거꾸로${marks}`), '거꾸로\u0301\u0301\u0301');
  for (const ch of ['\u202A', '\u202B', '\u202C', '\u202D', '\u202E', '\u2066', '\u2067', '\u2068', '\u2069', '\u200E', '\u200F', '\u061C', '\u0000', '\u0007', '\u001B', '\u007F', '\u0085', '\u009F', '\u200B', '\u2060', '\uFEFF', '\u00AD']) {
    assert.equal(cleanText(`가${ch}나`).replace(' ', ''), '가나', `U+${ch.codePointAt(0).toString(16)}`);
  }
  assert.equal(cleanText('\uD800짝 잃은 대리 문자\uDC00'), '짝 잃은 대리 문자');
  assert.equal(cleanText('  여러   빈칸과\n줄 바꿈\t탭  '), '여러 빈칸과 줄 바꿈 탭');
  assert.equal(cleanText('  설명은\r\n줄 바꿈을\u2028남긴다  ', true), '설명은\n줄 바꿈을\n남긴다');
  assert.equal(cleanText('e\u0323\u0302'), 'ệ'); // 같은 글자의 다른 표기는 하나로(NFC)
  assert.equal(cleanText('가족 \u{1F468}\u200D\u{1F469}\u200D\u{1F467}'), '가족 \u{1F468}\u200D\u{1F469}\u200D\u{1F467}'); // 이음 문자는 남긴다
  assert.equal(/\p{M}{4,}/u.test(cleanText(`Z${'\u0489\u0353\u0346'.repeat(9)} 거${marks}`)), false);
  assert.equal(cleanText(null), '');
  // 두 번 다듬어도 같다(설계서와 모델 양쪽을 같은 함수로 다듬어 견주므로 꼭 필요하다)
  for (const raw of [`\u202E거꾸로${marks}`, 'a\u200B\u0301', '고양이 ', `${'긴'.repeat(100)} 끝`, 'e\u0323\u0302\u0301\u0301\u0301', ' \u3000 ', '\uFDFD\uFDFD']) {
    assert.equal(cleanLabel(cleanLabel(raw)), cleanLabel(raw), JSON.stringify(raw));
    assert.equal(cleanText(cleanText(raw, true), true), cleanText(raw, true), JSON.stringify(raw));
  }
});

test('글 다듬기: 보이지 않는 채움 문자(한글 채움 따위)는 빈칸으로 다뤄서, 그것만 쓴 이름에는 기본 이름이 쓰인다', () => {
  const fillers = ['\u3164', '\u115F', '\u1160', '\uFFA0', '\u2800', '\u17B4', '\u17B5'];
  for (const ch of fillers) {
    const hex = `U+${ch.codePointAt(0).toString(16)}`;
    assert.equal(cleanText(ch), '', hex);
    assert.equal(cleanText(`${ch}${ch} ${ch}`, true), '', hex);
    assert.equal(cleanLabel(ch), '', hex);
    assert.equal(cleanText(`가${ch}나`), '가 나', hex);
    assert.equal(cleanText(cleanText(`${ch}가${ch}${ch}나${ch}`)), cleanText(`${ch}가${ch}${ch}나${ch}`), hex);
  }
  assert.equal(cleanText('한글은 그대로: 각 ㄱ ㅏ 값'), '한글은 그대로: 각 ㄱ ㅏ 값');
  assert.equal(cleanText('각'.normalize('NFD')), '각'); // 풀어 쓴 자모는 채움 문자가 아니다
  const all = fillers.join('');
  const s = validateSpec({ v: 1, kind: 'dogam', title: all, by: '\u3164', model: 'tm:AbCdEf123', min: 0.9, unsure: '\uFFA0', items: [{ label: '사과', name: '\u3164' }, { label: '\u3164', name: '\u115F\u1160', text: '\u3164\n\u3164' }] });
  assert.equal(s.title, '이름 없는 도감');
  assert.equal(s.by, '');
  assert.equal(s.unsure, '');
  assert.deepEqual(s.items.map((i) => [i.label, i.name, i.text]), [['사과', '사과', ''], ['', '답 2', '']]);
});

test('이름표 다듬기: 끝의 빈칸을 떼고 80자까지만 쓴다. 설계서도 같은 함수로 다듬는다', () => {
  assert.equal(cleanLabel('고양이 '), '고양이');
  assert.equal(cleanLabel('  Class 1\n'), 'Class 1');
  assert.equal(Array.from(cleanLabel('가'.repeat(200))).length, LIMITS.label);
  assert.equal(cleanLabel(`${'가'.repeat(79)} 나다`), '가'.repeat(79)); // 80자에서 자른 끝이 빈칸이면 그것도 뗀다
  assert.equal(cleanLabel(undefined), '');
  const s = validateSpec(spec({ title: `제목\u202E`, by: `\u2067모둠`, items: [{ label: '고양이 ', name: '우리 반 고양이' }, { label: '가'.repeat(200) }, { label: `\u202E개${'\u0301'.repeat(20)}` }] }));
  assert.deepEqual(s.items.map((i) => i.label), ['고양이', '가'.repeat(80), '개\u0301\u0301\u0301']);
  assert.equal(s.items[1].name, '가'.repeat(LIMITS.name));
  assert.equal(s.title, '제목');
  assert.equal(s.by, '모둠');
  assert.deepEqual(specFromLabels('aBcD1234x', ['고양이 ', '가'.repeat(200)]).items.map((i) => i.label), ['고양이', '가'.repeat(80)]);
  // 결합 문자를 줄인 뒤의 길이로 잰다: 한 글자에 20개씩 붙은 제목도 받아서 줄여 쓴다
  assert.equal(validateSpec(spec({ title: `거${'\u0301'.repeat(20)}`.repeat(3).slice(0, 60) })).title, '거\u0301\u0301\u0301'.repeat(2) + '거\u0301\u0301\u0301');
});

test('도감 기억 열쇠: 같은 모델과 제목과 이름표면 같고, 하나라도 다르면 다르다', () => {
  const a = validateSpec(spec());
  assert.equal(specKey(a), specKey(validateSpec(spec({ unsure: '설명만 고침', min: 0.8 }))));
  assert.notEqual(specKey(a), specKey(validateSpec(spec({ title: '다른 제목' }))));
  assert.notEqual(specKey(a), specKey(validateSpec(spec({ model: 'tm:aBcD1234x' }))));
  assert.notEqual(specKey(a), specKey(validateSpec(spec({ items: [{ label: '나' }] }))));
  assert.match(specKey(a), /^ssmo\.found\.v1\.[0-9a-f]{8}$/);
});

test('주소의 # 뒤에서 s 값을 꺼낸다', () => {
  assert.equal(readHash('#s=zabc'), 'zabc');
  assert.equal(readHash('#x=1&s=jdef&y=2'), 'jdef');
  assert.equal(readHash('#s='), '');
  assert.equal(readHash(''), null);
  assert.equal(readHash('#keys'), null);
  assert.equal(readHash('#cs=zabc'), null);
});

// ---------- 링크 해석과 자르기
test('붙여 넣은 글에서 티처블 머신 모델 ID 를 뽑는다', () => {
  const base = 'https://teachablemachine.withgoogle.com/models/aBcD1234x/';
  for (const text of [
    'https://teachablemachine.withgoogle.com/models/aBcD1234x/',
    'https://teachablemachine.withgoogle.com/models/aBcD1234x',
    '  teachablemachine.withgoogle.com/models/aBcD1234x/model.json  ',
    'https://teachablemachine.withgoogle.com/models/aBcD1234x/metadata.json?x=1',
    'const URL = "https://teachablemachine.withgoogle.com/models/aBcD1234x/";\nlet model, webcam;',
    'https://storage.googleapis.com/tm-model/aBcD1234x/model.json',
    '선생님 제 링크예요 https://teachablemachine.withgoogle.com/models/aBcD1234x/#top',
  ]) assert.deepEqual(tmBase(text), { id: 'aBcD1234x', base }, text);
  assert.equal(tmBase('https://teachablemachine.withgoogle.com/models/-9zzTESTq/').id, '-9zzTESTq');
  for (const text of ['', 'https://example.com/models/aBcD1234x/', 'https://teachablemachine.withgoogle.com/train/image', 'https://teachablemachine.withgoogle.com/models/ab/', 'aBcD1234x', null]) {
    assert.equal(tmBase(text), null, String(text));
  }
});

test('설계서의 model 값은 예시 폴더나 티처블 머신 주소로만 바뀐다', () => {
  assert.match(modelBase('sample'), /\/sample\/$/);
  assert.equal(modelBase('tm:aBcD1234x'), 'https://teachablemachine.withgoogle.com/models/aBcD1234x/');
  for (const bad of ['tm:', 'https://evil.example/', 'tm:a/b/../../c', '', undefined]) assert.equal(modelBase(bad), null);
});

test('자르기는 공식 라이브러리 cropTo 와 같은 계산이다', () => {
  // docs/m0/run.js 의 TMSTYLE: sc = size / min(w, h), sw = ceil(w * sc), drawImage(img, -~~((sw - size) / 2), -~~((sh - size) / 2), sw, sh)
  const official = (w, h, size) => { const sc = size / Math.min(w, h); const sw = Math.ceil(w * sc); const sh = Math.ceil(h * sc); return { dx: ~~((sw - size) / 2) * -1, dy: ~~((sh - size) / 2) * -1, dw: sw, dh: sh }; };
  assert.deepEqual(cropBox(640, 480, 224), { dx: -37, dy: -0, dw: 299, dh: 224 });
  assert.deepEqual(cropBox(480, 640, 224), { dx: -0, dy: -37, dw: 224, dh: 299 });
  assert.deepEqual(cropBox(224, 224, 224), { dx: -0, dy: -0, dw: 224, dh: 224 });
  for (const [w, h, s] of [[263, 192, 224], [1920, 1080, 224], [3024, 4032, 224], [100, 37, 96], [1, 1, 224], [1279, 720, 224]]) {
    assert.deepEqual(cropBox(w, h, s), official(w, h, s));
    const b = cropBox(w, h, s);
    assert.ok(b.dw >= s && b.dh >= s && b.dx <= 0 && b.dy <= 0, '가운데 정사각형이 빈틈없이 덮인다');
  }
});

test('흑백 모델에 넣을 때의 R, G, B 가중치는 공식 라이브러리 0.8.5 와 같고, 단순 평균을 쓰지 않는다', async () => {
  assert.deepEqual([...GRAY_WEIGHTS], [0.2989, 0.5870, 0.1140]);
  const src = (await readFile(join(ROOT, 'js', 'model-image.js'), 'utf8')).replace(/\/\/.*$/gm, '');
  assert.equal(/\.mean\(/.test(src), false, '세 색의 단순 평균을 쓰면 안 된다');
  assert.match(src, /tf\.mul\(x\.reshape\(\[size \* size, 1, 3\]\), GRAY_WEIGHTS\)/);
  assert.match(src, /tf\.sum\(x, -1\)/);
  // 파랑(40, 60, 230)의 밝기: 가중합 약 73.4, 단순 평균 110. 확률 값 자체는 test/e2e.mjs 가 공식 라이브러리와 견준다.
  const gray = 40 * GRAY_WEIGHTS[0] + 60 * GRAY_WEIGHTS[1] + 230 * GRAY_WEIGHTS[2];
  assert.ok(Math.abs(gray - 73.396) < 1e-9);
});

test('metadata 의 이름표는 설계서와 같은 함수로 다듬어 돌려준다', () => {
  assert.deepEqual(readMetadata({ labels: ['고양이 ', '\u202E개', 7, null] }).labels, ['고양이', '개', '7', '']);
});

test('metadata 를 읽어 이미지 모델인지 가린다', () => {
  assert.deepEqual(readMetadata({ packageName: '@teachablemachine/image', labels: ['a', 'b'], imageSize: 224 }), { kind: 'image', labels: ['a', 'b'], imageSize: 224, grayscale: false });
  assert.deepEqual(readMetadata({ labels: ['nighttime', 'daytime'] }), { kind: 'image', labels: ['nighttime', 'daytime'], imageSize: null, grayscale: false }); // 옛 모델: imageSize 없음
  assert.deepEqual(readMetadata({ labels: ['a'], imageSize: 96, grayscale: true }), { kind: 'image', labels: ['a'], imageSize: 96, grayscale: true });
  assert.equal(readMetadata({ labels: ['a'], imageSize: 'big' }).imageSize, null);
  const code = (m) => { try { readMetadata(m); return 'ok'; } catch (e) { assert.ok(e instanceof ModelError); assert.match(e.message, /[가-힣]/); return e.code; } };
  assert.equal(code({ packageName: '@teachablemachine/pose', labels: ['a', 'b'] }), 'ok');
  assert.equal(code({ tfjsSpeechCommandsVersion: '0.4.0', wordLabels: ['소음', '박수'] }), 'ok');
  assert.equal(code({ wordLabels: ['a'], labels: ['a'] }), 'ok');
  assert.equal(code({ tfjsSpeechCommandsVersion: '0.4.0' }), 'bad-model'); // 소리 모델인데 이름표가 없다
  assert.equal(code({ tfjsSpeechCommandsVersion: '0.4.0', wordLabels: [] }), 'bad-model');
  assert.equal(code({ packageName: '@teachablemachine/other', labels: ['a'] }), 'not-image');
  assert.equal(code({ packageName: '@teachablemachine/pose' }), 'bad-model');
  assert.equal(code({ packageName: '@teachablemachine/image' }), 'bad-model');
  assert.equal(code({ labels: [] }), 'bad-model');
  assert.equal(code(null), 'bad-model');
  assert.equal(code('<Error/>'), 'bad-model');
});

test('metadata 받기: 없는 모델, 끊긴 통신망, 서버 오류, 깨진 내용을 가린다', async () => {
  const res = (status, body) => async () => new Response(body, { status });
  const code = async (fetchFn) => { try { await fetchMetadata('https://teachablemachine.withgoogle.com/models/x/', fetchFn); return 'ok'; } catch (e) { return e.code; } };
  assert.equal(await code(res(200, '{"labels":["a","b"]}')), 'ok');
  assert.equal(await code(res(404, '<Error><Code>NoSuchKey</Code></Error>')), 'not-found');
  assert.equal(await code(res(500, 'x')), 'network');
  assert.equal(await code(async () => { throw new TypeError('Failed to fetch'); }), 'network');
  assert.equal(await code(res(200, '<html>학교망 차단 안내</html>')), 'bad-model');
  let seen;
  await fetchMetadata('https://teachablemachine.withgoogle.com/models/x/', async (url, init) => { seen = { url, init }; return new Response('{"labels":["a"]}'); });
  assert.equal(seen.url, 'https://teachablemachine.withgoogle.com/models/x/metadata.json');
  assert.equal(seen.init.credentials, 'omit');
  assert.equal(seen.init.referrerPolicy, 'no-referrer');
});

// ---------- 판정
const feed = (judge, probs, from, to, step = 50) => { let r; for (let t = from; t <= to; t += step) r = judge.push(probs, t); return r; };

test('지수 평균은 시간 기준이다: 시정수 300ms 뒤에 약 63% 따라간다', () => {
  for (const step of [10, 50, 150]) { // 프레임 간격이 달라도 같은 시간에 같은 값
    const j = createJudge({ min: 0.9 });
    j.push([1, 0], 0);
    const r = feed(j, [0, 1], step, 300, step);
    assert.ok(Math.abs(r.smooth[1] - (1 - Math.exp(-1))) < 1e-9, `step ${step}: ${r.smooth[1]}`);
  }
});

test('기준선 위에서 400ms 버텨야 답 쪽지가 나온다', () => {
  const j = createJudge({ min: 0.9 });
  assert.equal(j.push([0.97, 0.03], 0).verdict.kind, 'none');
  assert.equal(feed(j, [0.97, 0.03], 50, 350).verdict.kind, 'none');
  const r = j.push([0.97, 0.03], 400);
  assert.deepEqual(r.verdict, { kind: 'answer', index: 0 });
  assert.equal(r.top, 0);
});

test('잠깐 튀는 값으로는 답이 나오지 않고, 낮은 채로 400ms 지나면 모름이 된다', () => {
  const j = createJudge({ min: 0.9 });
  feed(j, [0.5, 0.5], 0, 300);
  j.push([1, 0], 350); // 한 프레임만 튐
  const r = feed(j, [0.5, 0.5], 400, 1000);
  assert.equal(r.verdict.kind, 'unsure');
});

test('되돌이 여유 5%p: 기준선 바로 아래에서는 답을 거두지 않는다', () => {
  const j = createJudge({ min: 0.9 });
  feed(j, [0.99, 0.01], 0, 600);
  assert.equal(feed(j, [0.87, 0.13], 650, 3000).verdict.kind, 'answer'); // 0.85 이상이면 유지
  assert.equal(feed(j, [0.8, 0.2], 3050, 6000).verdict.kind, 'unsure'); // 0.85 아래로 내려가면 모름
  assert.equal(feed(j, [0.88, 0.12], 6050, 9000).verdict.kind, 'unsure'); // 기준선을 다시 넘기 전에는 답이 안 나온다
  assert.deepEqual(feed(j, [0.99, 0.01], 9050, 10500).verdict, { kind: 'answer', index: 0 });
});

// 판정이 차례로 어떻게 바뀌었는지 적는다(같은 것이 이어지면 한 번만). 각 항목은 [판정, 처음 나온 시각].
const trace = (judge, frames) => {
  const seen = [[`${judge.verdict.kind}:${judge.verdict.index}`, 0]];
  for (const [t, probs] of frames) { const v = judge.push(probs, t).verdict; const k = `${v.kind}:${v.index}`; if (seen.at(-1)[0] !== k) seen.push([k, t]); }
  return seen;
};
const every = (from, to, step, probs) => { const out = []; for (let t = from; t <= to; t += step) out.push([t, typeof probs === 'function' ? probs(t) : probs]); return out; };

test('답이 A 에서 B 로 바뀔 때 모름이 끼어들지 않는다(프레임 간격이 달라도)', () => {
  for (const step of [16, 50, 130, 500]) { // 빠른 기기부터 WebGL 없는 느린 기기(한 장에 0.5초)까지
    const j = createJudge({ min: 0.9 });
    feed(j, [0.99, 0.01, 0], 0, 1000, step);
    const seen = trace(j, every(1000 + step, 5000, step, [0.01, 0.99, 0]));
    assert.deepEqual(seen.map((x) => x[0]), ['answer:0', 'answer:1'], `step ${step}: ${JSON.stringify(seen)}`);
    assert.ok(seen[1][1] - 1000 <= 1700, `step ${step}: 새 답이 ${seen[1][1] - 1000}ms 뒤에 나왔다`);
  }
});

test('보던 것을 치우면(기준선 위의 답이 하나도 없으면) 약 500ms 동안 앞 쪽지를 두었다가 모름으로 바꾼다', () => {
  const j = createJudge({ min: 0.9 });
  feed(j, [0.99, 0.01], 0, 1000, 20);
  const seen = trace(j, every(1020, 4000, 20, [0.55, 0.45]));
  assert.deepEqual(seen.map((x) => x[0]), ['answer:0', 'unsure:-1']);
  const waited = seen[1][1] - 1000;
  assert.ok(waited >= JUDGE_DEFAULTS.unsureAfter && waited <= JUDGE_DEFAULTS.unsureAfter + 200, `${waited}ms`);
});

test('잠깐(500ms 안쪽) 가렸다가 같은 것을 다시 비추면 쪽지가 바뀌지 않는다', () => {
  const j = createJudge({ min: 0.9 });
  feed(j, [0.99, 0.01], 0, 1000, 20);
  const seen = trace(j, [...every(1020, 1400, 20, [0.5, 0.5]), ...every(1420, 4000, 20, [0.99, 0.01])]);
  assert.deepEqual(seen.map((x) => x[0]), ['answer:0']);
});

test('프레임마다 답이 튀기만 하고 확정되지 않으면 1.5초 뒤에는 모름으로 바꾼다(옛 쪽지를 오래 두지 않는다)', () => {
  const j = createJudge({ min: 0.9 });
  feed(j, [0.99, 0.01, 0], 0, 1000, 20);
  const seen = trace(j, every(1020, 6000, 20, (t) => (Math.floor(t / 20) % 2 ? [0.02, 0.96, 0.02] : [0.02, 0.02, 0.96])));
  assert.deepEqual(seen.map((x) => x[0]), ['answer:0', 'unsure:-1']);
  const waited = seen[1][1] - 1000;
  assert.ok(waited >= 1000 && waited <= JUDGE_DEFAULTS.unsureMax + 300, `${waited}ms`);
});

test('모름에서 새 답으로, 새 답에서 다시 모름으로: 쪽지는 판정이 바뀔 때 한 번씩만 바뀐다', () => {
  const j = createJudge({ min: 0.9 });
  const seen = trace(j, [...every(0, 1000, 50, [0.5, 0.5]), ...every(1050, 3000, 50, [0.02, 0.98]), ...every(3050, 6000, 50, [0.5, 0.5]), ...every(6050, 8000, 50, [0.98, 0.02])]);
  assert.deepEqual(seen.map((x) => x[0]), ['none:-1', 'unsure:-1', 'answer:1', 'unsure:-1', 'answer:0']);
});

test('멈췄다 이어도(탭이 가려졌다 돌아옴) 지난 시간만큼 한꺼번에 뛰지 않고 지금 답은 남는다', () => {
  const j = createJudge({ min: 0.9 });
  feed(j, [0.99, 0.01], 0, 600);
  j.pause();
  assert.equal(j.verdict.kind, 'answer');
  const r = j.push([0.99, 0.01], 600000);
  assert.equal(r.verdict.kind, 'answer');
  j.reset();
  assert.equal(j.verdict.kind, 'none');
});

test('사진은 한 번 보고 바로 판정한다', () => {
  assert.deepEqual(judgeOnce([0.03, 0.97], 0.9).verdict, { kind: 'answer', index: 1 });
  assert.deepEqual(judgeOnce([0.9, 0.1], 0.9).verdict, { kind: 'answer', index: 0 });
  assert.deepEqual(judgeOnce([0.67, 0.33], 0.9).verdict, { kind: 'unsure', index: -1 });
  assert.equal(argmax([0.1, 0.7, 0.2]), 1);
});

// ---------- 기계의 순수 함수
test('뒷카메라가 아니면 좌우를 뒤집는다', () => {
  assert.equal(shouldMirror({ facingMode: 'environment' }, ''), false);
  assert.equal(shouldMirror({ facingMode: 'user' }, 'Back Camera'), true);
  assert.equal(shouldMirror({}, 'HD WebCam (04f2:b6dd)'), true); // 노트북
  assert.equal(shouldMirror({}, 'camera2 0, facing back'), false);
  assert.equal(shouldMirror({}, '후면 카메라'), false);
  assert.equal(shouldMirror(), true);
});

test('설계서의 답과 모델의 이름표가 다르면 모델의 이름표를 우선한다', () => {
  const s = validateSpec(spec({ items: [{ label: '사과', name: '빨간 사과', text: '설명', color: 'pink' }, { label: '배', name: '배', text: '배 설명' }] }));
  const same = resolveItems(s, ['사과', '배']);
  assert.equal(same.changed, false);
  assert.deepEqual(same.items.map((i) => [i.name, i.color]), [['빨간 사과', 'pink'], ['배', 'orange']]);
  const diff = resolveItems(s, ['사과', '오렌지', '']);
  assert.equal(diff.changed, true);
  assert.deepEqual(diff.items.map((i) => [i.label, i.name, i.text, i.color]), [['사과', '빨간 사과', '설명', 'pink'], ['오렌지', '오렌지', '', 'orange'], ['', '답 3', '', 'yellow']]);
  assert.equal(resolveItems(s, ['배', '사과']).changed, true); // 순서만 바뀌어도 바뀐 것
});

test('이름표 끝의 빈칸이나 아주 긴 이름표 때문에 모델이 바뀌었다고 하지 않는다', () => {
  const long = `${'아주긴이름표'.repeat(20)} 끝`;
  const modelLabels = ['고양이 ', '  강아지', long, `\u202E새${'\u0301'.repeat(20)}`];
  // 1) 손으로 만든 설계서: 이름표에 빈칸이 그대로 들어 있다
  const made = validateSpec(spec({ model: 'tm:aBcD1234x', items: [{ label: '고양이 ', name: '우리 반 고양이', text: '설명' }, { label: '  강아지', name: '우리 반 강아지' }, { label: long, name: '긴 이름표' }, { label: `\u202E새${'\u0301'.repeat(20)}`, name: '새' }] }));
  const a = resolveItems(made, modelLabels);
  assert.equal(a.changed, false);
  assert.deepEqual(a.items.map((i) => [i.name, i.text]), [['우리 반 고양이', '설명'], ['우리 반 강아지', ''], ['긴 이름표', ''], ['새', '']]);
  // 2) '내 모델 넣어 보기'로 방금 만든 도감
  const auto = resolveItems(specFromLabels('aBcD1234x', modelLabels), modelLabels);
  assert.equal(auto.changed, false);
  assert.equal(auto.items[0].label, '고양이');
  assert.equal(Array.from(auto.items[2].label).length, 80);
  // 3) 다듬지 않은 채로 들어온 설계서(옛 링크)와도 맞춘다
  assert.equal(resolveItems({ items: [{ label: '고양이 ', name: '고양이', text: '' }] }, ['고양이']).changed, false);
  // 진짜로 다른 이름표는 여전히 알아챈다
  assert.equal(resolveItems(made, ['고양이', '강아지', long, '참새']).changed, true);
});

test('넣은 파일이 사진인지 영상인지 가리고, 여러 개가 오면 하나를 고른다', () => {
  assert.equal(fileKind({ type: 'image/png', name: 'a.png' }), 'image');
  assert.equal(fileKind({ type: 'video/webm', name: 'a.webm' }), 'video');
  assert.equal(fileKind({ type: 'text/plain', name: 'a.txt' }), 'other');
  assert.equal(fileKind({ type: 'application/pdf', name: 'a.mp4' }), 'other');
  assert.equal(fileKind({ type: '', name: '수업 영상.MP4' }), 'video'); // 종류를 모르면 이름 끝으로 짐작한다
  assert.equal(fileKind({ type: '', name: '사진' }), 'image'); // 그래도 모르면 사진으로 읽어 본다
  assert.equal(fileKind(null), 'image');
  const txt = { type: 'text/plain', name: 'memo.txt' }; const png = { type: 'image/png', name: 'a.png' }; const mp4 = { type: 'video/mp4', name: 'b.mp4' };
  assert.equal(pickFile([txt, png, mp4]), png);
  assert.equal(pickFile([txt, mp4]), mp4);
  assert.equal(pickFile([txt]), txt);
  assert.equal(pickFile([]), null);
  assert.equal(pickFile(undefined), null);
});

test('창의 한 변은 화면 높이에서 나머지를 뺀 값이고, 200px 과 520px 사이로 다듬는다', () => {
  assert.equal(windowSide(640, 340), 294);
  assert.equal(windowSide(640, 410.4), 223);
  assert.equal(windowSide(1080, 300), 520);
  assert.equal(windowSide(480, 400), 200);
});

test('정직한 한 줄은 이름표로 만든다', () => {
  assert.equal(limitLine(['사과', '오렌지']), '이 모델은 사과, 오렌지 2가지만 배웠습니다. 다른 것을 비춰도 이 중 하나로 답합니다.');
  assert.match(limitLine(['a', '', 'c']), /a, 답 2, c 3가지만/);
});

test('백분율 표시: 기준선에 못 미친 값이 기준선 숫자로 보이지 않는다', () => {
  assert.equal(showPct(0.99995, 0.9), 100);
  assert.equal(showPct(0.896, 0.9), 89);
  assert.equal(showPct(0.9, 0.9), 90);
  assert.equal(showPct(0.004, 0.9), 0);
  assert.equal(showPct(0.674, 0.9), 67);
  assert.equal(showPct(1.2, 0.9), 100);
});

// ---------- 색과 CSS 규칙
test('명암비: 글자와 바탕의 모든 조합이 4.5:1 이상이다', async () => {
  const rows = await table();
  assert.equal(rows.length, 10);
  for (const [what, fg, bg, r] of rows) assert.ok(r >= 4.5, `${what} ${fg}/${bg} = ${r.toFixed(2)}`);
});

test('CSS: hover 규칙은 모두 @media (hover: hover) 안에 있고, 그림자와 외부 주소가 없다', async () => {
  const css = await readFile(join(ROOT, 'css', 'style.css'), 'utf8');
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const start = noComments.indexOf('@media (hover: hover)');
  assert.ok(start > 0);
  let depth = 0; let end = -1;
  for (let i = noComments.indexOf('{', start); i < noComments.length; i++) {
    if (noComments[i] === '{') depth++;
    if (noComments[i] === '}' && --depth === 0) { end = i; break; }
  }
  const outside = noComments.slice(0, start) + noComments.slice(end + 1);
  assert.equal(/:hover/.test(outside), false, 'hover 규칙이 hover 미디어 밖에 있다');
  assert.ok(/:hover/.test(noComments.slice(start, end)));
  assert.equal(/box-shadow|text-shadow|backdrop-filter|radial-gradient/.test(noComments), false);
  assert.equal(/https?:\/\//.test(noComments), false);
  assert.match(noComments, /prefers-reduced-motion: reduce/);
});

test('화면 파일: 외부 주소로 불러오는 것이 없고, 보안 정책이 티처블 머신 주소만 연다', async () => {
  for (const f of ['index.html', 'run.html']) {
    const html = await readFile(join(ROOT, f), 'utf8');
    const loads = [...html.matchAll(/<(?:script|link|img|source|iframe)[^>]*?(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(loads.length >= 4);
    for (const u of loads) assert.equal(/^(https?:)?\/\//.test(u), false, `${f}: ${u}`);
    const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
    assert.match(csp, /connect-src 'self' https:\/\/teachablemachine\.withgoogle\.com https:\/\/storage\.googleapis\.com;/);
    assert.match(csp, /script-src 'self';/);
    assert.equal(/unsafe-inline|unsafe-eval|\*/.test(csp), false);
    assert.equal(/\p{Extended_Pictographic}/u.test(html.replace(/©|®|™/g, '')), false, `${f}: 이모지 없음`);
  }
});

test('소스에 innerHTML 계열과 분석 도구, 저장 통신이 없다', async () => {
  for (const f of ['spec.js', 'model.js', 'model-image.js', 'model-pose.js', 'model-audio.js', 'judge.js', 'machine.js', 'run.js', 'entry.js']) {
    const src = await readFile(join(ROOT, 'js', f), 'utf8');
    assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(src), false, f);
    assert.equal(/sendBeacon|XMLHttpRequest|WebSocket|gtag|analytics/i.test(src), false, f);
    assert.equal(/toDataURL|toBlob|MediaRecorder|captureStream|createMediaStreamDestination|decodeAudioData|\.destination\b/.test(src), false, `${f}: 카메라 화면과 마이크 소리를 내보내거나 저장하거나 스피커로 트는 길이 없다`);
  }
});

test('CSS: 끌어다 놓기 안내 한 줄은 마우스를 쓰는 기기에서만 보인다', async () => {
  const css = (await readFile(join(ROOT, 'css', 'style.css'), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.panel-tip \{ display: none;/);
  assert.match(css, /@media \(hover: hover\) and \(pointer: fine\) \{\s*\.panel-tip \{ display: block; \}\s*\}/);
  assert.equal((css.match(/\.panel-tip \{ display: block; \}/g) ?? []).length, 1);
});

test('공유 미리보기: 두 화면에 제목, 설명, 절대 주소의 그림(1200×630 PNG), 주소, 큰 그림 카드가 있다', async () => {
  const png = await readFile(join(ROOT, 'icons', 'og.png'));
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
  assert.ok(png.length < 600_000, `og.png ${png.length} bytes`);
  for (const [f, url] of [['index.html', 'https://model-assembly-shop.vercel.app/'], ['run.html', 'https://model-assembly-shop.vercel.app/run.html']]) {
    const html = await readFile(join(ROOT, f), 'utf8');
    const meta = (key) => new RegExp(`<meta (?:property|name)="${key}" content="([^"]+)">`).exec(html)?.[1];
    assert.ok(meta('og:title') && meta('og:description'), f);
    assert.equal(meta('og:url'), url);
    assert.equal(meta('og:image'), 'https://model-assembly-shop.vercel.app/icons/og.png');
    assert.equal(meta('og:image:width'), '1200');
    assert.equal(meta('og:image:height'), '630');
    assert.equal(meta('twitter:card'), 'summary_large_image');
  }
});

test('배포 설정: 남의 틀에 끼워 넣지 못하게 하는 헤더와, 앱이 쓰는 파일을 빼지 않는 제외 목록', async () => {
  const vercel = JSON.parse(await readFile(join(ROOT, 'vercel.json'), 'utf8'));
  const all = Object.fromEntries(vercel.headers.find((h) => h.source === '/(.*)').headers.map((h) => [h.key, h.value]));
  assert.equal(all['X-Frame-Options'], 'DENY');
  assert.match(all['Content-Security-Policy'], /frame-ancestors 'none'/);
  assert.equal(all['X-Content-Type-Options'], 'nosniff');
  assert.equal(all['Referrer-Policy'], 'no-referrer');
  assert.equal(all['Permissions-Policy'], 'camera=(self), microphone=(self), geolocation=()'); // 카메라와 마이크는 이 앱만, 위치는 아무도

  const ignore = (await readFile(join(ROOT, '.vercelignore'), 'utf8')).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  for (const want of ['test/', 'tools/', 'docs/', 'screenshots/', 'node_modules/', 'package*.json', '*.md']) assert.ok(ignore.includes(want), want);
  const ignored = (path) => ignore.some((rule) => (rule.endsWith('/') ? path.startsWith(rule) : new RegExp(`^(.*/)?${rule.replace(/\./g, '\\.').replace(/\*/g, '[^/]*')}$`).test(path)));
  // 앱이 실제로 불러오는 파일을 HTML, CSS, JS 에서 모은다
  const used = new Set(['index.html', 'run.html', 'vercel.json', 'icons/og.png', 'sample/metadata.json', 'sample/model.json', 'sample/group1-shard1of1.bin', 'lib/tf.min.js', 'lib/LICENSE-tfjs.txt', 'lib/LICENSE-posenet.txt', 'lib/posenet/mobilenet/float/075/model-stride16.json', 'lib/posenet/mobilenet/float/075/group1-shard1of2.bin', 'lib/posenet/mobilenet/float/075/group1-shard2of2.bin', 'fonts/OFL-SUITE.txt']);
  for (const f of ['index.html', 'run.html']) for (const m of (await readFile(join(ROOT, f), 'utf8')).matchAll(/(?:src|href)="([^"#:]+)"/g)) used.add(m[1]);
  for (const m of (await readFile(join(ROOT, 'css', 'style.css'), 'utf8')).matchAll(/url\('\.\.\/([^']+)'\)/g)) used.add(m[1]);
  for (const f of await readdir(join(ROOT, 'js'))) used.add(`js/${f}`);
  assert.ok(used.has('css/style.css') && used.has('js/run.js') && used.has('fonts/SUITE-Variable.woff2') && used.has('icons/profile-caricature.jpg'));
  for (const path of used) {
    assert.equal(ignored(path), false, `${path} 는 배포에 들어가야 한다`);
    await stat(join(ROOT, path)); // 있는 파일이어야 한다
  }
  for (const path of ['README.md', 'DESIGN.md', 'docs/M0.md', 'test/e2e.mjs', 'test/vendor/tf-1.3.1.min.js', 'test/vendor/teachablemachine-pose-0.8.6.min.js', 'test/vendor/speech-commands-0.4.0.min.js', 'tools/shoot.mjs', 'tools/make_sounds.mjs', 'screenshots/x.png', 'package.json', 'package-lock.json']) assert.equal(ignored(path), true, path);
});

test('라이선스: TensorFlow.js 의 Apache 2.0 전문이 들어 있다', async () => {
  const text = await readFile(join(ROOT, 'lib', 'LICENSE-tfjs.txt'), 'utf8');
  for (const part of ['TensorFlow.js 4.22.0', 'Apache License', 'Version 2.0, January 2004', 'TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION', '9. Accepting Warranty or Additional Liability', 'END OF TERMS AND CONDITIONS']) assert.ok(text.includes(part), part);
  assert.ok(text.split('\n').length > 190);
});

test('공개 저장소 정리: 개인 작업 경로와 남의 모델 ID 목록이 없고, 스크린샷은 2MB 아래다', async () => {
  const walk = async (dir) => (await Promise.all((await readdir(join(ROOT, dir), { withFileTypes: true })).map((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`])))).flat();
  const files = [...await walk('docs'), ...await walk('tools'), ...await walk('js'), ...(await walk('test')).filter((f) => !f.startsWith('test/vendor/') && !f.startsWith('test/fixtures/')), 'README.md'];
  const home = ['', 'home', 'claude', ''].join('/'); const tmp = ['', 'tmp', ''].join('/');
  for (const f of files) {
    const text = await readFile(join(ROOT, f), 'utf8');
    assert.equal(text.includes(home) || text.includes(tmp), false, `${f}: 개인 작업 경로`);
  }
  assert.equal(files.some((f) => /public_model_ids/.test(f)), false);
  await assert.rejects(stat(join(ROOT, 'm0')));
  await assert.rejects(stat(join(ROOT, 'M0.md')));
  const shots = await readdir(join(ROOT, 'screenshots'));
  let total = 0;
  for (const f of shots) total += (await stat(join(ROOT, 'screenshots', f))).size;
  assert.ok(shots.length >= 4 && shots.length <= 8, `${shots.length}장`);
  assert.ok(total < 2_000_000, `${total} bytes`);
  // 시험 자료에는 사진이 없다(직접 그린 그림과 그것으로 만든 영상뿐)
  assert.equal((await readdir(join(ROOT, 'test', 'fixtures'))).some((f) => /\.jpe?g$/i.test(f)), false);
  // 녹음한 소리도 없다(시험 소리는 tools/make_sounds.mjs 가 그때그때 만든다)
  assert.equal((await walk('test')).concat(await walk('tools')).some((f) => /\.(wav|mp3|ogg|m4a|flac)$/i.test(f)), false);
});

// ---------- 모델 종류와 자세 모델
test('metadata 로 모델 종류를 가린다: 이미지, 자세, 소리, 그 밖', () => {
  assert.equal(modelKind({ packageName: '@teachablemachine/image', labels: ['a'] }), 'image');
  assert.equal(modelKind({ labels: ['a'] }), 'image'); // 옛 이미지 모델에는 packageName 이 없다
  assert.equal(modelKind({ packageName: '@teachablemachine/pose', labels: ['a'] }), 'pose');
  assert.equal(modelKind({ labels: ['a'], modelSettings: { posenet: { architecture: 'MobileNetV1' } } }), 'pose');
  assert.equal(modelKind({ tfjsSpeechCommandsVersion: '0.4.0', wordLabels: ['소음'] }), 'audio');
  assert.equal(modelKind({ packageName: '@teachablemachine/other' }), 'other');
  assert.equal(modelKind(null), 'other');
  assert.deepEqual(readMetadata({ packageName: '@teachablemachine/pose', labels: ['서기 ', '앉기'], modelSettings: { posenet: { architecture: 'MobileNetV1', outputStride: 16, inputResolution: 257, multiplier: 0.75 } } }),
    { kind: 'pose', labels: ['서기', '앉기'], posenet: { architecture: 'MobileNetV1', outputStride: 16, inputResolution: 257, multiplier: 0.75 } });
  // 소리 모델: 이름표는 wordLabels 에 있고(labels 와 packageName 이 없다), 다른 종류와 같은 함수로 다듬는다
  assert.deepEqual(readMetadata({ tfjsSpeechCommandsVersion: '0.4.0', modelName: 'TMv2', timeStamp: '2024-01-01T00:00:00.000Z', wordLabels: ['배경 소음 ', '박수', 7] }), { kind: 'audio', labels: ['배경 소음', '박수', '7'] });
  // 모르는 종류의 안내에는 되는 세 종류가 모두 적혀 있다
  assert.match(new ModelError('not-image').message, /이미지 프로젝트나 자세 프로젝트, 오디오 프로젝트/);
});

test('자세 모델의 설정: 기본값을 채우고, 앱이 싣지 않은 설정은 무엇이 문제인지 한국어로 알린다', async () => {
  assert.deepEqual(poseSettings(undefined), { architecture: 'MobileNetV1', outputStride: 16, multiplier: 0.75, resolution: [257, 257], grid: [17, 17] });
  assert.deepEqual(poseSettings({ inputResolution: 260 }).resolution, [257, 257]); // 공식 toValidInputResolution
  assert.deepEqual(poseSettings({ inputResolution: { width: 513, height: 257 } }).grid, [17, 33]);
  assert.equal(POSE_SIZE, 200);
  assert.equal(MIN_PART, 0.5);
  const fail = (p) => { try { poseSettings(p); return null; } catch (e) { assert.ok(e instanceof ModelError); assert.equal(e.code, 'pose-setting'); return e.message; } };
  assert.match(fail({ architecture: 'ResNet50' }), /ResNet50 방식.*MobileNetV1/);
  assert.match(fail({ outputStride: 32 }), /outputStride.*32.*16/);
  assert.match(fail({ outputStride: 8 }), /outputStride.*8/);
  assert.match(fail({ multiplier: 1 }), /multiplier.*1 .*0\.75/);
  assert.match(fail({ inputResolution: 'big' }), /inputResolution/);
  assert.equal(fail({ architecture: '<img src=x onerror=1>' }).includes('<'), false); // 남이 쓴 값은 글자만 남긴다
  // 링크를 넣는 순간(metadata 를 받을 때)에 알린다
  const meta = JSON.stringify({ packageName: '@teachablemachine/pose', labels: ['a', 'b'], modelSettings: { posenet: { architecture: 'ResNet50' } } });
  await assert.rejects(fetchMetadata('https://teachablemachine.withgoogle.com/models/x/', async () => new Response(meta)), (e) => e.code === 'pose-setting' && /ResNet50/.test(e.message));
  const good = JSON.stringify({ packageName: '@teachablemachine/pose', labels: ['a', 'b'], modelSettings: { posenet: {} } });
  assert.equal((await fetchMetadata('https://teachablemachine.withgoogle.com/models/x/', async () => new Response(good))).kind, 'pose');
});

test('PoseNet 은 앱에 실은 파일을 쓴다: 주소가 lib/posenet/ 아래이고, 세 파일의 크기가 받아 둔 것과 같다', async () => {
  const url = posenetUrl(poseSettings({}));
  assert.match(url, /\/lib\/posenet\/mobilenet\/float\/075\/model-stride16\.json$/);
  assert.equal(/googleapis/.test(await readFile(join(ROOT, 'js', 'model-pose.js'), 'utf8')), false);
  const dir = join(ROOT, 'lib', 'posenet', 'mobilenet', 'float', '075');
  const graph = JSON.parse(await readFile(join(dir, 'model-stride16.json'), 'utf8'));
  assert.deepEqual(graph.weightsManifest[0].paths, ['group1-shard1of2.bin', 'group1-shard2of2.bin']);
  assert.equal((await stat(join(dir, 'group1-shard1of2.bin'))).size, 4194304);
  assert.equal((await stat(join(dir, 'group1-shard2of2.bin'))).size, 838476);
  const lic = await readFile(join(ROOT, 'lib', 'LICENSE-posenet.txt'), 'utf8');
  for (const part of ['PoseNet', 'Copyright Google LLC', 'Apache License', 'Version 2.0, January 2004', 'END OF TERMS AND CONDITIONS']) assert.ok(lic.includes(part), part);
  assert.match(await readFile(join(ROOT, 'README.md'), 'utf8'), /PoseNet[^\n]*Apache 2\.0[^\n]*LICENSE-posenet\.txt/);
  // lib 아래는 하루 동안 캐시한다(5MB 를 매번 다시 받지 않게)
  const vercel = JSON.parse(await readFile(join(ROOT, 'vercel.json'), 'utf8'));
  const cached = vercel.headers.find((h) => h.headers.some((x) => x.key === 'Cache-Control'));
  assert.ok(new RegExp(`^${cached.source}$`).test('/lib/posenet/mobilenet/float/075/group1-shard1of2.bin'));
});

test('자세: 덧대기 계산은 공식 padAndResizeTo 와 같다', () => {
  assert.deepEqual(padFor(200, 200, [257, 257]), { top: 0, bottom: 0, left: 0, right: 0 });
  assert.deepEqual(padFor(480, 640, [257, 257]), { top: 80, bottom: 80, left: 0, right: 0 });
  assert.deepEqual(padFor(640, 480, [257, 257]), { top: 0, bottom: 0, left: 80, right: 80 });
});

// PoseNet 출력을 손으로 만든다: [17, 17, 115] (점수 17, offsets 34, 앞으로 32, 뒤로 32). 관절 k 의 봉우리를 (행 y, 열 x)에 둔다.
function fakePoseOutput(peaks, score = 0.9) {
  const H = 17; const W = 17; const C = 115;
  const data = new Float32Array(H * W * C);
  const at = (y, x, c) => (y * W + x) * C + c;
  for (const [k, y, x] of peaks) data[at(y, x, k)] = score;
  // 이웃 관절로 가는 변위: 어느 칸에서든 사슬의 다음 관절 봉우리를 가리키게 한다
  const chain = [[0, 1], [1, 3], [0, 2], [2, 4], [0, 5], [5, 7], [7, 9], [5, 11], [11, 13], [13, 15], [0, 6], [6, 8], [8, 10], [6, 12], [12, 14], [14, 16]];
  const where = new Map(peaks.map(([k, y, x]) => [k, [y, x]]));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) chain.forEach(([parent, child], edge) => {
    const c = where.get(child); const p = where.get(parent);
    if (c) { data[at(y, x, 51 + edge)] = (c[0] - y) * 16; data[at(y, x, 51 + 16 + edge)] = (c[1] - x) * 16; }
    if (p) { data[at(y, x, 83 + edge)] = (p[0] - y) * 16; data[at(y, x, 83 + 16 + edge)] = (p[1] - x) * 16; }
  });
  return data;
}

test('자세: 뼈대 풀이는 봉우리에서 관절 자리를 찾고, 봉우리가 없으면 사람이 없다고 한다', () => {
  assert.equal(PART_NAMES.length, 17);
  assert.equal(SKELETON.length, 12);
  const settings = poseSettings({});
  const frame = { pad: { top: 0, bottom: 0, left: 0, right: 0 }, width: 200, height: 200 };
  assert.equal(poseFrom(new Float32Array(17 * 17 * 115), settings, frame), null); // 점수가 모두 0
  const peaks = PART_NAMES.map((_, k) => [k, 2 + Math.floor(k / 2), k % 2 ? 5 : 11]); // 왼쪽 관절은 5열, 오른쪽은 11열
  const data = fakePoseOutput(peaks);
  const poses = decodeMultiplePoses(data, 17, 17, 16);
  assert.equal(poses.length, 1);
  const kp = poseFrom(data, settings, frame);
  assert.equal(kp.length, 17);
  kp.forEach((k, i) => {
    assert.equal(k.part, PART_NAMES[i]);
    assert.ok(Math.abs(k.score - 0.9) < 1e-6);
    assert.ok(Math.abs(k.x - peaks[i][2] * 16 / 257) < 1e-9 && Math.abs(k.y - peaks[i][1] * 16 / 257) < 1e-9, `${k.part} ${k.x} ${k.y}`);
  });
  // 점수 0.5 미만은 봉우리로 치지 않는다
  assert.equal(poseFrom(fakePoseOutput(peaks, 0.49), settings, frame), null);
});

test('자세: 화면에 그릴 뼈대는 점수 0.5 이상인 관절과, 양 끝이 모두 그런 이웃 12쌍뿐이다', () => {
  const all = PART_NAMES.map((part, i) => ({ part, x: i / 20, y: i / 20, score: 0.9 }));
  assert.equal(bonesOf(all).lines.length, 12);
  assert.equal(bonesOf(all).dots.length, 17);
  assert.deepEqual(bonesOf(null), { lines: [], dots: [] });
  const weakWrist = all.map((k) => (k.part === 'leftWrist' ? { ...k, score: 0.49 } : k));
  assert.equal(bonesOf(weakWrist).lines.length, 11); // 왼쪽 팔꿈치와 손목을 잇는 선 하나가 빠진다
  assert.equal(bonesOf(weakWrist).dots.length, 16);
  assert.deepEqual(bonesOf(all.map((k) => ({ ...k, score: 0.2 }))), { lines: [], dots: [] });
  const shoulders = bonesOf(all).lines.find(([x1, , x2]) => x1 === 5 / 20 && x2 === 6 / 20);
  assert.deepEqual(shoulders, [5 / 20, 5 / 20, 6 / 20, 6 / 20]);
});

test('자세: 사람이 안 보이는 시간은 프레임 수가 아니라 실제 시간으로 잰다(약 1초)', () => {
  const fast = createAbsence();
  assert.equal(fast.see(true, 0), 'seen');
  let r; for (let t = 50; t < 1050; t += 50) r = fast.see(false, t); // 초당 20장: 19장이 지나도 아직
  assert.equal(r, 'wait');
  assert.equal(fast.see(false, 1050), 'gone');
  assert.equal(fast.see(true, 1100), 'seen');
  assert.equal(fast.see(false, 1150), 'wait'); // 다시 보였다 사라지면 처음부터 잰다
  const slow = createAbsence(); // 한 장에 1.5초 걸리는 기기: 두 장째에 바로 안다
  assert.equal(slow.see(false, 0), 'wait');
  assert.equal(slow.see(false, 1500), 'gone');
  const paused = createAbsence(); // 멈췄다 이으면 멈춘 동안은 세지 않는다
  paused.see(false, 0); paused.pause();
  assert.equal(paused.see(false, 5000), 'wait');
});

test('판정은 느린 기기에서도 실제 시간 기준이다: 한 장에 1.5초 걸려도 둘째 장에 답이 나온다', () => {
  const judge = createJudge({ min: 0.9 });
  assert.equal(judge.push([0.97, 0.03], 0).verdict.kind, 'none');
  assert.deepEqual(judge.push([0.97, 0.03], 1500).verdict, { kind: 'answer', index: 0 });
  assert.deepEqual(judge.push([0.4, 0.6], 3000).verdict, { kind: 'answer', index: 0 }); // 답을 잃은 첫 장: 앞 쪽지를 잠깐 둔다
  assert.equal(judge.push([0.4, 0.6], 4500).verdict.kind, 'unsure'); // 기준선 위의 답이 없는 채로 500ms 넘게 이어졌다
  assert.equal(judge.push([0.02, 0.98], 6000).verdict.kind, 'unsure');
  assert.deepEqual(judge.push([0.02, 0.98], 7500).verdict, { kind: 'answer', index: 1 });
});

test('정직한 한 줄: 자세 모델은 자세라고 말한다', () => {
  assert.equal(limitLine(['서기', '앉기'], 'pose'), '이 모델은 서기, 앉기 2가지 자세만 배웠습니다. 다른 자세를 해도 이 중 하나로 답합니다.');
  assert.equal(limitLine(['사과', '오렌지'], 'image'), limitLine(['사과', '오렌지']));
});

test('모델 파일을 받다 난 오류를 가려 안내한다', () => {
  assert.equal(loadError(new Error('Request to x failed with status code 404')).code, 'not-found');
  assert.equal(loadError(new TypeError('Failed to fetch')).code, 'network');
  assert.equal(loadError(new Error('weights shape mismatch')).code, 'bad-model');
  const mine = new ModelError('tf');
  assert.equal(loadError(mine), mine);
});

test('화면 문구: 이미지와 자세, 소리 모델이 된다고 사실대로 적는다(준비 중이라는 말이 남아 있지 않다)', async () => {
  const html = await readFile(join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /이미지 모델과 자세 모델, 소리 모델이 됩니다\./);
  const all = html + await readFile(join(ROOT, 'run.html'), 'utf8') + await readFile(join(ROOT, 'js', 'model.js'), 'utf8') + await readFile(join(ROOT, 'js', 'machine.js'), 'utf8') + await readFile(join(ROOT, 'README.md'), 'utf8');
  assert.equal(/이미지 모델만|소리 모델은 (아직|준비)/.test(all), false);
});

// ---------- 소리 모델
test('소리: 배경 소음의 자리를 이름표로 짐작한다(옛 이름표, 영어, 한국어). 못 하면 -1', () => {
  assert.equal(guessNoiseIndex(['박수', BACKGROUND_NOISE_TAG, '휘파람']), 1);
  assert.equal(guessNoiseIndex(['Background Noise', 'clap']), 0);
  assert.equal(guessNoiseIndex(['박수', ' 배경 소음 ']), 1);
  assert.equal(guessNoiseIndex(['박수', '배경소음', '휘파람']), 1);
  assert.equal(guessNoiseIndex(['Ruido de fondo', 'a']), 0);
  assert.equal(guessNoiseIndex(['박수', '휘파람']), -1);
  assert.equal(guessNoiseIndex(['시끄러운 배경 소음 속 박수', '휘파람']), -1); // 이름표 전체가 그 말일 때만
  assert.equal(guessNoiseIndex(['Background Noise', BACKGROUND_NOISE_TAG]), 1); // 옛 이름표가 먼저다
});

test('소리: 설계서의 quiet 가 짐작보다 먼저다. 빈 글이면 조용한 답이 없고, 모델에 없는 이름표면 짐작으로 돌아간다', () => {
  const labels = ['배경 소음', '교실 소리', '박수'];
  assert.equal(quietIndex(labels, undefined), 0);
  assert.equal(quietIndex(labels, '교실 소리'), 1);
  assert.equal(quietIndex(labels, ''), -1);
  assert.equal(quietIndex(labels, '없는 이름표'), 0);
  assert.equal(quietIndex(['박수', '휘파람'], undefined), -1);
  assert.equal(quietIndex(['박수', '휘파람'], '휘파람'), 1);
});

test('설계서 v1: quiet 는 있어도 되고 없어도 된다(없으면 싣지 않는다). 글자가 아니면 깨진 설계서다', async () => {
  assert.equal('quiet' in validateSpec(spec()), false);
  assert.equal(validateSpec(spec({ quiet: ' 배경 소음 ' })).quiet, '배경 소음');
  assert.equal(validateSpec(spec({ quiet: '' })).quiet, '');
  assert.equal('quiet' in validateSpec(spec({ quiet: null })), false);
  await rejects(async () => validateSpec(spec({ quiet: 3 })), 'broken');
  const back = await decodeSpec(await encodeSpec(spec({ quiet: '교실 소리' })));
  assert.equal(back.quiet, '교실 소리');
  assert.equal(back.v, 1);
  assert.equal(specKey(spec()), specKey(validateSpec(spec()))); // quiet 가 없는 옛 설계서의 기억 열쇠는 그대로다
});

test('소리: 창을 내는 주기는 공식과 같다(겹침 0.5 → 22프레임, 약 0.51초마다)', () => {
  assert.ok(Math.abs(FRAME_MS - 23.219954648526078) < 1e-12);
  assert.equal(LISTEN_DEFAULTS.overlapFactor, 0.5);
  const period = Math.max(1, Math.round(43 * (1 - LISTEN_DEFAULTS.overlapFactor)));
  assert.equal(period, 22);
  const t = new Tracker(period, 0);
  const fired = []; for (let i = 1; i <= 100; i++) if (t.tick()) fired.push(i);
  assert.deepEqual(fired, [22, 44, 66, 88]);
  // 쉬는 시간이 있으면 알린 뒤 그만큼의 프레임 동안은 내지 않는다
  const s = new Tracker(10, 25); const got = [];
  for (let i = 1; i <= 80; i++) if (s.tick()) { got.push(i); s.suppress(); }
  assert.deepEqual(got, [10, 40, 70]);
});

test('소리: 최근 프레임을 뒤로 붙이고 모자란 앞은 0 으로 채운다', () => {
  const frames = [Float32Array.of(-1, -2), Float32Array.of(-3, -4)];
  assert.deepEqual(Array.from(packFrames(frames, 4, 2)), [0, 0, 0, 0, -1, -2, -3, -4]);
  assert.deepEqual(Array.from(packFrames(frames, 2, 2)), [-1, -2, -3, -4]);
  assert.deepEqual(Array.from(packFrames([], 2, 2)), [0, 0, 0, 0]);
});

test('소리 그림의 진하기: 큰 소리일수록 진하고, 아직 듣지 않은 자리(0)와 무음은 비워 둔다', () => {
  assert.equal(inkOf(0), 0);
  assert.equal(inkOf(-Infinity), 0);
  assert.equal(inkOf(NaN), 0);
  assert.equal(inkOf(-120), 0);
  assert.equal(inkOf(-100), 0);
  assert.equal(inkOf(-65), 0.5);
  assert.equal(inkOf(-30), 1);
  assert.equal(inkOf(-5), 1);
  assert.ok(inkOf(-40) > inkOf(-60) && inkOf(-60) > inkOf(-90));
});

test('소리 판정: 기본 계수로는 짧은 소리의 답이 영영 나오지 않고, 소리 계수로는 그 창에서 바로 나온다', () => {
  const quiet = [0.98, 0.02]; const clap = [0.03, 0.97]; const STEP = 22 * FRAME_MS; // 창 간격 약 511ms
  // 조용함 넷, 손뼉이 든 창 둘, 다시 조용함 넷
  const frames = [quiet, quiet, quiet, quiet, clap, clap, quiet, quiet, quiet, quiet].map((p, i) => [i * STEP, p]);
  const run = (options) => { const j = createJudge({ min: 0.9, ...options }); return frames.map(([t, p]) => { const v = j.push(p, t).verdict; return v.kind === 'answer' ? v.index : v.kind; }); };
  assert.equal(run({}).includes(1), false);
  assert.deepEqual(run(SOUND_JUDGE), [0, 0, 0, 0, 1, 1, 0, 0, 0, 0]);
  // 평균을 사실상 껐다: 창 하나가 지난 뒤에는 새 값이 99% 넘게 반영된다
  assert.ok(1 - Math.exp(-STEP / SOUND_JUDGE.tau) > 0.99);
  assert.equal(SOUND_JUDGE.hold, 0);
});

test('소리 판정: 기준선 위의 답이 없는 창이 두 번 이어져야 모름이 된다(한 번 흔들린 것으로는 바꾸지 않는다)', () => {
  const STEP = 22 * FRAME_MS; const j = createJudge({ min: 0.9, ...SOUND_JUDGE });
  const kinds = [[0.02, 0.98], [0.5, 0.5], [0.02, 0.98], [0.5, 0.5], [0.45, 0.55], [0.5, 0.5]].map((p, i) => j.push(p, i * STEP).verdict.kind);
  assert.deepEqual(kinds, ['answer', 'answer', 'answer', 'answer', 'unsure', 'unsure']);
  assert.ok(SOUND_JUDGE.unsureAfter < STEP && SOUND_JUDGE.unsureAfter > STEP / 2);
});

test('정직한 한 줄: 소리 모델은 소리라고 말한다', () => {
  assert.equal(limitLine(['박수', '휘파람'], 'audio'), '이 모델은 박수, 휘파람 2가지 소리만 배웠습니다. 다른 소리를 들어도 이 중 하나로 답합니다.');
});

test('마이크 오류는 종류를 코드로 알린다', () => {
  const e = new MicError('denied', 'NotAllowedError');
  assert.ok(e instanceof Error);
  assert.equal(e.name, 'MicError');
  assert.equal(e.code, 'denied');
});
