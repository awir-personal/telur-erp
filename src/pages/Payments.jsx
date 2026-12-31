import React, { useState } from 'react';
import { get, qs } from '../api';
import PaymentForm from '../components/PaymentForm';
import { ErrorBox, PageTitle, RefreshButton, useAuth, useAutoReload, useLoad } from '../components/ui';
import { METHOD, firstOfMonth, rp, tgl, today } from '../format';

// `embedded` = dirender sebagai tab di dalam Kas & Bank (sejak v5.3): pakai header ringkas, bukan judul halaman penuh.
export default function PaymentsPage({ kind, embedded }) {
  const { perms } = useAuth();
  const isSale = kind === 'sale';
  const PAY = isSale ? 'uangmasuk' : 'uangkeluar'; // izin granular v5.5.0
  const [f, setF] = useState({ from: firstOfMonth(), to: today(), unallocated: '' });
  const [modal, setModal] = useState(null);
  const list = useLoad(() => get('/payments' + qs({ kind, ...f })), [kind, f.from, f.to, f.unallocated]);
  useAutoReload(list.reload, !!modal); // tahan saat form catat pembayaran terbuka
  const rows = list.data || [];
  const addBtn = perms[`${PAY}.insert`] && <button className="btn-primary" onClick={() => setModal({})}>+ {isSale ? 'Catat uang masuk' : 'Catat uang keluar'}</button>;
  const refreshBtn = <RefreshButton loading={list.loading} onClick={list.reload} />;

  return (
    <div>
      {embedded ? (
        <div className="mb-3 flex items-center justify-between gap-2">
          <p className="text-sm text-slate-500">{isSale ? 'Pembayaran dari customer' : 'Pembayaran ke supplier'}</p>
          <div className="flex items-center gap-2">{refreshBtn}{addBtn}</div>
        </div>
      ) : (
        <PageTitle right={<>{refreshBtn}{addBtn}</>}>
          {isSale ? 'Uang Masuk' : 'Uang Keluar'} <span className="text-sm font-normal text-slate-500">{isSale ? 'dari customer' : 'ke supplier'}</span>
        </PageTitle>
      )}
      <div className="card mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <label><span className="lbl">Dari</span><input type="date" className="inp" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
        <label><span className="lbl">Sampai</span><input type="date" className="inp" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
        <label className="col-span-2 flex items-end gap-2 pb-1.5 text-sm"><input type="checkbox" checked={f.unallocated === '1'} onChange={(e) => setF({ ...f, unallocated: e.target.checked ? '1' : '' })} /> Hanya yang masih ada saldo belum dialokasi</label>
      </div>
      <ErrorBox error={list.error} />
      <div className="overflow-x-auto rounded border border-slate-300 bg-white">
        <table className="sheet w-full border-collapse">
          <thead><tr><th>Tgl bayar</th><th>{isSale ? 'Customer' : 'Supplier'}</th><th>Metode</th><th>Rekening</th><th>Referensi</th><th>Nominal</th><th>Teralokasi</th><th>Belum dialokasi</th><th>Dicatat oleh</th><th>Catatan</th></tr></thead>
          <tbody>
            {!rows.length && <tr><td colSpan={10} className="p-3 text-center text-slate-500">{list.loading ? 'Memuat…' : 'Tidak ada data'}</td></tr>}
            {rows.map((p) => (
              <tr key={p.id} className={`hover:bg-sky-50 ${perms[`${PAY}.update`] ? 'cursor-pointer' : ''}`} onClick={() => perms[`${PAY}.update`] && setModal({ paymentId: p.id, partyId: p.party_id })}>
                <td>{tgl(p.date)}</td><td>{p.party_name}</td><td>{METHOD[p.method]}</td><td>{p.account_name || <span className="text-slate-400">—</span>}</td><td>{p.reference}</td>
                <td className="text-right font-semibold">{rp(p.amount)}</td><td className="text-right">{rp(p.allocated)}</td>
                <td className={`text-right ${p.unallocated ? 'bg-amber-100 font-semibold text-amber-800' : ''}`}>{p.unallocated ? rp(p.unallocated) : ''}</td>
                <td>{p.created_by_name}</td><td className="max-w-[260px] truncate" title={p.notes || ''}>{p.notes}</td>
              </tr>
            ))}
          </tbody>
          {rows.length > 0 && <tfoot><tr className="bg-slate-100 font-semibold"><td colSpan={5}>{rows.length} pembayaran</td>
            <td className="text-right">{rp(rows.reduce((s, p) => s + p.amount, 0))}</td><td className="text-right">{rp(rows.reduce((s, p) => s + p.allocated, 0))}</td>
            <td className="text-right">{rp(rows.reduce((s, p) => s + p.unallocated, 0))}</td><td colSpan={2} /></tr></tfoot>}
        </table>
      </div>
      <p className="mt-2 text-xs text-slate-500">Satu pembayaran bisa dibagi ke beberapa invoice, dan satu invoice bisa dibayar beberapa kali. Saldo belum dialokasi bisa dialokasikan nanti lewat klik baris.{!isSale && ' Biaya operasional (ongkir, gaji, sewa, dll.) dicatat di tab Biaya / Pemasukan / Transfer, bukan di tab ini.'}</p>
      {modal && <PaymentForm kind={kind} paymentId={modal.paymentId} partyId={modal.partyId} onClose={() => setModal(null)} onSaved={() => { setModal(null); list.reload(); }} />}
    </div>
  );
}
