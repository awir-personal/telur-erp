// Fitur Wipe (keputusan user 2026-12-30): SUPERADMIN menghapus data terpilih di SEMUA perusahaan,
// supaya bisa mulai dari nol (user akan isi ulang 1 Januari). Ketergantungan antar kategori dibangun
// dari FOREIGN KEY nyata + kopling penjualan↔uang masuk. User, peran, perusahaan, dan pengaturan
// dasar (nama/alamat perusahaan) TIDAK pernah dihapus. Semua jalan dalam SATU transaksi (gagal = batal total).
const express = require('express');
const A = require('../auth');
const { bad, log } = require('../lib');

// Kategori yang bisa dicentang → query hitung barisnya (SEMUA perusahaan). 'nomor' = reset counter, bukan hitung baris.
const COUNT_SQL = {
  penjualan: "SELECT COUNT(*) n FROM invoices WHERE kind='sale'",
  pembelian: "SELECT COUNT(*) n FROM invoices WHERE kind='purchase'",
  uangmasuk: "SELECT COUNT(*) n FROM payments WHERE kind='sale'",
  uangkeluar: "SELECT COUNT(*) n FROM payments WHERE kind='purchase'",
  kas: 'SELECT COUNT(*) n FROM cash_txns',
  rekon: 'SELECT COUNT(*) n FROM bank_lines',
  jurnal: 'SELECT COUNT(*) n FROM journal_entries',
  log: 'SELECT COUNT(*) n FROM activity_log',
  parties: 'SELECT COUNT(*) n FROM parties',
  barang: 'SELECT COUNT(*) n FROM items',
  satuan: 'SELECT COUNT(*) n FROM units',
  rekening: 'SELECT COUNT(*) n FROM accounts',
  kategori: 'SELECT COUNT(*) n FROM cash_categories',
  pemetaan: 'SELECT COUNT(*) n FROM gta_sale_mapping',
};
// Centang X ⇒ ikut juga Y (karena FK / kopling). Harus konsisten dengan DEPS di src/pages/WipeData.jsx.
const DEPS = {
  penjualan: ['uangmasuk'], // alokasi uang masuk menempel ke nota jual
  pembelian: ['uangkeluar'],
  parties: ['penjualan', 'pembelian', 'uangmasuk', 'uangkeluar'], // invoices/payments.party_id → parties
  barang: ['parties'], // invoice_lines.item_id & party_prices.item_id → items
  satuan: ['barang'], // items.default_unit_id & *_lines.unit_id → units
  rekening: ['kas', 'uangmasuk', 'uangkeluar', 'rekon'], // cash_txns/payments/bank_lines.account_id → accounts
  kategori: ['kas'], // cash_txns.category_id → cash_categories
};
const ALL_CATS = [...Object.keys(COUNT_SQL), 'nomor'];

function expand(cats) {
  const set = new Set(cats);
  let changed = true;
  while (changed) {
    changed = false;
    for (const c of [...set]) for (const d of DEPS[c] || []) if (!set.has(d)) { set.add(d); changed = true; }
  }
  return set;
}

module.exports = function wipeRoutes(pool) {
  const r = express.Router();
  // Hanya SUPERADMIN (pelaku sesungguhnya — tidak bisa lewat "lihat sebagai").
  const superadmin = (req, res, next) => (req.realUser && req.realUser.is_superadmin
    ? next() : res.status(403).json({ error: 'Hanya SUPERADMIN yang bisa menghapus data massal' }));

  r.get('/wipe/preview', superadmin, async (req, res) => {
    const counts = {};
    for (const [k, sql] of Object.entries(COUNT_SQL)) { const [[row]] = await pool.query(sql); counts[k] = row.n; }
    res.json({ counts, deps: DEPS });
  });

  r.post('/wipe', superadmin, async (req, res) => {
    const cats = Array.isArray(req.body.categories) ? req.body.categories.filter((c) => ALL_CATS.includes(c)) : [];
    if (!cats.length) throw bad('Pilih minimal satu kategori untuk dihapus');
    if (req.body.confirm !== 'HAPUS SEMUA') throw bad('Ketik persis "HAPUS SEMUA" untuk konfirmasi');
    const [[u]] = await pool.query('SELECT pin_hash FROM users WHERE id = ?', [req.realUser.id]);
    if (!u || !(await A.verifyPin(req.body.pin || '', u.pin_hash))) throw bad('PIN salah');

    const w = expand(cats);
    const invKinds = ['sale', 'purchase'].filter((k) => (k === 'sale' ? w.has('penjualan') : w.has('pembelian')));
    const payKinds = ['sale', 'purchase'].filter((k) => (k === 'sale' ? w.has('uangmasuk') : w.has('uangkeluar')));

    const conn = await pool.getConnection();
    const deleted = {};
    const del = async (key, sql, params = []) => { const [rr] = await conn.query(sql, params); deleted[key] = rr.affectedRows; };
    try {
      await conn.beginTransaction();
      // Urutan anak → induk supaya aman FK.
      if (w.has('rekon')) await del('bank_lines', 'DELETE FROM bank_lines');
      if (payKinds.length) await del('payments', 'DELETE FROM payments WHERE kind IN (?)', [payKinds]); // cascade: allocations
      if (invKinds.length) await del('invoices', 'DELETE FROM invoices WHERE kind IN (?)', [invKinds]); // cascade: invoice_lines, adjustments
      if (w.has('kas')) await del('cash_txns', 'DELETE FROM cash_txns');
      if (w.has('jurnal')) await del('journal_entries', 'DELETE FROM journal_entries'); // cascade: journal_lines
      if (w.has('parties')) await del('parties', 'DELETE FROM parties'); // cascade: party_prices
      if (w.has('barang')) await del('items', 'DELETE FROM items');
      if (w.has('satuan')) await del('units', 'DELETE FROM units');
      if (w.has('rekening')) await del('accounts', 'DELETE FROM accounts');
      if (w.has('kategori')) await del('cash_categories', 'DELETE FROM cash_categories');
      if (w.has('pemetaan')) await del('gta_sale_mapping', 'DELETE FROM gta_sale_mapping');
      // Kalau mutasi bank TIDAK ikut dihapus tapi lawan cocoknya hilang, kembalikan statusnya jadi belum cocok.
      if (!w.has('rekon') && (w.has('kas') || payKinds.length)) {
        await conn.query("UPDATE bank_lines b LEFT JOIN payments p ON b.match_id = p.id SET b.status='unmatched', b.match_src=NULL, b.match_id=NULL WHERE b.match_src='payment' AND p.id IS NULL");
        await conn.query("UPDATE bank_lines b LEFT JOIN cash_txns c ON b.match_id = c.id SET b.status='unmatched', b.match_src=NULL, b.match_id=NULL WHERE b.match_src='cash' AND c.id IS NULL");
      }
      if (w.has('nomor')) await conn.query("UPDATE settings SET v='1' WHERE k IN ('next_sale_no','next_purchase_no') OR k LIKE 'c%.next\\_sale\\_no' OR k LIKE 'c%.next\\_purchase\\_no'");
      if (w.has('log')) await del('activity_log', 'DELETE FROM activity_log');
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
    // Dicatat SETELAH commit (kalau log ikut dihapus, entri ini jadi satu-satunya).
    await log(pool, req.realUser, 'wipe', 'database', null, { categories: [...w], deleted });
    res.json({ ok: true, wiped: [...w], deleted });
  });

  return r;
};
