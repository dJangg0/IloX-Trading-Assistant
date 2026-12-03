import { verifyToken } from '@clerk/backend';

/** Resolves a bearer token to a stable user id, or null when the token is missing, invalid or expired. */
export interface AuthVerifier {
  verify(token: string): Promise<string | null>;
}

/** Verifies Clerk session JWTs (signature, expiry, issuer) and returns the Clerk user id (`sub`). */
export class ClerkAuthVerifier implements AuthVerifier {
  constructor(
    private readonly secretKey: string,
    private readonly authorizedParties?: string[],
  ) {
    if (!secretKey) throw new Error('ClerkAuthVerifier requires CLERK_SECRET_KEY');
  }

  async verify(token: string): Promise<string | null> {
    try {
      const result = await verifyToken(token, {
        secretKey: this.secretKey,
        ...(this.authorizedParties?.length ? { authorizedParties: this.authorizedParties } : {}),
      });
      const sub = (result.data as { sub?: unknown } | undefined)?.sub;
      return typeof sub === 'string' && sub.length > 0 ? sub : null;
    } catch {
      return null;
    }
  }
}

/** Extracts the token from `Authorization: Bearer <token>`. */
export function bearerToken(header: unknown): string | null {
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}
