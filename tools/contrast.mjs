// 명암비 표: css/style.css 의 색 값을 읽어 WCAG 명암비를 계산한다. node tools/contrast.mjs
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CSS = join(dirname(fileURLToPath(import.meta.url)), '..', 'css', 'style.css');

export function luminance(hex) {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.replace('#', '').slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
export async function readColors() {
  const css = await readFile(CSS, 'utf8');
  const out = {};
  for (const m of css.matchAll(/--(paper|ink|red|orange|yellow|green|teal|blue|purple|pink):\s*(#[0-9A-Fa-f]{6})/g)) out[m[1]] = m[2];
  return out;
}
/** [이름, 글자색, 바탕색, 명암비] 줄들. 화면에서 실제로 쓰는 조합만 잰다. */
export async function table() {
  const c = await readColors();
  const rows = [['잉크 글자 / 종이 바탕 (본문, 단추, 눈금)', c.ink, c.paper], ['종이 글자 / 잉크 바탕 (이름판, 주 단추)', c.paper, c.ink]];
  for (const name of ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink']) {
    rows.push([`종이 글자 / ${name} 바탕 (쪽지 머리, 찾은 도감 칸. 뒤집은 조합도 같은 값)`, c.paper, c[name]]);
  }
  return rows.map(([what, fg, bg]) => [what, fg, bg, ratio(fg, bg)]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [what, fg, bg, r] of await table()) console.log(`${r.toFixed(2).padStart(5)}:1  ${fg} on ${bg}  ${what}`);
}
