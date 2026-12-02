const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const ROOT_DIR = __dirname;

// Chargement basique d'un fichier .env local si présent (développement)
function loadEnv() {
  const envPath = path.join(ROOT_DIR, '.env');
  if (fs.existsSync(envPath)) {
    try {
      const content = fs.readFileSync(envPath, 'utf8');
      const lines = content.split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#')) {
          const sepIdx = trimmed.indexOf('=');
          if (sepIdx !== -1) {
            const k = trimmed.slice(0, sepIdx).trim();
            const v = trimmed.slice(sepIdx + 1).trim();
            if (!process.env[k]) process.env[k] = v;
          }
        }
      }
    } catch (e) {}
  }
}
loadEnv();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

// Gestion locale .data si utilisée
const DATA_DIR = path.join(ROOT_DIR, '.data');
if (!fs.existsSync(DATA_DIR)) {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (e) {}
}
const LOCAL_STORE_FILE = path.join(DATA_DIR, 'local_db.json');

function loadLocalDb() {
  if (fs.existsSync(LOCAL_STORE_FILE)) {
    try { return JSON.parse(fs.readFileSync(LOCAL_STORE_FILE, 'utf8')); } catch (e) {}
  }
  return { appointments: [], configs: {}, notifications: [] };
}

function saveLocalDb(db) {
  try { fs.writeFileSync(LOCAL_STORE_FILE, JSON.stringify(db, null, 2), 'utf8'); } catch (e) {}
}

function readRawBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function parseJsonBody(req) {
  return readRawBody(req).then((raw) => {
    try { return JSON.parse(raw || '{}'); } catch (e) { return {}; }
  });
}

const SASPAY_PLANS = {
  mensuel_10k: { XOF: '10000.00', EUR: '15.50', USD: '16.50', days: 30, label: 'Flexibilité Mensuelle' },
  trimestriel_25k: { XOF: '25000.00', EUR: '38.50', USD: '41.50', days: 90, label: 'Formule Trimestrielle' },
  annuel_80k: { XOF: '80000.00', EUR: '122.00', USD: '132.00', days: 365, label: 'Sérénité Annuelle' }
};

function getSasPayBaseUrl() {
  if (process.env.SASPAY_BASE_URL) return process.env.SASPAY_BASE_URL.replace(/\/$/, '');
  const key = process.env.SASPAY_API_KEY || '';
  if (key.startsWith('sk_test_')) return 'https://sandbox-api.saspay.me/api/v1';
  return 'https://api.saspay.me/api/v1';
}

function saspayRequest(method, endpointPath, bodyObj = null, idempotencyKey = null) {
  return new Promise((resolve) => {
    const apiKey = process.env.SASPAY_API_KEY || '';
    if (!apiKey) {
      return resolve({ ok: false, status: 500, data: { error: 'SASPAY_API_KEY non configurée sur le serveur.' } });
    }
    const baseUrl = getSasPayBaseUrl();
    const targetUrl = new URL(baseUrl + endpointPath);
    const payloadStr = bodyObj ? JSON.stringify(bodyObj) : null;
    const headers = {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    };
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    if (payloadStr) headers['Content-Length'] = Buffer.byteLength(payloadStr);

    const req = https.request(targetUrl, { method, headers }, (resp) => {
      let data = '';
      resp.on('data', chunk => { data += chunk; });
      resp.on('end', () => {
        let parsed = {};
        try { parsed = JSON.parse(data || '{}'); } catch (e) { parsed = { raw: data }; }
        resolve({ ok: resp.statusCode >= 200 && resp.statusCode < 300, status: resp.statusCode, data: parsed });
      });
    });
    req.on('error', (err) => resolve({ ok: false, status: 502, data: { error: err.message } }));
    if (payloadStr) req.write(payloadStr);
    req.end();
  });
}

function activateSubscriptionInSupabase(userId, planCode) {
  return new Promise((resolve) => {
    const sbUrl = process.env.SUPABASE_URL || '';
    const sbServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    const planMeta = SASPAY_PLANS[planCode];
    if (!sbUrl || !sbServiceKey || !userId || !planMeta) {
      return resolve({ updated: false, reason: 'missing_config_or_params' });
    }

    const now = new Date();
    const endsAt = new Date(now.getTime() + planMeta.days * 24 * 3600 * 1000);
    const bodyStr = JSON.stringify({
      status: 'actif',
      subscription_plan: planCode,
      subscription_status: 'actif',
      subscription_started_at: now.toISOString(),
      subscription_ends_at: endsAt.toISOString(),
      updated_at: now.toISOString()
    });

    const targetUrl = new URL(`${sbUrl.replace(/\/$/, '')}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`);
    const req = https.request(targetUrl, {
      method: 'PATCH',
      headers: {
        'apikey': sbServiceKey,
        'Authorization': `Bearer ${sbServiceKey}`,
        'Content-Type': 'application/json',
        'Prefer': 'return=representation',
        'Content-Length': Buffer.byteLength(bodyStr)
      }
    }, (resp) => {
      let data = '';
      resp.on('data', chunk => { data += chunk; });
      resp.on('end', () => {
        resolve({ updated: resp.statusCode >= 200 && resp.statusCode < 300, status: resp.statusCode, data });
      });
    });
    req.on('error', (err) => resolve({ updated: false, error: err.message }));
    req.write(bodyStr);
    req.end();
  });
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://localhost:${PORT}`);
  const reqUrl = parsedUrl.pathname;

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, DELETE');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // Point d'accès dynamique /config.js injectant les variables d'environnement
  if (reqUrl === '/config.js') {
    res.writeHead(200, {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-cache'
    });
    const configPayload = `window.__ENV__ = {
  SUPABASE_URL: ${JSON.stringify(process.env.SUPABASE_URL || '')},
  SUPABASE_ANON_KEY: ${JSON.stringify(process.env.SUPABASE_ANON_KEY || '')}
};`;
    res.end(configPayload);
    return;
  }

  // API locale partagée
  if (reqUrl.startsWith('/api/')) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    const db = loadLocalDb();

    if (reqUrl === '/api/appointments') {
      if (req.method === 'GET') {
        const userId = parsedUrl.searchParams.get('user_id');
        let list = db.appointments;
        if (userId) list = list.filter(a => a.user_id === userId || a.userId === userId);
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, data: list }));
        return;
      }
      if (req.method === 'POST') {
        const payload = await parseJsonBody(req);
        if (payload && (payload.user_id || payload.userId)) {
          const uId = payload.user_id || payload.userId;
          const aptId = payload.id || ('apt-' + Date.now());
          const newApt = {
            id: aptId,
            user_id: uId,
            userId: uId,
            client: payload.client || payload.clientName || 'Client',
            client_name: payload.client || payload.clientName || 'Client',
            client_whatsapp: payload.client_whatsapp || payload.clientPhone || '',
            client_phone: payload.client_whatsapp || payload.clientPhone || '',
            title: payload.title || payload.serviceName || 'Rendez-vous standard',
            service_name: payload.title || payload.serviceName || 'Rendez-vous standard',
            date: payload.date || payload.appointmentDate,
            appointment_date: payload.date || payload.appointmentDate,
            time: payload.time || payload.appointmentTime,
            appointment_time: payload.time || payload.appointmentTime,
            duration: Number(payload.duration || payload.durationMinutes || 30),
            duration_minutes: Number(payload.duration || payload.durationMinutes || 30),
            status: payload.status || 'en_attente',
            notes: payload.notes || '',
            source: payload.source || 'lien_public',
            created_at: payload.created_at || new Date().toISOString()
          };
          const existIdx = db.appointments.findIndex(a => a.id === aptId);
          if (existIdx >= 0) db.appointments[existIdx] = newApt;
          else db.appointments.unshift(newApt);

          db.notifications.unshift({
            id: 'notif-' + Date.now() + Math.random().toString(36).substring(2, 6),
            user_id: uId,
            appointment_id: aptId,
            title: 'Nouvelle demande de rendez-vous',
            message: `${newApt.client} a demandé un rendez-vous le ${newApt.date} à ${newApt.time}.`,
            is_read: false,
            created_at: new Date().toISOString()
          });
          saveLocalDb(db);
          res.writeHead(200);
          res.end(JSON.stringify({ success: true, data: newApt }));
          return;
        }
      }
    }

    if (reqUrl === '/api/appointments/status' && req.method === 'POST') {
      const payload = await parseJsonBody(req);
      if (payload.id && payload.status) {
        const item = db.appointments.find(a => a.id === payload.id);
        if (item) {
          item.status = payload.status;
          saveLocalDb(db);
        }
        res.writeHead(200);
        res.end(JSON.stringify({ success: true }));
        return;
      }
    }

    if (reqUrl === '/api/notifications') {
      if (req.method === 'GET') {
        const userId = parsedUrl.searchParams.get('user_id');
        let list = db.notifications;
        if (userId) list = list.filter(n => n.user_id === userId);
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, data: list }));
        return;
      }
      if (req.method === 'POST') {
        const payload = await parseJsonBody(req);
        if (payload.id) {
          const notif = db.notifications.find(n => n.id === payload.id);
          if (notif) notif.is_read = true;
        } else if (payload.user_id) {
          db.notifications.filter(n => n.user_id === payload.user_id).forEach(n => n.is_read = true);
        }
        saveLocalDb(db);
        res.writeHead(200);
        res.end(JSON.stringify({ success: true }));
        return;
      }
    }

    if (reqUrl === '/api/config') {
      if (req.method === 'GET') {
        const userId = parsedUrl.searchParams.get('user_id');
        const cfg = (userId && db.configs[userId]) ? db.configs[userId] : null;
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, data: cfg }));
        return;
      }
      if (req.method === 'POST') {
        const payload = await parseJsonBody(req);
        if (payload && (payload.user_id || payload.userId)) {
          const uId = payload.user_id || payload.userId;
          db.configs[uId] = payload;
          saveLocalDb(db);
          res.writeHead(200);
          res.end(JSON.stringify({ success: true, data: payload }));
          return;
        }
      }
    }

    // --------------------------------------------------------------------------
    // SASPAY : ENCAISSEMENT DES ABONNEMENTS (Mobile Money Afrique & Carte)
    // --------------------------------------------------------------------------
    if (reqUrl === '/api/saspay/checkout' && req.method === 'POST') {
      const payload = await parseJsonBody(req);
      const { userId, email, fullName, phone, planCode, currency } = payload || {};

      const planMeta = SASPAY_PLANS[planCode];
      if (!userId || !email || !planMeta) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: 'Paramètres de paiement invalides (plan ou utilisateur manquant).' }));
        return;
      }

      const chosenCurrency = ['XOF', 'EUR', 'USD'].includes(String(currency || '').toUpperCase())
        ? String(currency).toUpperCase()
        : 'XOF';
      const decimalAmount = planMeta[chosenCurrency] || planMeta.XOF;

      const proto = req.headers['x-forwarded-proto'] || 'https';
      const host = req.headers['host'] || `localhost:${PORT}`;
      const originUrl = `${proto}://${host}`;

      const sessionPayload = {
        amount: decimalAmount,
        currency: chosenCurrency,
        description: `Abonnement Créno - ${planMeta.label}`,
        customer_email: email,
        customer_name: fullName || email.split('@')[0],
        customer_phone: phone || '',
        return_url: `${originUrl}/?saspay_return=1&plan=${encodeURIComponent(planCode)}`,
        metadata: {
          user_id: userId,
          plan_code: planCode
        }
      };

      const sasRes = await saspayRequest('POST', '/checkout-sessions/', sessionPayload);
      if (!sasRes.ok || !sasRes.data?.checkout_url) {
        res.writeHead(sasRes.status || 502);
        res.end(JSON.stringify({
          success: false,
          code: sasRes.status,
          error: sasRes.data?.detail || sasRes.data?.message || sasRes.data?.error || 'Impossible de créer la session de paiement SasPay.'
        }));
        return;
      }

      res.writeHead(200);
      res.end(JSON.stringify({
        success: true,
        sessionId: sasRes.data.id,
        checkoutUrl: sasRes.data.checkout_url
      }));
      return;
    }

    if (reqUrl === '/api/saspay/verify-session' && req.method === 'GET') {
      const sessionId = parsedUrl.searchParams.get('session_id') || '';
      const userId = parsedUrl.searchParams.get('user_id') || '';
      const planCode = parsedUrl.searchParams.get('plan') || '';

      if (!sessionId) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: 'session_id manquant.' }));
        return;
      }

      const statusRes = await saspayRequest('GET', `/checkout-sessions/${encodeURIComponent(sessionId)}/status/`);
      if (!statusRes.ok) {
        res.writeHead(statusRes.status || 502);
        res.end(JSON.stringify({ success: false, error: 'Impossible de vérifier la session SasPay.' }));
        return;
      }

      const txId = statusRes.data?.transaction_id;
      if (!txId) {
        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          verified: false,
          status: statusRes.data?.status || 'PENDING'
        }));
        return;
      }

      // Règle impérative : n'activer l'accès que lorsque GET /payments/{payment_id}/verify/ renvoie SUCCESS
      const verifyRes = await saspayRequest('GET', `/payments/${encodeURIComponent(txId)}/verify/`);
      const verifiedStatus = verifyRes.data?.status;

      if (verifyRes.ok && verifiedStatus === 'SUCCESS') {
        const activation = await activateSubscriptionInSupabase(userId, planCode);
        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          verified: true,
          status: 'SUCCESS',
          transactionId: txId,
          supabaseUpdated: activation.updated
        }));
        return;
      }

      res.writeHead(200);
      res.end(JSON.stringify({
        success: true,
        verified: false,
        status: verifiedStatus || statusRes.data?.status || 'PENDING'
      }));
      return;
    }

    if (reqUrl === '/api/saspay/webhook' && req.method === 'POST') {
      const rawBody = await readRawBody(req);
      const signatureHeader = String(req.headers['x-webhook-signature'] || '');
      const timestampHeader = String(req.headers['x-webhook-timestamp'] || '');
      const webhookSecret = process.env.SASPAY_WEBHOOK_SECRET || '';

      if (!webhookSecret || !signatureHeader || !timestampHeader) {
        res.writeHead(401);
        res.end(JSON.stringify({ error: 'En-têtes ou secret webhook manquant.' }));
        return;
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const tsNum = Number(timestampHeader);
      if (isNaN(tsNum) || Math.abs(nowSec - tsNum) > 300) {
        res.writeHead(401);
        res.end(JSON.stringify({ error: 'Horodatage webhook expiré (> 300s).' }));
        return;
      }

      const expectedSig = crypto
        .createHmac('sha256', webhookSecret)
        .update(`${timestampHeader}.${rawBody}`)
        .digest('hex');

      let validSig = false;
      try {
        validSig = crypto.timingSafeEqual(Buffer.from(expectedSig, 'utf8'), Buffer.from(signatureHeader, 'utf8'));
      } catch (e) {
        validSig = false;
      }

      if (!validSig) {
        res.writeHead(401);
        res.end(JSON.stringify({ error: 'Signature webhook invalide.' }));
        return;
      }

      let eventBody = {};
      try { eventBody = JSON.parse(rawBody || '{}'); } catch (e) {}

      if (eventBody.event === 'transaction.success' && eventBody.data?.id) {
        const txId = eventBody.data.id;
        const verifyRes = await saspayRequest('GET', `/payments/${encodeURIComponent(txId)}/verify/`);
        if (verifyRes.ok && verifyRes.data?.status === 'SUCCESS') {
          const meta = eventBody.data?.metadata || verifyRes.data?.metadata || {};
          if (meta.user_id && meta.plan_code) {
            await activateSubscriptionInSupabase(meta.user_id, meta.plan_code);
          }
        }
      }

      res.writeHead(200);
      res.end(JSON.stringify({ received: true }));
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ error: 'Endpoint API non trouvé' }));
    return;
  }

  let finalUrl = reqUrl;
  if (finalUrl === '/') finalUrl = '/index.html';

  const safePath = path.normalize(finalUrl).replace(/^(\.\.[\/\\])+/, '');
  const filePath = path.join(ROOT_DIR, safePath);

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      // Fallback SPA vers index.html si la ressource n'est pas trouvée
      const fallbackHtml = path.join(ROOT_DIR, 'index.html');
      fs.stat(fallbackHtml, (fErr, fStats) => {
        if (!fErr && fStats.isFile()) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          fs.createReadStream(fallbackHtml).pipe(res);
        } else {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('404 : Fichier non trouvé');
        }
      });
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600'
    });

    fs.createReadStream(filePath).pipe(res);
  });
});

server.listen(PORT, () => {
  console.log(`Serveur Créno en écoute sur le port ${PORT}`);
});

process.on('SIGTERM', () => {
  server.close(() => { process.exit(0); });
});
process.on('SIGINT', () => {
  server.close(() => { process.exit(0); });
});
