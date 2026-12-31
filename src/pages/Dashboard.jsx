import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { get, qs } from '../api';
import { ErrorBox, PageTitle, RefreshButton, useAuth, useAutoReload, useLoad } from '../components/ui';
import { firstOfMonth, qty, rp, tgl, today } from '../format';

function Stat({ label, value, sub, to, tone = '' }) {
  const body = (
    <div className={`card h-full ${to ? 'transition-colors hover:border-brand-400' : ''}`}>
      <div className="text-xs text-slate-500">{label}</div>
      <div className={`mt-1 text-xl font-bold ${tone}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-slate-500">{sub}</div>}
    </div>
  );
  return to ? <Link to={to}>{body}</Link> : body;
}

// Dari–Sampai ringkas untuk sebuah filter tanggal.
function DateRange({ value, onChange }) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="text-xs"><span className="lbl">Dari</span>
        <input type="date" className="inp" value={value.from} max={value.to} onChange={(e) => onChange({ ...value, from: e.target.value })} /></label>
      <label className="text-xs"><span className="lbl">Sampai</span>
        <input type="date" className="inp" value={value.to} min={value.from} onChange={(e) => onChange({ ...value, to: e.target.value })} /></label>
    </div>
  );
}

const pkey = (x) => `${x.item}\u0000${x.unit}`;

// Rekap qty produk terjual dengan filter tanggal sendiri + pilih produk (default semua).
function ProductRecap() {
  const [range, setRange] = useState({ from: firstOfMonth(), to: today() });
  const [off, setOff] = useState(() => new Set()); // produk yang di-non-aktifkan (default: kosong = semua terpilih)
  const pq = useLoad(() => get('/dashboard/product-qty' + qs(range)), [range.from, range.to]);
  useAutoReload(pq.reload);
  const rows = pq.data?.rows || [];
  const toggle = (k) => setOff((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });

  const picked = useMemo(() => rows.filter((x) => !off.has(pkey(x))), [rows, off]);
  const totalKg = picked.reduce((s, x) => s + x.kg, 0);
  const units = [...new Set(picked.map((x) => x.unit))];
  const totalQty = units.length === 1 ? picked.reduce((s, x) => s + x.qty, 0) : null; // qty beda satuan tak bisa dijumlah

  return (
    <div className="card">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <h3 className="font-semibold">Rekap qty produk terjual</h3>
        <div className="flex items-end gap-2">
          <DateRange value={range} onChange={setRange} />
          <RefreshButton loading={pq.loading} onClick={pq.reload} />
        </div>
      </div>
      {pq.error ? <ErrorBox error={pq.error} />
        : pq.loading && !pq.data ? <p className="text-sm text-slate-500">Memuat…</p>
        : !rows.length ? <p className="text-sm text-slate-500">Tidak ada penjualan pada rentang ini.</p>
        : (
          <>
            <div className="mb-2 flex gap-3 text-xs">
              <button className="text-sky-700 underline" onClick={() => setOff(new Set())}>Pilih semua</button>
              <button className="text-sky-700 underline" onClick={() => setOff(new Set(rows.map(pkey)))}>Kosongkan</button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-slate-500">
                    <th className="w-8 py-1"></th><th className="py-1">Produk</th>
                    <th className="py-1 text-right">Qty</th><th className="py-1 text-right">Kg</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((x) => {
                    const k = pkey(x); const on = !off.has(k);
                    return (
                      <tr key={k} className={`border-t border-slate-200 ${on ? '' : 'text-slate-400'}`}>
                        <td className="py-1"><input type="checkbox" checked={on} onChange={() => toggle(k)} /></td>
                        <td className="py-1">{x.item}</td>
                        <td className="py-1 text-right">{qty(x.qty)} <span className="text-xs text-slate-400">{x.unit}</span></td>
                        <td className="py-1 text-right">{qty(x.kg)}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-slate-300 font-bold">
                    <td></td>
                    <td className="py-1">Total terpilih ({picked.length}/{rows.length})</td>
                    <td className="py-1 text-right">{totalQty == null ? <span className="text-xs font-normal text-slate-400">beda satuan</span> : `${qty(totalQty)} ${units[0]}`}</td>
                    <td className="py-1 text-right">{qty(totalKg)} <span className="text-xs font-normal text-slate-500">kg</span></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </>
        )}
    </div>
  );
}

export default function Dashboard() {
  const { perms } = useAuth();
  const [kpi, setKpi] = useState({ from: firstOfMonth(), to: today() });
  const d = useLoad(() => get('/dashboard' + qs(kpi)), [kpi.from, kpi.to]);
  useAutoReload(d.reload);
  if (d.error) return <ErrorBox error={d.error} />;
  if (!d.data) return <p className="text-sm text-slate-500">Memuat…</p>;
  const x = d.data;
  const todo = [
    x.todo.diffOpen > 0 && [`${x.todo.diffOpen} invoice punya selisih total sheet yang belum dijustifikasi`, '/penjualan'],
    x.todo.dupOpen > 0 && [`${x.todo.dupOpen} invoice ber-No Inv dobel (hasil import) belum diberi catatan`, '/penjualan'],
    x.todo.zeroPrice > 0 && [`${x.todo.zeroPrice} invoice/nota dengan harga kosong`, '/penjualan'],
    x.todo.overpaid > 0 && [`${x.todo.overpaid} invoice/nota lebih bayar`, '/penjualan'],
    perms['uangmasuk.view'] && x.todo.unallocatedSale > 0 && [`Uang masuk Rp ${rp(x.todo.unallocatedSale)} belum dialokasikan ke invoice`, '/kas?tab=uangmasuk'],
    perms['uangkeluar.view'] && x.todo.unallocatedPurchase > 0 && [`Uang keluar ke supplier Rp ${rp(x.todo.unallocatedPurchase)} belum dialokasikan`, '/kas?tab=uangkeluar'],
    x.payable.dueSoonCount > 0 && [`${x.payable.dueSoonCount} nota supplier jatuh tempo ≤ 7 hari (Rp ${rp(x.payable.dueSoon)})`, '/laporan'],
    (perms['penjualan.approve'] || perms['pembelian.approve']) && x.approvals?.manager > 0 && [`${x.approvals.manager} dokumen menunggu persetujuan Manager`, '/persetujuan'],
    (perms['penjualan.release'] || perms['pembelian.release']) && x.approvals?.ceo > 0 && [`${x.approvals.ceo} dokumen menunggu validasi CEO`, '/persetujuan'],
    perms['backup.view'] && (!x.lastBackupAt || (Date.now() - Date.parse(x.lastBackupAt)) / 86400000 > 7) &&
      [x.lastBackupAt ? `Backup terakhir ${tgl(x.lastBackupAt.slice(0, 10))}, sudah lebih dari 7 hari` : 'Belum pernah backup database', '/pengaturan'],
  ].filter(Boolean);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <PageTitle>Dashboard <span className="text-sm font-normal text-slate-500">· {tgl(x.today)}</span></PageTitle>
        <div className="flex items-end gap-2">
          <span className="pb-1.5 text-xs text-slate-500">KPI periode:</span>
          <DateRange value={kpi} onChange={setKpi} />
          <RefreshButton loading={d.loading} onClick={d.reload} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Penjualan (periode)" value={rp(x.salesRange.total)} sub={`${x.salesRange.count} invoice`} to="/penjualan" />
        <Stat label="Margin (periode)" value={rp(x.marginRange.margin)}
          sub={x.marginRange.missingCost ? `${x.marginRange.missingCost} baris belum ada harga beli` : 'semua baris ada harga beli'} to="/laporan" tone={x.marginRange.margin < 0 ? 'text-red-600' : 'text-green-700'} />
        <Stat label="Piutang (saat ini)" value={rp(x.receivable.total)} sub={`lewat jatuh tempo: ${rp(x.receivable.overdue)} (${x.receivable.overdueCount} inv)`} to="/laporan"
          tone={x.receivable.overdue > 0 ? 'text-red-600' : ''} />
        <Stat label="Hutang supplier (saat ini)" value={rp(x.payable.total)} sub={x.payable.dueSoonCount > 0 ? `jatuh tempo ≤7 hari: ${rp(x.payable.dueSoon)}` : 'tidak ada yang mendekati jatuh tempo'} to="/laporan" />
      </div>

      <ProductRecap />

      <div className="grid gap-3 lg:grid-cols-3">
        <div className="card lg:col-span-2">
          <h3 className="mb-2 font-semibold">Perlu ditindaklanjuti</h3>
          {!todo.length ? <p className="text-sm text-green-700">Semua beres 👍</p> : (
            <ul className="space-y-1 text-sm">
              {todo.map(([t, to]) => <li key={t}><Link className="text-sky-700 underline" to={to}>⚠ {t}</Link></li>)}
            </ul>
          )}
          <h3 className="mb-2 mt-4 font-semibold">Piutang lewat jatuh tempo terbesar</h3>
          {!x.topOverdue.length ? <p className="text-sm text-slate-500">Tidak ada.</p> : (
            <table className="w-full text-sm">
              <tbody>
                {x.topOverdue.map((p) => (
                  <tr key={p.party_id} className="border-t border-slate-200">
                    <td className="py-1">{p.party_name}</td>
                    <td className="py-1 text-xs text-slate-500">{p.invoices} invoice · terlama {p.oldestDays} hari</td>
                    <td className="py-1 text-right font-semibold text-red-600">{rp(p.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        {perms['kas.view'] && (
        <div className="card">
          <h3 className="mb-2 font-semibold">Saldo kas & bank</h3>
          <table className="w-full text-sm">
            <tbody>
              {x.cash.map((a) => (
                <tr key={a.id} className="border-t border-slate-200"><td className="py-1">{a.type === 'bank' ? '🏦' : '💵'} {a.name}</td><td className={`py-1 text-right font-semibold ${a.balance < 0 ? 'text-red-600' : ''}`}>{rp(a.balance)}</td></tr>
              ))}
              <tr className="border-t-2 border-slate-300 font-bold"><td className="py-1">Total</td><td className="py-1 text-right">{rp(x.cash.reduce((s, a) => s + a.balance, 0))}</td></tr>
            </tbody>
          </table>
          <div className="mt-2 text-xs text-slate-500">Hutang ke supplier: <b>{rp(x.payable.total)}</b></div>
          <Link to="/kas" className="mt-2 inline-block text-sm text-sky-700 underline">Buka Kas & Bank →</Link>
        </div>
        )}
      </div>
    </div>
  );
}
