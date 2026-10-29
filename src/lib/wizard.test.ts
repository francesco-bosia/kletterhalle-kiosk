import { describe, it, expect } from 'vitest';
import { wizardReducer, createInitialState, isContinueDisabled } from './wizard';

describe('wizard penalty view', () => {
  it('defaults to the normal view', () => {
    expect(createInitialState().view).toBe('normal');
  });

  it('ENTER_PENALTY clears the cart and switches to the penalty view at step 1', () => {
    const start = {
      ...createInitialState(),
      step: 3 as const,
      cart: [
        { productId: 'adult', groupId: 'daily', labelIt: 'Adulti', labelEn: 'Adult', priceCents: 1600, quantity: 2 },
      ],
    };
    const next = wizardReducer(start, { type: 'ENTER_PENALTY' });
    expect(next.view).toBe('penalty');
    expect(next.step).toBe(1);
    expect(next.cart).toEqual([]);
  });

  it('EXIT_PENALTY clears the penalty line and restores the normal view', () => {
    const start = {
      ...createInitialState(),
      view: 'penalty' as const,
      cart: [
        { productId: 'penalty', groupId: 'penalty', labelIt: 'Penale', labelEn: 'Penalty', priceCents: 10000, quantity: 1 },
      ],
    };
    const next = wizardReducer(start, { type: 'EXIT_PENALTY' });
    expect(next.view).toBe('normal');
    expect(next.step).toBe(1);
    expect(next.cart).toEqual([]);
  });

  it('RESET_SESSION restores the normal view', () => {
    const start = { ...createInitialState(), view: 'penalty' as const };
    const next = wizardReducer(start, { type: 'RESET_SESSION' });
    expect(next.view).toBe('normal');
  });
});

describe('TWINT checkout session in payment state', () => {
  it('PAYMENT_STARTED stores checkoutSessionId and qrSvg and flips to paying', () => {
    const next = wizardReducer(createInitialState(), {
      type: 'PAYMENT_STARTED',
      paymentIntentId: '',
      clientSecret: '',
      checkoutSessionId: 'cs_test_123',
      qrSvg: '<svg/>',
    });
    expect(next.phase).toBe('paying');
    expect(next.payment.checkoutSessionId).toBe('cs_test_123');
    expect(next.payment.qrSvg).toBe('<svg/>');
  });

  it('PAYMENT_STARTED without session fields leaves them null (card path)', () => {
    const next = wizardReducer(createInitialState(), {
      type: 'PAYMENT_STARTED',
      paymentIntentId: 'pi_test_123',
      clientSecret: 'sec',
    });
    expect(next.payment.checkoutSessionId).toBeNull();
    expect(next.payment.qrSvg).toBeNull();
  });

  it('PAYMENT_SUCCEEDED can carry the checkout session id as the transaction id', () => {
    const start = wizardReducer(createInitialState(), {
      type: 'PAYMENT_STARTED',
      paymentIntentId: '',
      clientSecret: '',
      checkoutSessionId: 'cs_test_123',
      qrSvg: '<svg/>',
    });
    const next = wizardReducer(start, { type: 'PAYMENT_SUCCEEDED', transactionId: 'cs_test_123' });
    expect(next.phase).toBe('success');
    expect(next.payment.transactionId).toBe('cs_test_123');
  });

  it('RETRY_PAYMENT clears checkoutSessionId and qrSvg', () => {
    const start = wizardReducer(createInitialState(), {
      type: 'PAYMENT_STARTED',
      paymentIntentId: '',
      clientSecret: '',
      checkoutSessionId: 'cs_test_123',
      qrSvg: '<svg/>',
    });
    const next = wizardReducer(start, { type: 'RETRY_PAYMENT' });
    expect(next.payment.checkoutSessionId).toBeNull();
    expect(next.payment.qrSvg).toBeNull();
  });
});

describe('isContinueDisabled', () => {
  it('allows leaving the tickets step (step 1) with an empty cart', () => {
    expect(isContinueDisabled('normal', 1, 0)).toBe(false);
  });

  it('blocks leaving the shoes step (step 2) with an empty cart', () => {
    expect(isContinueDisabled('normal', 2, 0)).toBe(true);
  });

  it('allows leaving the shoes step (step 2) once the cart has a total', () => {
    expect(isContinueDisabled('normal', 2, 1600)).toBe(false);
  });

  it('blocks the penalty view while its total is zero', () => {
    expect(isContinueDisabled('penalty', 1, 0)).toBe(true);
  });

  it('allows the penalty view once its total is set', () => {
    expect(isContinueDisabled('penalty', 1, 10000)).toBe(false);
  });
});
