// 판정: 프레임마다 흔들리는 확률을 시간 기준 지수 평균으로 고르게 한 뒤,
// 가장 높은 답이 기준선 위에서 잠깐 버텨야 답으로 인정한다. 화면을 모르는 순수 모듈.

/**
 * min: 기준선, tau: 지수 평균 시정수(ms), hold: 기준선 위에서 버텨야 하는 시간(ms), margin: 되돌이 여유,
 * unsureAfter: 기준선 위의 답이 하나도 없는 채로 이만큼 이어져야 '모름'으로 바꾼다(ms),
 * unsureMax: 새 답이 올라오는 것처럼 보여도 이 시간 안에 확정되지 않으면 '모름'으로 바꾼다(ms).
 */
export const JUDGE_DEFAULTS = Object.freeze({ min: 0.9, tau: 300, hold: 400, margin: 0.05, unsureAfter: 500, unsureMax: 1500 });

/**
 * 소리 모델의 계수. 소리는 약 0.5초마다 한 창씩 오고, 창 하나가 이미 약 1초를 들은 결과다.
 * 그래서 평균을 사실상 끄고(tau 80ms: 0.5초 뒤의 창은 99.8% 반영), 기준선을 넘은 창 하나로 답을 낸다(hold 0).
 * 기본 계수(tau 300, hold 400)로는 손뼉 같은 짧은 소리가 두 창 안에 지나가 버려 답이 영영 나오지 않는다.
 * '모름'은 기준선 위의 답이 없는 창이 두 번 이어질 때 낸다(unsureAfter 450: 창 간격 약 510ms 보다 조금 짧게).
 */
export const SOUND_JUDGE = Object.freeze({ tau: 80, hold: 0, unsureAfter: 450 });

export function argmax(arr) {
  let top = 0;
  for (let i = 1; i < arr.length; i++) if (arr[i] > arr[top]) top = i;
  return top;
}

/** 사진처럼 한 번만 볼 때: 바로 판정한다. */
export function judgeOnce(probs, min = JUDGE_DEFAULTS.min) {
  const top = argmax(probs);
  const conf = probs[top];
  return { smooth: probs.slice(), top, conf, verdict: conf >= min ? { kind: 'answer', index: top } : { kind: 'unsure', index: -1 } };
}

/**
 * 카메라나 영상처럼 이어서 볼 때.
 *
 * 답 A 를 보여 주다가 다른 답 B 로 넘어갈 때는 '모름'을 끼워 넣지 않는다. 고르게 한 값이 A 에서 B 로 옮겨 가는
 * 동안에는 어느 답도 기준선 위에 없지만, 방금 들어온 프레임은 이미 B 를 기준선 위로 가리키고 있다.
 * 그래서 '모름'은 방금 프레임까지 포함해 기준선 위의 답이 하나도 없는 상태가 unsureAfter 만큼 이어질 때만 낸다.
 * 그동안에는 앞의 답을 그대로 둔다. 다만 프레임마다 답이 튀기만 하고 확정되지 않으면 unsureMax 뒤에 '모름'으로 바꾼다.
 */
export function createJudge(options = {}) {
  const { min, tau, hold, margin, unsureAfter, unsureMax } = { ...JUDGE_DEFAULTS, ...options };
  let smooth = null;
  let lastT = null;
  let verdict = { kind: 'none', index: -1 };
  let cand = -1;
  let candSince = 0;
  let lowSince = null; // 처음부터 기준선 아래였던 시각(아직 아무 쪽지도 없을 때)
  let lostSince = null; // 보여 주던 답을 잃은 시각
  let rawLowSince = null; // 방금 프레임에서도 기준선 위의 답이 없어진 시각

  const clearTimers = () => { cand = -1; lowSince = null; lostSince = null; rawLowSince = null; };

  return {
    /** 처음부터 다시 본다. */
    reset() { smooth = null; lastT = null; verdict = { kind: 'none', index: -1 }; clearTimers(); },
    /** 예측이 끊겼다 이어질 때(탭이 가려졌다 돌아옴, 영상 멈춤): 시간 계산만 새로 시작하고 지금 답은 둔다. */
    pause() { lastT = null; clearTimers(); },
    get verdict() { return verdict; },
    push(probs, t) {
      if (!smooth || lastT === null || smooth.length !== probs.length) {
        smooth = Array.from(probs);
      } else {
        const a = 1 - Math.exp(-Math.max(0, t - lastT) / tau);
        for (let i = 0; i < smooth.length; i++) smooth[i] += a * (probs[i] - smooth[i]);
      }
      lastT = t;
      const top = argmax(smooth);
      const conf = smooth[top];

      if (conf >= min) {
        if (cand !== top) { cand = top; candSince = t; }
      } else {
        cand = -1;
      }
      if (cand !== -1 && t - candSince >= hold) verdict = { kind: 'answer', index: cand };

      if (verdict.kind === 'answer') {
        // 이미 낸 답은 기준선보다 margin 만큼 더 내려가야 잃은 것으로 본다(경계에서 깜빡이지 않게).
        const held = smooth[verdict.index] >= min - margin;
        if (held) {
          lostSince = null; rawLowSince = null;
        } else {
          if (lostSince === null) lostSince = t;
          if (probs[argmax(probs)] >= min) rawLowSince = null; // 방금 프레임은 어떤 답을 기준선 위로 가리킨다
          else if (rawLowSince === null) rawLowSince = t;
          const nothingFor = rawLowSince === null ? 0 : t - rawLowSince;
          if (conf < min && (nothingFor >= unsureAfter || t - lostSince >= unsureMax)) {
            verdict = { kind: 'unsure', index: -1 };
            lostSince = null; rawLowSince = null;
          }
        }
      } else if (verdict.kind === 'none') {
        if (conf < min) {
          if (lowSince === null) lowSince = t;
          if (t - lowSince >= hold) verdict = { kind: 'unsure', index: -1 };
        } else {
          lowSince = null;
        }
      }
      return { smooth: smooth.slice(), top, conf, verdict };
    },
  };
}
