# 📘 PVIT (MyPVit) — Référence API reconstruite

> Documentation de l'API de paiement mobile **PVIT / MyPVit** (`api.mypvit.pro`), **reconstruite à partir d'une intégration en production qui fonctionne** (`routes/transactionRoutes.js`). À utiliser comme référence pour intégrer le paiement mobile (Airtel Money / Moov Money), carte (Visa/Mastercard) et remboursement (GIVE_CHANGE) dans **n'importe quelle application**.
>
> Ce document ne contient **que la partie PVIT pure** (endpoints, headers, payloads, réponses, statuts). La logique métier (réservations, caution, PDF…) n'y figure pas.

---

## 1. Concepts fondamentaux

### 1.1 URL de base
```
https://api.mypvit.pro
```

### 1.2 Les « URL codes » (clé pour la portabilité)
PVIT n'expose **pas** des chemins fixes type `/api/payment`. Chaque endpoint est adressé par un **code opaque propre à ton compte marchand**, configuré dans ton **dashboard PVIT**. Le chemin ressemble à :

```
https://api.mypvit.pro/{URL_CODE}/link
https://api.mypvit.pro/v2/{URL_CODE}/renew-secret
```

👉 **Conséquence pour une nouvelle app** : tu crées un nouveau compte PVIT → PVIT te donne **tes propres URL codes** (renew-secret, link, status, kyc, give-change) + tes **account codes** par opérateur. Tu les mets dans le `.env` de la nouvelle app. Le code d'intégration, lui, ne change pas.

| Rôle | Variable d'env | Exemple (projet actuel) |
|---|---|---|
| Code endpoint `renew-secret` | `PVIT_API_SECRET_CODE` | `/v2/69QUAOHVPDVSNJYJ/renew-secret` |
| Code endpoint `link` (init paiement) | `PVIT_LINK_URL_CODE` | `IY7GXV2HBDLBZ6UP` |
| Code endpoint `status` (vérif) | `PVIT_CHECK_STATUS_URL_CODE` | `V7IQKI8AA86PL2WE` |
| Code endpoint `give-change` (remb.) | `PVIT_GIVE_CHANGE_URL_CODE` | `ESORAKPNFDPUH8BZ` |
| Code endpoint `kyc` | `PVIT_KYC_URL_CODE` | (extrait de secret code) |
| Code du **callback** (webhook) enregistré chez PVIT | `PVIT_CALLBACK_CODE` | `WPT7G` |
| Code URL de redirection succès | `PVIT_SUCCESS_URL_CODE` | `UUZGL` |
| Code URL de redirection échec | `PVIT_FAILED_URL_CODE` | `TSJR0` |
| Account code marchand — Airtel | `PVIT_ACCOUNT_CODE_AIRTEL` | `ACC_xxxxxxxxxxxxx` |
| Account code marchand — Moov | `PVIT_ACCOUNT_CODE_MOOV` | `ACC_xxxxxxxxxxxxx` |
| Account code marchand — Visa | `PVIT_ACCOUNT_CODE_VISA` | `ACC_xxxxxxxxxxxxx` |
| Account code marchand — GIMAC | `PVIT_ACCOUNT_CODE_GIMAC` | `ACC_xxxxxxxxxxxxx` |
| Mot de passe API (pour le token) | `PVIT_API_PASSWORD` | `••••••••` (secret) |

> ⚠️ Le `PVIT_API_PASSWORD` est un **vrai secret** — ne jamais le committer en clair. Les « URL codes » et « account codes » sont des identifiants d'endpoint/compte, pas des secrets cryptographiques, mais restent propres à ton compte.

### 1.3 Authentification des requêtes
Toutes les requêtes métier (link, status, kyc, give-change) s'authentifient avec un **token** (le « secret ») passé dans l'en-tête :
```
X-Secret: {token}
```
Le token s'obtient via l'endpoint `renew-secret` (§2) et **expire** (≈ 3600 s). Un token est propre à **un account code** (donc un token par opérateur : airtel / moov / visa).

---

## 2. Obtenir un token — `renew-secret`

**Génère le token (`X-Secret`) utilisé par tous les autres appels.**

```
POST https://api.mypvit.pro/v2/{PVIT_API_SECRET_CODE_URLCODE}/renew-secret
Content-Type: application/x-www-form-urlencoded
```

**Body (form-urlencoded) :**
| Champ | Valeur |
|---|---|
| `operationAccountCode` | l'account code marchand (airtel/moov/visa) |
| `password` | `PVIT_API_PASSWORD` |

**Réponse (exemple) :**
```json
{ "secret": "sk_live_xxxxxxxx...", "expires_in": 3600 }
```
Le token se lit dans `secret` (fallbacks observés : `token`, `access_token`). `expires_in` en secondes (défaut 3600).

**Bonnes pratiques (tirées du code qui marche) :**
- **Cache** le token (ex. table `pvit_tokens`) par `account_code` et réutilise-le tant que non expiré.
- Applique une **marge de 60 s** avant l'expiration : `expires_at = now + expires_in*1000 - 60000`.
- Sur un appel ultérieur renvoyant `AUTHENTICATION_FAILED` ou HTTP `401` → **force un nouveau token** et rejoue la requête une fois.

<details><summary>Réf. code : <code>getMyPVitAccessToken()</code> — routes/transactionRoutes.js:96-164</summary>

- URL : `${PVIT_BASE_URL}/v2/${pvitUrlCode}/renew-secret` (`:117`)
- Body : `URLSearchParams({ operationAccountCode, password })` (`:118-121`)
- Header : `Content-Type: application/x-www-form-urlencoded` (`:127`)
- Token lu : `response.data.secret || .token || .access_token` (`:130`)
</details>

---

## 3. Vérification d'identité (optionnel) — `kyc`

**Vérifie qu'un numéro correspond bien à un compte mobile money (récupère le nom du titulaire).** Utilisé avant un paiement (informatif) et **obligatoire avant un remboursement** (récupérer `firstname`).

```
GET https://api.mypvit.pro/v2/{URL_CODE}/kyc?customerAccountNumber={phone}&operatorCode={OPERATOR}
X-Secret: {token}
```

| Query param | Description |
|---|---|
| `customerAccountNumber` | numéro local gabonais **9 chiffres** (ex. `074000000`) |
| `operatorCode` | `AIRTEL_MONEY` \| `MOOV_MONEY` \| `GIMAC` |

**Réponse (exemple) :** `{ "firstname": "...", "lastname": "...", ... }`

> Deux variantes observées dans le code :
> - Dans `createInvoice` : header `X-Secret: {token}`, timeout court (5 s), **erreur ignorée** (le paiement continue). (`:287`)
> - Dans `kyc-refund` : appel avec un **URL code KYC dédié** (`PVIT_KYC_TOKEN`, ex. `TECT7AMXRD5VOOHF`) et **sans** `X-Secret` (juste `Content-Type: application/json`). (`:2306-2314`)

---

## 4. Initier un paiement — `link` (Transaction LINK)

**Crée un lien de paiement. Le client est ensuite redirigé vers ce lien pour payer.**

```
POST https://api.mypvit.pro/{PVIT_LINK_URL_CODE}/link
Content-Type: application/json
Accept: application/json
X-Secret: {token}
```

**Payload :**
```json
{
  "agent": "API_BACKEND",
  "amount": 50000,
  "callback_url_code": "WPT7G",
  "customer_account_number": "074000000",
  "merchant_operation_account_code": "ACC_xxxxxxxxxxxxx",
  "transaction_type": "PAYMENT",
  "owner_charge": "MERCHANT",
  "owner_charge_operator": "MERCHANT",
  "free_info": "Info libre",
  "product": "NOM PRODUIT",
  "operator_code": "AIRTEL_MONEY",
  "reference": "REF123ABC456",
  "service": "RESTLINK",
  "success_redirection_url_code": "UUZGL",
  "failed_redirection_url_code": "TSJR0"
}
```

**Champs :**
| Champ | Obligatoire | Description / contraintes |
|---|---|---|
| `agent` | ✅ | Constante `"API_BACKEND"` |
| `amount` | ✅ | **Entier** (FCFA), pas de décimales (`parseInt`) |
| `callback_url_code` | ✅ | Code du webhook (`PVIT_CALLBACK_CODE`) → PVIT notifiera cette URL |
| `customer_account_number` | ✅ | Numéro **9 chiffres** normalisé |
| `merchant_operation_account_code` | ✅ | Account code de l'opérateur choisi |
| `transaction_type` | ✅ | `"PAYMENT"` |
| `owner_charge` | ✅ | Qui paie les frais → `"MERCHANT"` |
| `owner_charge_operator` | ✅ | Frais opérateur → `"MERCHANT"` |
| `free_info` | ✅ | Texte libre, **≤ 15 caractères**, sans accents |
| `product` | ✅ | Nom produit, **≤ 15 caractères**, sans accents, majuscules |
| `operator_code` | ✅ | `AIRTEL_MONEY` \| `MOOV_MONEY` |
| `reference` | ✅ | **Réf. unique, ≤ 15 caractères, alphanumérique**. Recommandé : base + horodatage base36 |
| `service` | ✅ | `RESTLINK` (mobile money) \| `VISA_MASTERCARD` (carte) \| `WEB` (GIMAC/générique) |
| `success_redirection_url_code` | ✅* | Code URL de retour succès — **obligatoire pour les liens de paiement** |
| `failed_redirection_url_code` | ✅* | Code URL de retour échec — **obligatoire pour les liens de paiement** |

**Réponse (exemple) :**
```json
{
  "status": "PENDING",
  "url": "https://api.mypvit.pro/transaction-link/XYZ/payment",
  "reference_id": "...",
  "transactionId": "..."
}
```
| Champ réponse | Usage |
|---|---|
| `status` | `PENDING` / `SUCCESS` = OK ; `FAILED` ou `status_code=400` = échec |
| `url` | **URL de paiement** vers laquelle rediriger le client. Si ce n'est pas une URL absolue, reconstruire : `https://api.mypvit.pro/transaction-link/{url}/payment` |
| `reference_id` / `transactionId` | identifiant transaction PVIT (à stocker comme `bill_id`) |

> ⚠️ **Garde le lien `reference` ↔ transaction** en base : c'est cette `reference` (≤15 car.) que PVIT te renverra dans le webhook (`merchantReferenceId`).

<details><summary>Réf. code : POST /createInvoice — routes/transactionRoutes.js:314-413</summary>

Payload `:314-332`, redirect codes `:331-332`, URL `:338-339`, headers `:344-348`, retry token `:357-376`, parsing réponse `:392-415`.
</details>

---

## 5. Rediriger le client & retour

1. Le backend renvoie l'`url` de paiement au frontend.
2. Le frontend redirige : `window.location.href = paymentUrl`.
3. Le client paie sur le portail PVIT (choix opérateur, saisie n°, validation USSD).
4. PVIT redirige le navigateur vers la page correspondant à `success_redirection_url_code` / `failed_redirection_url_code` (configurées dans ton dashboard PVIT).
5. **En parallèle**, PVIT appelle ton **webhook** (§7) en server-to-server — c'est **lui** qui fait foi pour confirmer le paiement.

> ⚠️ Ne considère **jamais** un paiement confirmé sur la seule base de la redirection navigateur. La source de vérité = le **webhook** + une **vérification de statut** (§6).

---

## 6. Vérifier le statut — `status`

**Poll côté serveur pour connaître l'état réel d'une transaction.**

```
GET https://api.mypvit.pro/{PVIT_CHECK_STATUS_URL_CODE}/status?transactionId={ref}&accountOperationCode={ACCOUNT}&transactionOperation={OP}
X-Secret: {token}
```

| Query param | Description |
|---|---|
| `transactionId` | la `reference` (ou `bill_id`) de la transaction |
| `accountOperationCode` | account code marchand |
| `transactionOperation` | `PAYMENT` (paiement) \| `GIVE_CHANGE` (remboursement) |

**Réponse :** `{ "status": "SUCCESS" | "PENDING" | "FAILED", ... }`

> **Astuce du code en prod** : comme on ne sait pas toujours quel opérateur a servi, on **boucle sur tous les account codes** (airtel, moov, gimac, visa) jusqu'à obtenir une réponse avec un `status`. (`:1760-1781`)
>
> Deux formes d'URL observées selon l'endpoint appelé :
> - sans `/v2/` : `https://api.mypvit.pro/{CHECK_STATUS_URL_CODE}/status?...` (`:1767`)
> - avec `/v2/` : `https://api.mypvit.pro/v2/{urlCode}/status?...` (`:1959`)
> Les deux fonctionnent selon le code URL fourni ; utilise celui que PVIT t'a donné.

---

## 7. Webhook / Callback PVIT (⭐ source de vérité)

PVIT envoie une requête **POST server-to-server** à l'URL associée à ton `callback_url_code` (ex. `WPT7G`), **à chaque changement d'état** d'un paiement OU d'un remboursement.

```
POST {ton_url_de_callback_enregistrée_chez_PVIT}
Content-Type: application/json   (ou form-urlencoded selon config)
```

**Champs reçus (noms variables selon format — gère les deux) :**
| Donnée | Champs possibles |
|---|---|
| ID transaction PVIT | `transactionId` \| `billingid` |
| Ta référence | `merchantReferenceId` \| `reference` |
| Statut | `status` \| `state` |
| Type d'opération | `transactionOperation` (`PAYMENT` \| `GIVE_CHANGE`) |
| Montant | `amount` |
| Message (si échec) | `message` |

**Statuts « payé/réussi »** (à traiter comme succès) : `SUCCESS`, `SUCCESSFUL`, `paid`, `completed`, `success`.
**Statuts « échec »** : `FAILED`, `failed`, `error`.

**Distinguer paiement vs remboursement :** `transactionOperation === 'GIVE_CHANGE'` **ou** la référence commence par `GCH` → c'est un **remboursement** ; sinon c'est un **paiement**.

### 7.1 ⚠️ Accusé de réception OBLIGATOIRE
PVIT attend une réponse **HTTP 200** avec un accusé, sinon il **renvoie** le callback (retries). Réponds **toujours 200**, même en cas d'erreur interne ou de statut non payé, avec :

```json
{ "responseCode": "{callback_url_code}", "transactionId": "{transactionId reçu}" }
```
(`responseCode` = ton code de callback, ex. `WPT7G`.)

### 7.2 Logique recommandée (du code en prod)
```
1. Extraire bill_id, ext_ref, status, transactionOperation
2. SI (transactionOperation == GIVE_CHANGE OU ext_ref commence par 'GCH')
      → traiter remboursement (maj payout) → répondre 200 accusé
3. SINON SI status ∉ {SUCCESS, paid, completed, success}
      → répondre 200 accusé (rien à faire)
4. SINON (paiement confirmé)
      → marquer la transaction payée dans TA base
      → déclencher TA logique métier (email, activation, etc.)
      → répondre 200 accusé
```

> 🔴 **Sécurité** : ce webhook **n'est pas protégé par le CORS** (le CORS ne s'applique qu'aux navigateurs, pas aux appels server-to-server). Ajoute une **vérification** : signature/secret partagé fourni par PVIT, allowlist d'IP, et/ou contrôle du `amount` reçu contre le montant attendu, **avant** de marquer payé. Idempotence recommandée (ignorer un callback déjà traité).

<details><summary>Réf. code : POST /updateFactureStatus — routes/transactionRoutes.js:761-857 · accusé :40-52</summary></details>

---

## 8. Remboursement / versement — `give-change` (GIVE_CHANGE)

**Envoie de l'argent vers un client (remboursement de caution, cashback, payout).**

**Pré-requis observés :** faire un **KYC** du bénéficiaire d'abord (§3), montant **≥ 100**, référence préfixée `GCH`.

```
POST https://api.mypvit.pro/v2/{PVIT_GIVE_CHANGE_URL_CODE}/rest
Content-Type: application/json
Accept: application/json
X-Secret: {token}
```

**Payload** (identique à `link` sauf `transaction_type` et `service`) :
```json
{
  "agent": "API_BACKEND",
  "amount": 50000,
  "callback_url_code": "WPT7G",
  "customer_account_number": "074000000",
  "merchant_operation_account_code": "ACC_xxxxxxxxxxxxx",
  "transaction_type": "GIVE_CHANGE",
  "owner_charge": "MERCHANT",
  "owner_charge_operator": "MERCHANT",
  "free_info": "Remb-caution",
  "product": "Caution-ref",
  "operator_code": "AIRTEL_MONEY",
  "reference": "GCH0042K3X9ABCD",
  "service": "RESTFUL"
}
```
Différences vs `link` :
- `transaction_type`: **`"GIVE_CHANGE"`**
- `service`: **`"RESTFUL"`**
- `reference`: préfixe **`GCH`** recommandé (permet au webhook de router vers le remboursement)
- **Pas** de `success/failed_redirection_url_code` (pas de redirection navigateur)

**Réponse :** `{ "status": "SUCCESS" | "PENDING" | "FAILED", ... }`
- `SUCCESS` immédiat = versement synchrone réussi.
- `PENDING` = attendre le **webhook** (`transactionOperation: GIVE_CHANGE`) ou poller `status` avec `transactionOperation=GIVE_CHANGE`.

<details><summary>Réf. code : POST /pvit/refund-caution — routes/transactionRoutes.js:2497-2541</summary>

Payload `:2497-2511`, URL `:2513`, headers `:2529`, statut immédiat `:2536-2542`.
</details>

---

## 9. Récapitulatif des valeurs constantes

**Opérateurs (`operator_code`) :** `AIRTEL_MONEY`, `MOOV_MONEY`, `GIMAC`
**Services (`service`) :** `RESTLINK` (mobile money via lien), `VISA_MASTERCARD` (carte), `WEB` (GIMAC/générique), `RESTFUL` (give-change)
**Types (`transaction_type`) :** `PAYMENT`, `GIVE_CHANGE`
**Statuts succès :** `SUCCESS`, `SUCCESSFUL`, `paid`, `completed`, `success`
**Statuts échec :** `FAILED`, `failed`, `error`
**Statut en attente :** `PENDING`

**Normalisation téléphone (→ 9 chiffres locaux gabonais) :**
- `+241XXXXXXXX` → `0XXXXXXXX` (retire `+241`, ajoute `0`)
- `241XXXXXXXX` → `0XXXXXXXX`
- `XXXXXXXX` (8 chiffres commençant par 6 ou 7) → `0XXXXXXXX`

---

## 10. Checklist d'intégration dans une nouvelle app

Avec ce document, intégrer PVIT ailleurs se résume à :

1. **Créer/obtenir un compte marchand PVIT** → récupérer :
   - le mot de passe API,
   - les **account codes** par opérateur,
   - les **URL codes** (renew-secret, link, status, kyc, give-change),
   - créer un **callback code** + les **redirection url codes** (succès/échec) dans le dashboard.
2. **Renseigner le `.env`** de la nouvelle app (tableau §1.2).
3. **Copier la couche PVIT** (idéalement un module `pvit.js` : `getToken`, `createPayment`, `checkStatus`, `kyc`, `giveChange`, `verifyWebhook`).
4. **Exposer 1 endpoint webhook** (POST) qui répond l'accusé 200 (§7.1) et appelle **ta** logique métier.
5. **Créer une table de tokens** (cache `X-Secret` par account code) — ex. `pvit_tokens(account_code UNIQUE, access_token, expires_at, name)`.
6. **Stocker chaque transaction** avec sa `reference` (≤15 car.) pour la rapprocher du webhook.
7. **Sécuriser le webhook** (signature/secret/IP + contrôle du montant).

---

## 11. Correspondance endpoints ↔ code source (projet actuel)

| Fonction PVIT | Endpoint backend actuel | Ligne |
|---|---|---|
| Obtenir token | `getMyPVitAccessToken()` | `routes/transactionRoutes.js:96` |
| Init paiement (`link`) | `POST /transactions/createInvoice` | `:170` |
| KYC (paiement) | dans `createInvoice` | `:287` |
| KYC (remboursement) | `POST /transactions/pvit/kyc-refund` | `:2281` |
| Vérifier statut | `GET /transactions/checkPaymentStatus/:id` | `:1722` |
| Vérifier statut (fallback) | `GET /transactions/pvit/status/:reference` | `:1908` |
| Webhook (callback WPT7G) | `POST /transactions/updateFactureStatus` | `:761` |
| Remboursement (`give-change`) | `POST /transactions/pvit/refund-caution` | `:2332` |
| Statut remboursement | `POST /transactions/pvit/checkRefundStatus` | `:2592` |
| Accusé PVIT | `repondreAvecAccusePVIT()` | `:40` |

---

*Reconstruit par rétro-ingénierie de l'intégration en production `routes/transactionRoutes.js`. Les valeurs d'« URL codes »/« account codes » citées en exemple appartiennent au compte marchand du projet actuel — une autre application utilise **ses propres** codes fournis par PVIT.*
