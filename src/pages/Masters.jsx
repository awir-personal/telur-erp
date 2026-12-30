import React, { useEffect, useState } from 'react';
import { get, post, put, del, qs } from '../api';
import { ErrorBox, Field, Modal, NumInput, PageTitle, useAction, useAuth, useLoad } from '../components/ui';
import { useConfirm } from '../lib/confirm';
import { qty } from '../format';
import WipeData from './WipeData';

export default function MastersPage() {
  const { company, user, perms } = useAuth();
  const showMap = company && company.code !== 'APG'; // Pemetaan APG→GTA hanya relevan di perusahaan GTA
  // v5.5.0: tiap tab master disaring izin granular 'view'-nya.
  const tabs = [
    perms['customer.view'] && ['customer', 'Customer'],
    perms['supplier.view'] && ['supplier', 'Supplier'],
    perms['barang.view'] && ['items', 'Barang'],
    perms['satuan.view'] && ['satuan', 'Satuan'],
    showMap && perms['pemetaan.view'] && ['mapping', 'Pemetaan APG→GTA'],
    user?.is_superadmin && ['wipe', '⚠ Wipe Data'],
  ].filter(Boolean);
  const [tab, setTab] = useState(null);
  const cur = tabs.some(([k]) => k === tab) ? tab : tabs[0]?.[0];
  return (
    <div>
      <PageTitle>Master Data</PageTitle>
      {!tabs.length && <p className="text-sm text-slate-500">Anda tidak punya akses ke data master.</p>}
      <div className="mb-3 flex gap-1 overflow-x-auto border-b">
        {tabs.map(([k, v]) => <button key={k} className={`whitespace-nowrap px-3 py-1.5 text-sm ${cur === k ? 'border-b-2 border-brand-600 font-semibold' : 'text-slate-600'}`} onClick={() => setTab(k)}>{v}</button>)}
      </div>
      {(cur === 'customer' || cur === 'supplier') && <Parties key={cur} kind={cur} />}
      {cur === 'items' && <Items />}
      {cur === 'units' && <Units />}
      {cur === 'mapping' && <SaleMapping />}
      {cur === 'wipe' && <WipeData />}
    </div>
  );
}

const Active = ({ v }) => (v ? <span className="text-green-700">Aktif</span> : <span className="text-slate-400">Nonaktif</span>);

function Parties({ kind }) {
  const { perms } = useAuth();
  const list = useLoad(() => get('/parties' + qs({ kind })), [kind]);
  const [edit, setEdit] = useState(null);
  const [q, setQ] = useState('');
  const rows = (list.data || []).filter((p) => p.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div>
      <div className="mb-2 flex flex-wrap gap-2">
        <input className="inp max-w-xs" placeholder="Cari nama" value={q} onChange={(e) => setQ(e.target.value)} />
        {perms[`${kind}.insert`] && <button className="btn-primary" onClick={() => setEdit({ kind, name: '', phone: '', address: '', term_days: 30, price_rule: '', notes: '', active: 1 })}>+ {kind === 'customer' ? 'Customer' : 'Supplier'}</button>}
      </div>
      <ErrorBox error={list.error} />
      <div className="overflow-x-auto rounded border border-slate-300 bg-white">
        <table className="sheet w-full border-collapse">
          <thead><tr><th>Nama</th><th>Telepon</th><th>Termin (hari)</th>{kind === 'customer' && <th>Aturan harga</th>}<th>Catatan</th><th>Status</th></tr></thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id} className={perms[`${kind}.update`] ? 'cursor-pointer hover:bg-sky-50' : ''} onClick={() => perms[`${kind}.update`] && setEdit(p)}>
                <td className="font-medium">{p.name}{p.gta_purchase ? <span className="ml-1 rounded bg-teal-100 px-1 text-[10px] font-semibold text-teal-800" title="Penjualan ke customer ini = pembelian PT GTA dari APG">GTA</span> : null}{p.hh_branch ? <span className="ml-1 rounded bg-orange-100 px-1 text-[10px] font-semibold text-orange-800" title="Cabang Hari-Hari">HH</span> : null}</td><td>{p.phone}</td><td className="text-right">{p.term_days}</td>
                {kind === 'customer' && <td className="max-w-[260px] truncate">{p.price_rule}</td>}
                <td className="max-w-[260px] truncate">{p.notes}</td><td><Active v={p.active} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && <PartyForm p={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); list.reload(); }} />}
    </div>
  );
}

function PartyForm({ p, onClose, onSaved }) {
  const { company } = useAuth();
  const [f, setF] = useState(p);
  const [prices, setPrices] = useState([]);
  const items = useLoad(() => get('/items'), []);
  const units = useLoad(() => get('/units'), []);
  const a = useAction();
  const isCust = p.kind === 'customer';
  useEffect(() => { if (p.id) get(`/parties/${p.id}/prices`).then((rows) => setPrices(rows.map((r) => ({ ...r, key: r.id }))), a.setError); }, [p.id]); // eslint-disable-line
  const save = (e) => {
    e.preventDefault();
    a.run(async () => {
      const r = p.id ? (await put(`/parties/${p.id}`, f), { id: p.id }) : await post('/parties', f);
      if (isCust) await put(`/parties/${r.id}/prices`, { prices: prices.filter((x) => x.item_id && x.unit_id && x.price !== '') });
      onSaved();
    });
  };
  const setPrice = (i, patch) => setPrices(prices.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <Modal title={`${p.id ? 'Edit' : 'Tambah'} ${isCust ? 'customer' : 'supplier'}`} onClose={onClose} wide={isCust}>
      <form onSubmit={save} className="space-y-3">
        <div className="grid grid-cols-2 gap-2">
          <Field label="Nama" className="col-span-2"><input className="inp" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
          <Field label="Telepon"><input className="inp" value={f.phone || ''} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="Termin bayar (hari)"><NumInput value={f.term_days} onChange={(v) => setF({ ...f, term_days: v })} /></Field>
          <Field label="Alamat" className="col-span-2"><input className="inp" value={f.address || ''} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
          {isCust && company?.code === 'APG' && (
            <label className="col-span-2 flex items-start gap-2 rounded border border-teal-200 bg-teal-50 p-2 text-sm dark:border-teal-900 dark:bg-teal-950/40">
              <input type="checkbox" className="mt-0.5" checked={!!f.gta_purchase} onChange={(e) => setF({ ...f, gta_purchase: e.target.checked })} />
              <span><b>Pembelian GTA</b> — penjualan APG ke customer ini diakui sebagai pembelian PT GTA dari APG / Farm (mis. Angel, Adi, Adi D, Potteria Restaurant)</span>
            </label>
          )}
          {isCust && company && company.code !== 'APG' && (
            <label className="col-span-2 flex items-start gap-2 rounded border border-orange-200 bg-orange-50 p-2 text-sm dark:border-orange-900 dark:bg-orange-950/40">
              <input type="checkbox" className="mt-0.5" checked={!!f.hh_branch} onChange={(e) => setF({ ...f, hh_branch: e.target.checked })} />
              <span><b>Cabang Hari-Hari</b> — import sheet memakai rumus Hari-Hari (kirim = kg + 2% + susut, tagihan − 0,25%); di Export ESB Sales customer = "Hari - Hari Swalayan", nama ini jadi cabang di Additional Info</span>
            </label>
          )}
          {isCust && <Field label="Aturan harga khusus (teks bebas, tampil saat buat invoice)" className="col-span-2"><textarea className="inp" rows={2} value={f.price_rule || ''} onChange={(e) => setF({ ...f, price_rule: e.target.value })} placeholder="mis. harga curah = harga pasar − 500, ambil ≥ 500 kg" /></Field>}
          <Field label="Catatan" className="col-span-2"><input className="inp" value={f.notes || ''} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(f.active)} onChange={(e) => setF({ ...f, active: e.target.checked ? 1 : 0 })} /> Aktif</label>
        </div>
        {isCust && (
          <div className="rounded border p-2">
            <div className="mb-1 flex items-center justify-between"><b className="text-sm">Harga khusus</b><button type="button" className="btn-ghost py-1 text-xs" onClick={() => setPrices([...prices, { key: Math.random(), item_id: '', unit_id: '', price: '', note: '' }])}>+ Harga</button></div>
            <p className="mb-2 text-xs text-slate-500">Terisi otomatis saat membuat invoice, tapi harga tetap bisa diketik bebas.</p>
            {prices.map((x, i) => (
              <div key={x.key} className="mb-1 grid grid-cols-12 gap-1">
                <select className="inp col-span-4" value={x.item_id} onChange={(e) => setPrice(i, { item_id: Number(e.target.value) })}><option value="">barang</option>{(items.data || []).map((it) => <option key={it.id} value={it.id}>{it.name}</option>)}</select>
                <select className="inp col-span-2" value={x.unit_id} onChange={(e) => setPrice(i, { unit_id: Number(e.target.value) })}><option value="">satuan</option>{(units.data || []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
                <div className="col-span-2"><NumInput value={x.price} onChange={(v) => setPrice(i, { price: v })} /></div>
                <input className="inp col-span-3" placeholder="catatan" value={x.note || ''} onChange={(e) => setPrice(i, { note: e.target.value })} />
                <button type="button" className="col-span-1 text-red-600" onClick={() => setPrices(prices.filter((_, j) => j !== i))}>×</button>
              </div>
            ))}
          </div>
        )}
        <ErrorBox error={a.error} />
        <div className="flex gap-2"><button className="btn-primary" disabled={a.busy}>Simpan</button><button type="button" className="btn-ghost" onClick={onClose}>Batal</button></div>
      </form>
    </Modal>
  );
}

// Fase C — Pemetaan customer APG → customer PENJUALAN GTA. Dipakai saat "Tarik dari APG" untuk membuat draft penjualan GTA.
function SaleMapping() {
  const { perms } = useAuth();
  const q = useLoad(() => get('/gta/sale-mapping'), []);
  const a = useAction();
  const confirm = useConfirm();
  const [add, setAdd] = useState(null); // { apg_party_id, mode:'pick'|'new', gta_party_id, gtaName }
  const d = q.data;
  const save = (e) => {
    e.preventDefault();
    a.run(async () => {
      const body = { apg_party_id: Number(add.apg_party_id) };
      if (add.mode === 'new') body.gta_party_name = add.gtaName;
      else body.gta_party_id = Number(add.gta_party_id);
      await post('/gta/sale-mapping', body);
      setAdd(null); q.reload();
    });
  };
  const remove = (m) => a.run(async () => {
    if (!await confirm(`Hapus pemetaan ${m.apg_name} → ${m.gta_name}?`, { confirmLabel: 'Hapus' })) return;
    await del(`/gta/sale-mapping/${m.id}`); q.reload();
  });
  return (
    <div>
      <p className="mb-3 rounded bg-sky-50 p-2 text-xs text-sky-800">Saat <b>Tarik dari APG</b>, selain nota pembelian GTA dari APG / Farm, tiap penjualan APG ke customer di kiri juga dibuatkan <b>draft penjualan GTA</b> ke customer di kanan (barang & jumlah sama, <b>harga jual kosong</b> → isi manual, lalu lewat alur persetujuan). Satu customer APG → satu customer GTA.</p>
      <ErrorBox error={a.error || q.error} />
      {perms['pemetaan.insert'] && <button className="btn-primary mb-2" onClick={() => setAdd({ apg_party_id: '', mode: 'pick', gta_party_id: '', gtaName: '' })}>+ Pemetaan</button>}
      <div className="overflow-x-auto rounded border border-slate-300 bg-white">
        <table className="sheet w-full border-collapse">
          <thead><tr><th>Customer APG (jual ke)</th><th></th><th>Customer penjualan GTA</th>{perms['pemetaan.delete'] && <th>Aksi</th>}</tr></thead>
          <tbody>
            {!(d?.mappings?.length) && <tr><td colSpan={perms['pemetaan.delete'] ? 4 : 3} className="p-3 text-center text-slate-500">Belum ada pemetaan.</td></tr>}
            {(d?.mappings || []).map((m) => (
              <tr key={m.id}>
                <td className="font-medium">{m.apg_name}</td>
                <td className="text-center text-slate-400">→</td>
                <td className="font-medium">{m.gta_name}</td>
                {perms['pemetaan.delete'] && <td><button className="text-red-600 underline" onClick={() => remove(m)} disabled={a.busy}>hapus</button></td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {add && (
        <Modal title="Tambah pemetaan APG→GTA" onClose={() => setAdd(null)}>
          <form onSubmit={save} className="space-y-3">
            <Field label="Customer APG (yang dijual APG)">
              <select className="inp" value={add.apg_party_id} onChange={(e) => setAdd({ ...add, apg_party_id: e.target.value })} required>
                <option value="">— pilih customer APG —</option>
                {(d?.apgCustomers || []).map((c) => <option key={c.id} value={c.id}>{c.name}{c.gta_purchase ? ' (Pembelian GTA)' : ''}</option>)}
              </select>
            </Field>
            <Field label="Customer penjualan GTA (tujuan)">
              <div className="mb-1 flex gap-3 text-sm">
                <label className="flex items-center gap-1"><input type="radio" checked={add.mode === 'pick'} onChange={() => setAdd({ ...add, mode: 'pick' })} /> Pilih yang ada</label>
                <label className="flex items-center gap-1"><input type="radio" checked={add.mode === 'new'} onChange={() => setAdd({ ...add, mode: 'new' })} /> Buat baru</label>
              </div>
              {add.mode === 'pick'
                ? <select className="inp" value={add.gta_party_id} onChange={(e) => setAdd({ ...add, gta_party_id: e.target.value })} required><option value="">— pilih customer GTA —</option>{(d?.gtaCustomers || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                : <input className="inp" value={add.gtaName} onChange={(e) => setAdd({ ...add, gtaName: e.target.value })} placeholder="mis. PT Agrinesia Raya" required />}
            </Field>
            <ErrorBox error={a.error} />
            <div className="flex gap-2"><button className="btn-primary" disabled={a.busy}>Simpan</button><button type="button" className="btn-ghost" onClick={() => setAdd(null)}>Batal</button></div>
          </form>
        </Modal>
      )}
    </div>
  );
}

function Items() {
  const { perms } = useAuth();
  const list = useLoad(() => get('/items'), []);
  const units = useLoad(() => get('/units'), []);
  const [edit, setEdit] = useState(null);
  const a = useAction();
  const save = (e) => { e.preventDefault(); a.run(async () => { edit.id ? await put(`/items/${edit.id}`, edit) : await post('/items', edit); setEdit(null); list.reload(); }); };
  return (
    <div>
      {perms['barang.insert'] && <button className="btn-primary mb-2" onClick={() => setEdit({ name: '', default_unit_id: units.data?.[0]?.id || '', sort_order: 100, active: 1 })}>+ Barang</button>}
      <ErrorBox error={list.error} />
      <div className="overflow-x-auto rounded border border-slate-300 bg-white">
        <table className="sheet w-full border-collapse">
          <thead><tr><th>Urutan kolom</th><th>Nama barang (keterangan grade)</th><th>Satuan default</th><th>Status</th></tr></thead>
          <tbody>{(list.data || []).map((it) => (
            <tr key={it.id} className={perms['barang.update'] ? 'cursor-pointer hover:bg-sky-50' : ''} onClick={() => perms['barang.update'] && setEdit(it)}>
              <td className="text-right">{it.sort_order}</td><td className="font-medium">{it.name}</td><td>{it.unit_name}</td><td><Active v={it.active} /></td>
            </tr>))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-slate-500">Setiap barang aktif jadi satu pasang kolom (Qty, Harga) di tampilan Penjualan, diurutkan menurut "Urutan kolom".</p>
      {edit && (
        <Modal title={edit.id ? 'Edit barang' : 'Tambah barang'} onClose={() => setEdit(null)}>
          <form onSubmit={save} className="space-y-3">
            <Field label="Nama"><input className="inp" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required /></Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Satuan default"><select className="inp" value={edit.default_unit_id} onChange={(e) => setEdit({ ...edit, default_unit_id: Number(e.target.value) })}>{(units.data || []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
              <Field label="Urutan kolom"><NumInput value={edit.sort_order} onChange={(v) => setEdit({ ...edit, sort_order: v })} /></Field>
            </div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(edit.active)} onChange={(e) => setEdit({ ...edit, active: e.target.checked ? 1 : 0 })} /> Aktif</label>
            <ErrorBox error={a.error} />
            <button className="btn-primary" disabled={a.busy}>Simpan</button>
          </form>
        </Modal>
      )}
    </div>
  );
}

function Units() {
  const { perms } = useAuth();
  const list = useLoad(() => get('/units'), []);
  const [edit, setEdit] = useState(null);
  const a = useAction();
  const save = (e) => { e.preventDefault(); a.run(async () => { edit.id ? await put(`/units/${edit.id}`, edit) : await post('/units', edit); setEdit(null); list.reload(); }); };
  return (
    <div>
      {perms['satuan.insert'] && <button className="btn-primary mb-2" onClick={() => setEdit({ name: '', kg_per_unit: '', active: 1 })}>+ Satuan</button>}
      <ErrorBox error={list.error} />
      <div className="overflow-x-auto rounded border border-slate-300 bg-white">
        <table className="sheet w-full border-collapse">
          <thead><tr><th>Satuan</th><th>Setara kg (rata-rata)</th><th>Status</th></tr></thead>
          <tbody>{(list.data || []).map((u) => (
            <tr key={u.id} className={perms['satuan.update'] ? 'cursor-pointer hover:bg-sky-50' : ''} onClick={() => perms['satuan.update'] && setEdit({ ...u, kg_per_unit: u.kg_per_unit ?? '' })}>
              <td className="font-medium">{u.name}</td><td className="text-right">{u.kg_per_unit == null ? '—' : `${qty(u.kg_per_unit)} kg`}</td><td><Active v={u.active} /></td>
            </tr>))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-slate-500">Konversi kg dipakai untuk info "≈ kg" dan laporan stok. Kalau berat sebenarnya beda, ketik langsung dalam kg di invoice.</p>
      {edit && (
        <Modal title={edit.id ? 'Edit satuan' : 'Tambah satuan'} onClose={() => setEdit(null)}>
          <form onSubmit={save} className="space-y-3">
            <Field label="Nama satuan"><input className="inp" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required /></Field>
            <Field label="Setara berapa kg (kosongkan bila tidak tetap, mis. butir/peti)"><NumInput value={edit.kg_per_unit} onChange={(v) => setEdit({ ...edit, kg_per_unit: v })} /></Field>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(edit.active)} onChange={(e) => setEdit({ ...edit, active: e.target.checked ? 1 : 0 })} /> Aktif</label>
            <ErrorBox error={a.error} />
            <button className="btn-primary" disabled={a.busy}>Simpan</button>
          </form>
        </Modal>
      )}
    </div>
  );
}

