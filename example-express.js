/**
 * example-express.js — Exemple COMPLET de branchement du module PVIT.
 *
 * Montre les 3 points à câbler sur une nouvelle app :
 *   1. init du client (config + store)
 *   2. endpoint d'initiation de paiement
 *   3. endpoint webhook (accusé 200 + TA logique métier)
 *
 * Lance : `node example-express.js` (après `npm i express axios dotenv`).
 * Adapte `onPaymentConfirmed` / `onRefundConfirmed` à ta base de données.
 */

require('dotenv').config();
const express = require('express');
const { createPvitClient } = require('./pvit');
const { loadPvitConfigFromEnv } = require('./config');
// const mysql = require('mysql2/promise');
// const { createMysqlTokenStore } = require('./mysql-token-store');

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// --- 1. Initialisation du client PVIT ---------------------------------------
// En prod, branche un store persistant :
//   const pool = mysql.createPool({ ... });
//   const tokenStore = createMysqlTokenStore(pool);
const pvit = createPvitClient({
    ...loadPvitConfigFromEnv(),
    // tokenStore,
    logger: console.log
});

// =====================================================================
//  TA logique métier — à remplacer par tes accès base de données.
// =====================================================================
async function onPaymentConfirmed({ reference, transactionId, amount }) {
    console.log(`✅ Paiement confirmé: ref=${reference} tx=${transactionId} montant=${amount}`);
    // TODO: UPDATE commandes SET statut='payé' WHERE reference = ?
    // TODO: envoyer email, activer l'accès, etc.
}
async function onRefundConfirmed({ reference, success, message }) {
    console.log(`💸 Remboursement ${success ? 'réussi' : 'échoué'}: ref=${reference} ${message || ''}`);
    // TODO: UPDATE payouts SET status = ? WHERE reference = ?
}

// --- 2. Initier un paiement -------------------------------------------------
app.post('/pay', async (req, res) => {
    try {
        const { amount, phone, paymentMethod, product, description } = req.body;
        const result = await pvit.createPayment({
            amount,
            phone,
            paymentMethod,               // 'airtel' | 'moov' | 'visa' ...
            product: product || 'COMMANDE',
            freeInfo: description || 'Paiement'
            // reference: 'CMD-123'       // sinon générée automatiquement
        });
        // Stocke result.reference <-> ta commande AVANT de renvoyer (pour le webhook)
        // await db.query('INSERT INTO transactions (reference, bill_id, amount) VALUES (?,?,?)', [...]);
        res.json({
            payment_url: result.paymentUrl,   // -> le front redirige ici
            reference: result.reference,
            bill_id: result.billId,
            status: result.status
        });
    } catch (err) {
        console.error('Erreur /pay:', err.pvit || err.message);
        res.status(500).json({ error: 'Échec initiation paiement', details: err.pvit || err.message });
    }
});

// --- 3. Webhook PVIT (URL enregistrée via callback_url_code) -----------------
// ⚠️ Réponds TOUJOURS 200 avec l'accusé, sinon PVIT renvoie le callback.
app.post('/pvit/webhook', async (req, res) => {
    const evt = pvit.parseWebhook(req.body);
    console.log('🔔 Webhook PVIT:', evt);

    try {
        // 🔒 TODO SÉCURITÉ : vérifier la signature/secret PVIT + le montant attendu ici,
        //    et l'idempotence (ignorer un event déjà traité), AVANT toute écriture.

        if (evt.isGiveChange) {
            if (evt.isPaid || evt.isFailed) {
                await onRefundConfirmed({ reference: evt.reference, success: evt.isPaid, message: evt.message });
            }
        } else if (evt.isPaid) {
            await onPaymentConfirmed({ reference: evt.reference, transactionId: evt.transactionId, amount: evt.amount });
        }
        // statut PENDING ou non payé -> rien à faire, on accuse quand même.
    } catch (err) {
        console.error('Erreur traitement webhook:', err.message);
        // on accuse quand même réception pour éviter les renvois en boucle
    }

    return res.status(200).json(pvit.buildAck(req.body));
});

// --- (Optionnel) Vérification manuelle de statut ----------------------------
app.get('/pvit/status/:reference', async (req, res) => {
    try {
        const { reference } = req.params;
        const operation = reference.startsWith('GCH') ? 'GIVE_CHANGE' : 'PAYMENT';
        const result = await pvit.checkStatus({ reference, operation });
        res.json(result);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// --- (Optionnel) Remboursement ----------------------------------------------
app.post('/refund', async (req, res) => {
    try {
        const { amount, phone, operatorCode } = req.body;
        // KYC recommandé avant un payout :
        // const token = await pvit.getToken(pvit.resolveAccount(operatorCode).accountCode);
        // const id = await pvit.kyc(phone, operatorCode, { token });
        const result = await pvit.giveChange({ amount, phone, operatorCode });
        res.json(result);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`Exemple PVIT sur http://localhost:${PORT}`));
