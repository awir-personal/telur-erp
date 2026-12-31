const express = require('express');
const { requirePerm, can } = require('../auth');
const { bad, log, skey, reqStr, optStr, reqNum, HttpError } = require('../lib');

const dupAs = (msg) => (e) => { throw e.code === 'ER_DUP_ENTRY' ? bad(msg) : e; };
const KINDS = ['customer', 'supplier'];

module.exports = function masterRoutes(pool) {
  const r = express.Router();
  // v5.5.0 izin granular. Data master dibaca lintas fitur (form invoice/pembayaran) → GET tetap untuk semua yang login;
  // yang dijaga adalah TULIS. Nonaktifkan (active 1→0) = aksi "delete"; selain itu "update".
  const assertPerm = (req, perm) => { if (!can(req.user, perm)) throw new HttpError(403, 'Anda tidak punya akses untuk aksi ini'); };
  const assertMasterEdit = (req, feat, wasActive, body) => {
    const deact = Number(wasActive) === 1 && (body.active === false || body.active === 0);
    const act = deact ? 'delete' : 'update';
    if (!can(req.user, `${feat}.${act}`)) throw new HttpError(403, `Anda tidak punya akses untuk ${deact ? 'menonaktifkan' : 'mengubah'} data ini`);
  };

  // ===== Customer & supplier =====
  r.get('/parties', async (req, res) => {
    const kind = KINDS.includes(req.query.kind) ? req.query.kind : 'customer';
    const [rows] = await pool.query('SELECT * FROM parties WHERE kind = ? AND company_id = ? ORDER BY active DESC, name', [kind, req.cid]);
    res.json(rows);
  });

  function partyBody(b) {
    return {
      name: reqStr(b.name, 'Nama', 120), phone: optStr(b.phone, 40), address: optStr(b.address),
      term_days: reqNum(b.term_days ?? 30, 'Termin (hari)', { min: 0 }), price_rule: optStr(b.price_rule, 2000), notes: optStr(b.notes, 2000),
      active: b.active === false || b.active === 0 ? 0 : 1,
      gta_purchase: b.gta_purchase === true || b.gta_purchase === 1 ? 1 : 0, // v4.0: penjualan ke customer ini = pembelian PT GTA
      hh_branch: b.hh_branch === true || b.hh_branch === 1 ? 1 : 0, // v4.2: cabang Hari-Hari (rumus Hari-Hari saat import, customer ESB "Hari - Hari Swalayan")
    };
  }
  // Customer/supplier milik perusahaan aktif (v4.0) - dipakai sebelum mengubah data turunannya.
  async function ownParty(req, id) {
    const [[p]] = await pool.query('SELECT id, kind, active FROM parties WHERE id = ? AND company_id = ?', [id, req.cid]);
    if (!p) throw new HttpError(404, 'Customer/supplier tidak ditemukan');
    return p;
  }

  r.post('/parties', async (req, res) => {
    if (!KINDS.includes(req.body.kind)) throw bad('Jenis tidak valid');
    assertPerm(req, `${req.body.kind}.insert`);
    const p = partyBody(req.body);
    const [ins] = await pool.query('INSERT INTO parties SET ?', [{ kind: req.body.kind, company_id: req.cid, ...p, ...(req.body.kind === 'customer' ? {} : { gta_purchase: 0, hh_branch: 0 }) }]).catch(dupAs('Nama sudah ada'));
    await log(pool, req.user, 'create', req.body.kind, ins.insertId, p);
    res.json({ id: ins.insertId });
  });

  r.put('/parties/:id', async (req, res) => {
    const own = await ownParty(req, req.params.id);
    assertMasterEdit(req, own.kind, own.active, req.body);
    const p = { ...partyBody(req.body) };
    if (own.kind !== 'customer') Object.assign(p, { gta_purchase: 0, hh_branch: 0 });
    await pool.query('UPDATE parties SET ? WHERE id = ? AND company_id = ?', [p, own.id, req.cid]).catch(dupAs('Nama sudah ada'));
    await log(pool, req.user, 'update', 'party', Number(req.params.id), p);
    res.json({ ok: true });
  });

  // Harga khusus per customer (saran saat isi invoice — tetap bisa diketik bebas)
  r.get('/parties/:id/prices', async (req, res) => {
    await ownParty(req, req.params.id);
    const [rows] = await pool.query(`SELECT pp.*, i.name AS item_name, u.name AS unit_name FROM party_prices pp
      JOIN items i ON i.id = pp.item_id JOIN units u ON u.id = pp.unit_id WHERE pp.party_id = ? ORDER BY i.sort_order, u.name`, [req.params.id]);
    res.json(rows);
  });

  r.put('/parties/:id/prices', async (req, res) => {
    const own = await ownParty(req, req.params.id);
    assertPerm(req, `${own.kind}.update`);
    const rows = Array.isArray(req.body.prices) ? req.body.prices : [];
    const clean = rows.map((p) => [Number(req.params.id), Number(p.item_id), Number(p.unit_id), reqNum(p.price, 'Harga', { min: 0 }), optStr(p.note)]);
    const seen = new Set(clean.map((c) => `${c[1]}-${c[2]}`));
    if (seen.size !== clean.length) throw bad('Ada barang + satuan yang dobel');
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query('DELETE FROM party_prices WHERE party_id = ?', [req.params.id]);
      if (clean.length) await conn.query('INSERT INTO party_prices (party_id, item_id, unit_id, price, note) VALUES ?', [clean]);
      await conn.commit();
    } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
    await log(pool, req.user, 'update_prices', 'party', Number(req.params.id), rows);
    res.json({ ok: true });
  });

  // Saran harga: harga khusus customer → kalau tidak ada, harga terakhir ke pihak ini untuk barang+satuan yang sama.
  r.get('/price-suggest', async (req, res) => {
    const { party_id, item_id, unit_id } = req.query;
    await ownParty(req, party_id);
    const [[pp]] = await pool.query('SELECT price FROM party_prices WHERE party_id = ? AND item_id = ? AND unit_id = ?', [party_id, item_id, unit_id]);
    if (pp) return res.json({ price: pp.price, source: 'master' });
    const [[last]] = await pool.query(`SELECT l.price, l.cost_price FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id
      WHERE i.party_id = ? AND l.item_id = ? AND l.unit_id = ? AND l.price > 0 ORDER BY i.date DESC, i.id DESC LIMIT 1`, [party_id, item_id, unit_id]);
    res.json(last ? { price: last.price, source: 'terakhir' } : { price: null, source: null });
  });

  // ===== Satuan & barang =====
  r.get('/units', async (req, res) => res.json((await pool.query('SELECT * FROM units ORDER BY active DESC, id'))[0]));
  const unitBody = (b) => ({
    name: reqStr(b.name, 'Nama satuan', 30).toLowerCase(),
    kg_per_unit: b.kg_per_unit === '' || b.kg_per_unit == null ? null : reqNum(b.kg_per_unit, 'Kg per satuan', { min: 0, allowZero: false }),
    active: b.active === false || b.active === 0 ? 0 : 1,
  });
  r.post('/units', requirePerm('satuan.insert'), async (req, res) => {
    const u = unitBody(req.body);
    const [ins] = await pool.query('INSERT INTO units SET ?', [u]).catch(dupAs('Satuan sudah ada'));
    await log(pool, req.user, 'create', 'unit', ins.insertId, u);
    res.json({ id: ins.insertId });
  });
  r.put('/units/:id', async (req, res) => {
    const [[cur]] = await pool.query('SELECT active FROM units WHERE id = ?', [req.params.id]);
    if (!cur) throw new HttpError(404, 'Satuan tidak ditemukan');
    assertMasterEdit(req, 'satuan', cur.active, req.body);
    const u = unitBody(req.body);
    await pool.query('UPDATE units SET ? WHERE id = ?', [u, req.params.id]).catch(dupAs('Satuan sudah ada'));
    await log(pool, req.user, 'update', 'unit', Number(req.params.id), u);
    res.json({ ok: true });
  });

  r.get('/items', async (req, res) => res.json((await pool.query(
    'SELECT i.*, u.name AS unit_name FROM items i JOIN units u ON u.id = i.default_unit_id ORDER BY i.active DESC, i.sort_order, i.id'))[0]));
  const itemBody = (b) => ({
    name: reqStr(b.name, 'Nama barang', 80), default_unit_id: reqNum(b.default_unit_id, 'Satuan'),
    sort_order: Number(b.sort_order) || 0, active: b.active === false || b.active === 0 ? 0 : 1,
  });
  r.post('/items', requirePerm('barang.insert'), async (req, res) => {
    const it = itemBody(req.body);
    const [ins] = await pool.query('INSERT INTO items SET ?', [it]).catch(dupAs('Barang sudah ada'));
    await log(pool, req.user, 'create', 'item', ins.insertId, it);
    res.json({ id: ins.insertId });
  });
  r.put('/items/:id', async (req, res) => {
    const [[cur]] = await pool.query('SELECT active FROM items WHERE id = ?', [req.params.id]);
    if (!cur) throw new HttpError(404, 'Barang tidak ditemukan');
    assertMasterEdit(req, 'barang', cur.active, req.body);
    const it = itemBody(req.body);
    await pool.query('UPDATE items SET ? WHERE id = ?', [it, req.params.id]).catch(dupAs('Barang sudah ada'));
    await log(pool, req.user, 'update', 'item', Number(req.params.id), it);
    res.json({ ok: true });
  });

  // ===== Pengaturan =====
  // v4.0 Pengaturan per perusahaan aktif (lib.skey). last_backup_at tetap satu untuk seluruh database.
  r.get('/settings', async (req, res) => {
    const [rows] = await pool.query('SELECT k, v FROM settings');
    const all = new Map(rows.map((x) => [x.k, x.v]));
    const out = {};
    for (const k of ['company_name', 'company_address', 'company_phone']) {
      if (all.has(skey(req.cid, k))) out[k] = all.get(skey(req.cid, k));
    }
    if (!out.company_name) out.company_name = req.company.name;
    // Setelan export ESB (JSON per perusahaan): diskon % per nama customer ESB + alias nama -> Customer ESB.
    for (const k of ['esb_discounts', 'esb_aliases']) {
      if (all.has(skey(req.cid, k))) { try { out[k] = JSON.parse(all.get(skey(req.cid, k))); } catch { /* abaikan nilai rusak */ } }
    }
    // Setelan laporan Cek Qty Beli↔Jual (angka per perusahaan; default = aturan v5.11).
    const qdef = { qtycheck_tol_kg: 0.01, qtycheck_tol_pct: 0, qtycheck_hh_markup: 1.02, qtycheck_date_window: 2 };
    for (const [k, d] of Object.entries(qdef)) {
      const v = all.has(skey(req.cid, k)) ? Number(all.get(skey(req.cid, k))) : NaN;
      out[k] = Number.isFinite(v) ? v : d;
    }
    if (all.has('last_backup_at')) out.last_backup_at = all.get('last_backup_at');
    res.json(out);
  });
  // Bersihkan setelan ESB sebelum disimpan (tipe + rentang) — pola sama dgn cleanSettings app template.
  const cleanDiscounts = (v) => {
    const src = (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
    const out = {};
    for (const [name, pct] of Object.entries(src)) {
      const nm = String(name || '').trim(); const p = Number(pct);
      if (nm && Number.isFinite(p) && p >= 0 && p <= 100) out[nm] = p;
    }
    return out;
  };
  const cleanAliases = (v) => (Array.isArray(v) ? v : [])
    .map((a) => ({ contains: String(a?.contains || '').trim(), customer: String(a?.customer || '').trim() }))
    .filter((a) => a.contains && a.customer);
  const clampNum = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
  r.put('/settings', requirePerm('pengaturan.update'), async (req, res) => {
    const allowed = {
      company_name: (v) => reqStr(v, 'Nama perusahaan', 120),
      company_address: (v) => optStr(v, 250) || '', company_phone: (v) => optStr(v, 60) || '',
      esb_discounts: (v) => JSON.stringify(cleanDiscounts(v)),
      esb_aliases: (v) => JSON.stringify(cleanAliases(v)),
      qtycheck_tol_kg: (v) => String(clampNum(v, 0, 100000, 0.01)),
      qtycheck_tol_pct: (v) => String(clampNum(v, 0, 100, 0)),
      qtycheck_hh_markup: (v) => String(clampNum(v, 1, 2, 1.02)),
      qtycheck_date_window: (v) => String(Math.round(clampNum(v, 0, 30, 2))),
    };
    for (const [k, fn] of Object.entries(allowed)) {
      if (req.body[k] == null) continue;
      await pool.query('INSERT INTO settings (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)', [skey(req.cid, k), fn(req.body[k])]);
    }
    await log(pool, req.user, 'update', 'settings', null, req.body);
    res.json({ ok: true });
  });

  r.get('/logs', requirePerm('pengaturan.view'), async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 200, 1000);
    // log perusahaan aktif + log umum (login, user, backup) yang tidak terikat perusahaan
    const [rows] = await pool.query('SELECT * FROM activity_log WHERE company_id = ? OR company_id IS NULL ORDER BY id DESC LIMIT ?', [req.cid, limit]);
    res.json(rows);
  });

  return r;
};
