// 설계서(서비스 정의) v1: 검증, 링크에 싣기 위한 부호화와 복호화, 예시 설계서.
// 화면도 모델도 모르는 순수 모듈이라 node --test 로 그대로 시험한다.
//
// 틀(kind)은 셋이다. v1 을 그대로 넓힌 것이라 옛 링크(도감)는 한 글자도 다르지 않게 열린다.
//   dogam    도감: 답 쪽지에 이름과 설명
//   mission  찾기 미션: 답들이 찾을 것 목록이 된다. 더하는 항목: goal(목표 한 문장), 답마다 hint(찾는 실마리, 선택)
//   guide    안내원: 답마다 할 일을 크게 알린다. 더하는 항목: 답마다 do(할 일 한 줄, 선택)
// 틀에 없는 항목은 읽을 때 길이와 종류만 살피고 버린다(도감 설계서에 goal 이 실려 와도 도감은 그대로다).
// card(선택)는 만든 사람이 시험해 보고 적은 '이 기계의 설명서'다. 없으면 싣지 않으므로 옛 링크는 한 글자도 달라지지 않는다.

export const LIMITS = { title: 60, by: 30, name: 30, label: 80, text: 300, goal: 80, hint: 60, do: 40, items: 30, trust: 200, what: 30, tests: 12, encoded: 60000, json: 200000 };
/** 시험 기록의 결과 셋. 기계가 모르겠다고 한 기록(got -1)의 결과는 언제나 unsure 다. */
export const RESULTS = ['right', 'wrong', 'unsure'];
export const KINDS = ['dogam', 'mission', 'guide'];
/** 틀의 이름과 제목이 비었을 때 쓰는 이름. 화면 어디서나 이대로 쓴다. */
export const KIND_NAMES = Object.freeze({ dogam: '도감', mission: '찾기 미션', guide: '안내원' });
export const COLORS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'];
export const DEFAULT_MIN = 0.9;

export const EXAMPLE = Object.freeze({
  v: 1,
  kind: 'dogam',
  title: '사과와 오렌지 도감',
  by: '닷커넥터',
  model: 'sample',
  min: 0.9,
  unsure: '잘 모르겠어요. 사과나 오렌지를 창 가운데에 크게 비춰 주세요.',
  items: [
    {
      label: '사과', name: '사과', color: 'red',
      text: '사과나무에 열리는 열매입니다. 우리나라에서는 주로 가을에 거두고, 잘 씻으면 껍질째 먹을 수 있습니다.',
    },
    {
      label: '오렌지', name: '오렌지', color: 'orange',
      text: '오렌지나무에 열리는 감귤류 과일입니다. 두꺼운 주황색 껍질을 벗기면 여러 조각으로 나뉜 속살이 나옵니다. 이 예시 모델은 주황색 공을 비춰도 오렌지라고 확신합니다. 사과와 오렌지만 배웠기 때문입니다.',
    },
  ],
});

const MESSAGES = {
  broken: '링크가 중간에 잘렸거나 글자가 바뀌어서 서비스를 열 수 없습니다. 받은 링크를 처음부터 끝까지 다시 복사해서 열어 주세요.',
  version: '이 링크는 더 새로운 쓸모 조립소에서 만든 것이라 지금 화면으로는 열 수 없습니다. 화면을 새로 고친 뒤 다시 열어 주세요.',
  kind: '이 링크는 아직 준비되지 않은 틀을 씁니다. 지금은 도감, 찾기 미션, 안내원 틀만 열 수 있습니다.',
  model: '링크에 적힌 모델 주소가 올바르지 않습니다. 만든 사람에게 링크를 다시 받아 주세요.',
  'too-big': '링크에 든 글이 정해진 길이를 넘었습니다. 제목은 60자, 답 이름은 30자, 설명은 300자, 할 일은 40자, 답은 30개, 시험 기록은 12개까지 됩니다.',
  unsupported: '이 브라우저는 압축된 링크를 풀지 못합니다. 크롬이나 엣지, 사파리를 최신판으로 올린 뒤 다시 열어 주세요.',
};

export class SpecError extends Error {
  constructor(code, where = '') {
    super(MESSAGES[code] ?? MESSAGES.broken);
    this.name = 'SpecError';
    this.code = code;
    this.where = where;
  }
}

const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const len = (s) => Array.from(s).length;

const MAX_MARKS = 3; // 한 글자에 붙는 결합 문자(악센트 따위)는 셋까지만
// 제어 문자(Cc)와 보이지 않는 서식 문자(Cf: 글자 방향을 뒤집는 U+202A~202E, U+2066~2069 등), 짝 잃은 대리 문자(Cs).
// 이모지와 몇몇 문자에 필요한 이음 문자(U+200C, U+200D)만 남긴다.
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Cs}]/gu;
const KEEP = new Set(['\n', '\t', '\u200C', '\u200D']);
// 글자로 분류되지만 아무것도 보이지 않는 채움 문자(한글 채움 U+3164, 초성·중성 채움 U+115F·U+1160, 반각 채움 U+FFA0,
// 점자 빈칸 U+2800, 크메르 모음 채움 U+17B4·U+17B5). 빈칸으로 바꿔서, 이것만 쓴 이름은 빈 이름으로 다뤄 기본 이름이 쓰이게 한다.
const FILLER = /[\u3164\u115F\u1160\uFFA0\u2800\u17B4\u17B5]/g;
const MARK_RUN = new RegExp(`(\\p{M}{${MAX_MARKS}})\\p{M}+`, 'gu');

/**
 * 화면에 넣기 전에 글을 다듬는다. 제어 문자와 글자 방향 제어 문자를 지우고, 한 글자에 쌓인 결합 문자를 줄이고,
 * 같은 글자의 다른 표기를 하나로 맞춘다(NFC). multiline 이 아니면 줄 바꿈과 이어진 빈칸을 빈칸 하나로 줄인다.
 * 두 번 다듬어도 결과가 같다.
 */
export function cleanText(value, multiline = false) {
  let s = String(value ?? '').replace(/\r\n?|[\u2028\u2029\u0085]/g, '\n');
  s = s.replace(INVISIBLE, (ch) => (KEEP.has(ch) ? ch : '')).replace(FILLER, ' ');
  s = s.replace(MARK_RUN, '$1').normalize('NFC').replace(MARK_RUN, '$1');
  if (!multiline) s = s.replace(/\s+/g, ' ');
  return s.trim();
}

/**
 * 모델의 이름표를 다듬는다. 설계서의 이름표와 모델의 이름표를 견줄 때 양쪽 모두 이 함수를 거친다
 * (끝에 빈칸이 붙은 이름표나 아주 긴 이름표 때문에 "모델이 바뀌었다"고 잘못 알리지 않게).
 */
export function cleanLabel(value) {
  return Array.from(cleanText(value)).slice(0, LIMITS.label).join('').trim();
}

function text(value, max, where, multiline = false) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new SpecError('broken', where);
  const s = cleanText(value, multiline);
  if (len(s) > max) throw new SpecError('too-big', where);
  return s;
}

/** 아무 값이나 받아 쓸 수 있는 설계서로 다듬는다. 못 쓰면 SpecError. */
export function validateSpec(raw) {
  if (!isObj(raw)) throw new SpecError('broken', 'root');
  if (raw.v !== 1) throw new SpecError(Number.isFinite(raw.v) && raw.v > 1 ? 'version' : 'broken', 'v');
  if (!KINDS.includes(raw.kind)) throw new SpecError(typeof raw.kind === 'string' ? 'kind' : 'broken', 'kind');
  const kind = raw.kind;
  if (typeof raw.model !== 'string' || !/^(sample|tm:[A-Za-z0-9_-]{6,20})$/.test(raw.model)) throw new SpecError('model', 'model');
  if (!Array.isArray(raw.items)) throw new SpecError('broken', 'items');
  if (raw.items.length > LIMITS.items) throw new SpecError('too-big', 'items');
  const min = typeof raw.min === 'number' && Number.isFinite(raw.min) ? Math.min(0.99, Math.max(0.5, raw.min)) : DEFAULT_MIN;
  const items = raw.items.map((it, i) => {
    if (!isObj(it)) throw new SpecError('broken', `items[${i}]`);
    if (typeof it.label !== 'string') throw new SpecError('broken', `items[${i}].label`);
    const label = cleanLabel(it.label);
    const name = text(it.name, LIMITS.name, `items[${i}].name`) || Array.from(label).slice(0, LIMITS.name).join('') || `답 ${i + 1}`;
    const item = { label, name, text: text(it.text, LIMITS.text, `items[${i}].text`, true) };
    if (COLORS.includes(it.color)) item.color = it.color;
    // 틀마다의 선택 항목. 다른 틀의 것이 실려 와도 길이와 종류는 살핀다(믿을 수 없는 입력). 비었으면 싣지 않는다.
    const hint = text(it.hint, LIMITS.hint, `items[${i}].hint`);
    const todo = text(it.do, LIMITS.do, `items[${i}].do`);
    if (kind === 'mission' && hint) item.hint = hint;
    if (kind === 'guide' && todo) item.do = todo;
    return item;
  });
  const goal = text(raw.goal, LIMITS.goal, 'goal');
  return {
    v: 1,
    kind,
    title: text(raw.title, LIMITS.title, 'title') || `이름 없는 ${KIND_NAMES[kind]}`,
    by: text(raw.by, LIMITS.by, 'by'),
    model: raw.model,
    min,
    unsure: text(raw.unsure, LIMITS.text, 'unsure', true),
    items,
    ...quietOf(raw),
    ...(kind === 'mission' ? { goal } : {}),
    ...cardOf(raw, items.length),
  };
}

/**
 * card(선택): 이 기계의 설명서. { trust: 믿으면 안 되는 때(200자), tests: 시험 기록(최대 12개) }
 * 기록 하나는 { what: 무엇을 비췄나(30자), got: 기계가 낸 답의 자리 또는 -1(모르겠어요), pct: 확신 0~100, result, odd: 배우지 않은 것이었나 }.
 * 믿을 수 없는 입력이다. 종류가 다르거나 자리가 답의 수를 벗어나면 열지 않는다. 비어 있으면 싣지 않는다.
 */
function cardOf(raw, count) {
  if (raw.card === undefined || raw.card === null) return {};
  if (!isObj(raw.card)) throw new SpecError('broken', 'card');
  const trust = text(raw.card.trust, LIMITS.trust, 'card.trust', true);
  const list = raw.card.tests ?? [];
  if (!Array.isArray(list)) throw new SpecError('broken', 'card.tests');
  if (list.length > LIMITS.tests) throw new SpecError('too-big', 'card.tests');
  const tests = list.map((t, i) => {
    const at = `card.tests[${i}]`;
    if (!isObj(t)) throw new SpecError('broken', at);
    if (!Number.isInteger(t.got) || t.got < -1 || t.got >= count) throw new SpecError('broken', `${at}.got`);
    if (typeof t.pct !== 'number' || !Number.isFinite(t.pct)) throw new SpecError('broken', `${at}.pct`);
    if (!RESULTS.includes(t.result) || (t.got === -1) !== (t.result === 'unsure')) throw new SpecError('broken', `${at}.result`);
    if (t.odd !== undefined && typeof t.odd !== 'boolean') throw new SpecError('broken', `${at}.odd`);
    const test = { what: text(t.what, LIMITS.what, `${at}.what`), got: t.got, pct: Math.min(100, Math.max(0, Math.round(t.pct))), result: t.result };
    if (t.odd) test.odd = true;
    return test;
  });
  return trust || tests.length ? { card: { trust, tests } } : {};
}

/**
 * quiet(선택, 소리 모델): 조용한 답(배경 소음)의 이름표. 이 답이 가장 높으면 답 쪽지를 내지 않는다.
 * 없으면 실행기가 이름표로 짐작하고, 빈 글이면 조용한 답이 없는 것으로 본다. 옛 설계서에는 없으므로 없을 때는 싣지 않는다(v1 그대로).
 */
function quietOf(raw) {
  if (raw.quiet === undefined || raw.quiet === null) return {};
  if (typeof raw.quiet !== 'string') throw new SpecError('broken', 'quiet');
  return { quiet: cleanLabel(raw.quiet) };
}

/** i번째 답의 부품 색 이름. 설계서에 없으면 8색을 순서대로 돌려 쓴다. */
export function colorOf(item, i) {
  return item && COLORS.includes(item.color) ? item.color : COLORS[i % COLORS.length];
}

/** 붙여 넣은 모델의 이름표만으로 만드는 빈 도감 설계서. */
export function specFromLabels(id, labels) {
  return validateSpec({
    v: 1,
    kind: 'dogam',
    title: '내 모델 도감',
    by: '',
    model: `tm:${id}`,
    min: DEFAULT_MIN,
    unsure: '',
    items: labels.map((label) => ({ label: cleanLabel(label), text: '' })),
  });
}

/** 찾은 답을 기억할 때 쓰는 열쇠. 모델과 제목, 이름표가 같으면 같은 도감으로 본다. */
export function specKey(spec) {
  const src = [spec.model, spec.title, ...spec.items.map((it) => it.label)].join('\u0001');
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(src)) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
  return `ssmo.found.v1.${h.toString(16).padStart(8, '0')}`;
}

// ---- 부호화: JSON → UTF-8 → (deflate-raw) → base64url. 앞 글자 z 는 압축, j 는 그대로.

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  if (!/^[A-Za-z0-9_-]*$/.test(str)) throw new SpecError('broken', 'base64');
  let bin;
  try { bin = atob(str.replace(/-/g, '+').replace(/_/g, '/')); } catch { throw new SpecError('broken', 'base64'); }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function throughStream(bytes, stream, maxBytes) {
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) { await reader.cancel().catch(() => {}); throw new SpecError('too-big', 'inflate'); }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

export const canCompress = () => typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';

/** 설계서를 주소 뒤에 붙일 글자로 바꾼다. compress 를 false 로 주면 압축하지 않는다. */
export async function encodeSpec(spec, { compress = true } = {}) {
  const bytes = new TextEncoder().encode(JSON.stringify(validateSpec(spec)));
  if (compress && canCompress()) {
    try {
      const packed = await throughStream(bytes, new CompressionStream('deflate-raw'), LIMITS.json);
      return `z${toBase64Url(packed)}`;
    } catch { /* 압축이 안 되면 그대로 싣는다 */ }
  }
  return `j${toBase64Url(bytes)}`;
}

/** 주소 뒤의 글자를 설계서로 되돌린다. 망가졌으면 SpecError. */
export async function decodeSpec(str) {
  if (typeof str !== 'string' || str.length < 2) throw new SpecError('broken', 'empty');
  if (str.length > LIMITS.encoded) throw new SpecError('too-big', 'encoded');
  const form = str[0];
  if (form !== 'z' && form !== 'j') throw new SpecError('broken', 'form');
  let bytes = fromBase64Url(str.slice(1));
  if (form === 'z') {
    if (typeof DecompressionStream !== 'function') throw new SpecError('unsupported', 'inflate');
    try {
      bytes = await throughStream(bytes, new DecompressionStream('deflate-raw'), LIMITS.json);
    } catch (e) {
      throw e instanceof SpecError ? e : new SpecError('broken', 'inflate');
    }
  }
  let raw;
  try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new SpecError('broken', 'json'); }
  return validateSpec(raw);
}

/** 주소의 # 뒤에서 s 값을 꺼낸다. 없으면 null. */
export function readHash(hash) {
  const m = /(?:^#|&)s=([^&]*)/.exec(String(hash ?? ''));
  return m ? m[1] : null;
}
