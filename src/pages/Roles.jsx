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
              <div className="grid gap-1.5 sm:grid-cols-2">
                {allPerms.map((p) => {
                  const canGrant = perms[p]; // (a) hanya izin yang Anda punya yang bisa diberikan
                  return (
                    <label key={p} className={`flex items-start gap-2 rounded border p-2 text-sm ${canGrant ? 'border-slate-200' : 'border-slate-100 bg-slate-50 text-slate-400'}`} title={canGrant ? '' : 'Anda sendiri tidak punya izin ini, jadi tidak bisa memberikannya'}>
                      <input type="checkbox" className="mt-0.5" checked={edit.perms.has(p)} disabled={!canGrant} onChange={() => toggle(p)} />
                      <span><b>{p}</b> — {PERM_LABEL[p] || p}</span>
                    </label>
                  );
                })}
              </div>
            </div>
            <ErrorBox error={a.error} />
            <button className="btn-primary" disabled={a.busy}>Simpan</button>
          </form>
        </Modal>
      )}
    </div>
  );
}
