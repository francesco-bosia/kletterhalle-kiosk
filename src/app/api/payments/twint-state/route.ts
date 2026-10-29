import { NextRequest, NextResponse } from 'next/server';
import { getStripe } from '@/lib/stripe';
import { fulfillCheckoutSession } from '@/lib/fulfillment';
import { getTwintSessionState, type StripeTwintClient } from '@/lib/twint-session';

/**
 * GET /api/payments/twint-state?sessionId=cs_… → { state: 'waiting' | 'succeeded' | 'expired' }
 *
 * The kiosk's TWINT poll target while the QR is on screen (the kiosk never
 * navigates; the customer's phone hosts Stripe's checkout page). Runs
 * fulfillment server-side inside the poll — idempotent and mutexed in
 * fulfillment.ts, reconcile sweep as backstop — so printing never depends
 * on the customer's phone reaching any page of ours.
 */
export async function GET(request: NextRequest) {
  try {
    const sessionId = request.nextUrl.searchParams.get('sessionId');
    if (!sessionId || !sessionId.startsWith('cs_')) {
      return NextResponse.json({ error: 'invalid sessionId' }, { status: 400 });
    }
    const stripe = getStripe();
    const result = await getTwintSessionState(
      stripe as unknown as StripeTwintClient,
      sessionId,
      (id) => fulfillCheckoutSession(stripe, id)
    );
    return NextResponse.json(result);
  } catch (error) {
    console.error('TWINT state error:', error);
    return NextResponse.json({ error: 'twint-error' }, { status: 500 }); // client treats as transient
  }
}
