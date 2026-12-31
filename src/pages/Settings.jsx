import React, { useEffect, useState } from 'react';
import { get, put, getToken } from '../api';
import { ErrorBox, Field, PageTitle, useAction, useAuth, useLoad } from '../components/ui';
import { ChangePinForm } from './Login';
import { waktu } from '../format';
import { DEFAULT_DISCOUNTS, DEFAULT_ALIASES } from '../lib/esbTemplate.mjs';

export default function SettingsPage() {
  const { perms, company } = useAuth();
  const canSettings = perms['pengaturan.view']; // kelola perusahaan + log
  return (
    <div className="space-y-3">
      <PageTitle>{canSettings || perms['backup.view'] ? 'Pengaturan' : 'Akun'}</PageTitle>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="card"><h3 className="mb-2 font-semibold">Ganti PIN saya</h3><ChangePinForm /></div>
        {canSettings && <General />}
        {canSettings && <EsbConfig />}
        {canSettings && company?.code !== 'APG' && <QtyCheckConfig />}
        {perms['backup.view'] && <Backup />}
      </div>
      {canSettings && <Logs />}
    </div>
  );
}

function General() {
  const { company } = useAuth();
  const s = useLoad(() => get('/settings'), []);
  const [f, setF] = useState(null);
  const [saved, setSaved] = useState(false);
  const a = useAction();
  useEffect(() => { if (s.data) setF({ company_name: s.data.company_name, company_address: s.data.company_address || '', company_phone: s.data.company_phone || '' }); }, [s.data]);
  if (!f) return <div className="card"><ErrorBox error={s.error} /></div>;
  const save = (e) => { e.preventDefault(); setSaved(false); a.run(async () => { await put('/settings', f); setSaved(true); s.reload(); }); };
  return (
    <form className="card space-y-3" onSubmit={save}>
      <h3 className="font-semibold">Umum — {company.code}</h3>
      <p className="text-xs text-slate-500">Berlaku untuk perusahaan yang sedang dibuka ({company.code}); perusahaan lain diatur setelah berpindah lewat pilihan di header.</p>
      <Field label="Nama perusahaan"><input className="inp" value={f.company_name} onChange={(e) => setF({ ...f, company_name: e.target.value })} /></Field>
      <Field label="Alamat (tampil di invoice cetak)"><textarea className="inp" rows={2} value={f.company_address} onChange={(e) => setF({ ...f, company_address: e.target.value })} /></Field>
      <Field label="Telepon / WA"><input className="inp" value={f.company_phone} onChange={(e) => setF({ ...f, company_phone: e.target.value })} /></Field>
      <p className="text-xs text-slate-500">Nomor invoice penjualan &amp; pembelian otomatis = nomor tertinggi yang ada + 1 (bisa diketik manual). Nomor invoice yang dihapus bebas dipakai lagi.</p>
      <ErrorBox error={a.error} />
      {saved && <p className="text-sm text-green-700">Tersimpan.</p>}
      <button className="btn-primary" disabled={a.busy}>Simpan</button>
    </form>
  );
}

// Setelan export ESB Simple Sales per perusahaan: diskon % per nama Customer ESB + alias nama -> Customer ESB.
// Kosong = pakai default bawaan (Agrinesia 0,25% ; "tip top" -> PT. Tip Top). Dipakai oleh esbSalesFile saat export.
function EsbConfig() {
  const { company } = useAuth();
  const s = useLoad(() => get('/settings'), []);
  const [disc, setDisc] = useState(null);   // [{name, pct}]
  const [alias, setAlias] = useState(null); // [{contains, customer}]
  const [saved, setSaved] = useState(false);
  const a = useAction();
  useEffect(() => {
    if (!s.data) return;
    const d = s.data.esb_discounts && Object.keys(s.data.esb_discounts).length ? s.data.esb_discounts : DEFAULT_DISCOUNTS;
    setDisc(Object.entries(d).map(([name, pct]) => ({ name, pct: String(pct) })));
    const al = Array.isArray(s.data.esb_aliases) && s.data.esb_aliases.length ? s.data.esb_aliases : DEFAULT_ALIASES;
    setAlias(al.map((x) => ({ contains: x.contains, customer: x.customer })));
  }, [s.data]);
  if (!disc || !alias) return <div className="card md:col-span-2"><ErrorBox error={s.error} /></div>;
  const save = (e) => { e.preventDefault(); setSaved(false); a.run(async () => {
    const esb_discounts = {};
    disc.forEach((r) => { const nm = (r.name || '').trim(); const p = Number(r.pct); if (nm && Number.isFinite(p)) esb_discounts[nm] = p; });
    const esb_aliases = alias.map((r) => ({ contains: (r.contains || '').trim(), customer: (r.customer || '').trim() })).filter((r) => r.contains && r.customer);
    await put('/settings', { esb_discounts, esb_aliases });
    setSaved(true); s.reload();
  }); };
  const upd = (set, i, patch) => set((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const del = (set, i) => set((xs) => xs.filter((_, j) => j !== i));
  return (
    <form className="card space-y-3 md:col-span-2" onSubmit={save}>
      <h3 className="font-semibold">Export ESB Simple Sales — {company.code}</h3>
      <p className="text-xs text-slate-500">Dipakai saat <b>⬇ Export ESB Simple Sales</b>. Diskon dicocokkan menurut <b>nama Customer ESB</b> (setelah alias), ditulis di kolom Disc % tiap baris (bukan cabang Hari-Hari). Alias: nama di sistem yang <b>mengandung</b> kata kunci jadi satu Customer ESB (Additional Info tetap nama asli). Kosongkan semua = pakai bawaan.</p>

      <div>
        <div className="mb-1 flex items-center justify-between"><span className="text-sm font-medium">Diskon % per customer</span>
          <button type="button" className="btn-ghost py-0.5 text-xs" onClick={() => setDisc((xs) => [...xs, { name: '', pct: '' }])}>+ Baris</button></div>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-slate-500"><th className="font-medium">Nama Customer ESB</th><th className="w-28 font-medium">Diskon %</th><th className="w-10" /></tr></thead>
          <tbody>
            {disc.length === 0 && <tr><td colSpan={3} className="py-1 text-xs text-slate-400">Belum ada — klik "+ Baris".</td></tr>}
            {disc.map((r, i) => (
              <tr key={i}>
                <td className="pr-2"><input className="inp h-8" value={r.name} placeholder="PT. Agrinesia Raya" onChange={(e) => upd(setDisc, i, { name: e.target.value })} /></td>
                <td className="pr-2"><input className="inp h-8" type="number" step="0.01" min="0" max="100" value={r.pct} placeholder="0.25" onChange={(e) => upd(setDisc, i, { pct: e.target.value })} /></td>
                <td><button type="button" className="text-red-600 hover:underline" title="Hapus baris" onClick={() => del(setDisc, i)}>🗑</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div>
        <div className="mb-1 flex items-center justify-between"><span className="text-sm font-medium">Alias nama → Customer ESB</span>
          <button type="button" className="btn-ghost py-0.5 text-xs" onClick={() => setAlias((xs) => [...xs, { contains: '', customer: '' }])}>+ Baris</button></div>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-slate-500"><th className="font-medium">Nama mengandung</th><th className="font-medium">→ Nama Customer ESB</th><th className="w-10" /></tr></thead>
          <tbody>
            {alias.length === 0 && <tr><td colSpan={3} className="py-1 text-xs text-slate-400">Belum ada — klik "+ Baris".</td></tr>}
            {alias.map((r, i) => (
              <tr key={i}>
                <td className="pr-2"><input className="inp h-8" value={r.contains} placeholder="tip top" onChange={(e) => upd(setAlias, i, { contains: e.target.value })} /></td>
                <td className="pr-2"><input className="inp h-8" value={r.customer} placeholder="PT. Tip Top" onChange={(e) => upd(setAlias, i, { customer: e.target.value })} /></td>
                <td><button type="button" className="text-red-600 hover:underline" title="Hapus baris" onClick={() => del(setAlias, i)}>🗑</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ErrorBox error={a.error} />
      {saved && <p className="text-sm text-green-700">Tersimpan.</p>}
      <button className="btn-primary" disabled={a.busy}>Simpan setelan ESB</button>
    </form>
  );
}

// Setelan laporan "Cek Qty Beli↔Jual" (GTA): ambang selisih yang dianggap wajar, markup Hari-Hari,
// dan jendela ±hari untuk menyarankan pasangan nota orphan. Kosong/default = aturan v5.11.
const QTY_DEFAULTS = { qtycheck_tol_kg: 0.01, qtycheck_tol_pct: 0, qtycheck_hh_markup: 1.02, qtycheck_date_window: 2 };
function QtyCheckConfig() {
  const { company } = useAuth();
  const s = useLoad(() => get('/settings'), []);
  const [f, setF] = useState(null);
  const [saved, setSaved] = useState(false);
  const a = useAction();
  useEffect(() => {
    if (s.data) setF(Object.fromEntries(Object.keys(QTY_DEFAULTS).map((k) => [k, s.data[k] ?? QTY_DEFAULTS[k]])));
  }, [s.data]);
  if (!f) return <div className="card"><ErrorBox error={s.error} /></div>;
  const upd = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = (e) => {
    e.preventDefault(); setSaved(false);
    a.run(async () => {
      await put('/settings', {
        qtycheck_tol_kg: Number(f.qtycheck_tol_kg), qtycheck_tol_pct: Number(f.qtycheck_tol_pct),
        qtycheck_hh_markup: Number(f.qtycheck_hh_markup), qtycheck_date_window: Number(f.qtycheck_date_window),
      });
      setSaved(true); s.reload();
    });
  };
  const reset = () => setF({ ...QTY_DEFAULTS });
  return (
    <form className="card space-y-3" onSubmit={save}>
      <h3 className="font-semibold">Cek Qty Beli↔Jual — {company.code}</h3>
      <p className="text-xs text-slate-500">Mengatur laporan "Cek Qty Beli↔Jual" di halaman Laporan. Berlaku untuk perusahaan {company.code}.</p>
      <Field label="Toleransi selisih (kg) — selisih sampai sebesar ini dianggap cocok">
        <input className="inp" type="number" step="0.01" min="0" value={f.qtycheck_tol_kg} onChange={upd('qtycheck_tol_kg')} />
      </Field>
      <Field label="Toleransi selisih (%) — atau sampai sekian % dari qty seharusnya (0 = tak dipakai)">
        <input className="inp" type="number" step="0.1" min="0" max="100" value={f.qtycheck_tol_pct} onChange={upd('qtycheck_tol_pct')} />
      </Field>
      <Field label="Pengali Hari-Hari (kg × ini) — default 1,02">
        <input className="inp" type="number" step="0.01" min="1" max="2" value={f.qtycheck_hh_markup} onChange={upd('qtycheck_hh_markup')} />
      </Field>
      <Field label="Jendela beda tanggal (± hari) — saran pasangan nota orphan">
        <input className="inp" type="number" step="1" min="0" max="30" value={f.qtycheck_date_window} onChange={upd('qtycheck_date_window')} />
      </Field>
      <p className="text-xs text-slate-500">Ambang dipakai yang terbesar antara kg dan %. Contoh: tol 0,01 kg + 1% pada qty 100 → wajar sampai 1 kg.</p>
      <ErrorBox error={a.error} />
      {saved && <p className="text-sm text-green-700">Tersimpan.</p>}
      <div className="flex gap-2">
        <button className="btn-primary" disabled={a.busy}>Simpan</button>
        <button type="button" className="btn-ghost" onClick={reset}>Kembalikan default</button>
      </div>
    </form>
  );
}

function Backup() {
  const a = useAction();
  const [done, setDone] = useState(null);
  const run = () => a.run(async () => {
    const res = await fetch('/api/backup', { headers: { authorization: `Bearer ${getToken()}` } });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Backup gagal');
    const blob = await res.blob();
    const name = (res.headers.get('content-disposition') || '').match(/filename="([^"]+)"/)?.[1] || 'telur-erp-backup.json.gz';
    const url = URL.createObjectURL(blob);
    const el = Object.assign(document.createElement('a'), { href: url, download: name });
    el.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    setDone(`${name} (${Math.round(blob.size / 1024)} KB)`);
  });
  return (
    <div className="card space-y-2 md:col-span-2">
      <h3 className="font-semibold">Backup database</h3>
      <p className="text-sm text-slate-600">Unduh semua data SEMUA perusahaan (APG & GTA: transaksi, master, user, log) ke satu file. Simpan di tempat aman (Google Drive, flashdisk). Disarankan minimal seminggu sekali; Dashboard akan mengingatkan.</p>
      <p className="text-xs text-slate-500">Memulihkan: di server/PC baru jalankan <code>npm run restore -- "nama-file.json.gz"</code> ke database yang masih kosong. Restore sengaja menolak database yang sudah berisi data, supaya data asli tidak pernah tertimpa.</p>
      <ErrorBox error={a.error} />
      {done && <p className="text-sm text-green-700">Tersimpan: {done}</p>}
      <button className="btn-primary" onClick={run} disabled={a.busy}>⬇ Unduh backup sekarang</button>
    </div>
  );
}

const ACTION = { login: 'Login', setup: 'Setup awal', create: 'Buat', update: 'Ubah', delete: 'Hapus', adjust: 'Penyesuaian', delete_adjust: 'Hapus penyesuaian', diff_note: 'Justifikasi selisih', reset_pin: 'Reset PIN', change_pin: 'Ganti PIN', locked: 'Terkunci (salah PIN)', import: 'Import', update_prices: 'Ubah harga khusus', backup: 'Backup', recon_match: 'Cocokkan mutasi', recon_unmatch: 'Batal cocok mutasi', recon_ignore: 'Abaikan mutasi' };

function Logs() {
  const logs = useLoad(() => get('/logs?limit=300'), []);
  const [open, setOpen] = useState(null);
  return (
    <div className="card">
      <div className="mb-2 flex items-center justify-between"><h3 className="font-semibold">Log aktivitas (300 terakhir)</h3><button className="btn-ghost py-1 text-xs" onClick={logs.reload}>Muat ulang</button></div>
      <ErrorBox error={logs.error} />
      <div className="max-h-[60vh] overflow-auto">
        <table className="sheet w-full border-collapse">
          <thead className="sticky top-0"><tr><th>Waktu (WIB)</th><th>User</th><th>Aksi</th><th>Objek</th><th>Detail</th></tr></thead>
          <tbody>
            {(logs.data || []).map((l) => (
              <tr key={l.id} className="cursor-pointer align-top hover:bg-sky-50" onClick={() => setOpen(open === l.id ? null : l.id)}>
                <td>{waktu(l.at)}</td><td>{l.user_name}</td><td>{ACTION[l.action] || l.action}</td><td>{l.entity}{l.entity_id ? ` #${l.entity_id}` : ''}</td>
                <td className={open === l.id ? 'whitespace-pre-wrap break-all' : 'max-w-[420px] truncate'}>{open === l.id && l.detail ? JSON.stringify(JSON.parse(l.detail), null, 1) : l.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
