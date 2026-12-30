// Fase B — Workflow persetujuan dokumen (invoice jual/beli): draft → disetujui Manager → divalidasi CEO (terkunci).
// Dua langkah, berbasis izin (bukan peran hardcode): approve_manager, approve_ceo.
// Aturan: edit apa pun pada invoice mereset persetujuan ke draft (harus di-ACC ulang). Setelah CEO validasi,
// hanya pemegang approve_ceo yang boleh mengubah. CEO TIDAK terkait pembayaran (keputusan user 2026-12-30).

// Status workflow dari baris invoice (kolom wf_mgr_at / wf_ceo_at).
function wfStatus(inv) {
  if (inv.wf_ceo_at) return 'ceo';      // tervalidasi CEO = terkunci
  if (inv.wf_mgr_at) return 'manager';  // disetujui Manager, menunggu CEO
  return 'draft';                        // menunggu Manager
}
const isLocked = (inv) => Boolean(inv.wf_ceo_at);

const WF_LABEL = { draft: 'Draft (menunggu Manager)', manager: 'Disetujui Manager (menunggu CEO)', ceo: 'Tervalidasi CEO — terkunci' };

// Ringkasan workflow untuk frontend (ditempel di tiap invoice oleh loadInvoices caller / detail).
function wfInfo(inv) {
  const status = wfStatus(inv);
  return {
    wf_status: status,
    wf_locked: isLocked(inv),
    wf_label: WF_LABEL[status],
    wf_mgr: inv.wf_mgr_at ? { by: inv.wf_mgr_by, name: inv.wf_mgr_name, at: inv.wf_mgr_at } : null,
    wf_ceo: inv.wf_ceo_at ? { by: inv.wf_ceo_by, name: inv.wf_ceo_name, at: inv.wf_ceo_at } : null,
  };
}

// Hapus semua centang persetujuan (kembali ke draft). Dipakai setiap kali invoice diubah (head/baris/penyesuaian).
async function clearApprovals(c, id) {
  await c.query('UPDATE invoices SET wf_mgr_by = NULL, wf_mgr_name = NULL, wf_mgr_at = NULL, wf_ceo_by = NULL, wf_ceo_name = NULL, wf_ceo_at = NULL WHERE id = ?', [id]);
}

module.exports = { wfStatus, isLocked, wfInfo, clearApprovals, WF_LABEL };
