<div align="center">

<img src="https://nativia-co.github.io/passerelle/readme/banner.png" alt="Passerelle : une seule API pour le mobile money en Afrique. Un paiement de 15 000 FCFA reçu par MTN MoMo." width="100%">

<br>

**Fiabilité, liberté et un simulateur pour tout tester.**

Une infrastructure open source que vous hébergez vous-même pour intégrer le mobile money africain avec une seule API.<br>Connectez votre propre compte opérateur ou agrégateur. Sans intermédiaire et sans commission.

[![CI](https://github.com/nativia-co/passerelle/actions/workflows/ci.yml/badge.svg)](https://github.com/nativia-co/passerelle/actions/workflows/ci.yml)
[![Licence : Apache 2.0](https://img.shields.io/badge/licence-Apache%202.0-blue.svg)](LICENSE)
![Node 22+](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)
[![PRs bienvenues](https://img.shields.io/badge/PRs-bienvenues-brightgreen.svg)](CONTRIBUTING.md)

[English](README.md) · [Démarrage](#démarrage-rapide) · [Simulateur](#le-simulateur) · [Opérateurs](#opérateurs-et-agrégateurs) · [Design system](#design-system) · [Architecture](ARCHITECTURE.md) · [Contribuer](CONTRIBUTING.md) · [Guide connecteur](docs/fr/ecrire-un-connecteur.md)

</div>

---

## Pourquoi

Dans une grande partie de l'Afrique, les paiements se font avec un téléphone, pas avec une carte. Pourtant, intégrer le mobile money reste compliqué :

- chaque opérateur a sa propre API, son propre format de webhook et son propre environnement de test, selon le pays ;
- les environnements de test sont instables ou nécessitent un contrat marchand avant même de pouvoir écrire la première ligne de code ;
- les échecs silencieux, les doubles débits et le rapprochement des transactions peuvent mobiliser une équipe pendant des sprints entiers ;
- pour obtenir un contrat direct avec un opérateur, il faut une entreprise enregistrée, passer par une procédure KYC et attendre plusieurs semaines. Beaucoup de développeurs commencent donc avec un agrégateur et finissent par dépendre de son SDK.

**Passerelle** est une couche open source qui fait le lien entre votre application et les opérateurs. Vous utilisez une seule API ; Passerelle communique avec les opérateurs, directement ou via le compte agrégateur dont vous disposez déjà. Vous hébergez vous-même le logiciel : il ne détient jamais de fonds et ne prélève aucune commission.

**Développez gratuitement, passez en production avec les accès dont vous disposez.** Le simulateur vous permet de créer et de présenter une application complète, sans aucun contrat. Pour la production, connectez vos accès existants : un contrat direct avec MTN ou Orange, ou un compte agrégateur comme Flutterwave. Le jour où vous changez de fournisseur ou de mode d'accès, vous n'avez qu'un connecteur à remplacer, pas votre code.

### Pourquoi Passerelle, même avec un compte opérateur

1. **Tester ce que les environnements de test ne permettent pas.** Délais dépassés, réponses perdues, webhooks reçus en double, clients qui confirment tardivement : le simulateur reproduit tous ces cas à la demande. Ce sont précisément les situations qui peuvent coûter de l'argent en production.
2. **Ne pas avoir à réécrire les parties complexes.** L'idempotence, l'état « non confirmé », les webhooks signés et l'historique de chaque changement de statut sont déjà implémentés et testés.
3. **Ne pas dépendre d'un fournisseur.** Commencez avec un agrégateur, passez ensuite un contrat direct avec un opérateur ou ouvrez un nouveau pays : il suffit de changer de connecteur.
4. **Des interfaces de paiement prêtes à l'emploi** pour Android, iOS, Flutter, React Native et le web, accessibles et disponibles en français et en anglais.
5. **Une méthode commune** pour toute l'équipe, quel que soit l'opérateur.

Pour un petit projet avec un seul fournisseur, le SDK de ce fournisseur peut suffire. Passerelle devient particulièrement utile dès que vous avez besoin de paiements fiables, que vous travaillez dans plusieurs pays ou que vous souhaitez garder votre liberté de choix.

### Pour qui

En priorité, les développeurs et les petites équipes techniques de startups, PME et ONG africaines. Puis les fintechs qui souhaitent garder la maîtrise de leurs paiements.

### Ce que Passerelle ne fait pas

Passerelle ne répartit **pas** un paiement entre plusieurs fournisseurs et ne bascule **pas** automatiquement vers un autre en cas de panne. Chaque opérateur est associé à un seul connecteur : celui que vous avez configuré. C'est un choix délibéré. Le moteur reste ainsi simple à auditer et prévisible, tandis que vos contrats et vos flux financiers restent directement entre vous et vos fournisseurs.

Passerelle est toutefois open source (Apache 2.0) : vous êtes libre de développer votre propre orchestration multi-fournisseurs par-dessus, par exemple en regroupant plusieurs connecteurs derrière l'interface de connecteur. Cette fonctionnalité reste simplement en dehors du cœur du projet.

## Fonctionnalités

- **Une seule API** pour encaisser des paiements et effectuer des versements, avec des statuts et des codes d'échec normalisés.
- **Un simulateur local** pour tous les opérateurs, avec un tableau de bord : solde insuffisant, code secret incorrect, délai expiré, API opérateur instable, webhook reçu en double. Tout fonctionne hors ligne.
- **Des webhooks signés** (HMAC-SHA256, protection contre les rejeux), renvoyés pendant 72 heures tant que votre serveur ne répond pas `2xx`.
- **Des clés d'idempotence** : la clé et la transaction sont enregistrées avant l'appel à l'opérateur. Une requête renvoyée ou envoyée deux fois retourne donc la transaction initiale au lieu d'en créer une nouvelle, même si le serveur s'est arrêté entre-temps.
- **Le suivi automatique** de chaque transaction jusqu'à son statut final, sans jamais émettre deux événements finaux pour elle.
- **La réconciliation (proposition en cours d’évaluation, non encore acceptée)** : importez les relevés officiels des opérateurs, confrontez-les aux transactions et aux notifications, résolvez automatiquement les écarts de statut sûrs, puis traitez les cas par gravité et obtenez des rapports scellés et vérifiables. Voir [docs/reconciliation.md](docs/reconciliation.md).
- **La détection de l'opérateur** à partir du numéro de téléphone (Cameroun, Côte d'Ivoire et Kenya pour l'instant, les contributions pour d'autres pays sont les bienvenues).
- **Un design system** composé de Web Components (`<pas-checkout>`, `<pas-amount>`...) utilisables en HTML simple, React, Vue, Angular et Svelte.
- **Aucune dépendance d'exécution côté serveur**, Node.js 22+ et une seule image Docker.

## Démarrage rapide

```bash
git clone https://github.com/nativia-co/passerelle.git
cd passerelle
npm install
npm run dev
```

Ouvrez le tableau de bord à l'adresse http://localhost:8787 ou appelez directement l'API :

```bash
curl -s http://localhost:8787/v1/payments \
  -H "Authorization: Bearer sk_test_passerelle" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: commande-42" \
  -d '{"amount": 500, "currency": "XAF", "phone": "+237670000000", "reference": "commande-42"}'
```

Le paiement est créé avec le statut `pending`. Trois secondes plus tard, le client simulé le confirme. Le paiement passe alors à `succeeded` et Passerelle envoie le webhook `payment.succeeded`.

<p align="center">
  <img src="https://nativia-co.github.io/passerelle/readme/dashboard.png" alt="Le tableau de bord du simulateur Passerelle" width="88%">
</p>

Pour recevoir les webhooks dans votre application :

```bash
npm run dev -- --forward-to http://localhost:3000/webhooks
```

Un même événement peut arriver plusieurs fois : dédupliquez-le sur son `id`. Si votre serveur ne répond pas `2xx` en moins de 10 secondes, `passerelle start` le renvoie après 1 seconde, 5 secondes, 30 secondes et 2 minutes, puis toutes les 10 minutes pendant 72 heures (`passerelle dev` : quatre tentatives en une minute environ). Une redirection `301`, `302` ou `303` compte comme un échec, car la suivre enverrait un `GET` vide à votre serveur : configurez l'adresse finale (`307` et `308` sont suivies).

Avec une base de données, l'événement est enregistré en même temps que le statut qu'il annonce, et il y reste jusqu'à ce que votre serveur l'accepte. Si Passerelle s'arrête ou redémarre, le prochain à tourner sur cette base l'envoie, au bout de 30 secondes environ si l'arrêt a coupé un envoi. Sans base de données, les événements en attente sont perdus en même temps que les paiements.

Un événement n'est envoyé qu'à l'adresse pour laquelle il a été créé. Si vous changez ou retirez une adresse dans `PASSERELLE_WEBHOOK_URLS`, ceux qui l'attendent encore ne partent pas, et Passerelle indique leur nombre au démarrage. Un événement peut aussi ne jamais arriver si votre serveur reste arrêté plus de 72 heures : quand une transaction tarde à donner des nouvelles, lisez-la avec `GET`. Voir l'[ADR 0016](docs/adr/0016-webhook-delivery.md).

Avec Docker, depuis GitHub Container Registry (`:latest` correspond à la dernière version publiée, `:edge` suit `main`) :

```bash
docker run -p 8787:8787 ghcr.io/nativia-co/passerelle
```

Avec npm, sans avoir à cloner le dépôt : `npx @nativia/passerelle dev`.

### Conserver les transactions après un redémarrage

Par défaut, les transactions sont stockées en mémoire. Indiquez à Passerelle un fichier SQLite ou une URL PostgreSQL pour les conserver après les redémarrages. Les paiements en attente sont de nouveau suivis au redémarrage du serveur. SQLite est inclus dans Node.js 22 : aucune installation supplémentaire n'est nécessaire.

```bash
npm run dev -- --db passerelle.db                       # simulateur
PASSERELLE_DATABASE=/var/lib/passerelle.db npm start     # production
docker run -p 8787:8787 -v passerelle:/data -e PASSERELLE_DATABASE=/data/passerelle.db ghcr.io/nativia-co/passerelle
```

Plusieurs processus peuvent partager le même fichier SQLite : les clés d'idempotence et les statuts finaux sont traités de manière atomique, ce qui garantit qu'un paiement n'est débité qu'une seule fois et ne reçoit jamais deux événements finaux. Pour plusieurs serveurs derrière un répartiteur de charge, installez `@nativia/passerelle-postgres` et passez une URL `postgres://` à `--db` ou `PASSERELLE_DATABASE`. Donnez-leur à tous les mêmes clés d'opérateur et les mêmes réglages de webhook : si l'un s'arrête, les autres suivent ses paiements en cours jusqu'au bout et envoient leurs webhooks.

Les montants sont des entiers exprimés dans la plus petite unité de la devise, conformément à la norme ISO 4217 : le XAF et le XOF n'ont pas de décimales (`500` correspond à 500 FCFA), tandis que le KES en a deux (`50000` correspond à 500,00 KES).

## Le simulateur

Comme pour les numéros de carte de test, **les quatre derniers chiffres du numéro de téléphone** déterminent le comportement de l'opérateur simulé :

| Le numéro se termine par | Scénario | Résultat |
| --- | --- | --- |
| `0000` (ou autre) | succès | `succeeded` après 3 s |
| `0001` | solde insuffisant | `failed` / `insufficient_funds` |
| `0002` | le client refuse ou saisit un code secret incorrect | `failed` / `rejected_by_user` |
| `0003` | le client ne répond jamais | `expired` / `timeout` |
| `0004` | l'API opérateur échoue deux fois | nouvelle tentative, puis `succeeded` |
| `0005` | webhook reçu en double | `succeeded`, webhook envoyé deux fois |
| `0006` | aucun compte mobile money | `failed` / `invalid_account` immédiatement |
| `0007` | plafond atteint | `failed` / `limit_exceeded` |
| `0008` | réseau saturé | `succeeded` après 20 s |
| `0009` | manuel | reste `pending` jusqu'à ce que vous l'approuviez ou le refusiez dans le tableau de bord |
| `0010` | coupure réseau : l'opérateur reçoit la demande, mais sa réponse est perdue | reste `pending`, retrouvé à partir de son identifiant, puis `succeeded` |
| `0011` | opérateur injoignable | `502 operator_error` après les nouvelles tentatives, aucune transaction créée |
| `0012` | API de consultation du statut indisponible pendant 8 s | le suivi continue, puis `succeeded` |
| `0013` | webhook reçu en retard | `succeeded`, webhook envoyé 15 s plus tard |

Les scénarios `0010` à `0013` reproduisent les situations qui peuvent survenir lors d'une mauvaise journée en production. Un paiement dont la réponse a été perdue n'est pas déclaré en échec tout de suite, car l'opérateur l'a peut-être reçu. Passerelle interroge l'opérateur à partir de son propre identifiant et ne déclare l'échec `operator_unavailable` que si l'opérateur n'a toujours aucune trace de la demande 2 minutes après la dernière tentative (pour un versement, à la fin de son délai).

Par exemple, `+237670000001` est un numéro MTN Cameroun qui provoque systématiquement un échec pour solde insuffisant.

<img align="right" src="https://nativia-co.github.io/passerelle/readme/checkout.png" alt="Page client Wave simulée : le montant, les instructions à suivre sur le téléphone, un compte à rebours et deux boutons pour simuler les actions du client" width="240">

**Les parcours avec redirection sont également pris en charge.** Wave et Orange Money Web Payment redirigent le client vers une page de paiement. Dans le simulateur, ces paiements reçoivent un `next_action.url` qui mène à une page simulée où vous pouvez reproduire les actions du client sur son téléphone. Votre application suit ainsi le même parcours qu'en production, mais entièrement hors ligne.

Cette page ne demande jamais de code secret et ne reçoit jamais votre clé API : elle consulte une version publique du paiement, où le numéro est masqué (`GET /v1/checkout/:id`). Avec le mobile money, le code secret se saisit uniquement sur le téléphone. Une page web qui le demande habitue les clients à le donner n'importe où, et facilite l'hameçonnage.

<br clear="right">

## Opérateurs et agrégateurs

`passerelle start` lit sa configuration dans les variables d'environnement (voir [.env.example](.env.example)) et active chaque connecteur pour lequel des identifiants sont disponibles. Un connecteur correspond soit à un contrat direct avec un opérateur, soit à un compte agrégateur donnant accès à plusieurs opérateurs. Utilisez les accès dont vous disposez. Si vous avez les deux types d'accès pour un même opérateur, le contrat direct est prioritaire.

| Opérateur | API | Pays | Encaissement | Versement | Statut |
| --- | --- | --- | --- | --- | --- |
| Simulateur | intégré | tous | oui | oui | stable |
| MTN MoMo | Collection, Disbursement | Cameroun, puis tous les marchés MTN | oui | oui | expérimental · [guide](docs/connectors/mtn-momo.md) |
| Orange Money | Web Payment | Cameroun, Côte d'Ivoire, Sénégal, Mali... | oui | prévu | expérimental · [guide](docs/connectors/orange-money.md) |
| Orange Money Sénégal | QR Code (application Max it), environnement de test gratuit | Sénégal | oui | prévu | expérimental · [guide](docs/connectors/orange-money-senegal.md) |
| Wave | Checkout | Sénégal, Côte d'Ivoire | oui | prévu | expérimental · [guide](docs/connectors/wave.md) |
| M-Pesa | Daraja (STK push) | Kenya | oui | prévu | expérimental · [guide](docs/connectors/mpesa.md) |
| Airtel Money, Moov Money | | | prévu | prévu | [contributions bienvenues](https://github.com/nativia-co/passerelle/issues) |

| Agrégateur (mobile money uniquement) | Opérateurs | Pays | Encaissement | Versement | Statut |
| --- | --- | --- | --- | --- | --- |
| Flutterwave | MTN MoMo, Orange Money, Moov Money, Airtel Money, M-Pesa | Cameroun, Côte d'Ivoire, Sénégal, Mali, Ghana, Ouganda, Rwanda, Zambie, Kenya, Tanzanie | oui | prévu | expérimental · [guide](docs/connectors/flutterwave.md) |
| Paystack | MTN MoMo, AirtelTigo, M-Pesa | Ghana, Kenya | oui | | expérimental · [guide](docs/connectors/paystack.md) |
| Notch Pay | MTN MoMo, Orange Money | Cameroun | prévu | | [good first issue](https://github.com/nativia-co/passerelle/issues?q=is%3Aopen+label%3Aconnector+label%3A%22good+first+issue%22) |
| Campay | MTN MoMo, Orange Money | Cameroun | prévu | | [good first issue](https://github.com/nativia-co/passerelle/issues?q=is%3Aopen+label%3Aconnector+label%3A%22good+first+issue%22) |

La liste des connecteurs, des pays, des devises et des opérateurs pris en charge est définie à un seul endroit : [design/connectors/connectors.json](design/connectors/connectors.json). Pour en développer un, consultez le [guide des connecteurs pour agrégateurs](docs/connectors/writing-an-aggregator-connector.md) (en anglais).

Le statut « expérimental » signifie que le connecteur a été développé à partir de la documentation publique de l'opérateur et testé avec des réponses simulées. Il reste à recueillir des retours issus d'essais dans de véritables environnements de test. Si vous avez accès à l'un d'eux, votre retour est actuellement la contribution la plus précieuse.

## Design system

Toutes les interfaces de Passerelle (tableau de bord, page client, site web) reposent sur un même ensemble de tokens et de Web Components : `@nativia/passerelle-tokens` et `@nativia/passerelle-ui`.

- **Des proportions fondées sur le nombre d'or.** La taille de la typographie augmente selon un facteur √φ (×1,272) à partir de 15 px. Les espacements suivent la suite de Fibonacci et les mises en page respectent une proportion de 61,8 / 38,2.
- **Un symbole, un système.** Les deux rives : deux quarts de cercle de rayons 1/φ et 1/φ² qui se rejoignent en un seul point, celui du paiement. Ce symbole sert de logo, de marque opérateur et d'indicateur d'état. Son asymétrie se retrouve dans chaque surface : trois grands coins et un petit, jamais quatre coins identiques.
- **Une couleur, une signification.** Le cobalt représente la marque et l'action principale. Le vert indique un paiement réussi, l'ardoise un paiement en attente et le rouge un échec. Les contrastes respectent les exigences WCAG AA dans les deux thèmes.
- **Deux polices.** Lexend pour tous les textes, Martian Mono pour les montants, les références et le code. Les deux sont libres et sous licence OFL.
- **Pas de contenu bâclé.** Une liste documentée et sourcée de motifs à proscrire pour les visuels, les textes et le code : [docs/design/anti-slop.md](docs/design/anti-slop.md).

Découvrez la galerie des composants sur [nativia-co.github.io/passerelle/components.html](https://nativia-co.github.io/passerelle/components.html). Les règles sont disponibles dans [docs/design](docs/design/README.md).

## SDK Android

Un SDK Kotlin qui fournit une interface de paiement Jetpack Compose prête à l'emploi : choix de l'opérateur avec son véritable logo, saisie du numéro avec l'indicatif du pays, écrans d'attente, de succès et d'échec, en français et en anglais, avec des thèmes clair et sombre. L'application ne détient jamais votre clé secrète : l'interface demande à votre serveur de créer le paiement, puis suit son statut grâce à la version publique du paiement fournie par Passerelle.

![L'interface de paiement Android](https://nativia-co.github.io/passerelle/readme/android-sheet.png)

```kotlin
implementation("co.nativia:passerelle-android:0.6.0")
```

Version préliminaire disponible sur Maven Central, compatible avec Android 7.0 et versions ultérieures. Instructions d'intégration dans [sdk/android](sdk/android/README.md).

## SDK Flutter

La même interface de paiement pour Flutter, au pixel près : Android, iOS, web et ordinateur depuis un seul paquet, sans code natif. L'ensemble repose sur une architecture d'interface à trois couches et comprend dix composants publics `Pas…`, réutilisables dans vos propres écrans.

![L'interface de paiement Flutter](https://nativia-co.github.io/passerelle/readme/flutter-sheet.png)

```bash
flutter pub add passerelle
```

Version préliminaire disponible sur [pub.dev](https://pub.dev/packages/passerelle). Instructions d'intégration dans [sdk/flutter](sdk/flutter/README.md).

## SDK React Native

La même interface de paiement pour React Native, avec ou sans Expo, en TypeScript et sans code natif spécifique. Elle repose sur la même architecture à trois couches et propose les mêmes dix composants `Pas…`.

![L'interface de paiement React Native](https://nativia-co.github.io/passerelle/readme/react-native-sheet.png)

Version préliminaire disponible sur [npm](https://www.npmjs.com/package/@nativia/passerelle-react-native). Instructions d'intégration dans [sdk/react-native](sdk/react-native/README.md).

## JavaScript et TypeScript

Un client typé pour tout backend Node.js qui appelle un serveur Passerelle, généré à partir de [spec/openapi.yaml](spec/openapi.yaml), avec la vérification des webhooks pour Express, Next.js ou tout autre framework.

```ts
const payment = await passerelle.createPayment({
  amount: 15000,
  currency: 'XAF',
  phone: '+237670000000',
  reference: 'CMD-1042',
  idempotencyKey: 'CMD-1042-1',
});
```

Version préliminaire, compatible avec Node.js 22 et versions ultérieures, disponible sur npm à partir de la version 0.5.0. Instructions d'intégration dans [packages/client](packages/client/README.md).

## PHP et Laravel

Un client PHP sans dépendance, généré à partir du même contrat, ainsi qu'un petit paquet Laravel. Le client se configure dans votre fichier `.env` et chaque webhook est transmis sous forme d'événement Laravel après vérification de sa signature.

```php
$payment = $passerelle->createPayment(
    amount: 15000,
    currency: 'XAF',
    phone: '+237670000000',
    reference: 'CMD-1042',
    idempotencyKey: 'CMD-1042-1',
);
```

Version préliminaire, compatible avec PHP 8.2 et versions ultérieures, ainsi qu'avec Laravel 12 et 13, disponible sur [Packagist](https://packagist.org/packages/nativia/passerelle). Instructions d'intégration dans [sdk/php](sdk/php/README.md) et [sdk/laravel](sdk/laravel/README.md).

## Python

Un client Python typé et sans dépendance, généré à partir du même contrat, avec la vérification des webhooks pour Django, FastAPI ou tout autre framework.

```python
payment = passerelle.create_payment(
    amount=15000,
    currency="XAF",
    phone="+237670000000",
    reference="CMD-1042",
    idempotency_key="CMD-1042-1",
)
```

Version préliminaire, compatible avec Python 3.11 et versions ultérieures, disponible sur [PyPI](https://pypi.org/project/nativia-passerelle/). Instructions d'intégration dans [sdk/python](sdk/python/README.md).

## Java

Un client Java 11+ sans dépendance à l'exécution, bâti sur le client HTTP, le codec JSON et la
journalisation du JDK. Requêtes et réponses typées, mécanisme de réessai configurable,
journalisation structurée et vérification des webhooks signés.

```java
Transaction payment = passerelle.createPayment(
    TransactionRequest.builder(15000, "XAF", "+237670000000")
        .reference("CMD-1042")
        .idempotencyKey("CMD-1042-1")
        .build());
```

Version préliminaire, compatible avec Java 11 et versions ultérieures, disponible sur [Maven Central](https://central.sonatype.com/artifact/co.nativia/passerelle). Instructions d'intégration dans [sdk/java/README.fr.md](sdk/java/README.fr.md), ou dans sa [version anglaise](sdk/java/README.md).

## API, webhooks et mise en production

La documentation de référence complète (en anglais) se trouve dans le [README anglais](README.md#api), avec les schémas de fonctionnement, ainsi que dans [spec/openapi.yaml](spec/openapi.yaml). Chaque connecteur dispose de son guide de configuration dans [docs/connectors](docs/connectors).

### Remboursements

`POST /v1/payments/:id/refunds` permet de rembourser le payeur, en totalité ou en partie (`amount` facultatif, `reason`, `metadata`). Le montant à rembourser est réservé sur le paiement avant l'appel à l'opérateur. Le total des remboursements ne peut donc jamais dépasser le montant payé, même si deux demandes arrivent simultanément. Si un remboursement échoue, le montant correspondant est libéré. Le paiement indique `amount_refunded`, le remboursement contient une référence vers le paiement avec `payment_id`, et vous recevez `refund.succeeded` ou `refund.failed`. Le simulateur et MTN MoMo (via Disbursement) prennent déjà en charge les remboursements. Les autres connecteurs réels les intégreront progressivement ([#8](https://github.com/nativia-co/passerelle/issues/8)).

### Réconciliation

**Statut : proposition en cours d’évaluation — non encore acceptée par le projet.**

Le polling s'arrête au bout de sa fenêtre ; le relevé officiel de l'opérateur comble le trou. `POST /v1/reconciliation/statements` importe un relevé (MTN MoMo, Orange Money, Wave, M-Pesa, CSV/JSON générique ou entrées normalisées), puis `POST /v1/reconciliation/runs` le compare aux transactions internes et aux notifications reçues, et renvoie un rapport scellé. Les écarts deviennent des cas classés par gravité : les corrections `pending`/`unconfirmed` ne sont appliquées automatiquement et atomiquement que si le relevé porte une preuve identifiante fiable de la transaction ; les correspondances floues ou contextuelles, les écarts de montant ou de statut final, les doublons et les notifications contradictoires attendent une personne (`GET /v1/reconciliation/cases`, `POST /v1/reconciliation/cases/{id}/resolve`). Les cas critiques ou hauts ouverts sont les alertes de `GET /v1/reconciliation/alerts`.

La page `/reconciliation` (servie par `passerelle dev` et `passerelle start`) importe les fichiers, lance les rapprochements, vérifie l'empreinte des rapports et permet de prendre en charge, résoudre ou classer sans suite un cas, avec un motif obligatoire pour ce dernier. Un planificateur démarre avec les deux commandes : il rapproche périodiquement les nouveaux relevés, ne réclame chaque run qu'une fois entre processus, reprend les baux expirés et réessaie les runs en échec dans la limite de `max_attempts` ; `PASSERELLE_RECONCILIATION_DISABLED=true` le désactive. La politique vit dans `@nativia/passerelle-reconciliation` (les contrats restent dans core). Le guide complet (formats, taxonomie, API) est dans [docs/reconciliation.md](docs/reconciliation.md), les décisions dans [ADR 0017](docs/adr/0017-reconciliation.md) et [ADR 0018](docs/adr/0018-reconciliation-package.md), et le contrat dans [spec/reconciliation.openapi.yaml](spec/reconciliation.openapi.yaml).

## Feuille de route

- [x] Moteur : routage, idempotence, suivi des statuts, webhooks signés avec nouvelles tentatives
- [ ] Réconciliation des paiements (proposition en cours d’évaluation, non encore acceptée) : relevés opérateurs, notifications, file de cas, rapports scellés et exécution périodique
- [x] Simulateur local avec 14 scénarios, dont les réponses perdues, les pannes et les webhooks en retard, ainsi qu'un tableau de bord
- [x] Encaissement MTN MoMo, Orange Money, Wave et M-Pesa (expérimental)
- [x] Mobile money via Flutterwave, premier connecteur agrégateur (expérimental)
- [x] Mobile money via Paystack au Ghana et au Kenya (expérimental)
- [ ] Connecteurs Notch Pay et Campay (mobile money)
- [x] Parcours avec redirection (`next_action`) et page client simulée
- [x] Design system : tokens, Web Components, tableau de bord et site web
- [ ] Validation de chaque connecteur sur de véritables environnements de test
- [ ] Orange Money Cameroun en push USSD (API « MP »)
- [x] API de remboursement (simulateur)
- [ ] Remboursements et versements sur les connecteurs réels
- [x] Stockage persistant avec SQLite
- [x] Stockage PostgreSQL
- [x] Webhooks gardés en base de données jusqu'à leur livraison
- [x] Image Docker sur GitHub Container Registry et publication npm automatisée
- [x] Première version sur npm (`@nativia/passerelle`)
- [x] SDK Android (Kotlin) avec interface de paiement prête à l'emploi (version préliminaire)
- [x] SDK Android sur Maven Central (`co.nativia:passerelle-android`)
- [x] SDK Flutter (version préliminaire)
- [x] SDK iOS et React Native (version préliminaire)
- [x] Client PHP et paquet Laravel (version préliminaire)
- [x] Client Python (version préliminaire)
- [x] Client JavaScript et TypeScript (version préliminaire)
- [ ] Client .NET
- [x] Client Java (version préliminaire)
- [ ] Connecteurs Airtel Money et Moov Money
- [ ] Documentation bilingue avec un tutoriel pour effectuer un premier paiement

## Contribuer

Chaque contribution compte : un connecteur pour votre pays, un correctif, une traduction ou un test. Aucun compte opérateur n'est nécessaire : le simulateur couvre tous les parcours. Les issues et les pull requests en français sont les bienvenues.

**Par où commencer ?** Les [issues pour débuter](https://github.com/nativia-co/passerelle/contribute) sont courtes, indiquent où intervenir et précisent ce qui permettra de considérer le travail comme terminé. Cette page de GitHub n'affiche que celles qui sont encore ouvertes ; leurs titres sont en anglais, mais vous pouvez y répondre en français.

Commentez l'issue pour signaler que vous souhaitez vous en charger. Cela évitera que deux personnes travaillent sur la même tâche. Consultez ensuite [CONTRIBUTING.md](CONTRIBUTING.md) : l'installation se résume à un `npm install`.

### Contributeurs

Merci à toutes les personnes qui testent, relisent ou écrivent du code pour Passerelle. Votre avatar apparaîtra ici dès que votre contribution sera fusionnée.

<a href="https://github.com/nativia-co/passerelle/graphs/contributors"><img src="https://nativia-co.github.io/passerelle/contributors.svg" alt="Contributeurs de Passerelle"></a>

## Licence

[Apache 2.0](LICENSE), à l'exception des logos des opérateurs présents dans `sdk/android/passerelle/src/brand`, qui sont des marques appartenant à leurs propriétaires respectifs ([avis](sdk/android/passerelle/brand/NOTICE.md)). Développé au Cameroun par [Nativia](https://nativia.co) et ses contributeurs.
