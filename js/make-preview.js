// 조립 화면의 '조립 중인 기계': 실행기와 같은 부품을 같은 모양으로 작게 세운 정지 모형(DESIGN.md '조립 화면').
// 모델을 돌리지 않는다. 쓰던 내용(js/make-state.js 의 draft)과 '미리 볼 답' 하나를 받아 그 답이 나왔을 때의 모습을 그린다.
// 아래 부품은 실행기와 같은 코드로 세운다: 찾기 미션과 안내원은 js/frames.js, 도감은 같은 CSS(답 쪽지와 도감 칸)를 쓴다.
// 아직 끼우지 않은 부품은 점선 빈자리로 둔다. 글은 모두 textContent 로만 넣는다.

import { h } from './dom.js';
import { cleanText } from './spec.js';
import { createFrame } from './frames.js';
import { MODEL_KIND_NAMES, titleOf } from './make-state.js';

const SAMPLE_CONF = 0.97; // 답이 나온 모습의 확신(그림용 값)

/** 쓰던 내용을 실행기가 받는 설계서와 같은 모양으로(검증 없이, 미리보기용). 빈 이름은 이름표로 채운다. */
function viewSpec(draft) {
  return {
    kind: draft.kind,
    min: draft.min / 100,
    unsure: cleanText(draft.unsure, true),
    goal: cleanText(draft.goal),
    items: draft.items.map((it, i) => ({
      label: it.label, name: cleanText(it.name) || it.label || `답 ${i + 1}`, text: cleanText(it.text, true), color: it.color,
      hint: draft.kind === 'mission' ? cleanText(it.hint) : '', do: draft.kind === 'guide' ? cleanText(it.do) : '',
    })),
  };
}

const missing = (name, text) => h('div', { class: 'pv-missing' }, h('p', { class: 'pv-missing-name', text: name }), h('p', { text }));

function gauge(spec, shown, quiet) {
  const minPct = Math.round(spec.min * 100);
  const it = typeof shown === 'number' ? spec.items[shown] : null;
  const conf = it ? Math.max(SAMPLE_CONF, spec.min) : Math.max(0.2, spec.min - 0.25);
  const top = it ?? spec.items.find((_, i) => i !== quiet) ?? spec.items[0];
  const el = h('div', { class: 'gauge pv-gauge', 'data-over': it ? 'true' : 'false', 'data-color': it ? it.color : null, 'aria-hidden': 'true' },
    h('div', { class: 'gauge-head' }, h('p', { class: 'part-title', text: '확신 눈금' }),
      h('p', { class: 'gauge-read' }, h('span', { class: 'gauge-name', text: top?.name ?? '' }), h('span', { class: 'gauge-pct', text: `${Math.round(conf * 100)}%` }))),
    h('div', { class: 'gauge-rule' },
      h('div', { class: 'gauge-marks' }, h('div', { class: `gauge-mark${minPct > 82 ? ' is-end' : ''}` }, h('span', { class: 'gauge-mark-label', text: `기준선 ${minPct}%` }), h('span', { class: 'gauge-mark-tri' }))),
      h('div', { class: 'gauge-track' }, h('div', { class: 'gauge-hatch' }), h('div', { class: 'gauge-fill pv-fill' }), h('span', { class: 'gauge-line' }))));
  el.querySelector('.pv-fill').style.width = `${Math.round(conf * 100)}%`;
  return el;
}

/** 도감의 아래 부품(답 쪽지와 도감 칸). 실행기(js/machine.js)가 그리는 것과 같은 구조, 같은 CSS 다. */
function dogamParts(spec, shown, quiet) {
  const it = typeof shown === 'number' ? spec.items[shown] : null;
  const minPct = Math.round(spec.min * 100);
  const slip = it
    ? h('div', { class: 'slip', 'data-kind': 'answer', 'data-color': it.color },
      h('div', { class: 'slip-head' }, h('p', { class: 'slip-name', text: it.name })),
      h('p', { class: `slip-text${it.text ? '' : ' is-empty'}`, text: it.text || '만든 사람이 아직 설명을 쓰지 않았습니다.' }))
    : h('div', { class: 'slip', 'data-kind': 'unsure' },
      h('div', { class: 'slip-head' }, h('p', { class: 'slip-name', text: '모르겠어요' })),
      h('p', { class: 'slip-text', text: spec.unsure || `확신이 기준선 ${minPct}%에 못 미쳤습니다. 배운 것 가운데 하나를 창 가운데에 크게 비춰 주세요.` }));
  const list = spec.items.filter((_, i) => i !== quiet);
  return [
    h('section', { class: 'out-slip' }, h('p', { class: 'part-title', text: '답 쪽지' }), h('div', { class: 'slot' }, slip)),
    h('section', { class: 'dogam' }, h('div', { class: 'dogam-head' }, h('p', { class: 'part-title', text: '도감 칸' }), h('p', { class: 'dogam-count', text: `찾은 것 ${it ? 1 : 0} / ${list.length}` })),
      h('ul', { class: 'cells' }, list.map((x) => h('li', { class: 'cell', 'data-color': x.color, 'data-found': x === it ? 'true' : 'false' },
        h('span', { class: 'cell-name', text: x.name }), h('span', { class: 'cell-state', text: x === it ? '찾음' : '아직 못 찾음' }))))),
  ];
}

/**
 * root 안에 조립 중인 기계를 다시 그린다.
 * shown: 미리 볼 답의 자리(숫자) 또는 'unsure'. 돌려주는 것: 실제로 보여 준 답(없는 자리를 가리키면 첫 답으로 바꾼다).
 */
export function renderPreview(root, draft, shown) {
  const spec = viewSpec(draft);
  const quiet = typeof draft.quiet === 'string' && draft.quiet !== '' ? spec.items.findIndex((it) => it.label === draft.quiet) : -1;
  const pickable = spec.items.map((_, i) => i).filter((i) => i !== quiet);
  const has = Boolean(draft.model) && spec.items.length > 0;
  if (has && shown !== 'unsure' && !pickable.includes(shown)) shown = pickable[0] ?? 'unsure';
  const by = cleanText(draft.by);

  let lower;
  if (!has) {
    lower = [missing('틀', '모델을 넣은 다음에 고릅니다.')];
  } else if (spec.kind === 'dogam') {
    lower = dogamParts(spec, shown, quiet);
  } else {
    const frame = createFrame(spec, { H: () => 'p' });
    const ctx = { state: 'watching', sound: draft.modelKind === 'audio', pose: draft.modelKind === 'pose', minPct: Math.round(spec.min * 100), still: true };
    frame.setItems(spec.items, quiet);
    frame.render(shown === 'unsure' ? { kind: 'unsure', index: -1 } : { kind: 'answer', index: shown }, ctx);
    lower = frame.parts;
    for (const part of lower) { part.removeAttribute('aria-live'); part.querySelectorAll('[aria-live]').forEach((x) => x.removeAttribute('aria-live')); part.querySelectorAll('button').forEach((b) => b.remove()); }
  }

  const eye = has
    ? h('div', { class: 'pv-eye' },
      h('div', { class: 'pv-window', 'aria-hidden': 'true' }, h('span', { class: 'pv-window-name', text: '창' })),
      h('div', { class: 'pv-eye-side' },
        h('p', { class: 'pv-model', text: `${MODEL_KIND_NAMES[draft.modelKind] ?? '모델'} · 답 ${pickable.length}가지` }),
        gauge(spec, shown, quiet)))
    : h('div', { class: 'pv-eye' }, missing('창과 확신 눈금', '모델을 넣으면 생깁니다.'));

  const machine = h('div', { class: 'machine pv', 'data-pv-kind': spec.kind },
    h('div', { class: 'plate' },
      h('p', { class: 'plate-title', text: titleOf(draft) }),
      by ? h('p', { class: 'plate-by' }, h('span', { class: 'plate-by-key', text: '만든 사람' }), h('span', { class: 'plate-by-name', text: by })) : null),
    h('div', { class: 'pv-body' }, eye, h('div', { class: 'pv-out' }, lower)));
  machine.style.setProperty('--min', `${Math.round(spec.min * 100)}%`);
  root.replaceChildren(machine);
  return { shown, pickable, names: spec.items.map((it) => it.name) };
}
