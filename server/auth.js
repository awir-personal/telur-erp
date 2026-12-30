// PIN di-hash (scrypt) — tidak ada yang bisa melihat PIN, termasuk master. Master hanya bisa RESET.
const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

const PIN_RE = /^\d{6}$/;
const MAX_FAILS = 5;
const LOCK_MINUTES = 15;
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000; // WIB = UTC+7, tanpa DST
const DAY_MS = 24 * 60 * 60 * 1000;

// Instant UTC untuk 00:00 WIB (Asia/Jakarta) berikutnya. Server Railway jalan di UTC,
// jadi "tengah malam" harus dihitung di zona WIB, bukan UTC (beda 7 jam).
function nextMidnightWibUtc(nowMs = Date.now()) {
  const jak = nowMs + WIB_OFFSET_MS;                          // timeline digeser ke dinding jam Jakarta
  const nextJakMidnight = Math.floor(jak / DAY_MS) * DAY_MS + DAY_MS; // 00:00 Jakarta berikutnya (timeline tergeser)
  return new Date(nextJakMidnight - WIB_OFFSET_MS);           // kembali ke instant UTC sebenarnya
}
const toMysqlUtc = (d) => d.toISOString().slice(0, 19).replace('T', ' '); // 'YYYY-MM-DD HH:MM:SS' (UTC)

async function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(String(pin), salt, 32);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

async function verifyPin(pin, stored) {
  const [, saltHex, keyHex] = String(stored).split('$');
  if (!saltHex || !keyHex) return false;
  const key = await scrypt(String(pin), Buffer.from(saltHex, 'hex'), 32);
  return crypto.timingSafeEqual(key, Buffer.from(keyHex, 'hex'));
}

const randomPin = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// PIN lemah yang ditolak: semua digit sama, atau urut naik/turun.
function weakPin(pin) {
  if (/^(\d)\1{5}$/.test(pin)) return true;
  const d = pin.split('').map(Number);
  const step = d[1] - d[0];
  return Math.abs(step) === 1 && d.every((x, i) => i === 0 || x - d[i - 1] === step);
}

// Sesi berakhir di 00:00 WIB berikutnya → tiap hari wajib login ulang (nama + PIN). Keputusan user 2026-12-30.
async function createSession(pool, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = nextMidnightWibUtc();
  await pool.query('DELETE FROM sessions WHERE expires_at < UTC_TIMESTAMP()');
  await pool.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
    [sha256(token), userId, toMysqlUtc(expires)]);
  return { token, expiresAt: expires.getTime() }; // expiresAt = epoch ms (UTC) untuk timer logout di klien
}

// Middleware: req.user dari header "Authorization: Bearer <token>". Status user dicek ulang tiap request,
// jadi menonaktifkan user / reset PIN langsung berlaku. Peran & izin efektif di-resolve PER-PERUSAHAAN
// di companyScope (setelah req.cid diketahui), karena 1 user bisa beda peran tiap perusahaan.
function authenticate(pool) {
  return async (req, res, next) => {
    const m = /^Bearer ([a-f0-9]{64})$/.exec(req.get('authorization') || '');
    if (!m) return res.status(401).json({ error: 'Silakan login' });
    const [rows] = await pool.query(
      `SELECT u.id, u.name, u.role, u.role_id, u.is_superadmin, u.must_change_pin
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > UTC_TIMESTAMP() AND u.active = 1`, [sha256(m[1])]);
    if (!rows.length) return res.status(401).json({ error: 'Sesi berakhir, silakan login lagi' });
    const actor = rows[0];
    req.tokenHash = sha256(m[1]);
    req.realUser = actor; // pelaku sesungguhnya (pemilik sesi) — selalu, untuk audit & gate switcher

    // Switcher sudut pandang: HANYA SUPERADMIN (pembuat aplikasi / Adi Syah) boleh bertindak sebagai user lain,
    // untuk menguji tampilan tiap peran. Dicek dari pelaku sesungguhnya, bukan dari user yang sedang "diperankan".
    let effective = actor;
    const actAs = Number(req.get('x-act-as'));
    if (actor.is_superadmin && actAs && actAs !== actor.id) {
      const [[t]] = await pool.query(
        'SELECT id, name, role, role_id, is_superadmin, must_change_pin FROM users WHERE id = ? AND active = 1', [actAs]);
      if (t) { effective = t; req.actingAsBy = { id: actor.id, name: actor.name }; }
    }
    req.user = effective;
    // Selama PIN sementara belum diganti, hanya boleh ganti PIN / logout / cek diri (dilewati saat memerankan user lain).
    const allowed = ['/auth/me', '/auth/change-pin', '/auth/logout'];
    if (effective.must_change_pin && !req.actingAsBy && !allowed.includes(req.path)) return res.status(403).json({ error: 'Ganti PIN dulu', mustChangePin: true });
    next();
  };
}

// Hak akses: izin diambil dari tabel role_permissions (bisa diatur master). TIDAK ada peran yang di-hardcode;
// "master" hanyalah peran bibit yang semua izinnya tercentang. Daftar lengkap izin yang dikenal aplikasi:
// 'approve' lama dipecah (Fase B) jadi dua langkah workflow: approve_manager (Manager menyetujui) & approve_ceo (CEO memvalidasi + mengunci).
const ALL_PERMS = ['invoice', 'master', 'import', 'payment', 'adjust', 'note', 'view', 'cash', 'users', 'roles', 'settings', 'backup', 'approve_manager', 'approve_ceo'];
// Izin pengelolaan sensitif: tidak boleh hilang dari pemegang aktif terakhir (aturan integritas b).
const GUARD_PERMS = ['users', 'roles'];

async function loadPerms(db, roleId) {
  if (!roleId) return new Set();
  const [rows] = await db.query('SELECT perm FROM role_permissions WHERE role_id = ?', [roleId]);
  return new Set(rows.map((r) => r.perm));
}
const can = (user, perm) => !!(user && user.perms && user.perms.has(perm));
const requirePerm = (perm) => (req, res, next) =>
  can(req.user, perm) ? next() : res.status(403).json({ error: 'Anda tidak punya akses untuk aksi ini' });

module.exports = { PIN_RE, MAX_FAILS, LOCK_MINUTES, hashPin, verifyPin, randomPin, weakPin, sha256, createSession, nextMidnightWibUtc, authenticate, can, requirePerm, loadPerms, ALL_PERMS, GUARD_PERMS };
