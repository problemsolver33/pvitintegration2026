# pvit-client — Module PVIT / MyPVit réutilisable

Client Node.js **framework-agnostic** pour l'API de paiement mobile **PVIT / MyPVit** (Gabon) : Airtel Money, Moov Money, Visa/Mastercard et remboursement (GIVE_CHANGE).

Extrait d'une intégration en production, **sans aucune logique métier ni SQL** — juste la couche PVIT. Pour la doc complète de l'API sous-jacente, voir [`../PVIT_API_REFERENCE.md`](../PVIT_API_REFERENCE.md).

## Contenu

| Fichier | Rôle |
|---|---|
| `pvit.js` | Le client (`createPvitClient`) + helpers. **C'est le cœur.** |
| `config.js` | Construit la config depuis `process.env`. |
| `mysql-token-store.js` | Store de tokens persistant (optionnel). |
| `example-express.js` | Exemple complet : `/pay`, webhook, `/refund`, `/status`. |
| `.env.example` | Variables à renseigner (fournies par ton dashboard PVIT). |

## Installation

```bash
npm i axios          # requis
npm i express dotenv # pour l'exemple / le webhook
npm i mysql2         # si tu utilises le store MySQL
```

Copie le dossier `pvit-module/` dans ton projet, puis `cp .env.example .env` et renseigne tes valeurs.

## Démarrage rapide

```js
const { createPvitClient } = require('./pvit-module/pvit');
const { loadPvitConfigFromEnv } = require('./pvit-module/config');

const pvit = createPvitClient(loadPvitConfigFromEnv());

// 1) Initier un paiement
const { paymentUrl, reference } = await pvit.createPayment({
  amount: 50000,
  phone: '074000000',
  paymentMethod: 'airtel',       // 'airtel' | 'moov' | 'visa'
  product: 'COMMANDE',
  freeInfo: 'Achat #123'
});
// -> renvoie paymentUrl : le front fait window.location.href = paymentUrl
```

Puis, dans ton **webhook** (URL enregistrée chez PVIT via `callback_url_code`) :

```js
app.post('/pvit/webhook', async (req, res) => {
  const evt = pvit.parseWebhook(req.body);
  if (!evt.isGiveChange && evt.isPaid) {
    await marquerCommandePayee(evt.reference); // TA logique
  }
  res.status(200).json(pvit.buildAck(req.body)); // accusé OBLIGATOIRE
});
```

## API du client

`createPvitClient(config)` renvoie un objet avec :

| Méthode | Description |
|---|---|
| `createPayment({ amount, phone, paymentMethod\|operatorCode, product, freeInfo, reference? })` | Crée un lien de paiement. → `{ paymentUrl, billId, reference, status, raw }` |
| `checkStatus({ reference, operation, accountCode? })` | Vérifie un statut (essaie tous les comptes si non précisé). → `{ status: 'SUCCESS'\|'FAILED'\|'PENDING', accountCode, raw }` |
| `giveChange({ amount, phone, operatorCode, product, freeInfo, reference? })` | Remboursement / payout. → `{ status, reference, raw }` |
| `kyc(phone, operatorCode, { token })` | Vérifie l'identité d'un numéro. → `{ success, data }` |
| `getToken(accountCode, { force })` | Récupère/rafraîchit un token `X-Secret` (avec cache). |
| `parseWebhook(body)` | Normalise un callback. → `{ transactionId, reference, status, operation, amount, isGiveChange, isPaid, isFailed, raw }` |
| `buildAck(body)` | Construit l'accusé `{ responseCode, transactionId }` à renvoyer en 200. |

**Helpers exportés :** `normalizePhone`, `buildReference`, `resolveOperator`, `resolveService`, `resolveAccount`, `normalizeStatus`.

## Configuration (`config`)

```js
{
  baseUrl: 'https://api.mypvit.pro',
  password: '...',                                   // PVIT_API_PASSWORD (secret)
  accountCodes: { airtel, moov, visa, gimac },       // ACC_...
  urlCodes: { renewSecret, link, status, kyc, giveChange },
  callbackCode: 'WPT7G',
  successUrlCode: 'UUZGL',
  failedUrlCode: 'TSJR0',
  tokenStore,                                         // optionnel (défaut : mémoire)
  timeout: 45000,
  logger: console.log
}
```

`loadPvitConfigFromEnv()` remplit tout ça depuis `.env` (voir `.env.example`).

### Store de tokens persistant (recommandé en prod)

Par défaut les tokens sont cachés **en mémoire** (perdus au redémarrage → simplement régénérés). Pour les persister :

```js
const mysql = require('mysql2/promise');
const { createMysqlTokenStore } = require('./pvit-module/mysql-token-store');

const pool = mysql.createPool({ /* ... */ });
const pvit = createPvitClient({ ...loadPvitConfigFromEnv(), tokenStore: createMysqlTokenStore(pool) });
```

Ou implémente ton propre store : un objet `{ get(accountCode), set(accountCode, { token, expiresAt, name }) }`.

## Les 3 points à câbler sur une nouvelle app

1. **Config** : renseigner le `.env` avec les codes de **ton** compte PVIT.
2. **Initiation** : un endpoint qui appelle `createPayment` et renvoie `paymentUrl` au front. **Stocke `reference` ↔ ta commande** pour le rapprochement.
3. **Webhook** : un endpoint POST qui appelle `parseWebhook`, exécute ta logique si `isPaid`, et **répond 200 avec `buildAck`**.

## ⚠️ Sécurité du webhook (à faire)

Le webhook est appelé en **server-to-server** : le CORS ne le protège pas. Avant de marquer un paiement confirmé, ajoute dans ton handler :
- vérification de la **signature/secret** PVIT (selon ce que fournit ton compte),
- contrôle que le **montant** reçu = montant attendu pour cette `reference`,
- **idempotence** (ignorer un callback déjà traité),
- éventuellement une **allowlist d'IP** PVIT.

## Notes

- Les montants sont des **entiers** (FCFA), sans décimales.
- Les `reference`, `product`, `free_info` sont tronqués à **15 caractères** (contrainte PVIT).
- Les numéros sont normalisés au format **local gabonais 9 chiffres** automatiquement.
- Un **token distinct par account code** (opérateur) est mis en cache, avec marge d'expiration de 60 s et retry auto sur `AUTHENTICATION_FAILED`/401.
