import { afterEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { ConfigError, loadConfig } from '../src/config.js';
import { openDb, Repo } from '../src/db.js';
import { PushService, buildTestPayload } from '../src/pushService.js';

const base = { CLERK_SECRET_KEY: 'sk', VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' };

describe('VAPID_SUBJECT validation', () => {
  it('accepts mailto: and https:// contacts', () => {
    expect(loadConfig({ ...base, VAPID_SUBJECT: 'mailto:ops@bandalert.io' }).vapid.subject).toBe('mailto:ops@bandalert.io');
    expect(loadConfig({ ...base, VAPID_SUBJECT: 'https://bandalert.io' }).vapid.subject).toBe('https://bandalert.io');
  });

  it.each([undefined, '', 'ops@bandalert.io', 'mailto:a@example.com', 'https://localhost:3000'])(
    'throws in production for %s',
    (subject) => {
      expect(() => loadConfig({ ...base, NODE_ENV: 'production', VAPID_SUBJECT: subject })).toThrow(ConfigError);
    },
  );

  it('falls back with a warning outside production', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(loadConfig({ ...base }).vapid.subject).toMatch(/^mailto:/);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('PushService failure handling', () => {
  afterEach(() => vi.restoreAllMocks());

  function setup(error: { statusCode: number; body: string }) {
    const repo = new Repo(openDb(':memory:'));
    repo.upsertSubscription({ id: 's1', userId: 'u1', endpoint: 'https://fcm.googleapis.com/x', p256dh: 'p', auth: 'a', userAgent: null });
    vi.spyOn(webpush, 'sendNotification').mockRejectedValue(Object.assign(new Error('push failed'), error));
    const svc = new PushService(repo, { subject: 'mailto:ops@bandalert.io', ...webpush.generateVAPIDKeys() }, { warn() {}, error() {}, info() {} }, 0);
    return { repo, svc };
  }

  it('prunes on a VAPID key-mismatch 403', async () => {
    const { repo, svc } = setup({ statusCode: 403, body: 'the VAPID credentials in the authorization header do not correspond to the credentials used to create the subscriptions.' });
    const r = await svc.dispatch('u1', buildTestPayload(1));
    expect(r).toMatchObject({ sent: 0, failed: 0, pruned: 1 });
    expect(repo.listSubscriptionsFor('u1')).toHaveLength(0);
  });

  it('keeps the subscription on a BadJwtToken 403 and returns the reason', async () => {
    const { repo, svc } = setup({ statusCode: 403, body: '{"reason":"BadJwtToken"}' });
    const r = await svc.dispatch('u1', buildTestPayload(1));
    expect(r).toMatchObject({ sent: 0, failed: 1, pruned: 0 });
    expect(r.errors).toEqual(['403: {"reason":"BadJwtToken"}']);
    expect(repo.listSubscriptionsFor('u1')).toHaveLength(1);
  });

  it('returns no errors when there are no subscriptions', async () => {
    const { svc } = setup({ statusCode: 500, body: '' });
    expect((await svc.dispatch('nobody', buildTestPayload(1))).errors).toEqual([]);
  });
});
