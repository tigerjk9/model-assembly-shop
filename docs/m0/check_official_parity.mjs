import { createRequire } from 'module'; import http from 'http'; import fs from 'fs'; import path from 'path';
const { chromium } = createRequire(process.env.NODE_TOOLS || '/opt/node-tools/')('playwright');
const root = path.resolve('site'); const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg' };
const srv = http.createServer((q, r) => { const p = path.join(root, decodeURIComponent(q.url.split('?')[0])); const f = p.endsWith('/') ? p + 'index.html' : p; fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); r.end(); } else { r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); r.end(d); } }); }).listen(8766);
const ref = JSON.parse(fs.readFileSync('site/ref.json'));
const b = await chromium.launch({ proxy: { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } });
// 쓰는 법: node check_official_parity.mjs <모델 ID 또는 공유 링크> [...]  (비교할 모델은 인자로 준다. 남의 모델 ID 는 저장소에 적어 두지 않는다)
const ids = process.argv.slice(2).map(s => s.replace(/\/+$/, '').split('/').pop());
if (!ids.length) { console.error('쓰는 법: node check_official_parity.mjs <모델 ID 또는 공유 링크> [...]'); process.exit(1); }
for (const id of ids) {
  for (const style of [true]) { const base = `https://teachablemachine.withgoogle.com/models/${id}/`;
    const ctx = await b.newContext({ ignoreHTTPSErrors: false }); const pg = await ctx.newPage(); const msgs = [];
    pg.on('console', m => { if (['error', 'warning'].includes(m.type())) msgs.push(m.type() + ': ' + m.text().slice(0, 200)); }); pg.on('pageerror', e => msgs.push('pageerror: ' + e.message.slice(0, 200)));
    await pg.goto('http://localhost:8766/'); await pg.addScriptTag({ url: 'run.js' }); await pg.evaluate(s => { window.TMSTYLE = s; }, style);
    let neu;
    try {
      neu = await pg.evaluate(async ([base, items]) => { const meta = await (await fetch(base + 'metadata.json')).json(); const r = await evalModel(base + 'model.json', items, 'photo'); return { meta, r }; }, [base, ref.items]);
    } catch (e) { console.log('\n##', base, 'FAIL', e.message.split('\n')[0].slice(0, 200), [...new Set(msgs)].slice(0, 3)); await ctx.close(); continue; }
    // 옛 공식 라이브러리(tfjs 1.3.1 + tmImage 0.8.5)로 같은 사진
    const pg2 = await ctx.newPage(); await pg2.goto('http://localhost:8766/old.html');
    const old = await pg2.evaluate(async ([base, items]) => { const m = await tmImage.load(base + 'model.json', base + 'metadata.json'); const out = []; for (const it of items) { const img = new Image(); img.src = `photos/${it.n}${it.ext}`; await img.decode(); const p = await m.predict(img); out.push(p.map(x => x.probability)); } return { n: m.getTotalClasses(), out, v: tf.version.tfjs }; }, [base, ref.items]);
    let same = 0, maxd = 0; neu.r.out.forEach((p, i) => { const o = old.out[i]; maxd = Math.max(maxd, ...p.map((v, k) => Math.abs(v - o[k]))); if (p.indexOf(Math.max(...p)) === o.indexOf(Math.max(...o))) same++; });
    const sums = neu.r.out.map(p => p.reduce((a, c) => a + c, 0));
    console.log('\n##', base, style ? '[공식과 같은 자르기]' : '[고품질 줄이기]', '\n labels', JSON.stringify(neu.meta.labels), 'imageSize', neu.meta.imageSize, 'tm', neu.meta.tmVersion, '\n 새(4.22) vs 옛 공식(' + old.v + '): 답 일치', `${same}/${ref.items.length}`, '최대 확률 차', maxd.toExponential(2), '| 합', Math.min(...sums).toFixed(4), Math.max(...sums).toFixed(4), `| load ${neu.r.tLoad.toFixed(0)}ms`, neu.r.backend, msgs.length ? [...new Set(msgs)].slice(0, 3) : '');
    await ctx.close();
  }
}
await b.close(); srv.close();
