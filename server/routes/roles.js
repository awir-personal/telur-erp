// Kelola peran & izinnya (RBAC konfigurable). Izin 'roles'. Tidak ada peran yang di-hardcode.
const express = require('express');
const A = require('../auth');
const RB = require('../rbac');
const { bad, log, tx, reqStr, HttpError } = require('../lib');

const cleanPerms = (arr) => [...new Set((Array.isArray(arr) ? arr : []).filter((p) => A.ALL_PERMS.includes(p)))];

module.exports = function roleRoutes(pool) {
  const r = express.Router();
  const canRoles = A.requirePerm('roles');

  // Daftar peran + izinnya + jumlah pemakai. Dibuka untuk pemegang izin 'users' atau 'roles' (dipakai layar kelola user & peran).
  r.get('/roles', (req, res, next) => (A.can(req.user, 'users') || A.can(req.user, 'roles') ? next() : res.status(403).json({ error: 'Anda tidak punya akses untuk aksi ini' })), async (req, res) => {
    const [roles] = await pool.query('SELECT id, name FROM roles ORDER BY id');
    const [perms] = await pool.query('SELECT role_id, perm FROM role_permissions');
    // Jumlah pemakai = user dengan peran ini sebagai bawaan ATAU penugasan per-perusahaan (distinct).
    const [counts] = await pool.query(`SELECT role_id, COUNT(DISTINCT uid) AS n FROM (
      SELECT id AS uid, role_id FROM users WHERE role_id IS NOT NULL
      UNION ALL SELECT user_id AS uid, role_id FROM user_company_roles) t GROUP BY role_id`);
    const permsBy = new Map();
    for (const p of perms) { if (!permsBy.has(p.role_id)) permsBy.set(p.role_id, []); permsBy.get(p.role_id).push(p.perm); }
    const cntBy = new Map(counts.map((c) => [c.role_id, c.n]));
    res.json({ allPerms: A.ALL_PERMS, roles: roles.map((x) => ({ ...x, perms: permsBy.get(x.id) || [], users: cntBy.get(x.id) || 0 })) });
  });

  r.post('/roles', canRoles, async (req, res) => {
    const name = reqStr(req.body.name, 'Nama peran', 40);
    const perms = cleanPerms(req.body.perms);
    RB.assertCanGrant(req.user, perms); // (a)
    const id = await tx(pool, async (c) => {
      const [ins] = await c.query('INSERT INTO roles (name) VALUES (?)', [name]).catch((e) => { throw e.code === 'ER_DUP_ENTRY' ? bad('Nama peran sudah ada') : e; });
      if (perms.length) await c.query('INSERT INTO role_permissions (role_id, perm) VALUES ?', [perms.map((p) => [ins.insertId, p])]);
      return ins.insertId;
    });
    await log(pool, req.user, 'create', 'role', id, { name, perms });
    res.json({ id });
  });

  r.put('/roles/:id', canRoles, async (req, res) => {
    const id = Number(req.params.id);
    const [[role]] = await pool.query('SELECT id, name FROM roles WHERE id = ?', [id]);
    if (!role) throw new HttpError(404, 'Peran tidak ditemukan');
    if (id === req.user.role_id) throw bad('Anda tidak bisa mengubah izin peran Anda sendiri'); // (a) bagian 2
    const name = reqStr(req.body.name ?? role.name, 'Nama peran', 40);
    const current = await RB.rolePerms(pool, id);
    const perms = req.body.perms != null ? cleanPerms(req.body.perms) : current;
    RB.assertCanGrant(req.user, perms); // (a)
    // (b) izin penjaga tak boleh kehilangan pemegang aktif terakhir
    for (const g of RB.GUARD_PERMS) {
      if (current.includes(g) && !perms.includes(g) && (await RB.countHolders(pool, g, { exceptRoleId: id })) === 0)
        throw bad(`Peran ini pemegang aktif terakhir izin '${g}'. Beri izin itu ke peran lain dulu.`);
    }
    await tx(pool, async (c) => {
      await c.query('UPDATE roles SET name = ? WHERE id = ?', [name, id]).catch((e) => { throw e.code === 'ER_DUP_ENTRY' ? bad('Nama peran sudah ada') : e; });
      await c.query('DELETE FROM role_permissions WHERE role_id = ?', [id]);
      if (perms.length) await c.query('INSERT INTO role_permissions (role_id, perm) VALUES ?', [perms.map((p) => [id, p])]);
    });
    await log(pool, req.user, 'update', 'role', id, { name, perms });
    res.json({ ok: true });
  });

  r.delete('/roles/:id', canRoles, async (req, res) => {
    const id = Number(req.params.id);
    if (id === req.user.role_id) throw bad('Anda tidak bisa menghapus peran Anda sendiri');
    const [[role]] = await pool.query('SELECT name FROM roles WHERE id = ?', [id]);
    if (!role) throw new HttpError(404, 'Peran tidak ditemukan');
    const [[{ n }]] = await pool.query(
      'SELECT (SELECT COUNT(*) FROM users WHERE role_id = ?) + (SELECT COUNT(*) FROM user_company_roles WHERE role_id = ?) AS n', [id, id]);
    if (n) throw bad(`Masih ada ${n} penugasan user memakai peran ini. Pindahkan dulu.`);
    await pool.query('DELETE FROM roles WHERE id = ?', [id]); // role_permissions ikut terhapus (cascade)
    await log(pool, req.user, 'delete', 'role', id, { name: role.name });
    res.json({ ok: true });
  });

  return r;
};
