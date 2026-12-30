// Tampilan format sheet: Tanggal | No Inv | Nama | (Qty, Harga) per barang | Total | Tgl Byr | Dibayar | Sisa | Status | Keterangan
import React, { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { get, post, put, qs } from '../api';
import { ErrorBox, NumInput, PageTitle, StatusBadge, useAuth, useLoad } from '../components/ui';
import { firstOfMonth, qty, rp, tgl, today, STATUS } from '../format';
import { downloadXlsx, xlDate } from '../lib/excel';
import { esbPurchaseAoa, esbSalesAoa, ESB_SALES_SHEET } from '../lib/esb.mjs';
import ApgPull from '../components/ApgPull';

const ROW_BG = { lunas: 'bg-green-50', sebagian: 'bg-amber-50', belum: '', lebih_bayar: 'bg-purple-50' };

export default function InvoicesPage({ kind }) {
  const { perms, company } = useAuth();
  const [pullOpen, setPullOpen] = useState(false); // v4.1 Tarik dari APG (hanya di perusahaan selain APG)
  const isSale = kind === 'sale';
  const F = isSale ? 'penjualan' : 'pembelian'; // fitur RBAC untuk jenis ini
  const [sp] = useSearchParams();
  // ?q=... (mis. dari kartu 'No Inv dobel') -> cari di semua tanggal
  const [f, setF] = useState(() => (sp.get('q') ? { from: '', to: '', status: '', q: sp.get('q') } : { from: firstOfMonth(), to: today(), status: '', q: '' }));
  const items = useLoad(() => get('/items'), []);
  const parties = useLoad(() => get('/parties?kind=' + (isSale ? 'customer' : 'supplier')), [kind]);
  const list = useLoad(() => get('/invoices' + qs({ kind, ...f })), [kind, f.from, f.to, f.status, f.q]);

  // Salinan lokal baris supaya menyimpan 1 sel tidak me-reload seluruh tabel (fokus & posisi scroll terjaga).
  const [rows, setRows] = useState([]);
  useEffect(() => { setRows(list.data || []); }, [list.data]);
  // Kolom barang: barang aktif + barang yang muncul di data (kalau sudah nonaktif).
  const cols = useMemo(() => {
    const used = new Set(rows.flatMap((r) => r.lines.map((l) => l.item_id)));
    return (items.data || []).filter((i) => i.active || used.has(i.id));
  }, [items.data, rows]);

  const cell = (r, itemId, colUnit) => {
    const ls = r.lines.filter((l) => l.item_id === itemId);
    if (!ls.length) return [null, null, false];
    const units = [...new Set(ls.map((l) => l.unit_name))];
    const prices = [...new Set(ls.map((l) => l.price))];
    const q = ls.reduce((s, l) => s + l.qty, 0);
    return [`${qty(q)}${units.length === 1 && units[0] !== colUnit ? ' ' + units[0] : ''}`, prices.length === 1 ? rp(prices[0]) : 'campur', prices.length === 1 && prices[0] === 0];
  };
  const sum = (k) => rows.reduce((s, r) => s + r[k], 0);

  // ===== Edit langsung ala spreadsheet (v5.6.0) =====
  // Hak ubah 1 baris mengikuti status workflow (cermin assertCanMutate di backend).
  const rowMutable = (r) => r.wf_locked ? perms[`${F}.release`] : r.wf_status === 'manager' ? (perms[`${F}.approve`] || perms[`${F}.release`]) : perms[`${F}.update`];
  // Sel sederhana = 0/1 baris utk barang ini (bukan "campur" harga/satuan) → aman diedit inline.
  const simpleCell = (r, itemId) => r.lines.filter((l) => l.item_id === itemId).length <= 1;
  const cellVal = (r, itemId) => { const ls = r.lines.filter((l) => l.item_id === itemId); return ls.length === 1 ? { qty: ls[0].qty, price: ls[0].price } : { qty: '', price: '' }; };

  const [edits, setEdits] = useState({});   // { [rowId]: { [itemId]: {qty, price} } } draft sel yang sedang diketik
  const [saving, setSaving] = useState({}); // { [rowId]: bool }
  const [rowErr, setRowErr] = useState({}); // { [rowId]: pesan }
  const draftCell = (r, itemId) => ({ ...cellVal(r, itemId), ...(edits[r.id]?.[itemId] || {}) }); // draft menimpa nilai sel saat ini (qty & harga terjaga walau cuma satu yang diubah)
  const setDraftCell = (rId, itemId, patch) => setEdits((e) => ({ ...e, [rId]: { ...e[rId], [itemId]: { ...(e[rId]?.[itemId] ?? {}), ...patch } } }));
  const clearCellDraft = (rId, itemId) => setEdits((e) => { const row = { ...(e[rId] || {}) }; delete row[itemId]; return { ...e, [rId]: row }; });

  const refreshRow = async (id) => { const inv = await get(`/invoices/${id}`); setRows((rs) => rs.map((r) => (r.id === id ? inv : r))); };
  const runRow = async (id, fn) => {
    setSaving((s) => ({ ...s, [id]: true })); setRowErr((e) => ({ ...e, [id]: null }));
    try { await fn(); } catch (err) { setRowErr((e) => ({ ...e, [id]: err.message || String(err) })); }
    finally { setSaving((s) => ({ ...s, [id]: false })); }
  };
  // Susun ulang seluruh baris barang invoice, ganti/ tambah/ buang barang yang diedit; kirim via PUT biasa.
  const putLines = (r, lines, patch = {}) => put(`/invoices/${r.id}`, { date: r.date, party_id: r.party_id, due_date: r.due_date, number: r.number, po_ref: r.po_ref, notes: r.notes, lines, ...patch });
  const buildLines = (r, col, c) => {
    const out = r.lines.filter((l) => l.item_id !== col.id).map((l) => ({ item_id: l.item_id, unit_id: l.unit_id, qty: l.qty, price: l.price, cost_price: l.cost_price, note: l.note }));
    const ex = r.lines.find((l) => l.item_id === col.id);
    if (c.qty !== '' && c.qty != null && Number(c.qty) > 0) // qty 0/kosong = buang barang ini dari invoice
      out.push({ item_id: col.id, unit_id: ex?.unit_id ?? col.default_unit_id, qty: Number(c.qty), price: c.price === '' || c.price == null ? (ex?.price ?? 0) : Number(c.price), cost_price: ex?.cost_price ?? null, note: ex?.note ?? null });
    return out;
  };
  const commitCell = (r, col) => {
    if (!edits[r.id]?.[col.id]) return; // tak ada yang diketik
    const cur = cellVal(r, col.id);
    const d = { ...cur, ...edits[r.id][col.id] }; // gabung: field yang tak diubah tetap dari nilai sel sekarang
    if (Number(d.qty || 0) === Number(cur.qty || 0) && Number(d.price || 0) === Number(cur.price || 0)) { clearCellDraft(r.id, col.id); return; }
    runRow(r.id, async () => { await putLines(r, buildLines(r, col, d)); clearCellDraft(r.id, col.id); await refreshRow(r.id); });
  };
  const commitDate = (r, date) => {
    if (!date || date === r.date) return;
    const lines = r.lines.map((l) => ({ item_id: l.item_id, unit_id: l.unit_id, qty: l.qty, price: l.price, cost_price: l.cost_price, note: l.note }));
    runRow(r.id, async () => { await putLines(r, lines, { date }); await refreshRow(r.id); });
  };
  // Lewati commit saat fokus pindah ke sel yang sama (qty <-> harga) supaya tidak menyimpan dua kali.
  const cellBlur = (r, col, key) => (e) => { if (e.relatedTarget?.getAttribute?.('data-cell') === key) return; commitCell(r, col); };
  const cellKey = (r, col) => (e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } };

  // ===== Checklist persetujuan di daftar (v5.6.0) =====
  const toggleMgr = (r) => runRow(r.id, async () => { await post(`/invoices/${r.id}/${r.wf_mgr ? 'unapprove-manager' : 'approve-manager'}`, {}); await refreshRow(r.id); });
  const toggleCeo = (r) => runRow(r.id, async () => { await post(`/invoices/${r.id}/${r.wf_ceo ? 'unapprove-ceo' : 'approve-ceo'}`, {}); await refreshRow(r.id); });

  // ===== Baris input baru ala Excel =====
  const canInsert = perms[`${F}.insert`];
  const emptyNew = () => ({ date: today(), party: '', cells: {} });
  const [nw, setNw] = useState(emptyNew());
  const [newErr, setNewErr] = useState(null);
  const [newSaving, setNewSaving] = useState(false);
  const partyByName = useMemo(() => new Map((parties.data || []).map((p) => [p.name.trim().toLowerCase(), p.id])), [parties.data]);
  const setNwCell = (itemId, patch) => setNw((x) => ({ ...x, cells: { ...x.cells, [itemId]: { ...(x.cells[itemId] || {}), ...patch } } }));
  const newTotal = useMemo(() => cols.reduce((s, c) => { const v = nw.cells[c.id] || {}; return s + (Number(v.qty) || 0) * (Number(v.price) || 0); }, 0), [nw, cols]);
  const saveNew = () => {
    const party_id = partyByName.get(nw.party.trim().toLowerCase());
    if (!party_id) { setNewErr(`${isSale ? 'Customer' : 'Supplier'} "${nw.party}" tidak ditemukan — pilih dari daftar`); return; }
    const lines = cols.filter((c) => { const v = nw.cells[c.id] || {}; return v.qty !== '' && v.qty != null && Number(v.qty) > 0; })
      .map((c) => { const v = nw.cells[c.id]; return { item_id: c.id, unit_id: c.default_unit_id, qty: Number(v.qty), price: v.price ? Number(v.price) : 0 }; });
    if (!lines.length) { setNewErr('Isi minimal satu barang (jumlah)'); return; }
    setNewSaving(true); setNewErr(null);
    post('/invoices', { kind, date: nw.date, party_id, lines })
      .then(() => { setNw(emptyNew()); return list.reload(); })
      .catch((err) => setNewErr(err.message || String(err)))
      .finally(() => setNewSaving(false));
  };

  const span = 12 + cols.length * 2; // total kolom: 2 ACC + Tgl/No/Nama + (qty,Harga)×barang + Total/TglByr/Dibayar/Sisa/Status/Ket + Lihat

  // Export dengan susunan sama seperti sheet lama: 2 baris header, pasangan (qty, Harga) per barang.
  const exportExcel = () => {
    const head1 = ['Tanggal', isSale ? 'No Inv' : 'No Nota', 'Nama', ...cols.flatMap((c) => [c.name, '']), 'Total', 'Tgl Byr', 'Nominal', 'Sisa', 'Status', 'Keterangan'];
    const head2 = ['', '', '', ...cols.flatMap((c) => [c.unit_name, 'Harga']), '', '', '', '', '', ''];
    const body = rows.map((r) => [
      xlDate(r.date), r.number, r.party_name,
      ...cols.flatMap((c) => {
        const ls = r.lines.filter((l) => l.item_id === c.id);
        if (!ls.length) return ['', ''];
        const prices = [...new Set(ls.map((l) => l.price))];
        return [ls.reduce((a, l) => a + l.qty, 0), prices.length === 1 ? prices[0] : 'campur'];
      }),
      r.total, xlDate(r.last_paid), r.paid || '', r.outstanding || '', STATUS[r.status]?.label || r.status, [r.po_ref, r.notes].filter(Boolean).join(' | '),
    ]);
    const n = 3 + cols.length * 2;
    const merges = [
      ...[0, 1, 2].map((c) => ({ s: { r: 0, c }, e: { r: 1, c } })),
      ...cols.map((_, i) => ({ s: { r: 0, c: 3 + i * 2 }, e: { r: 0, c: 4 + i * 2 } })),
      ...[0, 1, 2, 3, 4, 5].map((k) => ({ s: { r: 0, c: n + k }, e: { r: 1, c: n + k } })),
    ];
    const widths = [10, 8, 26, ...cols.flatMap(() => [8, 10]), 13, 10, 13, 13, 12, 40];
    downloadXlsx(`${isSale ? 'Penjualan' : 'Pembelian'} ${f.from} sd ${f.to}.xlsx`, [{ name: isSale ? 'Penjualan' : 'Pembelian', aoa: [head1, head2, ...body], merges, widths }]);
  };

  // Nota pembelian -> format import ESB "Simple Purchase" (sesuai filter yang sedang tampil).
  const [esbMsg, setEsbMsg] = useState(null);
  const exportEsb = () => exportEsbRun().catch((e) => setEsbMsg('Gagal export ESB: ' + e.message));
  const exportEsbRun = async () => {
    if (isSale) return exportEsbSales();
    const sups = await get('/parties?kind=supplier');
    const term = new Map(sups.map((p) => [p.id, Number(p.term_days)]));
    const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
    const { aoa, count, skipped, adjusted } = esbPurchaseAoa(rows, (inv) => term.get(inv.party_id) ?? days(inv.date, inv.due_date), xlDate);
    const widths = [9, 22, 10, 12, 15, 14, 9, 11, 9, 11, 22, 9, 6, 7, 18, 7, 10, 10, 6, 6, 9, 9, 10, 14, 30];
    if (count) await downloadXlsx(`ESB Simple Purchase ${f.from || 'awal'} sd ${f.to || 'akhir'}.xlsx`, [{ name: 'Sheet1', aoa, widths, dateFormat: 'm/d/yy', plainNumbers: true }]);
    setEsbMsg([
      `${count} nota (${aoa.length - 1} baris barang) di-export ke format ESB.`,
      skipped.length && `Dilewati: ${skipped.join(', ')}.`,
      adjusted.length && `Retur/diskon/penyesuaian TIDAK ikut di file ESB (catat terpisah di ESB): ${adjusted.join(', ')}.`,
    ].filter(Boolean).join(' '));
  };
  // v4.2 Invoice penjualan (GTA) -> ESB "Simple Sales"
  const exportEsbSales = async () => {
    const custs = await get('/parties?kind=customer');
    const term = new Map(custs.map((p) => [p.id, Number(p.term_days)]));
    const { aoa, count, skipped, adjusted } = esbSalesAoa(rows, (inv) => term.get(inv.party_id));
    const widths = [9, 8, 24, 10, 10, 12, 12, 15, 10, 8, 10, 10, 8, 6, 6, 16, 9, 6, 9, 9, 7, 11, 5, 8, 8, 10, 10, 60, 10];
    if (count) await downloadXlsx(`ESB Simple Sales ${f.from || 'awal'} sd ${f.to || 'akhir'}.xlsx`, [{ name: ESB_SALES_SHEET, aoa, widths, plainNumbers: true }]);
    setEsbMsg([
      `${count} invoice (${aoa.length - 2} baris barang) di-export ke format ESB Simple Sales.`,
      skipped.length && `Dilewati: ${skipped.join(', ')}.`,
      adjusted.length && `Retur/diskon/penyesuaian customer biasa TIDAK ikut di file ESB (catat terpisah di ESB): ${adjusted.join(', ')}.`,
    ].filter(Boolean).join(' '));
  };

  return (
    <div>
      <PageTitle right={<>
        <button className="btn-ghost" onClick={exportExcel} disabled={!rows.length}>⬇ Excel</button>
        {!isSale && company?.id !== 1 && perms['pembelian.insert'] && perms['penjualan.insert'] && <button className="btn-ghost" onClick={() => setPullOpen(true)} title="Salin penjualan APG ke customer bertanda Pembelian GTA menjadi nota pembelian dari APG / Farm">⇩ Tarik dari APG</button>}
        {(!isSale || (company && company.id !== 1)) && <button className="btn-ghost" onClick={exportEsb} disabled={!rows.length} title={isSale ? 'Invoice penjualan sesuai filter -> file import ESB Simple Sales' : 'Nota pembelian sesuai filter -> file import ESB Simple Purchase'}>⬇ Export ESB</button>}
        {perms[isSale ? 'penjualan.insert' : 'pembelian.insert'] && <Link className="btn-primary" to={isSale ? '/penjualan/baru' : '/pembelian/baru'}>+ {isSale ? 'Invoice Penjualan' : 'Nota Pembelian'}</Link>}
      </>}>
        {isSale ? 'Penjualan' : 'Pembelian'}
      </PageTitle>
      {pullOpen && <ApgPull onClose={() => setPullOpen(false)} onDone={() => list.reload()} />}
      {esbMsg && <div className={`mb-3 flex items-start justify-between gap-2 rounded border p-2 text-sm ${/TIDAK|Dilewati|Gagal/.test(esbMsg) ? 'border-amber-300 bg-amber-50' : 'border-emerald-300 bg-emerald-50'}`}><span>{esbMsg}</span><button className='text-slate-500' onClick={() => setEsbMsg(null)} title='Tutup'>✕</button></div>}
      <div className="card mb-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
        <label><span className="lbl">Dari</span><input type="date" className="inp" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
        <label><span className="lbl">Sampai</span><input type="date" className="inp" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
        <label><span className="lbl">Status</span>
          <select className="inp" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
            <option value="">Semua</option>
            <option value="open">Belum lunas (semua)</option>
            <option value="belum">Belum bayar</option>
            <option value="sebagian">Sebagian</option>
            <option value="lunas">Lunas</option>
            <option value="lebih_bayar">Lebih bayar</option>
            <option value="selisih">⚠ Ada selisih / No Inv dobel / harga kosong</option>
          </select>
        </label>
        <label className="col-span-2"><span className="lbl">Cari (no, nama, PO, catatan)</span><input className="inp" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} /></label>
      </div>
      <ErrorBox error={list.error || items.error || parties.error} />
      <datalist id={`party-${kind}`}>{(parties.data || []).map((p) => <option key={p.id} value={p.name} />)}</datalist>
      {/* Lembar kerja memakai lebar penuh jendela (keluar dari batas tengah max-w halaman) supaya lebih banyak kolom barang muat tanpa geser. */}
      <div className="mx-[calc(50%-50vw)] w-screen px-3 sm:px-6">
      <div className="overflow-x-auto rounded border border-slate-300 bg-white">
        <table className="sheet w-full border-collapse">
          <thead className="sticky top-0">
            <tr>
              <th rowSpan={2} title="Disetujui Manager">ACC<br />Mgr</th><th rowSpan={2} title="Divalidasi &amp; dikunci CEO">ACC<br />CEO</th>
              <th rowSpan={2}>Tanggal</th><th rowSpan={2}>No {isSale ? 'Inv' : 'Nota'}</th><th rowSpan={2}>{isSale ? 'Customer' : 'Supplier'}</th>
              {cols.map((c) => <th key={c.id} colSpan={2}>{c.name}</th>)}
              <th rowSpan={2}>Total</th><th rowSpan={2}>Tgl Byr</th><th rowSpan={2}>Dibayar</th><th rowSpan={2}>Sisa</th><th rowSpan={2}>Status</th><th rowSpan={2}>Keterangan</th><th rowSpan={2}>Lihat</th>
            </tr>
            <tr>{cols.flatMap((c) => [<th key={c.id + 'q'}>{c.unit_name}</th>, <th key={c.id + 'h'}>Harga</th>])}</tr>
          </thead>
          <tbody>
            {canInsert && (
              <tr className="bg-emerald-50">
                <td /><td />
                <td className="p-0"><input type="date" className="inp h-8" value={nw.date} onChange={(e) => setNw({ ...nw, date: e.target.value })} title="Tanggal invoice baru" /></td>
                <td className="text-center text-[11px] text-slate-400">(otomatis)</td>
                <td className="p-0"><input list={`party-${kind}`} className="inp h-8" placeholder={`+ ${isSale ? 'Customer' : 'Supplier'}…`} value={nw.party} onChange={(e) => setNw({ ...nw, party: e.target.value })} /></td>
                {cols.flatMap((c) => { const v = nw.cells[c.id] || {}; return [
                  <td key={c.id + 'q'} className="p-0"><NumInput value={v.qty ?? ''} onChange={(x) => setNwCell(c.id, { qty: x })} className="h-8 w-full min-w-[52px]" placeholder={c.unit_name} /></td>,
                  <td key={c.id + 'h'} className="p-0"><NumInput value={v.price ?? ''} onChange={(x) => setNwCell(c.id, { price: x })} className="h-8 w-full min-w-[72px]" placeholder="Harga" /></td>,
                ]; })}
                <td className="text-right font-semibold text-emerald-700">{newTotal ? rp(newTotal) : ''}</td>
                <td colSpan={4} className="px-2 text-[11px]">{newErr ? <span className="text-red-600">{newErr}</span> : <span className="text-slate-400">Isi lalu Simpan →</span>}</td>
                <td className="text-center"><button className="btn-primary px-2 py-0.5 text-xs" disabled={newSaving} onClick={saveNew} title="Simpan invoice baru">{newSaving ? '…' : '✓'}</button></td>
              </tr>
            )}
            {list.loading && !rows.length && <tr><td colSpan={span} className="p-3 text-center text-slate-500">Memuat…</td></tr>}
            {!list.loading && !rows.length && !canInsert && <tr><td colSpan={span} className="p-3 text-center text-slate-500">Tidak ada data pada filter ini</td></tr>}
            {rows.map((r) => {
              const warn = r.diffOpen || r.dupOpen || r.zeroPriceLines > 0;
              const mutable = rowMutable(r);
              return (
                <tr key={r.id} className={`hover:bg-sky-50/40 ${ROW_BG[r.status]}`}>
                  <td className="text-center"><input type="checkbox" checked={!!r.wf_mgr} disabled={!perms[`${F}.approve`] || r.wf_locked || saving[r.id]} onChange={() => toggleMgr(r)} title={r.wf_mgr ? `ACC Manager: ${r.wf_mgr.name} · ${tgl(r.wf_mgr.at)}` : (perms[`${F}.approve`] ? 'Centang untuk setujui (Manager)' : 'Belum di-ACC Manager')} /></td>
                  <td className="text-center"><input type="checkbox" checked={!!r.wf_ceo} disabled={!perms[`${F}.release`] || !r.wf_mgr || saving[r.id]} onChange={() => toggleCeo(r)} title={r.wf_ceo ? `Validasi CEO: ${r.wf_ceo.name} · ${tgl(r.wf_ceo.at)}` : (r.wf_mgr ? (perms[`${F}.release`] ? 'Centang untuk validasi & kunci (CEO)' : 'Belum divalidasi CEO') : 'Harus di-ACC Manager dulu')} /></td>
                  <td className="p-0">{mutable ? <input key={`d-${r.date}`} type="date" className="inp h-8" defaultValue={r.date} onBlur={(e) => commitDate(r, e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} /> : tgl(r.date)}</td>
                  <td className="font-medium">{r.number}{isSale && r.gta_purchase ? <span className="ml-1 rounded bg-teal-100 px-1 text-[10px] font-semibold text-teal-800" title="Customer bertanda Pembelian GTA: invoice ini = pembelian PT GTA dari APG">GTA</span> : null}{r.source_invoice_id ? <span className="ml-1 rounded bg-teal-100 px-1 text-[10px] font-semibold text-teal-800" title="Disalin dari invoice penjualan APG (Tarik dari APG)">dari APG</span> : null}{isSale && r.hh_branch ? <span className="ml-1 rounded bg-orange-100 px-1 text-[10px] font-semibold text-orange-800" title="Cabang Hari-Hari">HH</span> : null}{r.dupCount > 1 && <span className={`ml-1 rounded px-1 text-[10px] font-semibold ${r.dupOpen ? 'bg-amber-200 text-amber-900' : 'bg-slate-200 text-slate-600'}`} title={r.dupOpen ? `No Inv dipakai ${r.dupCount} invoice - belum diberi catatan` : `No Inv dipakai ${r.dupCount} invoice: ${r.dup_note}`}>dobel</span>}</td>
                  <td>{r.party_name}</td>
                  {cols.flatMap((c) => {
                    const editable = mutable && simpleCell(r, c.id);
                    if (!editable) { const [q, h, zero] = cell(r, c.id, c.unit_name); return [<td key={c.id + 'q'} className="text-right">{q}</td>, <td key={c.id + 'h'} className={`text-right ${zero ? 'bg-red-100 font-semibold text-red-700' : ''}`}>{zero ? 'kosong' : h}</td>]; }
                    const d = draftCell(r, c.id); const key = `${r.id}:${c.id}`;
                    return [
                      <td key={c.id + 'q'} className="p-0" onBlur={cellBlur(r, c, key)}><NumInput data-cell={key} value={d.qty} onChange={(x) => setDraftCell(r.id, c.id, { qty: x })} onKeyDown={cellKey(r, c)} className="h-8 w-full min-w-[52px]" /></td>,
                      <td key={c.id + 'h'} className="p-0" onBlur={cellBlur(r, c, key)}><NumInput data-cell={key} value={d.price} onChange={(x) => setDraftCell(r.id, c.id, { price: x })} onKeyDown={cellKey(r, c)} className="h-8 w-full min-w-[72px]" /></td>,
                    ];
                  })}
                  <td className="text-right font-semibold text-emerald-700">{rp(r.total)}</td>
                  <td>{tgl(r.last_paid)}</td>
                  <td className="text-right">{rp(r.paid || '')}</td>
                  <td className={`text-right ${r.outstanding ? 'font-semibold' : ''}`}>{rp(r.outstanding || '')}</td>
                  <td><StatusBadge status={r.status} />{warn && <span title={r.diffOpen ? `Selisih total sheet ${rp(r.importDiff)} belum dijustifikasi` : r.dupOpen ? 'No Inv dobel belum diberi catatan' : 'Ada harga kosong'} className="ml-1 text-red-600">⚠</span>}</td>
                  <td className="max-w-[280px] truncate" title={[r.po_ref, r.notes].filter(Boolean).join(' | ')}>{[r.po_ref, r.notes].filter(Boolean).join(' | ')}</td>
                  <td className="whitespace-nowrap text-center">{saving[r.id] ? <span title="Menyimpan…">…</span> : rowErr[r.id] ? <span className="text-red-600" title={rowErr[r.id]}>⚠</span> : null} <Link to={`/invoice/${r.id}`} title="Lihat detail / cetak" className="text-sky-600 hover:underline">👁</Link></td>
                </tr>
              );
            })}
          </tbody>
          {rows.length > 0 && (
            <tfoot>
              <tr className="bg-slate-100 font-semibold">
                <td colSpan={5}>{rows.length} {isSale ? 'invoice' : 'nota'}</td>
                {cols.flatMap((c) => {
                  const ls = rows.flatMap((r) => r.lines.filter((l) => l.item_id === c.id));
                  const units = [...new Set(ls.map((l) => l.unit_name))];
                  return [<td key={c.id + 'q'} className="text-right">{ls.length ? (units.length === 1 ? qty(ls.reduce((s, l) => s + l.qty, 0)) : 'campur') : ''}</td>, <td key={c.id + 'h'} />];
                })}
                <td className="text-right text-emerald-700">{rp(sum('total'))}</td><td /><td className="text-right">{rp(sum('paid'))}</td><td className="text-right">{rp(sum('outstanding'))}</td><td colSpan={3} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      </div>
      <p className="mt-2 text-xs text-slate-500">Isi langsung di sel (Tanggal, jumlah &amp; Harga) seperti Excel — tersimpan saat pindah sel / Enter; ketik <b>0</b> pada jumlah untuk membuang barang dari invoice. Baris paling atas = buat invoice baru. 👁 = buka detail / cetak / pembayaran / retur. Centang <b>ACC Mgr</b> / <b>ACC CEO</b> untuk menyetujui (hanya yang berwenang; CEO setelah Manager). Sel "campur" (beberapa harga/satuan) &amp; dokumen terkunci/ter-ACC hanya bisa diubah lewat 👁 detail. Warna baris: hijau = lunas, kuning = sebagian, ungu = lebih bayar. ⚠ = selisih / No Inv dobel / harga kosong.</p>
    </div>
  );
}
