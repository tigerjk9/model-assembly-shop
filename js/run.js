// 실행기(run.html): 주소의 #s=<설계서> 를 읽어 기계를 세운다. 없으면 예시 서비스를 돌린다.

import { EXAMPLE, SpecError, decodeSpec, encodeSpec, readHash } from './spec.js';
import { h, mountMachine } from './machine.js';
import { cardDetails } from './card-view.js';

const root = document.getElementById('machine');
let machine = null;

function showBroken(err) {
  document.title = '열 수 없는 링크 | 쓸모 조립소';
  const made = document.querySelector('.made');
  if (made) made.hidden = true; // 열린 서비스가 없으니 '이 서비스는' 문장은 감춘다
  root.replaceChildren(h('div', { class: 'alert alert-page', role: 'alert' },
    h('h1', { class: 'alert-title', text: '이 링크로는 서비스를 열 수 없습니다' }),
    h('p', { class: 'alert-body', text: err instanceof SpecError ? err.message : new SpecError('broken').message }),
    h('div', { class: 'alert-actions' },
      h('a', { class: 'btn btn-main', href: 'run.html', text: '예시 기계 열기' }),
      h('a', { class: 'btn', href: 'index.html', text: '쓸모 조립소 들머리로 가기' }))));
}

async function start() {
  machine?.destroy();
  machine = null;
  const packed = readHash(location.hash);
  let spec = EXAMPLE;
  if (packed !== null) {
    try { spec = await decodeSpec(packed); } catch (e) { showBroken(e); return; }
  }
  document.title = `${spec.title} | 쓸모 조립소`;
  // 고쳐 쓰기: 지금 열린 설계서를 조립 화면으로 가져간다. 조립 화면은 이것을 믿을 수 없는 입력으로 다시 살핀다.
  const remake = document.getElementById('remake');
  if (remake) encodeSpec(spec).then((s) => { remake.href = `make.html#s=${s}`; }).catch(() => {});
  machine = mountMachine(root, spec, { headingLevel: 1, exampleHref: 'run.html' });
  // 만든 사람이 시험해 보고 적은 설명서가 실려 있으면 기계 아래에 접어 둔다(설계서의 card. 없으면 아무것도 두지 않는다).
  document.querySelector('details.card')?.remove();
  const card = cardDetails(spec);
  if (card) root.after(card);
}

// 같은 화면에서 주소 뒤만 바뀌면(다른 서비스 링크를 붙여 넣음) 처음부터 다시 세운다.
window.addEventListener('hashchange', () => location.reload());
start();
