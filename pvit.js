/**
 * pvit.js — Client PVIT / MyPVit réutilisable (framework-agnostic)
 * =================================================================
 * Couche "provider pure" extraite d'une intégration en production.
 * AUCUNE logique métier, AUCUN SQL : uniquement les appels API PVIT.
 *
 * Fournit : getToken · kyc · createPayment · checkStatus · giveChange
 *           parseWebhook · buildAck · helpers (normalizePhone, buildReference…)
 *
 * Dépendance : axios.
 *
 * Usage :
 *   const { createPvitClient } = require('./pvit');
 *   const pvit = createPvitClient({ ...config... });
 *   const { paymentUrl, billId } = await pvit.createPayment({ ... });
 *
 * Voir README.md et example-express.js pour le branchement complet.
 */

const axios = require('axios');

const DEFAULT_BASE_URL = 'https://api.mypvit.pro';

/** Statuts renvoyés par PVIT considérés comme un succès. */
const SUCCESS_STATUSES = ['SUCCESS', 'SUCCESSFUL', 'paid', 'completed', 'success'];
/** Statuts renvoyés par PVIT considérés comme un échec. */
const FAILURE_STATUSES = ['FAILED', 'failed', 'error', 'ERROR'];

/** Normalise un statut PVIT en 'SUCCESS' | 'FAILED' | 'PENDING'. */
function normalizeStatus(raw) {
    if (!raw) return 'PENDING';
    if (SUCCESS_STATUSES.includes(raw)) return 'SUCCESS';
    if (FAILURE_STATUSES.includes(raw)) return 'FAILED';
    return 'PENDING';
}

/**
 * Normalise un numéro gabonais au format local 9 chiffres (0XXXXXXXX).
 *  +241XXXXXXXX / 241XXXXXXXX / XXXXXXXX(8, préfixe 6|7) -> 0XXXXXXXX
 */
function normalizePhone(msisdn) {
    let p = String(msisdn || '').trim().replace(/\s+/g, '');
    if (p.startsWith('+241')) p = '0' + p.substring(4);
    else if (p.startsWith('241')) p = '0' + p.substring(3);
    if (p.length === 8 && (p.startsWith('7') || p.startsWith('6'))) p = '0' + p;
    return p;
}

/** Retire les accents (pour free_info / product : ASCII, <= 15 car.). */
function removeAccents(str) {
    if (typeof str !== 'string') return '';
    return str.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/**
 * Génère une référence unique <= 15 caractères, alphanumérique,
 * à partir d'une base + un horodatage base36.
 *  ex. buildReference('CMD-42') -> 'CMD42K3X9ABCD'
 * Pour un remboursement, passer { prefix: 'GCH' }.
 */
function buildReference(base = 'REF', { prefix = '' } = {}) {
    const time = Date.now().toString(36).toUpperCase(); // ~8 car.
    const clean = removeAccents(String(base)).replace(/[^a-zA-Z0-9]/g, '');
    const room = 15 - prefix.length - time.length;
    const head = clean.substring(0, Math.max(0, room));
    return (prefix + head + time).substring(0, 15);
}

/** Store de tokens en mémoire par défaut (à remplacer par une table en prod). */
function createMemoryTokenStore() {
    const map = new Map();
    return {
        async get(accountCode) { return map.get(accountCode) || null; },
        async set(accountCode, data) { map.set(accountCode, data); }
    };
}

/**
 * Crée un client PVIT configuré.
 * @param {object} config
 * @param {string} [config.baseUrl='https://api.mypvit.pro']
 * @param {string} config.password                 - PVIT_API_PASSWORD (secret)
 * @param {object} config.accountCodes             - { airtel, moov, gimac, visa }
 * @param {object} config.urlCodes                 - { renewSecret, link, status, kyc, giveChange }
 * @param {string} config.callbackCode             - code du webhook enregistré chez PVIT
 * @param {string} [config.successUrlCode]         - code URL retour succès
 * @param {string} [config.failedUrlCode]          - code URL retour échec
 * @param {object} [config.tokenStore]             - { get(accountCode), set(accountCode, {token, expiresAt}) }
 * @param {number} [config.timeout=45000]          - timeout axios (ms) pour link/give-change
 * @param {function} [config.logger=console.log]
 */
function createPvitClient(config) {
    const {
        baseUrl = DEFAULT_BASE_URL,
        password,
        accountCodes = {},
        urlCodes = {},
        callbackCode,
        successUrlCode,
        failedUrlCode,
        tokenStore = createMemoryTokenStore(),
        timeout = 45000,
        logger = () => {}
    } = config || {};

    if (!password) throw new Error('[pvit] config.password (PVIT_API_PASSWORD) est requis');
    if (!callbackCode) throw new Error('[pvit] config.callbackCode est requis');
    if (!urlCodes.renewSecret) throw new Error('[pvit] config.urlCodes.renewSecret est requis');
    if (!urlCodes.link) throw new Error('[pvit] config.urlCodes.link est requis');

    const log = (...a) => { try { logger('[pvit]', ...a); } catch (_) {} };

    /** Résout l'account code + libellé pour un operator_code. */
    function resolveAccount(operatorCode) {
        switch (operatorCode) {
            case 'MOOV_MONEY': return { accountCode: accountCodes.moov, name: 'Moov' };
            case 'GIMAC':      return { accountCode: accountCodes.gimac, name: 'gimac' };
            case 'VISA':
            case 'MASTERCARD': return { accountCode: accountCodes.visa, name: 'Visa' };
            case 'AIRTEL_MONEY':
            default:           return { accountCode: accountCodes.airtel, name: 'airtel' };
        }
    }

    /** Déduit operator_code depuis une méthode de paiement libre. */
    function resolveOperator(paymentMethod, phone) {
        const m = String(paymentMethod || '').toLowerCase();
        if (m === 'airtel' || m === 'airtel_money') return 'AIRTEL_MONEY';
        if (m === 'moov' || m === 'moov_money') return 'MOOV_MONEY';
        if (m === 'gimac') return 'GIMAC';
        if (m === 'visa' || m === 'mastercard' || m === 'card') return 'VISA';
        // Fallback préfixe (imparfait : 060 = Airtel, autres 06 = Moov)
        const p = normalizePhone(phone);
        if (p.startsWith('060')) return 'AIRTEL_MONEY';
        if (p.startsWith('06')) return 'MOOV_MONEY';
        return 'AIRTEL_MONEY';
    }

    /** Déduit le service PVIT depuis l'operator_code. */
    function resolveService(operatorCode) {
        if (operatorCode === 'VISA' || operatorCode === 'MASTERCARD') return 'VISA_MASTERCARD';
        if (operatorCode === 'GIMAC') return 'WEB';
        return 'RESTLINK';
    }

    // ---------------------------------------------------------------
    // 1) TOKEN — renew-secret
    // ---------------------------------------------------------------
    async function getToken(accountCode, { force = false, name = 'unknown' } = {}) {
        if (!accountCode) throw new Error('[pvit] accountCode requis pour getToken');

        if (!force) {
            const cached = await tokenStore.get(accountCode);
            if (cached && cached.token && cached.expiresAt && Date.now() < cached.expiresAt) {
                log('token réutilisé (cache) pour', accountCode);
                return cached.token;
            }
        }

        const url = `${baseUrl}/v2/${urlCodes.renewSecret}/renew-secret`;
        const body = new URLSearchParams({ operationAccountCode: accountCode, password }).toString();
        log('génération token pour', accountCode);

        const { data } = await axios.post(url, body, {
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        });

        const token = data.secret || data.token || data.access_token;
        if (!token) throw new Error('[pvit] token absent de la réponse renew-secret');
        const expiresIn = data.expires_in || 3600;
        const expiresAt = Date.now() + expiresIn * 1000 - 60000; // marge 60s

        await tokenStore.set(accountCode, { token, expiresAt, name });
        return token;
    }

    /** Exécute fn(token) ; en cas d'AUTHENTICATION_FAILED/401, régénère le token et rejoue une fois. */
    async function withFreshTokenRetry(accountCode, name, fn) {
        const token = await getToken(accountCode, { name });
        try {
            return await fn(token);
        } catch (err) {
            const isAuth = err.response?.data?.error === 'AUTHENTICATION_FAILED' || err.response?.status === 401;
            if (!isAuth) throw err;
            log('token expiré/invalide -> régénération forcée');
            const fresh = await getToken(accountCode, { force: true, name });
            return await fn(fresh);
        }
    }

    // ---------------------------------------------------------------
    // 2) KYC (optionnel)
    // ---------------------------------------------------------------
    async function kyc(phone, operatorCode, { token, throwOnError = false } = {}) {
        const cleanPhone = normalizePhone(phone);
        const code = urlCodes.kyc || urlCodes.renewSecret;
        const url = `${baseUrl}/v2/${code}/kyc?customerAccountNumber=${cleanPhone}&operatorCode=${operatorCode}`;
        try {
            const headers = token ? { 'X-Secret': token } : { 'Content-Type': 'application/json' };
            const { data } = await axios.get(url, { headers, timeout: 5000 });
            return { success: true, data };
        } catch (err) {
            if (throwOnError) throw err;
            log('KYC ignoré (erreur):', err.message);
            return { success: false, data: null, error: err.response?.data || err.message };
        }
    }

    // ---------------------------------------------------------------
    // 3) CREATE PAYMENT — link (Transaction LINK)
    // ---------------------------------------------------------------
    /**
     * @returns {Promise<{paymentUrl, billId, reference, status, raw}>}
     */
    async function createPayment(params) {
        const {
            amount,
            phone,
            reference,               // si absent -> généré
            operatorCode,            // si absent -> déduit de paymentMethod/phone
            paymentMethod,
            product = 'PRODUCT',
            freeInfo = 'Paiement',
            runKyc = true
        } = params;

        if (amount == null || !phone) throw new Error('[pvit] amount et phone requis');

        const cleanPhone = normalizePhone(phone);
        const operator = operatorCode || resolveOperator(paymentMethod, cleanPhone);
        const service = resolveService(operator);
        const { accountCode, name } = resolveAccount(operator);
        if (!accountCode) throw new Error(`[pvit] account code manquant pour ${operator}`);

        const ref = (reference || buildReference('PAY')).substring(0, 15);
        const safeProduct = removeAccents(product).substring(0, 15).toUpperCase();
        const safeFreeInfo = removeAccents(freeInfo).substring(0, 15);

        const payload = {
            agent: 'API_BACKEND',
            amount: parseInt(amount, 10),
            callback_url_code: callbackCode,
            customer_account_number: cleanPhone,
            merchant_operation_account_code: accountCode,
            transaction_type: 'PAYMENT',
            owner_charge: 'MERCHANT',
            owner_charge_operator: 'MERCHANT',
            free_info: safeFreeInfo,
            product: safeProduct,
            operator_code: operator,
            reference: ref,
            service
        };
        if (successUrlCode) payload.success_redirection_url_code = successUrlCode;
        if (failedUrlCode) payload.failed_redirection_url_code = failedUrlCode;

        if (runKyc) {
            const token = await getToken(accountCode, { name });
            await kyc(cleanPhone, operator, { token });
        }

        const url = `${baseUrl}/${urlCodes.link}/link`;
        const data = await withFreshTokenRetry(accountCode, name, (token) =>
            axios.post(url, payload, {
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Secret': token },
                timeout
            }).then(r => r.data)
        );

        if (data.status === 'FAILED' || String(data.status_code) === '400') {
            const e = new Error('[pvit] échec création lien de paiement');
            e.pvit = data;
            throw e;
        }

        const rawUrl = data.url || '';
        const paymentUrl = rawUrl.startsWith('http')
            ? rawUrl
            : `${baseUrl}/transaction-link/${rawUrl}/payment`;
        const billId = data.reference_id || data.transactionId || data.merchant_reference_id || ref;

        return { paymentUrl, billId, reference: ref, status: data.status, raw: data };
    }

    // ---------------------------------------------------------------
    // 4) CHECK STATUS — status
    // ---------------------------------------------------------------
    /**
     * Vérifie le statut d'une transaction. Si accountCode non fourni,
     * essaie tous les comptes configurés jusqu'à obtenir une réponse.
     * @returns {Promise<{status:'SUCCESS'|'FAILED'|'PENDING', accountCode, raw}>}
     */
    async function checkStatus({ reference, operation = 'PAYMENT', accountCode } = {}) {
        if (!reference) throw new Error('[pvit] reference requise pour checkStatus');
        const statusCode = urlCodes.status;
        if (!statusCode) throw new Error('[pvit] urlCodes.status non configuré');

        const tryAccount = async (acc) => {
            const token = await getToken(acc, { name: 'status' });
            const url = `${baseUrl}/${statusCode}/status?transactionId=${reference}&accountOperationCode=${acc}&transactionOperation=${operation}`;
            const { data } = await axios.get(url, { headers: { 'X-Secret': token } });
            if (data && data.status) return { status: normalizeStatus(data.status), accountCode: acc, raw: data };
            return null;
        };

        const accounts = accountCode
            ? [accountCode]
            : [accountCodes.airtel, accountCodes.moov, accountCodes.gimac, accountCodes.visa].filter(Boolean);

        for (const acc of accounts) {
            try {
                const res = await tryAccount(acc);
                if (res) return res;
            } catch (err) {
                log('checkStatus échec avec', acc, ':', err.response?.data || err.message);
            }
        }
        return { status: 'PENDING', accountCode: null, raw: null };
    }

    // ---------------------------------------------------------------
    // 5) GIVE_CHANGE — remboursement / payout
    // ---------------------------------------------------------------
    /**
     * @returns {Promise<{status, reference, raw}>}
     */
    async function giveChange(params) {
        const {
            amount,
            phone,
            reference,                 // si absent -> généré avec préfixe GCH
            operatorCode,
            paymentMethod,
            product = 'Payout',
            freeInfo = 'Payout'
        } = params;

        if (amount == null || !phone) throw new Error('[pvit] amount et phone requis');
        if (!urlCodes.giveChange) throw new Error('[pvit] urlCodes.giveChange non configuré');

        const cleanPhone = normalizePhone(phone);
        const operator = operatorCode || resolveOperator(paymentMethod, cleanPhone);
        const { accountCode, name } = resolveAccount(operator);
        if (!accountCode) throw new Error(`[pvit] account code manquant pour ${operator}`);

        const ref = (reference || buildReference('CHG', { prefix: 'GCH' })).substring(0, 15);

        const payload = {
            agent: 'API_BACKEND',
            amount: parseInt(amount, 10),
            callback_url_code: callbackCode,
            customer_account_number: cleanPhone,
            merchant_operation_account_code: accountCode,
            transaction_type: 'GIVE_CHANGE',
            owner_charge: 'MERCHANT',
            owner_charge_operator: 'MERCHANT',
            free_info: removeAccents(freeInfo).substring(0, 15),
            product: removeAccents(product).substring(0, 15),
            operator_code: operator,
            reference: ref,
            service: 'RESTFUL'
        };

        const url = `${baseUrl}/v2/${urlCodes.giveChange}/rest`;
        const data = await withFreshTokenRetry(accountCode, name, (token) =>
            axios.post(url, payload, {
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Secret': token },
                timeout
            }).then(r => r.data)
        );

        return { status: normalizeStatus(data.status), reference: ref, raw: data };
    }

    // ---------------------------------------------------------------
    // 6) WEBHOOK — parsing + accusé
    // ---------------------------------------------------------------
    /**
     * Normalise le corps d'un callback PVIT (supporte les variantes de noms).
     * @returns {{ transactionId, reference, status, operation, amount, message, isGiveChange, isPaid, isFailed, raw }}
     */
    function parseWebhook(body = {}) {
        const transactionId = body.transactionId || body.billingid || body.bill_id;
        const reference = body.merchantReferenceId || body.reference;
        const rawStatus = body.status || body.state;
        const operation = body.transactionOperation ||
            (reference && String(reference).startsWith('GCH') ? 'GIVE_CHANGE' : 'PAYMENT');
        const status = normalizeStatus(rawStatus);
        return {
            transactionId,
            reference,
            status,
            operation,
            amount: body.amount,
            message: body.message,
            isGiveChange: operation === 'GIVE_CHANGE' || (reference && String(reference).startsWith('GCH')),
            isPaid: status === 'SUCCESS',
            isFailed: status === 'FAILED',
            raw: body
        };
    }

    /**
     * Construit l'accusé de réception à renvoyer à PVIT (HTTP 200 obligatoire).
     * @returns {{ responseCode, transactionId }}
     */
    function buildAck(body = {}) {
        const transactionId = body.transactionId || body.reference_id || body.billingid || body.bill_id;
        return { responseCode: callbackCode, transactionId };
    }

    return {
        // core
        getToken,
        kyc,
        createPayment,
        checkStatus,
        giveChange,
        parseWebhook,
        buildAck,
        // helpers
        normalizePhone,
        buildReference,
        resolveOperator,
        resolveService,
        resolveAccount,
        normalizeStatus,
        // constantes
        SUCCESS_STATUSES,
        FAILURE_STATUSES
    };
}

module.exports = {
    createPvitClient,
    // exports utilitaires (utilisables sans client)
    normalizePhone,
    buildReference,
    normalizeStatus,
    removeAccents,
    createMemoryTokenStore,
    SUCCESS_STATUSES,
    FAILURE_STATUSES,
    DEFAULT_BASE_URL
};
