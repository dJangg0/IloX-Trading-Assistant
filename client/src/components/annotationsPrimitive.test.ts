import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutLabels, logicalAt, type Label } from './annotationsPrimitive';

test('logicalAt snaps inside the data and extrapolates past either end', () => {
  const times = [3600, 7200, 10_800]; // 1h bars
  assert.equal(logicalAt(times, 3600), 0);
  assert.equal(logicalAt(times, 7500), 1); // a 5m time lands on its 1h bar
  assert.equal(logicalAt(times, 10_800 + 7200), 4);
  assert.equal(logicalAt(times, 0), -1);
});

test('layoutLabels: rays move down past others, boxes stay, overlapping faded labels drop', () => {
  const l = (over: Partial<Label>): Label => ({ text: '', color: '', faded: false, nudge: true, left: 0, top: 100, w: 50, ...over });
  const box = l({ text: 'box', nudge: false });
  const ray = l({ text: 'ray' });
  const old = l({ text: 'old', faded: true });
  const out = layoutLabels([ray, old, box]);
  assert.deepEqual(out.map((x) => x.text), ['box', 'ray']);
  assert.equal(box.top, 100);
  assert.equal(ray.top, 118); // PILL_H 16 + gap 2
});
