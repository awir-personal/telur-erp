// Antrean persetujuan (izin 'approve'). Hanya 2 jenis: edit invoice lunas (#1) & write-off di atas ambang (#2).
// Admin/finance (tanpa 'approve') hanya bisa MENGAJUKAN lewat endpoint invoice; yang MENYETUJUI harus pemegang 'approve'.
const express = require('express');
const A = require('../auth');
const INV = require('./invoices');
const { bad, log, tx, optStr, HttpError } = require('../lib');

// mysql2 sudah mem-parse kolom JSON jadi objek; file lama bisa saja string. Tangani keduanya.
const asObj = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const shape = (row) => ({ ...row, payload: asObj(row.payload) });

module.exports = function approvalRoutes(pool) {
  const r = express.Router();
  const canApprove = A.requirePerm('approve');

  async function load(cid, id) {
    const [[row]] = await pool.query('SELECT * FROM pending_approvals WHERE id = ? AND company_id = ?', [Number(id), cid]);
    if (!row) throw new HttpError(404, 'Permintaan tidak ditemukan');
    return row;
  }

  r.get('/approvals', canApprove, async (req, res) => {
    const status = ['approved', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
    const [rows] = await pool.query('SELECT * FROM pending_approvals WHERE company_id = ? AND status = ? ORDER BY id DESC LIMIT 200', [req.cid, status]);
    res.json(rows.map(shape));
  });

  r.post('/approvals/:id/approve', canApprove, async (req, res) => {
    const pa = await load(req.cid, req.params.id);
    if (pa.status !== 'pending') throw bad('Permintaan ini sudah diputuskan');
    const actor = { id: pa.requested_by, name: pa.requested_by_name }; // perubahan dikreditkan ke pengaju
    await tx(pool, async (c) => {
      const payload = asObj(pa.payload);
      if (pa.type === 'invoice_edit') await INV.applyInvoiceUpdate(c, req.cid, actor, pa.target_id, payload);
      else if (pa.type === 'writeoff') await INV.applyWriteoff(c, req.cid, actor, pa.target_id, payload);
      else throw bad('Jenis permintaan tidak dikenal');
      await c.query("UPDATE pending_approvals SET status = 'approved', decided_by = ?, decided_by_name = ?, decided_at = UTC_TIMESTAMP(), note = ? WHERE id = ?",
        [req.user.id, req.user.name, optStr(req.body.note), pa.id]);
    });
    await log(pool, req.user, 'approve', 'approval', pa.id, { type: pa.type, target: pa.target_id, requestedBy: pa.requested_by_name });
    res.json({ ok: true });
  });

  r.post('/approvals/:id/reject', canApprove, async (req, res) => {
    const pa = await load(req.cid, req.params.id);
    if (pa.status !== 'pending') throw bad('Permintaan ini sudah diputuskan');
    const note = optStr(req.body.note);
    if (!note) throw bad('Alasan penolakan wajib diisi');
    await pool.query("UPDATE pending_approvals SET status = 'rejected', decided_by = ?, decided_by_name = ?, decided_at = UTC_TIMESTAMP(), note = ? WHERE id = ?",
      [req.user.id, req.user.name, note, pa.id]);
    await log(pool, req.user, 'reject', 'approval', pa.id, { type: pa.type, target: pa.target_id, note });
    res.json({ ok: true });
  });

  return r;
};
