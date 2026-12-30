import React, { useMemo, useState } from 'react';
import { get, post, getToken } from '../api';
import { ErrorBox, useAction, useLoad } from '../components/ui';
import { useConfirm } from '../lib/confirm';

// Daftar kategori + grup tampilan. Harus konsisten dengan server/routes/wipe.js.
const CATS = [
  ['penjualan', 'Penjualan', 'Transaksi', 'nota jual + baris + penyesuaian'],
  ['uangmasuk', 'Uang Masuk', 'Transaksi', 'pembayaran customer + alokasi'],
  ['pembelian', 'Pembelian', 'Transaksi', 'nota beli + baris + penyesuaian'],
  ['uangkeluar', 'Uang Keluar', 'Transaksi', 'pembayaran supplier + alokasi'],
  ['kas', 'Transaksi Kas & Bank', 'Transaksi', 'biaya/pemasukan/modal/prive/transfer'],
  ['rekon', 'Rekonsiliasi bank', 'Transaksi', 'impor mutasi + pencocokan'],
  ['jurnal', 'Jurnal memorial manual', 'Transaksi', ''],
  ['log', 'Log aktivitas', 'Transaksi', 'riwayat audit'],
  ['parties', 'Customer & Supplier', 'Master', '+ harga khusus'],
  ['barang', 'Barang', 'Master', 'dipakai bersama APG & GTA'],
  ['satuan', 'Satuan', 'Master', 'dipakai bersama APG & GTA'],
  ['rekening', 'Rekening kas/bank', 'Master', ''],
  ['kategori', 'Kategori kas', 'Master', 'dipakai bersama APG & GTA'],
  ['pemetaan', 'Pemetaan APG→GTA', 'Master', ''],
  ['nomor', 'Reset nomor dokumen', 'Lainnya', 'nomor nota mulai dari 1 lagi'],
];
const GROUPS = ['Transaksi', 'Master', 'Lainnya'];
const NO_COUNT = new Set(['nomor']); // kategori yang bukan "hitung baris"
const LABEL = Object.fromEntries(CATS.map((c) => [c[0], c[1]]));
// Centang X ⇒ ikut juga Y. Harus sama dengan DEPS di server.
const DEPS = {
  penjualan: ['uangmasuk'], pembelian: ['uangkeluar'],
  parties: ['penjualan', 'pembelian', 'uangmasuk', 'uangkeluar'],
  barang: ['parties'], satuan: ['barang'],
  rekening: ['kas', 'uangmasuk', 'uangkeluar', 'rekon'], kategori: ['kas'],
};
function expand(keys) {
  const out = new Set(keys);
  let changed = true;
  while (changed) { changed = false; for (const c of [...out]) for (const d of DEPS[c] || []) if (!out.has(d)) { out.add(d); changed = true; } }
  return out;
}
// Kenapa sebuah kategori ikut terseret (untuk keterangan): yang mana saja yang dicentang user menyebabkannya.
function pulledBy(key, checkedKeys) {
  return checkedKeys.filter((c) => c !== key && expand([c]).has(key)).map((c) => LABEL[c]);
}

export default function WipeData() {
  const pv = useLoad(() => get('/wipe/preview'), []);
  const confirmDlg = useConfirm();
  const [checked, setChecked] = useState({});
  const [backedUp, setBackedUp] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [pin, setPin] = useState('');
  const [result, setResult] = useState(null);
  const [restored, setRestored] = useState(null);
  const bk = useAction();
  const a = useAction();
  const rs = useAction();

  const counts = pv.data?.counts || {};
  const base = useMemo(() => Object.keys(checked).filter((k) => checked[k]), [checked]);
  const eff = useMemo(() => expand(base), [base]);
  const toggle = (k) => { setChecked((s) => ({ ...s, [k]: !s[k] })); setResult(null); };

  const downloadBackup = () => bk.run(async () => {
    const res = await fetch('/api/backup', { headers: { authorization: `Bearer ${getToken()}` } });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Backup gagal');
    const blob = await res.blob();
    const name = (res.headers.get('content-disposition') || '').match(/filename="([^"]+)"/)?.[1] || 'telur-erp-backup.json.gz';
    const url = URL.createObjectURL(blob);
    Object.assign(document.createElement('a'), { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    setBackedUp(true);
  });

  const canRun = backedUp && eff.size > 0 && confirm === 'HAPUS SEMUA' && pin.length >= 6 && !a.busy;
  const execute = () => a.run(async () => {
    const r = await post('/wipe', { categories: [...eff], confirm, pin });
    setResult(r); setChecked({}); setConfirm(''); setPin(''); setBackedUp(false); pv.reload();
  });

  const restoreDefaults = () => rs.run(async () => {
    if (!await confirmDlg('Pulihkan satuan, barang, kategori kas, dan rekening Kas Tunai bawaan? Yang sudah ada dilewati (aman diulang).')) return;
    const r = await post('/wipe/restore-defaults', {});
    setRestored(r.created); pv.reload();
  });

  return (
    <div className="space-y-4">
      <div className="rounded-lg border-2 border-red-300 bg-red-50 p-3 text-sm text-red-900 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200">
        <p className="font-semibold">⚠ Zona berbahaya — menghapus data permanen di SEMUA perusahaan (APG + GTA).</p>
        <p className="mt-1">Centang data yang mau dihapus. Kategori yang <b>saling terkait ikut otomatis</b> (mis. hapus Penjualan ⇒ Uang Masuk ikut). <b>User, peran, perusahaan, dan pengaturan dasar tidak pernah dihapus.</b> Tindakan ini <b>tidak bisa dibatalkan</b> — unduh backup dulu.</p>
      </div>

      <ErrorBox error={pv.error} />

      {/* Langkah 1 — pilih data */}
      <div className="space-y-3">
        {GROUPS.map((g) => (
          <div key={g} className="rounded border border-slate-300 bg-white dark:bg-slate-800">
            <div className="border-b border-slate-200 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-700">{g}</div>
            <div className="divide-y divide-slate-100 dark:divide-slate-700">
              {CATS.filter((c) => c[2] === g).map(([k, label, , detail]) => {
                const forcedBy = pulledBy(k, base);
                const isForced = !checked[k] && forcedBy.length > 0;
                const on = eff.has(k);
                return (
                  <label key={k} className={`flex items-start gap-2 px-3 py-2 text-sm ${on ? 'bg-red-50/60 dark:bg-red-950/20' : ''}`}>
                    <input type="checkbox" className="mt-0.5" checked={on} disabled={isForced} onChange={() => toggle(k)} />
                    <span className="flex-1">
                      <b>{label}</b>
                      {!NO_COUNT.has(k) && <span className="ml-1 text-slate-500">({(counts[k] ?? 0).toLocaleString('id-ID')} baris)</span>}
                      {detail && <span className="ml-1 text-xs text-slate-400">— {detail}</span>}
                      {isForced && <span className="ml-1 text-xs font-medium text-red-700 dark:text-red-300">· ikut karena {forcedBy.join(', ')}</span>}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {eff.size > 0 && (
        <p className="text-sm text-slate-600 dark:text-slate-300">Akan dihapus: <b>{[...eff].map((k) => LABEL[k]).join(', ')}</b>.</p>
      )}

      {/* Langkah 2 — backup wajib */}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-ghost" onClick={downloadBackup} disabled={bk.busy}>⬇ 1. Unduh backup dulu</button>
        {backedUp && <span className="text-sm text-green-700 dark:text-green-400">✓ Backup terunduh</span>}
        <ErrorBox error={bk.error} />
      </div>

      {/* Langkah 3 — konfirmasi */}
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-sm"><span className="lbl">2. Ketik <b>HAPUS SEMUA</b></span><input className="inp" value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="HAPUS SEMUA" autoComplete="off" /></label>
        <label className="text-sm"><span className="lbl">3. Konfirmasi PIN Anda</span><input type="password" className="inp" value={pin} onChange={(e) => setPin(e.target.value)} placeholder="PIN SUPERADMIN" autoComplete="off" /></label>
      </div>

      <ErrorBox error={a.error} />
      <button type="button" className="rounded-md bg-red-600 px-4 py-2 font-semibold text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-40" disabled={!canRun} onClick={execute}>
        {a.busy ? 'Menghapus…' : '🗑 Hapus data sekarang'}
      </button>
      {!backedUp && <p className="text-xs text-slate-500">Tombol hapus aktif setelah backup diunduh dan konfirmasi diisi.</p>}

      {result && (
        <div className="rounded border border-green-300 bg-green-50 p-3 text-sm text-green-900 dark:border-green-800 dark:bg-green-950/40 dark:text-green-200">
          <p className="font-semibold">Selesai. Data terhapus:</p>
          <ul className="mt-1 list-inside list-disc">
            {Object.entries(result.deleted || {}).map(([t, n]) => <li key={t}>{t}: {Number(n).toLocaleString('id-ID')} baris</li>)}
            {!Object.keys(result.deleted || {}).length && <li>(hanya reset nomor / tidak ada baris)</li>}
          </ul>
        </div>
      )}

      {/* Pulihkan master default — aditif, aman diulang (tidak menghapus apa pun) */}
      <div className="mt-2 rounded-lg border border-slate-300 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-800/60">
        <h3 className="text-sm font-semibold">Pulihkan master default</h3>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Tambahkan kembali <b>satuan</b> (kg, ikat, peti, tray, butir), <b>barang</b> contoh, <b>kategori kas</b>, dan rekening <b>Kas Tunai</b> bawaan. Yang sudah ada dilewati — aman dijalankan berulang, tidak menghapus apa pun.</p>
        <ErrorBox error={rs.error} />
        {restored && (
          <p className="mt-1 text-sm text-green-700 dark:text-green-400">
            Ditambahkan: {['units', 'items', 'cash_categories', 'accounts'].map((k) => `${k} ${restored[k] || 0}`).join(', ')}.
          </p>
        )}
        <button type="button" className="btn-ghost mt-2" onClick={restoreDefaults} disabled={rs.busy}>↺ Pulihkan master default</button>
      </div>
    </div>
  );
}
