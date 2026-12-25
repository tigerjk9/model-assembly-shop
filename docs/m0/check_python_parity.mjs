import { createRequire } from 'module'; import http from 'http'; import fs from 'fs'; import path from 'path';
const { chromium } = createRequire(process.env.NODE_TOOLS || '/opt/node-tools/')('playwright');
const root = path.resolve('site'); const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.bin': 'application/octet-stream' };
const srv = http.createServer((q, r) => { const p = path.join(root, decodeURIComponent(q.url.split('?')[0])); const f = p.endsWith('/') ? p + 'index.html' : p; fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); r.end(); } else { r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); r.end(d); } }); }).listen(8765);
const ref = JSON.parse(fs.readFileSync('site/ref.json'));
const b = await chromium.launch(); 
for (const backend of ['webgl']) {
  if (backend === 'wasm-skip') continue;
  const pg = await b.newPage(); const msgs = [];
  pg.on('console', m => { if (['error', 'warning'].includes(m.type())) msgs.push(m.type() + ': ' + m.text().slice(0, 160)); }); pg.on('pageerror', e => msgs.push('pageerror: ' + e.message.slice(0, 200)));
  await pg.goto('http://localhost:8765/'); await pg.addScriptTag({ url: 'run.js' }); await pg.evaluate(() => { window.TMSTYLE = true; });
  const ok = await pg.evaluate(async be => { const r = await tf.setBackend(be); await tf.ready(); return [r, tf.getBackend(), tf.version.tfjs]; }, backend);
  console.log('\n## backend', backend, JSON.stringify(ok));
  for (const mode of ['px', 'photo']) {
    const r = await pg.evaluate(([items, mode]) => evalModel('sample/model.json', items, mode), [ref.items, mode]);
    let same = 0, maxd = 0, worst = null; const flips = [];
    ref.items.forEach((it, i) => { const a = it.probs, p = r.out[i]; const d = Math.max(...a.map((v, k) => Math.abs(v - p[k]))); if (d > maxd) { maxd = d; worst = it.name; } const am = a.indexOf(Math.max(...a)), pm = p.indexOf(Math.max(...p)); if (am === pm) same++; else flips.push(`${it.dir}/${it.name} py=${a.map(v => v.toFixed(3))} js=${p.map(v => v.toFixed(3))}`); });
    console.log(mode, `답 일치 ${same}/${ref.items.length}`, '최대 확률 차', maxd.toExponential(2), worst, `| load ${r.tLoad.toFixed(0)}ms first ${r.tFirst.toFixed(0)}ms avg ${r.tAvg.toFixed(1)}ms`, r.inputs, r.outputs); flips.forEach(f => console.log('  FLIP', f));
  }
  if (msgs.length) console.log('messages:', [...new Set(msgs)].slice(0, 6));
  await pg.close();
}
await b.close(); srv.close();
