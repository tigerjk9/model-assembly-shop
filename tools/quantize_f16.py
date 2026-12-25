# tfjs 그래프 모델의 float32 가중치를 float16 으로 줄인다(tfjs 가 읽는 형식 그대로: quantization.dtype = "float16").
# 쓰는 법: python3 -I quantize_f16.py <원본 폴더> <새 폴더>
import json, os, sys
import numpy as np
src, dst = sys.argv[1], sys.argv[2]
os.makedirs(dst, exist_ok=True)
m = json.load(open(os.path.join(src, 'model.json')))
out = bytearray(); n32 = n16 = 0
for g in m['weightsManifest']:
    buf = b''.join(open(os.path.join(src, p), 'rb').read() for p in g['paths'])
    off = 0
    for w in g['weights']:
        size = int(np.prod(w['shape'])) if w['shape'] else 1
        if w['dtype'] == 'float32' and 'quantization' not in w:
            a = np.frombuffer(buf, dtype='<f4', count=size, offset=off); off += size * 4
            h = a.astype('<f2')
            assert np.isfinite(h).all(), w['name']
            out += h.tobytes(); w['quantization'] = {'dtype': 'float16'}; n32 += size * 4; n16 += size * 2
        elif w['dtype'] == 'int32':
            out += buf[off:off + size * 4]; off += size * 4
        else:
            raise SystemExit(f"모르는 형식 {w['dtype']} {w.get('quantization')}")
    assert off == len(buf), (off, len(buf))
SH = 4 * 1024 * 1024
paths = []
k = (len(out) + SH - 1) // SH
for i in range(k):
    p = f'group1-shard{i + 1}of{k}.bin'; paths.append(p)
    open(os.path.join(dst, p), 'wb').write(out[i * SH:(i + 1) * SH])
ws = [w for g in m['weightsManifest'] for w in g['weights']]
m['weightsManifest'] = [{'paths': paths, 'weights': ws}]
json.dump(m, open(os.path.join(dst, 'model.json'), 'w'), separators=(',', ':'))
print('float32', n32, '-> float16', n16, 'total', len(out), 'shards', k, 'model.json', os.path.getsize(os.path.join(dst, 'model.json')))
