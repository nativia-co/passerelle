# Operator logos — not covered by the Apache License

`src/internal/brand-logos.generated.ts` (and the `dist` file built from it) embeds the logos of
mobile money operators. They are trademarks of their owners, **not** part of Passerelle's Apache 2.0
licence, and are shipped only so that customers can recognise the payment method they choose
(nominative use). They are the same tiles as in the Android, Flutter and iOS SDKs.

| Operator | Owner | Source |
| --- | --- | --- |
| MTN MoMo | MTN Group | Wikimedia Commons, `File:MTN 2022 logo.svg` |
| Orange Money | Orange SA | Wikimedia Commons, `File:Orange logo.svg` |
| M-Pesa | Safaricom PLC / Vodacom Group | Wikimedia Commons, `File:M-PESA LOGO-01.svg` |
| Wave | Wave Mobile Money | wave.com (site icon) |
| Airtel Money | Bharti Airtel | Simple Icons (`airtel`) |

Moov Money has no logo here: it shows Passerelle's neutral mark in its colour.

Use them only to show the payment method, follow each owner's brand guidelines, and do not suggest
that the owner endorses your product. To hide them, set `marks="neutral"` on `pas-operator` (or on
`pas-checkout`, which passes it down).
