import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signalTimeframes, strategyStatus } from './screens';
import { TIMEFRAMES, type MonitorView, type SignalDto, type StrategyMeta } from './types';

const meta = (id: StrategyMeta['id'], timeframes: StrategyMeta['timeframes']): StrategyMeta => ({
  id,
  label: id,
  experimental: false,
  timeframes,
  defaults: {},
});

test('signalTimeframes: own candles, narrowed by the server list; Bollinger any', () => {
  assert.deepEqual(signalTimeframes('bollinger_reversion', []), TIMEFRAMES);
  assert.deepEqual(signalTimeframes('orb', []), ['5m']);
  assert.deepEqual(signalTimeframes('donchian', [meta('donchian', ['15m', '1h'])]), ['15m', '1h']);
  assert.deepEqual(signalTimeframes('donchian', [meta('donchian', ['1h'])]), ['1h']);
  // Server disagrees completely: it decides what a monitor may use.
  assert.deepEqual(signalTimeframes('orb', [meta('orb', ['15m'])]), ['15m']);
});

const sig = (over: Partial<SignalDto>): SignalDto =>
  ({ id: 'x', ruleId: 'r', setupKey: 'k', stage: 'READY', side: 'LONG', expiresAtMs: 2_000, ...over }) as SignalDto;
const mon = (over: Partial<MonitorView> = {}): MonitorView => ({ fsmState: 'NEUTRAL', ...over }) as MonitorView;

test('strategyStatus: triggered side, then ready, then armed, then monitor count, else idle', () => {
  assert.deepEqual(strategyStatus([sig({ stage: 'TRIGGERED', side: 'SHORT' })], [], 1_000), { label: 'Triggered sell', tone: 'sell' });
  assert.deepEqual(strategyStatus([sig({})], [], 1_000), { label: 'Ready', tone: 'ready' });
  assert.deepEqual(strategyStatus([sig({})], [], 3_000), { label: 'Idle', tone: 'idle' }); // READY expired
  assert.deepEqual(strategyStatus([], [mon({ fsmState: 'ARMED_LOWER' })], 0), { label: 'Armed', tone: 'forming' });
  assert.deepEqual(strategyStatus([], [mon(), mon()], 0), { label: '2 monitors', tone: 'idle' });
});
