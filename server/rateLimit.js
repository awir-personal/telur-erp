// Pembatas laju sederhana per-kunci, in-memory (tanpa dependency). Railway 1 instance → cukup.
// Dipakai di depan /auth/login & /auth/setup untuk membendung tebak-tebakan PIN (beruntun maupun paralel).
function rateLimiter({ windowMs = 15 * 60 * 1000, max = 30, key = (req) => req.ip } = {}) {
  const hits = new Map(); // key -> { count, resetAt }
  const sweep = () => { const now = Date.now(); for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k); };
  const timer = setInterval(sweep, windowMs);
  if (timer.unref) timer.unref(); // jangan menahan proses tetap hidup

  return (req, res, next) => {
    const k = key(req) || 'unknown';
    const now = Date.now();
    let e = hits.get(k);
    if (!e || e.resetAt <= now) { e = { count: 0, resetAt: now + windowMs }; hits.set(k, e); }
    e.count++;
    if (e.count > max) {
      const secs = Math.max(1, Math.ceil((e.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(secs));
      return res.status(429).json({ error: `Terlalu banyak percobaan. Coba lagi dalam ${Math.ceil(secs / 60)} menit.` });
    }
    next();
  };
}

module.exports = { rateLimiter };
