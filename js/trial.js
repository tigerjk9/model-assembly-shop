// 시험 기록의 규칙. 화면을 모르는 순수 모듈이라 node --test 로 시험한다.
// 조립 화면의 '시험하기' 단계에서 학생이 한 번 비출 때마다 기록 하나를 남긴다. 사진과 소리는 남기지 않는다. 남는 것은 글과 숫자뿐이다.
//   { what: 무엇을 비췄나(30자, 안 써도 됨), got: 기계가 낸 답의 자리 또는 -1(모르겠어요), pct: 확신 0~100,
//     result: 'right' 맞았다 | 'wrong' 틀렸다 | 'unsure' 모르겠다고 했다, odd: 모델이 배우지 않은 것(엉뚱한 것)이었나 }
// 기록은 이 기기의 보관함(localStorage)에서 다시 읽으므로 믿을 수 없는 입력으로 다룬다(cleanTests).

import { LIMITS, RESULTS, cleanText } from './spec.js';

/** 링크를 받으려면 있어야 하는 기록의 수. 그 가운데 하나는 배우지 않은 것을 비춘 기록이어야 한다. */
export const NEED_TESTS = 3;
/** 이 기기에 두는 기록의 수. 넘으면 오래된 것부터 버린다. */
export const TEST_KEEP = 40;
export const RESULT_NAMES = Object.freeze({ right: '맞았다', wrong: '틀렸다', unsure: '모르겠다고 했다' });
/** 모델 종류마다 다른 말: 그림은 비추고, 자세는 해 보고, 소리는 들려준다. */
export const TRIAL_WORDS = Object.freeze({
  image: { did: '비춘 것', verb: '비춘', ask: '무엇을 비췄나요?' },
  pose: { did: '해 본 자세', verb: '해 본', ask: '어떤 자세를 했나요?' },
  audio: { did: '들려준 소리', verb: '들려준', ask: '어떤 소리를 들려줬나요?' },
});
export const wordsFor = (modelKind) => TRIAL_WORDS[modelKind] ?? TRIAL_WORDS.image;

const cut = (s, n) => Array.from(s).slice(0, n).join('');

/**
 * 고를 수 있는 결과. 기계가 모르겠다고 했으면 '모르겠다고 했다'뿐이고,
 * 배우지 않은 것에 답을 냈으면 맞을 수가 없으니 '틀렸다'뿐이다. 배운 것에 답을 냈을 때만 학생이 맞았는지 틀렸는지 가린다.
 */
export function resultChoices(got, odd) {
  if (got < 0) return ['unsure'];
  return odd ? ['wrong'] : ['right', 'wrong'];
}

/** 기록 하나를 다듬는다. count: 답의 수. 못 쓰는 기록이면 null. */
export function cleanTest(raw, count) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!Number.isInteger(raw.got) || raw.got < -1 || raw.got >= count) return null;
  if (typeof raw.pct !== 'number' || !Number.isFinite(raw.pct)) return null;
  const odd = raw.odd === true;
  if (!RESULTS.includes(raw.result) || !resultChoices(raw.got, odd).includes(raw.result)) return null;
  return { what: cut(cleanText(typeof raw.what === 'string' ? raw.what : ''), LIMITS.what), got: raw.got, pct: Math.min(100, Math.max(0, Math.round(raw.pct))), result: raw.result, odd };
}

/** 보관해 둔 기록들을 다듬는다. 못 쓰는 것은 버리고 최근 TEST_KEEP 개만 남긴다. */
export function cleanTests(list, count) {
  if (!Array.isArray(list)) return [];
  return list.slice(-TEST_KEEP * 2).map((t) => cleanTest(t, count)).filter(Boolean).slice(-TEST_KEEP);
}

/** 기록을 하나 더한다. 못 쓰는 기록이면 그대로 돌려준다. */
export function addTest(tests, raw, count) {
  const t = cleanTest(raw, count);
  return t ? [...tests, t].slice(-TEST_KEEP) : tests;
}

/**
 * 링크를 받아도 되는가. 기록이 NEED_TESTS 개 이상이고 그 가운데 하나는 배우지 않은 것을 비춘 기록이어야 한다.
 * missing: 모자란 것을 적은 문장들(화면이 그대로 보여 준다).
 */
export function gate(tests, modelKind = 'image') {
  const count = tests.length;
  const odd = tests.some((t) => t.odd);
  const w = wordsFor(modelKind);
  const missing = [];
  if (count < NEED_TESTS) missing.push(`시험 기록이 ${NEED_TESTS - count}개 더 있어야 합니다(지금 ${count}개, 모두 ${NEED_TESTS}개).`);
  if (!odd) missing.push(`모델이 배우지 않은 것을 ${w.verb} 기록이 하나 있어야 합니다.`);
  return { ok: missing.length === 0, count, left: Math.max(0, NEED_TESTS - count), odd, missing };
}

/** 링크에 실을 설명서: 믿으면 안 되는 때와 최근 기록 max 개. 실을 것이 없으면 null. */
export function cardFor(draft, max = LIMITS.tests) {
  const trust = cut(cleanText(draft.trust ?? '', true), LIMITS.trust).trim();
  const tests = (max > 0 ? draft.tests.slice(-max) : []).map((t) => ({ what: t.what, got: t.got, pct: t.pct, result: t.result, ...(t.odd ? { odd: true } : {}) }));
  return trust || tests.length ? { trust, tests } : null;
}

/** 링크가 길 때 시험 기록을 줄여 보는 차례: 12개 → 8 → 5 → 3 → 0(믿으면 안 되는 때만). */
export const CARD_STEPS = Object.freeze([LIMITS.tests, 8, 5, 3, 0]);

/** 기록 하나에서 기계의 답을 글로. names: 답의 화면 이름들. */
export function gotText(t, names) {
  return t.got < 0 ? '모르겠어요' : names[t.got] ?? `답 ${t.got + 1}`;
}

/** 답도 없고 확신도 0 인 기록: 자세 모델이 사람을 보지 못한 때다. 확신 0% 라고 적으면 뜻이 없어서 따로 적는다. */
export const sawNobody = (t) => t.got < 0 && t.pct === 0;
/** 표의 칸에 따로 적는 글 둘: 기계의 답("오렌지", "모르겠어요", "모르겠어요(사람이 보이지 않음)")과 확신("99%", 사람이 안 보였으면 "없음"). */
export const gotCell = (t, names) => (sawNobody(t) ? '모르겠어요(사람이 보이지 않음)' : gotText(t, names));
export const pctText = (t) => (sawNobody(t) ? '없음' : `${t.pct}%`);
/** 한 줄로 적는 글: "오렌지 99%", "모르겠어요 62%", "모르겠어요(사람이 보이지 않음)". */
export const gotLine = (t, names) => (sawNobody(t) ? gotCell(t, names) : `${gotText(t, names)} ${t.pct}%`);

/**
 * 기록을 세 묶음으로 나눈다(설명서의 '잘 아는 것 / 틀린 것 / 모르겠다고 한 것').
 * 돌려주는 것: { right: [...], wrong: [...], unsure: [...] } 각각 기록 그대로.
 */
export function sortTests(tests) {
  return { right: tests.filter((t) => t.result === 'right'), wrong: tests.filter((t) => t.result === 'wrong'), unsure: tests.filter((t) => t.result === 'unsure') };
}
