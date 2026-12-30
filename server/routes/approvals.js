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

  // v5.5.0: approve/release per-jenis. Antrean hanya menampilkan jenis yang boleh di-approve/release user ini.
  const feat = (k) => (k === 'sale' ? 'penjualan' : 'pembelian');
  const kindsFor = (req, act) => ['sale', 'purchase'].filter((k) => can(req.user, `${feat(k)}.${act}`));

module.exports = function approvalRoutes(pool) {
  const r = express.Router();
  const canSeeQueue = (req, res, next) => (kindsFor(req, 'approve').length || kindsFor(req, 'release').length
    ? next() : res.status(403).json({ error: 'Anda tidak punya akses ke antrean persetujuan' }));

  r.get('/approvals', canSeeQueue, async (req, res) => {
    const mgrKinds = kindsFor(req, 'approve');
    const ceoKinds = kindsFor(req, 'release');
    const out = { canManager: mgrKinds.length > 0, canCeo: ceoKinds.length > 0 };
    // Menunggu Manager = masih draft. Menunggu CEO = sudah disetujui Manager, belum divalidasi CEO. Difilter per-jenis.
    if (mgrKinds.length) out.manager = (await loadInvoices(pool, req.cid, 'i.wf_mgr_at IS NULL AND i.kind IN (?)', [mgrKinds], 'i.date DESC, i.id DESC')).slice(0, 300).map(slim);
    if (ceoKinds.length) out.ceo = (await loadInvoices(pool, req.cid, 'i.wf_mgr_at IS NOT NULL AND i.wf_ceo_at IS NULL AND i.kind IN (?)', [ceoKinds], 'i.wf_mgr_at DESC, i.id DESC')).slice(0, 300).map(slim);
    res.json(out);
  });

  return r;
};
