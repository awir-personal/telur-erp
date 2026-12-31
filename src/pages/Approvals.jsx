import React from 'react';
import { Link } from 'react-router-dom';
import { get, post } from '../api';
import { ErrorBox, PageTitle, RefreshButton, useAuth, useAutoReload, useLoad, useAction } from '../components/ui';
import { rp, tgl } from '../format';

const KIND = { sale: 'Penjualan', purchase: 'Pembelian' };

function Queue({ title, hint, rows, actionLabel, onAct, busy }) {
  return (
    <div className="card">
      <h3 className="font-semibold">{title} <span className="text-sm font-normal text-slate-500">· {rows.length}</span></h3>
      <p className="mb-2 text-xs text-slate-500">{hint}</p>
      {!rows.length ? <p className="text-sm text-slate-500">Tidak ada.</p> : (
        <div className="overflow-x-auto">
          <table className="sheet w-full border-collapse">
            <thead><tr><th>Dokumen</th><th>Pihak</th><th>Tgl</th><th className="text-right">Total</th><th>Aksi</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><span className="text-xs text-slate-500">{KIND[r.kind] || r.kind}</span> <Link className="text-sky-700 underline" to={`/invoice/${r.id}`}>{r.number}</Link></td>
                  <td>{r.party_name}</td>
                  <td className="whitespace-nowrap text-xs">{tgl(r.date)}</td>
                  <td className="text-right">{rp(r.total)}</td>
                  <td><button className="btn-primary whitespace-nowrap px-2 py-1 text-xs" disabled={busy} onClick={() => onAct(r)}>{actionLabel}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function ApprovalsPage() {
  const { perms } = useAuth();
  const q = useLoad(() => get('/approvals'), []);
  useAutoReload(q.reload);
  const a = useAction();

  if (!perms['penjualan.approve'] && !perms['pembelian.approve'] && !perms['penjualan.release'] && !perms['pembelian.release']) return <ErrorBox error={{ message: 'Anda tidak punya akses ke persetujuan' }} />;

  const act = (url) => (r) => a.run(async () => { await post(`/invoices/${r.id}/${url}`, {}); q.reload(); });
  const x = q.data || {};

  return (
    <div className="space-y-3">
      <PageTitle right={<RefreshButton loading={q.loading} onClick={q.reload} />}>Persetujuan</PageTitle>
      <p className="rounded bg-sky-50 p-2 text-xs text-sky-800">Alur dokumen: <b>Admin buat → Manager setujui → CEO validasi (kunci)</b>. Setelah dikunci CEO, hanya CEO yang bisa mengubah. Setiap perubahan oleh Admin membatalkan persetujuan di atasnya (harus di-ACC ulang).</p>
      <ErrorBox error={a.error || q.error} />
      {x.canManager && (
        <Queue title="Menunggu persetujuan Manager" hint="Dokumen draft (baru / baru diubah). Centang untuk menyetujui langkah Manager."
          rows={x.manager || []} actionLabel="✔ Setujui (Manager)" onAct={act('approve-manager')} busy={a.busy} />
      )}
      {x.canCeo && (
        <Queue title="Menunggu validasi CEO" hint="Sudah disetujui Manager. Validasi untuk mengunci dokumen (hanya CEO yang bisa mengubah setelahnya)."
          rows={x.ceo || []} actionLabel="🔒 Validasi & Kunci (CEO)" onAct={act('approve-ceo')} busy={a.busy} />
      )}
    </div>
  );
}
