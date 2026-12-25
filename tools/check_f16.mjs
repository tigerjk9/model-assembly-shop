// 앱에 실은 탐지 모델(16비트로 줄인 것, lib/coco-ssd/)이 원본(32비트)과 같은 답을 내는지 견준다: node tools/check_f16.mjs [원본 폴더]
// 원본은 저장소에 싣지 않는다. 폴더를 안 주면 원본 6개 파일을 임시 폴더에 내려받고(curl), 해시가 docs/TASTE.md 에 적은 것과 같은지 먼저 본다.
// 그다음 직접 그린 그림(test/fixtures/*.png)마다 두 모델을 돌려 상자 수, 이름, 점수 차, 상자 자리 차를 적는다.
// 이름이나 상자 수가 다르거나 점수 차가 0.02 를 넘으면 종료 코드 1.
// 모델을 다시 만드는 법: python3 tools/quantize_f16.py <원본 폴더> lib/coco-ssd
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ROOT, startServer } from '../test/server.mjs';

const require = createRequire(process.env.NODE_TOOLS || '/opt/node-tools/');
const { chromium } = require('playwright');
const BASE = 'https://storage.googleapis.com/tfjs-models/savedmodel/ssdlite_mobilenet_v2/';
export const ORIGINAL = {
  'model.json': '3770b2528339b1e3340cb74360e1e40401816b009779aeb8d0cce3a4353ea3a9',
  'group1-shard1of5': '0e7af0f713e98521252321f7f84892c31cefccccec3ac64c84e5065b75ed5646',
  'group1-shard2of5': '74cc6cfc2c4510c9cd81b8ad4cebf6f6a8f305119bb365ce0eb96276da38519a',
  'group1-shard3of5': '50383033f893eae136392a403e8f70ade5efd90867df5695c4ca5ac640e14f38',
  'group1-shard4of5': 'd856dc534c780068bbf6c666ce1516df2c8433d87578aa31fcdf197de7058cc2',
  'group1-shard5of5': '3d356f1fb6dfca6af78c56db34d9326706d0196e303f9de6b04f236ca79ed309',
};

let dir = process.argv[2] ? resolve(process.argv[2]) : null;
if (!dir) {
  dir = await mkdtemp(join(tmpdir(), 'ssmo-coco-orig-'));
  for (const name of Object.keys(ORIGINAL)) execFileSync('curl', ['-fsSL', '--retry', '3', '-o', join(dir, name), BASE + name]);
  console.log(`원본을 받은 곳: ${dir}`);
}
for (const [name, want] of Object.entries(ORIGINAL)) {
  const got = createHash('sha256').update(await readFile(join(dir, name))).digest('hex');
  if (got !== want) { console.log(`원본 ${name} 의 해시가 다릅니다: ${got}`); process.exit(1); }
}
console.log('원본 6개 파일의 해시가 적어 둔 것과 같습니다.');

const images = (await readdir(join(ROOT, 'test', 'fixtures'))).filter((f) => f.endsWith('.png')).sort();
const srv = await startServer();
const browser = await chromium.launch();
const page = await browser.newPage();
page.setDefaultTimeout(0);
await page.route('**/__orig/*', (route) => route.fulfill({ path: join(dir, new URL(route.request().url()).pathname.split('/').pop()) }));
await page.goto(`${srv.url}index.html`);
const rows = await page.evaluate(async (images) => {
  const { ensureTf } = await import('./js/model.js');
  const { loadDetector } = await import('./js/detect.js');
  const { NAMES_KO } = await import('./js/coco-names.js');
  const tf = await ensureTf();
  const orig = await loadDetector('/__orig/model.json', { tf, names: NAMES_KO });
  const ours = await loadDetector('lib/coco-ssd/model.json', { tf, names: NAMES_KO });
  const out = [];
  for (const name of images) {
    const img = new Image(); img.src = `test/fixtures/${name}`; await img.decode();
    for (const minScore of [0.5, 0.3]) {
      const a = await orig.detect(img, { maxBoxes: 20, minScore });
      const b = await ours.detect(img, { maxBoxes: 20, minScore });
      const same = a.length === b.length && a.every((d, i) => d.id === b[i].id);
      let score = 0; let box = 0;
      if (same) a.forEach((d, i) => { score = Math.max(score, Math.abs(d.score - b[i].score)); for (const k of ['x', 'y', 'w', 'h']) box = Math.max(box, Math.abs(d.box[k] - b[i].box[k])); });
      out.push({ name, minScore, same, score, box, orig: a.map((d) => `${d.name} ${d.score.toFixed(3)}`), ours: b.map((d) => `${d.name} ${d.score.toFixed(3)}`) });
    }
  }
  orig.dispose(); ours.dispose();
  return { out, backend: tf.getBackend() };
}, images);
await Promise.race([browser.close(), new Promise((r) => setTimeout(r, 4000))]);
await srv.close();

let bad = 0;
for (const min of [0.5, 0.3]) {
  const list = rows.out.filter((r) => r.minScore === min);
  const boxes = list.reduce((n, r) => n + r.orig.length, 0);
  const boxesOurs = list.reduce((n, r) => n + r.ours.length, 0);
  const diff = list.filter((r) => !r.same);
  const score = Math.max(0, ...list.map((r) => r.score));
  const box = Math.max(0, ...list.map((r) => r.box));
  console.log(`기준 ${min}: 그림 ${list.length}장, 상자 원본 ${boxes}개 / 실은 것 ${boxesOurs}개, 이름이나 수가 다른 그림 ${diff.length}장, 점수 차 최대 ${score.toFixed(6)}, 상자 자리 차 최대 ${box.toFixed(6)}`);
  for (const r of diff) console.log(`  다름 ${r.name}: 원본 [${r.orig.join(', ')}] / 실은 것 [${r.ours.join(', ')}]`);
  if (diff.length || score > 0.02) bad++;
}
for (const r of rows.out.filter((r) => r.minScore === 0.3 && r.orig.length)) console.log(`  ${r.name.padEnd(18)} 원본 [${r.orig.join(', ')}]  실은 것 [${r.ours.join(', ')}]`);
console.log(`계산 장치 ${rows.backend}`);
console.log(bad ? '원본과 다른 곳이 있습니다.' : '실은 모델이 원본과 같은 답을 냅니다(점수 차 0.02 이내).');
process.exit(bad ? 1 : 0);
