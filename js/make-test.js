// 조립 화면의 ④ 시험하기: 조립 중인 기계를 실제로 세워 내 모델을 돌리고, 한 번 비출 때마다 무엇이 나왔는지 적어 둔다.
// 기계는 실행기와 같은 부품이다(js/machine.js 의 mountMachine). 이 단계에 있을 때만 세우고, 떠나면 카메라와 마이크까지 모두 놓는다.
// 남기는 것은 글과 숫자뿐이다(무엇을 비췄나, 기계의 답, 확신, 결과). 사진과 소리는 남기지 않는다. 기록은 이 기기의 보관함에만 둔다.
// 기록의 규칙은 js/trial.js(순수), 초안 링크와 화면 묶음은 js/make.js 가 맡는다.

import { h } from './dom.js';
import { mountMachine, showPct } from './machine.js';
import { cleanText } from './spec.js';
import { buildSpec } from './make-state.js';
import { addTest, askLines, gate, resultChoices, wordsFor } from './trial.js';
import { testRows } from './card-view.js';

const $ = (id) => document.getElementById(id);
const KEPT_TEXT = '쓴 글은 그대로 있습니다. 새 답에 맞는지 보세요.'; // 붙잡은 답을 놓았는데 글이 남아 있을 때 덧붙인다

/**
 * hooks.draft(): 지금 쓰던 내용. hooks.saved(): 기록이나 기준선이 바뀌어 보관하고 다른 곳을 다시 그려야 할 때. hooks.marks(): 고른 칸의 표시를 다시 붙인다.
 * 돌려주는 것: enter(시험 단계로 들어옴), leave(떠남), render(기록과 안내를 다시 그림), note(안내 한 줄), reset(모두 지움).
 */
export function createTester(hooks) {
  let machine = null;
  // ---- 붙잡기의 원칙. 붙잡은 답(held)과 기다림(armed)은 아래 touch·release·stale·clear 네 함수만 바꾼다. 화면의 값을 만지는 곳은 모두 touch 를 부른다.
  // 1) 기록에 들어갈 값(배운 것인가, 결과, 글)을 처음 만지는 순간 그때의 답을 붙잡는다. 답이 아직 없으면 처음 오는 답을 붙잡는다.
  // 2) 기록되는 답과 %는 언제나 붙잡은 것이다. 붙잡은 답이 없으면 기록할 수 없다.
  // 3) 붙잡은 답을 놓으면 그 답을 보고 고른 것(배운 것인가, 결과)도 함께 지운다. 고른 것이 있다면 붙잡은 답이 있거나 답을 기다리는 중이다.
  // 4) 기록이 끝나면 붙잡은 답, 고른 것, 쓴 글을 모두 비운다. 다음 기록은 새로 붙잡는다.
  let seen = null; // 지금 화면에 대한 가장 새 답(카메라면 계속 바뀐다): { got, pct, top }
  let held = null; // 붙잡은 답
  let armed = false; // 답이 아직 없을 때 만졌다. 처음 오는 답을 바로 붙잡는다.
  let forced = false; // 지금 골라진 결과는 사용자가 고른 것이 아니라 하나뿐이어서 저절로 정해진 것이다(renderChoices 가 정한다)
  let trouble = null; // 시험을 못 하는 까닭: { title, body }
  let mountedFor = '';

  const KINDS = ['t-known', 't-odd'];
  const RESULTS = ['t-right', 't-wrong', 't-unsure'];
  const unpick = (ids) => { for (const id of ids) $(id).checked = false; };

  /** 만졌다(원칙 1): 답이 보이면 그 답을 붙잡고, 아직 없으면 처음 오는 답을 붙잡게 해 둔다. */
  function touch() {
    if (held) return;
    if (seen) { held = seen; armed = false; } else armed = true;
    renderGot();
  }
  /** 놓는다(원칙 3): 붙잡은 답과, 그 답을 보고 고른 것. 쓴 글은 남긴다. 놓은 것이 있었으면 참. */
  function release() {
    if (!held) return false;
    held = null;
    unpick([...KINDS, ...RESULTS]);
    return true;
  }
  /** 놓은 뒤에도 글 칸에 글이 남아 있으면, 앞의 답을 두고 쓴 글일 수 있다고 알림 끝에 덧붙인다. 글이 비어 있으면 붙이지 않는다. */
  const withKept = (text) => ($('t-what').value.trim() ? `${text} ${KEPT_TEXT}`.trim() : text);
  /** 보던 것이 달라졌다(다른 사진이나 영상, 카메라를 켜고 끔, 기준선): 앞의 답은 이제 쓸 수 없다. 붙잡고 있었으면 놓고 한 줄로 알린다. */
  function stale(why) {
    if (release()) say(withKept(`${why} 붙잡은 답과 고른 것을 비웠습니다. 새 답을 보고 다시 골라 주세요.`));
    seen = null;
    renderGot();
  }
  /** 빈 상태로(원칙 4). 기록한 뒤에는 쓴 글까지 비우고, 단계를 떠날 때는 글만 남긴다. */
  function clear({ text }) {
    seen = null; held = null; armed = false;
    unpick([...KINDS, ...RESULTS]);
    if (text) { $('t-what').value = ''; $('c-t-what').textContent = '0 / 30'; }
  }

  const names = () => hooks.draft().items.map((it, i) => cleanText(it.name) || it.label || `답 ${i + 1}`);
  const oddPick = () => ($('t-odd').checked ? true : $('t-known').checked ? false : null);
  const same = (a, b) => a.got === b.got && a.pct === b.pct && a.top === b.top;
  const say = (text) => { const s = $('test-status'); s.textContent = text; s.hidden = !text; };

  function renderGot() {
    const d = hooks.draft();
    const w = wordsFor(d.modelKind);
    const got = $('test-got');
    const reading = held ?? seen;
    const said = (r) => (r.got >= 0 ? `${names()[r.got]} (확신 ${r.pct}%)` : r.top >= 0 ? `모르겠어요 (가장 높은 답 ${names()[r.top]} ${r.pct}%)` : '모르겠어요 (사람이 보이지 않습니다)');
    $('test-form').dataset.ready = reading ? 'true' : 'false';
    $('test-form').dataset.held = held ? 'true' : 'false';
    $('test-form').dataset.armed = armed ? 'true' : 'false';
    const hold = $('test-hold');
    hold.hidden = !reading;
    hold.textContent = held ? '다시 보기' : '이 답 붙잡기';
    // 안내는 언제나 한 줄만 보인다. 붙잡아 둔 동안 기계가 다른 답을 내고 있으면 그것을 알리는 줄로 바꾼다(기록은 붙잡은 답으로 한다).
    const moved = Boolean(held && seen && held.got !== seen.got); // 확신 숫자만 달라진 것은 다른 답이 아니다
    $('test-live').hidden = !moved;
    $('test-live').textContent = !moved ? '' : `${seen.got >= 0 ? `지금 기계의 답은 ${names()[seen.got]}입니다.` : '지금 기계는 모르겠다고 합니다.'} 기록은 붙잡은 답으로 합니다.`;
    const hint = held ? "기록은 이 답으로 합니다. 놓으려면 '다시 보기'를 누릅니다."
      : seen ? '쓰거나 고르기 시작하면 이 답을 저절로 붙잡습니다.'
      : armed ? '답이 나오면 그 답을 바로 붙잡습니다.' : '';
    $('h-test-hold').textContent = hint;
    $('h-test-hold').hidden = !hint || moved;
    if (!reading) {
      got.textContent = trouble ? '지금은 기계가 답을 낼 수 없습니다.'
        : d.modelKind === 'audio' ? '아직 기계의 답이 없습니다. 위의 기계에서 마이크를 켜고 소리를 들려주세요.'
        : '아직 기계의 답이 없습니다. 위의 기계에서 카메라를 켜거나 사진을 골라 주세요.';
    } else {
      got.textContent = `${held ? '붙잡은 답' : '기계의 답'}: ${said(reading)}`;
    }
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
    forced = Boolean(held) && open.length === 1; // 붙잡은 답을 두고만 정해 준다
    if (forced) $(`t-${open[0]}`).checked = true;
    // 물음에는 붙잡은 답의 이름을 넣는다. 지금 화면의 답이 아니라 붙잡은 답을 두고 고르는 것임을 알 수 있게(js/trial.js 의 askLines).
    const ask = askLines({ reading, held: Boolean(held), odd: odd === true, names: names(), modelKind: hooks.draft().modelKind });
    $('test-ask').textContent = ask.kind;
    $('test-result-ask').textContent = ask.result;
    $('test-why').textContent = ask.why;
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
      clear({ text: false });
      renderBlocked(); renderGot();
    } else if (type === 'source') {
      stale('보는 것이 바뀌어서');
    } else if (type === 'read' && !(trouble && trouble.fix)) {
      if (data.kind !== 'answer' && data.kind !== 'unsure') return; // 대기와 조용함은 적을 것이 아니다. 앞의 답을 그대로 둔다.
      if (trouble) { trouble = null; renderBlocked(); }
      const min = d.min / 100;
      const next = data.kind === 'answer' ? { got: data.index, pct: showPct(data.conf, min), top: data.index } : { got: -1, pct: data.top >= 0 ? showPct(data.conf, min) : 0, top: data.top };
      if (seen && same(seen, next)) return;
      seen = next;
      // 답이 오기 전에 이미 만졌으면(armed) 지금 온 첫 답을 붙잡는다. 그 뒤로 오는 답이 기록을 바꾸지 못하게.
      if (armed) touch(); else renderGot();
    }
  }

  function record(ev) {
    ev.preventDefault();
    const d = hooks.draft();
    const odd = oddPick();
    // 원칙 2: 붙잡은 답만 쓴다. 기록하기 단추는 값이 아니어서 누른다고 붙잡지 않는다(고른 것이 있다면 이미 붙잡혀 있다).
    const reading = held;
    if (!reading && !seen) { say(d.modelKind === 'audio' ? '아직 기계의 답이 없습니다. 먼저 위의 기계에서 마이크를 켜고 소리를 들려주세요.' : '아직 기계의 답이 없습니다. 먼저 위의 기계에서 카메라를 켜거나 사진을 골라 주세요.'); return; }
    if (!reading || odd === null) { say('모델이 배운 것인지 배우지 않은 것인지 골라 주세요.'); $('t-known').focus(); return; }
    const result = ['right', 'wrong', 'unsure'].find((k) => $(`t-${k}`).checked);
    if (!result) { say(askLines({ reading, held: true, names: names(), modelKind: d.modelKind }).why); $('t-right').focus(); return; }
    const next = addTest(d.tests, { what: $('t-what').value, got: reading.got, pct: reading.pct, result, odd }, d.items.length);
    if (next === d.tests) { say('기록하지 못했습니다. 다시 한번 비춘 뒤 적어 주세요.'); return; }
    d.tests = next;
    say('');
    clear({ text: true });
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
    clear({ text: false });
    trouble = null;
  }

  /** 처음부터 다시(모두 지우기): 기계를 거두고 붙잡은 답, 고른 것, 쓴 글과 글자 수, 알림까지 모두 비운다. */
  function reset() {
    leave();
    clear({ text: true });
    say('');
    renderGot();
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
  // 만지는 곳은 모두 touch 로 모인다: 붙잡기 단추, 종류와 결과를 고름, 글 칸(들어감, 누름, 씀, 한글 조합을 시작함, 붙여 넣음).
  // 글 칸은 focus 만으로는 모자라다. 엔터로 기록하면 초점이 글 칸에 남아, 이어서 쓰거나 다시 눌러도 focus 가 일어나지 않는다.
  $('test-hold').addEventListener('click', () => {
    if (held) { release(); say(withKept('')); renderGot(); } else touch(); // 다시 보기: 놓는다. 쓴 글은 남기고, 남은 글이 있으면 새 답에 맞는지 보라고 알린다.
    $('test-hold').focus();
  });
  for (const id of KINDS) $(id).addEventListener('change', () => {
    say('');
    if (forced) unpick(RESULTS); // 앞의 종류 때문에 저절로 정해졌던 결과는 풀고 다시 고르게 한다. 직접 고른 결과는 아직 고를 수 있으면 둔다.
    touch();
    renderChoices();
  });
  for (const id of RESULTS) $(id).addEventListener('change', touch);
  for (const type of ['focus', 'click', 'input', 'compositionstart', 'paste']) $('t-what').addEventListener(type, touch);
  $('t-what').addEventListener('input', () => { $('c-t-what').textContent = `${Array.from($('t-what').value).length} / 30`; });
  $('t-min').addEventListener('input', () => {
    const d = hooks.draft();
    d.min = Number($('t-min').value);
    $('t-min-out').textContent = `${d.min}%`;
    stale('기준선이 바뀌어서'); // 앞의 답은 옛 기준선으로 낸 것이다
    machine?.setMin(d.min / 100);
    mountedFor = JSON.stringify(buildSpec(d));
    hooks.saved();
  });

  return { enter, leave, render, note, reset };
}
