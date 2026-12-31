// Tampilan format sheet: Tanggal | No Inv | Nama | (Qty, Harga) per barang | Total | Tgl Byr | Dibayar | Sisa | Status | Keterangan
import React, { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { del, get, post, put, qs } from '../api';
import { ErrorBox, NumInput, PageTitle, RefreshButton, StatusBadge, useAuth, useAutoReload, useLoad } from '../components/ui';
import { firstOfMonth, qty, rp, tgl, today } from '../format';
import { downloadXlsx } from '../lib/excel';
import { invoiceSheetSpec } from '../lib/sheetExport';
import { esbSalesFile, esbPurchaseFile, esbSalesOpt } from '../lib/esbExport';
import { useConfirm } from '../lib/confirm';
import ApgPull from '../components/ApgPull';

const ROW_BG = { lunas: 'bg-green-50', sebagian: 'bg-amber-50', belum: '', lebih_bayar: 'bg-purple-50' };

export default function InvoicesPage({ kind }) {
  const { perms, company } = useAuth();
  const confirm = useConfirm();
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
  const [sel, setSel] = useState(() => new Set()); // id baris tercentang untuk hapus massal
  const [delMsg, setDelMsg] = useState(null);
  // v5.12: sort & filter per-kolom di header (client-side, pada data yang sudah dimuat; bisa digabung "multiple").
  const [sort, setSort] = useState({ key: '', dir: '' });
  const [hf, setHf] = useState({ number: '', party: '', status: '', mgr: '', ceo: '' });
  const [showFilters, setShowFilters] = useState(false);
  useEffect(() => { setRows(list.data || []); setSel(new Set()); }, [list.data]);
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
  // Terapkan filter per-kolom (AND) lalu sort — client-side pada baris yang dimuat. Objek baris sama (inline edit tetap jalan).
  const viewRows = useMemo(() => {
    const inc = (hay, needle) => String(hay ?? '').toLowerCase().includes(needle.toLowerCase());
    let out = rows.filter((r) =>
      (!hf.number || inc(r.number, hf.number))
      && (!hf.party || inc(r.party_name, hf.party))
      && (!hf.status || r.status === hf.status)
      && (!hf.mgr || (hf.mgr === 'yes' ? !!r.wf_mgr : !r.wf_mgr))
      && (!hf.ceo || (hf.ceo === 'yes' ? !!r.wf_ceo : !r.wf_ceo)));
    const { key, dir } = sort;
    const val = { date: (r) => r.date, number: (r) => r.number, party_name: (r) => r.party_name, status: (r) => r.status,
      total: (r) => Number(r.total) || 0, paid: (r) => Number(r.paid) || 0, outstanding: (r) => Number(r.outstanding) || 0,
      mgr: (r) => (r.wf_mgr ? 1 : 0), ceo: (r) => (r.wf_ceo ? 1 : 0) }[key];
    if (val && dir) {
      const sign = dir === 'desc' ? -1 : 1;
      out = [...out].sort((a, b) => {
        const x = val(a), y = val(b);
        return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'id', { numeric: true })) * sign;
      });
    }
    return out;
  }, [rows, hf, sort]);
  const hfActive = hf.number || hf.party || hf.status || hf.mgr || hf.ceo;
  const resetHf = () => setHf({ number: '', party: '', status: '', mgr: '', ceo: '' });
  const toggleSort = (key) => setSort((s) => (s.key !== key ? { key, dir: 'asc' } : s.dir === 'asc' ? { key, dir: 'desc' } : { key: '', dir: '' }));
  const sortIcon = (key) => (sort.key === key && sort.dir ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : '');
  const sum = (k) => viewRows.reduce((s, r) => s + r[k], 0);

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

  // ===== Hapus (cermin gerbang assertCanMutate + "sudah dibayar" di backend) =====
  const noun = isSale ? 'invoice' : 'nota';
  const rowDeletable = (r) => Number(r.paid || 0) === 0 && (r.wf_locked ? perms[`${F}.release`] : r.wf_status === 'manager' ? (perms[`${F}.approve`] || perms[`${F}.release`]) : perms[`${F}.delete`]);
  const delReason = (r) => {
    if (Number(r.paid || 0) !== 0) return 'Sudah ada pembayaran — hapus/ubah alokasi pembayarannya dulu';
    if (r.wf_locked) return perms[`${F}.release`] ? null : 'Terkunci CEO — hanya CEO yang bisa menghapus';
    if (r.wf_status === 'manager') return (perms[`${F}.approve`] || perms[`${F}.release`]) ? null : 'Sudah di-ACC Manager — batalkan persetujuan dulu';
    return perms[`${F}.delete`] ? null : 'Tidak punya izin menghapus';
  };
  const canDeleteFeat = !!perms[`${F}.delete`] || !!perms[`${F}.approve`] || !!perms[`${F}.release`];
  const selectableIds = useMemo(() => viewRows.filter(rowDeletable).map((r) => r.id), [viewRows, perms]); // eslint-disable-line react-hooks/exhaustive-deps
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => sel.has(id));
  const selCount = useMemo(() => viewRows.filter((r) => sel.has(r.id)).length, [viewRows, sel]); // tercentang & terlihat (setelah filter)
  const toggleSel = (id) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const toggleAll = () => setSel(() => (allSelected ? new Set() : new Set(selectableIds)));
  const delRow = async (r) => {
    if (!(await confirm(`Hapus ${noun} ${r.number} — ${r.party_name}? Permanen, tidak bisa dibatalkan.`, { danger: true, confirmLabel: 'Hapus' }))) return;
    await runRow(r.id, async () => {
      await del(`/invoices/${r.id}`);
      setRows((rs) => rs.filter((x) => x.id !== r.id));
      setSel((s) => { const n = new Set(s); n.delete(r.id); return n; });
    });
  };
  const bulkDelete = async () => {
    const ids = viewRows.filter((r) => sel.has(r.id) && rowDeletable(r)).map((r) => r.id);
    if (!ids.length) return;
    if (!(await confirm(`Hapus ${ids.length} ${noun} terpilih? Permanen, tidak bisa dibatalkan.`, { danger: true, confirmLabel: `Hapus ${ids.length}` }))) return;
    setDelMsg(null);
    let ok = 0; const fail = [];
    for (const id of ids) {
      try { await del(`/invoices/${id}`); ok++; }
      catch (e) { const r = rows.find((x) => x.id === id); fail.push(`${r?.number || id}: ${e.message || e}`); }
    }
    setSel(new Set());
    await list.reload();
    setDelMsg(`${ok} ${noun} dihapus${fail.length ? ` · ${fail.length} gagal: ${fail.join('; ')}` : ''}.`);
  };

  // ===== Baris input baru ala Excel =====
  const canInsert = perms[`${F}.insert`];
  const emptyNew = () => ({ date: today(), party: '', cells: {} });
  const [nw, setNw] = useState(emptyNew());
  const [newErr, setNewErr] = useState(null);
  const [newSaving, setNewSaving] = useState(false);
  const partyByName = useMemo(() => new Map((parties.data || []).map((p) => [p.name.trim().toLowerCase(), p.id])), [parties.data]);
  // Auto-refresh ditahan saat user sedang bekerja di daftar: ada draft edit sel, baris tercentang,
  // sedang menyimpan, atau sedang mengetik baris baru — supaya ketikan/pilihan tak tertimpa muat ulang.
  const editingRows = Object.values(edits).some((row) => row && Object.keys(row).length > 0);
  const savingRows = Object.values(saving).some(Boolean);
  const typingNew = !!nw.party || Object.keys(nw.cells).length > 0;
  const busyEditing = editingRows || savingRows || newSaving || typingNew || sel.size > 0;
  useAutoReload(list.reload, busyEditing);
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

  const span = 13 + cols.length * 2; // total kolom: pilih + 2 ACC + Tgl/No/Nama + (qty,Harga)×barang + Total/TglByr/Dibayar/Sisa/Status/Ket + Aksi

  // Export daftar (filter yang tampil) -> Excel format sheet lama (util bersama dengan halaman Import).
  const exportExcel = () => downloadXlsx(`${isSale ? 'Penjualan' : 'Pembelian'} ${f.from} sd ${f.to}.xlsx`, [invoiceSheetSpec(viewRows, cols, isSale, isSale ? 'Penjualan' : 'Pembelian')]);

  // Daftar invoice -> file import ESB (Simple Sales / Purchase) memakai logika "sama persis app template" (esbTemplate.mjs).
  const [esbMsg, setEsbMsg] = useState(null);
  const exportEsb = () => exportEsbRun().catch((e) => setEsbMsg('Gagal export ESB: ' + e.message));
  const exportEsbRun = async () => {
    const plist = await get('/parties?kind=' + (isSale ? 'customer' : 'supplier'));
    const termMap = new Map(plist.map((p) => [p.id, Number(p.term_days)]));
    const { sheet, count, skipped, adjusted } = isSale
      ? esbSalesFile(viewRows, termMap, esbSalesOpt(await get('/settings').catch(() => null)))
      : esbPurchaseFile(viewRows, termMap);
    if (count) await downloadXlsx(`ESB Simple ${isSale ? 'Sales' : 'Purchase'} ${f.from || 'awal'} sd ${f.to || 'akhir'}.xlsx`, [sheet]);
    setEsbMsg([
      `${count} ${isSale ? 'invoice' : 'nota'} (${sheet.aoa.length - (isSale ? 2 : 1)} baris barang) di-export ke format ESB Simple ${isSale ? 'Sales' : 'Purchase'}.`,
      skipped.length && `Dilewati: ${skipped.join(', ')}.`,
      adjusted.length && `Retur/diskon/penyesuaian ${isSale ? 'customer biasa ' : ''}TIDAK ikut di file ESB (catat terpisah di ESB): ${adjusted.join(', ')}.`,
    ].filter(Boolean).join(' '));
  };

  return (
    <div>
      <PageTitle right={<>
        <RefreshButton loading={list.loading} onClick={list.reload} />
        <button className={hfActive ? 'btn-primary' : 'btn-ghost'} onClick={() => setShowFilters((v) => !v)} title="Sort & filter per-kolom di header (bisa gabung beberapa)">🔎 Filter{hfActive ? ' •' : ''}</button>
        <button className="btn-ghost" onClick={exportExcel} disabled={!rows.length}>⬇ Excel</button>
        {!isSale && company?.id !== 1 && perms['pembelian.insert'] && perms['penjualan.insert'] && <button className="btn-ghost" onClick={() => setPullOpen(true)} title="Salin penjualan APG ke customer bertanda Pembelian GTA menjadi nota pembelian dari APG / Farm">⇩ Tarik dari APG</button>}
        {(!isSale || (company && company.id !== 1)) && <button className="btn-ghost" onClick={exportEsb} disabled={!rows.length} title={isSale ? 'Invoice penjualan sesuai filter -> file import ESB Simple Sales' : 'Nota pembelian sesuai filter -> file import ESB Simple Purchase'}>⬇ Export ESB</button>}
        {perms[isSale ? 'penjualan.insert' : 'pembelian.insert'] && <Link className="btn-primary" to={isSale ? '/penjualan/baru' : '/pembelian/baru'}>+ {isSale ? 'Invoice Penjualan' : 'Nota Pembelian'}</Link>}
      </>}>
        {isSale ? 'Penjualan' : 'Pembelian'}
      </PageTitle>
      {pullOpen && <ApgPull onClose={() => setPullOpen(false)} onDone={() => list.reload()} />}
      {esbMsg && <div className={`mb-3 flex items-start justify-between gap-2 rounded border p-2 text-sm ${/TIDAK|Dilewati|Gagal/.test(esbMsg) ? 'border-amber-300 bg-amber-50' : 'border-emerald-300 bg-emerald-50'}`}><span>{esbMsg}</span><button className='text-slate-500' onClick={() => setEsbMsg(null)} title='Tutup'>✕</button></div>}
      {delMsg && <div className={`mb-3 flex items-start justify-between gap-2 rounded border p-2 text-sm ${/gagal/.test(delMsg) ? 'border-amber-300 bg-amber-50' : 'border-emerald-300 bg-emerald-50'}`}><span>{delMsg}</span><button className='text-slate-500' onClick={() => setDelMsg(null)} title='Tutup'>✕</button></div>}
      {canDeleteFeat && selCount > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded border border-red-200 bg-red-50 px-3 py-2 text-sm">
          <span><b>{selCount}</b> {noun} dipilih.</span>
          <button className="rounded bg-red-600 px-3 py-1 font-semibold text-white hover:bg-red-700" onClick={bulkDelete}>🗑 Hapus terpilih ({selCount})</button>
          <button className="text-slate-600 hover:underline" onClick={() => setSel(new Set())}>Batal pilih</button>
        </div>
      )}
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
              <th rowSpan={2} className="text-center" title="Pilih untuk hapus massal">{canDeleteFeat ? <input type="checkbox" checked={allSelected} disabled={!selectableIds.length} onChange={toggleAll} title="Pilih semua yang boleh dihapus" /> : null}</th>
              <th rowSpan={2} className="cursor-pointer select-none hover:bg-slate-200" onClick={() => toggleSort('mgr')} title="Disetujui Manager — klik untuk urutkan">ACC<br />Mgr{sortIcon('mgr')}</th>
              <th rowSpan={2} className="cursor-pointer select-none hover:bg-slate-200" onClick={() => toggleSort('ceo')} title="Divalidasi &amp; dikunci CEO — klik untuk urutkan">ACC<br />CEO{sortIcon('ceo')}</th>
              <th rowSpan={2} className="cursor-pointer select-none hover:bg-slate-200" onClick={() => toggleSort('date')} title="Klik untuk urutkan">Tanggal{sortIcon('date')}</th>
              <th rowSpan={2} className="cursor-pointer select-none hover:bg-slate-200" onClick={() => toggleSort('number')} title="Klik untuk urutkan">No {isSale ? 'Inv' : 'Nota'}{sortIcon('number')}</th>
              <th rowSpan={2} className="cursor-pointer select-none hover:bg-slate-200" onClick={() => toggleSort('party_name')} title="Klik untuk urutkan">{isSale ? 'Customer' : 'Supplier'}{sortIcon('party_name')}</th>
              {cols.map((c) => <th key={c.id} colSpan={2}>{c.name}</th>)}
              <th rowSpan={2} className="cursor-pointer select-none hover:bg-slate-200" onClick={() => toggleSort('total')} title="Klik untuk urutkan">Total{sortIcon('total')}</th>
              <th rowSpan={2}>Tgl Byr</th>
              <th rowSpan={2} className="cursor-pointer select-none hover:bg-slate-200" onClick={() => toggleSort('paid')} title="Klik untuk urutkan">Dibayar{sortIcon('paid')}</th>
              <th rowSpan={2} className="cursor-pointer select-none hover:bg-slate-200" onClick={() => toggleSort('outstanding')} title="Klik untuk urutkan">Sisa{sortIcon('outstanding')}</th>
              <th rowSpan={2} className="cursor-pointer select-none hover:bg-slate-200" onClick={() => toggleSort('status')} title="Klik untuk urutkan">Status{sortIcon('status')}</th>
              <th rowSpan={2}>Keterangan</th><th rowSpan={2}>Aksi</th>
            </tr>
            <tr>{cols.flatMap((c) => [<th key={c.id + 'q'}>{c.unit_name}</th>, <th key={c.id + 'h'}>Harga</th>])}</tr>
          </thead>
          <tbody>
            {showFilters && (
              <tr className="bg-amber-50/70 align-top">
                <td className="text-center"><button type="button" onClick={resetHf} title="Hapus semua filter kolom" className="text-slate-500 hover:text-red-600">✕</button></td>
                <td className="p-0.5"><select className="inp h-7 px-0.5 text-xs" value={hf.mgr} onChange={(e) => setHf({ ...hf, mgr: e.target.value })} title="Filter ACC Manager"><option value="">–</option><option value="yes">✓ sudah</option><option value="no">belum</option></select></td>
                <td className="p-0.5"><select className="inp h-7 px-0.5 text-xs" value={hf.ceo} onChange={(e) => setHf({ ...hf, ceo: e.target.value })} title="Filter ACC CEO"><option value="">–</option><option value="yes">✓ sudah</option><option value="no">belum</option></select></td>
                <td className="text-center text-[11px] text-slate-400" title="Rentang tanggal diatur di filter atas">(atas)</td>
                <td className="p-0.5"><input className="inp h-7 w-full min-w-[56px] text-xs" value={hf.number} onChange={(e) => setHf({ ...hf, number: e.target.value })} placeholder="No…" /></td>
                <td className="p-0.5"><input className="inp h-7 w-full min-w-[80px] text-xs" value={hf.party} onChange={(e) => setHf({ ...hf, party: e.target.value })} placeholder={isSale ? 'Customer…' : 'Supplier…'} /></td>
                {cols.flatMap((c) => [<td key={c.id + 'q'} />, <td key={c.id + 'h'} />])}
                <td /><td /><td /><td />
                <td className="p-0.5"><select className="inp h-7 px-0.5 text-xs" value={hf.status} onChange={(e) => setHf({ ...hf, status: e.target.value })} title="Filter status"><option value="">–</option><option value="belum">Belum bayar</option><option value="sebagian">Sebagian</option><option value="lunas">Lunas</option><option value="lebih_bayar">Lebih bayar</option></select></td>
                <td /><td />
              </tr>
            )}
            {canInsert && (
              <tr className="bg-emerald-50">
                <td /><td /><td />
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
            {!list.loading && rows.length > 0 && !viewRows.length && <tr><td colSpan={span} className="p-3 text-center text-slate-500">Tidak ada baris yang cocok dengan filter kolom. <button className="text-sky-600 underline" onClick={resetHf}>Hapus filter</button></td></tr>}
            {viewRows.map((r) => {
              const warn = r.diffOpen || r.dupOpen || r.zeroPriceLines > 0;
              const mutable = rowMutable(r);
              return (
                <tr key={r.id} className={`hover:bg-sky-50/40 ${sel.has(r.id) ? 'bg-red-50' : ROW_BG[r.status]}`}>
                  <td className="text-center">{rowDeletable(r)
                    ? <input type="checkbox" checked={sel.has(r.id)} disabled={saving[r.id]} onChange={() => toggleSel(r.id)} title="Pilih untuk hapus massal" />
                    : <input type="checkbox" disabled title={delReason(r) || 'Tidak bisa dihapus'} />}</td>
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
                  <td className="whitespace-nowrap text-center">
                    {saving[r.id] ? <span title="Menyimpan…">…</span> : rowErr[r.id] ? <span className="text-red-600" title={rowErr[r.id]}>⚠</span> : null}
                    <Link to={`/invoice/${r.id}`} title="Lihat detail / pembayaran / retur" className="text-sky-600 hover:underline">👁</Link>
                    {rowMutable(r) && <Link to={`/invoice/${r.id}/edit`} title="Edit di form lengkap" className="ml-1.5 text-sky-600 hover:underline">✏️</Link>}
                    <Link to={`/invoice/${r.id}/cetak`} title="Cetak / simpan PDF" className="ml-1.5 text-sky-600 hover:underline">🖨️</Link>
                    {rowDeletable(r)
                      ? <button type="button" onClick={() => delRow(r)} disabled={saving[r.id]} title={`Hapus ${noun} ini`} className="ml-1.5 text-red-600 hover:underline">🗑</button>
                      : <span className="ml-1.5 cursor-not-allowed opacity-30" title={delReason(r) || 'Tidak bisa dihapus'}>🗑</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
          {viewRows.length > 0 && (
            <tfoot>
              <tr className="bg-slate-100 font-semibold">
                <td colSpan={6}>{viewRows.length}{hfActive ? ` / ${rows.length}` : ''} {isSale ? 'invoice' : 'nota'}</td>
                {cols.flatMap((c) => {
                  const ls = viewRows.flatMap((r) => r.lines.filter((l) => l.item_id === c.id));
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
      <p className="mt-2 text-xs text-slate-500">Isi langsung di sel (Tanggal, jumlah &amp; Harga) seperti Excel — tersimpan saat pindah sel / Enter; ketik <b>0</b> pada jumlah untuk membuang barang dari invoice. Baris paling atas = buat invoice baru. Kolom <b>Aksi</b>: 👁 buka detail / pembayaran / retur, ✏️ edit di form lengkap, 🖨️ cetak / simpan PDF, 🗑 hapus (hanya kalau belum dibayar &amp; belum terkunci). Centang kolom paling kiri untuk pilih beberapa lalu <b>Hapus terpilih</b>. Centang <b>ACC Mgr</b> / <b>ACC CEO</b> untuk menyetujui (hanya yang berwenang; CEO setelah Manager). Sel "campur" (beberapa harga/satuan) &amp; dokumen terkunci/ter-ACC hanya bisa diubah lewat 👁 detail. Warna baris: hijau = lunas, kuning = sebagian, ungu = lebih bayar. ⚠ = selisih / No Inv dobel / harga kosong. <b>Klik judul kolom</b> (Tanggal, No, Nama, Total, Dibayar, Sisa, Status, ACC) untuk mengurutkan (klik lagi untuk balik/mati). Tombol <b>🔎 Filter</b> membuka filter per-kolom yang bisa digabung sekaligus (No, Nama, Status, ACC Mgr/CEO); Excel/ESB &amp; total mengikuti hasil filter.</p>
    </div>
  );
}
