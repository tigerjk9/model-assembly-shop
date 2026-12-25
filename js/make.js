// 조립 화면(make.html): ① 모델 넣기 → ② 틀 고르기 → ③ 내용 쓰기 → ④ 링크 받기.
// 쓰던 내용은 이 기기의 localStorage 에만 둔다. 밖으로 나가는 요청은 모델의 metadata.json 을 받는 것 하나뿐이다(js/model.js).
// 상태와 설계서 변환은 js/make-state.js(순수), 미리보기는 js/make-preview.js, QR 은 js/qr.js 가 맡는다.
// 주소 뒤에 붙는 것: #s=<설계서> 는 고쳐 쓰려고 가져온 서비스, #tm=<모델 ID> 는 들머리에서 넣은 링크.
// 받은 설계서도, 보관해 둔 내용도 믿을 수 없는 입력이다(decodeSpec, loadDraft 가 다시 살핀다). 글은 모두 textContent 와 value 로만 넣는다.

import { h } from './dom.js';
import { COLORS, EXAMPLE, KINDS, KIND_NAMES, LIMITS, SpecError, decodeSpec, encodeSpec, readHash } from './spec.js';
import { ModelError, fetchMetadata, modelBase, tmBase } from './model.js';
import { COLOR_NAMES, DRAFT_KEY, KIND_LINES, MODEL_KIND_NAMES, buildSpec, draftFromSpec, emptyDraft, fields, hasWork, loadDraft, maxStep, overText, problems, saveDraft, titleOf, lostByModel, withModel } from './make-state.js';
import { renderPreview } from './make-preview.js';
import { QR_DENSE, QR_MAX, drawQr, qrMatrix, qrScale } from './qr.js';

const $ = (id) => document.getElementById(id);
const TM_MODELS = 'https://teachablemachine.withgoogle.com/models/';

let draft = emptyDraft();
let shown = 0; // 미리 볼 답
let outLink = '';
let outMatrix = null;
let busy = false;
let storageOk = true;

// ---------------------------------------------------------------- 보관(이 기기에만)
function readStored() {
  try { const raw = localStorage.getItem(DRAFT_KEY); return raw ? loadDraft(raw) : null; } catch { storageOk = false; return null; }
}
let saveTimer = 0;
function persistNow() {
  clearTimeout(saveTimer);
  try { localStorage.setItem(DRAFT_KEY, saveDraft(draft)); storageOk = true; } catch { storageOk = false; }
  $('keep-note').textContent = storageOk
    ? '쓰던 내용은 이 기기에만 저장됩니다. 어디에도 보내지 않습니다.'
    : '이 브라우저는 저장을 막아 두어서, 화면을 닫으면 쓰던 내용이 사라집니다. 어디에도 보내지 않습니다.';
}
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persistNow, 200);
}

// ---------------------------------------------------------------- 조립 순서 줄과 단계
function renderRail() {
  const max = maxStep(draft);
  for (const btn of $('rail').querySelectorAll('.rail-step')) {
    const n = Number(btn.dataset.step);
    const state = n === draft.step ? 'now' : n < draft.step ? 'done' : (draft.model ? 'open' : 'todo');
    btn.parentElement.dataset.state = state;
    btn.disabled = state === 'todo';
    btn.querySelector('.rail-state').textContent = state === 'now' ? '지금 단계' : state === 'done' ? '끝냄' : n > max ? '아직' : '';
    if (state === 'now') btn.setAttribute('aria-current', 'step'); else btn.removeAttribute('aria-current');
  }
}

function showStep() {
  for (let n = 1; n <= 4; n++) $(`step-${n}`).hidden = n !== draft.step;
  renderRail();
}

/** n 단계로 간다. 아직 갈 수 없으면 왜 못 가는지 그 자리에서 알리고 고칠 칸으로 초점을 옮긴다. */
function setStep(n, { focus = true } = {}) {
  n = Math.min(4, Math.max(1, n));
  if (n > 1 && (!draft.model || draft.items.length === 0)) {
    draft.step = 1; showStep();
    sayModel('먼저 모델을 넣어 주세요. 공유 링크를 붙여 넣고 모델 확인하기를 누르거나, 예시 모델로 해 보기를 눌러 주세요.');
    $('model-link').focus();
    return;
  }
  const bad = problems(draft);
  if (n === 4 && bad.length) {
    draft.step = 3; showStep();
    updateCounts();
    const status = $('content-status');
    status.textContent = `글자 수를 넘긴 칸이 ${bad.length}개 있습니다. 줄인 뒤에 다음: 링크 받기를 다시 눌러 주세요.`;
    status.hidden = false;
    $(`f-${bad[0].id}`)?.focus();
    persist();
    return;
  }
  draft.step = n;
  showStep();
  if (n === 4) renderOut();
  persist();
  if (focus) {
    const title = $(`step-${n}-title`);
    title.focus({ preventScroll: true });
    if ($('rail').getBoundingClientRect().top < 0) window.scrollTo(0, window.scrollY + $('rail').getBoundingClientRect().top - 8);
  }
}

// ---------------------------------------------------------------- ① 모델 넣기
function sayModel(text) {
  const status = $('model-status');
  status.textContent = text;
  status.hidden = !text;
  if (text) $('model-link').setAttribute('aria-invalid', 'true'); else $('model-link').removeAttribute('aria-invalid');
}

function renderFound() {
  const box = $('model-found');
  if (!draft.model || draft.items.length === 0) { box.hidden = true; return; }
  const kind = MODEL_KIND_NAMES[draft.modelKind] ?? '모델';
  $('model-found-title').textContent = draft.model === 'sample' ? `예시 모델을 넣었습니다(${kind})` : `${kind}을 넣었습니다`;
  $('model-found-count').textContent = `이 모델이 아는 답은 ${draft.items.length}가지입니다. 다른 것을 넣어도 이 중 하나로 답합니다.`;
  $('model-found-labels').replaceChildren(...draft.items.map((it) => h('li', { text: it.label || '(이름 없음)' })));
  box.hidden = false;
}

async function guessFor(kind) {
  return kind === 'audio' ? (await import('./model-audio.js')).guessNoiseIndex : () => -1;
}

function setBusy(on, button, text) {
  busy = on;
  $('model-go').disabled = on;
  $('model-sample').disabled = on;
  if (on) { button.dataset.text = button.textContent; button.textContent = text; } else if (button.dataset.text) { button.textContent = button.dataset.text; delete button.dataset.text; }
}

/** 붙여 넣은 링크의 모델을 확인해 끼운다. 오류 안내는 들머리와 같은 말이다(js/model.js 의 ModelError). */
async function checkModel(pasted, { thenFocus = true } = {}) {
  if (busy) return false;
  if (!pasted.trim()) { sayModel('티처블 머신 공유 링크를 먼저 붙여 넣어 주세요.'); $('model-link').focus(); return false; }
  const found = tmBase(pasted);
  if (!found) { sayModel(new ModelError('not-tm').message); $('model-link').focus(); return false; }
  sayModel('');
  setBusy(true, $('model-go'), '모델을 확인하고 있습니다');
  try {
    const meta = await fetchMetadata(found.base);
    if (meta.labels.length > LIMITS.items) throw new ModelError('too-many');
    const guess = await guessFor(meta.kind);
    setBusy(false, $('model-go'));
    // 버려질 글이 있으면 바꾸기 전에 먼저 묻는다. 그만두면 아무것도 바뀌지 않는다(보관한 것도 그대로다).
    return await swapModel(meta.labels, () => {
      draft = withModel(draft, { ref: `tm:${found.id}`, kind: meta.kind, labels: meta.labels, link: pasted.trim() }, guess);
      renderAll();
      persist();
      if (thenFocus) $('model-found-title').focus();
    }, { onNo: () => { $('model-link').value = draft.link; $('model-link').focus(); } });
  } catch (e) {
    setBusy(false, $('model-go'));
    sayModel(e instanceof ModelError ? e.message : new ModelError('bad-model').message);
    $('model-link').focus();
    return false;
  }
}

// 예시 모델로 해 보기: 사과와 오렌지 모델을 끼우고, 빈 칸에는 예시 글을 채워 둔다(세 틀 어느 것을 골라도 바로 링크까지 갈 수 있게).
const EXAMPLE_EXTRA = {
  goal: '사과와 오렌지를 모두 찾아라',
  사과: { hint: '빨갛고 둥근 과일', do: '깨끗이 씻어서 껍질째 먹기' },
  오렌지: { hint: '주황색이고 껍질이 두꺼운 과일', do: '껍질을 벗겨 조각으로 나누기' },
};
const exampleTitle = (kind) => `사과와 오렌지 ${KIND_NAMES[kind]}`;

async function useSample() {
  if (busy) return;
  sayModel('');
  setBusy(true, $('model-sample'), '예시 모델을 넣고 있습니다');
  try {
    const meta = await fetchMetadata(modelBase('sample'));
    setBusy(false, $('model-sample'));
    await swapModel(meta.labels, () => fillSample(meta), { onNo: () => $('model-sample').focus() });
  } catch (e) {
    setBusy(false, $('model-sample'));
    sayModel(e instanceof ModelError ? e.message : new ModelError('bad-model').message);
  }
}

function fillSample(meta) {
  {
    draft = withModel(draft, { ref: 'sample', kind: meta.kind, labels: meta.labels, link: '' });
    for (const it of draft.items) {
      const ex = EXAMPLE.items.find((x) => x.label === it.label);
      if (!ex) continue;
      if (!it.text.trim()) it.text = ex.text;
      if (!it.hint.trim()) it.hint = EXAMPLE_EXTRA[it.label]?.hint ?? '';
      if (!it.do.trim()) it.do = EXAMPLE_EXTRA[it.label]?.do ?? '';
      it.color = ex.color ?? it.color;
    }
    if (!draft.title.trim()) draft.title = exampleTitle(draft.kind);
    if (!draft.unsure.trim()) draft.unsure = EXAMPLE.unsure;
    if (!draft.goal.trim()) draft.goal = EXAMPLE_EXTRA.goal;
    $('model-link').value = '';
    renderAll();
    setStep(2);
  }
}

/** 사라질 답의 이름을 읽기 좋게: 'ㄱ', 'ㄴ', 'ㄷ' 외 2개 */
const nameList = (names) => `${names.slice(0, 4).map((n) => `'${n}'`).join(', ')}${names.length > 4 ? ` 외 ${names.length - 4}개` : ''}`;

/**
 * 모델을 바꾼다. 새 모델에 없는 답에 쓴 글이 있으면 무엇이 사라지는지 알리고 먼저 묻는다(서비스를 가져올 때와 같은 자리, 같은 모양).
 * 바꿨으면 true, 그만뒀으면 false. 그만두면 쓰던 내용도 보관한 것도 그대로다.
 */
let swapRefused = false; // 방금 모델 바꾸기를 그만뒀는가
function swapModel(labels, apply, { title = '모델을 바꾸면 쓴 글이 사라집니다', lead = '새 모델에는', yes = '모델 바꾸기', no = '그만두기', onNo = () => {} } = {}) {
  swapRefused = false;
  const lost = lostByModel(draft, labels);
  if (lost.length === 0) { apply(); return Promise.resolve(true); }
  return new Promise((resolve) => {
    const box = $('incoming');
    const close = () => { box.hidden = true; box.replaceChildren(); };
    box.replaceChildren(
      h('p', { class: 'alert-title', text: title }),
      h('p', { class: 'alert-body', text: `${lead} 없는 답이 ${lost.length}개 있습니다: ${nameList(lost)}. 바꾸면 그 답에 쓴 이름과 설명이 지워집니다. 이름표가 같은 답에 쓴 글과 제목, 만든 사람은 그대로 둡니다.` }),
      h('div', { class: 'alert-actions' },
        h('button', { type: 'button', class: 'btn', id: 'swap-no', text: no, onclick: () => { close(); swapRefused = true; onNo(); resolve(false); } }),
        h('button', { type: 'button', class: 'btn btn-main', id: 'swap-yes', text: yes, onclick: () => { close(); apply(); resolve(true); } })));
    box.hidden = false;
    box.scrollIntoView({ block: 'nearest' });
    box.querySelector('#swap-no').focus();
  });
}

// ---------------------------------------------------------------- ② 틀 고르기
const span = (cls, ...kids) => h('span', { class: cls }, ...kids);
/** 실제 화면을 줄인 모형: 왼쪽에 창과 눈금, 오른쪽에 그 틀의 아래 부품. 선과 채움만 쓴다. */
function kindPicture(kind) {
  const out = kind === 'dogam'
    ? [span('kpic-slip', span('kpic-band'), span('kpic-line'), span('kpic-line is-short')), span('kpic-cells', span('kpic-cell is-on'), span('kpic-cell'), span('kpic-cell'))]
    : kind === 'mission'
    ? [span('kpic-row is-on', span('kpic-line'), span('kpic-dot')), span('kpic-row', span('kpic-line is-short'), span('kpic-dot')), span('kpic-row', span('kpic-line'), span('kpic-dot'))]
    : [span('kpic-board', span('kpic-band'), span('kpic-big'), span('kpic-big is-short'), span('kpic-line'))];
  return h('span', { class: `kpic kpic-${kind}`, 'data-color': 'red', 'aria-hidden': 'true' },
    span('kpic-eye', span('kpic-window'), span('kpic-gauge', span('kpic-fill'))),
    span('kpic-out', ...out));
}

function renderKinds() {
  $('kinds').replaceChildren(...KINDS.map((kind) => {
    const input = h('input', { type: 'radio', name: 'kind', value: kind, id: `kind-${kind}`, 'aria-describedby': `kind-${kind}-line` });
    input.checked = draft.kind === kind;
    input.addEventListener('change', () => {
      if (!input.checked) return;
      if (draft.title === exampleTitle(draft.kind)) draft.title = exampleTitle(kind); // 예시 제목은 틀을 따라간다
      draft.kind = kind;
      renderContent();
      changed();
    });
    return h('label', { class: 'kind', for: `kind-${kind}` }, input, kindPicture(kind),
      h('span', { class: 'kind-words' },
        h('span', { class: 'kind-name', text: KIND_NAMES[kind] }),
        h('span', { class: 'kind-line', id: `kind-${kind}-line`, text: KIND_LINES[kind] })));
  }));
}

// ---------------------------------------------------------------- ③ 내용 쓰기
function field({ id, label, value, multiline = false, rows = 3, hint = '', onInput }) {
  const input = multiline ? h('textarea', { id: `f-${id}`, rows: String(rows) }) : h('input', { id: `f-${id}`, type: 'text', autocomplete: 'off' });
  input.value = value;
  input.setAttribute('aria-describedby', `${hint ? `h-${id} ` : ''}e-${id}`);
  input.addEventListener('input', () => { onInput(input.value); changed(); });
  return h('div', { class: 'field', 'data-field': id },
    h('div', { class: 'field-head' }, h('label', { for: `f-${id}`, text: label }), h('span', { class: 'count', id: `c-${id}` })),
    input,
    hint ? h('p', { class: 'hint', id: `h-${id}`, text: hint }) : null,
    h('p', { class: 'field-error', id: `e-${id}`, 'aria-live': 'polite', hidden: true }));
}

const TEXT_HINTS = {
  dogam: '답 쪽지에 적힐 설명입니다. 직접 알아본 사실을 적어 주세요.',
  mission: '찾았을 때 나오는 설명입니다. 안 써도 됩니다.',
  guide: '할 일 아래에 작게 나오는 설명입니다. 안 써도 됩니다.',
};

function itemBox(it, i) {
  if (it.label === draft.quiet) {
    return h('div', { class: 'item item-quiet', 'data-item': String(i) },
      h('p', { class: 'item-legend' }, h('span', { class: 'item-no', text: `답 ${i + 1}` }), h('span', { class: 'item-label', text: `모델의 이름표: ${it.label}` })),
      h('p', { text: '배경 소음으로 골랐습니다. 이 답이 가장 높을 때는 조용한 것으로 보고 아무 답도 내지 않습니다. 그래서 쓸 칸이 없습니다.' }));
  }
  const box = h('fieldset', { class: 'item', 'data-color': it.color, 'data-item': String(i) },
    h('legend', { class: 'item-legend' }, h('span', { class: 'item-no', text: `답 ${i + 1}` }), h('span', { class: 'item-label', text: `모델의 이름표: ${it.label}` })),
    field({ id: `item-${i}-name`, label: '화면 이름', value: it.name, hint: '화면에 크게 나오는 이름입니다. 비워 두면 모델의 이름표가 나옵니다.', onInput: (v) => { it.name = v; } }),
    draft.kind === 'guide' ? field({ id: `item-${i}-do`, label: '할 일', value: it.do, hint: '이 답이 나오면 해야 할 일 한 줄입니다. 예: 뚜껑과 상표를 떼고 플라스틱 통에', onInput: (v) => { it.do = v; } }) : null,
    draft.kind === 'mission' ? field({ id: `item-${i}-hint`, label: '찾는 실마리', value: it.hint, hint: '목록에서 이름 아래에 나옵니다. 안 써도 됩니다. 예: 투명하고 가벼워요', onInput: (v) => { it.hint = v; } }) : null,
    field({ id: `item-${i}-text`, label: '설명', value: it.text, multiline: true, rows: 3, hint: TEXT_HINTS[draft.kind], onInput: (v) => { it.text = v; } }),
    h('fieldset', { class: 'colors' },
      h('legend', { text: '색' }),
      h('div', { class: 'swatches' }, COLORS.map((c) => {
        const radio = h('input', { type: 'radio', name: `color-${i}`, value: c });
        radio.checked = it.color === c;
        radio.addEventListener('change', () => { if (!radio.checked) return; it.color = c; box.dataset.color = c; changed(); });
        return h('label', { class: 'swatch', 'data-color': c }, radio, h('span', { class: 'swatch-name', text: COLOR_NAMES[c] }));
      }))));
  box.addEventListener('focusin', () => { if (shown !== i) { shown = i; renderPv(); } });
  return box;
}

/** 내용 쓰기의 입력 칸을 다시 세운다(모델이나 틀, 배경 소음이 바뀌었을 때). 초점이 있던 칸은 다시 세운 뒤에도 초점을 돌려준다. */
function renderContent() {
  const form = $('content');
  const active = document.activeElement;
  const keep = active && form.contains(active) && active.id ? { id: active.id, start: active.selectionStart, end: active.selectionEnd } : null;
  const kindName = KIND_NAMES[draft.kind];
  $('step-3-lead').textContent = `${kindName} 틀에 넣을 내용을 씁니다. 쓰는 대로 조립 중인 기계가 바뀝니다.`;
  const parts = [
    h('div', { class: 'group' },
      field({ id: 'title', label: '제목', value: draft.title, hint: `서비스의 이름입니다. 비워 두면 '이름 없는 ${kindName}'이 됩니다.`, onInput: (v) => { draft.title = v; } }),
      field({ id: 'by', label: '만든 사람', value: draft.by, hint: '별명이나 모둠 이름을 쓰세요. 실명을 쓰지 마세요. 비워 둬도 됩니다.', onInput: (v) => { draft.by = v; } }),
      draft.kind === 'mission' ? field({ id: 'goal', label: '목표', value: draft.goal, hint: '무엇을 찾는 미션인지 한 문장으로 씁니다. 예: 우리 교실에서 재활용품 다섯 가지를 찾아라', onInput: (v) => { draft.goal = v; } }) : null),
  ];
  if (draft.modelKind === 'audio' || typeof draft.quiet === 'string') {
    const select = h('select', { id: 'f-quiet', 'aria-describedby': 'h-quiet' },
      draft.items.map((it) => { const o = h('option', { value: `l:${it.label}`, text: it.label }); o.selected = draft.quiet === it.label; return o; }),
      (() => { const o = h('option', { value: 'none', text: '없음(모든 답을 보통 답으로 봅니다)' }); o.selected = !draft.quiet; return o; })());
    select.addEventListener('change', () => { draft.quiet = select.value === 'none' ? '' : select.value.slice(2); renderContent(); changed(); });
    parts.push(h('div', { class: 'group' }, h('div', { class: 'field', 'data-field': 'quiet' },
      h('div', { class: 'field-head' }, h('label', { for: 'f-quiet', text: '배경 소음' })),
      select,
      h('p', { class: 'hint', id: 'h-quiet', text: '소리 모델에는 조용할 때의 답(배경 소음)이 있습니다. 그 답을 골라 두면, 조용할 때는 아무 답도 내지 않습니다.' }))));
  }
  parts.push(h('div', { class: 'items' }, h('h3', { class: 'group-title', text: `답 ${draft.items.length}가지` }), draft.items.map(itemBox)));

  const range = h('input', { id: 'f-min', type: 'range', min: '50', max: '99', step: '1', 'aria-describedby': 'h-min' });
  range.value = String(draft.min);
  const out = h('output', { class: 'min-out', id: 'min-out', for: 'f-min', text: `${draft.min}%` });
  const minHint = h('p', { class: 'hint', id: 'h-min' });
  const minText = () => `확신이 ${draft.min}% 이상일 때만 답합니다. 높이면 틀린 답이 줄고 '모르겠어요'가 늘어납니다. 보통은 90%로 둡니다.`;
  minHint.textContent = minText();
  range.addEventListener('input', () => { draft.min = Number(range.value); out.textContent = `${draft.min}%`; minHint.textContent = minText(); changed(); });
  parts.push(h('div', { class: 'group' },
    h('div', { class: 'field', 'data-field': 'min' }, h('div', { class: 'field-head' }, h('label', { for: 'f-min', text: '기준선' }), out), range, minHint),
    field({ id: 'unsure', label: '모름 문구', value: draft.unsure, multiline: true, rows: 3, hint: "확신이 기준선에 못 미쳤을 때 '모르겠어요'와 함께 나오는 말입니다. 비워 두면 기본 문구가 나옵니다.", onInput: (v) => { draft.unsure = v; } })));
  const unsureField = parts.at(-1).lastElementChild;
  unsureField.addEventListener('focusin', () => { if (shown !== 'unsure') { shown = 'unsure'; renderPv(); } });

  form.replaceChildren(...parts);
  updateCounts();
  if (keep) {
    const again = $(keep.id);
    if (again) { again.focus({ preventScroll: true }); try { if (keep.start !== null && keep.start !== undefined) again.setSelectionRange(keep.start, keep.end); } catch { /* 고르는 칸에는 글자 자리가 없다 */ } }
  }
}

/** 칸마다 글자 수를 적고, 넘친 칸에는 그 칸 아래에 문장으로 알린다. */
function updateCounts() {
  for (const f of fields(draft)) {
    const count = $(`c-${f.id}`); const err = $(`e-${f.id}`); const input = $(`f-${f.id}`);
    if (!count || !err || !input) continue;
    count.textContent = `${f.len} / ${f.max}`;
    count.classList.toggle('is-over', f.over);
    err.textContent = f.over ? overText(f) : '';
    err.hidden = !f.over;
    if (f.over) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  }
}

// ---------------------------------------------------------------- 조립 중인 기계(미리보기)
const picks = h('div', { class: 'pv-picks' }); // 미리 볼 답 고르기(기계 위)
const tools = h('div', { class: 'pv-tools' }); // 시험해 보기(기계 아래)
let tryGen = 0;

function renderPv() {
  const info = renderPreview($('pv'), draft, shown);
  shown = info.shown;
  const has = Boolean(draft.model) && draft.items.length > 0;
  $('pv-lead').textContent = has ? '쓰는 대로 바뀌는 모형입니다. 모델은 돌지 않습니다.' : '모델을 넣으면 부품이 하나씩 끼워집니다.';
  if (!has) { tools.replaceChildren(); picks.replaceChildren(); return; }
  const focused = picks.contains(document.activeElement) ? document.activeElement.value : null;
  const chip = (value, text) => {
    const radio = h('input', { type: 'radio', name: 'pv-shown', value: String(value) });
    radio.checked = shown === value;
    radio.addEventListener('change', () => { if (radio.checked) { shown = value; renderPv(); } });
    return h('label', { class: 'chip' }, radio, h('span', { text }));
  };
  const tryLink = h('a', { class: 'btn', id: 'pv-try', target: '_blank', rel: 'noopener', text: draft.model === 'sample' ? '예시 모델로 시험해 보기' : '내 모델로 시험해 보기' });
  const tryNote = h('p', { class: 'hint', id: 'pv-try-note' });
  picks.replaceChildren(
    h('fieldset', { class: 'pv-pick' }, h('legend', { text: '미리 볼 답' }),
      h('div', { class: 'chips' }, info.pickable.map((i) => chip(i, info.names[i])), chip('unsure', '모르겠어요'))));
  tools.replaceChildren(h('div', { class: 'pv-try' }, tryLink, tryNote));
  if (focused !== null) picks.querySelector(`input[value="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  const spec = buildSpec(draft);
  if (!spec) {
    tryLink.setAttribute('aria-disabled', 'true');
    tryNote.textContent = '글자 수를 넘긴 칸을 줄이면 시험해 볼 수 있습니다.';
    return;
  }
  tryNote.textContent = '새 창에서 실제 기계가 열립니다. 카메라나 마이크는 거기서 켭니다.';
  const mine = ++tryGen;
  tryLink.href = 'run.html'; // 주소가 만들어지기 전에도 키보드로 갈 수 있게 자리를 잡아 둔다(바로 아래에서 바뀐다)
  encodeSpec(spec).then((packed) => { if (mine === tryGen && tryLink.isConnected) tryLink.href = `run.html#s=${packed}`; }).catch(() => {});
}

// ---------------------------------------------------------------- ④ 링크 받기
let outGen = 0;
async function renderOut() {
  const mine = ++outGen;
  const spec = buildSpec(draft);
  if (!spec) return;
  // 새 링크가 나오기 전의 짧은 틈에 앞의 링크를 복사하거나 내려받지 않게 먼저 비운다
  outLink = ''; outMatrix = null;
  $('out-link').value = '';
  const packed = await encodeSpec(spec);
  if (mine !== outGen) return;
  outLink = new URL(`run.html#s=${packed}`, location.href).href;
  $('out-link').value = outLink;
  $('out-len').textContent = `${outLink.length.toLocaleString('ko-KR')}자`;
  $('out-open').href = outLink;
  $('out-status').textContent = '';
  const canvas = $('qr');
  outMatrix = qrMatrix(outLink);
  if (!outMatrix) {
    canvas.hidden = true; canvas.width = canvas.height = 0;
    $('qr-save').hidden = true;
    $('qr-note').textContent = `링크가 ${outLink.length.toLocaleString('ko-KR')}자라서 QR 에 담지 못했습니다. QR 에는 ${QR_MAX.toLocaleString('ko-KR')}자까지 들어갑니다. 다시 고치기를 눌러 답의 설명을 줄이면 QR 이 나옵니다. 링크는 지금 그대로 쓸 수 있습니다.`;
    return;
  }
  canvas.hidden = false;
  $('qr-save').hidden = false;
  drawQr(canvas, outMatrix, { scale: qrScale(outMatrix, 720, 3) });
  $('qr-note').textContent = outLink.length > QR_DENSE
    ? '휴대폰이나 태블릿의 카메라로 찍으면 서비스가 열립니다. 링크가 길어서 QR 칸이 촘촘합니다. 잘 안 읽히면 화면을 크게 띄우거나, 다시 고치기를 눌러 답의 설명을 줄여 주세요.'
    : '휴대폰이나 태블릿의 카메라로 찍으면 서비스가 열립니다. 내려받은 그림을 학습지나 발표 자료에 붙여도 됩니다.';
}

async function copyLink() {
  const status = $('out-status');
  if (!outLink) return;
  let ok = false;
  try { await navigator.clipboard.writeText(outLink); ok = true; } catch {
    try { const box = $('out-link'); box.focus(); box.select(); ok = document.execCommand('copy'); } catch { ok = false; }
  }
  status.textContent = ok ? '링크를 복사했습니다. 붙여 넣어 나눠 주세요.' : '복사하지 못했습니다. 위의 링크 칸을 눌러 모두 고른 뒤 직접 복사해 주세요.';
}

function saveQr() {
  if (!outMatrix) return;
  const big = document.createElement('canvas');
  drawQr(big, outMatrix, { scale: qrScale(outMatrix, 1200, 4) });
  big.toBlob((blob) => {
    if (!blob) { $('out-status').textContent = 'QR 그림을 만들지 못했습니다. 화면의 QR 을 길게 누르거나 오른쪽 단추로 눌러 저장해 주세요.'; return; }
    const url = URL.createObjectURL(blob);
    const name = titleOf(draft).replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').trim().slice(0, 40) || '쓸모 조립소';
    const a = h('a', { href: url, download: `${name} QR.png`, hidden: true });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    $('out-status').textContent = 'QR 그림을 내려받았습니다.';
  }, 'image/png');
}

// ---------------------------------------------------------------- 처음부터 다시
function askReset() {
  const actions = $('keep-actions');
  const back = () => { actions.replaceChildren(resetBtn); resetBtn.focus(); };
  const yes = h('button', { type: 'button', class: 'btn btn-small btn-main', id: 'reset-yes', text: '모두 지우기', onclick: () => {
    draft = emptyDraft(); shown = 0; outLink = ''; outMatrix = null;
    try { localStorage.removeItem(DRAFT_KEY); } catch { /* 저장이 막힌 기기 */ }
    actions.replaceChildren(resetBtn);
    $('model-link').value = '';
    sayModel('');
    renderAll();
    showStep();
    $('step-1-title').focus({ preventScroll: true });
    window.scrollTo(0, 0);
  } });
  const no = h('button', { type: 'button', class: 'btn btn-small', id: 'reset-no', text: '그만두기', onclick: back });
  actions.replaceChildren(h('p', { class: 'keep-ask', role: 'alert', text: '쓰던 내용을 이 기기에서 모두 지웁니다. 되돌릴 수 없습니다.' }), no, yes);
  no.focus();
}
const resetBtn = $('reset');

// ---------------------------------------------------------------- 고쳐 쓰기(#s=)와 들머리에서 온 링크(#tm=)
function dropHash() {
  try { history.replaceState(null, '', location.pathname + location.search); } catch { /* 주소를 못 고쳐도 일은 이어 간다 */ }
}

async function refreshModel() {
  // 가져온 설계서에는 모델 종류가 없다. metadata 를 받아 종류를 알아내고 이름표를 지금 모델에 맞춘다. 못 받아도 쓰기는 이어 갈 수 있다.
  const ref = draft.model;
  try {
    const meta = await fetchMetadata(modelBase(ref));
    if (draft.model !== ref) return;
    const guess = await guessFor(meta.kind);
    // 서비스를 만든 뒤에 모델의 답이 바뀌었으면, 지금 모델에 없는 답에 쓴 글을 말없이 버리지 않고 먼저 묻는다.
    await swapModel(meta.labels, () => {
      draft = withModel(draft, { ref, kind: meta.kind, labels: meta.labels }, guess);
      renderAll();
      persist();
    }, {
      title: '이 서비스의 모델이 바뀌었습니다', lead: '지금 모델에는', yes: '지금 모델에 맞추기', no: '쓴 글 그대로 두기',
      onNo: () => { draft.modelKind = meta.kind; renderAll(); persist(); $(`step-${draft.step}-title`).focus(); },
    });
  } catch (e) {
    if (draft.model !== ref) return;
    sayModel(`모델을 다시 확인하지 못했습니다. ${e instanceof ModelError ? e.message : ''} 쓴 내용은 그대로 고칠 수 있습니다.`.replace(/\s+/g, ' '));
  }
}

function adopt(spec) {
  draft = draftFromSpec(spec);
  shown = 0;
  $('model-link').value = draft.link;
  renderAll();
  setStep(3);
  refreshModel();
}

function offerIncoming(spec) {
  const box = $('incoming');
  const close = () => { box.hidden = true; box.replaceChildren(); };
  box.replaceChildren(
    h('p', { class: 'alert-title', text: '고쳐 쓸 서비스를 가져왔습니다' }),
    h('p', { class: 'alert-body', text: `이 기기에 쓰던 내용(${titleOf(draft)})이 있습니다. 가져온 서비스(${spec.title})로 바꾸면 쓰던 내용은 지워집니다.` }),
    h('div', { class: 'alert-actions' },
      h('button', { type: 'button', class: 'btn btn-main', id: 'incoming-take', text: '가져온 서비스로 바꾸기', onclick: () => { close(); adopt(spec); } }),
      h('button', { type: 'button', class: 'btn', id: 'incoming-keep', text: '쓰던 내용 이어 쓰기', onclick: () => { close(); $(`step-${draft.step}-title`).focus(); } })));
  box.hidden = false;
  box.querySelector('#incoming-keep').focus();
}

function sayIncomingBroken(err) {
  const box = $('incoming');
  box.replaceChildren(
    h('p', { class: 'alert-title', text: '가져온 서비스를 읽지 못했습니다' }),
    h('p', { class: 'alert-body', text: `${err instanceof SpecError ? err.message : new SpecError('broken').message} 아래에서 새로 조립할 수는 있습니다.` }));
  box.hidden = false;
}

// ---------------------------------------------------------------- 묶음
function changed() {
  const status = $('content-status');
  if (!status.hidden && problems(draft).length === 0) { status.hidden = true; status.textContent = ''; }
  updateCounts();
  renderRail();
  renderPv();
  persist();
}

function renderAll() {
  renderFound();
  renderKinds();
  renderContent();
  renderPv();
  renderRail();
}

async function start() {
  const stored = readStored();
  if (stored) draft = stored;
  $('pv').before(picks);
  $('pv').after(tools);
  $('model-link').value = draft.link;
  renderAll();
  showStep();
  if (draft.step === 4) renderOut();
  persistNow();

  const hash = location.hash;
  const packed = readHash(hash);
  const tm = /(?:^#|&)tm=([A-Za-z0-9_-]{6,20})(?:&|$)/.exec(hash);
  if (packed !== null) {
    dropHash();
    try {
      const spec = await decodeSpec(packed);
      if (stored && hasWork(stored)) offerIncoming(spec); else adopt(spec);
    } catch (e) { sayIncomingBroken(e); }
  } else if (tm) {
    dropHash();
    const was = draft.step;
    if (draft.step !== 1) { draft.step = 1; showStep(); }
    $('model-link').value = `${TM_MODELS}${tm[1]}/`;
    const ok = await checkModel($('model-link').value);
    // 모델 바꾸기를 그만뒀으면 있던 단계로 돌아간다
    if (!ok && swapRefused && draft.step !== was) { draft.step = was; showStep(); persist(); }
  }
}

// 고른 틀·색·미리 볼 답과 키보드 초점의 표시: 라디오를 감싼 label 에 클래스를 붙인다(CSS 의 :has() 에 기대지 않는다).
const PICK = 'label.kind, label.swatch, label.chip';
function markPicks() {
  for (const label of document.querySelectorAll(PICK)) label.classList.toggle('is-on', Boolean(label.querySelector('input')?.checked));
}
document.addEventListener('change', (ev) => { if (ev.target instanceof HTMLInputElement && ev.target.type === 'radio') markPicks(); });
document.addEventListener('focusin', (ev) => {
  const label = ev.target instanceof HTMLInputElement && ev.target.type === 'radio' ? ev.target.closest(PICK) : null;
  let seen = true;
  try { seen = ev.target.matches(':focus-visible'); } catch { /* :focus-visible 을 모르는 브라우저에서는 늘 보인다 */ }
  if (label && seen) label.classList.add('is-focus');
});
document.addEventListener('focusout', (ev) => { if (ev.target instanceof Element) ev.target.closest(PICK)?.classList.remove('is-focus'); });
new MutationObserver(markPicks).observe(document.querySelector('main'), { childList: true, subtree: true }); // 칸을 새로 그릴 때마다 다시 붙인다

$('model-form').addEventListener('submit', (ev) => { ev.preventDefault(); checkModel($('model-link').value); });
$('model-link').addEventListener('input', () => { if (!$('model-status').hidden) sayModel(''); });
$('model-sample').addEventListener('click', useSample);
$('out-copy').addEventListener('click', copyLink);
$('qr-save').addEventListener('click', saveQr);
$('out-link').addEventListener('focus', () => $('out-link').select());
resetBtn.addEventListener('click', askReset);
document.addEventListener('click', (ev) => {
  const go = ev.target instanceof Element ? ev.target.closest('[data-go], .rail-step') : null;
  if (!go || go.disabled) return;
  setStep(Number(go.dataset.go ?? go.dataset.step));
});
window.addEventListener('pagehide', persistNow);
// 같은 화면에서 주소 뒤만 바뀌면(다른 서비스의 '고쳐서 만들기'를 붙여 넣음) 처음부터 다시 읽는다.
window.addEventListener('hashchange', () => { if (readHash(location.hash) !== null || /[#&]tm=/.test(location.hash)) location.reload(); });

start();
