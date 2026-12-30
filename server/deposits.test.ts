import { describe, expect, it, vi } from 'vitest';
import { agreedDepositPercent, DEFAULT_QUOTE_TERMS, depositAmounts } from '../shared/deposit';

const mail = vi.hoisted(() => vi.fn(async (_: any) => true));
vi.mock('./resendEmail', () => ({ sendResendEmail: mail }));
import { buildQuoteResponseEmail, notifyQuoteResponse } from './quoteResponseEmail';

describe('agreed deposit', () => {
  it.each([
    ['Payment terms: 50% deposit required before commencement. Balance due within 14 days.', 50],
    ['10 % deposit, then progress claims', 10],
    ['A deposit of 7.5% is payable', 7.5],
    ['Deposit: 5%. Retention 10%.', 5],
    ['Balance due in 14 days', null],
    ['10% deposit for stage 1 and 20% deposit for stage 2', null],
    ['0% deposit', null], ['150% deposit', null], ['', null], [undefined, null],
  ])('%s -> %s', (terms, expected) => expect(agreedDepositPercent(terms)).toBe(expected));

  it('starts new estimates at a 5% deposit', () => expect(agreedDepositPercent(DEFAULT_QUOTE_TERMS)).toBe(5));

  it('rounds to the cent and takes GST out of the inclusive amount', () => {
    expect(depositAmounts('14.60', 50)).toEqual({ total: '7.30', gst: '0.66' });
    expect(depositAmounts('0.05', 50)).toEqual({ total: '0.03', gst: '0.00' });
    expect(depositAmounts('9999999999.99', 12.5)).toEqual({ total: '1250000000.00', gst: '113636363.64' });
    expect(depositAmounts('1100', 10)).toEqual({ total: '110.00', gst: '10.00' });
  });
});

describe('contractor email', () => {
  const response = {
    to: 'tradie@example.test', action: 'accepted' as const, customer: '<b>Sam</b>', notes: '<img src=x>',
    snapshot: { estimate: { title: 'Bathroom', quoteNumber: 'KAI-1', total: '1100.00', quoteTerms: '10% deposit' }, items: [], sender: {} } as any,
  };
  it('escapes customer text and states the deposit', () => {
    const email = buildQuoteResponseEmail(response, 'https://kindai.au');
    expect(email.html).not.toContain('<b>Sam'); expect(email.html).not.toContain('<img src=x');
    expect(email.text).toContain('$110.00'); expect(email.text).toContain('https://kindai.au/quotes');
  });
  it('reports failure instead of throwing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('PUBLIC_APP_ORIGIN', 'https://kindai.au');
    expect(await notifyQuoteResponse(response)).toBe(true);
    mail.mockRejectedValueOnce(new Error('offline'));
    expect(await notifyQuoteResponse(response)).toBe(false);
    expect(await notifyQuoteResponse({ ...response, to: null })).toBe(false);
    vi.unstubAllEnvs(); vi.restoreAllMocks();
  });
});
