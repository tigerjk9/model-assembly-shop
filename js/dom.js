// 작은 DOM 도우미. 화면에 넣는 글은 언제나 글자 그대로(textContent) 들어간다. innerHTML 은 어디서도 쓰지 않는다.

/** h('p', { class: 'x', text: '글' }, 자식…). on 으로 시작하는 속성은 이벤트, true 는 빈 속성, false·null·undefined 는 건너뛴다. */
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}
