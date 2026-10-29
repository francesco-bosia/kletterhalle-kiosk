import { describe, it, expect, vi } from 'vitest';
import {
  getTwintSessionState,
  cancelTwintSession,
  type StripeTwintClient,
} from './twint-session';
import type { FulfillmentOutcome } from './fulfillment';

function fakeStripe(
  overrides: {
    session?: Partial<{
      id: string;
      payment_status: string;
      status: string | null;
      metadata: Record<string, string> | null;
    }>;
    expire?: () => Promise<unknown>;
  } = {}
): StripeTwintClient & { retrieve: ReturnType<typeof vi.fn>; expire: ReturnType<typeof vi.fn> } {
  const session = {
    id: 'cs_1',
    payment_status: 'unpaid',
    status: 'open',
    metadata: { paymentMethod: 'twint' },
    ...overrides.session,
  };
  const retrieve = vi.fn(async () => session);
  const expire = vi.fn(overrides.expire ?? (async () => ({})));
  return {
    retrieve,
    expire,
    checkout: { sessions: { retrieve, expire } },
  } as unknown as StripeTwintClient & { retrieve: ReturnType<typeof vi.fn>; expire: ReturnType<typeof vi.fn> };
}

const fulfill = vi.fn<(id: string) => Promise<FulfillmentOutcome>>();

describe('getTwintSessionState', () => {
  it('unpaid + open → waiting, fulfiller untouched', async () => {
    const stripe = fakeStripe();
    const result = await getTwintSessionState(stripe, 'cs_1', fulfill);
    expect(result).toEqual({ state: 'waiting' });
    expect(fulfill).not.toHaveBeenCalled();
  });

  it('paid + fulfilled → succeeded', async () => {
    const stripe = fakeStripe({ session: { payment_status: 'paid' } });
    fulfill.mockResolvedValueOnce('fulfilled');
    expect(await getTwintSessionState(stripe, 'cs_1', fulfill)).toEqual({ state: 'succeeded' });
  });

  it('paid + already-fulfilled → succeeded (poll idempotency)', async () => {
    const stripe = fakeStripe({ session: { payment_status: 'paid' } });
    fulfill.mockResolvedValueOnce('already-fulfilled');
    expect(await getTwintSessionState(stripe, 'cs_1', fulfill)).toEqual({ state: 'succeeded' });
  });

  it('paid + needs-attention → succeeded (captured money never blocks on print)', async () => {
    const stripe = fakeStripe({ session: { payment_status: 'paid' } });
    fulfill.mockResolvedValueOnce('needs-attention');
    expect(await getTwintSessionState(stripe, 'cs_1', fulfill)).toEqual({ state: 'succeeded' });
  });

  it.each(['in-progress', 'failed'] as const)(
    'paid + %s → waiting (transient; sweep retries)',
    async (outcome) => {
      const stripe = fakeStripe({ session: { payment_status: 'paid' } });
      fulfill.mockResolvedValueOnce(outcome);
      expect(await getTwintSessionState(stripe, 'cs_1', fulfill)).toEqual({ state: 'waiting' });
    }
  );

  it('unpaid + expired → expired, fulfiller untouched', async () => {
    const stripe = fakeStripe({ session: { status: 'expired' } });
    const result = await getTwintSessionState(stripe, 'cs_1', fulfill);
    expect(result).toEqual({ state: 'expired' });
    expect(fulfill).not.toHaveBeenCalled();
  });

  it.each([{}, { paymentMethod: 'card' }] as Array<Record<string, string>>)(
    'non-TWINT metadata (%j) rejects and never fulfills',
    async (metadata) => {
      const stripe = fakeStripe({ session: { metadata } });
      await expect(getTwintSessionState(stripe, 'cs_1', fulfill)).rejects.toThrow(
        'not a TWINT session'
      );
      expect(fulfill).not.toHaveBeenCalled();
    }
  );
});

describe('cancelTwintSession', () => {
  it('expire resolves → canceled, no retrieve', async () => {
    const stripe = fakeStripe();
    const result = await cancelTwintSession(stripe, 'cs_1');
    expect(result).toEqual({ state: 'canceled' });
    expect(stripe.retrieve).not.toHaveBeenCalled();
  });

  it.each([
    { payment_status: 'paid', status: 'complete' },
    { payment_status: 'unpaid', status: 'complete' },
  ])('expire rejects + retrieve shows %j → succeeded (paid-in-race)', async (session) => {
    const stripe = fakeStripe({ session, expire: async () => { throw new Error('not open'); } });
    expect(await cancelTwintSession(stripe, 'cs_1')).toEqual({ state: 'succeeded' });
  });

  it('expire rejects + retrieve shows unpaid/expired → canceled', async () => {
    const stripe = fakeStripe({
      session: { status: 'expired' },
      expire: async () => { throw new Error('not open'); },
    });
    expect(await cancelTwintSession(stripe, 'cs_1')).toEqual({ state: 'canceled' });
  });

  it('expire rejects + retrieve also throws → canceled, never throws', async () => {
    const stripe = fakeStripe({ expire: async () => { throw new Error('network'); } });
    (stripe.retrieve as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('network'));
    expect(await cancelTwintSession(stripe, 'cs_1')).toEqual({ state: 'canceled' });
  });
});
