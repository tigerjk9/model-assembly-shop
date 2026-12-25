// 틀 층: 기계(js/machine.js)가 낸 판정을 받아 그리는 '아래 부품'. 창과 확신 눈금은 세 틀이 같이 쓰고, 여기 것만 틀마다 다르다(DESIGN.md '틀').
//   도감(dogam)      답 쪽지와 도감 칸. machine.js 안에 그대로 있다(이 파일은 null 을 돌려준다).
//   찾기 미션(mission) 목표, 지금 줄(찾은 답의 설명이 있으면 그 아래에), 찾을 것 목록과 도장. 진행은 js/mission.js 의 순수 함수가 맡는다.
//   안내원(guide)     안내판: 답마다 할 일 한 줄을 크게.
// 틀은 모두 같은 모양이다.
//   parts            기계의 오른쪽 칸(.out)에 차례로 들어갈 부품들
//   keyEl            첫 화면에 꼭 들어와야 하는 한 줄(machine.js 의 fitWindow 가 창 크기를 여기에 맞춘다)
//   setItems(items, quiet)  모델을 불러온 뒤의 답 목록(색이 정해진 것)과 조용한 답의 자리(-1 이면 없음)
//   render(v, ctx)   판정 v({ kind: 'answer'|'unsure'|'none'|'quiet', index, why })를 그린다.
//                    ctx: { state: 'loading'|'idle'|'watching'|'listening'|'photo'|'error', sound, pose, minPct, still }
//   help(minPct, quietName)  확신 눈금 아래 한 줄
// 조립 화면의 미리보기(js/make-preview.js)도 이 틀을 그대로 세운다. 그래서 미리보기와 실행기의 모양이 어긋나지 않는다.
// 설계서의 글은 모두 textContent 로만 넣는다.

import { h } from './dom.js';
import { begin, createProgress, elapsed, elapsedText, isDone, remaining, stamp } from './mission.js';

const NOBODY = '사람이 창 안에 다 들어오게 서 주세요.';

/** 만든 사람이 모름 문구를 안 썼을 때의 말. 모델 종류마다 다르다(machine.js 의 답 쪽지와 같은 말). */
export function unsureText(spec, ctx, v = {}) {
  if (v.why === 'nobody') return NOBODY;
  if (spec.unsure) return spec.unsure;
  if (ctx.sound) return `확신이 기준선 ${ctx.minPct}%에 못 미쳤습니다. 배운 소리 가운데 하나를 마이크 가까이에서 또렷하게 내 주세요.`;
  if (ctx.pose) return `확신이 기준선 ${ctx.minPct}%에 못 미쳤습니다. 배운 자세 가운데 하나를 몸이 창 안에 다 들어오게 해 주세요.`;
  return `확신이 기준선 ${ctx.minPct}%에 못 미쳤습니다. 배운 것 가운데 하나를 창 가운데에 크게 비춰 주세요.`;
}

const isActive = (ctx) => ctx.state === 'watching' || ctx.state === 'listening' || ctx.state === 'photo';
const quietNote = (quietName, what) => (quietName ? ` 가장 높은 답이 '${quietName}'일 때는 조용한 것으로 보고 ${what}` : '');

// ---------------------------------------------------------------- 찾기 미션
function missionFrame(spec, { H }) {
  let items = spec.items;
  let quiet = -1;
  let progress = createProgress([]);
  let lastCtx = { state: 'loading', sound: false, pose: false, minPct: Math.round(spec.min * 100) };
  let lastV = { kind: 'none', index: -1 };
  const clock = () => performance.now();

  const goalText = h('p', { class: 'goal-text' });
  const goal = h('section', { class: 'mission-goal', 'aria-label': '목표' }, h(H(1), { class: 'part-title', text: '목표' }), goalText);

  const nowName = h('p', { class: 'now-name' });
  const nowLeft = h('p', { class: 'now-left' });
  const nowRow = h('div', { class: 'now-row' }, nowName, nowLeft);
  const nowSub = h('p', { class: 'now-sub' });
  const nowText = h('p', { class: 'now-text', hidden: true }); // 찾은 답에 만든 사람이 쓴 설명(있을 때만)
  const now = h('section', { class: 'mission-now', 'aria-label': '지금 찾은 것', 'aria-live': 'polite', 'aria-atomic': 'true', 'data-kind': 'idle' }, nowRow, nowSub, nowText);

  const count = h('p', { class: 'mission-count' });
  const again = h('button', { type: 'button', class: 'btn btn-small', 'data-act': 'mission-again', text: '처음부터 다시', hidden: true, onclick: restart });
  const list = h('ol', { class: 'targets' });
  const board = h('section', { class: 'mission-list', 'aria-label': '찾을 것 목록' },
    h('div', { class: 'mission-head' }, h(H(1), { class: 'part-title', text: '찾을 것' }), count, again), list);

  // 찾을 것은 답의 자리 번호로 센다(이름표가 같은 답이 둘이어도 줄마다 따로 센다).
  const targets = () => items.map((_, i) => i).filter((i) => i !== quiet);

  function renderList(freshIndex = -1, still = false) {
    const list2 = targets();
    count.textContent = `찾은 것 ${progress.found.length} / ${list2.length}`;
    again.hidden = progress.found.length === 0;
    list.replaceChildren(...list2.map((i) => {
      const it = items[i];
      const got = progress.found.includes(i);
      const mark = h('span', { class: `stamp${got && !still && i === freshIndex ? ' is-new' : ''}`, text: got ? '찾음' : '아직' });
      return h('li', { class: 'target', 'data-color': it.color, 'data-found': got ? 'true' : 'false' },
        h('div', { class: 'target-words' }, h('p', { class: 'target-name', text: it.name }), it.hint ? h('p', { class: 'target-hint', text: it.hint }) : null),
        mark);
    }));
  }

  function renderNow(v, ctx, fresh = false) {
    const left = remaining(progress);
    let kind = 'idle'; let name = ''; let sub = ''; let more = '';
    now.removeAttribute('data-color');
    if (isDone(progress)) {
      kind = 'done';
      name = '모두 찾았습니다';
      sub = `걸린 시간 ${elapsedText(elapsed(progress) ?? 0)}. 처음부터 다시를 누르면 새로 시작합니다.`;
    } else if (v.kind === 'answer' && items[v.index] && v.index !== quiet) {
      kind = 'answer';
      now.dataset.color = items[v.index].color;
      name = items[v.index].name;
      sub = fresh ? '찾았습니다. 도장을 찍었습니다.' : '이미 찾은 것입니다. 남은 것을 찾아 보세요.';
      more = items[v.index].text;
    } else if (v.kind === 'unsure') {
      kind = 'unsure';
      name = '모르겠어요';
      sub = unsureText(spec, ctx, v);
    } else if (v.why === 'silent' && ctx.state === 'listening') {
      kind = 'watching';
      name = '소리가 들어오지 않습니다';
      sub = '마이크가 꺼져 있거나 음소거인지 확인해 주세요. 소리가 들어오면 다시 듣습니다.';
    } else if (ctx.state === 'listening') {
      kind = 'watching'; name = '듣고 있습니다'; sub = '목록의 소리가 나면 도장이 찍힙니다.';
    } else if (ctx.state === 'watching' || ctx.state === 'photo') {
      kind = 'watching'; name = '살펴보고 있습니다'; sub = '목록의 것이 보이면 도장이 찍힙니다.';
    } else if (ctx.state === 'loading') {
      name = '아직 찾은 것이 없습니다'; sub = '모델을 불러오면 시작할 수 있습니다.';
    } else {
      name = '아직 찾은 것이 없습니다';
      sub = ctx.sound ? '마이크를 켜고 목록의 소리를 들려주세요.' : '카메라를 켜거나 사진이나 영상을 넣어 목록의 것을 찾아 보세요.';
    }
    now.dataset.kind = kind;
    nowName.textContent = name;
    nowLeft.textContent = kind === 'done' ? '' : `남은 것 ${left}개`;
    nowLeft.hidden = kind === 'done';
    nowSub.textContent = sub;
    nowText.textContent = more;
    nowText.hidden = !more;
  }

  function restart() {
    progress = createProgress(targets());
    renderList();
    // 지금 비추고 있는 것(또는 넣어 둔 사진)을 새 판에서 바로 다시 본다. 기계는 판정이 바뀔 때만 알려 주므로,
    // 여기서 다시 보지 않으면 같은 것을 계속 비추는 동안에는 도장이 찍히지 않는다.
    render(lastV, lastCtx);
    // 단추가 사라졌으면 키보드 초점을 바로 옆의 개수 글로 옮겨 둔다. 바로 다시 도장이 찍혀 단추가 남았으면 초점도 단추에 둔다.
    if (again.hidden) {
      count.setAttribute('tabindex', '-1');
      count.focus({ preventScroll: true });
    } else again.focus({ preventScroll: true });
  }

  function setItems(next, q = -1) {
    const before = items;
    const keep = progress.found;
    items = next; quiet = q;
    progress = createProgress(targets());
    // 모델을 다시 불러와도(다시 시도) 이미 찍은 도장은 그대로 둔다. 그 자리의 답이 같은 이름표일 때만이다.
    for (const i of keep) if (items[i] && before[i] && items[i].label === before[i].label) progress = stamp(progress, i, clock()).progress;
    renderList(null, true);
    renderNow(lastV, lastCtx);
  }

  function render(v, ctx) {
    lastCtx = ctx; lastV = v;
    const t = clock();
    if (isActive(ctx)) progress = begin(progress, t);
    let fresh = false;
    if (v.kind === 'answer' && items[v.index] && v.index !== quiet) {
      const r = stamp(progress, v.index, t);
      progress = r.progress; fresh = r.fresh;
      if (fresh) renderList(v.index, ctx.still);
    }
    renderNow(v, ctx, fresh);
  }

  goalText.textContent = spec.goal || '목록에 있는 것을 모두 찾아 보세요.';
  setItems(items, -1);

  return {
    kind: 'mission',
    parts: [goal, now, board],
    keyEl: nowRow,
    setItems,
    render,
    help: (minPct, quietName) => `빗금 친 곳은 기준선 아래입니다. 확신이 ${minPct}% 이상일 때만 도장이 찍힙니다.${quietNote(quietName, '도장을 찍지 않습니다.')}`,
    get progress() { return progress; },
  };
}

// ---------------------------------------------------------------- 안내원
function guideFrame(spec, { H }) {
  let items = spec.items;
  let quiet = -1;
  const name = h('p', { class: 'board-name' });
  const head = h('div', { class: 'board-head' }, name);
  const todo = h('p', { class: 'board-do' });
  const more = h('p', { class: 'board-text' });
  const board = h('div', { class: 'board', 'data-kind': 'idle', 'aria-live': 'polite', 'aria-atomic': 'true' }, head, todo, more);
  const part = h('section', { class: 'out-board', 'aria-label': '안내판' }, h(H(1), { class: 'part-title', text: '안내판' }), board);

  // 머리띠(답 이름)와 큰 한 줄(할 일)은 어느 상태에서나 자리를 차지한다. 답이 나올 때 아래 것들이 밀리지 않고, 첫 화면 약속도 지켜진다.
  function render(v, ctx) {
    let kind = 'idle';
    board.removeAttribute('data-color');
    todo.className = 'board-do';
    if (v.kind === 'answer' && items[v.index] && v.index !== quiet) {
      const it = items[v.index];
      kind = 'answer';
      board.dataset.color = it.color;
      name.textContent = it.name;
      todo.textContent = it.do || '만든 사람이 아직 할 일을 쓰지 않았습니다.';
      if (!it.do) todo.classList.add('is-empty');
      more.textContent = it.text;
    } else if (v.kind === 'unsure') {
      kind = 'unsure';
      name.textContent = '모름';
      todo.textContent = '모르겠어요';
      more.textContent = unsureText(spec, ctx, v);
    } else {
      const mute = v.why === 'silent' && ctx.state === 'listening';
      kind = ctx.state === 'watching' || ctx.state === 'listening' || ctx.state === 'photo' ? 'watching' : 'idle';
      name.textContent = mute ? '소리가 들어오지 않습니다' : ctx.state === 'listening' ? '듣고 있습니다' : kind === 'watching' ? '살펴보고 있습니다' : '아직 답이 없습니다';
      todo.classList.add('is-wait');
      todo.textContent = mute ? '마이크를 확인해 주세요' : kind === 'watching' ? '답이 정해지면 할 일이 나옵니다' : '여기에 할 일이 나옵니다';
      more.textContent = mute ? '마이크가 꺼져 있거나 음소거인지 확인해 주세요. 소리가 들어오면 다시 듣습니다.'
        : ctx.state === 'listening' ? '창의 그림은 모델이 듣는 소리입니다. 큰 소리일수록 진합니다.'
        : kind === 'watching' ? ''
        : ctx.state === 'loading' ? '모델을 불러오면 시작할 수 있습니다.'
        : ctx.sound ? '마이크를 켜고 배운 소리를 들려주세요.'
        : '카메라를 켜거나 사진이나 영상을 넣어 주세요.';
    }
    board.dataset.kind = kind;
    more.hidden = !more.textContent;
  }

  render({ kind: 'none', index: -1 }, { state: 'loading', sound: false, pose: false, minPct: Math.round(spec.min * 100) });

  return {
    kind: 'guide',
    parts: [part],
    keyEl: todo,
    setItems(next, q = -1) { items = next; quiet = q; },
    render,
    help: (minPct, quietName) => `빗금 친 곳은 기준선 아래입니다. 확신이 ${minPct}% 이상일 때만 안내판에 할 일이 나옵니다.${quietNote(quietName, '안내를 내지 않습니다.')}`,
  };
}

/** 설계서의 틀에 맞는 아래 부품을 만든다. 도감은 machine.js 가 직접 그리므로 null. H(n): 제목 태그를 정해 주는 함수(h2, h3 …). */
export function createFrame(spec, { H = () => 'h3' } = {}) {
  if (spec.kind === 'mission') return missionFrame(spec, { H });
  if (spec.kind === 'guide') return guideFrame(spec, { H });
  return null;
}
