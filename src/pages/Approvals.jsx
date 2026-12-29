import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { get, post } from '../api';
import { ErrorBox, Field, Modal, PageTitle, useAction, useAuth, useLoad } from '../components/ui';
import { waktu } from '../format';

const TYPE = { invoice_edit: 'Edit invoice lunas', writeoff: 'Write-off / pembulatan' };
const TABS = [['pending', 'Menunggu'], ['approved', 'Disetujui'], ['rejected', 'Ditolak']];

export default function ApprovalsPage() {
  const { perms } = useAuth();
  const [tab, setTab] = useState('pending');
  const q = useLoad(() => get(`/approvals?status=${tab}`), [tab]);
  const [reject, setReject] = useState(null); // {id} + note
  const a = useAction();

  if (!perms.approve) return <ErrorBox error={{ message: 'Anda tidak punya akses ke persetujuan' }} />;

  const approve = (row) => a.run(async () => { await post(`/approvals/${row.id}/approve`, {}); q.reload(); });
  const doReject = (e) => { e.preventDefault(); a.run(async () => { await post(`/approvals/${reject.id}/reject`, { note: reject.note }); setReject(null); q.reload(); }); };

  return (
    <div>
      <PageTitle>Persetujuan</PageTitle>
      <p className="mb-3 rounded bg-sky-50 p-2 text-xs text-sky-800">Permintaan yang butuh persetujuan: <b>edit invoice yang sudah dibayar</b> (total baru tak boleh kurang dari yang sudah dibayar) dan <b>write-off/pembulatan di atas Rp 100.000</b>. Setelah disetujui, perubahan langsung diterapkan dan dicatat atas nama pengaju.</p>
      <div className="no-print mb-3 flex gap-1 border-b border-slate-200">
        {TABS.map(([k, v]) => <button key={k} className={`px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-brand-600 font-semibold' : 'text-slate-600'}`} onClick={() => setTab(k)}>{v}</button>)}
      </div>
      <ErrorBox error={a.error || q.error} />
      {q.data && !q.data.length && <p className="text-sm text-slate-500">Tidak ada permintaan.</p>}
      <div className="space-y-2">
        {(q.data || []).map((row) => (
          <div key={row.id} className="card flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">{TYPE[row.type] || row.type}</div>
              <div className="font-medium">{row.summary} · <Link className="text-sky-700 underline" to={`/invoice/${row.target_id}`}>lihat invoice</Link></div>
              <div className="text-xs text-slate-500">Diajukan oleh {row.requested_by_name} · {waktu(row.created_at)}
                {row.status !== 'pending' && ` · ${row.status === 'approved' ? 'Disetujui' : 'Ditolak'} oleh ${row.decided_by_name}${row.note ? ` — ${row.note}` : ''}`}</div>
            </div>
            {row.status === 'pending' && (
              <div className="flex gap-2">
                <button className="btn-primary" disabled={a.busy} onClick={() => approve(row)}>Setujui</button>
                <button className="btn-ghost text-red-600" disabled={a.busy} onClick={() => setReject({ id: row.id, note: '' })}>Tolak</button>
              </div>
            )}
          </div>
        ))}
      </div>
      {reject && (
        <Modal title="Tolak permintaan" onClose={() => setReject(null)}>
          <form onSubmit={doReject} className="space-y-3">
            <Field label="Alasan penolakan (wajib)"><input className="inp" value={reject.note} onChange={(e) => setReject({ ...reject, note: e.target.value })} required /></Field>
            <ErrorBox error={a.error} />
            <button className="btn-primary" disabled={a.busy}>Tolak permintaan</button>
          </form>
        </Modal>
      )}
    </div>
  );
}
