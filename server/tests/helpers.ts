import type { AuthVerifier } from '../src/auth.js';

/** Test verifier: the bearer token IS the user id, except the literal "invalid". Never calls Clerk. */
export const fakeAuth: AuthVerifier = {
  async verify(token) {
    return token === 'invalid' ? null : token;
  },
};

export const ALICE = 'user_alice';
export const BOB = 'user_bob';

export const authHeader = (userId: string) => ({ authorization: `Bearer ${userId}` });

/** Deterministic PRNG so the simulated feed is stable across runs. */
export function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}
