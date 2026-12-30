// Seed 3 user CONTOH untuk menguji sudut pandang peran (Fase A). ALAT LOKAL — bukan untuk produksi.
//   node scripts/seed-demo-users.js <nama_db>        (mis. telur_erp_demo)
// Membuat/menyegarkan: Admin1 (admin), Manager1 (manager), "Adi Syah" (master / SUPERADMIN) — PIN tetap, tampil di layar.
// Login sebagai Adi Syah lalu pakai dropdown "👁 Lihat sebagai" di header untuk mencoba sudut pandang tiap peran.
// Pengaman: menolak DB yang sudah punya SUPERADMIN lain (kemungkinan DB asli), kecuali diberi --force.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
delete process.env.MYSQL_URL; // alat lokal; jangan pernah menyentuh DB hosting
const { createPool, migrate } = require('../server/db');
const A = require('../server/auth');

const DB = process.argv[2];
const FORCE = process.argv.includes('--force');
if (!DB || DB.startsWith('--')) {
  console.error('Pakai: node scripts/seed-demo-users.js <nama_db>   (mis. telur_erp_demo). Jangan pakai DB produksi.');
  process.exit(1);
}

const DEMO = [
  { name: 'Admin1', role: 'admin', pin: '481516' },
  { name: 'Manager1', role: 'manager', pin: '273849' },
  { name: 'Adi Syah', role: 'master', pin: '162534', superadmin: true },
];
const MANAGER_PERMS = ['view', 'note', 'approve_manager']; // Manager: lihat & SETUJUI (bukan buat/edit). CEO (approve_ceo) dipegang master/Adi.

(async () => {
  const pool = await createPool(DB);
  await migrate(pool);

  const [[sa]] = await pool.query('SELECT id, name FROM users WHERE is_superadmin = 1');
  if (sa && sa.name !== 'Adi Syah' && !FORCE) {
    console.error(`\nDB "${DB}" sudah punya SUPERADMIN lain ("${sa.name}") — ini sepertinya BUKAN DB demo. Dibatalkan.`);
    console.error('Kalau memang disengaja, ulangi dengan --force.');
    await pool.end();
    process.exit(1);
  }

  // Pastikan peran "manager" ada (izin bisa diubah nanti lewat menu Peran).
  let [[mg]] = await pool.query("SELECT id FROM roles WHERE name = 'manager'");
  if (!mg) {
    const [ins] = await pool.query("INSERT INTO roles (name) VALUES ('manager')");
    mg = { id: ins.insertId };
    await pool.query('INSERT INTO role_permissions (role_id, perm) VALUES ?', [MANAGER_PERMS.map((p) => [mg.id, p])]);
    console.log(`+ peran 'manager' dibuat (izin: ${MANAGER_PERMS.join(', ')})`);
  }

  const roleId = async (name) => (await pool.query('SELECT id FROM roles WHERE name = ?', [name]))[0][0]?.id;
  const cids = (await pool.query('SELECT id FROM companies ORDER BY id'))[0].map((c) => c.id);

  for (const d of DEMO) {
    const rid = await roleId(d.role);
    if (!rid) { console.log(`! peran '${d.role}' tak ada — lewati ${d.name}`); continue; }
    const [[ex]] = await pool.query('SELECT id FROM users WHERE name = ?', [d.name]);
    let uid;
    if (ex) {
      uid = ex.id;
      await pool.query('UPDATE users SET role = ?, role_id = ?, active = 1, must_change_pin = 0, pin_hash = ?, failed_attempts = 0, locked_until = NULL WHERE id = ?',
        [d.role, rid, await A.hashPin(d.pin), uid]);
      console.log(`~ ${d.name} diperbarui (PIN direset)`);
    } else {
      const [i] = await pool.query('INSERT INTO users (name, role, role_id, pin_hash, must_change_pin) VALUES (?,?,?,?,0)',
        [d.name, d.role, rid, await A.hashPin(d.pin)]);
      uid = i.insertId;
      console.log(`+ ${d.name} dibuat`);
    }
    for (const cid of cids)
      await pool.query('INSERT INTO user_company_roles (user_id, company_id, role_id) VALUES (?,?,?) ON DUPLICATE KEY UPDATE role_id = VALUES(role_id)', [uid, cid, rid]);
  }

  // Tepat 1 SUPERADMIN = Adi Syah (pembuat aplikasi). Dengan pengaman di atas, baris lain hanya terdemosi bila --force.
  await pool.query("UPDATE users SET is_superadmin = (name = 'Adi Syah')");

  console.log('\nUser contoh siap. PIN (khusus pengujian, tersimpan di skrip ini):');
  for (const d of DEMO) console.log(`  ${d.name.padEnd(10)} ${d.pin}  — ${d.role}${d.superadmin ? ' / SUPERADMIN ⭐' : ''}`);
  console.log('\nLangkah uji: login sebagai "Adi Syah" → dropdown "👁 Lihat sebagai" di header → pilih Admin1 / Manager1.');
  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
