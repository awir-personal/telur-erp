import React, { useState } from 'react';
import { get, post, put, del } from '../api';
import { useConfirm } from '../lib/confirm';
import { ErrorBox, Field, Modal, PageTitle, useAction, useAuth, useLoad } from '../components/ui';

// Keterangan tiap izin (manusiawi). Kunci = nama izin di DB.
const PERM_LABEL = {
  view: 'Lihat data dasar (invoice, pembayaran, dsb.)',
  invoice: 'Input invoice penjualan & pembelian',
  master: 'Kelola master data (customer, supplier, barang, harga)',
  import: 'Import data dari sheet',
  note: 'Beri catatan No Inv dobel / justifikasi selisih',
  payment: 'Catat pembayaran & alokasi ke invoice',
  adjust: 'Penyesuaian invoice (retur, diskon) & pembulatan',
  cash: 'Kas & Bank + semua laporan keuangan',
  users: 'Kelola user (tambah, edit, reset PIN)',
  roles: 'Kelola peran & izinnya (halaman ini)',
  settings: 'Pengaturan perusahaan & lihat log aktivitas',
  backup: 'Backup seluruh database',
  approve_manager: 'Setujui dokumen sebagai Manager (langkah 1 workflow)',
  approve_ceo: 'Validasi & kunci dokumen sebagai CEO (langkah 2); boleh ubah dokumen terkunci & write-off besar',
};

// Tampilan matriks editor peran (keputusan user 2026-12-30): baris = area, kolom = Buat/Ubah/Hapus/Authorize + Keterangan.
// CATATAN: izin di backend masih DATAR — satu izin (mis. 'invoice') mencakup buat+ubah+hapus sekaligus, jadi ketiga kolom
// itu digabung jadi satu checkbox. Kolom Authorize = izin menyetujui di alur persetujuan (approve_manager/approve_ceo).
// [key = nama izin, label, kind: 'cud' (buat·ubah·hapus) | 'single' (akses), authorize: daftar izin kolom Authorize]
const AREAS = [
  ['invoice', 'Penjualan & Pembelian (invoice/nota)', 'cud', ['approve_manager', 'approve_ceo']],
  ['payment', 'Pembayaran (uang masuk & keluar)', 'cud', []],
  ['adjust', 'Penyesuaian, retur & pembulatan', 'cud', []],
  ['master', 'Master data (customer, supplier, barang, satuan)', 'cud', []],
  ['users', 'Kelola user', 'cud', []],
  ['roles', 'Kelola peran (halaman ini)', 'single', []],
  ['note', 'Catatan No Inv dobel / justifikasi selisih', 'single', []],
  ['import', 'Import data dari sheet', 'single', []],
  ['cash', 'Kas & Bank + laporan keuangan', 'single', []],
  ['view', 'Lihat data dasar', 'single', []],
  ['settings', 'Pengaturan & log aktivitas', 'single', []],
  ['backup', 'Backup database', 'single', []],
];
const AUTH_LABEL = { approve_manager: 'Manager', approve_ceo: 'CEO' };
// Keterangan dinamis per baris, mengikuti apa yang dicentang.
const AREA_DESC = {
  invoice: (h) => (h('invoice') ? 'Bisa buat, ubah & hapus invoice penjualan/pembelian (selama belum dikunci CEO).' : 'Tidak bisa membuat/mengubah invoice.')
    + (h('approve_manager') && h('approve_ceo') ? ' Bisa menyetujui (Manager) lalu memvalidasi & mengunci (CEO).'
      : h('approve_ceo') ? ' Bisa memvalidasi & mengunci dokumen sebagai CEO.'
        : h('approve_manager') ? ' Bisa menyetujui tahap Manager.'
          : ' Tanpa Authorize: dokumen yang dibuat harus disetujui Manager lalu CEO — tidak bisa divalidasi sendiri.'),
  payment: (h) => (h('payment') ? 'Bisa catat, ubah & hapus pembayaran beserta alokasinya ke invoice.' : 'Tidak bisa mencatat pembayaran.'),
  adjust: (h) => (h('adjust') ? 'Bisa buat/ubah/hapus retur, diskon & pembulatan. Write-off di atas Rp 100.000 tetap butuh Authorize CEO.' : 'Tidak bisa membuat penyesuaian/pembulatan.'),
  master: (h) => (h('master') ? 'Bisa tambah, ubah & nonaktifkan customer/supplier/barang/satuan.' : 'Tidak bisa mengubah master data.'),
  users: (h) => (h('users') ? 'Bisa tambah, ubah & reset PIN user.' : 'Tidak bisa kelola user.'),
  roles: (h) => (h('roles') ? 'Bisa buat/ubah/hapus peran (halaman ini).' : 'Tidak bisa kelola peran.'),
  note: (h) => (h('note') ? 'Bisa memberi catatan No Inv dobel & justifikasi selisih.' : '—'),
  import: (h) => (h('import') ? 'Bisa import data dari sheet.' : '—'),
  cash: (h) => (h('cash') ? 'Bisa buka Kas & Bank + semua laporan keuangan.' : 'Tidak melihat Kas & Bank / laporan keuangan.'),
  view: (h) => (h('view') ? 'Bisa melihat data dasar (invoice, pembayaran, dsb.).' : 'Tanpa ini praktis tak bisa membuka data apa pun.'),
  settings: (h) => (h('settings') ? 'Bisa ubah pengaturan perusahaan & lihat log aktivitas.' : '—'),
  backup: (h) => (h('backup') ? 'Bisa backup seluruh database.' : '—'),
};

// Matriks izin: memetakan izin datar yang ada ke kolom Buat/Ubah/Hapus/Authorize (tanpa mengubah model backend).
function PermMatrix({ allPerms, selected, mine, toggle }) {
  const has = (p) => selected.has(p);
  const covered = new Set([...AREAS.map((a) => a[0]), 'approve_manager', 'approve_ceo']);
  const extra = allPerms.filter((p) => !covered.has(p)); // izin baru yang belum dipetakan — tetap tampil sebagai toggle
  const Toggle = ({ perm, text }) => {
    const can = mine[perm];
    return (
      <label className={`inline-flex items-center gap-1 ${can ? '' : 'text-slate-300'}`} title={can ? '' : 'Anda sendiri tidak punya izin ini'}>
        <input type="checkbox" checked={has(perm)} disabled={!can} onChange={() => toggle(perm)} /><span className="text-xs">{text}</span>
      </label>
    );
  };
  return (
    <div className="overflow-x-auto rounded border border-slate-300">
      <table className="w-full border-collapse text-sm">
        <thead className="bg-slate-50 text-xs text-slate-600">
          <tr><th className="p-2 text-left">Izin / Area</th><th className="p-2">Buat</th><th className="p-2">Ubah</th><th className="p-2">Hapus</th><th className="p-2">Authorize</th><th className="p-2 text-left">Keterangan</th></tr>
        </thead>
        <tbody>
          {AREAS.filter((a) => allPerms.includes(a[0])).map(([key, label, kind, auth]) => (
            <tr key={key} className="border-t border-slate-200 align-top">
              <td className="p-2 font-medium">{label}</td>
              <td colSpan={3} className="p-2 text-center"><Toggle perm={key} text={kind === 'cud' ? 'buat · ubah · hapus' : 'akses'} /></td>
              <td className="p-2 text-center">
                {auth.length ? <div className="flex flex-col items-start gap-0.5">{auth.map((ap) => <Toggle key={ap} perm={ap} text={AUTH_LABEL[ap] || ap} />)}</div> : <span className="text-slate-300">—</span>}
              </td>
              <td className="p-2 text-xs text-slate-600">{(AREA_DESC[key] || ((h) => (h(key) ? PERM_LABEL[key] || key : '—')))(has)}</td>
            </tr>
          ))}
          {extra.map((p) => (
            <tr key={p} className="border-t border-slate-200 align-top">
              <td className="p-2 font-medium">{p}</td>
              <td colSpan={3} className="p-2 text-center"><Toggle perm={p} text="akses" /></td>
              <td className="p-2 text-center text-slate-300">—</td>
              <td className="p-2 text-xs text-slate-600">{has(p) ? PERM_LABEL[p] || p : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function RolesPage() {
  const { user, perms } = useAuth();
  const q = useLoad(() => get('/roles'), []);
  const allPerms = q.data?.allPerms || [];
  const roles = q.data?.roles || [];
  const [edit, setEdit] = useState(null); // { id?, name, perms:Set }
  const a = useAction();
  const confirm = useConfirm();

  if (!perms.roles) return <ErrorBox error={{ message: 'Anda tidak punya akses ke kelola peran' }} />;

  const open = (r) => setEdit(r ? { id: r.id, name: r.name, perms: new Set(r.perms) } : { name: '', perms: new Set(['view']) });
  const toggle = (p) => setEdit((e) => { const s = new Set(e.perms); s.has(p) ? s.delete(p) : s.add(p); return { ...e, perms: s }; });
  const save = (e) => {
    e.preventDefault();
    a.run(async () => {
      const body = { name: edit.name, perms: [...edit.perms] };
      if (edit.id) await put(`/roles/${edit.id}`, body); else await post('/roles', body);
      setEdit(null); q.reload();
    });
  };
  const remove = (r) => a.run(async () => {
    if (r.users) return; // tombol memang dinonaktifkan
    if (!await confirm(`Hapus peran "${r.name}"?`, { confirmLabel: 'Hapus peran' })) return;
    await del(`/roles/${r.id}`); q.reload();
  });

  return (
    <div>
      <PageTitle right={<button className="btn-primary" onClick={() => open(null)}>+ Peran</button>}>Master Peran (Role)</PageTitle>
      <p className="mb-3 rounded bg-sky-50 p-2 text-xs text-sky-800">Peran menentukan apa yang boleh dilakukan tiap user. Tidak ada peran yang dikunci di kode — semua diatur di sini. Selalu ada 1 user <b>⭐ SUPERADMIN</b> yang tak bisa dihapus/dinonaktifkan. Anda hanya bisa memberikan izin yang Anda sendiri punya, dan tidak bisa mengubah izin peran Anda sendiri.</p>
      <ErrorBox error={a.error || q.error} />
      <div className="overflow-x-auto rounded border border-slate-300 bg-white">
        <table className="sheet w-full border-collapse">
          <thead><tr><th>Peran</th><th>Izin</th><th>Dipakai</th><th>Aksi</th></tr></thead>
          <tbody>
            {roles.map((r) => (
              <tr key={r.id}>
                <td className="font-medium">{r.name}{r.id === user.role_id && <span className="ml-1 text-[11px] text-slate-500">(peran Anda)</span>}</td>
                <td className="text-xs text-slate-600">{r.perms.length ? r.perms.map((p) => PERM_LABEL[p]?.split(' (')[0] || p).join(', ') : <span className="text-slate-400">—</span>}</td>
                <td className="text-center">{r.users}</td>
                <td className="space-x-2">
                  <button className="text-sky-700 underline disabled:text-slate-300 disabled:no-underline" onClick={() => open(r)} disabled={r.id === user.role_id} title={r.id === user.role_id ? 'Tidak bisa mengubah peran sendiri' : ''}>edit</button>
                  <button className="text-red-600 underline disabled:text-slate-300 disabled:no-underline" onClick={() => remove(r)} disabled={r.users > 0 || r.id === user.role_id} title={r.users > 0 ? 'Masih dipakai user' : ''}>hapus</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && (
        <Modal title={edit.id ? `Edit peran: ${edit.name}` : 'Tambah peran'} onClose={() => setEdit(null)} wide>
          <form onSubmit={save} className="space-y-3">
            <Field label="Nama peran"><input className="inp" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required maxLength={40} /></Field>
            <div>
              <div className="mb-1 text-sm font-medium">Izin</div>
              <p className="mb-2 text-xs text-slate-500">Centang akses per area. Izin invoice/pembayaran/penyesuaian/master mencakup <b>buat · ubah · hapus sekaligus</b> (satu paket — belum bisa dipisah). Kolom <b>Authorize</b> = hak menyetujui di alur persetujuan; tanpa itu, dokumen yang dibuat harus di‑ACC atasan. Anda hanya bisa memberi izin yang Anda sendiri punya.</p>
              <PermMatrix allPerms={allPerms} selected={edit.perms} mine={perms} toggle={toggle} />
            </div>
            <ErrorBox error={a.error} />
            <button className="btn-primary" disabled={a.busy}>Simpan</button>
          </form>
        </Modal>
      )}
    </div>
  );
}
