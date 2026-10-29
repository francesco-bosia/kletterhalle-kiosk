import { NextRequest, NextResponse } from 'next/server';
import { getStripe } from '@/lib/stripe';
import { fulfillCheckoutSession } from '@/lib/fulfillment';
import { cancelTwintSession, type StripeTwintClient } from '@/lib/twint-session';

/**
 * POST /api/payments/twint-cancel { sessionId } → { state: 'canceled' | 'succeeded' }
 *
 * Best-effort expire of the Checkout Session behind the on-screen QR when
 * the customer backs out. 'succeeded' = the customer paid in the race
 * window before the kiosk cancelled — the kiosk treats it as success
 * (mirror of /api/terminal/cancel). Separate from terminal/cancel because
 * that route's contract is reader-shaped ({ busy } + grace semantics).
 */
export async function POST(request: NextRequest) {
  try {
    const { sessionId } = await request.json();
    if (typeof sessionId !== 'string' || !sessionId.startsWith('cs_')) {
      return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
    }
    const stripe = getStripe();
    const result = await cancelTwintSession(
      stripe as unknown as StripeTwintClient,
      sessionId
    );
    if (result.state === 'succeeded') {
      void fulfillCheckoutSession(stripe, sessionId); // idempotent, mutexed, sweep-backstopped
    }
    return NextResponse.json(result);
  } catch (error) {
    console.error('TWINT cancel error:', error);
    return NextResponse.json({ state: 'canceled' }); // best-effort: never block the kiosk
  }
}
