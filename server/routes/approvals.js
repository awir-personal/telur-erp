// Fase B — Daftar dokumen yang menunggu LANGKAH SAYA (berdasarkan izin approve_manager / approve_ceo).
// Tindakan setujui/batalkan ada di endpoint invoice (/invoices/:id/approve-manager, /approve-ceo, dst).
const express = require('express');
const { can } = require('../auth');
const { loadInvoices } = require('../lib');

const slim = (x) => ({
  id: x.id, kind: x.kind, number: x.number, date: x.date, party_name: x.party_name,
  total: x.total, paid: x.paid, outstanding: x.outstanding, status: x.status,
  wf_status: x.wf_status, wf_mgr: x.wf_mgr, wf_ceo: x.wf_ceo,
});

module.exports = function approvalRoutes(pool) {
  const r = express.Router();
  // Boleh dibuka pemegang salah satu izin langkah.
  const canSeeQueue = (req, res, next) => (can(req.user, 'approve_manager') || can(req.user, 'approve_ceo') ? next() : res.status(403).json({ error: 'Anda tidak punya akses ke antrean persetujuan' }));

  r.get('/approvals', canSeeQueue, async (req, res) => {
    const out = { canManager: can(req.user, 'approve_manager'), canCeo: can(req.user, 'approve_ceo') };
    // Menunggu Manager = masih draft. Menunggu CEO = sudah disetujui Manager, belum divalidasi CEO.
    if (out.canManager) out.manager = (await loadInvoices(pool, req.cid, 'i.wf_mgr_at IS NULL', [], 'i.date DESC, i.id DESC')).slice(0, 300).map(slim);
    if (out.canCeo) out.ceo = (await loadInvoices(pool, req.cid, 'i.wf_mgr_at IS NOT NULL AND i.wf_ceo_at IS NULL', [], 'i.wf_mgr_at DESC, i.id DESC')).slice(0, 300).map(slim);
    res.json(out);
  });

  return r;
};
