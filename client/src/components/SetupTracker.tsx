import type { CSSProperties } from 'react';
import { CHART } from '../lib/chartColors';
import type { Formation, StepStatus } from '../lib/formation';
import { STRATEGY_INFO } from '../lib/strategyInfo';
import type { StrategyId } from '../lib/types';

const SR: Record<StepStatus, string> = { done: 'Done', active: 'Now', pending: 'Not yet', failed: 'Failed' };

/** Where the setup is: headline, focus and the strategy's steps lit up by formation(). */
export function SetupTracker({ strategy, formation }: { strategy: StrategyId; formation: Formation }) {
  const steps = STRATEGY_INFO[strategy].steps;
  return (
    <div className="tracker" style={{ '--on': CHART.entry, '--done': CHART.up, '--failed': CHART.stop, '--line': CHART.border } as CSSProperties}>
      {(formation.headline || formation.focus) && (
        <p className="tracker__head">
          {formation.headline && <strong>{formation.headline}</strong>}
          {formation.focus && <span className="tracker__focus">{formation.focus}</span>}
        </p>
      )}
      <ol className="tracker__steps" aria-label="Setup steps">
        {steps.map((step, i) => {
          const s = formation.steps[i] ?? { status: 'pending' as const, note: null };
          return (
            <li key={step.title} className={`tracker__step is-${s.status}`} aria-current={s.status === 'active' ? 'step' : undefined}>
              <span className="tracker__dot" aria-hidden="true">
                {s.status === 'done' ? '✓' : s.status === 'failed' ? '✕' : i + 1}
              </span>
              <span className="tracker__body">
                <span className="tracker__title">
                  <span className="tracker__sr">{SR[s.status]}: </span>
                  {step.title}
                </span>
                <span className="tracker__detail">{step.detail}</span>
                {s.note && <span className="tracker__note">{s.note}</span>}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
