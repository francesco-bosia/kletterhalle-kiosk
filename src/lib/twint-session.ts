/**
 * TWINT Checkout Session state engine. The kiosk shows the session URL as a
 * QR code and never navigates; the customer's phone hosts the payment on
 * Stripe. This module is the server side of that poll: it observes session
 * state, runs fulfillment server-side on `paid` (idempotent and mutexed in
 * fulfillment.ts, reconcile sweep as backstop), and expires abandoned
 * sessions on cancel. SDK-free interface mirrors terminal-payment.ts so
 * tests need no Stripe SDK.
 */
import type { FulfillmentOutcome } from '@/lib/fulfillment';

/** Client-facing states; the UI maps these to i18n strings. */
export type TwintSessionState =
  | { state: 'waiting' }
  | { state: 'succeeded' }
  | { state: 'expired' };

export type TwintCancelResult = { state: 'canceled' | 'succeeded' };

/** Minimal Stripe surface — mirrors StripeTerminalClient/StripeFulfillmentClient. */
export interface StripeTwintClient {
  checkout: {
    sessions: {
      retrieve(id: string): Promise<{
        id: string;
        payment_status: string; // 'unpaid' | 'paid' | 'no_payment_required'
        status: string | null; // 'open' | 'complete' | 'expired'
        metadata: Record<string, string> | null;
      }>;
      expire(id: string): Promise<unknown>;
    };
  };
}

/**
 * One poll step. Retrieve first (metadata guard + unpaid fast path — no
 * fulfillment-store claim while the customer is still deciding), and only
 * hand a PAID session to the injected fulfiller, mapping its outcome the
 * same way api/terminal/state does for card.
 */
export async function getTwintSessionState(
  stripe: StripeTwintClient,
  sessionId: string,
  fulfill: (sessionId: string) => Promise<FulfillmentOutcome>
): Promise<TwintSessionState> {
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  if (session.metadata?.paymentMethod !== 'twint') {
    throw new Error(`session ${sessionId} is not a TWINT session`);
  }
  if (session.payment_status === 'paid') {
    const outcome = await fulfill(sessionId);
    // needs-attention = paid but the receipt failed to build/print. The
    // customer's money IS captured — never block the success screen (same
    // stance as the card side, where getPaymentState returns 'succeeded'
    // off the PI status regardless of fulfillment outcome).
    if (outcome === 'fulfilled' || outcome === 'already-fulfilled' || outcome === 'needs-attention') {
      return { state: 'succeeded' };
    }
    return { state: 'waiting' }; // in-progress / failed → transient, sweep retries
  }
  if (session.status === 'expired') return { state: 'expired' };
  return { state: 'waiting' };
}

/**
 * Best-effort expire so a backed-out QR can't be paid afterwards. Stripe
 * rejects expire on a non-open session; that rejection is information, not
 * an error: the session either completed (customer paid in the race window
 * → 'succeeded') or was already expired. On any uncertainty default to
 * 'canceled' (no ticket) — the reconcile sweep still fulfills a
 * genuinely-paid session as a backstop.
 */
export async function cancelTwintSession(
  stripe: StripeTwintClient,
  sessionId: string
): Promise<TwintCancelResult> {
  try {
    await stripe.checkout.sessions.expire(sessionId);
    return { state: 'canceled' };
  } catch {
    try {
      const session = await stripe.checkout.sessions.retrieve(sessionId);
      if (session.payment_status === 'paid' || session.status === 'complete') {
        return { state: 'succeeded' };
      }
    } catch (retrieveErr) {
      console.error(`TWINT cancel: could not determine state of ${sessionId}:`, retrieveErr);
    }
    return { state: 'canceled' };
  }
}
