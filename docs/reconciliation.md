# Réconciliation des paiements

> **Statut : proposition de fonctionnalité — en attente d’évaluation.** Ce document décrit une
> implémentation proposée sur la branche `feat/reconciliation-engine`. Elle n’est ni validée ni
> acceptée par le projet Passerelle. Toute validation, fusion ou adoption est conditionnée par
> une évaluation préalable (architecture, sécurité, conformité, pertinence produit) et par
> l’accord des mainteneurs.

Le moteur de réconciliation de Passerelle confronte trois sources :

1. les **transactions internes** enregistrées par Passerelle ;
2. les **relevés officiels** fournis par les opérateurs Mobile Money ;
3. les **notifications de paiement** reçues des opérateurs.

Il produit des **cas d’écart** classés par gravité, règle automatiquement ce qu’un relevé
officiel permet de régler sans ambiguïté, et scelle un **rapport vérifiable** pour chaque
exécution. Tout est lié à un compte (`account_id`) : une clé API ne voit que les relevés, cas
et rapports de son compte.

Le **socle** `@nativia/passerelle-core` porte les contrats : le modèle de données de
réconciliation et le port `ReconciliationStore` que les stockages implémentent. La
**politique** vit dans `@nativia/passerelle-reconciliation` : moteur, matcher, formats de
relevés, rapports scellés et scheduler. Le paquet de réconciliation dépend du core, jamais
l’inverse ; les stockages restent dans `MemoryStore`, `SqliteStore` et `PostgresStore`, l’API
dans `@nativia/passerelle-server` et l’interface sur `/reconciliation`. Décisions :
[ADR 0017](adr/0017-reconciliation.md) et [ADR 0018](adr/0018-reconciliation-package.md).

## Le problème résolu

Un client confirme un paiement sur son téléphone, l’opérateur débite son compte, mais une
coupure réseau empêche Passerelle de recevoir la confirmation. La transaction reste
`pending` ou `unconfirmed`. Le relevé officiel, lui, dit `succeeded`.

Le polling et les webhooks ne suffisent pas : le webhook a été perdu et le polling s’arrête
au bout de la fenêtre de suivi. Le rapprochement reprend le relevé, retrouve la transaction
par sa référence (même si l’opérateur l’a reformatée), la passe en `succeeded` avec une
transition de source `reconciliation`, résout le cas automatiquement et l’inscrit dans la
piste d’audit. Un événement `payment.succeeded` est publié comme pour n’importe quel autre
changement de statut.

## Les objets

| Objet | Rôle |
| --- | --- |
| `reconciliation_statement` | Un relevé importé : opérateur, période, format, empreinte SHA-256, nombre de lignes. |
| `reconciliation_entry` | Une ligne normalisée du relevé : montant en unité mineure, devise, date ISO, statut, références, brut d’origine. |
| `reconciliation_notification` | Une notification opérateur normalisée, dédupliquée par `event_id` ou par empreinte. |
| `reconciliation_run` | Une exécution : période, relevés, statut, tentatives, bail, statistiques, rapport. |
| `reconciliation_match` | Une correspondance retenue entre une transaction et une ligne, avec sa preuve et son score. |
| `reconciliation_case` | Un écart : type, gravité, statut, transaction/ligne liées, montants/statuts attendus et observés, résolution. |
| `reconciliation_report` | Un instantané scellé d’un run : matches, cas, relevés, audit, résumé et empreinte. |
| `reconciliation_audit` | Journal append-only de toutes les décisions, y compris les résolutions automatiques. |

### Statuts d’un cas

- `open` : détecté, personne ne s’en occupe encore ;
- `in_review` : pris en charge (`POST …/acknowledge`) ;
- `resolved` : résolu automatiquement ou par une personne, avec une résolution motivée ;
- `dismissed` : écart connu et accepté, avec un motif obligatoire. Un cas classé sans suite
  n’est **pas** rouvert par les runs suivants.

Un cas `resolved` sans changement de données est rouvert par le run suivant s’il est à
nouveau détecté. Un cas `resolved` dont la correction a fait disparaître l’écart ne réapparaît
pas. La clé de déduplication (type + transaction + ligne, ou type + transaction, etc.) rend
chaque écart unique pour un compte : relancer un rapprochement met à jour le même cas.

## Déroulement d’un rapprochement

`ReconciliationEngine.reconcile()` :

1. valide la période et l’opérateur, sélectionne les relevés (explicites ou chevauchant la
   période) ;
2. réserve un run de façon atomique (`claimRun`) : une clé de déduplication ne produit qu’un
   seul run, un bail protège l’exécution en cours, une tentative échouée peut être reprise ;
3. charge les transactions du compte pour cet opérateur, les lignes des relevés et les
   notifications de la fenêtre ;
4. exécute le matcher pur (`matchReconciliation`) ;
5. enregistre les correspondances et crée/met à jour les cas (dédupliqués) ;
6. applique les résolutions automatiques sûres, dans la même étape atomique que la
   transaction, sa transition, le cas et l’audit ;
7. émet les alertes des cas critiques/hauts qui restent à traiter ;
8. calcule le résumé, ajoute les événements d’audit, construit et scelle le rapport, puis
   marque le run `completed` ;
9. en cas d’erreur, marque le run `failed`, conserve l’erreur et calcule la prochaine
   tentative (ou l’arrête après `max_attempts`).

## Sources et formats de relevés

Chaque adaptateur transforme un fichier hétérogène en `StatementEntryInput` normalisé. Le
format est choisi explicitement ; le contenu brut est conservé dans `raw` pour l’audit.

| Format | Fichier | Particularités reconnues |
| --- | --- | --- |
| `mtn_momo_csv` | CSV MTN MoMo | `;` ou `,`, `Financial Transaction ID`, `External ID`, montants `15,000`, statuts `SUCCESSFUL`… |
| `orange_money_csv` | CSV Orange Money | en-têtes français, dates `DD/MM/YYYY HH:mm`, montants `7 500,00`, statuts `RÉUSSI`… |
| `wave_json` | JSON Wave | tableau ou `{ transactions: [...] }`, `client_reference`, `counterparty_phone`, montants majeurs |
| `mpesa_csv` | CSV M-Pesa | `Receipt Number`, dates, devise par défaut KES (deux décimales : `1500.00` → `150000`) |
| `generic_csv` | CSV générique | en-têtes flexibles, délimiteur détecté, champs entre guillemets |
| `generic_json` | JSON générique | tableau ou `entries/transactions/records/data`, `amount_minor` accepté |
| `normalized_json` | Entrées normalisées | envoyées via `entries` dans la requête, pas de parsing de contenu |

Les montants des relevés sont en **unités majeures** (comme sur le fichier de l’opérateur) et
sont convertis en unité mineure ISO 4217 sans flottant. `1 500,50` en KES devient `150050` ;
`15,000` en XAF devient `15000`. Une précision non représentable pour la devise est refusée.
Les dates sans fuseau sont lues dans le fuseau fourni (`timezone`, UTC par défaut).

```bash
curl -s http://localhost:8787/v1/reconciliation/formats \
  -H "Authorization: Bearer $PASSERELLE_API_KEY" | jq
```

Importer un relevé :

```bash
jq -n --rawfile content ./releve-mtn.csv \
  '{operator:"mtn_momo", format:"mtn_momo_csv", file_name:"releve-mtn.csv",
    period_start:"2026-12-01T00:00:00.000Z", period_end:"2027-01-01T00:00:00.000Z",
    content:$content}' \
| curl -s -X POST http://localhost:8787/v1/reconciliation/statements \
    -H "Authorization: Bearer $PASSERELLE_API_KEY" \
    -H "Content-Type: application/json" -d @- | jq
```

La réponse indique `replayed`. Réimporter le même contenu (même opérateur, même période, mêmes
lignes normalisées) renvoie le relevé existant sans créer de doublon. Un relevé peut contenir
zéro ligne : c’est utile pour détecter des transactions internes absentes du relevé.

Une ligne invalide fait échouer tout l’import avec un message 400 qui nomme la ligne et le
champ (`line 2: unknown status "maybe"`). Aucun import partiel n’est conservé.

## Notifications

```bash
curl -s -X POST http://localhost:8787/v1/reconciliation/notifications \
  -H "Authorization: Bearer $PASSERELLE_API_KEY" -H "Content-Type: application/json" \
  -d '{"operator":"mtn_momo","status":"succeeded","amount":15000,"currency":"XAF",
       "external_reference":"OP-1","reference":"CMD-1042",
       "occurred_at":"2026-12-20T12:00:00.000Z","source":"webhook","event_id":"evt-123"}'
```

Les notifications sont dédupliquées par compte : même `event_id` (ou même empreinte des champs
si `event_id` est absent) ⇒ même notification. Elles servent de preuve corroborante. Une
notification qui contredit le relevé officiel crée un cas `notification_conflict` et **bloque**
la résolution automatique. Une notification sans aucun pendant crée `unmatched_notification`.

## Correspondance intelligente

Le matcher est une fonction pure, testable sans base : `matchReconciliation()`.

### Normalisation

Les références sont normalisées (NFKC, majuscules, suppression des espaces et ponctuation) :
`"op-9001"`, `"OP 9001"` et `"OP_9001"` se correspondent. La comparaison tolère aussi un
`operator_reference` d’un côté et la référence marchande ou l’id Passerelle de l’autre.

### Niveaux de correspondance et preuve

| Niveau (`tier`) | Exemple | Confiance | Preuve identifiante ? |
| --- | --- | --- | --- |
| `exact` | mêmes `operator_reference` | très haute | oui |
| `normalized` | références égales après normalisation | haute | oui |
| `reference` | référence marchande égale, id Passerelle, référence de remboursement vers le paiement | haute (fermée si les `operator_reference` se contredisent) | seulement pour une égalité directe : même référence marchande des deux côtés, ou id Passerelle exact dans le relevé |
| `contextual` | montant + devise + 8 derniers chiffres du téléphone + date dans la tolérance, sans référence | indice | **non** |
| `fuzzy` | une faute de frappe dans une longue référence (similarité ≥ 92 %) | moyenne | **non** |

Le champ `proof` d’un match n’est vrai que si la ligne du relevé officiel porte un identifiant
explicite qui désigne la transaction : `operator_reference` identique ou égal après
normalisation, référence marchande égale après normalisation sans `operator_reference`
contradictoire, ou id de transaction Passerelle exact. Les références croisées
(`reference` du relevé = `operator_reference` interne, ou l’inverse) et le simple lien
`payment_reference` d’un remboursement vers son paiement sont des indices, **pas des
preuves** : ils ne déclenchent jamais de correction automatique.

Le score (0 à 1) ajoute des corroborations (montant/devise égaux, date dans la tolérance,
téléphone). Deux candidats à moins de 0,02 l’un de l’autre déclenchent `ambiguous_match` : le
moteur ne choisit pas au hasard, ne bloque pas les deux transactions et les classe à traiter.
Les `operator_reference` identiques en double dans un relevé déclenchent
`duplicate_statement_entry` ; seule la première ligne est mise en correspondance. Des valeurs
contradictoires entre doublons rendent le cas `high` et interdisent toute résolution
automatique.

La tolérance de date est `dateToleranceMs` (24 h par défaut) : au-delà, un `date_mismatch`
(`low`) est créé, sans empêcher la résolution du statut lorsqu’une preuve identifiante existe.
Un écart de montant ou de devise crée `amount_mismatch` (`high`) ou `currency_mismatch`
(`critical`) et empêche la résolution automatique du statut.

### Résolution automatique : conditions

Une transaction interne **ouverte** (`pending` ou `unconfirmed`) peut être passée au statut
**final** observé dans le relevé (`succeeded`, `failed`, `expired`) si, et seulement si :

- la ligne du relevé officiel porte une **preuve identifiante** (`proof: true`) de cette
  transaction : `operator_reference` exact ou normalisé, référence marchande exacte normalisée
  sans conflit d’identifiant, ou id Passerelle exact ;
- le montant et la devise sont identiques, la correspondance est non ambiguë et sans conflit ;
- la ligne du relevé a un statut final ;
- il n’y a ni doublon conflictuel, ni notification contradictoire.

Un match `contextual` ou `fuzzy`, un simple lien de remboursement, ou toute déduction fondée
sur le montant, le téléphone et la date ne modifient **jamais** automatiquement un paiement
financier, même avec un score élevé : le cas reste ouvert avec
`automatic_resolution_blocked_reason: "no_reliable_operator_proof"`, déclenche une alerte et
attend une décision humaine.

La preuve est conservée : le match expose `proof`, `tier`, `score` et `evidence` ; l’événement
d’audit `case.auto_resolved` contient `details.proof` (niveau, score, preuves, ligne et
identifiant du relevé). La transition de statut porte `source: "reconciliation"`.

Tout le reste demande une personne. En particulier, un statut final contredit par le relevé
(`succeeded` interne contre `failed` opérateur, par exemple) n’est **jamais** changé
automatiquement. L’action manuelle `apply: "operator_status"` permet de le faire dans une
transaction atomique, avec l’acteur et sa note dans l’audit.

### Types d’écart et gravité

| Type | Signification | Gravité par défaut |
| --- | --- | --- |
| `missing_in_passerelle` | le relevé officiel a une transaction que Passerelle ne connaît pas | `critical` si succès, `medium` si en attente, `low` si échec |
| `missing_in_statement` | transaction interne du période absente du relevé | `high` si succès, `medium` si ouverte |
| `amount_mismatch` | montants différents | `high` |
| `currency_mismatch` | devises différentes | `critical` |
| `date_mismatch` | écart de date au-delà de la tolérance | `low` |
| `status_mismatch` | statuts contradictoires | `critical` si un succès contredit un échec/expiration, sinon `high` |
| `refund_not_processed` | remboursement ouvert dans Passerelle, `succeeded` au relevé | `high`, auto-résolu si sûr |
| `refund_not_recorded` | remboursement au relevé sans aucun remboursement Passerelle | `critical` si succès |
| `refund_missing_from_statement` | remboursement réussi interne absent du relevé | `high` |
| `notification_conflict` | notification contraire au relevé ou à la transaction | `high` |
| `unmatched_notification` | notification sans relevé ni transaction | `high` |
| `duplicate_statement_entry` | même référence opérateur plusieurs fois | `medium`, `high` si valeurs contradictoires |
| `ambiguous_match` | plusieurs candidats aussi plausibles | `high` |

Un écart dont le type est `critical` ou `high`, encore `open`/`in_review`, est une **alerte** :
`GET /v1/reconciliation/alerts`, `engine.listAlerts()`, et le callback `onAlert` du moteur.
L’audit contient un événement `case.alerted`.

## Traiter un cas

```bash
# Lister les cas ouverts
curl -s "http://localhost:8787/v1/reconciliation/cases?status=open&limit=50" \
  -H "Authorization: Bearer $KEY"

# Prendre un cas en charge
curl -s -X POST http://localhost:8787/v1/reconciliation/cases/case_…/acknowledge \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"actor":"raja","note":"Vérification auprès de l’opérateur"}'

# Résoudre sans changer la transaction (note)
curl -s -X POST http://localhost:8787/v1/reconciliation/cases/case_…/resolve \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"actor":"raja","note":"Écart confirmé et corrigé dans l’ERP","apply":"none"}'

# Résoudre en appliquant le statut du relevé à la transaction interne
curl -s -X POST http://localhost:8787/v1/reconciliation/cases/case_…/resolve \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"actor":"raja","note":"Le relevé est notre source de vérité","apply":"operator_status"}'

# Classer sans suite : un motif est obligatoire
curl -s -X POST http://localhost:8787/v1/reconciliation/cases/case_…/dismiss \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"actor":"raja","note":"Écart d’arrondi connu, accepté"}'
```

Chaque action avance `revision` et écrit un événement d’audit immuable (`case.acknowledged`,
`case.resolved`, `case.resolved`/`case.auto_resolved`, `case.dismissed`…). Les actions
concurrentes échouent proprement (409) grâce au compare-and-set sur `revision`.

`apply: "operator_status"` utilise le statut observé dans le relevé. Si la transaction est un
remboursement qui devient `failed`/`expired`, le cache `amount_refunded` de son paiement est
corrigé dans la même transaction SQL ; si un remboursement échoué devient `succeeded`, il est
re-réservé. Un échec de cette correction annule tout le commit.

Une résolution manuelle qui change le statut d’une transaction **déjà finale** est la seule
exception à la règle « une transaction finale ne change plus » : elle ajoute une transition
`manual` et publie l’événement final correspondant (par exemple `payment.failed`). Un
consommateur qui reçoit un second événement final pour la même transaction doit y voir une
correction explicite, tracée dans l’audit et dans les transitions. Le moteur automatique,
lui, ne change jamais un statut final.

## Intégrité et audit

- La résolution d’un cas, le changement de statut de la transaction, la transition, l’audit et
  l’ajustement du cache de remboursement sont écrits dans **un seul commit atomique**
  (`ReconciliationStore.commitCase`). Une panne ne peut pas laisser un cas résolu sans sa
  correction.
- Les transactions ne sont modifiées que par compare-and-set sur leur statut. Un run qui perd
  une course laisse le cas ouvert et journalise l’échec ; il n’y a jamais deux transitions
  finales pour la même transaction.
- Le journal `reconciliation_audit` est append-only : des triggers SQLite et PostgreSQL
  refusent `UPDATE` et `DELETE`. Le journal des transitions de transactions l’est déjà
  (ADR 0014).
- Un rapprochement est idempotent : la clé de déduplication d’un run planifié le réserve, la
  clé de déduplication d’un cas le met à jour, l’import d’un relevé est déduit par son
  empreinte.
- Un run relit les données au début de chaque tentative. Un run interrompu peut être repris
  après expiration de son bail.

## Rapports vérifiables

`GET /v1/reconciliation/runs/:id` donne le run, son rapport est `GET /v1/reconciliation/reports/:id`.
Le rapport contient :

- le résumé (nombre de relevés, lignes, transactions internes, notifications, matches,
  écarts, auto-résolutions, cas ouverts, répartition par gravité et type, totaux par devise) ;
- les relevés utilisés avec leur empreinte SHA-256 et leur nombre de lignes ;
- les correspondances avec leur niveau, score et preuves ;
- les cas tels qu’ils étaient à la fin du run (y compris auto-résolus) ;
- la piste d’audit des événements du run ;
- `integrity: { algorithm: "sha256", canonicalization: "sorted-json-v1", digest }`.

L’empreinte est le SHA-256 du JSON canonique (clés triées récursivement) du rapport privé de
son propre `digest`. `verifyReconciliationReport(report)` le recalcule sans base de données.
Une seule modification d’un montant, d’un cas, d’un match ou de l’audit rend la vérification
fausse.

```bash
curl -s http://localhost:8787/v1/reconciliation/reports/rpt_…/verify \
  -H "Authorization: Bearer $KEY"
# { "report_id": "rpt_…", "valid": true, "expected": "…", "actual": "…",
#   "algorithm": "sha256", "canonicalization": "sorted-json-v1" }
```

En Node :

```js
import { verifyReconciliationReport } from '@nativia/passerelle-reconciliation';

const report = await fetch(`/v1/reconciliation/reports/${id}`).then((r) => r.json());
console.log(verifyReconciliationReport(report).valid);
```

Les rapports sont conservés tels quels : une résolution manuelle ultérieure ne modifie pas le
rapport du run qui avait vu le cas ouvert. L’audit et les cas courants gardent la trace des
actions suivantes.

## Exécution périodique et reprise sur incident

`ReconciliationScheduler` (démarré par `passerelle dev` et `passerelle start`) :

- choisit, pour chaque cible `{ account, operator }`, les relevés dont la période chevauche les
  `lookback_days` derniers jours (31 par défaut) ;
- hache l’ensemble des identifiants de relevés en une clé `scheduled:<operator>:<hash>` : tant
  que le même ensemble reste, un seul run est fait, même avec plusieurs processus ; un nouveau
  relevé change la clé et déclenche un run ;
- appelle `reconcile()` avec cette clé, `max_attempts`, un bail (`lease_ms`) et
  `trigger: "scheduled"` ;
- relit les runs `failed` arrivés à échéance et les runs `running` dont le bail a expiré pour
  les reprendre (`trigger: "retry"`), sans jamais dépasser `max_attempts` ;
- ne lance pas deux passes en parallèle dans un même processus.

La reprise est sûre parce que toutes les décisions sont persistées et dédupliquées : un run
repris remplace ses matches, met à jour les mêmes cas et ne change la transaction qu’une fois
grâce au compare-and-set. Un bail expiré (processus mort) est repris par le même mécanisme.

Variables :

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `PASSERELLE_RECONCILIATION_DISABLED=true` | non | n’en démarre pas le planificateur |
| `PASSERELLE_RECONCILIATION_INTERVAL_MS` | `60000` | délai entre deux passes |
| `PASSERELLE_RECONCILIATION_LOOKBACK_DAYS` | `31` | fenêtre de relevés examinée |
| `PASSERELLE_RECONCILIATION_MAX_ATTEMPTS` | `5` | tentatives par clé de run |

Le retry immédiat d’un run échoué attend `retryDelayMs` (60 s par défaut) avant de pouvoir
être réclamé à nouveau. `ReconciliationEngine` accepte une horloge injectée (`now`) pour des
tests déterministes.

## API de bout en bout

Toutes les routes sont sous `/v1/reconciliation`, authentifiées par la même clé API et limitées
au compte de la clé (sauf `/health` et `/checkout`, inchangés) :

| Méthode | Chemin | Description |
| --- | --- | --- |
| `GET` | `/formats` | formats de relevés reconnus |
| `POST`, `GET` | `/statements`, `/statements/:id` | importer (idempotent), lister, lire un relevé et ses lignes |
| `POST`, `GET` | `/notifications` | enregistrer une notification normalisée, lister |
| `POST`, `GET` | `/runs`, `/runs/:id` | lancer un rapprochement, lire un run |
| `GET` | `/runs/:id/cases`, `/runs/:id/matches`, `/runs/:id/audit` | détails d’un run |
| `GET` | `/reports`, `/reports/:id`, `/reports/:id/verify` | lister, lire, vérifier un rapport |
| `GET` | `/cases`, `/cases/:id`, `/cases/:id/audit` | consulter les cas et leur audit |
| `POST` | `/cases/:id/acknowledge`, `/resolve`, `/dismiss` | faire avancer un cas |
| `GET` | `/alerts` | cas critiques/hauts ouverts ou en cours |

Le contrat détaillé est dans [spec/reconciliation.openapi.yaml](../spec/reconciliation.openapi.yaml).
Lancer un rapprochement manuel :

```bash
curl -s -X POST http://localhost:8787/v1/reconciliation/runs \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"operator":"mtn_momo",
       "period_start":"2026-12-01T00:00:00.000Z",
       "period_end":"2027-01-01T00:00:00.000Z",
       "actor":"raja"}'
```

Un relevé qui chevauche la période est sélectionné automatiquement (ou passer
`statement_ids`). La réponse contient `{ run, report, claimed }`. Un run sans relevé pour la
période échoue en 400 avant de créer quoi que ce soit.

L’interface `/reconciliation` du serveur de développement et de `passerelle start` permet les
mêmes opérations : import de fichier, lancement, lecture d’un rapport et vérification de son
empreinte, prise en charge, résolution (avec application facultative du statut du relevé) et
classement sans suite avec motif. En `start` la page ne contient jamais la clé API : elle la
demande et la garde dans `sessionStorage`.

## Tests et repères de code

| Fichier | Couverture |
| --- | --- |
| `packages/reconciliation/src/statement-formats.test.ts` | parsing des formats, montants, dates, erreurs de ligne |
| `packages/reconciliation/src/reconciliation-engine.test.ts` | scénarios de divergence, auto-résolution, remboursements, notifications, doublons, ambiguïtés, cycle de vie, rapports |
| `packages/core/src/adapters/reconciliation-store.test.ts` | contrat mémoire/SQLite : claim, bail, retry, déduplication, commit atomique, audit append-only |
| `packages/reconciliation/src/reconciliation-scheduler.test.ts` | passes, déduplication, reprise, max_attempts |
| `packages/server/src/reconciliation-api.test.ts` | API HTTP de bout en bout, compte, gestion des cas |
| `packages/server/src/reconciliation-page.test.ts` | page servie, clé absente en production |

Limites assumées : 20 000 lignes par relevé et 4 Mio de corps de requête. Le matcher charge
les transactions du compte pour l’opérateur ; au-delà de quelques dizaines de milliers de
transactions par opérateur, un filtrage par période côté stockage sera la prochaine étape
(`listTransactionsForReconciliation` est le point unique à optimiser). Les formats réels des
opérateurs varient par pays et évoluent : chaque nouvel export doit être ajouté comme
adaptateur dans `statement-formats.ts` avec un fichier d’exemple de test.
