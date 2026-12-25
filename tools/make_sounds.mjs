// 시험에 쓰는 소리를 직접 만든다. 녹음한 소리는 쓰지 않는다(사람 목소리도, 남의 소리도 없다): 사인파와 잡음, 무음뿐이다.
//   node tools/make_sounds.mjs [폴더]   세 파일을 폴더에 쓴다(폴더를 안 주면 임시 폴더). 저장소에는 넣지 않는다.
// 끝까지 누르는 시험(test/e2e.mjs)은 이 모듈로 그때그때 만들어 크로미움의 가짜 마이크(--use-file-for-fake-audio-capture)에 물린다.
// 크로미움은 파일이 끝나면 처음부터 다시 들려준다.
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RATE = 48000;
/** 시험용 모델(test/fake-model.mjs 의 toneModel)이 가르는 세 가지 높이(Hz) */
export const TONES = Object.freeze({ low: 440, high: 2000, odd: 3500 });

function mulberry32(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

/**
 * parts: [{ sec, tones: [Hz…], noise: 0~1, level: 0~1 }] 를 이어 붙인 16비트 모노 WAV.
 * noise 는 깔리는 흰 잡음의 크기(0 이면 완전한 무음), level 은 사인파 하나의 크기.
 */
export function wav(parts, seed = 7) {
  const rand = mulberry32(seed);
  const total = parts.reduce((n, p) => n + Math.round(p.sec * RATE), 0);
  const pcm = new Int16Array(total);
  let at = 0;
  for (const { sec, tones = [], noise = 0, level = 0.25 } of parts) {
    const n = Math.round(sec * RATE);
    const edge = Math.min(n / 2, RATE * 0.01); // 딱 소리가 나지 않게 0.01초 동안 키우고 줄인다
    for (let i = 0; i < n; i++) {
      const fade = Math.min(1, i / edge, (n - 1 - i) / edge);
      let v = noise ? (rand() * 2 - 1) * noise : 0;
      for (const hz of tones) v += fade * level * Math.sin(2 * Math.PI * hz * (at + i) / RATE);
      pcm[at + i] = Math.round(Math.max(-1, Math.min(1, v)) * 32767);
    }
    at += n;
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.byteLength, 4); head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36); head.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([head, Buffer.from(pcm.buffer)]);
}

const HUSH = 0.004; // 조용한 방에 깔린 잡음
export const SOUNDS = {
  /** 조용함 → 낮은 삐 → 조용함 → 높은 삐 → 조용함 → 모델이 헷갈리는 소리 → 조용함. 한 바퀴 17초. */
  tour: () => wav([
    { sec: 3, noise: HUSH }, { sec: 2, noise: HUSH, tones: [TONES.low] },
    { sec: 3, noise: HUSH }, { sec: 2, noise: HUSH, tones: [TONES.high] },
    { sec: 3, noise: HUSH }, { sec: 2.5, noise: HUSH, tones: [TONES.odd] },
    { sec: 1.5, noise: HUSH },
  ]),
  /** 조용한 가운데 0.4초짜리 짧은 삐 한 번. 한 바퀴 8초. */
  blip: () => wav([{ sec: 3, noise: HUSH }, { sec: 0.4, noise: HUSH, tones: [TONES.low] }, { sec: 4.6, noise: HUSH }]),
  /** 낮은 삐가 끊이지 않는다(화면을 찍을 때). */
  steady: () => wav([{ sec: 4, noise: HUSH, tones: [TONES.low] }]),
  /** 완전한 무음(꺼진 마이크, 음소거). */
  silence: () => wav([{ sec: 2 }]),
};

/** 폴더에 소리 파일을 쓰고 이름 → 경로를 돌려준다. */
export async function writeSounds(dir, names = Object.keys(SOUNDS)) {
  const out = {};
  await mkdir(dir, { recursive: true });
  for (const name of names) { out[name] = join(dir, `${name}.wav`); await writeFile(out[name], SOUNDS[name]()); }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] ? resolve(process.argv[2]) : await mkdtemp(join(tmpdir(), 'ssmo-sounds-'));
  const files = await writeSounds(dir);
  for (const [name, path] of Object.entries(files)) console.log(`${name}: ${path}`);
}
