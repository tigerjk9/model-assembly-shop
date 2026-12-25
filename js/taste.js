// 맛보기(taste.html): 남이 미리 가르친 탐지 기계. 카메라나 사진을 창에 넣으면 아는 물건마다 상자와 이름표를 붙인다.
// 수업의 들머리에서 "이 기계는 남이 가르친 80가지만 안다"를 보여 주고, 내 모델을 가르치는 활동으로 넘겨 준다.
// 카메라 화면과 넣은 사진은 이 기기 밖으로 나가지 않고 저장하지도 않는다. 탐지 모델 파일(lib/coco-ssd/)은 이 화면에서만 받는다.

import { ensureTf, loadError } from './model.js';
import { fileKind, h, pickFile, shouldMirror } from './machine.js';
import { loadDetector } from './detect.js';
import { COCO, GROUPS, NAMES_KO, nameOf } from './coco-names.js';

export const MAX_BOXES = 8; // 한 화면에 그리는 상자의 수
export const MIN_SCORE = 0.5; // 이 점수 아래는 그리지 않는다
export const SLOW_MS = 700; // 한 장을 찾는 데 이보다 오래 걸리면(두 장 이어서) 느린 기기로 본다
const MIN_GAP_MS = 80; // 빠른 기기에서도 한 장과 다음 장 사이를 이만큼은 둔다(쉬지 않고 돌리지 않는다)
const PHOTO_SIDE = 1040; // 넣은 사진은 긴 변을 이만큼으로 줄여서 본다
const MODEL_URL = new URL('../lib/coco-ssd/model.json', import.meta.url).href;

/**
 * 창의 크기(px). 쓸 수 있는 너비와 높이 안에서 그림의 가로세로 비율(ratio = 가로/세로)을 지킨다.
 * 높이가 모자라면 너비를 줄인다. 너무 작아지지는 않게 한다(minH).
 */
export function windowSize(availW, maxH, ratio, { maxW = 720, minW = 200, minH = 150 } = {}) {
  const r = ratio > 0 && Number.isFinite(ratio) ? ratio : 4 / 3;
  const top = Math.max(minH, maxH);
  const wide = Math.max(1, Math.min(availW, maxW));
  const w = Math.min(wide, top * r);
  // 아주 길쭉한 그림(20×9000 같은)은 비율을 그대로 따르면 창이 실처럼 가늘어지거나 끝없이 길어진다.
  // 그럴 때에는 창의 너비와 높이를 정한 범위 안에 두고, 그림은 창 안에 비율대로 담는다(imageRect).
  return { w: Math.floor(Math.max(Math.min(minW, wide), w)), h: Math.floor(Math.min(top, Math.max(minH, w / r))) };
}

/** 창(W×H) 안에서 그림이 차지하는 자리(px). 비율(ratio = 가로/세로)을 지켜 가운데에 담는다. 상자도 이 자리에 맞춰 그린다. */
export function imageRect(W, H, ratio) {
  const r = ratio > 0 && Number.isFinite(ratio) ? ratio : W / H;
  const w = Math.min(W, H * r);
  const h = Math.min(H, w / r);
  return { x: (W - w) / 2, y: (H - h) / 2, w, h };
}

/**
 * 이름표가 놓일 자리(px). 보통은 상자의 왼쪽 위 바깥이다. 위로 나가면 상자 안쪽으로 뒤집고, 옆이나 아래로 나가면 안으로 민다.
 * box: { x, y, w, h }, tw·th: 이름표의 크기, W·H: 창의 크기.
 */
export function placeLabel(box, tw, th, W, H) {
  let x = box.x;
  let y = box.y - th;
  let inside = false;
  if (y < 0) { y = Math.max(0, box.y); inside = true; }
  if (y + th > H) y = H - th;
  if (x + tw > W) x = W - tw;
  if (x < 0) x = 0;
  return { x, y: Math.max(0, y), inside };
}

const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/**
 * 이름표 여러 개의 자리(px). 가까운 상자의 이름표가 서로 글자를 가리지 않게 한다.
 * items: [{ box, tw, th }] 를 점수 높은 순으로. 앞의 것부터 자리를 잡고, 뒤의 것은 이미 놓인 이름표와 겹치면
 * 상자 안쪽 위 → 상자 안쪽 아래 → 상자 아래 바깥 → 한 칸씩 아래로(다 차면 위로) 비켜 쌓는다. 그래도 자리가 없으면 가장 덜 겹치는 곳.
 * 이름표 사이는 gap 만큼 띈다(이름표 둘레의 종이색 선이 들어갈 자리).
 * 돌려주는 것: 같은 차례의 [{ x, y, w, h }]. 모두 창(W×H) 안이다.
 */
export function placeLabels(items, W, H, gap = 2) {
  const placed = [];
  for (const { box, tw, th } of items) {
    const first = placeLabel(box, tw, th, W, H);
    const x = first.x;
    const fit = (y) => Math.max(0, Math.min(H - th, y));
    const tries = [first.y, fit(box.y + gap), fit(box.y + box.h - th - gap), fit(box.y + box.h + gap)];
    for (let k = 1; first.y + k * (th + gap) <= H - th; k++) tries.push(first.y + k * (th + gap));
    for (let k = 1; first.y - k * (th + gap) >= 0; k++) tries.push(first.y - k * (th + gap));
    for (const p of placed) { // 이미 놓인 이름표의 바로 아래와 바로 위(틈이 남아 있으면 거기에 낀다)
      if (p.y + p.h + gap <= H - th) tries.push(p.y + p.h + gap);
      if (p.y - th - gap >= 0) tries.push(p.y - th - gap);
    }
    let best = null;
    for (const y of tries) {
      const at = { x, y, w: tw, h: th };
      const hit = placed.reduce((sum, p) => sum + overlap(at, { x: p.x - gap, y: p.y - gap, w: p.w + 2 * gap, h: p.h + 2 * gap }), 0);
      if (!best || hit < best.hit) best = { at, hit };
      if (hit === 0) break;
    }
    placed.push(best.at);
  }
  return placed;
}

/** 그리는 차례: 점수가 낮은 것부터. 겹치면 점수 높은 것이 위에 온다. */
export const drawOrder = (dets) => [...dets].sort((a, b) => a.score - b.score);

/** 이름표의 글: "컵 87%". 반올림해서 100이 되어도 그대로 적는다. */
export const labelText = (d) => `${d.name} ${Math.round(d.score * 100)}%`;

/** '지금 찾은 것' 줄: 점수 높은 순으로 이름을 늘어놓고, 같은 것이 여럿이면 "사과 3개". 없으면 빈 글. */
export function nowLine(dets) {
  return nowParts(dets).map((p) => p.text).join(', ');
}

/** '지금 찾은 것' 줄의 조각: 이름마다 하나씩, 점수 높은 순. [{ text, n }] (n 은 그 이름의 상자 수) */
export function nowParts(dets) {
  const count = new Map();
  for (const d of [...dets].sort((a, b) => b.score - a.score)) count.set(d.name, (count.get(d.name) ?? 0) + 1);
  return [...count].map(([name, n]) => ({ text: n > 1 ? `${name} ${n}개` : name, n }));
}

/** 줄이 넘칠 때의 짧은 글: 앞의 keep 가지만 적고 나머지 상자 수를 "외 N개"로. keep 이 조각 수 이상이면 전체. */
export function nowShort(dets, keep) {
  const parts = nowParts(dets);
  if (keep >= parts.length) return parts.map((p) => p.text).join(', ');
  const rest = parts.slice(Math.max(1, keep)).reduce((sum, p) => sum + p.n, 0);
  return `${parts.slice(0, Math.max(1, keep)).map((p) => p.text).join(', ')} 외 ${rest}개`;
}

const TEXT = {
  idle: '카메라를 켜거나 사진을 고르면 찾은 것이 여기에 나옵니다.',
  looking: '찾고 있습니다',
  none: '아는 물건이 안 보입니다',
  slow: '이 기기에서는 찾는 데 시간이 걸립니다. 천천히 움직여 주세요.',
  care: '카메라 화면은 이 기기 밖으로 나가지 않습니다. 친구 얼굴이 찍히지 않게 물건을 비춰 주세요.',
  honest: "이 기계는 80가지 이름만 압니다. 모르는 물건은 아무것도 안 뜨거나 아는 이름 중 하나로 잘못 부릅니다(귤도 '오렌지', 모니터도 '텔레비전').",
  notPicture: '붙여 넣은 것이 그림이 아닙니다. 그림을 복사한 뒤 다시 붙여 넣어 주세요.',
  fromWeb: '웹 페이지의 그림은 바로 넣을 수 없습니다. 그림을 내려받은 뒤 파일로 넣어 주세요.',
  notFile: '사진 파일만 넣을 수 있습니다.',
};
const CAMERA_ERRORS = {
  denied: ['카메라를 허락받지 못했습니다', '주소창의 자물쇠나 카메라 그림을 눌러 카메라를 허용한 뒤, 카메라 켜기를 다시 눌러 주세요. 사진 고르기는 지금도 쓸 수 있습니다.'],
  none: ['카메라를 찾지 못했습니다', '이 기기에 카메라가 없거나 연결되어 있지 않습니다. 카메라를 연결하거나 사진 고르기를 써 주세요.'],
  insecure: ['이 주소에서는 카메라를 켤 수 없습니다', '주소가 https 로 시작하지 않아서 브라우저가 카메라를 막았습니다. https:// 로 시작하는 주소로 다시 열어 주세요. 사진 고르기는 지금도 쓸 수 있습니다.'],
  busy: ['카메라가 다른 곳에서 쓰이고 있습니다', '카메라를 쓰는 다른 앱이나 탭을 닫은 뒤, 카메라 켜기를 다시 눌러 주세요.'],
  ended: ['카메라가 끊겼습니다', '카메라 연결이 끊겼거나 허락이 풀렸습니다. 카메라 켜기를 다시 눌러 주세요.'],
  other: ['카메라를 켜지 못했습니다', '잠시 뒤 카메라 켜기를 다시 눌러 주세요. 사진 고르기는 지금도 쓸 수 있습니다.'],
};
const DETECT_ERROR = ['물건을 찾는 중에 문제가 생겼습니다', '카메라는 켜졌지만 기계가 그림을 살피지 못했습니다. 화면을 새로 고친 뒤 다시 해 주세요.'];
const FILE_ERRORS = {
  unreadable: ['사진으로 읽을 수 없는 파일입니다', 'jpg 나 png 같은 사진 파일을 넣어 주세요. 다른 파일로 다시 해 볼 수 있습니다.'],
  video: ['맛보기에는 사진만 넣을 수 있습니다', '영상은 넣을 수 없습니다. 사진 파일을 고르거나 카메라를 켜 주세요.'],
  look: ['넣은 것을 살펴보지 못했습니다', '다시 한번 넣어 주세요. 계속 안 되면 화면을 새로 고쳐 주세요.'],
};
const LOAD_ERRORS = {
  network: ['기계를 받아 오지 못했습니다', '인터넷이 끊겼을 수 있습니다. 연결을 확인한 뒤 다시 시도를 눌러 주세요.'],
  tf: ['기계를 준비하지 못했습니다', '기계를 움직이는 파일을 불러오지 못했습니다. 다시 시도를 눌러 주세요. 계속 안 되면 화면을 새로 고쳐 주세요.'],
  other: ['기계를 준비하지 못했습니다', '다시 시도를 눌러 주세요. 계속 안 되면 화면을 새로 고쳐 주세요.'],
};

function cameraErrorCode(e) {
  switch (e?.name) {
    case 'NotAllowedError': case 'SecurityError': return 'denied';
    case 'NotFoundError': case 'OverconstrainedError': case 'DevicesNotFoundError': return 'none';
    case 'NotReadableError': case 'AbortError': case 'TrackStartError': return 'busy';
    default: return 'other';
  }
}
const isEditable = (t) => t instanceof Element && Boolean(t.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]'));

/** root 안에 맛보기 기계를 세운다. */
export function mountTaste(root) {
  let det = null;
  let mode = 'loading'; // loading | idle | camera | photo | error
  let stream = null;
  let mirror = false;
  let ratio = 4 / 3; // 창의 가로/세로. 카메라나 사진이 들어오면 그 비율을 따른다
  let rafId = 0;
  let loopGen = 0; // 탐지 고리의 번호. 번호가 다른 옛 고리는 스스로 그만둔다
  let looping = false;
  let inFlight = null; // 지금 돌고 있는 탐지. 한 번에 하나만 돌린다
  let token = 0; // 늦게 끝난 비동기 일이 지금 상태를 덮지 않게 한다
  let photoRead = 0; // 사진 읽기의 번호(읽는 동안에는 token 을 올리지 않는다)
  let cameraCount = 0;
  let boxed = false; // 창이 그림의 비율을 따르지 못해 그림을 창 안에 담았다
  let asking = false; // 카메라 허락을 기다리는 중
  let nowShown = { dets: [], empty: '' }; // '지금 찾은 것' 줄에 마지막으로 적은 것(화면 너비가 바뀌면 다시 줄인다)
  let last = []; // 마지막 탐지 결과. 다음 결과가 올 때까지 상자를 그대로 둔다
  let slowRun = 0;
  let dropTimer = 0;
  let destroyed = false;
  let colors = null;

  // ---- 뼈대
  const video = h('video', { class: 'window-video', playsinline: true, muted: true, hidden: true, 'aria-label': '카메라 화면' });
  video.muted = true;
  const photo = h('canvas', { class: 'window-photo', hidden: true, role: 'img', 'aria-label': '넣은 사진' });
  const boxes = h('canvas', { class: 'window-boxes', hidden: true, 'aria-hidden': 'true' }); // 상자와 이름표를 그리는 판. 같은 내용을 '지금 찾은 것' 줄이 글로 알린다
  const panel = h('div', { class: 'window-panel' });
  const dropHint = h('div', { class: 'window-drop', hidden: true, 'aria-hidden': 'true' }, h('p', { text: '여기에 놓으세요' }));
  const windowEl = h('div', { class: 'window window-wide' }, video, photo, boxes, panel, dropHint);
  const fileInput = h('input', { type: 'file', accept: 'image/*', hidden: true, tabindex: '-1', 'aria-hidden': 'true' });
  const controls = h('div', { class: 'controls', hidden: true });
  const alertBox = h('div', { class: 'alert', role: 'alert', hidden: true });
  const tellLine = h('p', { class: 'tell', role: 'status' });
  const notes = h('div', { class: 'notes' });
  const look = h('div', { class: 'look' }, windowEl, fileInput, alertBox, controls, tellLine, notes);

  // 눈에 보이는 줄은 두 줄까지만 적는다(넘치면 "외 N개"). 화면을 읽어 주는 기계에는 숨긴 줄(now-all)이 전체를 알린다.
  const nowText = h('p', { class: 'now-line', 'aria-hidden': 'true', text: '기계를 불러오면 시작할 수 있습니다.' });
  const nowAll = h('p', { class: 'now-all', text: '기계를 불러오면 시작할 수 있습니다.' });
  const now = h('section', { class: 'now', 'aria-label': '지금 찾은 것', 'data-found': '0' },
    h('h2', { class: 'part-title', text: '지금 찾은 것' }), h('div', { class: 'now-box' }, nowText, h('div', { 'aria-live': 'polite', 'aria-atomic': 'true' }, nowAll)));
  const care = h('p', { class: 'care', text: TEXT.care });

  const cells = new Map(); // COCO 번호 → 목록의 칸
  const known = h('details', { class: 'known' },
    h('summary', {}, h('h2', { class: 'part-title', text: '이 기계가 아는 80가지' })),
    h('div', { class: 'known-groups' }, GROUPS.map(([title, ids]) => h('section', { class: 'known-group' },
      h('h3', { text: title }),
      h('ul', {}, ids.map((id) => { const li = h('li', { 'data-id': String(id), text: nameOf(id) }); cells.set(id, li); return li; }))))));
  const honest = h('p', { class: 'honest', text: TEXT.honest });
  const svhProbe = h('div', { class: 'svh-probe', 'aria-hidden': 'true' });
  const el = h('article', { class: 'machine taste', 'data-state': 'loading' },
    h('div', { class: 'machine-body' },
      h('div', { class: 'eye' }, look, now, care),
      h('div', { class: 'out' }, known, honest)),
    svhProbe);
  const wide = window.matchMedia('(min-width: 1024px)');
  known.open = wide.matches; // 넓은 화면에서는 펼쳐 둔다. 좁은 화면에서는 눌러서 편다
  root.replaceChildren(el);

  // ---- 그리기
  const btn = (act, text, onclick, cls = '') => h('button', { type: 'button', class: `btn ${cls}`.trim(), 'data-act': act, text, onclick });
  const setMode = (m) => { mode = m; el.dataset.state = m; };
  const tell = (text) => { tellLine.textContent = text; };
  function showAlert(title, body, ...actions) {
    const acts = actions.filter(Boolean);
    alertBox.replaceChildren(h('p', { class: 'alert-title', text: title }), h('p', { class: 'alert-body', text: body }));
    if (acts.length) alertBox.append(h('div', { class: 'alert-actions' }, acts));
    alertBox.hidden = false;
  }
  const hideAlert = () => { alertBox.hidden = true; alertBox.replaceChildren(); };
  function addNote(key, text) {
    if (notes.querySelector(`[data-note="${key}"]`)) return;
    notes.append(h('p', { class: 'note', 'data-note': key, text }));
    queueFit();
  }

  function renderPanel() {
    if (mode === 'loading') {
      const fill = h('div', { class: 'bar-fill' });
      const num = h('p', { class: 'bar-num', text: '0%' });
      const bar = h('div', { class: 'bar', role: 'progressbar', 'aria-label': '기계 불러오기', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, fill);
      panel.replaceChildren(h('p', { class: 'panel-msg', text: '기계를 불러오고 있습니다' }), bar, num);
      panel._progress = (f) => {
        const p = Math.round(Math.min(1, Math.max(0, f)) * 100);
        if (p < Number(bar.getAttribute('aria-valuenow'))) return; // 뒤로 가지 않는다
        fill.style.width = `${p}%`;
        num.textContent = `${p}%`;
        bar.setAttribute('aria-valuenow', String(p));
      };
    } else if (mode === 'idle') {
      panel.replaceChildren(
        h('p', { class: 'panel-msg', text: '물건을 비춰 보세요' }),
        h('div', { class: 'panel-actions' }, btn('camera-on', '카메라 켜기', () => startCamera(), 'btn-main'), btn('pick', '사진 고르기', pickFromDisk)),
        h('p', { class: 'panel-tip', text: '사진을 여기로 끌어다 놓거나, 복사한 그림을 붙여 넣어도 됩니다.' }));
    } else if (mode === 'error') {
      panel.replaceChildren(h('p', { class: 'panel-msg', text: '기계가 멈췄습니다' }), h('div', { class: 'panel-actions' }, btn('retry', '다시 시도', boot, 'btn-main')));
    }
    panel.hidden = mode === 'camera' || mode === 'photo';
    notes.hidden = mode !== 'camera'; // "천천히 움직여 주세요"는 카메라를 비출 때만 뜻이 있다
    video.hidden = mode !== 'camera';
    photo.hidden = mode !== 'photo';
    windowEl.classList.toggle('is-mirror', mode === 'camera' && mirror);
  }
  function renderControls() {
    let list = [];
    if (mode === 'camera') list = [btn('camera-off', '카메라 끄기', () => stopToIdle()), cameraCount > 1 ? btn('switch', '카메라 바꾸기', switchCamera) : null, btn('pick', '사진 고르기', pickFromDisk)];
    else if (mode === 'photo') list = [btn('camera-on', '카메라 켜기', () => startCamera()), btn('pick', '사진 고르기', pickFromDisk), btn('close', '사진 닫기', () => stopToIdle())];
    controls.replaceChildren(...list.filter(Boolean));
    controls.hidden = controls.childElementCount === 0;
  }
  /** 창과 단추를 지금 상태로 다시 그린다. 키보드 초점이 사라지는 단추 위에 있었다면 같은 일을 하는 새 단추(없으면 첫 단추)로 옮긴다. */
  function refresh() {
    const active = document.activeElement;
    const inside = active instanceof HTMLElement && active !== document.body && look.contains(active);
    const act = inside ? active.dataset.act : null;
    renderPanel();
    renderControls();
    if (!inside || (active.isConnected && !active.closest('[hidden]'))) return;
    const pool = [...(controls.hidden ? panel : controls).querySelectorAll('button')];
    (pool.find((b) => b.dataset.act === act) ?? pool[0])?.focus({ preventScroll: true });
  }

  /** '지금 찾은 것' 줄과 80가지 목록의 표시를 고친다. 내용이 달라졌을 때만 글을 바꾼다(읽어 주는 기계가 같은 말을 되풀이하지 않게). */
  function renderNow(dets, emptyText) {
    nowShown = { dets, empty: emptyText };
    const full = dets.length ? nowLine(dets) : emptyText;
    if (nowAll.textContent !== full) nowAll.textContent = full;
    now.dataset.found = String(dets.length);
    fitNow();
    const ids = new Set(dets.map((d) => d.id));
    for (const [id, li] of cells) {
      const on = ids.has(id);
      if ((li.dataset.now === 'true') !== on) { if (on) li.dataset.now = 'true'; else delete li.dataset.now; }
    }
  }

  /** 보이는 줄을 두 줄 안에 맞춘다. 넘치면 뒤의 이름부터 덜어 "외 N개"로 적는다(전체는 80가지 목록의 표시와 숨긴 줄에 있다). */
  function fitNow() {
    const { dets, empty } = nowShown;
    const set = (t) => { if (nowText.textContent !== t) nowText.textContent = t; };
    if (!dets.length) { set(empty); delete now.dataset.cut; return; }
    const parts = nowParts(dets).length;
    const tall = () => { const lh = parseFloat(getComputedStyle(nowText).lineHeight); return lh > 0 && nowText.getBoundingClientRect().height > lh * 2.5; };
    let keep = parts;
    set(nowShort(dets, keep));
    while (keep > 1 && tall()) { keep--; set(nowShort(dets, keep)); }
    if (keep < parts) now.dataset.cut = String(parts - keep); else delete now.dataset.cut;
  }

  function clearBoxes() {
    last = [];
    boxes.hidden = true;
    if (boxes.width) boxes.width = boxes.height = 0;
  }
  /** 상자와 이름표를 창 위에 그린다. 종이색 굵은 선 위에 잉크 선, 이름표는 잉크 바탕에 종이색 글자. 새 색을 쓰지 않는다(DESIGN.md '맛보기'). */
  function drawBoxes(dets) {
    const W = windowEl.clientWidth; const H = windowEl.clientHeight;
    if (!W || !H) return;
    const u = Math.min(2, window.devicePixelRatio || 1);
    const cw = Math.round(W * u); const ch = Math.round(H * u);
    if (boxes.width !== cw || boxes.height !== ch) { boxes.width = cw; boxes.height = ch; }
    const g = boxes.getContext('2d');
    g.setTransform(u, 0, 0, u, 0, 0);
    g.clearRect(0, 0, W, H);
    boxes.hidden = false;
    if (!dets.length) return;
    if (!colors) { const css = getComputedStyle(el); colors = [css.getPropertyValue('--paper').trim(), css.getPropertyValue('--ink').trim()]; }
    const [paper, ink] = colors;
    const order = drawOrder(dets);
    const im = boxed ? imageRect(W, H, ratio) : { x: 0, y: 0, w: W, h: H }; // 창 안에서 그림이 놓인 자리(길쭉한 사진은 창을 다 채우지 않는다)
    const px = order.map((d) => {
      // 선이 창 가장자리에서 잘리지 않게 4px 안쪽으로 들인다
      const x1 = Math.max(4, im.x + d.box.x * im.w); const y1 = Math.max(4, im.y + d.box.y * im.h);
      const x2 = Math.min(W - 4, im.x + (d.box.x + d.box.w) * im.w); const y2 = Math.min(H - 4, im.y + (d.box.y + d.box.h) * im.h);
      const x = Math.round(x1) + 0.5; const y = Math.round(y1) + 0.5; // 반 픽셀에 맞춰 선이 번지지 않게 한다
      return { x, y, w: Math.max(1, Math.round(x2 - x1)), h: Math.max(1, Math.round(y2 - y1)) };
    });
    g.lineJoin = 'miter';
    for (const [color, width] of [[paper, 7], [ink, 3]]) {
      g.strokeStyle = color; g.lineWidth = width;
      for (const b of px) g.strokeRect(b.x, b.y, b.w, b.h);
    }
    const size = Math.max(14, Math.min(20, W / 26));
    g.font = `800 ${size}px 'SUITE', 'Apple SD Gothic Neo', 'Malgun Gothic', 'Noto Sans KR', sans-serif`;
    g.textBaseline = 'middle';
    const th = Math.round(size * 1.6);
    // 자리는 점수 높은 것부터 잡고(겹치면 낮은 것이 비킨다), 그리기는 낮은 것부터 한다(높은 것이 위에).
    const tags = order.map((d, i) => {
      const text = labelText(d);
      return { text, tw: Math.min(W - 4, Math.ceil(g.measureText(text).width) + 16), th, box: { x: px[i].x - 1.5, y: px[i].y - 1.5, w: px[i].w + 3, h: px[i].h + 3 } };
    });
    const spots = placeLabels([...tags].reverse(), W, H).reverse();
    tags.forEach(({ text, tw }, i) => {
      const at = spots[i];
      g.fillStyle = paper; g.fillRect(at.x - 2, at.y - 2, tw + 4, th + 4);
      g.fillStyle = ink; g.fillRect(at.x, at.y, tw, th);
      g.fillStyle = paper; g.fillText(text, at.x + 8, at.y + th / 2 + 1, tw - 16);
    });
  }

  function showResult(dets) {
    last = dets;
    drawBoxes(dets);
    renderNow(dets, TEXT.none);
    el.dataset.found = String(dets.length);
  }
  function resetReadout() {
    clearBoxes();
    delete el.dataset.found;
    renderNow([], mode === 'camera' ? TEXT.looking : mode === 'loading' ? '기계를 불러오면 시작할 수 있습니다.' : TEXT.idle);
  }

  /**
   * 창의 크기를 화면에 맞춘다. 카메라를 켠 직후에 창과 '지금 찾은 것' 줄이 스크롤 없이 첫 화면에 들어오게 한다(DESIGN.md '맛보기').
   * 창의 높이만큼 아래 것들이 밀리므로, 창 위에 놓인 것과 창 아래로 들어와야 하는 것의 높이를 재서 남는 높이를 창에 준다.
   */
  function fitWindow() {
    if (destroyed || !el.isConnected) return;
    const win = windowEl.getBoundingClientRect();
    if (!look.clientWidth) return;
    const screenH = svhProbe.offsetHeight || window.innerHeight;
    const gap = parseFloat(getComputedStyle(look).rowGap) || 0;
    let rest = win.top + window.scrollY + (now.getBoundingClientRect().bottom - win.bottom);
    if (controls.hidden) rest += 48 + gap; // 카메라를 켜면 생길 단추 줄
    for (const box of [alertBox, tellLine]) { const tall = box.hidden ? 0 : box.getBoundingClientRect().height; if (tall > 1) rest -= tall + gap; } // 잠깐 뜨는 안내는 세지 않는다
    const frame = windowEl.offsetWidth - windowEl.clientWidth; // 창틀의 두께(양쪽)
    const size = windowSize(look.clientWidth - frame, screenH - rest - 6 - frame, ratio);
    boxed = Math.abs(size.w / size.h - ratio) > 0.03 * ratio; // 창이 그림의 비율을 따르지 못했다(아주 길쭉한 사진)
    windowEl.classList.toggle('is-boxed', boxed);
    el.style.setProperty('--win-w', `${size.w + frame}px`);
    el.style.setProperty('--win-h', `${size.h + frame}px`);
    fitNow(); // 화면 너비가 바뀌면 줄 수도 달라진다
    if (last.length || !boxes.hidden) requestAnimationFrame(() => { if (!boxes.hidden) drawBoxes(last); });
  }
  let fitQueued = false;
  const queueFit = () => {
    if (fitQueued) return;
    fitQueued = true;
    requestAnimationFrame(() => { fitQueued = false; fitWindow(); });
  };
  function setRatio(r) {
    ratio = r > 0 && Number.isFinite(r) ? r : 4 / 3;
    fitWindow();
  }

  // ---- 기계 불러오기
  async function boot() {
    const mine = ++token;
    const hadFocus = look.contains(document.activeElement);
    const giveFocus = () => { if (hadFocus && (!document.activeElement || document.activeElement === document.body)) panel.querySelector('button')?.focus({ preventScroll: true }); };
    stopSources();
    det?.dispose();
    det = null;
    hideAlert();
    tell('');
    notes.replaceChildren();
    setMode('loading');
    refresh(); resetReadout();
    try {
      panel._progress?.(0.03);
      const tf = await ensureTf();
      if (mine === token) panel._progress?.(0.1);
      // 파일을 다 받은 뒤(90%)에도 첫 계산 준비에 몇 초가 걸린다. 그래서 받는 동안은 10~91%, 준비가 끝나면 100%.
      const d = await loadDetector(MODEL_URL, { tf, names: NAMES_KO, onProgress: (f) => { if (mine === token) panel._progress?.(0.1 + 0.9 * f); } }).catch((e) => { throw loadError(e); });
      if (mine !== token || destroyed) { d.dispose(); return; }
      det = d;
    } catch (e) {
      if (mine !== token || destroyed) return;
      setMode('error');
      refresh(); resetReadout();
      const [title, body] = LOAD_ERRORS[e?.code === 'network' || e?.code === 'not-found' ? 'network' : e?.code === 'tf' ? 'tf' : 'other'];
      showAlert(title, body);
      giveFocus();
      return;
    }
    slowRun = 0;
    if (det.slow || det.warmMs > SLOW_MS) addNote('slow', TEXT.slow);
    setMode('idle');
    refresh(); resetReadout();
    giveFocus();
    fitWindow();
  }

  // ---- 탐지 고리(카메라). 앞의 탐지가 끝난 뒤에야 다음 그림을 잡는다.
  function stopLoop() {
    looping = false;
    loopGen++;
    cancelAnimationFrame(rafId);
  }
  function startLoop() {
    stopLoop();
    if (!det || mode !== 'camera' || document.hidden) return;
    looping = true;
    const gen = loopGen;
    let lastStart = 0;
    const step = () => {
      rafId = requestAnimationFrame(async (t) => {
        if (gen !== loopGen) return;
        if (t - lastStart < MIN_GAP_MS) { step(); return; }
        if (inFlight) { await inFlight; if (gen !== loopGen) return; }
        if (video.readyState >= 2 && video.videoWidth > 0) {
          const r = video.videoWidth / video.videoHeight;
          if (Math.abs(r - ratio) > 0.01) setRatio(r); // 기기를 돌려 가로세로가 바뀐 경우
          lastStart = t;
          const t0 = performance.now();
          const job = det.detect(video, { maxBoxes: MAX_BOXES, minScore: MIN_SCORE, flip: mirror });
          const settled = job.then(() => {}, () => {}).then(() => { if (inFlight === settled) inFlight = null; });
          inFlight = settled;
          let dets;
          try { dets = await job; } catch { if (gen === loopGen) detectFailed(); return; }
          if (gen !== loopGen) return;
          if (dets) {
            slowRun = performance.now() - t0 > SLOW_MS ? slowRun + 1 : 0;
            if (slowRun >= 2) addNote('slow', TEXT.slow);
            showResult(dets);
          }
        }
        if (gen === loopGen) step();
      });
    };
    step();
  }

  /** 카메라 스트림, 탐지 고리, 넣은 사진을 모두 놓는다. 화면 상태는 바꾸지 않는다. */
  function stopSources() {
    stopLoop();
    if (stream) {
      for (const t of stream.getTracks()) { t.onended = null; t.stop(); }
      stream = null;
    }
    video.pause();
    video.srcObject = null;
    if (photo.width) photo.width = photo.height = 0; // 사진도 남겨 두지 않는다
    clearBoxes();
  }
  function stopToIdle() {
    token++;
    stopSources();
    if (mode === 'camera' || mode === 'photo') setMode('idle');
    refresh(); resetReadout();
    setRatio(4 / 3);
  }

  // ---- 카메라
  function cameraFailed(code) {
    stopSources();
    if (mode === 'camera') { setMode('idle'); setRatio(4 / 3); }
    refresh(); resetReadout();
    const [title, body] = CAMERA_ERRORS[code] ?? CAMERA_ERRORS.other;
    showAlert(title, body);
  }
  /** 카메라는 켜졌는데 기계가 그림을 살피지 못했다. 카메라 탓이 아니므로 그렇게 말한다. */
  function detectFailed() {
    stopSources();
    if (mode === 'camera') { setMode('idle'); setRatio(4 / 3); }
    refresh(); resetReadout();
    showAlert(...DETECT_ERROR);
  }
  async function startCamera(deviceId) {
    if (!det) return;
    const mine = ++token;
    hideAlert();
    tell('');
    if (!navigator.mediaDevices?.getUserMedia) { cameraFailed(window.isSecureContext === false ? 'insecure' : 'none'); return; }
    const switching = mode === 'camera';
    stopSources();
    if (!switching && mode !== 'idle') { setMode('idle'); refresh(); resetReadout(); }
    let s;
    asking = true;
    try {
      // 물건을 비추는 화면이라 뒷카메라를 먼저 고른다.
      s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } }), width: { ideal: 640 }, height: { ideal: 480 } } });
    } catch (e) {
      if (mine === token) { asking = false; cameraFailed(cameraErrorCode(e)); }
      return;
    }
    // 허락을 기다리는 사이에 끄거나, 사진을 넣거나, 쪽을 떠났거나, 탭이 가려졌으면 늦게 온 스트림을 바로 멈춘다
    if (mine !== token || destroyed) { s.getTracks().forEach((t) => t.stop()); return; }
    asking = false;
    stream = s;
    const track = s.getVideoTracks()[0];
    // 뒷카메라는 뒤집지 않는다. 앞카메라(노트북 포함)는 거울처럼 화면만 뒤집고 상자의 좌우도 거기에 맞춘다. 기계에는 뒤집지 않은 그림을 넣는다.
    mirror = shouldMirror(track.getSettings?.() ?? {}, track.label);
    track.onended = () => { if (stream === s) cameraFailed('ended'); };
    video.srcObject = s;
    const dropped = () => {
      if (mine === token) return false;
      if (stream === s) { stopSources(); if (mode !== 'idle') { setMode('idle'); refresh(); } }
      return true;
    };
    try { await video.play(); } catch { /* 자동 재생이 막혀도 첫 그림이 오면 이어 간다 */ }
    if (dropped()) return;
    try { cameraCount = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput').length; } catch { cameraCount = 1; }
    if (dropped()) return;
    setMode('camera');
    refresh(); resetReadout();
    const set = track.getSettings?.() ?? {};
    setRatio(video.videoWidth > 0 ? video.videoWidth / video.videoHeight : set.width && set.height ? set.width / set.height : 4 / 3);
    startLoop();
  }
  async function switchCamera() {
    let ids = [];
    try { ids = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput').map((d) => d.deviceId); } catch { /* 아래에서 처리 */ }
    if (ids.length < 2) return;
    const cur = stream?.getVideoTracks()[0]?.getSettings?.().deviceId;
    await startCamera(ids[(Math.max(0, ids.indexOf(cur)) + 1) % ids.length]);
  }

  /** 카메라 허락을 기다리던 것을 그만둔다. 뒤늦게 스트림이 와도 켜지 않고 멈춘다. */
  function dropAsk() {
    if (!asking) return false;
    asking = false;
    token++;
    return true;
  }
  function onVisibility() {
    if (document.hidden && dropAsk()) { if (mode === 'camera') stopToIdle(); return; }
    if (mode !== 'camera') return;
    if (document.hidden) stopLoop(); else if (!looping) startLoop();
  }

  // ---- 사진: 고르기, 끌어다 놓기, 붙여 넣기가 모두 여기로 온다
  function pickFromDisk() {
    fileInput.value = '';
    fileInput.click();
  }
  async function takeFile(file) {
    if (!file || !det) return;
    hideAlert();
    tell('');
    const kind = fileKind(file);
    if (kind === 'image') await openPhoto(file);
    else showAlert(...(kind === 'video' ? FILE_ERRORS.video : FILE_ERRORS.unreadable));
  }
  async function openPhoto(file) {
    // 읽는 동안에는 하던 일(카메라 켜기, 앞 사진 살피기)을 건드리지 않고, 다 읽은 뒤에 번호를 올린다. 깨진 사진은 알림만 띄운다(machine.js 의 openPhoto 와 같다).
    const before = token;
    const read = ++photoRead;
    let img; let url;
    try {
      url = URL.createObjectURL(file);
      img = new Image();
      img.src = url;
      await img.decode();
      if (!img.naturalWidth || !img.naturalHeight) throw new Error('empty');
    } catch {
      if (url) URL.revokeObjectURL(url);
      if (read === photoRead && before === token && !destroyed) showAlert(...FILE_ERRORS.unreadable);
      return;
    }
    if (read !== photoRead || before !== token || !det || destroyed) { URL.revokeObjectURL(url); return; }
    const mine = ++token;
    asking = false; // 허락을 기다리던 카메라는 이 사진에 밀려난다(늦게 온 스트림은 startCamera 가 멈춘다)
    stopSources();
    try {
      // 큰 사진은 줄여서 본다(휴대폰 사진을 그대로 넣으면 계산 장치의 메모리를 많이 쓴다). 기계는 어차피 300×300 으로 줄여 본다.
      const sc = Math.min(1, PHOTO_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
      photo.width = Math.max(1, Math.round(img.naturalWidth * sc));
      photo.height = Math.max(1, Math.round(img.naturalHeight * sc));
      photo.getContext('2d').drawImage(img, 0, 0, photo.width, photo.height);
      setMode('photo');
      refresh(); resetReadout();
      renderNow([], TEXT.looking);
      setRatio(photo.width / photo.height);
      if (inFlight) await inFlight; // 카메라에서 돌던 탐지가 끝난 뒤에 본다(한 번에 하나)
      if (mine !== token) return;
      const job = det.detect(photo, { maxBoxes: MAX_BOXES, minScore: MIN_SCORE });
      const settled = job.then(() => {}, () => {}).then(() => { if (inFlight === settled) inFlight = null; });
      inFlight = settled;
      const dets = await job;
      if (mine !== token) return;
      showResult(dets ?? []);
    } catch {
      if (mine === token) { stopToIdle(); showAlert(...FILE_ERRORS.look); }
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // ---- 끌어다 놓기와 붙여 넣기(실행기와 같은 약속: 어디에 떨어뜨려도 브라우저가 파일을 열지 않고, 웹 그림의 주소로는 요청하지 않는다)
  const hasFiles = (dt) => Array.from(dt?.types ?? []).includes('Files');
  const canTake = () => Boolean(det) && mode !== 'loading' && mode !== 'error';
  function setDrop(on) {
    clearTimeout(dropTimer);
    dropHint.hidden = !on;
    if (on) el.dataset.drop = 'on'; else delete el.dataset.drop;
    if (on) dropTimer = setTimeout(() => setDrop(false), 900);
  }
  function onDragOver(e) {
    const files = hasFiles(e.dataTransfer);
    if (!files && isEditable(e.target)) return;
    e.preventDefault();
    const here = e.target instanceof Node && el.contains(e.target) && canTake();
    if (e.dataTransfer) e.dataTransfer.dropEffect = here ? 'copy' : 'none';
    setDrop(here && files);
  }
  function onDragLeave(e) {
    if (e.clientX <= 0 || e.clientY <= 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight) setDrop(false);
  }
  function onDrop(e) {
    const dt = e.dataTransfer;
    const files = hasFiles(dt);
    if (!files && isEditable(e.target)) return;
    e.preventDefault();
    setDrop(false);
    if (!(e.target instanceof Node && el.contains(e.target)) || !canTake()) return;
    const file = pickFile(dt?.files);
    if (file) { takeFile(file); return; }
    const types = Array.from(dt?.types ?? []);
    hideAlert();
    tell(types.includes('text/uri-list') || types.includes('text/html') ? TEXT.fromWeb : TEXT.notFile);
  }
  function onPaste(e) {
    if (isEditable(e.target) || !canTake()) return;
    const cd = e.clipboardData;
    if (!cd) return;
    const file = pickFile(cd.files);
    if (file) { e.preventDefault(); takeFile(file); return; }
    if (cd.types?.length) { hideAlert(); tell(TEXT.notPicture); }
  }

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    takeFile(file);
  });
  const onHide = () => { const was = dropAsk(); if (mode === 'camera' || was) stopToIdle(); };
  const onWide = () => { known.open = wide.matches; queueFit(); };
  document.addEventListener('visibilitychange', onVisibility);
  document.addEventListener('dragover', onDragOver);
  document.addEventListener('dragleave', onDragLeave);
  document.addEventListener('drop', onDrop);
  document.addEventListener('paste', onPaste);
  window.addEventListener('resize', queueFit);
  window.addEventListener('pagehide', onHide);
  wide.addEventListener('change', onWide);
  document.fonts?.ready.then(queueFit).catch(() => {});
  document.fonts?.load("800 16px 'SUITE'").catch(() => {}); // 이름표를 그릴 글꼴을 미리 받아 둔다

  boot();
  fitWindow();

  return {
    el,
    destroy() {
      destroyed = true;
      token++;
      stopSources();
      clearTimeout(dropTimer);
      det?.dispose();
      det = null;
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('dragover', onDragOver);
      document.removeEventListener('dragleave', onDragLeave);
      document.removeEventListener('drop', onDrop);
      document.removeEventListener('paste', onPaste);
      window.removeEventListener('resize', queueFit);
      window.removeEventListener('pagehide', onHide);
      wide.removeEventListener('change', onWide);
      root.replaceChildren();
    },
  };
}

export const KNOWN_COUNT = COCO.length;

// 시작점: 맛보기 화면에서만 기계를 세운다(시험이 이 모듈의 순수 함수만 불러 쓸 수 있게 화면이 없으면 아무것도 하지 않는다).
if (typeof document !== 'undefined') {
  const root = document.getElementById('taste');
  if (root) mountTaste(root);
}
