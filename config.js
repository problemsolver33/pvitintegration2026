/**
 * config.js — construit la config du client PVIT depuis process.env.
 * Centralise le mapping .env -> objet attendu par createPvitClient().
 */

/** Extrait le "code" d'un chemin type "/v2/<CODE>/renew-secret" ou renvoie la valeur telle quelle. */
function extractUrlCode(value, fallback = '') {
    if (!value) return fallback;
    if (!value.includes('/')) return value; // déjà un code seul
    const parts = value.split('/').filter(Boolean); // ['v2','<CODE>','renew-secret']
    if (parts.length >= 2 && parts[0] === 'v2') return parts[1];
    return parts[0] || fallback;
}

function loadPvitConfigFromEnv(env = process.env) {
    return {
        baseUrl: env.PVIT_BASE_URL || 'https://api.mypvit.pro',
        password: env.PVIT_API_PASSWORD,
        accountCodes: {
            airtel: env.PVIT_ACCOUNT_CODE_AIRTEL,
            moov: env.PVIT_ACCOUNT_CODE_MOOV,
            visa: env.PVIT_ACCOUNT_CODE_VISA,
            gimac: env.PVIT_ACCOUNT_CODE_GIMAC
        },
        urlCodes: {
            renewSecret: extractUrlCode(env.PVIT_RENEW_SECRET_URL_CODE || env.PVIT_API_SECRET_CODE),
            link: env.PVIT_LINK_URL_CODE,
            status: env.PVIT_STATUS_URL_CODE || env.PVIT_CHECK_STATUS_URL_CODE,
            kyc: extractUrlCode(env.PVIT_KYC_URL_CODE),
            giveChange: env.PVIT_GIVE_CHANGE_URL_CODE
        },
        callbackCode: env.PVIT_CALLBACK_CODE,
        successUrlCode: env.PVIT_SUCCESS_URL_CODE,
        failedUrlCode: env.PVIT_FAILED_URL_CODE
    };
}

module.exports = { loadPvitConfigFromEnv, extractUrlCode };
