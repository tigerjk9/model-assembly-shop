// 틀 두 가지(찾기 미션, 안내원)를 더한 설계서와 미션 진행의 단위 시험.
// node --test test/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

import { EXAMPLE, KINDS, KIND_NAMES, LIMITS, SpecError, decodeSpec, encodeSpec, specFromLabels, validateSpec } from '../js/spec.js';
import { begin, createProgress, elapsed, elapsedText, isDone, remaining, stamp } from '../js/mission.js';

const b64url = (s) => Buffer.from(s, 'utf8').toString('base64url');
const raw = (s) => `j${b64url(JSON.stringify(s))}`;
const base = (over = {}) => ({ v: 1, kind: 'dogam', title: '시험', by: '시험', model: 'sample', min: 0.9, unsure: '', items: [{ label: '가', name: '가', text: '' }, { label: '나', name: '나', text: '' }], ...over });
const rejects = async (fn, code) => { await assert.rejects(fn, (e) => e instanceof SpecError && e.code === code && /[가-힣]/.test(e.message)); };

// ---------- 설계서: 틀과 새 항목
test('틀은 셋이고 이름이 있다', () => {
  assert.deepEqual(KINDS, ['dogam', 'mission', 'guide']);
  assert.deepEqual(KINDS.map((k) => KIND_NAMES[k]), ['도감', '찾기 미션', '안내원']);
});

test('옛 링크(도감)는 한 글자도 다르지 않게 읽힌다: 새 항목이 끼어들지 않는다', async () => {
  // M1 이 만든 예시 설계서를 손으로 적은 그대로(우리 부호화기를 거치지 않는다)
  const old = { v: 1, kind: 'dogam', title: '사과와 오렌지 도감', by: '닷커넥터', model: 'sample', min: 0.9, unsure: '모름', items: [{ label: '사과', name: '사과', text: '설명', color: 'red' }, { label: '오렌지', name: '오렌지', text: '' }] };
  const s = await decodeSpec(raw(old));
  assert.deepEqual(s, old);
  assert.deepEqual(Object.keys(s), ['v', 'kind', 'title', 'by', 'model', 'min', 'unsure', 'items']);
  assert.deepEqual(Object.keys(s.items[0]), ['label', 'name', 'text', 'color']);
  assert.deepEqual(validateSpec(EXAMPLE), JSON.parse(JSON.stringify(EXAMPLE)));
  // quiet 가 든 옛 소리 설계서도 그대로
  assert.deepEqual(Object.keys(validateSpec({ ...old, quiet: '사과' })), ['v', 'kind', 'title', 'by', 'model', 'min', 'unsure', 'items', 'quiet']);
  assert.equal(specFromLabels('abcdef123', ['가', '나']).kind, 'dogam');
});

test('찾기 미션: goal 과 답마다 hint 를 읽고, 빈 hint 는 싣지 않는다', () => {
  const s = validateSpec(base({ kind: 'mission', goal: '  교실에서\n두 가지를   찾아라 ', items: [{ label: '가', name: '가', text: '', hint: ' 빨간 것 ' }, { label: '나', hint: '' }] }));
  assert.equal(s.kind, 'mission');
  assert.equal(s.goal, '교실에서 두 가지를 찾아라'); // 한 줄로 다듬는다
  assert.equal(s.items[0].hint, '빨간 것');
  assert.equal('hint' in s.items[1], false);
  assert.equal('do' in s.items[0], false);
  // goal 이 없어도 미션은 열린다(빈 글)
  assert.equal(validateSpec(base({ kind: 'mission' })).goal, '');
  assert.equal(validateSpec(base({ kind: 'mission', title: '' })).title, '이름 없는 찾기 미션');
});

test('안내원: 답마다 do 를 읽는다. 도감과 미션에는 do 가 실리지 않는다', () => {
  const s = validateSpec(base({ kind: 'guide', goal: '안 쓰는 목표', items: [{ label: '가', name: '플라스틱', text: '설명', do: '뚜껑과 상표를 떼고 플라스틱 통에', hint: '안 쓰는 실마리' }, { label: '나' }] }));
  assert.equal(s.kind, 'guide');
  assert.equal(s.items[0].do, '뚜껑과 상표를 떼고 플라스틱 통에');
  assert.equal('hint' in s.items[0], false);
  assert.equal('goal' in s, false);
  assert.equal('do' in s.items[1], false);
  assert.equal(validateSpec(base({ kind: 'guide', title: '' })).title, '이름 없는 안내원');
  const d = validateSpec(base({ kind: 'dogam', goal: '목표', items: [{ label: '가', do: '할 일', hint: '실마리' }] }));
  assert.deepEqual(Object.keys(d.items[0]), ['label', 'name', 'text']);
  assert.equal('goal' in d, false);
});

test('새 항목도 길이 제한과 종류를 지킨다(다른 틀에 실려 와도)', async () => {
  assert.deepEqual([LIMITS.goal, LIMITS.hint, LIMITS.do], [80, 60, 40]);
  const ok = base({ kind: 'guide', items: [{ label: '가', do: '가'.repeat(40) }] });
  assert.equal(Array.from(validateSpec(ok).items[0].do).length, 40);
  for (const s of [
    base({ kind: 'guide', items: [{ label: '가', do: '가'.repeat(41) }] }),
    base({ kind: 'mission', items: [{ label: '가', hint: '가'.repeat(61) }] }),
    base({ kind: 'mission', goal: '가'.repeat(81) }),
    base({ kind: 'dogam', goal: '가'.repeat(81) }), // 안 쓰는 틀이어도 넘치면 받지 않는다
    base({ kind: 'dogam', items: [{ label: '가', do: '가'.repeat(41) }] }),
  ]) await rejects(() => decodeSpec(raw(s)), 'too-big');
  for (const s of [
    base({ kind: 'mission', goal: 7 }),
    base({ kind: 'mission', goal: { a: 1 } }),
    base({ kind: 'guide', items: [{ label: '가', do: ['x'] }] }),
    base({ kind: 'mission', items: [{ label: '가', hint: 3 }] }),
  ]) await rejects(() => decodeSpec(raw(s)), 'broken');
  await rejects(() => decodeSpec(raw(base({ kind: 'quiz' }))), 'kind');
  await rejects(() => decodeSpec(raw(base({ kind: 7 }))), 'broken');
  await rejects(() => decodeSpec(raw(base({ kind: '__proto__' }))), 'kind');
});

test('새 항목의 글도 다듬는다: 제어 문자와 방향 뒤집기 문자를 지우고 글자 그대로 둔다', () => {
  const s = validateSpec(base({ kind: 'guide', items: [{ label: '가', do: '<img src=x onerror=alert(1)>\u202E뒤집기\u0007' }] }));
  assert.equal(s.items[0].do, '<img src=x onerror=alert(1)>뒤집기');
  const m = validateSpec(base({ kind: 'mission', goal: '\u202E목표\u2066', items: [{ label: '가', hint: '줄\n바꿈' }] }));
  assert.equal(m.goal, '목표');
  assert.equal(m.items[0].hint, '줄 바꿈');
});

test('부호화 왕복: 미션과 안내원 설계서가 압축과 비압축 모두 같은 내용으로 돌아온다', async () => {
  const mission = base({ kind: 'mission', title: '재활용품 찾기', goal: '우리 교실에서 재활용품 다섯 가지를 찾아라', quiet: '', items: [{ label: 'Class 1', name: '플라스틱', text: '설명', color: 'blue', hint: '투명하고 가벼워요' }, { label: 'Class 2', name: '캔', text: '' }] });
  const guide = base({ kind: 'guide', title: '분리배출 안내원', items: [{ label: 'Class 1', name: '플라스틱', text: '상표가 안 떼어지면 그대로 둡니다.', do: '뚜껑과 상표를 떼고 플라스틱 통에', color: 'teal' }, { label: 'Class 2', name: '캔', text: '', do: '물로 헹구고 찌그러뜨려서 캔 통에' }] });
  for (const s of [mission, guide]) {
    const z = await encodeSpec(s);
    const j = await encodeSpec(s, { compress: false });
    assert.equal(z[0], 'z');
    assert.match(z, /^[A-Za-z0-9_-]+$/);
    assert.deepEqual(await decodeSpec(z), validateSpec(s));
    assert.deepEqual(await decodeSpec(j), validateSpec(s));
    assert.deepEqual(validateSpec(validateSpec(s)), validateSpec(s)); // 두 번 다듬어도 같다
  }
  assert.equal((await decodeSpec(await encodeSpec(mission))).goal, mission.goal);
  assert.equal((await decodeSpec(await encodeSpec(guide))).items[1].do, guide.items[1].do);
});

// ---------- 찾기 미션의 진행
test('미션 진행: 처음에는 아무것도 못 찾았고 시간도 재지 않는다', () => {
  const p = createProgress(['사과', '오렌지', '사과']);
  assert.deepEqual(p.targets, ['사과', '오렌지']); // 같은 열쇠는 한 번만(화면은 답의 자리 번호를 열쇠로 써서 이름표가 같은 답도 따로 센다)
  assert.equal(remaining(p), 2);
  assert.equal(isDone(p), false);
  assert.equal(elapsed(p), null);
});

test('미션 진행: 도장은 답마다 한 번만 찍히고, 받은 값은 고치지 않는다', () => {
  const p0 = Object.freeze(begin(createProgress(['사과', '오렌지']), 1000));
  const a = stamp(p0, '사과', 3000);
  assert.equal(a.fresh, true);
  assert.equal(a.done, false);
  assert.deepEqual(a.progress.found, ['사과']);
  assert.deepEqual(p0.found, []); // 원래 값은 그대로
  const again = stamp(a.progress, '사과', 4000);
  assert.equal(again.fresh, false);
  assert.equal(again.progress, a.progress);
  assert.equal(remaining(a.progress), 1);
});

test('미션 진행: 목록에 없는 답(배경 소음)은 세지 않는다', () => {
  const p = createProgress(['낮은 삐', '높은 삐']);
  const r = stamp(p, '배경 소음', 10);
  assert.equal(r.fresh, false);
  assert.equal(r.progress, p);
  assert.equal(p.startedAt, null);
});

test('미션 진행: 다 찾으면 끝나고 걸린 시간이 정해진다. 끝난 뒤의 답은 아무것도 바꾸지 않는다', () => {
  let p = begin(createProgress(['사과', '오렌지']), 1000);
  p = begin(p, 5000); // 이미 재고 있으면 그대로
  assert.equal(p.startedAt, 1000);
  p = stamp(p, '오렌지', 20000).progress;
  const end = stamp(p, '사과', 73000);
  assert.equal(end.done, true);
  assert.equal(isDone(end.progress), true);
  assert.equal(elapsed(end.progress), 72000);
  assert.equal(remaining(end.progress), 0);
  const late = stamp(end.progress, '사과', 99000);
  assert.equal(late.fresh, false);
  assert.equal(elapsed(late.progress), 72000);
});

test('미션 진행: 시간을 재기 전에 사진 한 장으로 찾으면 그때부터 잰다. 찾을 것이 없는 미션은 끝나지 않는다', () => {
  const one = stamp(createProgress(['사과']), '사과', 500);
  assert.equal(one.done, true);
  assert.equal(elapsed(one.progress), 0);
  const none = begin(createProgress([]), 10);
  assert.equal(none.startedAt, null);
  assert.equal(isDone(none), false);
  assert.equal(stamp(none, '사과', 20).fresh, false);
});

test('걸린 시간을 읽기 쉬운 말로 적는다', () => {
  assert.equal(elapsedText(0), '1초');
  assert.equal(elapsedText(9400), '9초');
  assert.equal(elapsedText(59600), '1분');
  assert.equal(elapsedText(65000), '1분 5초');
  assert.equal(elapsedText(720000), '12분');
  assert.equal(elapsedText(3725000), '62분 5초');
});

// ---------- 모델이 바뀐 링크: 그대로 있는 답에 쓴 것은 남는다
import { resolveItems } from '../js/machine.js';

const written = (kind) => validateSpec({
  v: 1, kind, title: '분리배출', by: '', model: 'tm:abcdef123', min: 0.9, unsure: '', goal: '찾아라',
  items: [
    { label: '페트병', name: '투명 페트병', text: '페트병 설명', color: 'blue', hint: '투명하고 가벼워요', do: '상표를 떼고 플라스틱 통에' },
    { label: '캔', name: '캔', text: '캔 설명', color: 'pink', hint: '단단하고 차가워요', do: '헹궈서 캔 통에' },
  ],
});
const extra = (kind) => (kind === 'mission' ? 'hint' : 'do');
const other = (kind) => (kind === 'mission' ? 'do' : 'hint');

for (const kind of ['mission', 'guide']) {
  const key = extra(kind);
  const spec = written(kind);
  const [pet, can] = spec.items;

  test(`모델이 바뀐 ${kind} 링크: 답 순서만 바뀌어도 쓴 것이 이름표를 따라간다`, () => {
    const r = resolveItems(spec, ['캔', '페트병']);
    assert.equal(r.changed, true);
    assert.deepEqual(r.items.map((it) => [it.label, it.name, it.text, it.color, it[key]]), [
      ['캔', '캔', '캔 설명', 'pink', can[key]],
      ['페트병', '투명 페트병', '페트병 설명', 'blue', pet[key]],
    ]);
    assert.ok(pet[key] && can[key]);
  });

  test(`모델이 바뀐 ${kind} 링크: 답이 늘어도 그대로 있는 답에 쓴 것은 남고 새 답은 빈 칸이다`, () => {
    const r = resolveItems(spec, ['페트병', '캔', '종이']);
    assert.equal(r.changed, true);
    assert.deepEqual(r.items.map((it) => it[key]), [pet[key], can[key], undefined]);
    assert.deepEqual(r.items[2], { label: '종이', name: '종이', text: '', color: 'yellow' });
    assert.equal(r.items[0].text, '페트병 설명');
  });

  test(`모델이 바뀐 ${kind} 링크: 답이 줄어도 남은 답에 쓴 것은 남는다`, () => {
    const r = resolveItems(spec, ['캔']);
    assert.equal(r.changed, true);
    assert.deepEqual(r.items, [{ label: '캔', name: '캔', text: '캔 설명', color: 'pink', [key]: can[key] }]);
  });

  test(`${kind} 링크: 모델이 그대로면 아무것도 바뀌지 않고, 다른 틀의 항목은 생기지 않는다`, () => {
    const r = resolveItems(spec, ['페트병 ', '캔']);
    assert.equal(r.changed, false);
    assert.deepEqual(r.items.map((it) => it[key]), [pet[key], can[key]]);
    assert.ok(resolveItems(spec, ['캔', '페트병']).items.every((it) => !(other(kind) in it)));
  });
}

test('미션 진행: 열쇠가 자리 번호면 이름표가 같은 답도 따로 센다', () => {
  let p = createProgress([0, 1, 2]);
  const a = stamp(p, 0, 10);
  assert.equal(a.fresh, true);
  assert.equal(remaining(a.progress), 2);
  p = stamp(a.progress, 1, 20).progress;
  const end = stamp(p, 2, 30);
  assert.equal(end.done, true);
  assert.deepEqual(end.progress.found, [0, 1, 2]);
});
