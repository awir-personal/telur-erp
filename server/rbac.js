// Pembantu RBAC: baca izin peran + aturan integritas (bukan hardcode peran).
const { bad } = require('./lib');
const { GUARD_PERMS } = require('./auth');

async function rolePerms(db, roleId) {
  if (!roleId) return [];
  const [rows] = await db.query('SELECT perm FROM role_permissions WHERE role_id = ?', [roleId]);
  return rows.map((r) => r.perm);
}

async function roleById(db, id) {
  const [[r]] = await db.query('SELECT id, name FROM roles WHERE id = ?', [Number(id)]);
  return r || null;
}

// Aturan (a): aktor tak boleh memberikan izin yang ia sendiri tidak punya (cegah naik hak lewat orang lain / diri sendiri).
function assertCanGrant(actor, perms) {
  const extra = perms.filter((p) => !(actor.perms && actor.perms.has(p)));
  if (extra.length) throw bad(`Anda tidak bisa memberikan izin yang Anda sendiri tidak punya: ${extra.join(', ')}`);
}

// Jumlah user AKTIF yang masih memegang `perm` (opsional: kecualikan satu user atau satu peran dari hitungan).
async function countHolders(db, perm, { exceptUserId = null, exceptRoleId = null } = {}) {
  let sql = 'SELECT COUNT(DISTINCT u.id) AS n FROM users u JOIN role_permissions rp ON rp.role_id = u.role_id WHERE u.active = 1 AND rp.perm = ?';
  const p = [perm];
  if (exceptUserId != null) { sql += ' AND u.id <> ?'; p.push(exceptUserId); }
  if (exceptRoleId != null) { sql += ' AND u.role_id <> ?'; p.push(exceptRoleId); }
  const [[{ n }]] = await db.query(sql, p);
  return n;
}

module.exports = { rolePerms, roleById, assertCanGrant, countHolders, GUARD_PERMS };
