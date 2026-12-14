// In-app alert chime via Web Audio (no asset). Browsers only allow audio after a user gesture,
// so the context is created/resumed on the first tap and reused afterwards.
let ctx: AudioContext | null = null;

function unlock() {
  if (typeof AudioContext === 'undefined') return;
  ctx ??= new AudioContext();
  void ctx.resume();
}
if (typeof window !== 'undefined') {
  // touchend/click count as activation on iOS WebKit; pointerdown alone does not.
  for (const type of ['pointerdown', 'touchend', 'click', 'keydown']) window.addEventListener(type, unlock, { passive: true });
}

/** Three rising beeps. Silent until the user has interacted with the page once. */
export function playAlertChime(): void {
  if (!ctx) return;
  // iOS can leave the context 'interrupted' after backgrounding; resume without waiting for another tap.
  if (ctx.state !== 'running') void ctx.resume();
  if (ctx.state !== 'running') return;
  const t0 = ctx.currentTime;
  [880, 1100, 1320].forEach((freq, i) => {
    const osc = ctx!.createOscillator();
    const gain = ctx!.createGain();
    const start = t0 + i * 0.18;
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.4, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.15);
    osc.connect(gain).connect(ctx!.destination);
    osc.start(start);
    osc.stop(start + 0.16);
  });
}
