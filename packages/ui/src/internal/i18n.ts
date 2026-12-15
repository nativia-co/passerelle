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

export const COPY: Record<Lang, Copy> = {
  fr: {
    paying: 'Paiement à',
    from: 'Depuis',
    reference: 'Référence',
    via: 'Par',
    expiresIn: (t) => `Expire dans ${t}`,
    resend: 'Renvoyer la demande',
    neverPin: 'Votre code secret se saisit uniquement sur votre téléphone, jamais sur une page web.',
    status: {
      pending: 'Validez le paiement sur votre téléphone.',
      unconfirmed: "Nous attendons la confirmation de l'opérateur. Ne payez pas une seconde fois : le marchand sera prévenu dès qu'elle arrive.",
      succeeded: 'Paiement reçu. Vous pouvez fermer cette page.',
      failed: "Le paiement n'a pas abouti. Aucun argent n'a été débité.",
      expired: 'La demande a expiré. Demandez-en une nouvelle au marchand.',
    },
    crossing: { idle: '', pending: 'En attente du client', unconfirmed: 'Confirmation en attente', succeeded: 'Payé', failed: 'Échec', expired: 'Expiré' },
    instructions: {
      mtn_momo: 'Une demande MoMo arrive sur votre téléphone. Validez-la avec votre code secret MoMo.',
      orange_money: 'Terminez le paiement sur la page Orange Money qui s’est ouverte, en suivant ses étapes.',
      wave: 'Ouvrez l’application Wave pour valider, ou scannez le code affiché par Wave.',
      mpesa: 'Une fenêtre M-Pesa s’affiche sur votre téléphone. Saisissez-y votre code M-Pesa.',
      default: 'Une demande de paiement arrive sur votre téléphone. Validez-la sur le téléphone.',
    },
  },
  en: {
    paying: 'Paying',
    from: 'From',
    reference: 'Reference',
    via: 'Via',
    expiresIn: (t) => `Expires in ${t}`,
    resend: 'Send the request again',
    neverPin: 'Your PIN is typed on your phone only, never on a web page.',
    status: {
      pending: 'Confirm the payment on your phone.',
      unconfirmed: 'We are waiting for the operator to confirm. Do not pay again: the merchant will be told as soon as it arrives.',
      succeeded: 'Payment received. You can close this page.',
      failed: 'The payment did not go through. No money was taken.',
      expired: 'This request expired. Ask the merchant for a new one.',
    },
    crossing: { idle: '', pending: 'Waiting for the customer', unconfirmed: 'Awaiting confirmation', succeeded: 'Paid', failed: 'Failed', expired: 'Expired' },
    instructions: {
      mtn_momo: 'A MoMo request is arriving on your phone. Approve it with your MoMo PIN.',
      orange_money: 'Finish the payment on the Orange Money page that opened, following its steps.',
      wave: 'Open the Wave app to approve, or scan the code shown by Wave.',
      mpesa: 'An M-Pesa prompt appears on your phone. Enter your M-Pesa PIN there.',
      default: 'A payment request is arriving on your phone. Approve it on the phone.',
    },
  },
};
