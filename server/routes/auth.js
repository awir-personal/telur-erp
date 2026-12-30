const express = require('express');
const A = require('../auth');
const RB = require('../rbac');
const { bad, log, reqStr } = require('../lib');
const { rateLimiter } = require('../rateLimit');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function checkNewPin(pin) {
  if (!A.PIN_RE.test(String(pin || ''))) throw bad('PIN harus 6 angka');
  if (A.weakPin(pin)) throw bad('PIN terlalu mudah ditebak (angka sama semua / berurutan)');
}

// Rute publik (sebelum login).
function publicRoutes(pool, { setupCode, loginDelayMs = 400, loginRateLimit = null }) {
  const r = express.Router();
  // Pembatas laju per-IP untuk login & setup (nyala di produksi, mati saat test/harness). Membendung tebak PIN.
  const lim = loginRateLimit ? rateLimiter(loginRateLimit) : (req, res, next) => next();

  r.get('/version', (req, res) => res.json({ version: require('../../package.json').version }));

  r.get('/auth/status', async (req, res) => {
    const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM users');
    res.json({ needsSetup: n === 0, setupCodeRequired: Boolean(setupCode) });
  });

  // Hanya bisa dipakai sekali: saat tabel users masih kosong.
  r.post('/auth/setup', lim, async (req, res) => {
    const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM users');
    if (n > 0) throw bad('Setup sudah pernah dilakukan');
    if (setupCode && req.body.setupCode !== setupCode) { await delay(loginDelayMs); throw bad('Kode setup salah'); }
    const name = reqStr(req.body.name, 'Nama', 60);
    checkNewPin(req.body.pin);
    // User pertama = peran master (role_id 1, semua izin) sekaligus SUPERADMIN (tak bisa dihapus/dinonaktifkan).
    const [ins] = await pool.query('INSERT INTO users (name, role, role_id, is_superadmin, pin_hash, must_change_pin) VALUES (?, "master", 1, 1, ?, 0)', [name, await A.hashPin(req.body.pin)]);
    await pool.query('INSERT IGNORE INTO user_company_roles (user_id, company_id, role_id) SELECT ?, id, 1 FROM companies', [ins.insertId]);
    await log(pool, { id: ins.insertId, name }, 'setup', 'user', ins.insertId, null);
    res.json({ ok: true });
  });

  r.post('/auth/login', lim, async (req, res) => {
    await delay(loginDelayMs); // memperlambat tebak-tebakan PIN
    const name = String(req.body.name || '').trim();
    const [[u]] = await pool.query('SELECT * FROM users WHERE name = ? AND active = 1', [name]);
    const fail = { error: 'Nama atau PIN salah' };
    if (!u) return res.status(401).json(fail);
    const [[{ locked }]] = await pool.query('SELECT (locked_until IS NOT NULL AND locked_until > UTC_TIMESTAMP()) AS locked FROM users WHERE id = ?', [u.id]);
    if (locked) return res.status(429).json({ error: `Terlalu banyak salah PIN. Coba lagi dalam ${A.LOCK_MINUTES} menit atau minta master reset PIN.` });
    if (!(await A.verifyPin(req.body.pin, u.pin_hash))) {
      // Naikkan hitungan gagal secara ATOMIK supaya percobaan PARALEL tak bisa melewati batas 5 (dulu non-atomic).
      // locked_until di-set LEBIH DULU (masih memakai nilai failed_attempts lama), baru failed_attempts di-nol-kan,
      // karena kedua ekspresi IF membaca nilai kolom sebelum assignment di baris itu.
      await pool.query(
        `UPDATE users SET
           locked_until = IF(failed_attempts + 1 >= ?, UTC_TIMESTAMP() + INTERVAL ? MINUTE, locked_until),
           failed_attempts = IF(failed_attempts + 1 >= ?, 0, failed_attempts + 1)
         WHERE id = ?`, [A.MAX_FAILS, A.LOCK_MINUTES, A.MAX_FAILS, u.id]);
      if (u.failed_attempts + 1 >= A.MAX_FAILS) await log(pool, u, 'locked', 'user', u.id, null);
      return res.status(401).json(fail);
    }
    await pool.query('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?', [u.id]);
    const { token, expiresAt } = await A.createSession(pool, u.id);
    await log(pool, u, 'login', 'user', u.id, null);
    res.json({ token, expiresAt, user: { id: u.id, name: u.name, role: u.role, must_change_pin: u.must_change_pin } });
  });

  return r;
}

// Rute setelah login.
function privateRoutes(pool) {
  const r = express.Router();

  r.get('/auth/me', (req, res) => res.json({
    user: { id: req.user.id, name: req.user.name, role: req.user.role, role_id: req.user.role_id, role_name: req.user.role_name, is_superadmin: req.user.is_superadmin, must_change_pin: req.user.must_change_pin },
    perms: Object.fromEntries(A.ALL_PERMS.map((p) => [p, A.can(req.user, p)])),
    // Switcher sudut pandang (khusus pembuat app / SUPERADMIN): sedang memerankan siapa, & boleh beralih atau tidak.
    canSwitch: Boolean(req.realUser && req.realUser.is_superadmin),
    actingAs: req.actingAsBy ? { id: req.user.id, name: req.user.name, by: req.actingAsBy } : null,
  }));

  // Daftar user yang bisa "diperankan" oleh SUPERADMIN untuk menguji tampilan tiap peran. Gate pada pelaku sesungguhnya.
  r.get('/auth/switch-users', async (req, res) => {
    if (!(req.realUser && req.realUser.is_superadmin)) return res.status(403).json({ error: 'Hanya pembuat aplikasi yang bisa beralih sudut pandang' });
    const [rows] = await pool.query('SELECT id, name, is_superadmin FROM users WHERE active = 1 ORDER BY is_superadmin DESC, name');
    res.json(rows);
  });

  r.post('/auth/logout', async (req, res) => {
    await pool.query('DELETE FROM sessions WHERE token_hash = ?', [req.tokenHash]);
    res.json({ ok: true });
  });

  r.post('/auth/change-pin', async (req, res) => {
    const [[u]] = await pool.query('SELECT * FROM users WHERE id = ?', [req.user.id]);
    if (!(await A.verifyPin(req.body.oldPin, u.pin_hash))) { await delay(400); throw bad('PIN lama salah'); }
    checkNewPin(req.body.newPin);
    if (req.body.newPin === req.body.oldPin) throw bad('PIN baru harus berbeda dari PIN lama');
    await pool.query('UPDATE users SET pin_hash = ?, must_change_pin = 0 WHERE id = ?', [await A.hashPin(req.body.newPin), u.id]);
    // Sesi lain milik user ini diputus; sesi sekarang tetap jalan.
    await pool.query('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', [u.id, req.tokenHash]);
    await log(pool, req.user, 'change_pin', 'user', u.id, null);
    res.json({ ok: true });
  });

  // ===== Kelola user (izin 'user.*') =====
  const canUserView = A.requirePerm('user.view');
  const canUserIns = A.requirePerm('user.insert');
  const canUserUpd = A.requirePerm('user.update');

  const companyIds = async () => (await pool.query('SELECT id FROM companies ORDER BY id'))[0].map((c) => c.id);

  r.get('/users', canUserView, async (req, res) => {
    const [rows] = await pool.query(`SELECT u.id, u.name, u.role_id, r.name AS role_name, u.active, u.must_change_pin, u.is_superadmin, u.created_at,
      (u.locked_until IS NOT NULL AND u.locked_until > UTC_TIMESTAMP()) AS locked
      FROM users u LEFT JOIN roles r ON r.id = u.role_id ORDER BY u.active DESC, u.name`);
    // Peran per-perusahaan (penugasan khusus). Yang tak punya baris = ikut peran bawaan (role_id).
    const [ucr] = await pool.query('SELECT ucr.user_id, ucr.company_id, ucr.role_id, ro.name AS role_name FROM user_company_roles ucr JOIN roles ro ON ro.id = ucr.role_id');
    const byUser = new Map();
    for (const x of ucr) { if (!byUser.has(x.user_id)) byUser.set(x.user_id, {}); byUser.get(x.user_id)[x.company_id] = { role_id: x.role_id, role_name: x.role_name }; }
    res.json(rows.map((u) => ({ ...u, companyRoles: byUser.get(u.id) || {} })));
  });

  // Validasi satu peran + aturan integritas (a): aktor hanya boleh memberikan peran yang SEMUA izinnya juga
  // dimiliki aktor (di perusahaan aktif) — supaya tak ada yang menaikkan hak lewat orang lain / dirinya.
  async function resolveRole(req, roleId, roleName) {
    let role = null;
    if (roleId != null) role = await RB.roleById(pool, roleId);
    else if (roleName != null) { const [[x]] = await pool.query('SELECT id, name FROM roles WHERE name = ?', [roleName]); role = x || null; }
    if (!role) throw bad('Peran tidak valid');
    RB.assertCanGrant(req.user, await RB.rolePerms(pool, role.id));
    return role;
  }

  // Baca penugasan peran dari body: `roles` = { "<company_id>": role_id } (per perusahaan), atau `role_id`/`role`
  // tunggal yang berlaku untuk SEMUA perusahaan. Mengembalikan { def: <peran bawaan>, map: { cid: role } }.
  async function pickRoles(req) {
    const cids = await companyIds();
    const out = { map: {} };
    if (req.body.roles && typeof req.body.roles === 'object') {
      for (const cid of cids) {
        const rid = req.body.roles[cid] ?? req.body.roles[String(cid)];
        if (rid != null) out.map[cid] = await resolveRole(req, rid);
      }
      if (!Object.keys(out.map).length) throw bad('Peran tidak valid');
    } else {
      const role = await resolveRole(req, req.body.role_id, req.body.role);
      for (const cid of cids) out.map[cid] = role;
    }
    // Peran bawaan (users.role_id) = peran di perusahaan 1 (APG) bila ada, selain itu peran pertama yang di-set.
    out.def = out.map[1] || out.map[cids.find((c) => out.map[c])];
    return out;
  }

  const saveCompanyRoles = async (userId, map) => {
    for (const [cid, role] of Object.entries(map))
      await pool.query('INSERT INTO user_company_roles (user_id, company_id, role_id) VALUES (?,?,?) ON DUPLICATE KEY UPDATE role_id = VALUES(role_id)', [userId, Number(cid), role.id]);
  };

  r.post('/users', canUserIns, async (req, res) => {
    const name = reqStr(req.body.name, 'Nama', 60);
    const { def, map } = await pickRoles(req);
    const pin = A.randomPin();
    try {
      const [ins] = await pool.query('INSERT INTO users (name, role, role_id, pin_hash, must_change_pin) VALUES (?,?,?,?,1)', [name, def.name, def.id, await A.hashPin(pin)]);
      await saveCompanyRoles(ins.insertId, map);
      await log(pool, req.user, 'create', 'user', ins.insertId, { name, roles: Object.fromEntries(Object.entries(map).map(([c, r]) => [c, r.name])) });
      res.json({ id: ins.insertId, tempPin: pin });
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY') throw bad('Nama user sudah dipakai');
      throw e;
    }
  });

  r.put('/users/:id', canUserUpd, async (req, res) => {
    const id = Number(req.params.id);
    const [[u]] = await pool.query('SELECT * FROM users WHERE id = ?', [id]);
    if (!u) throw bad('User tidak ditemukan');
    const name = reqStr(req.body.name ?? u.name, 'Nama', 60);
    const changingRole = req.body.roles != null || req.body.role_id != null || req.body.role != null;
    const { def, map } = changingRole ? await pickRoles(req) : { def: { id: u.role_id, name: u.role }, map: {} };
    const active = req.body.active == null ? u.active : (req.body.active ? 1 : 0);
    // SUPERADMIN tak bisa dinonaktifkan (role-nya masih boleh diedit).
    if (u.is_superadmin && !active) throw bad('SUPERADMIN tidak bisa dinonaktifkan');
    // (b) Jangan sampai izin 'users'/'roles' kehilangan pemegang aktif terakhirnya (dicek pada peran BAWAAN = anchor).
    const had = new Set(u.active ? await RB.rolePerms(pool, u.role_id) : []);
    const will = new Set(active ? await RB.rolePerms(pool, def.id) : []);
    for (const g of RB.GUARD_PERMS) {
      if (had.has(g) && !will.has(g) && (await RB.countHolders(pool, g, { exceptUserId: id })) === 0)
        throw bad(`Perubahan ini akan menghapus pemegang aktif terakhir izin '${g}'. Beri izin itu ke user lain dulu.`);
    }
    try {
      await pool.query('UPDATE users SET name = ?, role = ?, role_id = ?, active = ? WHERE id = ?', [name, def.name, def.id, active, id]);
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY') throw bad('Nama user sudah dipakai');
      throw e;
    }
    if (changingRole) await saveCompanyRoles(id, map);
    if (!active) await pool.query('DELETE FROM sessions WHERE user_id = ?', [id]);
    await log(pool, req.user, 'update', 'user', id, { from: { name: u.name, role: u.role, active: u.active }, to: { name, role: def.name, active } });
    res.json({ ok: true });
  });

  // PIN sementara ditampilkan SEKALI ke master; user wajib ganti saat login berikutnya.
  r.post('/users/:id/reset-pin', canUserUpd, async (req, res) => {
    const id = Number(req.params.id);
    if (id === req.user.id) throw bad('Untuk PIN sendiri gunakan menu Ganti PIN');
    const [[u]] = await pool.query('SELECT id FROM users WHERE id = ?', [id]);
    if (!u) throw bad('User tidak ditemukan');
    const pin = A.randomPin();
    await pool.query('UPDATE users SET pin_hash = ?, must_change_pin = 1, failed_attempts = 0, locked_until = NULL WHERE id = ?', [await A.hashPin(pin), id]);
    await pool.query('DELETE FROM sessions WHERE user_id = ?', [id]);
    await log(pool, req.user, 'reset_pin', 'user', id, null);
    res.json({ tempPin: pin });
  });

  return r;
}

module.exports = { publicRoutes, privateRoutes, checkNewPin };
