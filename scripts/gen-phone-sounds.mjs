#!/usr/bin/env node
// Synthesises the sign-in screen's phone sounds (no third-party audio) and
// writes them as 16-bit mono WAVs to the web and mobile sound folders (the mobile app ships only the three it plays).
//   node scripts/gen-phone-sounds.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RATE = 44100;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const MOBILE = new Set(['phone-flip-open', 'phone-flip-close', 'phone-ring-cell']);
/** Nothing plays it. It is still synthesised: the noise generator is seeded once, so leaving it out would change the sounds made after it. */
const NOT_SHIPPED = new Set(['phone-dial']);
/** [folder, the sounds that go there (null = all)] */
const OUT = [
  [join(root, 'apps/web/public/sounds'), null],
  [join(root, 'apps/mobile/assets/sounds'), MOBILE],
];

let seed = 7;
const noise = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return (seed / 0x7fffffff) * 2 - 1;
};

function buffer(secs) {
  return new Float32Array(Math.ceil(secs * RATE));
}

/** Short filtered-noise click with a resonant body: the building block of clunks and ratchets. */
function click(buf, at, { gain = 0.6, decay = 0.012, tone = 1800, body = 0.5 } = {}) {
  const start = Math.floor(at * RATE);
  const len = Math.floor(decay * 8 * RATE);
  let lp = 0;
  for (let i = 0; i < len && start + i < buf.length; i++) {
    const t = i / RATE;
    const env = Math.exp(-t / decay);
    lp += 0.35 * (noise() - lp);
    const s = lp * (1 - body) + Math.sin(2 * Math.PI * tone * t) * body;
    buf[start + i] += s * env * gain;
  }
}

function thud(buf, at, { gain = 0.7, freq = 140, decay = 0.05 } = {}) {
  const start = Math.floor(at * RATE);
  const len = Math.floor(decay * 6 * RATE);
  for (let i = 0; i < len && start + i < buf.length; i++) {
    const t = i / RATE;
    const f = freq * (1 + 0.6 * Math.exp(-t / 0.01));
    buf[start + i] += Math.sin(2 * Math.PI * f * t) * Math.exp(-t / decay) * gain;
  }
}

/** Rotary dial returning: a ratchet of ticks that slows slightly at the end. */
function dialReturn() {
  const buf = buffer(0.9);
  let t = 0.02;
  for (let i = 0; i < 12; i++) {
    click(buf, t, { gain: 0.45, decay: 0.004, tone: 2600, body: 0.35 });
    t += 0.055 + i * 0.002;
  }
  click(buf, t + 0.02, { gain: 0.6, decay: 0.01, tone: 900, body: 0.6 });
  return buf;
}

/** A single detent tick, played while the finger drags the dial round. */
function dialTick() {
  const buf = buffer(0.06);
  click(buf, 0.002, { gain: 0.35, decay: 0.003, tone: 3000, body: 0.3 });
  return buf;
}

function pickUp() {
  const buf = buffer(0.35);
  click(buf, 0.0, { gain: 0.5, decay: 0.008, tone: 1200, body: 0.4 });
  thud(buf, 0.005, { gain: 0.35, freq: 220, decay: 0.03 });
  click(buf, 0.07, { gain: 0.3, decay: 0.006, tone: 2200, body: 0.3 });
  return buf;
}

function hangUp() {
  const buf = buffer(0.5);
  thud(buf, 0.0, { gain: 0.8, freq: 120, decay: 0.07 });
  click(buf, 0.0, { gain: 0.6, decay: 0.012, tone: 700, body: 0.6 });
  // the bell inside gives a faint ping when the cradle drops
  for (let i = 0; i < buf.length; i++) {
    const t = i / RATE;
    buf[i] += Math.sin(2 * Math.PI * 1150 * t) * Math.exp(-t / 0.12) * 0.06;
  }
  return buf;
}

function flipOpen() {
  const buf = buffer(0.3);
  click(buf, 0.0, { gain: 0.35, decay: 0.005, tone: 2400, body: 0.3 });
  click(buf, 0.11, { gain: 0.6, decay: 0.009, tone: 1500, body: 0.5 });
  return buf;
}

function flipClose() {
  const buf = buffer(0.25);
  click(buf, 0.0, { gain: 0.7, decay: 0.012, tone: 900, body: 0.55 });
  thud(buf, 0.0, { gain: 0.3, freq: 260, decay: 0.025 });
  return buf;
}

/** Electromechanical bell: two bursts of a hammer striking two gongs. */
function ringBell() {
  const buf = buffer(2.2);
  const bursts = [0, 1.1];
  for (const b of bursts) {
    for (let k = 0; k < 18; k++) {
      const at = b + k / 20; // ~20 strikes per second
      const start = Math.floor(at * RATE);
      for (let i = 0; i < 0.25 * RATE && start + i < buf.length; i++) {
        const t = i / RATE;
        const env = Math.exp(-t / 0.08);
        const s =
          Math.sin(2 * Math.PI * 1046 * t) * 0.5 +
          Math.sin(2 * Math.PI * 1318 * t) * 0.35 +
          Math.sin(2 * Math.PI * 2793 * t) * 0.12 * Math.exp(-t / 0.02);
        buf[start + i] += s * env * 0.16;
      }
    }
  }
  return buf;
}

/** Early-2000s handset ringtone: a short square-wave tune played twice. */
function ringCell() {
  const buf = buffer(2.0);
  const notes = [
    [1319, 0.12],
    [1175, 0.12],
    [740, 0.24],
    [831, 0.24],
    [1109, 0.12],
    [988, 0.12],
    [587, 0.24],
  ];
  let at = 0;
  for (let rep = 0; rep < 2; rep++) {
    for (const [f, d] of notes) {
      const start = Math.floor(at * RATE);
      for (let i = 0; i < d * RATE * 0.9 && start + i < buf.length; i++) {
        const t = i / RATE;
        const sq = Math.sin(2 * Math.PI * f * t) > 0 ? 1 : -1;
        const env = Math.min(1, t / 0.004) * Math.min(1, (d * 0.9 - t) / 0.01);
        buf[start + i] += sq * env * 0.12;
      }
      at += d * 0.55;
    }
    at += 0.12;
  }
  return buf;
}

function wav(samples) {
  const data = Buffer.alloc(samples.length * 2);
  let peak = 0;
  for (const s of samples) peak = Math.max(peak, Math.abs(s));
  const norm = peak > 0.95 ? 0.95 / peak : 1;
  samples.forEach((s, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s * norm)) * 32767), i * 2));
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const sounds = {
  'phone-dial': dialReturn(),
  'phone-tick': dialTick(),
  'phone-pickup': pickUp(),
  'phone-hangup': hangUp(),
  'phone-flip-open': flipOpen(),
  'phone-flip-close': flipClose(),
  'phone-ring-bell': ringBell(),
  'phone-ring-cell': ringCell(),
};

for (const [dir, only] of OUT) {
  mkdirSync(dir, { recursive: true });
  for (const [name, buf] of Object.entries(sounds)) if (!NOT_SHIPPED.has(name) && (!only || only.has(name))) writeFileSync(join(dir, `${name}.wav`), wav(buf));
}
console.log(`wrote sounds to`, OUT.map(([d]) => d).join(', '));
