import React from 'react';
import { get, post, put, del } from '../api';
import { useConfirm } from '../lib/confirm';
import { ErrorBox, Field, Modal, PageTitle, useAction, useAuth, useLoad } from '../components/ui';

// v5.5.0 — matriks izin GRANULAR. Kolom = aksi; baris = fitur, dikelompokkan per modul.
// Katalog (modul→fitur→aksi yang berlaku) datang dari server (GET /roles .catalog) agar selalu sinkron backend.
const ACTIONS = [['view', 'View'], ['insert', 'Insert'], ['update', 'Update'], ['delete', 'Delete'], ['approve', 'Approve'], ['release', 'Release']];

// Ikon aksi (inline SVG, tanpa dependensi) untuk daftar peran.
const IconEdit = () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>);
const IconTrash = () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden="true"><path d="M3 6h18" /><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /><path d="m6 6 1 14a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-14" /></svg>);

// Matriks izin: baris fitur × kolom aksi. Hanya aksi yang berlaku untuk fitur yang bisa dicentang.
function PermMatrix({ catalog, selected, mine, toggle }) {
  const Cell = ({ perm }) => {
    const canGive = mine[perm];
    const on = selected.has(perm);
    return (
      <input type="checkbox" checked={on} disabled={!canGive}
        title={canGive ? '' : 'Anda sendiri tidak punya izin ini, jadi tidak bisa memberikannya'}
        className={canGive ? 'h-4 w-4 cursor-pointer accent-brand-600' : 'h-4 w-4 cursor-not-allowed opacity-30'}
        onChange={() => toggle(perm)} />
    );
  };
  // Centang/hapus seluruh baris sekaligus (hanya aksi yang berlaku & yang boleh diberi).
  const rowAll = (key, acts) => acts.map((a) => `${key}.${a}`).filter((p) => mine[p]);
  const rowOn = (ps) => ps.length > 0 && ps.every((p) => selected.has(p));
  return (
    <div className="overflow-x-auto rounded border border-slate-300">
      <table className="w-full border-collapse text-sm">
        <thead className="bg-slate-50 text-xs text-slate-600">
          <tr>
            <th className="p-2 text-left">Fitur</th>
            {ACTIONS.map(([a, lbl]) => <th key={a} className="p-2 text-center">{lbl}</th>)}
            <th className="p-2 text-center">Semua</th>
          </tr>
        </thead>
        <tbody>
          {catalog.map(([mod, feats]) => (
            <React.Fragment key={mod}>
              <tr className="border-t border-slate-200 bg-slate-100/70">
                <td colSpan={ACTIONS.length + 2} className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">{mod}</td>
              </tr>
              {feats.map(([key, label, acts, detail]) => {
                const all = rowAll(key, acts);
                return (
                  <tr key={key} className="border-t border-slate-100 align-top">
                    <td className="p-2">
                      <div className="font-medium">{label}</div>
                      {detail && <div className="text-[11px] text-slate-500">{detail}</div>}
                    </td>
                    {ACTIONS.map(([a]) => (
                      <td key={a} className="p-2 text-center">
                        {acts.includes(a) ? <Cell perm={`${key}.${a}`} /> : <span className="text-slate-200">·</span>}
                      </td>
                    ))}
                    <td className="p-2 text-center">
                      <input type="checkbox" className="h-4 w-4 cursor-pointer accent-brand-600 disabled:cursor-not-allowed disabled:opacity-30"
                        checked={rowOn(all)} disabled={!all.length}
                        title={all.length ? 'Centang/hapus semua aksi di baris ini' : 'Tidak ada aksi yang bisa Anda beri'}
                        onChange={() => { const on = rowOn(all); all.forEach((p) => toggle(p, !on)); }} />
                    </td>
                  </tr>
                );
              })}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function RolesPage() {
  const { user, perms } = useAuth();
  const q = useLoad(() => get('/roles'), []);
  const catalog = q.data?.catalog || [];
  const roles = q.data?.roles || [];
  const [edit, setEdit] = React.useState(null); // { id?, name, perms:Set }
  const a = useAction();
  const confirm = useConfirm();

  if (!perms['peran.view']) return <ErrorBox error={{ message: 'Anda tidak punya akses ke kelola peran' }} />;

  // Ringkasan izin per MODUL untuk daftar peran: chip "Modul N" (N = jumlah aksi yang diberikan di modul itu).
  const featMod = {};
  for (const [mod, feats] of catalog) for (const [key] of feats) featMod[key] = mod;
  const moduleOrder = catalog.map(([mod]) => mod);
  const byModule = (ps) => {
    const cnt = {};
    for (const p of ps) { const m = featMod[p.split('.')[0]]; if (m) cnt[m] = (cnt[m] || 0) + 1; }
    return moduleOrder.filter((m) => cnt[m]).map((m) => [m, cnt[m]]);
  };

  const open = (r) => setEdit(r ? { id: r.id, name: r.name, perms: new Set(r.perms) } : { name: '', perms: new Set() });
  const toggle = (p, force) => setEdit((e) => {
    const s = new Set(e.perms);
    const want = force === undefined ? !s.has(p) : force;
    want ? s.add(p) : s.delete(p);
    return { ...e, perms: s };
  });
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
      <PageTitle right={perms['peran.insert'] && <button className="btn-primary" onClick={() => open(null)}>+ Peran</button>}>Master Peran (Role)</PageTitle>
      <p className="mb-3 rounded bg-sky-50 p-2 text-xs text-sky-800">Peran menentukan apa yang boleh dilakukan tiap user, per fitur dan per aksi (<b>View·Insert·Update·Delete·Approve·Release</b>). Tidak ada peran yang dikunci di kode. Selalu ada 1 user <b>⭐ SUPERADMIN</b> yang tak bisa dihapus/dinonaktifkan. Anda hanya bisa memberikan izin yang Anda sendiri punya, dan tidak bisa mengubah izin peran Anda sendiri.</p>
      <ErrorBox error={a.error || q.error} />
      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
        <table className="w-full table-fixed border-collapse text-sm">
          <colgroup><col className="w-44" /><col /><col className="w-20" /><col className="w-24" /></colgroup>
          <thead>
            <tr className="bg-slate-50 text-left text-xs text-slate-500 dark:bg-slate-900/40 dark:text-slate-400">
              <th className="px-3 py-2 font-medium">Peran</th>
              <th className="px-3 py-2 font-medium">Izin per modul</th>
              <th className="px-3 py-2 text-center font-medium">Dipakai</th>
              <th className="px-3 py-2 text-center font-medium">Aksi</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
            {roles.map((r) => {
              const mods = byModule(r.perms);
              const mine = r.id === user.role_id;
              return (
                <tr key={r.id} className="align-middle">
                  <td className="px-3 py-2.5">
                    <div className="font-medium text-slate-800 dark:text-slate-100">{r.name}</div>
                    {mine && <div className="text-[11px] text-slate-400">(peran Anda)</div>}
                  </td>
                  <td className="px-3 py-2.5">
                    {mods.length ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {mods.map(([m, c]) => (
                          <span key={m} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                            {m}<span className="font-medium text-slate-400">{c}</span>
                          </span>
                        ))}
                        <span className="text-[11px] text-slate-400">· {r.perms.length} izin</span>
                      </div>
                    ) : <span className="text-slate-400">—</span>}
                  </td>
                  <td className="px-3 py-2.5 text-center tabular-nums">{r.users}</td>
                  <td className="px-3 py-2.5">
                    <div className="flex justify-center gap-1.5">
                      <button type="button" aria-label="Edit peran" title={mine ? 'Tidak bisa mengubah peran sendiri' : 'Edit'} onClick={() => open(r)} disabled={!perms['peran.update'] || mine}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-300 text-sky-700 transition enabled:hover:bg-slate-50 disabled:border-slate-200 disabled:text-slate-300 dark:border-slate-600 dark:text-sky-400 dark:enabled:hover:bg-slate-700 dark:disabled:border-slate-700 dark:disabled:text-slate-600"><IconEdit /></button>
                      <button type="button" aria-label="Hapus peran" title={r.users > 0 ? 'Masih dipakai user' : mine ? 'Tidak bisa menghapus peran sendiri' : 'Hapus'} onClick={() => remove(r)} disabled={!perms['peran.delete'] || r.users > 0 || mine}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-300 text-red-600 transition enabled:hover:bg-red-50 disabled:border-slate-200 disabled:text-slate-300 dark:border-slate-600 dark:text-red-400 dark:enabled:hover:bg-slate-700 dark:disabled:border-slate-700 dark:disabled:text-slate-600"><IconTrash /></button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {edit && (
        <Modal title={edit.id ? `Edit peran: ${edit.name}` : 'Tambah peran'} onClose={() => setEdit(null)} wide>
          <form onSubmit={save} className="space-y-3">
            <Field label="Nama peran"><input className="inp" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required maxLength={40} /></Field>
            <div>
              <div className="mb-1 text-sm font-medium">Izin per fitur</div>
              <p className="mb-2 text-xs text-slate-500">Centang aksi yang boleh. <b>Approve</b> = persetujuan Manager, <b>Release</b> = validasi & kunci CEO (hanya berlaku di Penjualan, Pembelian, dan Release Penyesuaian untuk write-off besar). Titik (·) berarti aksi itu tidak berlaku untuk fitur tersebut. Kotak yang redup = izin yang Anda sendiri tidak punya, jadi tak bisa diberikan.</p>
              <PermMatrix catalog={catalog} selected={edit.perms} mine={perms} toggle={toggle} />
            </div>
            <ErrorBox error={a.error} />
            <button className="btn-primary" disabled={a.busy}>Simpan</button>
          </form>
        </Modal>
      )}
    </div>
  );
}
