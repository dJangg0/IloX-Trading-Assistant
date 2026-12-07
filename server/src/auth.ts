import { verifyToken } from '@clerk/backend';

/** Resolves a bearer token to a stable user id, or null when the token is missing, invalid or expired. */
export interface AuthVerifier {
  verify(token: string): Promise<string | null>;
}

/**
 * Verifies Clerk session JWTs (signature, expiry, `azp`) and returns the Clerk user id (`sub`).
 * `jwtKey` (the instance's PEM public key) verifies without fetching JWKS from Clerk; tests use it.
 */
export class ClerkAuthVerifier implements AuthVerifier {
  constructor(
    private readonly secretKey: string,
    private readonly authorizedParties?: string[],
    private readonly jwtKey?: string,
  ) {
    if (!secretKey) throw new Error('ClerkAuthVerifier requires CLERK_SECRET_KEY');
  }

  async verify(token: string): Promise<string | null> {
    try {
      // The exported verifyToken resolves to the JWT claims themselves and throws on any failure.
      // (It is not the `{ data, errors }` shape of Clerk's internal helper.)
      const claims = await verifyToken(token, {
        secretKey: this.secretKey,
        ...(this.jwtKey ? { jwtKey: this.jwtKey } : {}),
        ...(this.authorizedParties?.length ? { authorizedParties: this.authorizedParties } : {}),
      });
      const sub: unknown = claims.sub;
      if (typeof sub === 'string' && sub.length > 0) return sub;
      this.logRejection(new Error('token has no subject (sub) claim'));
      return null;
    } catch (err) {
      this.logRejection(err);
      return null;
    }
  }

  private lastRejection = '';

  /** Logs why Clerk rejected a token (never the token itself). Repeats of the same reason are logged once. */
  private logRejection(err: unknown): void {
    const e = err as { reason?: unknown; message?: unknown };
    const reason = typeof e?.reason === 'string' ? e.reason : 'unknown';
    const message = typeof e?.message === 'string' ? e.message : String(err);
    const line = `[auth] Clerk rejected session token: ${reason}: ${message}`;
    if (line === this.lastRejection) return;
    this.lastRejection = line;
    console.warn(line);
  }
}

/** Extracts the token from `Authorization: Bearer <token>`. */
export function bearerToken(header: unknown): string | null {
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}
