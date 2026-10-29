import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import { promises as fs } from 'fs';
import path from 'path';
import os from 'os';
import { FulfillmentStore } from '@/lib/fulfillment-store';
import { reconcileOnce, TWINT_EXPIRY_SECONDS, type StripeReconcileClient } from '@/lib/reconcile';
import type { FulfillmentOutcome, StripeFulfillmentClient } from '@/lib/fulfillment';

let dir: string;
let store: FulfillmentStore;
let fulfillSession: Mock<
  (stripe: StripeFulfillmentClient, id: string) => Promise<FulfillmentOutcome>
>;
let fulfillIntent: Mock<
  (stripe: StripeFulfillmentClient, id: string) => Promise<FulfillmentOutcome>
>;

const paidTwint = {
  id: 'cs_paid',
  payment_status: 'paid',
  status: 'complete',
  metadata: { paymentMethod: 'twint' },
};
const unpaidTwint = {
  id: 'cs_unpaid',
  payment_status: 'unpaid',
  status: 'complete',
  metadata: { paymentMethod: 'twint' },
};
const succeededCard = {
  id: 'pi_ok',
  status: 'succeeded',
  metadata: { paymentMethod: 'card' },
};
const failedCard = {
  id: 'pi_bad',
  status: 'requires_payment_method',
  metadata: { paymentMethod: 'card' },
};
const foreignPi = { id: 'pi_other', status: 'succeeded', metadata: {} };
const staleOpenTwint = {
  id: 'cs_stale_open',
  payment_status: 'unpaid',
  status: 'open',
  metadata: { paymentMethod: 'twint' },
};

// Returned by the fake for list({status:'open'}); each test mutates as needed.
let openSessions: Array<Record<string, unknown>>;

function fakeStripe(): StripeReconcileClient {
  return {
    checkout: {
      sessions: {
        list: vi.fn((params: { status: string }) => ({
          autoPagingToArray: async () =>
            params.status === 'open' ? openSessions : [paidTwint, unpaidTwint],
        })),
        expire: vi.fn(async () => ({})),
      },
    },
    paymentIntents: {
      list: vi.fn(() => ({
        autoPagingToArray: async () => [succeededCard, failedCard, foreignPi],
      })),
    },
  } as unknown as StripeReconcileClient;
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sweep-'));
  store = new FulfillmentStore(dir);
  openSessions = [];
  fulfillSession = vi.fn<
    (stripe: StripeFulfillmentClient, id: string) => Promise<FulfillmentOutcome>
  >(async () => 'fulfilled');
  fulfillIntent = vi.fn<
    (stripe: StripeFulfillmentClient, id: string) => Promise<FulfillmentOutcome>
  >(async () => 'fulfilled');
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('reconcileOnce', () => {
  it('fulfills only paid twint sessions and succeeded card PIs with our metadata', async () => {
    const stripe = fakeStripe();
    const result = await reconcileOnce(stripe, {
      store,
      fulfillSession,
      fulfillIntent,
    });
    expect(fulfillSession).toHaveBeenCalledTimes(1);
    expect(fulfillSession).toHaveBeenCalledWith(stripe, 'cs_paid');
    expect(fulfillIntent).toHaveBeenCalledTimes(1);
    expect(fulfillIntent).toHaveBeenCalledWith(stripe, 'pi_ok');
    expect(result.attempted).toBe(2);
  });

  it('skips ids already marked done', async () => {
    await store.claim('cs_paid');
    await store.markDone('cs_paid');
    await reconcileOnce(fakeStripe(), { store, fulfillSession, fulfillIntent });
    expect(fulfillSession).not.toHaveBeenCalled();
    expect(fulfillIntent).toHaveBeenCalledTimes(1);
  });

  it('lists with a 24h created lookback and status=complete for sessions', async () => {
    const stripe = fakeStripe();
    const before = Math.floor(Date.now() / 1000) - 24 * 60 * 60;
    await reconcileOnce(stripe, { store, fulfillSession, fulfillIntent });
    const sessionArgs = (stripe.checkout.sessions.list as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(sessionArgs.status).toBe('complete');
    expect(sessionArgs.created.gte).toBeGreaterThanOrEqual(before - 5);
    const piArgs = (stripe.paymentIntents.list as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(piArgs.created.gte).toBeGreaterThanOrEqual(before - 5);
  });
});

describe('reconcileOnce — stale open TWINT expiry (leg 3)', () => {
  it('expires stale open twint sessions and reports them', async () => {
    openSessions = [staleOpenTwint];
    const stripe = fakeStripe();
    const result = await reconcileOnce(stripe, { store, fulfillSession, fulfillIntent });
    expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith('cs_stale_open');
    expect(result.expired).toBe(1);
    // Fulfillment legs untouched — an open session is unpaid by definition.
    expect(fulfillSession).toHaveBeenCalledTimes(1);
  });

  it('filters server-side: status=open with created.lte = now − TWINT_EXPIRY_SECONDS', async () => {
    const stripe = fakeStripe();
    await reconcileOnce(stripe, { store, fulfillSession, fulfillIntent });
    const calls = (stripe.checkout.sessions.list as ReturnType<typeof vi.fn>).mock.calls;
    const openArgs = calls.find((c) => c[0].status === 'open')?.[0];
    expect(openArgs).toBeDefined();
    const cutoff = Math.floor(Date.now() / 1000) - TWINT_EXPIRY_SECONDS;
    expect(openArgs.created.lte).toBeGreaterThanOrEqual(cutoff - 5);
    expect(openArgs.created.lte).toBeLessThanOrEqual(cutoff + 5);
  });

  it('skips non-twint open sessions', async () => {
    openSessions = [{ ...staleOpenTwint, id: 'cs_open_card', metadata: { paymentMethod: 'card' } }];
    const stripe = fakeStripe();
    const result = await reconcileOnce(stripe, { store, fulfillSession, fulfillIntent });
    expect(stripe.checkout.sessions.expire).not.toHaveBeenCalled();
    expect(result.expired).toBe(0);
  });

  it('skips open sessions already marked done', async () => {
    await store.claim('cs_stale_open');
    await store.markDone('cs_stale_open');
    openSessions = [staleOpenTwint];
    const stripe = fakeStripe();
    const result = await reconcileOnce(stripe, { store, fulfillSession, fulfillIntent });
    expect(stripe.checkout.sessions.expire).not.toHaveBeenCalled();
    expect(result.expired).toBe(0);
  });

  it('an expire rejection is a lost race, not a failure', async () => {
    openSessions = [staleOpenTwint];
    const stripe = fakeStripe();
    (stripe.checkout.sessions.expire as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('Session is not open')
    );
    const result = await reconcileOnce(stripe, { store, fulfillSession, fulfillIntent });
    expect(result.expired).toBe(0);
    // Legs 1–2 still ran.
    expect(fulfillSession).toHaveBeenCalledTimes(1);
    expect(fulfillIntent).toHaveBeenCalledTimes(1);
  });
});
