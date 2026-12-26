// 설명서를 화면과 종이에 그린다: 시험 기록 한 줄(조립 화면과 실행기가 같이 쓴다), 실행기의 '이 기계의 설명서', 인쇄용 한 장.
// 글은 모두 textContent 로만 넣는다. 결과는 색이 아니라 글과 모양(잉크 채움, 굵은 테, 빗금)으로 가린다. 흑백으로 찍어도 읽힌다.

import { h } from './dom.js';
import { RESULT_NAMES, gotLine } from './trial.js';

/** 시험 기록 한 줄. row: { no, what, odd, got(답과 확신을 적은 글), result(글), key(right|wrong|unsure) } */
export function testRow(row) {
  return h('li', { class: 'trial', 'data-result': row.key },
    h('span', { class: 'trial-no', text: `${row.no}` }),
    h('span', { class: 'trial-words' },
      h('span', { class: 'trial-what', text: row.what || '(적지 않음)' }),
      h('span', { class: 'trial-odd', text: row.odd ? '배우지 않은 것' : '배운 것' }),
      h('span', { class: 'trial-got', text: `기계의 답: ${row.got}` })),
    h('span', { class: 'trial-result', text: row.result }));
}

/** 기록들을 줄로 바꾼다. names: 답의 화면 이름들. first: 첫 줄의 번호. */
export function testRows(tests, names, first = 1) {
  return tests.map((t, i) => testRow({ no: first + i, what: t.what, odd: Boolean(t.odd), got: gotLine(t, names), result: RESULT_NAMES[t.result], key: t.result }));
}

/** 실행기에 놓는 '이 기계의 설명서'(접어 둔다). 설계서에 card 가 없으면 null. H: 안쪽 제목의 태그. */
export function cardDetails(spec, H = 'h2') {
  const card = spec.card;
  if (!card) return null;
  const names = spec.items.map((it) => it.name);
  return h('details', { class: 'fold card' },
    h('summary', {}, h('span', { text: '이 기계의 설명서' })),
    h('div', { class: 'fold-body' },
      h('p', { text: '만든 사람이 직접 시험해 보고 적은 것입니다. 이 기계는 틀릴 수 있습니다.' }),
      card.trust ? h(H, { class: 'card-title', text: '이 기계를 믿으면 안 되는 때' }) : null,
      card.trust ? h('p', { class: 'card-trust', text: card.trust }) : null,
      card.tests.length ? h(H, { class: 'card-title', text: `만든 사람의 시험 기록 ${card.tests.length}개` }) : null,
      card.tests.length ? h('ol', { class: 'test-list' }, testRows(card.tests, names)) : null));
}

const count = (title, n) => h('p', { class: 'sheet-block', text: `${title} ${n}번` });
const two = (text) => h('span', { class: 'sheet-clip', text }); // 표의 칸은 두 줄까지만

/** 한 장에 쓸 수 있는 높이(A4 297mm 에서 위아래 여백 12mm 씩) 가운데 큰 글자로 써도 되는 높이. 넘으면 작은 글자로 쓴다. */
const ROOMY_MM = 258;
const PX_PER_MM = 96 / 25.4;

/**
 * 큰 글자로 그려 보고 한 장을 넘으면 작은 글자로 바꾼다. 글자 수로 어림하지 않고 실제 높이를 잰다
 * (설명서는 화면 밖에 종이 넓이 그대로 놓여 있다. css/card.css). 작은 글자는 가장 긴 내용도 한 장에 들어가게 잡아 둔 크기다.
 */
export function fitSheet(root) {
  // 잴 때는 인쇄 중이어도 종이 넓이로 화면 밖에 놓는다(인쇄 화면에서는 넓이가 달라져 높이가 달리 나온다)
  root.style.cssText = 'position:fixed;left:-10000px;top:0;width:186mm;visibility:hidden';
  root.dataset.roomy = 'true';
  if (root.scrollHeight > ROOMY_MM * PX_PER_MM) root.dataset.roomy = 'false';
  root.style.cssText = '';
}

/**
 * 인쇄용 한 장을 root 에 그린다. data: js/handout.js 의 sheetData. qr: QR 을 그려 둔 canvas(없으면 null).
 * 어떤 내용이어도 A4 세로 한 장이다: 줄 수를 정해 두고(제목 3줄, 답 목록 8줄, 믿으면 안 되는 때 5줄, 표의 칸 2줄) 종이 높이에서 자른다(css/card.css).
 */
export function renderSheet(root, data, qr = null) {
  const table = h('table', { class: 'sheet-table' },
    h('thead', {}, h('tr', {}, ['번호', data.did, '배운 것인가', '기계의 답', '확신', '결과'].map((x) => h('th', { scope: 'col', text: x })))),
    h('tbody', {}, data.rows.map((r) => h('tr', {},
      h('td', { text: String(r.no) }), h('td', {}, two(r.what || '(적지 않음)')), h('td', { text: r.odd ? '배우지 않은 것' : '배운 것' }),
      h('td', {}, two(r.got)), h('td', { text: r.pctText }), h('td', { class: 'sheet-result', text: r.result })))));
  const answers = `${data.answers.join(', ')}${data.answersMore ? ` 외 ${data.answersMore}개` : ''}`;
  root.replaceChildren(
    h('header', { class: 'sheet-head' },
      h('div', { class: 'sheet-head-words' },
        h('h1', { class: 'sheet-doc', text: '내 모델 설명서' }),
        h('p', { class: 'sheet-title', text: data.title }),
        h('p', { class: 'sheet-meta', text: `${data.by ? `만든 사람 ${data.by} · ` : ''}${data.kind} 틀 · ${data.model} · 확신 기준선 ${data.min}%` })),
      qr ? h('div', { class: 'sheet-qr' }, qr, h('p', { text: '카메라로 찍으면 서비스가 열립니다' })) : null),
    h('p', { class: 'sheet-answers' }, h('strong', { text: `이 기계가 아는 답 ${data.answerCount}가지: ` }), answers),
    h('p', { class: 'sheet-limit', text: `이 ${data.answerCount}가지만 배웠습니다. 다른 것을 넣어도 이 중 하나로 답합니다. 확신이 ${data.min}%에 못 미치면 "모르겠어요"라고 합니다.` }),
    h('div', { class: 'sheet-three' },
      count('맞힌 것', data.counts.right),
      count('틀린 것', data.counts.wrong),
      count('모르겠다고 한 것', data.counts.unsure)),
    h('div', { class: 'sheet-trust' },
      h('h2', { text: '이 기계를 믿으면 안 되는 때' }),
      data.trust ? h('p', { text: data.trust }) : h('div', { class: 'sheet-lines', 'aria-label': '손으로 쓰는 줄' }, h('span'), h('span'), h('span'))),
    h('h2', { class: 'sheet-h', text: `시험 기록 ${data.total}개${data.more > 0 ? `(최근 ${data.rows.length}개, 외 ${data.more}개)` : ''}` }),
    table,
    data.link ? h('p', { class: 'sheet-link', text: data.link }) : data.linkNote ? h('p', { class: 'sheet-link-note', text: data.linkNote }) : null,
    h('p', { class: 'sheet-foot', text: '쓸모 조립소로 만들었습니다. 카메라 화면과 마이크 소리는 기기 밖으로 나가지 않습니다.' }));
  fitSheet(root);
}
