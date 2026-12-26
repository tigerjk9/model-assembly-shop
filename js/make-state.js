// 조립 화면의 상태(쓰던 내용)와 그것을 설계서로 바꾸는 일. 화면을 모르는 순수 모듈이라 node --test 로 시험한다.
// 쓰던 내용은 이 기기의 localStorage 에만 둔다(js/make.js). 거기서 다시 읽은 것도, 고쳐 쓰려고 받은 설계서도 믿을 수 없는 입력으로 다룬다.

import { COLORS, DEFAULT_MIN, EXAMPLE, KINDS, KIND_NAMES, LIMITS, cleanLabel, cleanText, colorOf, validateSpec } from './spec.js';
import { cardFor, cleanTests, gate } from './trial.js';

export const DRAFT_KEY = 'ssmo.make.v1';
export const STEPS = Object.freeze(['모델 넣기', '틀 고르기', '내용 쓰기', '시험하기', '링크 받기']);
export const LAST_STEP = STEPS.length;
/** 색의 한국어 이름. 색을 못 가리는 사람도 글로 고를 수 있게 칸마다 적는다. */
export const COLOR_NAMES = Object.freeze({ red: '빨강', orange: '주황', yellow: '노랑', green: '초록', teal: '청록', blue: '파랑', purple: '보라', pink: '분홍' });
export const MODEL_KIND_NAMES = Object.freeze({ image: '이미지 모델', pose: '자세 모델', audio: '소리 모델' });
/** 틀마다 한 문장. 틀 고르기와 문서가 같이 쓴다. */
export const KIND_LINES = Object.freeze({
  dogam: '답이 나오면 이름과 설명이 적힌 쪽지를 내주고, 찾은 답을 도감 칸에 모읍니다.',
  mission: '답들이 찾을 것 목록이 됩니다. 하나를 찾을 때마다 도장이 찍히고, 다 찾으면 걸린 시간을 알려 줍니다.',
  guide: '답마다 해야 할 일을 큰 글씨로 알려 줍니다. 분리배출 안내처럼 쓸 수 있습니다.',
});

const MODEL_REF = /^(sample|tm:[A-Za-z0-9_-]{6,20})$/;
const KEEP = 2000; // 넘친 글도 이만큼까지는 그대로 둔다(스스로 줄일 수 있게). 그보다 긴 것은 잘라 둔다.
const len = (s) => Array.from(s).length;
const cut = (s, n) => Array.from(s).slice(0, n).join('');
const str = (v) => (typeof v === 'string' ? cut(v, KEEP) : '');

/** 아무것도 안 쓴 처음 상태. */
export function emptyDraft() {
  return { step: 1, link: '', model: null, modelKind: null, kind: 'dogam', title: '', by: '', goal: '', min: Math.round(DEFAULT_MIN * 100), unsure: '', quiet: null, items: [], tests: [], trust: '', share: true };
}

/** 예시 모델로 해 보기가 빈 칸에 채워 주는 글. 이 글만 있는 칸은 직접 쓴 것으로 세지 않는다(hasWriting). */
export const EXAMPLE_FILL = Object.freeze({
  goal: '사과와 오렌지를 모두 찾아라',
  unsure: EXAMPLE.unsure,
  items: Object.freeze({
    사과: { text: EXAMPLE.items[0].text, color: EXAMPLE.items[0].color, hint: '빨갛고 둥근 과일', do: '깨끗이 씻어서 껍질째 먹기' },
    오렌지: { text: EXAMPLE.items[1].text, color: EXAMPLE.items[1].color, hint: '주황색이고 껍질이 두꺼운 과일', do: '껍질을 벗겨 조각으로 나누기' },
  }),
});

const emptyItem = (label, i) => ({ label, name: cut(label, LIMITS.name) || `답 ${i + 1}`, text: '', color: COLORS[i % COLORS.length], hint: '', do: '' });

/**
 * 모델을 넣었다(또는 바꿨다). 이름표가 같은 답에 쓴 내용은 그대로 두고, 없어진 답은 버리고, 새 답은 빈 칸으로 만든다.
 * guess: 소리 모델의 배경 소음 자리를 이름표로 짐작하는 함수(js/model-audio.js 의 guessNoiseIndex).
 */
export function withModel(draft, { ref, kind, labels, link = draft.link }, guess = () => -1) {
  const clean = labels.slice(0, LIMITS.items).map(cleanLabel);
  // 이름표가 같은 답이 둘 이상이면 나온 차례대로 맞춘다(앞 답의 글이 뒤 답의 글로 덮이지 않게).
  const old = new Map();
  for (const it of draft.items) { if (!old.has(it.label)) old.set(it.label, []); old.get(it.label).push(it); }
  const items = clean.map((label, i) => { const same = old.get(label)?.shift(); return same ? { ...same } : emptyItem(label, i); });
  // 모델이 달라졌으면(다른 링크이거나 답의 이름표가 달라졌으면) 앞 모델로 한 시험 기록은 뜻이 없다. 비운다.
  const sameModel = draft.model === ref && draft.items.length === clean.length && draft.items.every((it, i) => it.label === clean[i]);
  let quiet = null;
  if (kind === 'audio') {
    const g = guess(clean);
    quiet = typeof draft.quiet === 'string' && (draft.quiet === '' ? draft.model === ref : clean.includes(draft.quiet)) ? draft.quiet : g >= 0 ? clean[g] : '';
  }
  return { ...draft, link, model: ref, modelKind: kind, items, quiet, tests: sameModel ? draft.tests : [] };
}

/** 답 칸에 직접 쓴 것이 있는가(이름표로 채운 이름, 빈 칸, 예시 모델이 채워 준 글 그대로는 쓴 것이 아니다). */
function hasWriting(it, i) {
  const ex = EXAMPLE_FILL.items[it.label] ?? {};
  const wrote = (key) => Boolean(it[key].trim()) && it[key].trim() !== ex[key];
  return wrote('text') || wrote('hint') || wrote('do') || (Boolean(it.name.trim()) && it.name.trim() !== emptyItem(it.label, i).name);
}

/**
 * 모델을 이 이름표들로 바꾸면 사라질 글: 새 모델에 같은 이름표가 없는 답 가운데 직접 쓴 것이 있는 답의 화면 이름들.
 * 비어 있으면 묻지 않고 바꿔도 된다. 화면은 이 목록이 있으면 바꾸기 전에 먼저 묻는다.
 */
export function lostByModel(draft, labels) {
  const keep = new Map(); // 이름표마다 새 모델에 있는 수(이름표가 같은 답이 여럿일 수 있다)
  for (const label of labels.slice(0, LIMITS.items).map(cleanLabel)) keep.set(label, (keep.get(label) ?? 0) + 1);
  return draft.items.filter((it, i) => {
    const left = keep.get(it.label) ?? 0;
    if (left > 0) { keep.set(it.label, left - 1); return false; }
    return hasWriting(it, i);
  }).map((it) => it.name.trim() || it.label);
}

/** 고쳐 쓰려고 받은 설계서(이미 validateSpec 을 거친 것)를 쓰던 내용으로 바꾼다. 내용 쓰기 단계에서 시작한다. */
export function draftFromSpec(spec) {
  return {
    ...emptyDraft(),
    step: 3,
    link: spec.model === 'sample' ? '' : `https://teachablemachine.withgoogle.com/models/${spec.model.slice(3)}/`,
    model: spec.model,
    kind: spec.kind,
    title: spec.title,
    by: spec.by,
    goal: spec.goal ?? '',
    min: Math.round(spec.min * 100),
    unsure: spec.unsure,
    quiet: typeof spec.quiet === 'string' ? spec.quiet : null,
    items: spec.items.map((it, i) => ({ label: it.label, name: it.name, text: it.text, color: colorOf(it, i), hint: it.hint ?? '', do: it.do ?? '' })),
  };
}

/**
 * 쓰던 내용을 설계서 모양으로 바꾼다(아직 검증 전). 틀에 없는 항목은 싣지 않는다. 모델이 없으면 null.
 * card: 참이면 설명서(믿으면 안 되는 때와 최근 시험 기록 tests 개)를 함께 싣는다. 시험을 다 마쳤고 싣기로 했을 때만이다.
 */
export function specFromDraft(draft, { card = false, tests = LIMITS.tests } = {}) {
  if (!draft.model) return null;
  const spec = {
    v: 1,
    kind: draft.kind,
    title: draft.title,
    by: draft.by,
    model: draft.model,
    min: draft.min / 100,
    unsure: draft.unsure,
    items: draft.items.map((it) => ({
      label: it.label, name: it.name, text: it.text, color: it.color,
      ...(draft.kind === 'mission' && it.hint.trim() ? { hint: it.hint } : {}),
      ...(draft.kind === 'guide' && it.do.trim() ? { do: it.do } : {}),
    })),
  };
  if (typeof draft.quiet === 'string') spec.quiet = draft.quiet;
  if (draft.kind === 'mission') spec.goal = draft.goal;
  if (card && draft.share && gate(draft.tests).ok) { const c = cardFor(draft, tests); if (c) spec.card = c; }
  return spec;
}

/** 글 한 칸의 글자 수(설계서가 세는 방식 그대로: 다듬은 뒤의 글자 수)와 넘쳤는지. */
export function measure(value, max, multiline = false) {
  const n = len(cleanText(value, multiline));
  return { len: n, max, over: n > max, left: max - n };
}

/** 넘친 칸의 안내 문장. */
export const overText = (m) => `${m.max}자까지 쓸 수 있습니다. 지금 ${m.len}자입니다. ${m.len - m.max}자를 줄여 주세요.`;

/**
 * 지금 틀에서 쓰는 글 칸을 모두 훑는다. 돌려주는 것: [{ id, value, max, multiline, len, over }]
 * id 는 화면의 입력 칸과 같은 이름이다(title, by, goal, unsure, item-<i>-name|text|hint|do).
 */
export function fields(draft) {
  const out = [];
  const add = (id, value, max, multiline = false) => out.push({ id, value, ...measure(value, max, multiline), multiline });
  add('title', draft.title, LIMITS.title);
  add('by', draft.by, LIMITS.by);
  if (draft.kind === 'mission') add('goal', draft.goal, LIMITS.goal);
  draft.items.forEach((it, i) => {
    if (it.label === draft.quiet) return; // 배경 소음으로 고른 답에는 쓸 칸이 없다
    add(`item-${i}-name`, it.name, LIMITS.name);
    if (draft.kind === 'guide') add(`item-${i}-do`, it.do, LIMITS.do);
    add(`item-${i}-text`, it.text, LIMITS.text, true);
    if (draft.kind === 'mission') add(`item-${i}-hint`, it.hint, LIMITS.hint);
  });
  add('unsure', draft.unsure, LIMITS.text, true);
  return out;
}

/** 글자 수를 넘긴 칸들. 하나라도 있으면 링크를 만들지 않는다. */
export const problems = (draft) => fields(draft).filter((f) => f.over);

/**
 * 지금 갈 수 있는 가장 먼 단계: 모델이 없으면 1, 넘친 칸이 있으면 3, 아니면 5.
 * 5단계(링크 받기)는 열리기는 하지만, 시험을 마치기 전에는 링크와 QR 을 내주지 않는다(canExport).
 */
export function maxStep(draft) {
  if (!draft.model || draft.items.length === 0) return 1;
  return problems(draft).length ? 3 : LAST_STEP;
}

/** 링크를 내줘도 되는가: 넘친 칸이 없고, 시험 기록이 기준을 채웠다(js/trial.js 의 gate). */
export const canExport = (draft) => maxStep(draft) === LAST_STEP && gate(draft.tests, draft.modelKind).ok;

/** 쓰던 내용을 검증된 설계서로 만든다. 못 만들면 null(모델이 없거나 넘친 칸이 있음). */
export function buildSpec(draft, options) {
  if (maxStep(draft) < LAST_STEP) return null;
  try { return validateSpec(specFromDraft(draft, options)); } catch { return null; }
}

/** 제목을 안 썼을 때 실행기에 나올 이름. 미리보기가 같은 말을 보여 준다. */
export const titleOf = (draft) => cleanText(draft.title) || `이름 없는 ${KIND_NAMES[draft.kind] ?? KIND_NAMES.dogam}`;

/** 이 기기에 보관할 글자로 바꾼다. */
export const saveDraft = (draft) => JSON.stringify({ v: 1, ...draft });

/**
 * 보관해 둔 글자를 쓰던 내용으로 되돌린다. 다른 프로그램이 고쳤을 수도 있으므로 종류와 길이를 모두 다시 살핀다.
 * 못 쓰면 null(그때는 처음 상태로 시작한다).
 */
export function loadDraft(json) {
  let raw;
  try { raw = JSON.parse(json); } catch { return null; }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw) || raw.v !== 1) return null;
  const d = emptyDraft();
  d.link = str(raw.link);
  d.kind = KINDS.includes(raw.kind) ? raw.kind : 'dogam';
  d.title = str(raw.title);
  d.by = str(raw.by);
  d.goal = str(raw.goal);
  d.unsure = str(raw.unsure);
  d.min = Number.isFinite(raw.min) ? Math.min(99, Math.max(50, Math.round(raw.min))) : d.min;
  if (typeof raw.model === 'string' && MODEL_REF.test(raw.model) && Array.isArray(raw.items) && raw.items.length > 0) {
    d.model = raw.model;
    d.modelKind = ['image', 'pose', 'audio'].includes(raw.modelKind) ? raw.modelKind : null;
    d.items = raw.items.slice(0, LIMITS.items).filter((it) => it !== null && typeof it === 'object' && typeof it.label === 'string').map((it, i) => ({
      label: cleanLabel(it.label), name: str(it.name), text: str(it.text), color: colorOf(it, i), hint: str(it.hint), do: str(it.do),
    }));
    if (d.items.length === 0) { d.model = null; d.modelKind = null; }
    // 조용한 답은 지금 답 칸에 없는 이름표일 수도 있다(모델이 바뀐 서비스를 가져와 쓴 글을 그대로 둔 경우, 지금 모델의 이름표가 적힌다).
    else if (typeof raw.quiet === 'string') d.quiet = cleanLabel(raw.quiet);
    if (d.model) d.tests = cleanTests(raw.tests, d.items.length);
  }
  d.trust = str(raw.trust).slice(0, 400);
  d.share = raw.share !== false;
  const step = Number.isInteger(raw.step) ? raw.step : 1;
  d.step = Math.min(Math.max(1, step), maxStep(d));
  return d;
}

/** 쓴 것이 있는가(가져온 설계서로 덮기 전에 물어볼지 정한다). */
export function hasWork(draft) {
  return Boolean(draft.model) || Boolean(draft.title.trim() || draft.by.trim());
}
