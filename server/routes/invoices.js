const express = require('express');
const { requirePerm, can } = require('../auth');
const { addDays, round2, todayWIB, lineTotal, EPS, WRITEOFF_APPROVAL_LIMIT } = require('../calc');
const { bad, log, skey, tx, reqDate, reqNum, optStr, loadInvoices, HttpError } = require('../lib');
const { isLocked, clearApprovals } = require('../workflow');

const KIND = { sale: { party: 'customer', setting: 'next_sale_no', prefix: '' }, purchase: { party: 'supplier', setting: 'next_purchase_no', prefix: 'PB-' } };
// Jenis dokumen ('sale'/'purchase') → nama fitur izin granular ('penjualan'/'pembelian').
const FEAT = { sale: 'penjualan', purchase: 'pembelian' };
const ADJ_TYPES = ['retur', 'susut', 'pembulatan', 'diskon', 'lainnya'];
const lineSum = (lines) => round2(lines.reduce((s, l) => s + lineTotal(l), 0)); // total invoice = jumlah baris (penyesuaian terpisah)

// Nomor otomatis = nomor tertinggi yang ADA + 1, dihitung langsung dari data (bukan penghitung tersimpan).
// Jadi nomor bekas invoice yang DIHAPUS otomatis bebas dipakai lagi, dan impor data lama tidak "menaikkan" apa pun
// secara permanen. Baris `settings` hanya dipakai sebagai kunci (FOR UPDATE) supaya dua pembuatan nomor di
// perusahaan+jenis yang sama tidak balapan; NILAINYA tidak dibaca/dipakai. Nomor ketik manual dipakai apa adanya.
async function nextNumber(conn, cid, kind) {
  const { prefix } = KIND[kind];
  const setting = skey(cid, KIND[kind].setting);
  await conn.query('INSERT IGNORE INTO settings (k, v) VALUES (?, "1")', [setting]);
  await conn.query('SELECT v FROM settings WHERE k = ? FOR UPDATE', [setting]); // kunci serialisasi saja
  const num = prefix ? `SUBSTRING(number, ${prefix.length + 1})` : 'number'; // bagian angka (prefix konstanta kode, aman)
  const like = prefix ? ` AND number LIKE '${prefix}%'` : '';
  const [[{ m }]] = await conn.query(
    `SELECT COALESCE(MAX(CAST(${num} AS UNSIGNED)), 0) AS m FROM invoices WHERE company_id = ? AND kind = ? AND ${num} REGEXP '^[0-9]+$'${like}`,
    [cid, kind]);
  let n = Number(m) + 1;
  for (;;) { // jaga-jaga bila ada bentrok (mis. nomor non-numerik tak ikut MAX)
    const [[hit]] = await conn.query('SELECT id FROM invoices WHERE company_id = ? AND kind = ? AND number = ?', [cid, kind, prefix + n]);
    if (!hit) break;
    n++;
  }
  return prefix + n;
}

function cleanLines(kind, lines) {
  if (!Array.isArray(lines) || !lines.length) throw bad('Minimal 1 baris barang');
  return lines.map((l, i) => {
    const n = `Baris ${i + 1}`;
    return {
      item_id: reqNum(l.item_id, `${n}: barang`), unit_id: reqNum(l.unit_id, `${n}: satuan`),
      qty: reqNum(l.qty, `${n}: jumlah`, { min: 0, allowZero: false }),
      price: reqNum(l.price ?? 0, `${n}: harga`, { min: 0 }),
      cost_price: kind === 'sale' && l.cost_price !== '' && l.cost_price != null ? reqNum(l.cost_price, `${n}: harga beli`, { min: 0 }) : null,
      note: optStr(l.note), sort: i,
    };
  });
}

async function getParty(db, cid, kind, id) {
  const [[p]] = await db.query('SELECT * FROM parties WHERE id = ? AND kind = ? AND company_id = ?', [id, KIND[kind].party, cid]);
  if (!p) throw bad(kind === 'sale' ? 'Customer tidak ditemukan' : 'Supplier tidak ditemukan');
  return p;
}

async function getInvoice(db, cid, id) {
  const [inv] = await loadInvoices(db, cid, 'i.id = ?', [id]);
  if (!inv) throw new HttpError(404, 'Invoice tidak ditemukan');
  return inv;
}

// Terapkan perubahan head + baris sebuah invoice (dipakai jalur edit langsung & saat approval disetujui).
// Semua lewat satu fungsi supaya aturan sama. `actor` = {id, name} yang dikreditkan (updated_by).
async function applyInvoiceUpdate(c, cid, actor, id, b) {
  const before = await getInvoice(c, cid, id);
  const kind = before.kind;
  const date = reqDate(b.date);
  const party = await getParty(c, cid, kind, b.party_id);
  const due = b.due_date ? reqDate(b.due_date, 'Jatuh tempo') : addDays(date, party.term_days);
  const lines = cleanLines(kind, b.lines);
  // Keputusan #1: total baru tidak boleh kurang dari yang sudah dibayar.
  if (lineSum(lines) + EPS < before.paid) throw bad(`Total baru (Rp ${lineSum(lines)}) tidak boleh kurang dari yang sudah dibayar (Rp ${before.paid})`);
  const head = { date, party_id: party.id, due_date: due, po_ref: optStr(b.po_ref, 120), notes: optStr(b.notes, 2000), updated_by: actor.id };
  let number = optStr(b.number, 40);
  if (number && number !== before.number) {
    const [[dup]] = await c.query('SELECT id FROM invoices WHERE company_id = ? AND kind = ? AND number = ? AND id <> ?', [cid, kind, number, id]);
    if (dup) throw bad(`Nomor ${number} sudah dipakai`);
  }
  await c.query('UPDATE invoices SET ? WHERE id = ? AND company_id = ?', [{ ...head, ...(number ? { number } : {}) }, id, cid]);
  await c.query('DELETE FROM invoice_lines WHERE invoice_id = ?', [id]);
  await c.query('INSERT INTO invoice_lines (invoice_id, item_id, unit_id, qty, price, cost_price, note, sort) VALUES ?',
    [lines.map((l) => [id, l.item_id, l.unit_id, l.qty, l.price, l.cost_price, l.note, l.sort])]);
  await clearApprovals(c, id); // setiap edit mengembalikan dokumen ke draft → harus di-ACC ulang
  return before;
}

module.exports = function invoiceRoutes(pool) {
  const r = express.Router();

  // Gerbang izin per-jenis (v5.5.0): penjualan.* vs pembelian.*. Jenis dari query (list) atau body (create);
  // untuk rute :id jenis diketahui setelah dokumen dimuat → dicek inline via assertKind.
  const denied = (res) => res.status(403).json({ error: 'Anda tidak punya akses untuk aksi ini' });
  const needKind = (action) => (req, res, next) => {
    const kind = KIND[req.query.kind] ? req.query.kind : 'sale';
    return can(req.user, `${FEAT[kind]}.${action}`) ? next() : denied(res);
  };
  const needBodyKind = (action) => (req, res, next) => {
    const kind = req.body && req.body.kind;
    if (!KIND[kind]) return next(); // save() menolak jenis invalid dengan pesan 400 yang jelas
    return can(req.user, `${FEAT[kind]}.${action}`) ? next() : denied(res);
  };
  const assertKind = (req, kind, action) => { if (!can(req.user, `${FEAT[kind]}.${action}`)) throw new HttpError(403, 'Anda tidak punya akses untuk aksi ini'); };

  r.get('/invoices', needKind('view'), async (req, res) => {
    const kind = KIND[req.query.kind] ? req.query.kind : 'sale';
    const where = ['i.kind = ?'];
    const params = [kind];
    if (req.query.from) { where.push('i.date >= ?'); params.push(req.query.from); }
    if (req.query.to) { where.push('i.date <= ?'); params.push(req.query.to); }
    if (req.query.party_id) { where.push('i.party_id = ?'); params.push(req.query.party_id); }
    if (req.query.q) { where.push('(i.number LIKE ? OR p.name LIKE ? OR i.po_ref LIKE ? OR i.notes LIKE ?)'); params.push(...Array(4).fill(`%${req.query.q}%`)); }
    // Urut seperti sheet: tanggal lalu nomor (naik).
    let rows = await loadInvoices(pool, req.cid, where.join(' AND '), params, 'i.date, LENGTH(i.number), i.number, i.id');
    const st = req.query.status;
    if (st === 'open') rows = rows.filter((x) => x.status !== 'lunas');
    else if (st === 'selisih') rows = rows.filter((x) => x.diffOpen || x.dupOpen || x.status === 'lebih_bayar' || x.zeroPriceLines > 0);
    else if (st) rows = rows.filter((x) => x.status === st);
    res.json(rows);
  });

  r.get('/invoices/:id', async (req, res) => {
    const inv = await getInvoice(pool, req.cid, req.params.id);
    assertKind(req, inv.kind, 'view');
    const [allocs] = await pool.query(`SELECT a.id, a.amount, p.id AS payment_id, p.date, p.method, p.reference, p.amount AS payment_amount
      FROM allocations a JOIN payments p ON p.id = a.payment_id WHERE a.invoice_id = ? ORDER BY p.date, p.id`, [inv.id]);
    const [adjs] = await pool.query(`SELECT a.*, u.name AS created_by_name FROM adjustments a LEFT JOIN users u ON u.id = a.created_by
      WHERE a.invoice_id = ? ORDER BY a.date, a.id`, [inv.id]);
    res.json({ ...inv, allocations: allocs, adjustments: adjs });
  });

  // Invoice yang masih ada sisa, untuk dialokasikan di form pembayaran.
  r.get('/open-invoices', needKind('view'), async (req, res) => {
    const kind = KIND[req.query.kind] ? req.query.kind : 'sale';
    const rows = await loadInvoices(pool, req.cid, 'i.kind = ? AND i.party_id = ?', [kind, req.query.party_id]);
    res.json(rows.filter((x) => x.outstanding > 0).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)
      .map(({ lines, ...x }) => x));
  });

  // Gerbang SEMUA perubahan dokumen (edit isi, penyesuaian, write-off, hapus) mengikuti status workflow:
  //  - draft   : butuh izin dasar operasi (draftPerm: <feat>.update / .delete); null bila route sudah requirePerm.
  //  - manager : sudah di-ACC Manager → HANYA pemegang <feat>.approve / .release (Manager/CEO). Admin diblokir;
  //              untuk mengedit sebagai admin, Manager harus batalkan persetujuan dulu (kembali ke draft).
  //  - ceo     : terkunci → hanya <feat>.release (CEO).
  const assertCanMutate = (req, inv, draftPerm) => {
    const feat = FEAT[inv.kind];
    if (isLocked(inv)) {
      if (!can(req.user, `${feat}.release`)) throw new HttpError(403, 'Dokumen sudah dikunci CEO — hanya CEO yang bisa mengubah');
    } else if (inv.wf_mgr_at) {
      if (!can(req.user, `${feat}.approve`) && !can(req.user, `${feat}.release`))
        throw new HttpError(403, 'Dokumen sudah disetujui Manager — hanya Manager/CEO yang bisa mengubah. Batalkan persetujuan Manager dulu bila perlu diedit sebagai admin.');
    } else if (draftPerm && !can(req.user, draftPerm)) {
      throw new HttpError(403, 'Anda tidak punya akses untuk mengubah dokumen ini');
    }
  };

  async function save(req, res, id) {
    const b = req.body;
    const before = id ? await getInvoice(pool, req.cid, id) : null;
    const kind = id ? before.kind : b.kind;
    if (!KIND[kind]) throw bad('Jenis invoice tidak valid');
    // Hak edit mengikuti status workflow (lihat assertCanMutate). Create dijaga needBodyKind('insert') di route.
    if (id) assertCanMutate(req, before, `${FEAT[kind]}.update`);
    // Validasi dasar lebih dulu.
    reqDate(b.date);
    await getParty(pool, req.cid, kind, b.party_id);
    const lines = cleanLines(kind, b.lines);
    // Total baru tidak boleh kurang dari yang sudah dibayar (berlaku di semua jalur edit).
    if (id && before.paid > EPS && lineSum(lines) + EPS < before.paid) throw bad(`Total baru (Rp ${lineSum(lines)}) tidak boleh kurang dari yang sudah dibayar (Rp ${before.paid})`);

    const newId = await tx(pool, async (c) => {
      if (id) { await applyInvoiceUpdate(c, req.cid, req.user, id, b); return id; }
      const date = reqDate(b.date);
      const party = await getParty(c, req.cid, kind, b.party_id);
      const due = b.due_date ? reqDate(b.due_date, 'Jatuh tempo') : addDays(date, party.term_days);
      const head = { date, party_id: party.id, due_date: due, po_ref: optStr(b.po_ref, 120), notes: optStr(b.notes, 2000), updated_by: req.user.id };
      let number = optStr(b.number, 40);
      if (number) {
        const [[dup]] = await c.query('SELECT id FROM invoices WHERE company_id = ? AND kind = ? AND number = ?', [req.cid, kind, number]);
        if (dup) throw bad(`Nomor ${number} sudah dipakai`);
      } else number = await nextNumber(c, req.cid, kind);
      const [ins] = await c.query('INSERT INTO invoices SET ?', [{ ...head, kind, number, company_id: req.cid, created_by: req.user.id }]);
      await c.query('INSERT INTO invoice_lines (invoice_id, item_id, unit_id, qty, price, cost_price, note, sort) VALUES ?',
        [lines.map((l) => [ins.insertId, l.item_id, l.unit_id, l.qty, l.price, l.cost_price, l.note, l.sort])]);
      return ins.insertId;
    });
    const after = await getInvoice(pool, req.cid, newId);
    await log(pool, req.user, id ? 'update' : 'create', `invoice_${kind}`, newId, id
      ? { number: after.number, totalBefore: before.total, totalAfter: after.total, linesBefore: before.lines.map(slim) }
      : { number: after.number, total: after.total });
    res.json({ id: newId, number: after.number });
  }
  const slim = (l) => ({ item: l.item_name, unit: l.unit_name, qty: l.qty, price: l.price, cost: l.cost_price });

  r.post('/invoices', needBodyKind('insert'), (req, res) => save(req, res, null));
  r.put('/invoices/:id', (req, res) => save(req, res, Number(req.params.id))); // hak edit ditentukan di save() (ikut status workflow)

  r.delete('/invoices/:id', async (req, res) => {
    const inv = await getInvoice(pool, req.cid, req.params.id);
    assertCanMutate(req, inv, `${FEAT[inv.kind]}.delete`);
    if (inv.paid !== 0) throw bad('Invoice sudah ada pembayaran — hapus/ubah alokasi pembayarannya dulu');
    await pool.query('DELETE FROM invoices WHERE id = ?', [inv.id]);
    await log(pool, req.user, 'delete', `invoice_${inv.kind}`, inv.id, { number: inv.number, party: inv.party_name, total: inv.total, lines: inv.lines.map(slim) });
    res.json({ ok: true });
  });

  // ===== Workflow persetujuan (Fase B): Admin buat → Manager setujui → CEO validasi (kunci). CEO tak terkait pembayaran. =====
  const setStep = async (id, step, user) => {
    const now = user ? { by: user.id, name: user.name } : { by: null, name: null };
    await pool.query(`UPDATE invoices SET wf_${step}_by = ?, wf_${step}_name = ?, wf_${step}_at = ${user ? 'UTC_TIMESTAMP()' : 'NULL'} WHERE id = ?`, [now.by, now.name, id]);
  };

  r.post('/invoices/:id/approve-manager', async (req, res) => {
    const inv = await getInvoice(pool, req.cid, req.params.id);
    assertKind(req, inv.kind, 'approve');
    if (isLocked(inv)) throw bad('Dokumen sudah dikunci CEO');
    if (inv.wf_mgr_at) throw bad('Sudah disetujui Manager');
    await setStep(inv.id, 'mgr', req.user);
    await log(pool, req.user, 'approve_manager', `invoice_${inv.kind}`, inv.id, { number: inv.number });
    res.json({ ok: true });
  });

  r.post('/invoices/:id/unapprove-manager', async (req, res) => {
    const inv = await getInvoice(pool, req.cid, req.params.id);
    assertKind(req, inv.kind, 'approve');
    if (isLocked(inv)) throw bad('Dokumen sudah dikunci CEO — batalkan validasi CEO dulu');
    if (!inv.wf_mgr_at) throw bad('Belum disetujui Manager');
    await setStep(inv.id, 'mgr', null);
    await log(pool, req.user, 'unapprove_manager', `invoice_${inv.kind}`, inv.id, { number: inv.number });
    res.json({ ok: true });
  });

  r.post('/invoices/:id/approve-ceo', async (req, res) => {
    const inv = await getInvoice(pool, req.cid, req.params.id);
    assertKind(req, inv.kind, 'release');
    if (!inv.wf_mgr_at) throw bad('Harus disetujui Manager dulu');
    if (inv.wf_ceo_at) throw bad('Sudah divalidasi CEO');
    await setStep(inv.id, 'ceo', req.user);
    await log(pool, req.user, 'approve_ceo', `invoice_${inv.kind}`, inv.id, { number: inv.number });
    res.json({ ok: true });
  });

  r.post('/invoices/:id/unapprove-ceo', async (req, res) => {
    const inv = await getInvoice(pool, req.cid, req.params.id);
    assertKind(req, inv.kind, 'release');
    if (!inv.wf_ceo_at) throw bad('Belum divalidasi CEO');
    await setStep(inv.id, 'ceo', null); // buka kunci → kembali ke status "disetujui Manager"
    await log(pool, req.user, 'unapprove_ceo', `invoice_${inv.kind}`, inv.id, { number: inv.number });
    res.json({ ok: true });
  });

  // v3.3 Catatan untuk No Inv yang dipakai >1 invoice (hasil import apa adanya).
  r.put('/invoices/:id/dup-note', async (req, res) => {
    const inv = await getInvoice(pool, req.cid, req.params.id);
    assertKind(req, inv.kind, 'update');
    const note = optStr(req.body.dup_note, 2000);
    await pool.query('UPDATE invoices SET dup_note = ? WHERE id = ?', [note, inv.id]);
    await log(pool, req.user, 'dup_note', `invoice_${inv.kind}`, inv.id, { number: inv.number, dupCount: inv.dupCount, note });
    res.json({ ok: true });
  });

  // Justifikasi selisih total sheet vs hitungan.
  r.put('/invoices/:id/diff-note', async (req, res) => {
    const inv = await getInvoice(pool, req.cid, req.params.id);
    assertKind(req, inv.kind, 'update');
    const note = optStr(req.body.diff_note, 2000);
    await pool.query('UPDATE invoices SET diff_note = ? WHERE id = ?', [note, inv.id]);
    await log(pool, req.user, 'diff_note', `invoice_${inv.kind}`, inv.id, { importDiff: inv.importDiff, note });
    res.json({ ok: true });
  });

  // ===== Penyesuaian (retur, susut, pembulatan, diskon, lainnya) =====
  // Perubahan penyesuaian/write-off memakai assertCanMutate — gerbang workflow yang sama dengan edit invoice
  // (draft: izin dasar; disetujui Manager: hanya Manager/CEO; terkunci CEO: hanya CEO).
  async function addAdjustment(req, inv, a) {
    const [ins] = await pool.query('INSERT INTO adjustments SET ?', [{ invoice_id: inv.id, created_by: req.user.id, ...a }]);
    await clearApprovals(pool, inv.id); // menambah penyesuaian = mengubah dokumen → kembali ke draft
    await log(pool, req.user, 'adjust', `invoice_${inv.kind}`, inv.id, { ...a, outstandingBefore: inv.outstanding });
    return ins.insertId;
  }

  r.post('/invoices/:id/adjustments', requirePerm('penyesuaian.insert'), async (req, res) => {
    const inv = await getInvoice(pool, req.cid, req.params.id);
    assertCanMutate(req, inv);
    const b = req.body;
    if (!ADJ_TYPES.includes(b.type)) throw bad('Jenis penyesuaian tidak valid');
    const id = await addAdjustment(req, inv, {
      date: reqDate(b.date), type: b.type, amount: round2(reqNum(b.amount, 'Nominal', { allowZero: false })),
      qty: b.qty === '' || b.qty == null ? null : reqNum(b.qty, 'Jumlah'), note: optStr(b.note) || (() => { throw bad('Keterangan wajib diisi'); })(),
    });
    res.json({ id });
  });

  // Tombol pembulatan: menutup sisa (kurang atau lebih bayar) sebesar sisa saat ini.
  // Lebur antrean lama (Fase B): write-off di atas ambang Rp 100.000 ATAU pada dokumen terkunci wajib pemegang approve_ceo.
  r.post('/invoices/:id/round', requirePerm('penyesuaian.insert'), async (req, res) => {
    const inv = await getInvoice(pool, req.cid, req.params.id);
    if (inv.outstanding === 0) throw bad('Tidak ada selisih');
    assertCanMutate(req, inv);
    const amount = inv.outstanding;
    if (Math.abs(amount) > WRITEOFF_APPROVAL_LIMIT && !can(req.user, 'penyesuaian.release'))
      throw new HttpError(403, `Write-off Rp ${amount} melebihi ambang Rp ${WRITEOFF_APPROVAL_LIMIT} — hanya CEO (penyesuaian.release) yang boleh.`);
    const date = req.body.date ? reqDate(req.body.date) : todayWIB();
    const note = optStr(req.body.note) || `Pembulatan sisa ${amount}`;
    const id = await addAdjustment(req, inv, { date, type: 'pembulatan', amount, qty: null, note });
    res.json({ id });
  });

  // Samakan dengan total sheet: tambah penyesuaian sebesar selisih import, wajib dengan alasan.
  r.post('/invoices/:id/accept-import-total', requirePerm('penyesuaian.insert'), async (req, res) => {
    const inv = await getInvoice(pool, req.cid, req.params.id);
    assertCanMutate(req, inv);
    if (!inv.importDiff) throw bad('Tidak ada selisih import');
    const note = optStr(req.body.note);
    if (!note) throw bad('Alasan wajib diisi');
    await addAdjustment(req, inv, { date: inv.date, type: 'lainnya', amount: -inv.importDiff, qty: null, note: `Samakan total sheet: ${note}` });
    await pool.query('UPDATE invoices SET diff_note = ? WHERE id = ?', [note, inv.id]);
    res.json({ ok: true });
  });

  r.delete('/adjustments/:id', requirePerm('penyesuaian.delete'), async (req, res) => {
    const [[a]] = await pool.query('SELECT a.*, i.kind, i.wf_mgr_at, i.wf_ceo_at FROM adjustments a JOIN invoices i ON i.id = a.invoice_id WHERE a.id = ? AND i.company_id = ?', [req.params.id, req.cid]);
    if (!a) throw new HttpError(404, 'Penyesuaian tidak ditemukan');
    assertCanMutate(req, { wf_mgr_at: a.wf_mgr_at, wf_ceo_at: a.wf_ceo_at, kind: a.kind });
    await pool.query('DELETE FROM adjustments WHERE id = ?', [a.id]);
    await clearApprovals(pool, a.invoice_id); // menghapus penyesuaian = mengubah dokumen → kembali ke draft
    await log(pool, req.user, 'delete_adjust', `invoice_${a.kind}`, a.invoice_id, { type: a.type, amount: a.amount, note: a.note });
    res.json({ ok: true });
  });

  return r;
};

module.exports.nextNumber = nextNumber;
module.exports.applyInvoiceUpdate = applyInvoiceUpdate;
module.exports.getInvoice = getInvoice;
