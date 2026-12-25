import { createRequire } from 'module'; import http from 'http'; import fs from 'fs'; import path from 'path';
const { chromium, devices } = createRequire(process.env.NODE_TOOLS || '/opt/node-tools/')('playwright');
const root = path.resolve('site'); const srv = http.createServer((q, r) => { const p = path.join(root, decodeURIComponent(q.url.split('?')[0])); const f = p.endsWith('/') ? p + 'index.html' : p; fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); r.end(); } else { r.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html' : f.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' }); r.end(d); } }); }).listen(8767);
const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
for (const name of ['Desktop Chrome', 'Pixel 7']) {
  const ctx = await b.newContext({ ...devices[name], permissions: ['camera'] }); const pg = await ctx.newPage(); const msgs = [];
  pg.on('console', m => { if (m.type() === 'error') msgs.push(m.text().slice(0, 160)); }); pg.on('pageerror', e => msgs.push(e.message.slice(0, 160)));
  await pg.goto('http://localhost:8767/');
  const r = await pg.evaluate(async () => {
    const model = await tf.loadLayersModel('sample/model.json');
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    const v = document.createElement('video'); v.playsInline = true; v.muted = true; v.srcObject = stream; await v.play();
    const c = document.createElement('canvas'); c.width = c.height = 224; const g = c.getContext('2d');
    const step = () => { const w = v.videoWidth, h = v.videoHeight, sc = 224 / Math.min(w, h), sw = Math.ceil(w * sc), sh = Math.ceil(h * sc); g.drawImage(v, ~~((sw - 224) / 2) * -1, ~~((sh - 224) / 2) * -1, sw, sh); const y = tf.tidy(() => model.predict(tf.browser.fromPixels(c).toFloat().div(127).sub(1).expandDims(0))); const p = y.dataSync(); y.dispose(); return Array.from(p); };
    step(); const t0 = performance.now(); let n = 0, last; while (performance.now() - t0 < 3000) { last = step(); n++; await new Promise(r => requestAnimationFrame(r)); }
    const mem = tf.memory().numTensors; stream.getTracks().forEach(t => t.stop());
    return { video: [v.videoWidth, v.videoHeight], fps: (n / 3).toFixed(1), last: last.map(x => x.toFixed(3)), tensors: mem, backend: tf.getBackend() };
  });
  console.log(name, JSON.stringify(r), msgs);
  await ctx.close();
}
await b.close(); srv.close();
