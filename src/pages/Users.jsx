import React, { useState } from 'react';
import { get, post, put } from '../api';
import { useConfirm } from '../lib/confirm';
import { ErrorBox, Field, Modal, PageTitle, useAction, useAuth, useLoad } from '../components/ui';

export default function UsersPage() {
  const { user, perms } = useAuth();
  const list = useLoad(() => get('/users'), []);
  const rolesQ = useLoad(() => get('/roles'), []);
  const cosQ = useLoad(() => get('/companies'), []);
  const roles = rolesQ.data?.roles || [];
  const companies = cosQ.data?.companies || [];
  const [edit, setEdit] = useState(null);
  const [pinShown, setPinShown] = useState(null); // {name, pin}
  const a = useAction();
  const confirm = useConfirm();

  if (!perms['user.view']) return <ErrorBox error={{ message: 'Anda tidak punya akses ke kelola user' }} />;
  const canIns = perms['user.insert'];
  const canUpd = perms['user.update'];

  // Peran bisa BERBEDA tiap perusahaan. edit.roles = { <company_id>: role_id }.
  const rolesFor = (u) => Object.fromEntries(companies.map((c) => [c.id, u.companyRoles?.[c.id]?.role_id ?? u.role_id ?? roles[0]?.id]));
  const addUser = () => setEdit({ name: '', roles: Object.fromEntries(companies.map((c) => [c.id, roles[0]?.id])), active: 1 });
  const openEdit = (u) => setEdit({ ...u, roles: rolesFor(u) });
  const save = (e) => {
    e.preventDefault();
    a.run(async () => {
      const body = { name: edit.name, roles: edit.roles, active: edit.active };
      if (edit.id) await put(`/users/${edit.id}`, body);
      else { const r = await post('/users', body); setPinShown({ name: edit.name, pin: r.tempPin }); }
      setEdit(null); list.reload();
    });
  };
  const reset = (u) => a.run(async () => {
    if (!await confirm(`Reset PIN ${u.name}? PIN lama langsung tidak berlaku dan sesi ${u.name} di semua perangkat diputus.`, { confirmLabel: 'Reset PIN' })) return;
    const r = await post(`/users/${u.id}/reset-pin`);
    setPinShown({ name: u.name, pin: r.tempPin });
    list.reload();
  });

  return (
    <div>
      <PageTitle right={canIns && <button className="btn-primary" onClick={addUser} disabled={!roles.length || !companies.length}>+ User</button>}>Master User</PageTitle>
      <p className="mb-3 rounded bg-amber-50 p-2 text-xs text-amber-800">PIN disimpan terenkripsi satu arah: tidak ada yang bisa melihat PIN siapa pun, termasuk master. Master bisa <b>reset PIN</b>. Sistem lalu membuat PIN sementara yang tampil sekali, dan user wajib menggantinya saat login. Satu user bisa punya <b>peran berbeda tiap perusahaan</b>. Izin tiap peran diatur di menu <b>Peran</b>.</p>
      <ErrorBox error={a.error || list.error || rolesQ.error || cosQ.error} />
      <div className="overflow-x-auto rounded border border-slate-300 bg-white">
        <table className="sheet w-full border-collapse">
          <thead><tr><th>Nama</th><th>Peran per perusahaan</th><th>Status</th><th>PIN</th><th>Aksi</th></tr></thead>
          <tbody>
            {(list.data || []).map((u) => (
              <tr key={u.id}>
                <td className="font-medium">{u.name}{u.id === user.id && ' (Anda)'}{u.is_superadmin ? <span className="ml-1 rounded bg-amber-100 px-1 text-[11px] font-semibold text-amber-800" title="SUPERADMIN: tidak bisa dihapus/dinonaktifkan">⭐ SUPERADMIN</span> : null}</td>
                <td className="text-xs">{companies.length
                  ? companies.map((c) => <div key={c.id}><span className="text-slate-400">{c.code}:</span> {u.companyRoles?.[c.id]?.role_name || u.role_name || '—'}</div>)
                  : (u.role_name || '—')}</td>
                <td>{u.active ? <span className="text-green-700">Aktif</span> : <span className="text-slate-400">Nonaktif</span>}{u.locked ? <span className="ml-1 text-red-600">· terkunci</span> : null}</td>
                <td>{u.must_change_pin ? <span className="text-amber-700">PIN sementara (belum diganti)</span> : 'PIN pribadi'}</td>
                <td className="space-x-2">
                  {canUpd ? <button className="text-sky-700 underline" onClick={() => openEdit(u)}>edit</button> : <span className="text-slate-400">—</span>}
                  {canUpd && u.id !== user.id && <button className="text-red-600 underline" onClick={() => reset(u)}>reset PIN</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && (
        <Modal title={edit.id ? `Edit ${edit.name}` : 'Tambah user'} onClose={() => setEdit(null)}>
          <form onSubmit={save} className="space-y-3">
            <Field label="Nama (dipakai untuk login)"><input className="inp" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required /></Field>
            <Field label="Peran per perusahaan">
              <div className="space-y-2">
                {companies.map((c) => (
                  <label key={c.id} className="flex items-center gap-2 text-sm">
                    <span className="w-32 shrink-0 text-slate-600 dark:text-slate-300">{c.code} · {c.display_name}</span>
                    <select className="inp" value={edit.roles?.[c.id] ?? ''} onChange={(e) => setEdit({ ...edit, roles: { ...edit.roles, [c.id]: Number(e.target.value) } })} required>
                      {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </select>
                  </label>
                ))}
              </div>
            </Field>
            <p className="text-xs text-slate-500">Izin peran diatur di menu <b>Peran</b>. Anda hanya bisa memberi peran yang izinnya tidak melebihi izin Anda sendiri.</p>
            {edit.id && (edit.is_superadmin
              ? <p className="rounded bg-amber-50 p-2 text-xs text-amber-800">⭐ SUPERADMIN tidak bisa dinonaktifkan. Perannya masih bisa diganti.</p>
              : <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(edit.active)} onChange={(e) => setEdit({ ...edit, active: e.target.checked ? 1 : 0 })} /> Aktif (nonaktif = tidak bisa login, sesinya langsung diputus)</label>)}
            {!edit.id && <p className="text-xs text-slate-500">PIN sementara akan dibuat otomatis dan ditampilkan sekali setelah disimpan.</p>}
            <ErrorBox error={a.error} />
            <button className="btn-primary" disabled={a.busy}>Simpan</button>
          </form>
        </Modal>
      )}
      {pinShown && (
        <Modal title="PIN sementara" onClose={() => setPinShown(null)}>
          <p className="text-sm">PIN sementara untuk <b>{pinShown.name}</b>:</p>
          <p className="my-3 text-center font-mono text-3xl tracking-[0.3em]">{pinShown.pin}</p>
          <p className="text-xs text-slate-600">Berikan langsung ke {pinShown.name}. PIN ini <b>tidak bisa dilihat lagi</b> setelah jendela ini ditutup. {pinShown.name} wajib menggantinya dengan PIN pribadi saat login pertama.</p>
          <button className="btn-primary mt-3 w-full" onClick={() => setPinShown(null)}>Sudah saya catat</button>
        </Modal>
      )}
    </div>
  );
}
