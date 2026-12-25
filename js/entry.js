// 들머리(index.html): 첫 화면의 예시 기계와 '내 모델 넣어 보기'. 링크가 쓸 수 있는 모델이면 조립 화면(make.html)으로 넘긴다.

import { EXAMPLE, LIMITS } from './spec.js';
import { ModelError, fetchMetadata, tmBase } from './model.js';
import { mountMachine } from './machine.js';

mountMachine(document.getElementById('machine'), EXAMPLE, { headingLevel: 2, exampleHref: 'run.html' });

const form = document.getElementById('entry-form');
const input = document.getElementById('entry-link');
const button = document.getElementById('entry-go');
const status = document.getElementById('entry-status');
const BUTTON_TEXT = button.textContent;

function say(text, isError) {
  status.textContent = text;
  status.classList.toggle('is-error', Boolean(isError));
  status.hidden = !text;
  if (isError) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
}

form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (button.disabled) return;
  const pasted = input.value;
  if (!pasted.trim()) { say('티처블 머신 공유 링크를 먼저 붙여 넣어 주세요.', true); input.focus(); return; }
  const found = tmBase(pasted);
  if (!found) { say(new ModelError('not-tm').message, true); input.focus(); return; }

  button.disabled = true;
  button.textContent = '모델을 확인하고 있습니다';
  say('', false);
  try {
    const meta = await fetchMetadata(found.base);
    if (meta.labels.length > LIMITS.items) throw new ModelError('too-many');
    location.href = `make.html#tm=${found.id}`; // 조립 화면의 ① 이 이 모델로 채워진 채 열린다
  } catch (e) {
    say(e instanceof ModelError ? e.message : new ModelError('bad-model').message, true);
    input.focus();
  } finally {
    button.disabled = false;
    button.textContent = BUTTON_TEXT;
  }
});

input.addEventListener('input', () => { if (!status.hidden) say('', false); });
