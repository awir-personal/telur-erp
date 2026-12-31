import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { get, post, qs } from '../api';
import { ErrorBox, PageTitle, RefreshButton, useAuth, useLoad, useAction } from '../components/ui';
import { addDays, qty, rp, tgl, today } from '../format';
import { downloadXlsx, xlDate } from '../lib/excel';
import { ProfitLoss, BalanceSheet, CashFlow, Journal, Ledger } from './FinanceReports';

// v5.5.0: seluruh laporan (operasional + keuangan) butuh izin 'laporan.view'.
const OPS_TABS = [['piutang', 'Umur Piutang'], ['hutang', 'Umur Hutang'], ['margin', 'Margin'], ['stok', 'Info Stok']];
const FIN_TABS = [['labarugi', 'Laba Rugi'], ['neraca', 'Neraca'], ['aruskas', 'Arus Kas'], ['jurnal', 'Jurnal'], ['bukubesar', 'Buku Besar']];

export default function ReportsPage() {
  const { perms, company } = useAuth();
  // Cek Qty Beli↔Jual hanya untuk GTA (pembelian dari APG); di APG fitur ini tak berlaku.
  const qtyTab = company?.code !== 'APG' ? [['qtycek', 'Cek Qty Beli↔Jual']] : [];
  const TABS = perms['laporan.view'] ? [...OPS_TABS, ...qtyTab, ...FIN_TABS] : [];
  const [tab, setTab] = useState('piutang');
  return (
    <div>
      <PageTitle>Laporan</PageTitle>
      {!TABS.length && <p className="text-sm text-slate-500">Anda tidak punya akses ke laporan.</p>}
      <div className="no-print mb-3 flex gap-1 overflow-x-auto border-b border-slate-200">
        {TABS.map(([k, v]) => <button key={k} className={`whitespace-nowrap px-3 py-1.5 text-sm ${tab === k ? 'border-b-2 border-brand-600 font-semibold' : 'text-slate-600'}`} onClick={() => setTab(k)}>{v}</button>)}
      </div>
      {TABS.length > 0 && <>
        {tab === 'piutang' && <Aging kind="sale" />}
        {tab === 'hutang' && <Aging kind="purchase" />}
        {tab === 'margin' && <Margin />}
        {tab === 'stok' && <Stock />}
        {tab === 'qtycek' && <QtyCheck />}
        {tab === 'labarugi' && <ProfitLoss />}
        {tab === 'neraca' && <BalanceSheet />}
        {tab === 'aruskas' && <CashFlow />}
        {tab === 'jurnal' && <Journal />}
        {tab === 'bukubesar' && <Ledger />}
      </>}
    </div>
  );
}

const BUCKETS = [['belum_jatuh_tempo', 'Belum jatuh tempo'], ['d1_30', '1–30 hr'], ['d31_60', '31–60 hr'], ['d61_90', '61–90 hr'], ['d90_plus', '> 90 hr']];

function Aging({ kind }) {
  const [asOf, setAsOf] = useState(today());
  const [open, setOpen] = useState(null);
  const r = useLoad(() => get('/reports/aging' + qs({ kind, as_of: asOf })), [kind, asOf]);
  const d = r.data;
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <label><span className="lbl">Per tanggal</span><input type="date" className="inp" value={asOf} onChange={(e) => setAsOf(e.target.value)} /></label>
        <RefreshButton loading={r.loading} onClick={r.reload} />
        <button className="btn-ghost" disabled={!d?.rows.length} onClick={() => downloadXlsx(`Umur ${kind === 'sale' ? 'Piutang' : 'Hutang'} ${asOf}.xlsx`, [{
          name: kind === 'sale' ? 'Piutang' : 'Hutang', widths: [28, 10, 11, 11, ...BUCKETS.map(() => 14), 14],
          aoa: [[kind === 'sale' ? 'Customer' : 'Supplier', 'No', 'Tanggal', 'Jatuh tempo', ...BUCKETS.map(([, v]) => v), 'Sisa'],
            ...d.rows.flatMap((x) => x.invoices.map((i) => [x.party_name, i.number, xlDate(i.date), xlDate(i.due_date), ...BUCKETS.map(([k]) => (i.bucket === k ? i.outstanding : '')), i.outstanding])),
            ['Total', '', '', '', ...BUCKETS.map(([k]) => d.totals[k]), d.totals.total]],
        }])}>⬇ Excel</button>
      </div>
      <ErrorBox error={r.error} />
      {d && (
        <div className="overflow-x-auto rounded border border-slate-300 bg-white">
          <table className="sheet w-full border-collapse">
            <thead><tr><th>{kind === 'sale' ? 'Customer' : 'Supplier'}</th>{BUCKETS.map(([k, v]) => <th key={k}>{v}</th>)}<th>Total sisa</th><th>Saldo bayar belum dialokasi</th></tr></thead>
            <tbody>
              {!d.rows.length && <tr><td colSpan={8} className="p-3 text-center text-slate-500">Tidak ada {kind === 'sale' ? 'piutang' : 'hutang'} 🎉</td></tr>}
              {d.rows.map((x) => (
                <React.Fragment key={x.party_id}>
                  <tr className="cursor-pointer hover:bg-sky-50" onClick={() => setOpen(open === x.party_id ? null : x.party_id)}>
                    <td className="font-medium">{open === x.party_id ? '▾' : '▸'} {x.party_name}</td>
                    {BUCKETS.map(([k]) => <td key={k} className={`text-right ${k === 'd90_plus' && x[k] ? 'bg-red-100 font-semibold' : k === 'd61_90' && x[k] ? 'bg-orange-50' : ''}`}>{x[k] ? rp(x[k]) : ''}</td>)}
                    <td className="text-right font-semibold">{rp(x.total)}</td>
                    <td className="text-right text-amber-700">{x.unallocated ? rp(x.unallocated) : ''}</td>
                  </tr>
                  {open === x.party_id && x.invoices.map((i) => (
                    <tr key={i.id} className="bg-slate-50 text-slate-600">
                      <td className="pl-6"><Link className="text-sky-700 underline" to={`/invoice/${i.id}`}>{i.number}</Link> · {tgl(i.date)} · jt {tgl(i.due_date)}</td>
                      {BUCKETS.map(([k]) => <td key={k} className="text-right">{i.bucket === k ? rp(i.outstanding) : ''}</td>)}
                      <td className="text-right">{rp(i.outstanding)}</td><td />
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
            <tfoot><tr className="bg-slate-100 font-semibold"><td>Total</td>{BUCKETS.map(([k]) => <td key={k} className="text-right">{rp(d.totals[k])}</td>)}<td className="text-right">{rp(d.totals.total)}</td><td className="text-right">{rp(d.totals.unallocated)}</td></tr></tfoot>
          </table>
        </div>
      )}
      <p className="mt-2 text-xs text-slate-500">Umur dihitung dari tanggal jatuh tempo (tanggal invoice + termin di master). Klik baris untuk melihat invoice-nya.</p>
    </div>
  );
}

function Range({ v, set, onRefresh, loading }) {
  return (
    <div className="mb-3 flex flex-wrap items-end gap-2">
      <label><span className="lbl">Dari</span><input type="date" className="inp" value={v.from} onChange={(e) => set({ ...v, from: e.target.value })} /></label>
      <label><span className="lbl">Sampai</span><input type="date" className="inp" value={v.to} onChange={(e) => set({ ...v, to: e.target.value })} /></label>
      {onRefresh && <RefreshButton loading={loading} onClick={onRefresh} />}
    </div>
  );
}

function Margin() {
  const [v, set] = useState({ from: addDays(today(), -30), to: today() });
  const [by, setBy] = useState('byParty');
  const r = useLoad(() => get('/reports/margin' + qs(v)), [v.from, v.to]);
  const d = r.data;
  const sumOf = (rows, k) => rows.reduce((s, x) => s + x[k], 0);
  return (
    <div>
      <Range v={v} set={set} onRefresh={r.reload} loading={r.loading} />
      <ErrorBox error={r.error} />
      {d && (<>
        <div className="mb-2 flex gap-2 text-sm">
          {[['byParty', 'Per customer'], ['byDate', 'Per hari'], ['rows', 'Per invoice']].map(([k, t]) => <button key={k} className={k === by ? 'btn-primary' : 'btn-ghost'} onClick={() => setBy(k)}>{t}</button>)}
        </div>
        <div className="overflow-x-auto rounded border border-slate-300 bg-white">
          <table className="sheet w-full border-collapse">
            <thead><tr><th>{by === 'rows' ? 'Invoice' : by === 'byDate' ? 'Tanggal' : 'Customer'}</th><th>Penjualan</th><th>Penjualan berharga beli</th><th>Modal</th><th>Margin</th><th>Margin %</th><th>Baris tanpa harga beli</th></tr></thead>
            <tbody>
              {d[by].map((x) => (
                <tr key={x.id || x.key}>
                  <td>{by === 'rows' ? <Link className="text-sky-700 underline" to={`/invoice/${x.id}`}>{x.number} · {x.party_name} · {tgl(x.date)}</Link> : by === 'byDate' ? tgl(x.key) : x.key}</td>
                  <td className="text-right">{rp(x.total)}</td><td className="text-right">{rp(x.salesCosted)}</td><td className="text-right">{rp(x.cost)}</td>
                  <td className={`text-right font-semibold ${x.margin < 0 ? 'text-red-600' : ''}`}>{rp(x.margin)}</td>
                  <td className="text-right">{x.salesCosted ? `${(x.margin / x.salesCosted * 100).toFixed(1)}%` : ''}</td>
                  <td className={`text-right ${x.missingCost ? 'text-amber-700' : ''}`}>{x.missingCost || ''}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="bg-slate-100 font-semibold"><td>Total</td><td className="text-right">{rp(sumOf(d.rows, 'total'))}</td><td className="text-right">{rp(sumOf(d.rows, 'salesCosted'))}</td><td className="text-right">{rp(sumOf(d.rows, 'cost'))}</td><td className="text-right">{rp(sumOf(d.rows, 'margin'))}</td><td /><td className="text-right">{sumOf(d.rows, 'missingCost') || ''}</td></tr></tfoot>
          </table>
        </div>
        <p className="mt-2 text-xs text-slate-500">Margin hanya dihitung dari baris yang harga belinya diisi. Baris tanpa harga beli tidak masuk modal maupun margin, dan jumlahnya ditampilkan di kolom terakhir.</p>
      </>)}
    </div>
  );
}

function Stock() {
  const [v, set] = useState({ from: addDays(today(), -7), to: today() });
  const r = useLoad(() => get('/reports/stock' + qs(v)), [v.from, v.to]);
  return (
    <div>
      <Range v={v} set={set} onRefresh={r.reload} loading={r.loading} />
      <ErrorBox error={r.error} />
      <p className="mb-2 rounded bg-sky-50 p-2 text-xs text-sky-800">Info saja: pembelian (masuk) dikurangi penjualan (keluar). Target sisa akhir 0. Sisa bukan 0 berarti ada susut, retur, atau transaksi yang belum dicatat. Satuan yang punya konversi kg (mis. ikat = 15 kg) dihitung dalam kg.</p>
      {r.data && (
        <div className="overflow-x-auto rounded border border-slate-300 bg-white">
          <table className="sheet w-full border-collapse">
            <thead><tr><th>Barang</th><th>Satuan</th><th>Sisa awal</th><th>Masuk</th><th>Keluar</th><th>Sisa akhir</th></tr></thead>
            <tbody>
              {!r.data.items.length && <tr><td colSpan={6} className="p-3 text-center text-slate-500">Tidak ada transaksi</td></tr>}
              {r.data.items.map((x) => (
                <tr key={x.item + x.unit}>
                  <td className="font-medium">{x.item}</td><td>{x.unit}</td><td className="text-right">{qty(x.opening)}</td><td className="text-right">{qty(x.in)}</td><td className="text-right">{qty(x.out)}</td>
                  <td className={`text-right font-semibold ${Math.abs(x.closing) > 0.0005 ? 'bg-amber-100 text-amber-800' : 'text-green-700'}`}>{qty(x.closing)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// v5.11: Cek Qty Beli ↔ Jual GTA. Pasangan dibuat lewat "Tarik dari APG" (tautan source_invoice_id).
const QC_CLR = { cocok: 'text-green-700', lebih: 'text-amber-700', kurang: 'text-red-600 font-semibold' };
const QC_LBL = { cocok: 'cocok', lebih: 'lebih jual', kurang: 'kurang jual' };

function QtyCheck() {
  const [v, set] = useState({ from: addDays(today(), -30), to: today() });
  const r = useLoad(() => get('/reports/qty-check' + qs(v)), [v.from, v.to]);
  const d = r.data;
  return (
    <div>
      <Range v={v} set={set} onRefresh={r.reload} loading={r.loading} />
      {d && !d.inApg && d.rows.length > 0 && (
        <div className="mb-3">
          <button className="btn-ghost" onClick={() => downloadXlsx(`Cek Qty Beli-Jual ${v.from}..${v.to}.xlsx`, [{
            name: 'Cek Qty', widths: [26, 11, 20, 11, 11, 11, 11, 13, 11, 30],
            aoa: [['Customer', 'Tanggal', 'Barang', 'Qty beli', 'Qty jual', 'Seharusnya', 'Selisih', 'Status', 'Dijelaskan', 'Catatan'],
              ...d.rows.map((x) => [x.customer, xlDate(x.date), x.item + (x.hh ? ' (HH)' : ''), x.bought, x.sold, x.expected, x.selisih, QC_LBL[x.status], x.acknowledged ? 'ya' : '', x.note || ''])],
          }])}>⬇ Excel</button>
        </div>
      )}
      <ErrorBox error={r.error} />
      {d?.inApg && <p className="rounded bg-sky-50 p-2 text-sm text-sky-800">Laporan ini khusus perusahaan GTA (pembelian dari APG). Pilih GTA di pilihan perusahaan pada header.</p>}
      {d && !d.inApg && (<>
        <p className="mb-2 rounded bg-sky-50 p-2 text-xs text-sky-800">Membandingkan <b>qty beli</b> (pembelian GTA dari APG) vs <b>qty jual</b> (penjualan GTA ke customer), dipasangkan lewat "Tarik dari APG" per customer × tanggal × barang. Hari-Hari (HH): beli dibandingkan dengan <b>kg×{(d.opts?.hhMarkup ?? 1.02)}</b> — selisih positif ≈ susut dianggap wajar. Toleransi "cocok": {qty(d.opts?.tolKg ?? 0.01)} kg{d.opts?.tolPct ? ` / ${d.opts.tolPct}%` : ''} (atur di Pengaturan). Satuan dengan konversi kg dihitung dalam kg.</p>
        <div className="overflow-x-auto rounded border border-slate-300 bg-white">
          <table className="sheet w-full border-collapse">
            <thead><tr><th>Customer</th><th>Tanggal</th><th>Barang</th><th>Qty beli</th><th>Qty jual</th><th>Seharusnya</th><th>Selisih</th><th>Status</th><th>Justifikasi</th></tr></thead>
            <tbody>
              {!d.rows.length && <tr><td colSpan={9} className="p-3 text-center text-slate-500">Tidak ada data tertaut pada rentang ini</td></tr>}
              {d.rows.map((x, i) => (
                <QtyRow key={`${x.customer}\u0000${x.date}\u0000${x.item}\u0000${x.unit}`} x={x} reload={r.reload} />
              ))}
            </tbody>
            <tfoot><tr className="bg-slate-100 font-semibold"><td colSpan={3}>Total ({d.totals.beda} beda{d.totals.dijelaskan ? `, ${d.totals.dijelaskan} dijelaskan` : ''})</td><td className="text-right">{qty(d.totals.bought)}</td><td className="text-right">{qty(d.totals.sold)}</td><td colSpan={4} /></tr></tfoot>
          </table>
        </div>
        {(d.orphanSales.length > 0 || d.orphanPurchases.length > 0) && (
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <OrphanBox title="Jual tanpa pembelian tertaut" rows={d.orphanSales} showCust />
            <OrphanBox title="Beli belum ada penjualan" rows={d.orphanPurchases} />
          </div>
        )}
        <p className="mt-2 text-xs text-slate-500">Pasangan beli↔jual dibuat saat "Tarik dari APG". "Jual tanpa pembelian tertaut" = nota penjualan manual atau sumbernya tak ada. "Beli belum ada penjualan" = sudah ditarik dari APG tapi draft penjualannya belum dibuat. <b>💡 Saran pasangan</b> = kemungkinan pasangan dalam ±{d.opts?.dateWindow ?? 2} hari (barang &amp; qty sama). <b>Justifikasi</b>: tulis alasan &amp; centang "sudah dijelaskan" → baris tak lagi dihitung "beda" (tersimpan antar rentang).</p>
      </>)}
    </div>
  );
}

function QtyRow({ x, reload }) {
  const a = useAction();
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState(x.note || '');
  const flagged = x.status !== 'cocok';
  const save = (acknowledged) => a.run(async () => {
    await post('/reports/qty-check/note', { customer: x.customer, date: x.date, item: x.item, unit: x.unit, note, acknowledged });
    setEditing(false); reload();
  });
  const rowCls = x.acknowledged ? 'bg-slate-50 text-slate-500' : x.status === 'kurang' ? 'bg-red-50' : x.status === 'lebih' ? 'bg-amber-50' : '';
  return (
    <tr className={rowCls}>
      <td className="font-medium">{x.customer}</td><td className="whitespace-nowrap">{tgl(x.date)}</td><td>{x.item}{x.hh ? ' · HH' : ''}</td>
      <td className="whitespace-nowrap text-right">{qty(x.bought)} {x.unit}</td>
      <td className="whitespace-nowrap text-right">{qty(x.sold)} {x.unit}</td>
      <td className="text-right text-slate-500">{qty(x.expected)}</td>
      <td className={`whitespace-nowrap text-right ${x.acknowledged ? '' : QC_CLR[x.status]}`}>{qty(x.selisih)}{x.hh && x.susut ? ` (susut ${qty(x.susut)})` : ''}</td>
      <td className={x.acknowledged ? '' : QC_CLR[x.status]}>{QC_LBL[x.status]}{x.acknowledged ? ' ✓' : ''}</td>
      <td className="text-xs">
        {!flagged ? <span className="text-slate-400">—</span> : editing ? (
          <div className="flex flex-col gap-1" style={{ minWidth: 200 }}>
            <textarea className="inp text-xs" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Alasan selisih…" />
            <div className="flex flex-wrap gap-1">
              <button className="btn-primary px-2 py-0.5 text-xs" disabled={a.busy} onClick={() => save(true)}>Simpan &amp; tandai</button>
              <button className="btn-ghost px-2 py-0.5 text-xs" disabled={a.busy} onClick={() => save(false)}>Simpan saja</button>
              <button className="btn-ghost px-2 py-0.5 text-xs" onClick={() => { setNote(x.note || ''); setEditing(false); }}>Batal</button>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-1">
            {x.note ? <span title={x.note}>📝 {x.note.length > 24 ? x.note.slice(0, 24) + '…' : x.note}</span> : <span className="text-slate-400">belum ada</span>}
            <button className="btn-ghost px-1 py-0.5 text-xs" onClick={() => setEditing(true)}>{x.note || x.acknowledged ? 'Ubah' : 'Jelaskan'}</button>
          </div>
        )}
      </td>
    </tr>
  );
}

function OrphanBox({ title, rows, showCust }) {
  return (
    <div className="rounded border border-slate-300 bg-white">
      <div className="border-b border-slate-200 bg-slate-50 px-2 py-1 text-sm font-semibold">{title} ({rows.length})</div>
      {!rows.length ? <p className="p-2 text-xs text-slate-500">Tidak ada</p> : (
        <div className="overflow-x-auto">
          <table className="sheet w-full border-collapse text-xs">
            <thead><tr><th>No</th><th>Tgl</th>{showCust && <th>Customer</th>}<th>Barang</th><th>Saran pasangan</th></tr></thead>
            <tbody>
              {rows.map((x, i) => (
                <tr key={i}><td className="whitespace-nowrap">{x.number}</td><td className="whitespace-nowrap">{tgl(x.date)}</td>{showCust && <td>{x.customer}</td>}
                  <td>{x.items.map((it) => `${qty(it.qty)} ${it.unit} ${it.item}`).join(', ')}</td>
                  <td>{x.hints && x.hints.length ? x.hints.map((h, j) => (
                    <span key={j} className="mr-1 whitespace-nowrap rounded bg-sky-50 px-1 text-sky-800" title={`${h.item}${h.customer ? ' · ' + h.customer : ''}`}>
                      💡 {h.number} ({h.daysApart === 0 ? 'tgl sama' : `±${h.daysApart} hr`})
                    </span>
                  )) : <span className="text-slate-400">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
