// Import sheet penjualan lama (format sama dengan sheet: 2 baris header, kolom Qty/Harga per barang).
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { get, post, qs } from '../api';
import { ErrorBox, PageTitle, useAction, useAuth } from '../components/ui';
import { useConfirm } from '../lib/confirm';
import { METHOD, rp, tgl } from '../format';
import { downloadXlsx } from '../lib/excel';
import { invoiceSheetSpec, colsFromRows } from '../lib/sheetExport';
import { esbSalesFile, esbPurchaseFile, esbSalesOpt } from '../lib/esbExport';

export default function ImportPage() {
  const [wb, setWb] = useState(null); // {name, sheets: {nama: rows}}
  const [sheet, setSheet] = useState('');
  const [paste, setPaste] = useState('');
  const [fmt, setFmt] = useState('id');
  const [plan, setPlan] = useState(null);
  const [ignoreErrors, setIgnoreErrors] = useState(false);
  const [result, setResult] = useState(null);
  const [hhNames, setHhNames] = useState(null); // v4.2 sheet GTA: customer BARU yang dicentang sebagai cabang Hari-Hari
  const a = useAction();
  const confirm = useConfirm();
  const { company, perms } = useAuth();

  // ===== Export data (Excel & ESB) — semua penjualan/pembelian perusahaan aktif (kosongkan tanggal = semua) =====
  const ex = useAction();
  const [exp, setExp] = useState({ from: '', to: '' });
  const [expMsg, setExpMsg] = useState(null);
  const canS = !!perms['penjualan.view'];
  const canP = !!perms['pembelian.view'];
  const fetchInv = (kind) => get('/invoices' + qs({ kind, from: exp.from, to: exp.to }));
  const esbText = (noun, kind, count, lines, skipped, adjusted) => [
    `${count} ${noun} (${lines} baris barang) → ESB Simple ${kind}.`,
    skipped.length && `Dilewati: ${skipped.join(', ')}.`,
    adjusted.length && `Retur/diskon/penyesuaian TIDAK ikut file ESB: ${adjusted.join(', ')}.`,
  ].filter(Boolean).join(' ');
  const exportExcelAll = () => ex.run(async () => {
    setExpMsg(null);
    const [sales, purchases, items] = await Promise.all([
      canS ? fetchInv('sale') : Promise.resolve([]), canP ? fetchInv('purchase') : Promise.resolve([]), get('/items'),
    ]);
    const sheets = [];
    if (sales.length) sheets.push(invoiceSheetSpec(sales, colsFromRows(sales, items), true, 'Penjualan'));
    if (purchases.length) sheets.push(invoiceSheetSpec(purchases, colsFromRows(purchases, items), false, 'Pembelian'));
    if (!sheets.length) { setExpMsg('Tidak ada data pada rentang ini.'); return; }
    await downloadXlsx(`Data ${company?.display_name || company?.code || ''} ${exp.from || 'awal'} sd ${exp.to || 'akhir'}.xlsx`.replace(/\s+/g, ' ').trim(), sheets);
    setExpMsg(`Excel terunduh: ${sales.length} penjualan + ${purchases.length} pembelian.`);
  });
  const exportEsbSalesAll = () => ex.run(async () => {
    setExpMsg(null);
    const [sales, custs, settings] = await Promise.all([fetchInv('sale'), get('/parties?kind=customer'), get('/settings').catch(() => null)]);
    const termMap = new Map(custs.map((p) => [p.id, Number(p.term_days)]));
    const { sheet, count, skipped, adjusted } = esbSalesFile(sales, termMap, esbSalesOpt(settings));
    if (!count) { setExpMsg('Tidak ada invoice penjualan pada rentang ini.'); return; }
    await downloadXlsx(`ESB Simple Sales ${exp.from || 'awal'} sd ${exp.to || 'akhir'}.xlsx`, [sheet]);
    setExpMsg(esbText('invoice', 'Sales', count, sheet.aoa.length - 2, skipped, adjusted));
  });
  const exportEsbPurchaseAll = () => ex.run(async () => {
    setExpMsg(null);
    const [purch, sups] = await Promise.all([fetchInv('purchase'), get('/parties?kind=supplier')]);
    const termMap = new Map(sups.map((p) => [p.id, Number(p.term_days)]));
    const { sheet, count, skipped, adjusted } = esbPurchaseFile(purch, termMap);
    if (!count) { setExpMsg('Tidak ada nota pembelian pada rentang ini.'); return; }
    await downloadXlsx(`ESB Simple Purchase ${exp.from || 'awal'} sd ${exp.to || 'akhir'}.xlsx`, [sheet]);
    setExpMsg(esbText('nota', 'Purchase', count, sheet.aoa.length - 1, skipped, adjusted));
  });

  const rows = () => (wb ? wb.sheets[sheet] : paste.split(/\r?\n/).map((l) => l.split('\t')));

  const readFile = (file) => a.run(async () => {
    reset(); setResult(null);
    const XLSX = await import('xlsx');
    const isCsv = /\.csv$/i.test(file.name);
    // CSV dibaca sebagai teks mentah supaya "28.000" tidak diubah jadi 28 oleh parser.
    const book = isCsv ? XLSX.read(await file.text(), { type: 'string', raw: true }) : XLSX.read(await file.arrayBuffer(), { type: 'array' });
    const sheets = Object.fromEntries(book.SheetNames.map((n) => [n, XLSX.utils.sheet_to_json(book.Sheets[n], { header: 1, raw: true, defval: '' })]));
    setWb({ name: file.name, sheets });
    setSheet(book.SheetNames[0]);
  });

  const preview = (names = hhNames) => a.run(async () => {
    setResult(null);
    const p = await post('/import/preview', { rows: rows(), numberFormat: fmt, hhNames: names });
    setPlan(p);
    setHhNames(p.newParties ? p.newParties.filter((x) => x.hh).map((x) => x.name) : null);
  });
  const toggleHH = (name, on) => preview([...(hhNames || []).filter((n) => n !== name), ...(on ? [name] : [])]);
  const reset = () => { setPlan(null); setHhNames(null); };
  const commit = () => a.run(async () => {
    if (!await confirm(`Import ${plan.invoices.filter((i) => !i.exists).length} invoice ke database?`, { danger: false, confirmLabel: 'Import' })) return;
    setResult(await post('/import/commit', { rows: rows(), numberFormat: fmt, ignoreErrors, hhNames }));
    reset();
  });

  const fresh = plan?.invoices.filter((i) => !i.exists) || [];
  return (
    <div className="space-y-3">
      <PageTitle>Import &amp; Export Data</PageTitle>
      <div className="card space-y-3 text-sm">
        <p className="text-xs text-slate-600">Format yang dibaca: baris header berisi <b>Tanggal, No Inv, Nama</b>, lalu pasangan kolom (jumlah, <b>Harga</b>) per barang dengan nama barang di baris atasnya, lalu <b>Total, Tgl Byr, Nominal, Status</b>. 1 baris = 1 invoice; baris yang sudah pernah diimpor dilewati, jadi aman diimpor ulang. <b>Sheet GTA</b> ("SiscaAR Telur - GTA", kolom No Nota Tagihan / NO PO / No Receive) dikenali otomatis — pilih perusahaan GTA di header: Nominal = tagihan (bukan pembayaran), customer cabang Hari-Hari dihitung rumus Hari-Hari (kirim = kg + 2% + susut dari kolom Status, tagihan − 0,25%).</p>
        <div className="flex flex-wrap items-end gap-3">
          <label><span className="lbl">File .xlsx / .csv (Google Sheet: File → Download)</span><input type="file" accept=".xlsx,.xls,.csv" onChange={(e) => e.target.files[0] && readFile(e.target.files[0])} /></label>
          {wb && Object.keys(wb.sheets).length > 1 && (
            <label><span className="lbl">Sheet/tab</span><select className="inp" value={sheet} onChange={(e) => { setSheet(e.target.value); reset(); }}>{Object.keys(wb.sheets).map((n) => <option key={n}>{n}</option>)}</select></label>
          )}
          <label><span className="lbl">Format angka</span>
            <select className="inp" value={fmt} onChange={(e) => { setFmt(e.target.value); reset(); }}>
              <option value="id">Indonesia: 1.234.567,89</option>
              <option value="en">Inggris: 1,234,567.89</option>
            </select>
          </label>
        </div>
        {!wb && (
          <label className="block"><span className="lbl">…atau tempel langsung dari Google Sheet (blok mulai dari baris nama barang sampai baris data terakhir, lalu Ctrl+C)</span>
            <textarea className="inp h-28 font-mono text-xs" value={paste} onChange={(e) => { setPaste(e.target.value); reset(); }} /></label>
        )}
        {wb && <p className="text-xs">File: <b>{wb.name}</b> <button className="text-sky-700 underline" onClick={() => { setWb(null); reset(); }}>ganti</button></p>}
        <button className="btn-primary" onClick={() => preview(null)} disabled={a.busy || (!wb && !paste.trim())}>Cek dulu (preview)</button>
      </div>

      <div className="card space-y-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <b>Export data {company ? `· ${company.code} · ${company.display_name}` : ''}</b>
          <span className="text-xs text-slate-500">Semua penjualan &amp; pembelian perusahaan ini. Kosongkan tanggal = semua data. File ESB memakai logika yang sama dengan app ESB Telur Template (gabung Sequence No Inv sama, Hari-Hari, dsb).</span>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label><span className="lbl">Dari</span><input type="date" className="inp" value={exp.from} onChange={(e) => setExp({ ...exp, from: e.target.value })} /></label>
          <label><span className="lbl">Sampai</span><input type="date" className="inp" value={exp.to} onChange={(e) => setExp({ ...exp, to: e.target.value })} /></label>
          <button className="btn-ghost" disabled={ex.busy || (!canS && !canP)} onClick={exportExcelAll} title="Semua penjualan & pembelian → Excel (2 tab)">⬇ Excel</button>
          {canS && <button className="btn-ghost" disabled={ex.busy} onClick={exportEsbSalesAll} title="Invoice penjualan → file import ESB Simple Sales">⬇ ESB Simple Sales</button>}
          {canP && <button className="btn-ghost" disabled={ex.busy} onClick={exportEsbPurchaseAll} title="Nota pembelian → file import ESB Simple Purchase">⬇ ESB Simple Purchase</button>}
          {ex.busy && <span className="text-xs text-slate-500">Menyiapkan…</span>}
        </div>
        <ErrorBox error={ex.error} />
        {expMsg && <div className="rounded border border-emerald-300 bg-emerald-50 p-2 text-xs text-emerald-900">{expMsg}</div>}
      </div>

      <ErrorBox error={a.error} />

      {result && (
        <div className="card border-2 border-green-300 bg-green-50 text-sm">
          <b>Berhasil import {result.imported.length} invoice.</b>
          {result.skipped.length > 0 && <p>Dilewati: {result.skipped.join('; ')}</p>}
          {result.created.customers.length > 0 && <p>Customer baru dibuat: {result.created.customers.join(', ')}. Cek termin bayarnya di Master (bawaan 30 hari).</p>}
          {result.created.items.length > 0 && <p>Barang baru: {result.created.items.join(', ')}</p>}
          {result.created.units.length > 0 && <p>Satuan baru: {result.created.units.join(', ')}</p>}
          <p className="mt-1">Lanjut ke <Link className="text-sky-700 underline" to="/penjualan">Penjualan</Link>, filter status "⚠ Ada selisih" untuk menyelesaikan selisih hasil import.</p>
        </div>
      )}

      {plan && (
        <div className="card text-sm">
          <div className="mb-2 flex flex-wrap items-center gap-3">
            <b>{plan.invoices.length} invoice terbaca</b>
            <span>· baru: {fresh.length}</span>
            <span>· sudah ada (dilewati): {plan.invoices.length - fresh.length}</span>
            <span>· dengan selisih: {plan.invoices.filter((i) => i.diff).length}</span>
            <span>· kolom barang: {plan.items.join(', ')}</span>
            {plan.format === 'gta' && <span className="rounded bg-teal-100 px-1 text-xs font-semibold text-teal-800">format sheet GTA · Hari-Hari: {plan.invoices.filter((i) => i.hh).length} invoice</span>}
          </div>
          {plan.newParties?.length > 0 && (
            <div className="mb-2 rounded border border-orange-200 bg-orange-50 p-2 text-xs">
              <b>Customer baru ({plan.newParties.length}) — centang yang merupakan cabang Hari-Hari</b> (awalnya hanya 13 cabang yang sudah dikenal; nama lain tidak ditebak). Customer yang sudah ada mengikuti tanda "Cabang Hari-Hari" di Master.
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                {plan.newParties.map((p) => <label key={p.name} className="flex items-center gap-1"><input type="checkbox" checked={p.hh} disabled={a.busy} onChange={(e) => toggleHH(p.name, e.target.checked)} />{p.name}</label>)}
              </div>
            </div>
          )}
          {plan.errors.length > 0 && (
            <div className="mb-2 rounded border border-red-300 bg-red-50 p-2 text-xs text-red-700">
              <b>{plan.errors.length} baris error (tidak akan diimpor):</b>
              <ul className="list-disc pl-5">{plan.errors.map((e) => <li key={e}>{e}</li>)}</ul>
              <label className="mt-1 flex items-center gap-2"><input type="checkbox" checked={ignoreErrors} onChange={(e) => setIgnoreErrors(e.target.checked)} /> Lewati baris error, import sisanya</label>
            </div>
          )}
          <div className="max-h-[60vh] overflow-auto rounded border">
            <table className="sheet w-full border-collapse">
              <thead className="sticky top-0"><tr><th>No Inv</th><th>Tanggal</th><th>Nama</th><th>Barang</th><th>{plan.format === 'gta' ? 'Nominal / total sheet' : 'Total sheet'}</th><th>Hitungan</th><th>Selisih</th><th>Pembayaran</th><th>PO / catatan</th><th>Peringatan</th></tr></thead>
              <tbody>
                {plan.invoices.map((i) => (
                  <tr key={`${i.number}#${i.seq}`} className={i.exists ? 'text-slate-400 line-through' : i.diff ? 'bg-red-50' : i.warnings.length ? 'bg-amber-50' : ''}>
                    <td className="font-medium">{i.number}{i.dupCount > 1 && <span className="ml-1 rounded bg-amber-200 px-1 text-[10px] font-semibold text-amber-900" title={`No Inv ini ada di ${i.dupCount} baris sheet - masuk apa adanya, beri catatan setelah import`}>dobel {i.seq}/{i.dupCount}</span>}<div className="text-[10px] text-slate-400">baris {i.rows[0]}</div></td><td>{tgl(i.date)}</td><td>{i.partyName}{i.hh && <span className="ml-1 rounded bg-orange-100 px-1 text-[10px] font-semibold text-orange-800">HH</span>}</td>
                    <td className="whitespace-normal">{i.lines.map((l) => `${l.itemName} ${l.kgTagih != null ? `tagih ${l.kgTagih} → kirim ` : ''}${l.qty} ${l.unitName} × ${rp(l.price)}`).join('; ')}{i.hh && <div className="text-[10px] text-slate-500">susut {i.hh.susut} kg · diskon {rp(i.hh.disc)}</div>}</td>
                    <td className="text-right">{rp(i.hh ? i.nominal : i.importedTotal)}</td><td className="text-right">{rp(i.hh ? i.hh.tagihan : i.computedTotal)}</td>
                    <td className={`text-right ${i.diff ? 'font-bold text-red-600' : ''}`}>{i.diff ? rp(i.diff) : ''}</td>
                    <td className="whitespace-normal">{i.payments.map((p) => `${tgl(p.date)} ${METHOD[p.method]} ${rp(p.amount)}`).join('; ')}</td>
                    <td className="whitespace-normal">{[i.refPi && `PI ${i.refPi}`, i.poRef, i.refGr && `GR ${i.refGr}`, i.notes].filter(Boolean).join(' | ')}</td>
                    <td className="min-w-[260px] whitespace-normal text-amber-800">{i.exists ? 'Sudah ada di database — dilewati' : i.warnings.join(' • ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="my-2 text-xs text-slate-500">1 baris sheet = 1 invoice, apa adanya: No Inv yang muncul di beberapa baris masuk sebagai beberapa invoice bernomor sama (label "dobel") dan muncul di daftar tindak lanjut sampai diberi catatan. Harga beli tidak ada di sheet, jadi isi lewat Edit invoice bila ingin margin. Retur/susut di kolom Status hanya disimpan sebagai catatan (kecuali susut cabang Hari-Hari di sheet GTA, yang masuk rumus). Catat nominalnya lewat "Penyesuaian" di detail invoice.</p>
          <button className="btn-primary" onClick={commit} disabled={a.busy || !fresh.length || (plan.errors.length > 0 && !ignoreErrors)}>Import {fresh.length} invoice</button>
        </div>
      )}
    </div>
  );
}
