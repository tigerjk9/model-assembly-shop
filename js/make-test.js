// 조립 화면의 ④ 시험하기: 조립 중인 기계를 실제로 세워 내 모델을 돌리고, 한 번 비출 때마다 무엇이 나왔는지 적어 둔다.
// 기계는 실행기와 같은 부품이다(js/machine.js 의 mountMachine). 이 단계에 있을 때만 세우고, 떠나면 카메라와 마이크까지 모두 놓는다.
// 남기는 것은 글과 숫자뿐이다(무엇을 비췄나, 기계의 답, 확신, 결과). 사진과 소리는 남기지 않는다. 기록은 이 기기의 보관함에만 둔다.
// 기록의 규칙은 js/trial.js(순수), 초안 링크와 화면 묶음은 js/make.js 가 맡는다.

import { h } from './dom.js';
import { mountMachine, showPct } from './machine.js';
import { cleanText } from './spec.js';
import { buildSpec } from './make-state.js';
import { addTest, gate, resultChoices, wordsFor } from './trial.js';
import { testRows } from './card-view.js';

const $ = (id) => document.getElementById(id);
const WHY = {
  unsure: "기계가 모르겠다고 했습니다. 그래서 결과는 '모르겠다고 했다'입니다.",
  odd: "배우지 않은 것인데 답을 냈습니다. 그래서 결과는 '틀렸다'입니다. 모델은 배운 답 가운데 하나로만 답합니다.",
  pick: '기계의 답이 맞았는지 틀렸는지 골라 주세요.',
};

/**
 * hooks.draft(): 지금 쓰던 내용. hooks.saved(): 기록이나 기준선이 바뀌어 보관하고 다른 곳을 다시 그려야 할 때. hooks.marks(): 고른 칸의 표시를 다시 붙인다.
 * 돌려주는 것: enter(시험 단계로 들어옴), leave(떠남), render(기록과 안내를 다시 그림), note(안내 한 줄).
 */
export function createTester(hooks) {
  let machine = null;
  // 기계의 답은 둘로 나눠 든다. seen: 지금 화면에 대한 가장 새 답(카메라면 계속 바뀐다). held: 적으려고 붙잡아 둔 답.
  // 기록에는 붙잡은 답만 쓴다. 붙잡지 않으면 적는 사이 화면이 바뀌어, 고른 결과와 다른 답이 기록에 남는다.
  let seen = null; // { got, pct, top }
  let held = null;
  let trouble = null; // 시험을 못 하는 까닭: { title, body }
  let mountedFor = '';

  const names = () => hooks.draft().items.map((it, i) => cleanText(it.name) || it.label || `답 ${i + 1}`);
  const oddPick = () => ($('t-odd').checked ? true : $('t-known').checked ? false : null);
  const same = (a, b) => a.got === b.got && a.pct === b.pct && a.top === b.top;
  /** 적기 시작했는가: 배운 것인지 아닌지를 골랐다. 이때부터는 답이 있으면 반드시 붙잡혀 있다(고른 결과와 기록되는 답이 어긋나지 않게). */
  const started = () => oddPick() !== null;
  const say = (text) => { const s = $('test-status'); s.textContent = text; s.hidden = !text; };

  function renderGot() {
    const d = hooks.draft();
    const w = wordsFor(d.modelKind);
    const got = $('test-got');
    const reading = held ?? seen;
    const said = (r) => (r.got >= 0 ? `${names()[r.got]} (확신 ${r.pct}%)` : r.top >= 0 ? `모르겠어요 (가장 높은 답 ${names()[r.top]} ${r.pct}%)` : '모르겠어요 (사람이 보이지 않습니다)');
    $('test-form').dataset.ready = reading ? 'true' : 'false';
    $('test-form').dataset.held = held ? 'true' : 'false';
    const hold = $('test-hold');
    hold.hidden = !reading;
    hold.textContent = held ? '다시 보기' : '이 답 붙잡기';
    $('h-test-hold').hidden = !reading;
    $('h-test-hold').textContent = held ? "붙잡은 답으로 기록합니다. 다른 것으로 다시 하려면 '다시 보기'를 누릅니다." : '화면이 바뀌어도 적는 동안 답이 바뀌지 않게 붙잡아 둡니다. 아래 칸을 고르거나 쓰기 시작하면 저절로 붙잡습니다.';
    // 붙잡아 둔 동안 기계가 다른 답을 내고 있으면 알려 준다(기록은 붙잡은 답으로 한다)
    const moved = held && seen && held.got !== seen.got; // 확신 숫자만 달라진 것은 다른 답이 아니다
    $('test-live').hidden = !moved;
    $('test-live').textContent = moved ? `지금 기계는 다른 답을 내고 있습니다: ${said(seen)}. 기록은 붙잡은 답으로 합니다.` : '';
    if (!reading) {
      got.textContent = trouble ? '지금은 기계가 답을 낼 수 없습니다.'
        : d.modelKind === 'audio' ? '아직 기계의 답이 없습니다. 위의 기계에서 마이크를 켜고 소리를 들려주세요.'
        : '아직 기계의 답이 없습니다. 위의 기계에서 카메라를 켜거나 사진을 골라 주세요.';
    } else {
      got.textContent = `${held ? '붙잡은 답' : '기계의 답'}: ${said(reading)}`;
    }
    $('test-ask').textContent = w.ask;
    $('t-what-label').textContent = w.did;
    renderChoices();
  }

  /** 고를 수 있는 결과만 열어 둔다. 하나뿐이면 그것으로 정해 두고 까닭을 적는다(js/trial.js 의 resultChoices). */
  function renderChoices() {
    const odd = oddPick();
    const reading = held ?? seen;
    const open = reading ? resultChoices(reading.got, odd === true) : [];
    for (const key of ['right', 'wrong', 'unsure']) {
      const input = $(`t-${key}`);
      input.disabled = !open.includes(key);
      if (input.disabled) input.checked = false;
      input.closest('label').classList.toggle('is-off', input.disabled);
    }
    if (open.length === 1) $(`t-${open[0]}`).checked = true;
    $('test-why').textContent = !reading ? '' : reading.got < 0 ? WHY.unsure : odd === true ? WHY.odd : WHY.pick;
    hooks.marks(); // 고른 칸의 표시를 다시 붙인다(js/make.js 의 markPicks)
  }

  function renderLog() {
    const d = hooks.draft();
    const g = gate(d.tests, d.modelKind);
    $('test-gate').textContent = g.ok
      ? `기록 ${g.count}개. 기준을 채웠습니다. 링크 받기로 갈 수 있습니다. 더 시험해서 적어도 됩니다.`
      : `기록 ${g.count}개. ${g.missing.join(' ')}`;
    $('test-gate').dataset.ok = g.ok ? 'true' : 'false';
    $('test-list').replaceChildren(...testRows(d.tests, names()));
    $('test-list').hidden = d.tests.length === 0;
    $('test-undo').hidden = d.tests.length === 0;
  }

  function renderMin() {
    const d = hooks.draft();
    $('t-min').value = String(d.min);
    $('t-min-out').textContent = `${d.min}%`;
  }

  function renderBlocked() {
    const box = $('test-blocked');
    if (!trouble) { box.hidden = true; box.replaceChildren(); return; }
    // 기기 탓(마이크를 쓸 수 없다)일 때만 다른 기기를 권한다. 모델을 못 받은 것은 기기를 바꿔도 그대로이니 모델 주소를 보게 한다.
    const device = trouble.what === 'mic';
    box.replaceChildren(
      h('p', { class: 'alert-title', text: device ? '이 기기에서는 시험할 수 없습니다' : '지금은 시험할 수 없습니다' }),
      h('p', { class: 'alert-body', text: `${trouble.title}. ${trouble.body}` }),
      h('p', { class: 'alert-body', text: trouble.fix ?? (device
        ? "시험을 하지 않으면 링크와 QR 은 나오지 않습니다. 아래 '이 기기에서 시험할 수 없다면'을 열면 다른 기기에서 이어 할 초안 링크가 있습니다."
        : '1단계 모델 넣기로 돌아가 모델 주소가 맞는지, 티처블 머신에서 모델을 올렸는지 확인한 뒤 모델 확인하기를 다시 눌러 주세요. 시험을 하지 않으면 링크와 QR 은 나오지 않습니다.') }));
    box.hidden = false;
    if (device) $('test-away').open = true;
  }

  function onEvent(type, data) {
    const d = hooks.draft();
    if (type === 'ready') {
      // 쓴 내용의 답과 지금 모델의 답이 다르면 기록의 번호가 어긋난다. 맞춘 뒤에 시험하게 한다.
      const same = data.labels.length === d.items.length && data.labels.every((l, i) => l === d.items[i].label);
      trouble = same ? null : { title: '쓴 내용의 답과 지금 모델의 답이 다릅니다', body: '모델이 바뀐 뒤 쓴 글을 그대로 둔 상태입니다', fix: '1단계 모델 넣기에서 모델 확인하기를 다시 눌러 지금 모델에 맞춘 뒤 시험해 주세요.' };
      renderBlocked(); renderGot();
    } else if (type === 'trouble') {
      // 그림 모델과 자세 모델은 카메라가 안 돼도 사진으로 시험할 수 있다(기계의 알림이 그 길을 알려 준다). 막힌 것으로 보지 않는다.
      if (data.what === 'camera') return;
      trouble = { what: data.what, title: data.title, body: data.body };
      seen = null; held = null;
      renderBlocked(); renderGot();
    } else if (type === 'read' && !(trouble && trouble.fix)) {
      if (data.kind !== 'answer' && data.kind !== 'unsure') return; // 대기와 조용함은 적을 것이 아니다. 앞의 답을 그대로 둔다.
      if (trouble) { trouble = null; renderBlocked(); }
      const min = d.min / 100;
      const next = data.kind === 'answer' ? { got: data.index, pct: showPct(data.conf, min), top: data.index } : { got: -1, pct: data.top >= 0 ? showPct(data.conf, min) : 0, top: data.top };
      if (seen && same(seen, next)) return;
      seen = next;
      // 이미 적기 시작했는데(배운 것인지 골랐다) 첫 답이 지금 왔으면 그 답을 붙잡는다. 그 뒤로 오는 답이 기록을 바꾸지 못하게.
      if (!held && started()) held = seen;
      renderGot();
    }
  }

  function record(ev) {
    ev.preventDefault();
    const d = hooks.draft();
    const odd = oddPick();
    if (!held && seen) { held = seen; renderGot(); } // 누른 순간의 답을 붙잡고, 아래에서 그 답에 맞는 결과가 골라져 있는지 다시 본다
    const reading = held;
    if (!reading) { say(d.modelKind === 'audio' ? '아직 기계의 답이 없습니다. 먼저 위의 기계에서 마이크를 켜고 소리를 들려주세요.' : '아직 기계의 답이 없습니다. 먼저 위의 기계에서 카메라를 켜거나 사진을 골라 주세요.'); return; }
    if (odd === null) { say('모델이 배운 것인지 배우지 않은 것인지 골라 주세요.'); $('t-known').focus(); return; }
    const result = ['right', 'wrong', 'unsure'].find((k) => $(`t-${k}`).checked);
    if (!result) { say('기계의 답이 맞았는지 틀렸는지 골라 주세요.'); $('t-right').focus(); return; }
    const next = addTest(d.tests, { what: $('t-what').value, got: reading.got, pct: reading.pct, result, odd }, d.items.length);
    if (next === d.tests) { say('기록하지 못했습니다. 다시 한번 비춘 뒤 적어 주세요.'); return; }
    d.tests = next;
    say('');
    seen = null; held = null;
    $('t-what').value = '';
    $('c-t-what').textContent = '0 / 30';
    $('t-known').checked = false; $('t-odd').checked = false;
    note('');
    hooks.saved();
    renderGot(); renderLog();
  }

  function undo() {
    const d = hooks.draft();
    d.tests = d.tests.slice(0, -1);
    hooks.saved();
    renderLog();
    if (d.tests.length === 0) $('test-add').focus();
  }

  /** 시험 단계 위쪽의 안내 한 줄(모델이 바뀌어 기록을 비웠을 때 따위). 빈 글이면 거둔다. */
  function note(text) {
    $('test-cleared').textContent = text;
    $('test-cleared').hidden = !text;
  }

  function leave() {
    machine?.destroy();
    machine = null;
    mountedFor = '';
    seen = null; held = null;
    trouble = null;
  }

  /** 시험 단계에 들어왔다. 지금 내용으로 기계를 세운다(내용이 그대로면 세워 둔 것을 그대로 쓴다). */
  function enter() {
    const d = hooks.draft();
    const spec = buildSpec(d);
    if (!spec) { leave(); return; }
    const key = JSON.stringify(spec);
    if (!machine || key !== mountedFor) {
      leave();
      mountedFor = key;
      machine = mountMachine($('test-machine'), spec, { headingLevel: 3, exampleHref: '', onEvent, remember: false, fit: false });
    }
    say('');
    render();
  }

  function render() {
    renderBlocked(); renderGot(); renderLog(); renderMin();
  }

  $('test-form').addEventListener('submit', record);
  $('test-undo').addEventListener('click', undo);
  // 붙잡기: 단추로, 또는 적기 시작하는 순간(종류나 결과를 고른다, 글 칸에 들어간다) 저절로. 키보드로 칸에 들어가도 같다.
  const grab = () => { if (!held && seen) { held = seen; renderGot(); } };
  $('test-hold').addEventListener('click', () => {
    if (held) {
      // 다시 보기: 붙잡은 답을 놓고, 그 답을 두고 고른 것(배운 것인가, 결과)도 지운다. 쓴 글은 남긴다.
      held = null; say('');
      for (const id of ['t-known', 't-odd', 't-right', 't-wrong', 't-unsure']) $(id).checked = false;
    } else if (seen) held = seen;
    renderGot();
    $('test-hold').focus();
  });
  for (const id of ['t-known', 't-odd']) $(id).addEventListener('change', () => { say(''); grab(); renderChoices(); });
  for (const id of ['t-right', 't-wrong', 't-unsure']) $(id).addEventListener('change', grab);
  $('t-what').addEventListener('focus', grab);
  $('t-what').addEventListener('input', () => { $('c-t-what').textContent = `${Array.from($('t-what').value).length} / 30`; });
  $('t-min').addEventListener('input', () => {
    const d = hooks.draft();
    d.min = Number($('t-min').value);
    $('t-min-out').textContent = `${d.min}%`;
    seen = null; held = null; // 앞의 답은 옛 기준선으로 낸 것이다
    renderGot();
    machine?.setMin(d.min / 100);
    mountedFor = JSON.stringify(buildSpec(d));
    hooks.saved();
  });

  return { enter, leave, render, note };
}
