import { test } from 'node:test';
import assert from 'node:assert/strict';

// sound.ts registers its unlock listeners at import time, so stub the browser globals first.
const win = new EventTarget();
let oscillators = 0;
const node = () => ({ connect: (n: unknown) => n, start() {}, stop() {}, frequency: {}, gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} } });
class FakeAudioContext {
  state: 'suspended' | 'running' = 'suspended';
  currentTime = 0;
  destination = {};
  resume() { this.state = 'running'; return Promise.resolve(); }
  createOscillator() { oscillators++; return node(); }
  createGain() { return node(); }
}
Object.assign(globalThis, { window: win, AudioContext: FakeAudioContext });

test('chime is silent until the first user gesture, then plays three beeps', async () => {
  const { playAlertChime } = await import('./sound');
  playAlertChime();
  assert.equal(oscillators, 0);
  win.dispatchEvent(new Event('pointerdown'));
  playAlertChime();
  assert.equal(oscillators, 3);
});
