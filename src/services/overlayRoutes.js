const express = require('express');
const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = require('express-rate-limit');
const { clientIp } = require('../core/requestMeta');
const kickAuth = require('./kickAuth');
const axios = require('../network/agent');

const router = express.Router();
kickAuth.getToken().catch(err => console.error('[KICK AUTH] failed:', err.response?.data || err.message));

const pingLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(clientIp(req)),
});

const resolveLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(clientIp(req)),
});

const slugCache = new Map();

router.get('/api/kick/resolve', resolveLimiter, async (req, res) => {
  const slug = String(req.query.slug || '').trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,25}$/.test(slug)) return res.status(400).json({ error: 'Invalid Kick username' });

  if (slugCache.has(slug)) return res.json({ id: slugCache.get(slug) });

  try {
    const token = await kickAuth.getToken();
    const { data } = await axios.get('https://api.kick.com/public/v1/channels', {
      params: { slug },
      headers: { Authorization: 'Bearer ' + token },
      timeout: 5000,
    });
    const id = data?.data?.[0]?.broadcaster_user_id;
    if (!Number.isInteger(id)) return res.status(404).json({ error: 'Kick channel not found' });

    if (slugCache.size > 1000) slugCache.clear();
    slugCache.set(slug, id);
    res.json({ id });
  } catch (err) {
    console.warn(`[KICK RESOLVE] ${slug} failed:`, err.response?.status || err.message);
    res.status(502).json({ error: 'Lookup failed' });
  }
});

router.post('/api/overlay-ping', pingLimiter, express.text({ type: 'text/plain', limit: '1kb' }), (req, res) => {
  res.status(204).end();

  let body;
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  } catch {
    return;
  }

  const channel = typeof body.channel === 'string' ? body.channel.toLowerCase() : '';
  const v = Number.isInteger(body.v) ? body.v : 0;
  if (!/^[a-z0-9_]{3,25}$/.test(channel)) return;

  console.log(`[OVERLAY PING] channel=${channel} v=${v}`);
});

module.exports = router;