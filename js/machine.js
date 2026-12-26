// 기계 화면(도감 틀)과 그 상태. 들머리(index.html)와 실행기(run.html)가 같이 쓴다.
// 설계서의 글은 모두 textContent 로만 넣는다. 카메라 화면과 사진, 영상, 마이크 소리는 이 기기 밖으로 나가지 않고 저장하지도 않는다.
// 창에 넣는 길은 넷이다: 카메라, 파일 고르기(사진과 영상), 끌어다 놓기, 붙여 넣기. 뒤의 셋은 같은 길(takeFile)로 모인다.
// 소리 모델은 길이 하나뿐이다: 마이크. 창에는 카메라 대신 모델이 듣는 약 1초의 소리 그림을 그린다('마이크' 대목).

import { loadModel, cropBox, ModelError } from './model.js';
import { cleanLabel, colorOf, specKey } from './spec.js';
import { SOUND_JUDGE, createJudge, judgeOnce } from './judge.js';
import { h } from './dom.js';
import { createFrame } from './frames.js';

export { h };

/** 뒷카메라가 아니면(노트북, 앞카메라) 거울처럼 뒤집는다. 티처블 머신 웹캠 학습이 뒤집힌 화면이라서다. */
export function shouldMirror(settings = {}, label = '') {
  if (settings.facingMode === 'environment') return false;
  if (settings.facingMode === 'user') return true;
  return !/back|rear|environment|후면|뒷/i.test(String(label));
}

/** 설계서의 답과 모델의 이름표를 맞춘다. 양쪽을 같은 함수(cleanLabel)로 다듬어 견주고, 다르면 모델의 이름표를 우선한다. */
export function resolveItems(spec, labels) {
  const clean = labels.map(cleanLabel);
  const mine = spec.items.map((it) => cleanLabel(it.label));
  const same = mine.length === clean.length && mine.every((label, i) => label === clean[i]);
  if (same) return { changed: false, items: spec.items.map((it, i) => ({ ...it, label: clean[i], color: colorOf(it, i) })) };
  const byLabel = new Map(spec.items.map((it, i) => [mine[i], it]));
  return {
    changed: true,
    items: clean.map((label, i) => {
      const it = byLabel.get(label);
      // 그대로 있는 답은 쓴 것을 모두 옮긴다(이름, 설명, 색, 찾기 미션의 실마리, 안내원의 할 일). 순서만 바뀌어도, 답이 늘거나 줄어도 그렇다.
      return { label, name: it?.name || label || `답 ${i + 1}`, text: it?.text ?? '', color: colorOf(it, i), ...(it?.hint ? { hint: it.hint } : {}), ...(it?.do ? { do: it.do } : {}) };
    }),
  };
}

/** 정직한 한 줄: 모델의 이름표로 자동으로 만든다. 자세 모델은 '비추는 것'이 아니라 '하는 자세', 소리 모델은 '듣는 소리'라서 말이 다르다. */
export function limitLine(labels, kind = 'image') {
  const names = labels.map((l, i) => l || `답 ${i + 1}`).join(', ');
  if (kind === 'pose') return `이 모델은 ${names} ${labels.length}가지 자세만 배웠습니다. 다른 자세를 해도 이 중 하나로 답합니다.`;
  if (kind === 'audio') return `이 모델은 ${names} ${labels.length}가지 소리만 배웠습니다. 다른 소리를 들어도 이 중 하나로 답합니다.`;
  return `이 모델은 ${names} ${labels.length}가지만 배웠습니다. 다른 것을 비춰도 이 중 하나로 답합니다.`;
}

/**
 * 자세 모델에서 사람이 안 보이는 시간을 잰다. 사람이 안 보여도 모델은 확률을 내지만 그 답은 뜻이 없다.
 * see(보였는가, 지금 시각) 이 'seen'(보임), 'wait'(방금 사라짐: 앞의 쪽지를 그대로 둔다), 'gone'(after 만큼 이어짐)을 돌려준다.
 * 프레임 수가 아니라 실제 시간으로 잰다(자세는 기기에 따라 한 장에 1초가 넘게 걸린다).
 */
export function createAbsence(after = 1000) {
  let since = null;
  return {
    reset() { since = null; },
    /** 예측이 끊겼다 이어질 때: 시간을 새로 잰다. */
    pause() { since = null; },
    see(seen, t) {
      if (seen) { since = null; return 'seen'; }
      if (since === null) since = t;
      return t - since >= after ? 'gone' : 'wait';
    },
  };
}

/**
 * 화면에 적는 백분율. 반올림하되, 기준선에 못 미친 값이 반올림 때문에 기준선과 같은 숫자로 보이지 않게 한다
 * (89.6%가 "90%"로 보이는데 답이 안 나오면 헷갈린다).
 */
export function showPct(x, min = 2) {
  const v = Math.min(1, Math.max(0, x));
  const r = Math.round(v * 100);
  const m = Math.round(min * 100);
  return v < min && r >= m ? m - 1 : r;
}

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|ogv|mkv|avi)$/i;

/** 넣은 파일이 사진인지 영상인지 가린다. 종류를 알 수 없으면 사진으로 읽어 본다. */
export function fileKind(file) {
  const type = String(file?.type ?? '');
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  if (type) return 'other';
  return VIDEO_EXT.test(String(file?.name ?? '')) ? 'video' : 'image';
}

/** 여러 파일이 한꺼번에 오면 처음 나오는 사진이나 영상 하나를 고른다. 없으면 첫 파일. */
export function pickFile(files) {
  const list = Array.from(files ?? []).filter(Boolean);
  return list.find((f) => /^(image|video)\//.test(String(f.type ?? ''))) ?? list[0] ?? null;
}

/** 창의 한 변(px): 첫 화면 높이에서 창이 아닌 것들의 높이를 뺀 값을 최소와 최대 사이로 다듬는다. */
export function windowSide(screenHeight, restHeight, { min = 200, max = 520, air = 6 } = {}) {
  return Math.floor(Math.min(max, Math.max(min, screenHeight - restHeight - air)));
}

const isEditable = (t) => t instanceof Element && Boolean(t.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]'));

const PICK = '사진·영상 고르기';

const CAMERA_ERRORS = {
  denied: ['카메라를 허락받지 못했습니다', `주소창의 자물쇠나 카메라 그림을 눌러 카메라를 허용한 뒤, 카메라 켜기를 다시 눌러 주세요. ${PICK}는 지금도 쓸 수 있습니다.`],
  none: ['카메라를 찾지 못했습니다', `이 기기에 카메라가 없거나 연결되어 있지 않습니다. 카메라를 연결하거나 ${PICK}를 써 주세요.`],
  insecure: ['이 주소에서는 카메라를 켤 수 없습니다', `주소가 https 로 시작하지 않아서 브라우저가 카메라를 막았습니다. https:// 로 시작하는 주소로 다시 열어 주세요. ${PICK}는 지금도 쓸 수 있습니다.`],
  busy: ['카메라가 다른 곳에서 쓰이고 있습니다', '카메라를 쓰는 다른 앱이나 탭을 닫은 뒤, 카메라 켜기를 다시 눌러 주세요.'],
  ended: ['카메라가 끊겼습니다', '카메라 연결이 끊겼거나 허락이 풀렸습니다. 카메라 켜기를 다시 눌러 주세요.'],
  other: ['카메라를 켜지 못했습니다', `잠시 뒤 카메라 켜기를 다시 눌러 주세요. ${PICK}는 지금도 쓸 수 있습니다.`],
};

// 마이크가 안 될 때: 무엇이 문제이고 어떻게 고치는지. 코드는 js/model-audio.js 의 MicError.
const MIC_ERRORS = {
  denied: ['마이크를 허락받지 못했습니다', '주소창의 자물쇠나 마이크 그림을 눌러 마이크를 허용한 뒤, 다시 시도를 눌러 주세요.'],
  none: ['마이크를 찾지 못했습니다', '이 기기에 마이크가 없거나 연결되어 있지 않습니다. 마이크를 연결한 뒤 다시 시도를 눌러 주세요.'],
  insecure: ['이 주소에서는 마이크를 켤 수 없습니다', '주소가 https 로 시작하지 않아서 브라우저가 마이크를 막았습니다. https:// 로 시작하는 주소로 다시 열어 주세요.'],
  busy: ['마이크가 다른 곳에서 쓰이고 있습니다', '마이크를 쓰는 다른 앱이나 탭을 닫은 뒤, 다시 시도를 눌러 주세요.'],
  blocked: ['브라우저가 소리 장치를 열지 못했습니다', '브라우저가 이 화면의 소리 기능을 막았습니다. 다시 시도를 한 번 더 눌러 주세요. 계속 안 되면 화면을 새로 고쳐 주세요.'],
  ended: ['마이크가 끊겼습니다', '마이크 연결이 끊겼거나 허락이 풀렸습니다. 다시 시도를 눌러 주세요.'],
  other: ['마이크를 켜지 못했습니다', '잠시 뒤 다시 시도를 눌러 주세요. 계속 안 되면 화면을 새로 고쳐 주세요.'],
};
const SOUND_LINGER = 1500; // 답 쪽지는 소리가 지나간 뒤에도 이만큼 남긴다(ms). 짧은 소리의 답을 읽을 수 있게.
const SOUND_SILENT_AFTER = 2000; // 무음 프레임만 이만큼 이어지면 마이크가 꺼졌거나 음소거라고 알린다(ms)
const SLOW_SOUND_MS = 400; // 창 하나(약 0.5초마다)를 계산하는 데 이보다 오래 걸리면 느린 기기로 본다

function cameraErrorCode(e) {
  switch (e?.name) {
    case 'NotAllowedError': case 'SecurityError': return 'denied';
    case 'NotFoundError': case 'OverconstrainedError': case 'DevicesNotFoundError': return 'none';
    case 'NotReadableError': case 'AbortError': case 'TrackStartError': return 'busy';
    default: return 'other';
  }
}

// 모델 종류는 model.js 가 가른다.
const MODEL_ERROR_TITLES = {
  'not-found': '모델을 찾지 못했습니다',
  network: '모델을 받아 오지 못했습니다',
  'not-image': '이미지, 자세, 소리 모델이 아닙니다',
  'pose-setting': '이 자세 모델은 돌릴 수 없습니다',
  'bad-model': '모델을 읽지 못했습니다',
  tf: '기계를 준비하지 못했습니다',
};

const FILE_ERRORS = {
  unreadable: ['사진이나 영상으로 읽을 수 없는 파일입니다', 'jpg 나 png 같은 사진 파일, mp4 나 webm 같은 영상 파일을 넣어 주세요. 다른 파일로 다시 해 볼 수 있습니다.'],
  video: ['이 영상은 재생할 수 없습니다', '이 브라우저가 읽지 못하는 영상 형식입니다. mp4 나 webm 형식으로 바꾼 영상을 다시 넣어 주세요.'],
  look: ['넣은 것을 살펴보지 못했습니다', '다시 한번 넣어 주세요. 계속 안 되면 화면을 새로 고쳐 주세요.'],
};
const TELL = {
  notPicture: '붙여 넣은 것이 그림이 아닙니다. 그림을 복사한 뒤 다시 붙여 넣어 주세요.',
  fromWeb: '웹 페이지의 그림은 바로 넣을 수 없습니다. 그림을 내려받은 뒤 파일로 넣어 주세요.',
  notFile: '그림이나 영상 파일만 넣을 수 있습니다.',
  sound: '이 모델은 소리를 듣습니다. 마이크를 켜 주세요.',
  micHidden: '화면이 가려져서 마이크를 껐습니다. 다시 들으려면 마이크 켜기를 눌러 주세요.',
  silent: '소리가 들어오지 않습니다. 마이크가 꺼져 있거나 음소거인지 확인해 주세요.',
};

const NOBODY = '사람이 창 안에 다 들어오게 서 주세요.';
const SLOW_POSE_MS = 700; // 자세 한 장을 읽는 데 이보다 오래 걸리면 느린 기기로 보고 한 줄 알린다
const SLOW_NOTES = {
  image: '이 기기는 그림 계산 장치(WebGL)를 쓰지 못해 답이 천천히 나옵니다. 한 장에 1초쯤 걸릴 수 있으니 비춘 채로 잠깐 기다려 주세요.',
  pose: '이 기기에서는 자세를 읽는 데 시간이 걸립니다. 천천히 움직여 주세요.',
  audio: '이 기기에서는 소리를 읽는 데 시간이 걸려 답이 조금 늦게 나옵니다.',
};
const RATE_NOTE = '이 기기의 마이크 설정이 모델을 만든 기기와 달라 답이 덜 정확할 수 있습니다.';

const rgbOf = (hex) => { const m = /^#([0-9a-f]{6})$/i.exec(hex.trim()); return m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) : [0, 0, 0]; };

const CONTROLS_ROW = 48; // 창 아래 단추 한 줄의 높이(px). 단추가 아직 없을 때 자리를 미리 셈한다.

/**
 * root 안에 기계를 세운다.
 * options.headingLevel: 이름판 제목의 단계(실행기 1, 들머리 2). options.exampleHref: 예시 기계로 가는 주소.
 * 조립 화면의 시험하기 단계가 쓰는 것(js/make-test.js): onEvent(무슨 일, 내용)로 방금의 판정('read')과 켜지 못한 까닭('trouble'), 준비됨('ready'), 보던 것이 달라짐('source')을 알리고,
 * remember 가 거짓이면 찾은 답을 이 기기에 남기지 않으며, fit 이 거짓이면 창 크기를 첫 화면에 맞추지 않는다(CSS 가 정한다).
 * 돌려주는 것의 setMin(0.5~0.99)은 기준선을 그 자리에서 바꾼다.
 */
export function mountMachine(root, spec, { headingLevel = 1, exampleHref = 'run.html', onEvent = () => {}, remember = true, fit = true } = {}) {
  const H = (n) => `h${Math.min(6, headingLevel + n)}`;
  const storeKey = specKey(spec);
  let model = null;
  let items = spec.items.map((it, i) => ({ ...it, color: colorOf(it, i) }));
  let mode = 'loading'; // loading | idle | camera | photo | video | mic | error
  let stream = null;
  let mirror = false;
  let videoUrl = null; // 넣은 영상의 blob 주소. 닫을 때 반드시 놓아 준다.
  let resumeVideo = false; // 탭이 가려져서 멈춘 영상을 돌아왔을 때 잇기 위한 표시
  let rafId = 0;
  let loopGen = 0; // 예측 고리의 번호. 고리를 멈추거나 새로 돌릴 때마다 올린다. 번호가 다른 옛 고리는 스스로 그만둔다.
  let looping = false;
  let inFlight = null; // 지금 돌고 있는 예측. 한 번에 하나만 돌린다.
  let token = 0; // 늦게 끝난 비동기 일이 지금 상태를 덮지 않게 한다
  let photoRead = 0; // 사진 읽기의 번호(읽는 동안에는 token 을 올리지 않는다. openPhoto)
  let verdictKey = 'none';
  let found = new Set();
  let cameraCount = 0;
  let destroyed = false;
  let dropTimer = 0;
  let slowRun = 0; // 느렸던 예측이 이어진 횟수
  let lastOut = null; // 창에 있는 사진의 예측(기준선을 바꾸면 다시 판정한다)
  let judge = createJudge({ min: spec.min }); // 모델을 불러온 뒤 종류에 맞는 계수로 다시 만든다
  const absence = createAbsence();
  // 소리 모델
  let mic = null; // 듣는 중일 때: model.listen 이 돌려준 것({ stats, stop … })
  let micStarting = false; // 허락을 기다리는 중
  let quiet = -1; // 조용한 답(배경 소음)의 자리. 없으면 -1
  let answerAt = 0; // 마지막으로 답이 나온 창의 시각
  let lingerTimer = 0;
  let micTimer = 0;
  let silent = false;
  const isSound = () => model?.kind === 'audio';

  // ---- 뼈대
  const video = h('video', { class: 'window-video', playsinline: true, muted: true, hidden: true, 'aria-label': '카메라가 보는 가운데 네모' });
  video.muted = true;
  const photo = h('canvas', { class: 'window-photo', hidden: true, role: 'img', 'aria-label': '넣은 사진의 가운데 네모' });
  // 자세 모델의 뼈대 선을 그리는 판. 넣은 그림 위에 겹친다. 예측마다 다시 그리고, 멈추면 지운다.
  const bones = h('canvas', { class: 'window-bones', hidden: true, 'aria-hidden': 'true' });
  // 소리 모델일 때 카메라 자리에 놓이는 소리 그림. 칸 수는 모델이 받는 그대로다(가로 43줄이 약 1초, 세로 232칸이 높낮이).
  const sound = h('canvas', { class: 'window-sound', hidden: true, role: 'img', 'aria-label': '모델이 듣는 약 1초의 소리 그림. 오른쪽이 방금 난 소리이고 위쪽이 높은 소리입니다. 큰 소리일수록 진합니다.' });
  const panel = h('div', { class: 'window-panel' });
  const dropHint = h('div', { class: 'window-drop', hidden: true, 'aria-hidden': 'true' }, h('p', { text: '여기에 놓으세요' }));
  const windowEl = h('div', { class: 'window' }, video, photo, bones, sound, panel, dropHint);
  const fileInput = h('input', { type: 'file', accept: 'image/*,video/*', hidden: true, tabindex: '-1', 'aria-hidden': 'true' });
  const controls = h('div', { class: 'controls', hidden: true });
  const alertBox = h('div', { class: 'alert', role: 'alert', hidden: true });
  const tellLine = h('p', { class: 'tell', role: 'status' }); // 창 아래 안내 한 줄
  const notes = h('div', { class: 'notes' });
  const look = h('div', { class: 'look' }, windowEl, fileInput, alertBox, controls, tellLine, notes);

  const gaugeName = h('span', { class: 'gauge-name', text: '아직 본 것이 없습니다' });
  const gaugePct = h('span', { class: 'gauge-pct', text: '' });
  const gaugeHatch = h('div', { class: 'gauge-hatch' });
  const gaugeFill = h('div', { class: 'gauge-fill' });
  let minPct = Math.round(spec.min * 100);
  const markClass = () => `gauge-mark${minPct > 82 ? ' is-end' : minPct < 18 ? ' is-start' : ''}`;
  const gaugeMarkLabel = h('span', { class: 'gauge-mark-label', text: `기준선 ${minPct}%` });
  const gaugeMark = h('div', { class: markClass() },
    gaugeMarkLabel,
    h('span', { class: 'gauge-mark-tri', 'aria-hidden': 'true' }));
  const gaugeTrack = h('div', {
    class: 'gauge-track', role: 'meter', 'aria-label': '확신 눈금', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0', 'aria-valuetext': '아직 본 것이 없습니다',
  }, gaugeHatch, gaugeFill, h('span', { class: 'gauge-line' }));
  const ticks = h('div', { class: 'gauge-ticks', 'aria-hidden': 'true' },
    Array.from({ length: 11 }, (_, i) => h('span', { class: `tick${i % 5 === 0 ? ' tick-major' : ''}` }, i % 5 === 0 ? h('span', { class: 'tick-num', text: String(i * 10) }) : null)));
  const gauge = h('section', { class: 'gauge', 'aria-label': '확신 눈금' },
    h('div', { class: 'gauge-head' }, h(H(1), { class: 'part-title', text: '확신 눈금' }), h('p', { class: 'gauge-read' }, gaugeName, gaugePct)),
    h('div', { class: 'gauge-rule' }, h('div', { class: 'gauge-marks' }, gaugeMark), gaugeTrack, ticks));
  const gaugeHelp = h('p', { class: 'gauge-help', text: `빗금 친 곳은 기준선 아래입니다. 확신이 ${minPct}% 이상일 때만 답 쪽지가 나옵니다.` });

  const allList = h('ul', { class: 'all-list' });
  const all = h('details', { class: 'all' }, h('summary', {}, h('span', { text: '모델의 생각 모두 보기' })), allList);
  const limit = h('p', { class: 'limit' }); // 모델을 불러온 뒤에 그 이름표로 채운다

  const slip = h('div', { class: 'slip', 'data-kind': 'idle' });
  const slot = h('div', { class: 'slot', 'aria-live': 'polite', 'aria-atomic': 'true' }, slip);

  const count = h('p', { class: 'dogam-count' });
  const clearBtn = h('button', { type: 'button', class: 'btn btn-small', text: '도감 비우기', hidden: true, onclick: clearFound });
  const cells = h('ul', { class: 'cells' });
  const dogam = h('section', { class: 'dogam', 'aria-label': '도감 칸' },
    h('div', { class: 'dogam-head' }, h(H(1), { class: 'part-title', text: '도감 칸' }), count, clearBtn),
    cells);

  // 틀: 도감이면 위의 답 쪽지와 도감 칸을 그대로 쓰고(frame 은 null), 찾기 미션과 안내원은 js/frames.js 의 부품이 그 자리에 선다.
  const frame = createFrame(spec, { H });
  const frameCtx = () => ({ state: mode === 'mic' ? 'listening' : watching() ? 'watching' : mode, sound: isSound(), pose: model?.kind === 'pose', minPct });

  const svhProbe = h('div', { class: 'svh-probe', 'aria-hidden': 'true' }); // 주소창이 보일 때의 화면 높이(100svh)를 재는 자
  const el = h('article', { class: 'machine', 'data-state': 'loading', 'data-verdict': 'none' },
    h('header', { class: 'plate' },
      h(H(0), { class: 'plate-title', text: spec.title }),
      spec.by ? h('p', { class: 'plate-by' }, h('span', { class: 'plate-by-key', text: '만든 사람' }), h('span', { class: 'plate-by-name', text: spec.by })) : null),
    h('div', { class: 'machine-body' },
      h('div', { class: 'eye' }, look, gauge, gaugeHelp, all),
      h('div', { class: 'out' }, frame ? frame.parts : [h('section', { class: 'out-slip', 'aria-label': '답 쪽지' }, h(H(1), { class: 'part-title', text: '답 쪽지' }), slot), dogam], limit)),
    svhProbe);
  el.dataset.frame = spec.kind;

  el.style.setProperty('--min', `${minPct}%`);

  const privacy = h('p', { class: 'privacy' });
  const helpText = () => frame ? frame.help(minPct, quiet >= 0 ? items[quiet].name : null) : `빗금 친 곳은 기준선 아래입니다. 확신이 ${minPct}% 이상일 때만 답 쪽지가 나옵니다.${quiet >= 0 ? ` 가장 높은 답이 '${items[quiet].name}'일 때는 조용한 것으로 보고 쪽지를 내지 않습니다.` : ''}`;
  const privacyText = () => `${isSound()
    ? '마이크 소리는 이 기기 안에서만 쓰고 어디에도 보내거나 저장하지 않습니다.'
    : '카메라 화면과 넣은 사진, 영상, 붙여 넣은 그림은 이 기기 안에서만 쓰고 밖으로 보내지 않습니다. 저장하지도 않습니다.'} ${frame ? '이 기기에 남는 것은 없습니다.' : '이 기기에 남는 것은 찾은 답의 이름뿐입니다.'}${spec.model === 'sample' ? '' : ' 모델 파일은 구글 서버에서 받아 옵니다.'}`;
  privacy.textContent = privacyText();
  if (frame) gaugeHelp.textContent = helpText();

  root.replaceChildren(el, privacy);

  // ---- 그리기
  const btn = (act, text, onclick, cls = '') => h('button', { type: 'button', class: `btn ${cls}`.trim(), 'data-act': act, text, onclick });
  const setMode = (m) => { mode = m; el.dataset.state = m; };
  const watching = () => mode === 'camera' || mode === 'video';
  const listening = () => mode === 'mic';

  function showAlert(title, body, ...actions) {
    const acts = actions.filter(Boolean);
    alertBox.replaceChildren(h('p', { class: 'alert-title', text: title }), h('p', { class: 'alert-body', text: body }));
    if (acts.length) alertBox.append(h('div', { class: 'alert-actions' }, acts));
    alertBox.hidden = false;
  }
  const hideAlert = () => { alertBox.hidden = true; alertBox.replaceChildren(); };
  /** 창 아래 안내 한 줄. quiet 이면 화면을 읽어 주는 기계에는 알리지 않는다(같은 말을 답 쪽지가 알릴 때). */
  const tell = (text, quiet = false) => {
    if (quiet) tellLine.setAttribute('aria-live', 'off'); else tellLine.removeAttribute('aria-live');
    tellLine.textContent = text;
  };

  // 알림 줄은 창 아래에 자리를 차지한다. 생기거나 사라질 때마다 창 크기를 다시 맞춰야 첫 화면 약속(창, 눈금, 쪽지 이름)이 지켜진다.
  // 폭 480px 미만의 화면에서는 알림 줄을 답 쪽지 아래에 놓는다(style.css). 좁고 낮은 화면에서 알림이 쪽지 이름을 첫 화면 밖으로 밀지 않게.
  function addNote(key, text) {
    if (notes.querySelector(`[data-note="${key}"]`)) return;
    notes.append(h('p', { class: 'note', 'data-note': key, text }));
    queueFit();
  }
  function clearNotes() {
    if (!notes.firstChild) return;
    notes.replaceChildren();
    queueFit();
  }

  function renderPanel() {
    if (mode === 'loading') {
      const fill = h('div', { class: 'bar-fill' });
      const num = h('p', { class: 'bar-num', text: '0%' });
      const bar = h('div', { class: 'bar', role: 'progressbar', 'aria-label': '모델 불러오기', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, fill);
      panel.replaceChildren(h('p', { class: 'panel-msg', text: '모델을 불러오고 있습니다' }), bar, num);
      panel._progress = (f) => {
        const p = Math.round(f * 100);
        fill.style.width = `${p}%`;
        num.textContent = `${p}%`;
        bar.setAttribute('aria-valuenow', String(p));
      };
    } else if (mode === 'idle' && isSound()) {
      // 소리 모델: 넣는 길은 마이크 하나다. 듣기는 반드시 이 단추를 누른 그 자리에서 시작한다.
      panel.replaceChildren(
        h('p', { class: 'panel-msg', text: '모델은 소리를 약 1초씩 듣습니다' }),
        h('div', { class: 'panel-actions' }, btn('mic-on', '마이크 켜기', () => startMic(), 'btn-main')));
    } else if (mode === 'idle') {
      panel.replaceChildren(
        h('p', { class: 'panel-msg', text: '모델은 이 네모 안만 봅니다' }),
        h('div', { class: 'panel-actions' }, btn('camera-on', '카메라 켜기', () => startCamera(), 'btn-main'), btn('pick', PICK, pickFromDisk)),
        // 마우스를 쓰는 기기에서만 보인다(css). 터치 화면에서는 끌어다 놓을 수 없어서다.
        h('p', { class: 'panel-tip', text: '파일을 여기로 끌어다 놓거나, 복사한 그림을 붙여 넣어도 됩니다.' }));
    } else if (mode === 'error') {
      panel.replaceChildren(h('p', { class: 'panel-msg', text: '기계가 멈췄습니다' }), h('div', { class: 'panel-actions' }, btn('retry', '다시 시도', boot, 'btn-main')));
    }
    panel.hidden = mode === 'camera' || mode === 'photo' || mode === 'video' || mode === 'mic';
    sound.hidden = mode !== 'mic';
    video.hidden = !watching();
    photo.hidden = mode !== 'photo';
    video.setAttribute('aria-label', mode === 'video' ? '넣은 영상의 가운데 네모' : '카메라가 보는 가운데 네모');
    windowEl.classList.toggle('is-mirror', mode === 'camera' && mirror);
  }

  function renderControls() {
    let list = [];
    if (mode === 'camera') {
      list = [btn('camera-off', '카메라 끄기', () => stopToIdle()), cameraCount > 1 ? btn('switch', '카메라 바꾸기', switchCamera) : null, btn('pick', PICK, pickFromDisk)];
    } else if (mode === 'photo') {
      list = [btn('pick', PICK, pickFromDisk), btn('camera-on', '카메라 켜기', () => startCamera())];
    } else if (mode === 'mic') {
      list = [btn('mic-off', '마이크 끄기', () => stopToIdle())];
    } else if (mode === 'video') {
      // 끝까지 본 영상은 이어 볼 것이 없으므로 '처음부터'와 '영상 닫기'만 남긴다.
      list = [video.ended ? null : btn('toggle', video.paused ? '이어 보기' : '멈춤', toggleVideo), btn('restart', '처음부터', restartVideo), btn('close', '영상 닫기', () => stopToIdle())];
    }
    controls.replaceChildren(...list.filter(Boolean));
    controls.hidden = controls.childElementCount === 0;
  }

  /**
   * 창과 단추를 지금 상태로 다시 그린다. 키보드 초점이 사라지는 단추 위에 있었다면 새로 나타난 단추로 옮긴다
   * (같은 일을 하는 단추가 있으면 그 단추, 없으면 첫 단추).
   */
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

  const emptyGaugeText = () => (listening() ? '듣고 있습니다' : watching() ? '살펴보고 있습니다' : isSound() ? '아직 들은 것이 없습니다' : '아직 본 것이 없습니다');
  function renderRows(r) {
    r.smooth.forEach((v, i) => {
      const row = allList.children[i];
      if (!row) return;
      row._fill.style.width = `${Math.min(100, v * 100)}%`;
      row._num.textContent = `${showPct(v, spec.min)}%`;
      row.dataset.over = i !== quiet && v >= spec.min ? 'true' : 'false'; // 조용한 답은 답이 아니므로 색을 입히지 않는다
    });
  }
  /**
   * r 이 없으면 빈 눈금(빗금만 남는다). 그때 적을 말을 정해 줄 수 있다.
   * hush: 소리 모델에서 가장 높은 답이 조용한 답일 때. 눈금은 비워 빗금만 두고, '모델의 생각 모두 보기'에는 값을 그대로 적는다.
   */
  function renderGauge(r, emptyText = '', hush = false) {
    if (r && hush) {
      gauge.dataset.over = 'none';
      gauge.removeAttribute('data-color');
      gaugeFill.style.width = '0%';
      gaugeName.textContent = emptyText;
      gaugePct.textContent = '';
      gaugeTrack.setAttribute('aria-valuenow', '0');
      gaugeTrack.setAttribute('aria-valuetext', emptyText);
      renderRows(r);
      return;
    }
    if (!r) {
      gauge.dataset.over = 'none';
      gauge.removeAttribute('data-color');
      gaugeFill.style.width = '0%';
      gaugeName.textContent = emptyText || emptyGaugeText();
      gaugePct.textContent = '';
      gaugeTrack.setAttribute('aria-valuenow', '0');
      gaugeTrack.setAttribute('aria-valuetext', gaugeName.textContent);
      for (const row of allList.children) { row._fill.style.width = '0%'; row._num.textContent = ''; row.dataset.over = 'false'; }
      return;
    }
    const it = items[r.top];
    const p = showPct(r.conf, spec.min);
    gauge.dataset.over = r.conf >= spec.min ? 'true' : 'false';
    gauge.dataset.color = it.color;
    gaugeFill.style.width = `${Math.min(100, r.conf * 100)}%`;
    gaugeName.textContent = it.name;
    gaugePct.textContent = `${p}%`;
    gaugeTrack.setAttribute('aria-valuenow', String(p));
    gaugeTrack.setAttribute('aria-valuetext', `${it.name} ${p}%`);
    renderRows(r);
  }

  function renderSlip(v) {
    if (frame) { frame.render(v, frameCtx()); return; } // 찾기 미션과 안내원은 같은 판정을 자기 부품에 그린다
    let kind = v.kind;
    let head; let body;
    if (kind === 'answer') {
      const it = items[v.index];
      slip.dataset.color = it.color;
      head = h('p', { class: 'slip-name', text: it.name });
      body = h('p', { class: `slip-text${it.text ? '' : ' is-empty'}`, text: it.text || '만든 사람이 아직 설명을 쓰지 않았습니다.' });
    } else if (kind === 'unsure') {
      slip.removeAttribute('data-color');
      head = h('p', { class: 'slip-name', text: '모르겠어요' });
      // 사람이 안 보일 때는 만든 사람이 쓴 문구보다 지금 필요한 말을 먼저 한다.
      body = h('p', { class: 'slip-text', text: v.why === 'nobody' ? NOBODY : spec.unsure || (isSound()
        ? `확신이 기준선 ${minPct}%에 못 미쳤습니다. 배운 소리 가운데 하나를 마이크 가까이에서 또렷하게 내 주세요.`
        : model?.kind === 'pose'
        ? `확신이 기준선 ${minPct}%에 못 미쳤습니다. 배운 자세 가운데 하나를 몸이 창 안에 다 들어오게 해 주세요.`
        : `확신이 기준선 ${minPct}%에 못 미쳤습니다. 배운 것 가운데 하나를 창 가운데에 크게 비춰 주세요.`) });
    } else {
      slip.removeAttribute('data-color');
      kind = watching() || listening() ? 'watching' : 'idle';
      const mute = v.why === 'silent' && listening(); // 무음 안내가 떠 있는 동안에는 쪽지도 같은 말을 한다
      head = h('p', { class: 'slip-wait', text: mute ? '소리가 들어오지 않습니다' : listening() ? '듣고 있습니다' : watching() ? '살펴보고 있습니다' : '아직 나온 쪽지가 없습니다' });
      body = h('p', { class: 'slip-text', text: mute ? '마이크가 꺼져 있거나 음소거인지 확인해 주세요. 소리가 들어오면 다시 듣습니다.'
        : listening() ? '배운 소리가 나면 여기로 쪽지가 나옵니다. 창의 그림은 모델이 듣는 소리입니다. 큰 소리일수록 진합니다.'
        : watching() ? '답이 정해지면 여기로 쪽지가 나옵니다.'
        : mode === 'loading' ? '모델을 불러오면 시작할 수 있습니다.'
        : isSound() ? '마이크를 켜면 여기로 답 쪽지가 나옵니다.'
        : '카메라를 켜거나 사진이나 영상을 넣으면 여기로 답 쪽지가 나옵니다.' });
    }
    slip.dataset.kind = kind;
    if (v.why) slip.dataset.why = v.why; else delete slip.dataset.why;
    slip.replaceChildren(h('div', { class: 'slip-head' }, head), body);
    if (kind === 'answer' || kind === 'unsure') {
      slip.classList.remove('is-out');
      void slip.offsetWidth; // 같은 움직임을 처음부터 다시
      slip.classList.add('is-out');
    } else {
      slip.classList.remove('is-out');
    }
  }

  function renderDogam() {
    const list = items.filter((_, i) => i !== quiet); // 조용한 답(배경 소음)은 찾을 것이 아니다
    const n = list.filter((it) => found.has(it.label)).length;
    count.textContent = `찾은 것 ${n} / ${list.length}`;
    clearBtn.hidden = n === 0;
    cells.replaceChildren(...list.map((it) => {
      const got = found.has(it.label);
      return h('li', { class: 'cell', 'data-color': it.color, 'data-found': got ? 'true' : 'false' },
        h('span', { class: 'cell-name', text: it.name }),
        h('span', { class: 'cell-state', text: got ? '찾음' : '아직 못 찾음' }));
    }));
  }

  function renderAll() {
    allList.replaceChildren(...items.map((it) => {
      const fill = h('span', { class: 'row-fill' });
      const num = h('span', { class: 'row-num' });
      const mark = h('span', { class: 'row-mark' });
      const row = h('li', { class: 'row', 'data-color': it.color, 'data-over': 'false' },
        h('span', { class: 'row-name', text: it.name }), h('span', { class: 'row-track' }, fill, mark), num);
      row._fill = fill; row._num = num;
      return row;
    }));
  }

  /**
   * 창의 크기를 화면 높이에 맞춘다(DESIGN.md '배치'). 카메라를 켠 직후에 창과 확신 눈금 막대,
   * 그리고 좁은 화면에서는 답 쪽지의 이름까지 스크롤 없이 첫 화면에 들어오게 한다.
   * 창은 정사각형이라 한 변을 줄여도 다른 것의 높이는 달라지지 않으므로, 지금 놓인 자리를 재서 바로 셈한다.
   */
  function fitWindow() {
    if (!fit || destroyed || !el.isConnected) return;
    const win = windowEl.getBoundingClientRect();
    if (!win.width) return;
    const screenH = svhProbe.offsetHeight || window.innerHeight;
    let last = gaugeTrack.getBoundingClientRect().bottom;
    if (!window.matchMedia('(min-width: 1024px)').matches) {
      const head = frame ? frame.keyEl : slip.querySelector('.slip-head');
      if (head) last = head.getBoundingClientRect().bottom - (parseFloat(getComputedStyle(head).paddingBottom) || 0);
    }
    let rest = win.top + window.scrollY + (last - win.bottom); // 창 위에 놓인 것과, 창 아래로 첫 화면에 들어와야 하는 것
    // 좁은 화면에서는 look 이 칸을 만들지 않고(display: contents) 안의 것들이 몸통의 줄 간격을 따른다
    const gap = parseFloat(getComputedStyle(getComputedStyle(look).display === 'contents' ? el.querySelector('.machine-body') : look).rowGap) || 0;
    if (controls.hidden) rest += CONTROLS_ROW + gap; // 카메라를 켜면 생길 단추 줄
    // 잠깐 떴다 사라지는 안내(오류 상자, 안내 줄)는 세지 않는다. 안내가 떠 있을 때 화면 크기가 바뀌어도 창이 줄어들지 않게.
    for (const box of [alertBox, tellLine]) { const tall = box.hidden ? 0 : box.getBoundingClientRect().height; if (tall > 1) rest -= tall + gap; }
    el.style.setProperty('--win', `${windowSide(screenH, rest)}px`);
  }
  let fitQueued = false;
  const queueFit = () => {
    if (fitQueued) return;
    fitQueued = true;
    requestAnimationFrame(() => { fitQueued = false; fitWindow(); });
  };

  // ---- 찾은 답 기억(이름만, 이 기기에만)
  function loadFound() {
    if (!remember) return new Set();
    try {
      const raw = JSON.parse(localStorage.getItem(storeKey) ?? '[]');
      return new Set(Array.isArray(raw) ? raw.filter((x) => typeof x === 'string') : []);
    } catch { return new Set(); }
  }
  function saveFound() {
    if (!remember) return;
    try {
      if (found.size) localStorage.setItem(storeKey, JSON.stringify([...found]));
      else localStorage.removeItem(storeKey);
    } catch { /* 저장이 막힌 기기에서는 이번 방문 동안만 기억한다 */ }
  }
  function clearFound() {
    found = new Set();
    saveFound();
    renderDogam();
    // 단추가 사라지므로 키보드 초점을 바로 옆의 개수 글로 옮겨 둔다.
    count.setAttribute('tabindex', '-1');
    count.focus({ preventScroll: true });
  }

  function applyVerdict(v, force = false) {
    const key = v.kind === 'answer' ? `answer:${v.index}` : v.why ? `${v.kind}:${v.why}` : v.kind;
    if (!force && key === verdictKey) return;
    verdictKey = key;
    el.dataset.verdict = v.kind;
    renderSlip(v);
    if (!frame && v.kind === 'answer' && !found.has(items[v.index].label)) {
      found.add(items[v.index].label);
      saveFound();
      renderDogam();
    }
  }

  // ---- 뼈대 선(자세 모델): 종이색 굵은 선 위에 잉크 가는 선. 새 색을 쓰지 않는다(DESIGN.md '선').
  function clearBones() {
    bones.hidden = true;
    if (bones.width) bones.width = bones.height = 0;
  }
  function drawBones(b) {
    const cssSide = windowEl.clientWidth;
    if (!b || !cssSide || (!b.lines.length && !b.dots.length)) { clearBones(); return; }
    const side = Math.round(cssSide * Math.min(2, window.devicePixelRatio || 1));
    if (bones.width !== side) bones.width = bones.height = side; else bones.getContext('2d').clearRect(0, 0, side, side);
    const g = bones.getContext('2d');
    const u = side / cssSide; // 화면 1px 이 판에서 몇 px 인가
    const css = getComputedStyle(el);
    g.lineCap = 'round';
    for (const [color, line, dot] of [[css.getPropertyValue('--paper').trim(), 9, 6], [css.getPropertyValue('--ink').trim(), 3.5, 3.5]]) {
      g.strokeStyle = color; g.fillStyle = color; g.lineWidth = line * u;
      for (const [x1, y1, x2, y2] of b.lines) { g.beginPath(); g.moveTo(x1 * side, y1 * side); g.lineTo(x2 * side, y2 * side); g.stroke(); }
      for (const [x, y] of b.dots) { g.beginPath(); g.arc(x * side, y * side, dot * u, 0, 2 * Math.PI); g.fill(); }
    }
    bones.hidden = false;
  }

  /** 예측 한 번의 결과를 화면에 옮긴다. once: 사진처럼 한 번만 보는 경우. 카메라와 영상, 사진이 모두 이 길로 온다. */
  function show(out, once = false) {
    const now = performance.now();
    drawBones(out.bones);
    if (model.kind === 'pose') {
      const body = once ? (out.keypoints ? 'seen' : 'gone') : absence.see(Boolean(out.keypoints), now);
      if (body === 'wait') { judge.pause(); return; } // 방금 사라졌다: 앞의 쪽지를 잠깐 그대로 둔다. 그동안의 확률은 판정에 넣지 않는다.
      if (body === 'gone') {
        judge.reset();
        renderGauge(null, '사람이 보이지 않습니다');
        applyVerdict({ kind: 'unsure', index: -1, why: 'nobody' }, once);
        onEvent('read', { kind: 'unsure', index: -1, why: 'nobody', top: -1, conf: 0 });
        return;
      }
    }
    const r = once ? judgeOnce(out.probs, spec.min) : judge.push(out.probs, now);
    renderGauge(r);
    applyVerdict(r.verdict, once);
    onEvent('read', { ...r.verdict, top: r.top, conf: r.conf });
  }

  /** 자세를 읽는 데 오래 걸리는 기기라면 한 줄 알린다(두 장이 이어서 느릴 때. 한 장만 튄 것은 넘긴다). */
  function noteSpeed(ms) {
    if (model?.kind !== 'pose') return;
    slowRun = ms > SLOW_POSE_MS ? slowRun + 1 : 0;
    if (slowRun >= 2) addNote('slow', SLOW_NOTES.pose);
  }

  function resetReadout() {
    clearTimeout(lingerTimer);
    judge.reset();
    absence.reset();
    clearBones();
    verdictKey = 'none';
    el.dataset.verdict = 'none';
    renderGauge(null);
    renderSlip({ kind: 'none' });
    onEvent('source', {}); // 보던 것이 달라졌다(켜고 끔, 다른 영상, 기준선). 앞의 답은 이제 이 화면의 답이 아니다.
    onEvent('read', { kind: 'none', index: -1, top: -1, conf: 0 });
  }

  /** 기준선을 그 자리에서 바꾼다(조립 화면의 시험하기). 창에 사진이나 멈춘 영상이 있으면 그 화면을 새 기준선으로 다시 판정한다. */
  function setMin(next) {
    const m = Math.min(0.99, Math.max(0.5, Number(next) || spec.min));
    if (m === spec.min) return;
    spec = { ...spec, min: m };
    minPct = Math.round(m * 100);
    gaugeMarkLabel.textContent = `기준선 ${minPct}%`;
    gaugeMark.className = markClass();
    el.style.setProperty('--min', `${minPct}%`);
    gaugeHelp.textContent = helpText();
    judge = createJudge({ min: m, ...(isSound() ? SOUND_JUDGE : {}) });
    if (!model) return;
    const out = mode === 'photo' ? lastOut : null;
    resetReadout();
    if (out) show(out, true);
    else judgeStill(); // 멈췄거나 끝난 영상은 예측 고리가 돌지 않는다. 지금 보이는 정지 화면을 새 기준선으로 다시 판정한다.
  }

  // ---- 모델
  async function boot() {
    const mine = ++token;
    const hadFocus = look.contains(document.activeElement); // '다시 시도'를 키보드로 눌렀다면, 다 불러온 뒤 초점을 새 단추에 돌려준다
    const giveFocus = () => { if (hadFocus && (!document.activeElement || document.activeElement === document.body)) panel.querySelector('button')?.focus({ preventScroll: true }); };
    stopSources();
    model?.dispose();
    model = null;
    hideAlert();
    tell('');
    clearNotes();
    limit.textContent = '';
    quiet = -1;
    setMode('loading');
    refresh(); resetReadout();
    try {
      const m = await loadModel(spec.model, (f) => { if (mine === token) panel._progress?.(f); });
      if (mine !== token || destroyed) { m.dispose(); return; }
      model = m;
    } catch (e) {
      if (mine !== token || destroyed) return;
      const err = e instanceof ModelError ? e : new ModelError('bad-model', e?.message);
      setMode('error');
      refresh();
      showAlert(MODEL_ERROR_TITLES[err.code] ?? MODEL_ERROR_TITLES['bad-model'], err.message,
        spec.model === 'sample' || !exampleHref ? null : h('a', { class: 'btn', href: exampleHref, text: '예시 기계 열기' }));
      giveFocus();
      onEvent('trouble', { what: 'model', title: MODEL_ERROR_TITLES[err.code] ?? MODEL_ERROR_TITLES['bad-model'], body: err.message });
      return;
    }
    const resolved = resolveItems(spec, model.labels);
    items = resolved.items;
    // 소리 모델: 조용한 답(배경 소음)을 정한다. 설계서의 quiet 가 먼저이고, 없으면 이름표로 짐작한다. 못 정하면 모든 답이 보통 답이다.
    quiet = isSound() ? model.quietIndex(spec.quiet) : -1;
    judge = createJudge({ min: spec.min, ...(isSound() ? SOUND_JUDGE : {}) });
    frame?.setItems(items, quiet);
    const taught = items.filter((_, i) => i !== quiet);
    limit.textContent = limitLine((taught.length ? taught : items).map((it) => it.label), model.kind);
    gaugeHelp.textContent = helpText();
    privacy.textContent = privacyText();
    if (resolved.changed) addNote('changed', '모델이 바뀐 것 같습니다. 만든 사람이 정한 답과 모델의 이름표가 달라서, 모델의 이름표대로 보여 드립니다.');
    slowRun = 0;
    if (isSound() ? model.warmMs > SLOW_SOUND_MS : model.slow || (model.kind === 'pose' && model.warmMs > SLOW_POSE_MS)) addNote('slow', SLOW_NOTES[model.kind] ?? SLOW_NOTES.image);
    found = loadFound();
    renderAll(); renderDogam();
    setMode('idle');
    refresh(); resetReadout();
    giveFocus();
    fitWindow();
    onEvent('ready', { kind: model.kind, labels: items.map((it) => it.label) });
  }

  // ---- 예측 고리(카메라와 영상이 같이 쓴다)
  function stopLoop() {
    looping = false;
    loopGen++;
    cancelAnimationFrame(rafId);
  }

  // 앞 예측이 끝난 뒤에야 다음 그림을 잡는다. 느린 기기에서도 일이 밀리지 않는다.
  // 고리마다 번호(gen)를 쥐고 돌며, 번호가 바뀌었으면 기다리던 예측이 끝나도 아무것도 하지 않고 그만둔다.
  // 그래서 탭을 빠르게 가렸다 돌아와도 고리가 둘 이상 겹쳐 돌지 않는다.
  function startLoop() {
    stopLoop();
    if (!model || !watching() || document.hidden) return;
    looping = true;
    const gen = loopGen;
    const step = () => {
      rafId = requestAnimationFrame(async () => {
        if (gen !== loopGen) return;
        // 멈춘 옛 고리가 시작해 둔 예측이 아직 안 끝났으면 그것이 끝난 뒤에 시작한다(예측이 여러 장 쌓이지 않게).
        if (inFlight) { await inFlight; if (gen !== loopGen) return; }
        if (video.readyState >= 2 && video.videoWidth > 0) {
          let out;
          const t0 = performance.now();
          const job = model.predict(video, mode === 'camera' && mirror);
          const settled = job.then(() => {}, () => {}).then(() => { if (inFlight === settled) inFlight = null; });
          inFlight = settled;
          try { out = await job; } catch { if (gen === loopGen) sourceFailed(); return; }
          if (gen !== loopGen) return;
          noteSpeed(performance.now() - t0);
          show(out);
        }
        if (gen === loopGen) step();
      });
    };
    step();
  }

  function sourceFailed() {
    if (mode === 'camera') { cameraFailed('other'); return; }
    stopToIdle();
    showAlert(...FILE_ERRORS.look);
  }

  /** 카메라 스트림, 마이크, 영상의 blob 주소, 예측 고리를 모두 놓는다. 화면 상태는 바꾸지 않는다. */
  function stopSources() {
    stopLoop();
    resumeVideo = false;
    clearInterval(micTimer);
    clearTimeout(lingerTimer);
    mic = null;
    micStarting = false;
    if (silent) { silent = false; tell(''); }
    model?.stopListening?.(); // 타이머를 멈추고 마이크와 소리 장치를 닫는다(허락을 기다리는 중이었다면 허락이 나는 대로 바로 닫는다)
    if (sound.width) sound.width = sound.height = 0; // 소리 그림도 남겨 두지 않는다
    if (stream) {
      for (const t of stream.getTracks()) { t.onended = null; t.stop(); }
      stream = null;
    }
    video.pause();
    video.srcObject = null;
    if (videoUrl) {
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(videoUrl);
      videoUrl = null;
    }
    lastOut = null;
    if (photo.width) photo.width = photo.height = 0; // 사진도 남겨 두지 않는다
    clearBones();
  }

  /** 카메라 끄기, 영상 닫기: 모두 놓고 대기 화면으로 돌아간다. */
  function stopToIdle() {
    token++;
    stopSources();
    if (mode === 'camera' || mode === 'photo' || mode === 'video' || mode === 'mic') setMode('idle');
    refresh(); resetReadout();
  }

  // ---- 카메라
  function cameraFailed(code) {
    stopSources();
    if (mode === 'camera') { setMode('idle'); resetReadout(); }
    refresh();
    const [title, body] = CAMERA_ERRORS[code] ?? CAMERA_ERRORS.other;
    showAlert(title, body);
    onEvent('trouble', { what: 'camera', code, title, body });
  }

  async function startCamera(deviceId) {
    if (!model || isSound()) return;
    const mine = ++token;
    hideAlert();
    tell('');
    if (!navigator.mediaDevices?.getUserMedia) { cameraFailed(window.isSecureContext === false ? 'insecure' : 'none'); return; }
    const switching = mode === 'camera';
    stopSources();
    if (!switching && mode !== 'idle') { setMode('idle'); refresh(); resetReadout(); } // 사진이나 영상을 닫고 켠다
    let s;
    try {
      s = await navigator.mediaDevices.getUserMedia({
        audio: false,
        // 이미지 모델은 물건을 비추니 뒷카메라를, 자세 모델은 자기 몸을 비추니 앞카메라를 먼저 고른다.
        video: { ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: model.kind === 'pose' ? 'user' : 'environment' } }), width: { ideal: 640 }, height: { ideal: 480 } },
      });
    } catch (e) {
      if (mine === token) cameraFailed(cameraErrorCode(e));
      return;
    }
    if (mine !== token || destroyed) { s.getTracks().forEach((t) => t.stop()); return; }
    stream = s;
    const track = s.getVideoTracks()[0];
    mirror = shouldMirror(track.getSettings?.() ?? {}, track.label);
    track.onended = () => { if (stream === s) cameraFailed('ended'); };
    video.srcObject = s;
    // 켜는 사이에 다른 것(사진 읽기 따위)이 시작됐으면 그만둔다. 그 일이 실패해도 카메라가 켜진 채 남지 않게 여기서 닫는다.
    const dropped = () => {
      if (mine === token) return false;
      if (stream === s) { stopSources(); if (mode !== 'idle') { setMode('idle'); refresh(); } }
      return true;
    };
    try { await video.play(); } catch { /* 자동 재생이 막혀도 첫 그림이 오면 이어 간다 */ }
    if (dropped()) return;
    try {
      cameraCount = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput').length;
    } catch { cameraCount = 1; }
    if (dropped()) return;
    setMode('camera');
    refresh(); resetReadout();
    startLoop();
  }

  async function switchCamera() {
    let ids = [];
    try { ids = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput').map((d) => d.deviceId); } catch { /* 아래에서 처리 */ }
    if (ids.length < 2) return;
    const now = stream?.getVideoTracks()[0]?.getSettings?.().deviceId;
    const next = ids[(Math.max(0, ids.indexOf(now)) + 1) % ids.length];
    await startCamera(next);
  }

  // ---- 마이크(소리 모델)
  function micFailed(code) {
    stopSources();
    if (mode === 'mic') { setMode('idle'); resetReadout(); }
    refresh();
    const [title, body] = MIC_ERRORS[code] ?? MIC_ERRORS.other;
    showAlert(title, body, code === 'insecure' ? null : btn('mic-retry', '다시 시도', () => startMic()));
    onEvent('trouble', { what: 'mic', code, title, body });
  }

  /** 반드시 단추를 누른 그 자리에서 부른다. 브라우저는 사용자가 누른 때에만 마이크와 소리 장치를 열어 준다. */
  async function startMic() {
    if (!model || !isSound() || micStarting || mode === 'mic') return;
    const mine = ++token;
    const fromAlert = alertBox.contains(document.activeElement); // '다시 시도'를 키보드로 눌렀다면 초점을 새 단추로 옮긴다
    hideAlert();
    tell('');
    micStarting = true;
    if (fromAlert) panel.querySelector('button')?.focus({ preventScroll: true });
    let handle;
    try {
      handle = await model.listen(hear, { onFrames: drawSound, onEnded: () => { if (mic === handle) micFailed('ended'); } });
    } catch (e) {
      if (mine === token) micFailed(e?.name === 'MicError' ? e.code : 'other');
      return;
    }
    if (mine !== token || destroyed || !handle) { handle?.stop(); return; } // 기다리는 사이에 멈췄거나 화면이 가려졌다
    micStarting = false;
    mic = handle;
    setMode('mic');
    refresh(); resetReadout();
    if (handle.sampleRateMismatch) addNote('rate', RATE_NOTE); // 오류가 아니라 알림이다
    // 소리가 들어오는지 지켜본다. 꺼진 마이크는 완전한 무음만 보내고, 그때는 창이 하나도 오지 않는다.
    let last = handle.stats();
    let quietSince = null;
    micTimer = setInterval(() => {
      if (mic !== handle) return;
      const now = handle.stats();
      const t = performance.now();
      if (now.frames > last.frames) {
        quietSince = null;
        if (silent) { silent = false; tell(''); renderGauge(null); settle({ kind: 'quiet', index: -1 }); }
      } else if (now.skipped > last.skipped) {
        if (quietSince === null) quietSince = t;
        if (!silent && t - quietSince >= SOUND_SILENT_AFTER) {
          silent = true;
          judge.reset();
          tell(TELL.silent, true); // 낭독은 답 쪽지 자리가 맡는다(둘 다 알리면 같은 말이 두 번 읽힌다)
          renderGauge(null, '소리가 들어오지 않습니다');
          settle({ kind: 'quiet', index: -1, why: 'silent' });
        }
      }
      if (now.windows >= 4 && now.avgMs > SLOW_SOUND_MS) addNote('slow', SLOW_NOTES.audio);
      last = now;
    }, 250);
  }

  let inkPair = null;
  function drawSound(data) {
    if (mode !== 'mic') return;
    if (!inkPair) { const css = getComputedStyle(el); inkPair = [rgbOf(css.getPropertyValue('--paper')), rgbOf(css.getPropertyValue('--ink'))]; }
    model.draw(sound, data, inkPair[0], inkPair[1]);
  }

  /** 답 쪽지를 거둘 때: 방금 나온 답이면 SOUND_LINGER 만큼 남겨 둔 뒤에 바꾼다(짧은 소리의 답을 읽을 수 있게). */
  function settle(v) {
    clearTimeout(lingerTimer);
    const wait = verdictKey.startsWith('answer') ? answerAt + SOUND_LINGER - performance.now() : 0;
    if (wait > 0) { lingerTimer = setTimeout(() => { if (mode === 'mic') applyVerdict(v); }, wait); return; }
    applyVerdict(v);
  }

  /** 창 하나(약 0.5초마다)의 확률을 화면에 옮긴다. 판정은 그림과 같은 js/judge.js 가 소리용 계수로 한다. */
  function hear(w) {
    if (mode !== 'mic') return;
    const now = performance.now();
    drawSound(w.data);
    const r = judge.push(w.probs, now);
    const v = r.verdict;
    // 가장 높은 답이 조용한 답(배경 소음)이면 눈금을 비우고 답 쪽지를 내지 않는다. 확신이 기준선 아래여도 '모르겠어요'라고 하지 않는다.
    const hush = quiet >= 0 && r.top === quiet;
    renderGauge(r, '듣고 있습니다', hush);
    const still = hush || (v.kind === 'answer' && v.index === quiet);
    onEvent('read', still ? { kind: 'quiet', index: -1, top: r.top, conf: r.conf } : { ...v, top: r.top, conf: r.conf });
    if (still) settle({ kind: 'quiet', index: -1 });
    else if (v.kind === 'answer') { clearTimeout(lingerTimer); answerAt = now; applyVerdict(v); } else settle(v);
  }

  function onVisibility() {
    // 마이크는 가려지면 끄고, 돌아와도 스스로 다시 켜지 않는다(카메라와 다르다). 보이지 않는 화면이 소리를 듣고 있으면 안 되고,
    // 브라우저는 사용자가 누른 때에만 소리 장치를 다시 열어 준다. 그래서 왜 꺼졌는지 한 줄로 알린다.
    if (document.hidden && (mode === 'mic' || micStarting)) { stopToIdle(); tell(TELL.micHidden); return; }
    if (mode === 'camera') {
      if (document.hidden) { stopLoop(); judge.pause(); absence.pause(); } else if (!looping) startLoop();
    } else if (mode === 'video') {
      // 가려진 동안에는 영상도 멈춘다. 돌아오면 보던 곳부터 잇는다.
      if (document.hidden) {
        if (!video.paused) { resumeVideo = true; video.pause(); }
        stopLoop();
      } else if (resumeVideo) {
        resumeVideo = false;
        video.play().catch(() => {});
      } else if (video.paused) lastSceneVerdict(); // 멈춘 순간 가려져서 판정하지 못한 장면
    }
  }

  // ---- 파일: 고르기, 끌어다 놓기, 붙여 넣기가 모두 여기로 온다
  function pickFromDisk() {
    fileInput.value = '';
    fileInput.click();
  }

  async function takeFile(file) {
    if (!file || !model) return;
    hideAlert();
    tell('');
    if (isSound()) { tell(TELL.sound); return; } // 소리 모델은 파일을 받지 않는다
    const kind = fileKind(file);
    if (kind === 'video') await openVideo(file);
    else if (kind === 'image') await openPhoto(file);
    else showAlert(...FILE_ERRORS.unreadable);
  }

  async function openPhoto(file) {
    // 읽는 동안에는 하던 일(카메라 켜기·바꾸기, 앞 사진의 판정, 영상 열기)을 건드리지 않는다. 번호는 사진을 다 읽은 뒤에 올린다.
    // 그래서 깨진 사진은 알림만 띄우고 끝나며, 하던 일은 그대로 이어진다(먼저 번호를 올리면 하던 일이 반쯤 된 채로 버려진다).
    // 큰 사진을 읽는 사이에 카메라를 켜거나 다른 것을 넣었으면(번호가 달라졌거나 더 새로운 사진이 있다) 늦게 끝난 이 사진이 그 화면을 덮지 않는다.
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
    if (read !== photoRead || before !== token || !model || destroyed) { URL.revokeObjectURL(url); return; }
    const mine = ++token;
    stopSources();
    onEvent('source', {}); // 다른 사진이다. 앞 사진의 답을 붙잡고 있었다면 놓게 한다.
    try {
      const side = Math.min(1040, Math.min(img.naturalWidth, img.naturalHeight));
      const box = cropBox(img.naturalWidth, img.naturalHeight, side);
      photo.width = photo.height = side;
      photo.getContext('2d').drawImage(img, box.dx, box.dy, box.dw, box.dh);
      setMode('photo');
      refresh();
      const out = await model.predict(img, false);
      if (mine !== token) return;
      lastOut = out;
      show(out, true);
    } catch {
      if (mine === token) showAlert(...FILE_ERRORS.look);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // ---- 영상 파일: 소리 없이 한 번 재생하며 카메라와 같은 방식으로 계속 살핀다. 뒤집지 않는다.
  async function openVideo(file) {
    const mine = ++token;
    stopSources();
    if (mode !== 'idle') { setMode('idle'); refresh(); }
    resetReadout();
    const url = URL.createObjectURL(file); // 이 기기 안에서만 통하는 주소다. 닫을 때 stopSources 가 놓아 준다.
    videoUrl = url;
    video.muted = true;
    video.loop = false;
    const ok = await new Promise((resolve) => {
      const done = (v) => { clearTimeout(timer); video.removeEventListener('loadeddata', onData); video.removeEventListener('error', onBad); resolve(v); };
      const onData = () => done(video.videoWidth > 0 && video.videoHeight > 0);
      const onBad = () => done(false);
      const timer = setTimeout(() => done(false), 15000);
      video.addEventListener('loadeddata', onData);
      video.addEventListener('error', onBad);
      whenDrawn(mine);
      video.src = url;
    });
    if (mine !== token || destroyed) return; // 그사이 다른 것을 넣었다. 이 주소는 그때 이미 놓였다.
    if (!ok) {
      stopSources();
      refresh();
      showAlert(...FILE_ERRORS.video);
      return;
    }
    setMode('video');
    refresh(); resetReadout();
    if (document.hidden) { resumeVideo = true; return; }
    try { await video.play(); } catch { if (mine === token) { refresh(); lastSceneVerdict(); } /* 자동 재생이 막히면 첫 장면을 판정해 두고, '이어 보기'를 눌러 시작한다 */ }
  }

  // 첫 그림이 화면에 나오기 전에 영상을 옮겨 그리면 빈 그림이 된다(켜자마자 멈춘 때). 나온 것을 확인하고 나서 정지 장면을 판정한다.
  let drawnFor = 0; // 첫 그림이 나온 영상의 token
  function whenDrawn(mine) {
    const drawn = () => { if (mine !== token) return; drawnFor = mine; if (mode === 'video' && video.paused && !document.hidden) lastSceneVerdict(); };
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(drawn);
    else video.addEventListener('loadeddata', () => setTimeout(drawn, 200), { once: true }); // 알려 주지 않는 브라우저에서는 조금 기다린다
  }

  const toggleVideo = () => { if (video.paused) video.play().catch(() => {}); else video.pause(); };
  function restartVideo() {
    resetReadout();
    video.currentTime = 0;
    video.play().catch(() => {});
    if (!video.paused) startLoop(); // 재생 중에 누르면 play 이벤트가 다시 오지 않는다
  }

  // 멈췄거나 끝난 영상의 지금 장면을 사진처럼 한 번 판정한다. 예측 고리가 돌지 않는 동안 화면이 '살펴보고 있습니다'에 머물지 않게 한다.
  // 그사이 영상이 다시 돌거나 다른 것을 넣었으면, 또는 더 새로운 판정을 시작했으면 늦게 끝난 이 판정은 버린다.
  // 같은 장면은 한 번만 예측한다. 기준선을 끄는 동안에는 그 확률을 새 기준선에 다시 대어 볼 뿐이다.
  let stillRead = 0;
  let still = null; // 마지막으로 살핀 정지 장면 { mine, at, out }. out 이 없으면 아직 살피는 중이다.
  async function judgeStill() {
    if (!model || mode !== 'video' || !(video.paused || video.ended) || video.readyState < 2) return;
    if (drawnFor !== token || video.seeking) return; // 아직 볼 그림이 없다. 첫 그림이 나오거나 장면이 다 옮겨지면 그때 다시 부른다.
    const mine = token;
    const at = video.currentTime;
    if (still && still.mine === mine && still.at === at) {
      if (still.out) show(still.out, true);
      return; // 살피는 중이면 끝날 때 그때의 기준선으로 판정한다
    }
    const read = ++stillRead;
    const scene = { mine, at, out: null };
    still = scene;
    try {
      const out = await model.predict(video, false);
      if (mine !== token || read !== stillRead || mode !== 'video' || !(video.paused || video.ended) || video.currentTime !== at) { if (still === scene) still = null; return; }
      scene.out = out;
      show(out, true);
    } catch { if (still === scene) still = null; /* 정지 화면을 못 읽으면 쪽지 없이 둔다. '처음부터'를 누르면 다시 살핀다. */ }
  }
  // 끝까지 봤거나 멈췄는데 아직 판정이 없으면(아주 짧은 영상, 답이 나오기 전에 누른 멈춤) 지금 장면을 사진처럼 한 번 판정해 남긴다.
  function lastSceneVerdict() {
    if (verdictKey === 'none') judgeStill();
  }

  // 영상의 재생 상태는 영상이 알리는 대로 따른다(단추 말고 브라우저나 기기가 멈추는 경우도 있다).
  video.addEventListener('play', () => { if (mode === 'video') { startLoop(); refresh(); } });
  video.addEventListener('pause', () => { if (mode === 'video') { stopLoop(); judge.pause(); absence.pause(); refresh(); if (!document.hidden) lastSceneVerdict(); } });
  // 장면을 옮기는 중에 멈췄으면(처음부터를 누르자마자 멈춤) 장면이 다 온 뒤에 판정한다.
  video.addEventListener('seeked', () => { if (mode === 'video' && video.paused && !video.ended && !document.hidden) lastSceneVerdict(); });
  video.addEventListener('ended', () => { if (mode === 'video') { stopLoop(); refresh(); lastSceneVerdict(); } });
  video.addEventListener('error', () => { if (mode === 'video') { stopToIdle(); showAlert(...FILE_ERRORS.video); } });

  // ---- 끌어다 놓기와 붙여 넣기
  const hasFiles = (dt) => Array.from(dt?.types ?? []).includes('Files');
  const canTake = () => Boolean(model) && mode !== 'loading' && mode !== 'error';
  function setDrop(on) {
    clearTimeout(dropTimer);
    dropHint.hidden = !on;
    if (on) el.dataset.drop = 'on'; else delete el.dataset.drop;
    if (on) dropTimer = setTimeout(() => setDrop(false), 900); // 끌던 것이 창 밖으로 나가 버린 경우
  }
  // 페이지 어디에 떨어뜨려도 브라우저가 그 파일을 새로 열지 않게 막는다. 글자 입력 칸으로 글을 끌어오는 것은 그대로 둔다.
  function onDragOver(e) {
    const files = hasFiles(e.dataTransfer);
    if (!files && isEditable(e.target)) return;
    e.preventDefault();
    const here = e.target instanceof Node && el.contains(e.target) && canTake() && !isSound(); // 소리 모델은 놓을 자리를 보이지 않는다
    if (e.dataTransfer) e.dataTransfer.dropEffect = here ? 'copy' : 'none';
    setDrop(here && files);
  }
  function onDragLeave(e) {
    // 끌던 것이 브라우저 창 밖으로 나갔을 때만 표시를 거둔다(창 안에서 옮겨 다니는 동안에는 dragover 가 맡는다).
    if (e.clientX <= 0 || e.clientY <= 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight) setDrop(false);
  }
  function onDrop(e) {
    const dt = e.dataTransfer;
    const files = hasFiles(dt);
    if (!files && isEditable(e.target)) return;
    e.preventDefault();
    setDrop(false);
    if (!(e.target instanceof Node && el.contains(e.target)) || !canTake()) return;
    if (isSound()) { hideAlert(); tell(TELL.sound); return; }
    const file = pickFile(dt?.files);
    if (file) { takeFile(file); return; }
    // 웹 페이지에서 끌어온 그림은 주소만 온다. 그 주소로 요청을 보내지 않는다(다른 사이트와 통신하지 않는다).
    const types = Array.from(dt?.types ?? []);
    hideAlert();
    tell(types.includes('text/uri-list') || types.includes('text/html') ? TELL.fromWeb : TELL.notFile);
  }
  function onPaste(e) {
    if (isEditable(e.target) || !canTake()) return; // 링크 입력 칸에 붙여 넣는 것은 건드리지 않는다
    const cd = e.clipboardData;
    if (!cd) return;
    const file = pickFile(cd.files);
    if (file) { e.preventDefault(); takeFile(file); return; }
    if (isSound()) return; // 소리 모델에 글을 붙여 넣은 것은 모른 척한다
    if (cd.types?.length) { hideAlert(); tell(TELL.notPicture); }
  }

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = ''; // 같은 파일을 이어서 다시 골라도 알 수 있게 비워 둔다
    takeFile(file);
  });
  document.addEventListener('visibilitychange', onVisibility);
  document.addEventListener('dragover', onDragOver);
  document.addEventListener('dragleave', onDragLeave);
  document.addEventListener('drop', onDrop);
  document.addEventListener('paste', onPaste);
  window.addEventListener('resize', queueFit);
  const onHide = () => { if (mode === 'camera' || mode === 'video' || mode === 'mic' || micStarting) stopToIdle(); };
  window.addEventListener('pagehide', onHide);
  document.fonts?.ready.then(queueFit).catch(() => {});

  renderDogam();
  boot();
  fitWindow();

  return {
    el,
    setMin,
    destroy() {
      destroyed = true;
      token++;
      stopSources();
      clearTimeout(dropTimer);
      model?.dispose();
      model = null;
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('dragover', onDragOver);
      document.removeEventListener('dragleave', onDragLeave);
      document.removeEventListener('drop', onDrop);
      document.removeEventListener('paste', onPaste);
      window.removeEventListener('resize', queueFit);
      window.removeEventListener('pagehide', onHide);
      root.replaceChildren();
    },
  };
}
