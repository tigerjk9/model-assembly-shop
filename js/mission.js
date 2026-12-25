// 찾기 미션의 진행: 무엇을 찾았고 무엇이 남았는지, 얼마나 걸렸는지. 화면을 모르는 순수 모듈(node --test 로 시험한다).
// 진행은 값으로만 다룬다(함수는 받은 것을 고치지 않고 새 값을 돌려준다). 어디에도 저장하지 않는다.

/**
 * 찾을 것 목록으로 빈 진행을 만든다. 목록의 값은 답을 가리키는 열쇠다(화면은 답의 자리 번호를 쓴다).
 * 이름표가 같은 답이 둘이어도 자리가 다르면 따로 센다. 그래야 목록의 줄 수와 '찾은 것 n / m'이 어긋나지 않는다.
 */
export function createProgress(keys) {
  return { targets: [...new Set(keys)], found: [], startedAt: null, doneAt: null };
}

/** 시간을 재기 시작한다(카메라나 마이크를 처음 켠 때, 사진을 처음 넣은 때). 이미 재고 있으면 그대로다. */
export function begin(p, t) {
  return p.startedAt === null && p.targets.length > 0 ? { ...p, startedAt: t } : p;
}

/**
 * 답 하나가 기준선을 넘었다. 돌려주는 것: { progress, fresh, done }
 * fresh: 이번에 처음 찾았다(도장을 찍는다). done: 이 답으로 모두 찾았다.
 * 목록에 없는 답(배경 소음)과 이미 찾은 답, 다 끝난 뒤의 답은 아무것도 바꾸지 않는다.
 */
export function stamp(p, label, t) {
  if (p.doneAt !== null || !p.targets.includes(label) || p.found.includes(label)) return { progress: p, fresh: false, done: false };
  const found = [...p.found, label];
  const done = found.length === p.targets.length;
  return { progress: { ...p, found, startedAt: p.startedAt ?? t, doneAt: done ? t : null }, fresh: true, done };
}

export const remaining = (p) => p.targets.length - p.found.length;
export const isDone = (p) => p.doneAt !== null;
/** 걸린 시간(ms). 아직 안 끝났으면 null. */
export const elapsed = (p) => (p.doneAt === null || p.startedAt === null ? null : Math.max(0, p.doneAt - p.startedAt));

/** 걸린 시간을 읽기 쉬운 말로: 9초, 1분 5초, 12분. 1초보다 짧아도 1초라고 적는다. */
export function elapsedText(ms) {
  const s = Math.max(1, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  if (m === 0) return `${s}초`;
  return s % 60 === 0 ? `${m}분` : `${m}분 ${s % 60}초`;
}
