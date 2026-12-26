// 조립 화면(make.html): ① 모델 넣기 → ② 틀 고르기 → ③ 내용 쓰기 → ④ 시험하기 → ⑤ 링크 받기.
// 시험하기에서 세 번 넘게(그 가운데 한 번은 배우지 않은 것으로) 시험하고 적어야 링크와 QR 이 나온다(js/trial.js 의 gate).
// 쓰던 내용은 이 기기의 localStorage 에만 둔다. 밖으로 나가는 요청은 모델의 metadata.json 을 받는 것 하나뿐이다(js/model.js).
// 상태와 설계서 변환은 js/make-state.js(순수), 미리보기는 js/make-preview.js, QR 은 js/qr.js, 시험하기는 js/make-test.js,
// 설명서와 지시문의 글은 js/handout.js(순수), 그 그림은 js/card-view.js 가 맡는다.
// 주소 뒤에 붙는 것: #s=<설계서> 는 고쳐 쓰려고 가져온 서비스, #tm=<모델 ID> 는 들머리에서 넣은 링크.
// 받은 설계서도, 보관해 둔 내용도 믿을 수 없는 입력이다(decodeSpec, loadDraft 가 다시 살핀다). 글은 모두 textContent 와 value 로만 넣는다.

import { h } from './dom.js';
import { COLORS, KINDS, KIND_NAMES, LIMITS, SpecError, cleanLabel, decodeSpec, readHash } from './spec.js';
import { ModelError, fetchMetadata, modelBase, tmBase } from './model.js';
import { COLOR_NAMES, DRAFT_KEY, EXAMPLE_FILL, KIND_LINES, LAST_STEP, MODEL_KIND_NAMES, buildSpec, draftFromSpec, emptyDraft, fields, hasWork, loadDraft, maxStep, overText, problems, saveDraft, titleOf, lostByModel, withModel } from './make-state.js';
import { renderPreview } from './make-preview.js';
import { QR_DENSE, QR_MAX, drawQr, qrMatrix, qrScale } from './qr.js';
import { gate } from './trial.js';
import { draftLink, packLink, promptText, sheetData } from './handout.js';
import { fitSheet, renderSheet } from './card-view.js';
import { createTester } from './make-test.js';

const $ = (id) => document.getElementById(id);
const TM_MODELS = 'https://teachablemachine.withgoogle.com/models/';

let draft = emptyDraft();
let shown = 0; // 미리 볼 답
let outLink = '';
let outMatrix = null;
let busy = false;
let storageOk = true;
// ④ 시험하기. 기록이나 기준선이 바뀌면 보관하고, 기준선은 ③의 칸과 미리보기에도 옮긴다.
const tester = createTester({
  draft: () => draft,
  saved: () => { renderContent(); renderPv(); renderRail(); persist(); },
  marks: () => markPicks(),
});

// ---------------------------------------------------------------- 보관(이 기기에만)
function readStored() {
  try { const raw = localStorage.getItem(DRAFT_KEY); return raw ? loadDraft(raw) : null; } catch { storageOk = false; return null; }
}
let saveTimer = 0;
function persistNow() {
  clearTimeout(saveTimer);
  try { localStorage.setItem(DRAFT_KEY, saveDraft(draft)); storageOk = true; } catch { storageOk = false; }
  if ($('test-away').open) renderAway();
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
  const locked = gate(draft.tests, draft.modelKind);
  for (const btn of $('rail').querySelectorAll('.rail-step')) {
    const n = Number(btn.dataset.step);
    const state = n === draft.step ? 'now' : n < draft.step ? 'done' : (draft.model ? 'open' : 'todo');
    btn.parentElement.dataset.state = state;
    btn.disabled = state === 'todo';
    btn.querySelector('.rail-state').textContent = state === 'now' ? '지금 단계' : state === 'done' ? '끝냄' : n > max ? '아직' : n === LAST_STEP && !locked.ok ? '시험 먼저' : '';
    if (state === 'now') btn.setAttribute('aria-current', 'step'); else btn.removeAttribute('aria-current');
  }
}

function showStep() {
  for (let n = 1; n <= LAST_STEP; n++) $(`step-${n}`).hidden = n !== draft.step;
  // 시험하기에서는 정지 모형 대신 실제 기계가 선다. 그 단계에 있을 때만 세우고, 떠나면 카메라와 마이크까지 놓는다.
  const testing = draft.step === 4;
  document.querySelector('.bench').classList.toggle('is-test', testing);
  document.querySelector('.preview').hidden = testing;
  if (testing) tester.enter(); else tester.leave();
  document.body.classList.toggle('has-sheet', false);
  renderRail();
}

/** n 단계로 간다. 아직 갈 수 없으면 왜 못 가는지 그 자리에서 알리고 고칠 칸으로 초점을 옮긴다. */
function setStep(n, { focus = true } = {}) {
  n = Math.min(LAST_STEP, Math.max(1, n));
  if (n > 1 && (!draft.model || draft.items.length === 0)) {
    draft.step = 1; showStep();
    sayModel('먼저 모델을 넣어 주세요. 공유 링크를 붙여 넣고 모델 확인하기를 누르거나, 예시 모델로 해 보기를 눌러 주세요.');
    $('model-link').focus();
    return;
  }
  const bad = problems(draft);
  if (n >= 4 && bad.length) {
    draft.step = 3; showStep();
    updateCounts();
    const status = $('content-status');
    status.textContent = `글자 수를 넘긴 칸이 ${bad.length}개 있습니다. 줄인 뒤에 다음: 시험하기를 다시 눌러 주세요.`;
    status.hidden = false;
    $(`f-${bad[0].id}`)?.focus();
    persist();
    return;
  }
  draft.step = n;
  showStep();
  if (n === LAST_STEP) renderOut();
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
      draft = putModel(draft, { ref: `tm:${found.id}`, kind: meta.kind, labels: meta.labels, link: pasted.trim() }, guess);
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

/** 모델을 끼운다. 모델이 달라져서 시험 기록이 비워졌으면 그 사실을 알린다(1단계와 시험하기 단계에 한 줄씩). */
function putModel(d, model, guess) {
  const had = d.tests.length;
  const next = withModel(d, model, guess);
  const text = had > 0 && next.tests.length === 0 ? `모델이 바뀌어서 시험 기록 ${had}개를 비웠습니다. 새 모델로 다시 시험해 주세요.` : '';
  sayCleared(text); // 비우지 않았으면 앞의 알림도 거둔다
  return next;
}
function sayCleared(text) {
  $('model-note').textContent = text;
  $('model-note').hidden = !text;
  tester.note(text);
}

// 예시 모델로 해 보기: 사과와 오렌지 모델을 끼우고, 빈 칸에는 예시 글을 채워 둔다(세 틀 어느 것을 골라도 바로 시험까지 갈 수 있게).
// 채워 주는 글은 js/make-state.js 의 EXAMPLE_FILL 에 있다. 그 글 그대로인 칸은 직접 쓴 것으로 세지 않는다.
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
    draft = putModel(draft, { ref: 'sample', kind: meta.kind, labels: meta.labels, link: '' });
    for (const it of draft.items) {
      const ex = EXAMPLE_FILL.items[it.label];
      if (!ex) continue;
      if (!it.text.trim()) it.text = ex.text;
      if (!it.hint.trim()) it.hint = ex.hint;
      if (!it.do.trim()) it.do = ex.do;
      it.color = ex.color ?? it.color;
    }
    if (!draft.title.trim()) draft.title = exampleTitle(draft.kind);
    if (!draft.unsure.trim()) draft.unsure = EXAMPLE_FILL.unsure;
    if (!draft.goal.trim()) draft.goal = EXAMPLE_FILL.goal;
    $('model-link').value = '';
    renderAll();
    setStep(2);
  }
}

/** 사라질 답의 이름을 읽기 좋게: 'ㄱ', 'ㄴ', 'ㄷ' 외 2개 */
const NAME_SHOWN = 20; // 묻는 상자에서 답 이름 하나를 보여 주는 길이. 넘으면 줄임표를 붙인다.
const shortName = (n) => (Array.from(n).length > NAME_SHOWN ? `${Array.from(n).slice(0, NAME_SHOWN).join('')}…` : n);
const nameList = (names) => `${names.slice(0, 4).map((n) => `'${shortName(n)}'`).join(', ')}${names.length > 4 ? ` 외 ${names.length - 4}개` : ''}`;
function closeIncoming() {
  const box = $('incoming');
  box.hidden = true;
  box.replaceChildren();
}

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
    const close = closeIncoming;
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
      // 지금 모델에는 있지만 쓴 내용의 답에는 없는 이름표(모델이 바뀐 서비스를 가져와 쓴 글을 그대로 둔 경우)
      (() => { if (!draft.quiet || draft.items.some((it) => it.label === draft.quiet)) return null; const o = h('option', { value: `l:${draft.quiet}`, text: `${draft.quiet}(지금 모델의 답)` }); o.selected = true; return o; })(),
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
  // 시험은 이 화면의 ④ 시험하기에서 한다. 시험 전에는 실행기 링크를 내주지 않는다(시험 없이 나눠 주는 길이 되지 않게).
  const tryLink = h('button', { type: 'button', class: 'btn', id: 'pv-try', text: draft.model === 'sample' ? '예시 모델로 시험해 보기' : '내 모델로 시험해 보기' });
  const tryNote = h('p', { class: 'hint', id: 'pv-try-note' });
  picks.replaceChildren(
    h('fieldset', { class: 'pv-pick' }, h('legend', { text: '미리 볼 답' }),
      h('div', { class: 'chips' }, info.pickable.map((i) => chip(i, info.names[i])), chip('unsure', '모르겠어요'))));
  tools.replaceChildren(h('div', { class: 'pv-try' }, tryLink, tryNote));
  if (focused !== null) picks.querySelector(`input[value="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  if (problems(draft).length) {
    tryLink.setAttribute('aria-disabled', 'true');
    tryNote.textContent = '글자 수를 넘긴 칸을 줄이면 시험해 볼 수 있습니다.';
    return;
  }
  tryLink.dataset.go = '4';
  tryNote.textContent = '4단계 시험하기로 갑니다. 거기서 실제 모델이 돕니다. 카메라나 마이크는 거기서 켭니다.';
}

// ---------------------------------------------------------------- ⑤ 링크 받기
let outGen = 0;

/** 시험을 마치지 않았으면 무엇이 모자란지만 적고 링크와 QR 은 내지 않는다. */
function renderLocked() {
  const g = gate(draft.tests, draft.modelKind);
  $('out-locked').hidden = g.ok;
  $('out-ready').hidden = !g.ok;
  if (!g.ok) $('out-missing').replaceChildren(...g.missing.map((x) => h('li', { text: x })));
  document.body.classList.toggle('has-sheet', g.ok && draft.step === LAST_STEP);
  return g.ok;
}

const CARD_NOTES = {
  off: () => '설명서는 링크에 싣지 않았습니다. 인쇄한 종이에만 나옵니다.',
  none: () => '설명서에 실을 것이 없습니다.',
  full: (p) => `서비스 화면에서 '이 기계의 설명서'를 누르면 믿으면 안 되는 때와 시험 기록 ${p.tests}개가 보입니다.${p.total > p.tests ? ` 기록은 최근 ${p.tests}개까지 싣습니다(모두 ${p.total}개).` : ''} 링크를 가진 사람은 누구나 볼 수 있습니다.`,
  cut: (p) => `링크가 QR 에 들어가게 하려고 시험 기록은 최근 ${p.tests}개만 실었습니다(모두 ${p.total}개). 인쇄한 설명서에는 줄이지 않고 나옵니다.`,
  dropped: () => '링크가 길어서 설명서는 링크에 싣지 못했습니다. 답의 설명을 줄이면 실립니다. 인쇄한 설명서에는 그대로 나옵니다.',
};

async function renderOut() {
  const mine = ++outGen;
  // 새 링크가 나오기 전의 짧은 틈에 앞의 링크를 복사하거나 내려받지 않게 먼저 비운다
  outLink = ''; outMatrix = null;
  $('out-link').value = '';
  const open = renderLocked();
  if (!open) { const c = $('qr'); c.hidden = true; c.width = c.height = 0; $('sheet').replaceChildren(); return; }
  if ($('f-trust').value !== draft.trust) $('f-trust').value = draft.trust;
  $('c-trust').textContent = `${Array.from(draft.trust).length} / ${LIMITS.trust}`;
  $('f-share').checked = draft.share;
  const pack = await packLink(draft, location.href, QR_MAX);
  if (mine !== outGen || !pack) return;
  outLink = pack.link;
  $('out-link').value = outLink;
  $('out-len').textContent = `${outLink.length.toLocaleString('ko-KR')}자`;
  $('out-open').href = outLink;
  $('out-status').textContent = '';
  $('card-note').textContent = CARD_NOTES[pack.card](pack);
  const g = draft.tests;
  $('manual-sum').textContent = `시험 기록 ${g.length}개: 맞았다 ${g.filter((t) => t.result === 'right').length}번, 틀렸다 ${g.filter((t) => t.result === 'wrong').length}번, 모르겠다고 했다 ${g.filter((t) => t.result === 'unsure').length}번.`;
  const text = promptText(draft);
  $('grow-text').value = text;
  $('grow-len').textContent = `${text.length.toLocaleString('ko-KR')}자`;
  $('grow-status').textContent = '';
  const canvas = $('qr');
  outMatrix = qrMatrix(outLink);
  drawSheet();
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

/** 인쇄용 한 장을 지금 내용으로 다시 그린다. 화면에서는 보이지 않고 인쇄할 때만 나온다(css/card.css). QR 은 종이에서 잘 읽히게 검정과 흰색으로 그린다. */
function drawSheet() {
  let qr = null;
  if (outMatrix) {
    qr = h('canvas', { class: 'sheet-qr-canvas', role: 'img', 'aria-label': '서비스 링크가 담긴 QR 코드' });
    drawQr(qr, outMatrix, { scale: qrScale(outMatrix, 720, 3), ink: '#000000', paper: '#FFFFFF' });
  }
  renderSheet($('sheet'), sheetData(draft, outLink, Boolean(outMatrix)), qr);
  // 칸이 많은 QR 은 더 크게 찍는다(45mm 에 칸이 150개를 넘으면 칸 하나가 0.3mm 아래로 내려간다)
  if (qr && outMatrix.size + 8 > 150) { qr.parentElement.dataset.big = 'true'; fitSheet($('sheet')); }
}

function printSheet() {
  if (!outLink) return;
  drawSheet();
  window.print();
}

async function copyText(text, box, status, okText) {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch {
    try { box.focus(); box.select(); ok = document.execCommand('copy'); } catch { ok = false; }
  }
  status.textContent = ok ? okText : '복사하지 못했습니다. 위의 칸을 눌러 모두 고른 뒤 직접 복사해 주세요.';
}

// 믿으면 안 되는 때를 쓰거나 싣기를 바꾸면 링크와 설명서, 지시문을 다시 만든다(쓰는 동안에는 잠깐 모았다가).
let outTimer = 0;
function outChanged() {
  persist();
  clearTimeout(outTimer);
  outTimer = setTimeout(async () => {
    if (draft.step !== LAST_STEP) return; // 그사이 다른 단계로 갔다. 돌아올 때 새로 만든다.
    const active = document.activeElement;
    await renderOut();
    // 다시 그리느라 초점을 잃었을 때만 돌려준다. 그사이 다른 칸으로 옮겨 갔으면 쓰던 글이 앞 칸에 들어가지 않게 그대로 둔다.
    if (active?.isConnected && (!document.activeElement || document.activeElement === document.body)) active.focus({ preventScroll: true });
  }, 250);
}

// 초안 링크(다른 기기에서 이어 하기): 조립 화면으로만 열린다. 시험 기록은 싣지 않는다.
// 펴 둔 동안에는 쓴 것이 바뀔 때마다 새로 만든다(persistNow 가 부른다). 늦게 끝난 옛 것은 버린다.
let awaySeq = 0;
async function renderAway() {
  const seq = ++awaySeq;
  const link = await draftLink(draft, location.href).catch(() => '');
  if (seq !== awaySeq || $('away-link').value === link) return;
  $('away-link').value = link;
  $('away-status').textContent = '';
}
function clearAway() {
  awaySeq += 1;
  $('test-away').open = false;
  $('away-link').value = '';
  $('away-status').textContent = '';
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
    closeIncoming(); // 묻던 것이 있었으면 그것도 거둔다(지운 내용을 두고 묻는 상자가 남지 않게)
    sayCleared('');
    tester.reset(); // 4단계의 글 칸과 글자 수, 붙잡은 답, 고른 것도 비운다(지운 내용을 두고 쓴 글이 남지 않게)
    $('sheet').replaceChildren();
    $('model-link').value = '';
    clearAway(); // 지운 내용이 든 초안 링크도 거둔다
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
    const asked = lostByModel(draft, meta.labels).length > 0;
    await swapModel(meta.labels, () => {
      draft = putModel(draft, { ref, kind: meta.kind, labels: meta.labels }, guess);
      renderAll();
      persist();
      if (asked) $(`step-${draft.step}-title`).focus(); // 누른 단추가 사라졌으니 초점을 지금 단계의 제목으로
    }, {
      title: '이 서비스의 모델이 바뀌었습니다', lead: '지금 모델에는', yes: '지금 모델에 맞추기', no: '쓴 글 그대로 두기',
      onNo: () => {
        draft.modelKind = meta.kind;
        // 소리 모델: 배경 소음 칸이 실행기가 실제로 할 일과 같은 것을 보여 주게, 지금 모델에서 정해지는 조용한 답을 그대로 적어 둔다.
        // (설계서에 적힌 이름표가 지금 모델에 없으면 실행기는 이름표로 짐작한다. 그 짐작한 답의 이름표, 없으면 빈 글이다.)
        if (meta.kind === 'audio') {
          const clean = meta.labels.map(cleanLabel);
          const at = typeof draft.quiet === 'string' && draft.quiet !== '' && clean.includes(draft.quiet) ? clean.indexOf(draft.quiet) : draft.quiet === '' ? -1 : guess(clean);
          draft.quiet = at >= 0 ? clean[at] : '';
        }
        renderAll(); persist(); $(`step-${draft.step}-title`).focus();
      },
    });
  } catch (e) {
    if (draft.model !== ref) return;
    sayModel(`모델을 다시 확인하지 못했습니다. ${e instanceof ModelError ? e.message : ''} 쓴 내용은 그대로 고칠 수 있습니다.`.replace(/\s+/g, ' '));
  }
}

function adopt(spec) {
  draft = draftFromSpec(spec); // 가져온 서비스의 시험 기록과 설명서는 가져오지 않는다. 시험은 내가 새로 한다.
  shown = 0;
  sayCleared('');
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
  if (draft.step === LAST_STEP) renderOut();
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
    // 모델 바꾸기를 그만뒀으면 있던 단계로 돌아간다(초점도 그 단계의 제목으로. 링크 칸은 이제 안 보인다)
    if (!ok && swapRefused && draft.step !== was) { draft.step = was; showStep(); if (was === LAST_STEP) renderOut(); persist(); $(`step-${was}-title`).focus({ preventScroll: true }); }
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
$('sheet-print').addEventListener('click', printSheet);
$('f-trust').addEventListener('input', () => { draft.trust = $('f-trust').value; $('c-trust').textContent = `${Array.from(draft.trust).length} / ${LIMITS.trust}`; outChanged(); });
$('f-share').addEventListener('change', () => { draft.share = $('f-share').checked; outChanged(); });
$('grow-copy').addEventListener('click', () => { if ($('grow-text').value) copyText($('grow-text').value, $('grow-text'), $('grow-status'), '지시문을 복사했습니다.'); });
$('grow-text').addEventListener('focus', () => $('grow-text').select());
$('test-away').addEventListener('toggle', () => { if ($('test-away').open) renderAway(); });
$('away-copy').addEventListener('click', async () => { if (!$('away-link').value) await renderAway(); if ($('away-link').value) copyText($('away-link').value, $('away-link'), $('away-status'), '초안 링크를 복사했습니다. 다른 기기에서 열어 이어서 하세요.'); });
$('away-link').addEventListener('focus', () => $('away-link').select());
window.addEventListener('beforeprint', () => { if (outLink && draft.step === LAST_STEP) drawSheet(); });
$('qr-save').addEventListener('click', saveQr);
$('out-link').addEventListener('focus', () => $('out-link').select());
resetBtn.addEventListener('click', askReset);
document.addEventListener('click', (ev) => {
  const go = ev.target instanceof Element ? ev.target.closest('[data-go], .rail-step') : null;
  if (!go || go.disabled) return;
  setStep(Number(go.dataset.go ?? go.dataset.step));
});
window.addEventListener('pagehide', persistNow);
// 글꼴이 늦게 오면 글자 너비가 달라진다. 설명서의 높이를 다시 잰다.
document.fonts?.ready.then(() => { if ($('sheet').childElementCount) fitSheet($('sheet')); });
// 같은 화면에서 주소 뒤만 바뀌면(다른 서비스의 '고쳐서 만들기'를 붙여 넣음) 처음부터 다시 읽는다.
window.addEventListener('hashchange', () => { if (readHash(location.hash) !== null || /[#&]tm=/.test(location.hash)) location.reload(); });

start();
