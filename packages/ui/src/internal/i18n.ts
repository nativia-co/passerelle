import { CHECKOUT_COPY, type CheckoutCopy } from './copy.generated.js';

/**
 * Customer facing copy, French first: most mobile money users we serve read French.
 * Developer facing components (dashboard, lists) stay in English, like the API.
 */
export type Lang = 'fr' | 'en';

export const lang = (value: string | undefined): Lang => (value?.toLowerCase().startsWith('en') ? 'en' : 'fr');

type Copy = {
  paying: string;
  from: string;
  reference: string;
  via: string;
  expiresIn: (time: string) => string;
  resend: string;
  neverPin: string;
  status: Record<'pending' | 'unconfirmed' | 'succeeded' | 'failed' | 'expired', string>;
  crossing: Record<'idle' | 'pending' | 'unconfirmed' | 'succeeded' | 'failed' | 'expired', string>;
  instructions: Record<string, string>;
};

/** Built from the generated messages (design/content/web-checkout.*.arb), so every platform reads one source. */
const build = (m: CheckoutCopy): Copy => ({
  paying: m.paying,
  from: m.from,
  reference: m.reference,
  via: m.via,
  expiresIn: m.expiresIn,
  resend: m.resend,
  neverPin: m.neverPin,
  status: {
    pending: m.statusPending,
    unconfirmed: m.statusUnconfirmed,
    succeeded: m.statusSucceeded,
    failed: m.statusFailed,
    expired: m.statusExpired,
  },
  crossing: {
    idle: '',
    pending: m.crossingPending,
    unconfirmed: m.crossingUnconfirmed,
    succeeded: m.crossingSucceeded,
    failed: m.crossingFailed,
    expired: m.crossingExpired,
  },
  instructions: {
    mtn_momo: m.instructionsMtnMomo,
    orange_money: m.instructionsOrangeMoney,
    wave: m.instructionsWave,
    mpesa: m.instructionsMpesa,
    default: m.instructionsDefault,
  },
});

export const COPY: Record<Lang, Copy> = { fr: build(CHECKOUT_COPY.fr), en: build(CHECKOUT_COPY.en) };
