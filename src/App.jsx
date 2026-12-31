import React, { useCallback, useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { get, post, getToken, setToken, setUnauthorizedHandler, scheduleAutoLogout, getCompany, setCompany, getActAs, setActAs } from './api';
import { AuthCtx, Modal } from './components/ui';
import { ThemeToggle, formatVersion } from './lib/theme';
import { RELEASE_NOTES } from './lib/releaseNotes';
import { LoginPage, ForcedChangePin } from './pages/Login';
import InvoicesPage from './pages/Invoices';
import InvoiceForm from './pages/InvoiceForm';
import InvoiceDetail from './pages/InvoiceDetail';
import ReportsPage from './pages/Reports';
import MastersPage from './pages/Masters';
import UsersPage from './pages/Users';
import RolesPage from './pages/Roles';
import ApprovalsPage from './pages/Approvals';
import ImportPage from './pages/Import';
import SettingsPage from './pages/Settings';
import Dashboard from './pages/Dashboard';
import KasBank from './pages/KasBank';
import InvoicePrint from './pages/InvoicePrint';
import PanduanPage from './pages/Panduan';

const ROLE = { master: 'Master', admin: 'Admin', finance: 'Finance' };

// Versi di pojok kiri bawah, format vX.Y — sama seperti semua app lain.
// Dulu dibaca dari /api/version: server lama yang belum punya endpoint itu menjawab 401 → tampil "v?"
// dan bisa memicu logout. Sekarang versi ditanam saat build (vite.config.js → __APP_VERSION__).
// v5.16: badge bisa diklik → popup "Apa yang baru" (catatan versi sederhana). Titik halus muncul
// bila ada versi yang catatannya belum pernah dibuka user ini (disimpan di localStorage).
const SEEN_RELEASE_KEY = 'telur_erp_seen_release';
const latestRelease = RELEASE_NOTES[0]?.v || '';
const readSeenRelease = () => { try { return localStorage.getItem(SEEN_RELEASE_KEY) || ''; } catch { return ''; } };
export function VersionFooter() {
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(readSeenRelease);
  const hasNew = !!latestRelease && seen !== latestRelease;
  const openNotes = () => {
    setOpen(true);
    try { localStorage.setItem(SEEN_RELEASE_KEY, latestRelease); } catch { /* abaikan */ }
    setSeen(latestRelease);
  };
  return (
    <>
      <button type="button" onClick={openNotes} title="Lihat catatan versi"
        className="no-print fixed bottom-2 left-3 z-20 select-none text-[11px] text-slate-400 hover:text-slate-600 hover:underline dark:text-slate-600 dark:hover:text-slate-300">
        {formatVersion(__APP_VERSION__)}
        {hasNew && <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-brand-500 align-middle" aria-label="Ada catatan versi baru" />}
      </button>
      {open && (
        <Modal title="Apa yang baru" onClose={() => setOpen(false)}>
          <div className="max-h-[60vh] space-y-4 overflow-y-auto pr-1 text-sm">
            {RELEASE_NOTES.map((r) => (
              <div key={r.v}>
                <div className="flex items-baseline gap-2">
                  <span className="font-semibold text-slate-800">v{r.v}</span>
                  <span className="text-xs text-slate-500">{r.d}</span>
                </div>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-slate-700">
                  {r.notes.map((n, i) => <li key={i}>{n}</li>)}
                </ul>
              </div>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}

// v5.12 Indikator "siapa sedang online" di header. Heartbeat tiap 45 dtk ke /presence/ping (ping + ambil daftar
// sekaligus). State di memori server; semua user boleh melihat. companyId → kode via daftar perusahaan.
function OnlinePill({ companies, selfId }) {
  const [users, setUsers] = useState([]);
  useEffect(() => {
    let alive = true;
    const ping = () => post('/presence/ping').then((d) => alive && setUsers(d.users || []), () => {});
    ping();
    const t = setInterval(ping, 45000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const codeOf = (id) => companies.find((c) => c.id === id)?.code || '?';
  const ago = (s) => (s < 60 ? 'baru saja' : `${Math.round(s / 60)} mnt lalu`);
  const roleLabel = (r) => ROLE[r] || r || '';
  return (
    <details className="relative hidden sm:block">
      <summary className="flex cursor-pointer list-none items-center gap-1 rounded-md px-2 py-1 text-sm text-brand-100 transition-colors hover:bg-brand-600/50 hover:text-white" title="Yang sedang online — klik untuk lihat daftar">
        <span className="text-green-300">●</span>{users.length}
      </summary>
      <div className="absolute right-0 top-full z-30 mt-1 w-64 rounded-md border border-slate-200 bg-white p-2 text-slate-700 shadow-lg dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200">
        <div className="mb-1 border-b border-slate-100 pb-1 text-xs font-semibold text-slate-500 dark:border-slate-700 dark:text-slate-400">Sedang online ({users.length})</div>
        <ul className="max-h-72 space-y-1 overflow-y-auto text-sm">
          {!users.length && <li className="text-slate-400">—</li>}
          {users.map((u) => (
            <li key={u.id} className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate"><span className="mr-1 text-green-500">●</span>{u.name}{u.id === selfId ? ' (Anda)' : ''}{roleLabel(u.role) && <span className="ml-1 text-xs text-slate-400">{roleLabel(u.role)}</span>}</span>
              <span className="shrink-0 text-xs text-slate-400">{codeOf(u.companyId)} · {ago(u.secondsAgo)}</span>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}

export default function App() {
  const [me, setMe] = useState(undefined); // undefined = memuat, null = belum login
  const loadMe = useCallback(() => {
    if (!getToken()) return setMe(null);
    get('/auth/me').then(setMe, () => { setToken(null); setMe(null); });
  }, []);
  useEffect(() => {
    setUnauthorizedHandler(() => { setToken(null); setMe(null); });
    loadMe();
    scheduleAutoLogout(); // lanjutkan timer logout 00:00 WIB setelah refresh / buka ulang
  }, [loadMe]);
  const logout = async () => { try { await post('/auth/logout'); } catch { /* tetap keluar */ } setActAs(null); setToken(null); setMe(null); scheduleAutoLogout(); };
  // Fase A — switcher "Lihat sebagai" (khusus pembuat app / SUPERADMIN). Daftar user untuk diperankan.
  const [switchList, setSwitchList] = useState(null);
  useEffect(() => {
    if (!me || me.user.must_change_pin || !me.canSwitch) return;
    get('/auth/switch-users').then(setSwitchList, () => setSwitchList([]));
  }, [me]);
  const switchActAs = (idStr) => {
    const realId = me?.actingAs ? me.actingAs.by.id : me?.user.id;
    setActAs(!idStr || Number(idStr) === realId ? '' : idStr);
    window.location.assign('/'); // muat ulang semua data dari sudut pandang itu (ke menu pertama yang tersedia)
  };
  // v4.0 multi-perusahaan: daftar perusahaan + yang sedang aktif (dari server, sesuai header X-Company)
  const [cos, setCos] = useState(null);
  useEffect(() => {
    if (!me || me.user.must_change_pin) return;
    get('/companies').then(setCos, (e) => {
      if (e.status === 400 && getCompany()) { setCompany(null); window.location.reload(); } // perusahaan tersimpan sudah tidak ada
    });
  }, [me]);
  const switchCompany = (id) => { setCompany(id); window.location.assign('/'); }; // muat ulang semua data perusahaan itu

  if (me === undefined) return <div className="p-6 text-sm text-slate-500">Memuat…</div>;
  if (!me) return <><LoginPage onLogin={loadMe} /><VersionFooter /></>;
  if (me.user.must_change_pin) return <><ForcedChangePin onDone={loadMe} onLogout={logout} /><VersionFooter /></>;
  if (!cos) return <div className="p-6 text-sm text-slate-500">Memuat…</div>;
  const company = cos.companies.find((c) => c.id === cos.current) || cos.companies[0];
  const isGta = company.code === 'GTA';

  const p = me.perms;
  const sa = me.user.is_superadmin;
  // Menu mengikuti izin GRANULAR per-fitur (v5.5.0). Tiap menu tampil bila user punya izin 'view' fitur terkait.
  // Dashboard & Laporan kini ikut izin (admin tidak punya → tidak melihatnya).
  const links = [
    p['dashboard.view'] && ['/dashboard', 'Dashboard'],
    p['penjualan.view'] && ['/penjualan', 'Penjualan'],
    p['pembelian.view'] && ['/pembelian', 'Pembelian'],
    (p['uangmasuk.view'] || p['uangkeluar.view'] || p['kas.view'] || p['rekon.view'] || p['rekening.view']) && ['/kas', 'Kas & Bank'],
    p['laporan.view'] && ['/laporan', 'Laporan'],
    (p['penjualan.approve'] || p['pembelian.approve'] || p['penjualan.release'] || p['pembelian.release']) && ['/persetujuan', 'Persetujuan'],
    (p['customer.view'] || p['supplier.view'] || p['barang.view'] || p['satuan.view'] || p['pemetaan.view'] || sa) && ['/master', 'Master'],
    p['import.view'] && ['/import', 'Import'],
    p['user.view'] && ['/user', 'User'],
    p['peran.view'] && ['/peran', 'Peran'],
    ['/pengaturan', (p['pengaturan.view'] || p['backup.view']) ? 'Pengaturan' : 'Akun'],
    ['/panduan', 'Panduan'], // selalu tersedia untuk semua user
  ].filter(Boolean);

  return (
    <AuthCtx.Provider value={{ ...me, logout, company, can: (perm) => !!me.perms[perm] }}>
      <div className="flex min-h-screen flex-col">
        {/* warna header berbeda per perusahaan supaya tidak salah input ke APG / GTA */}
        <header className={`no-print flex items-center justify-between gap-2 px-4 py-3 text-white sm:px-6 ${isGta ? 'bg-teal-800' : 'bg-brand-700'}`}>
          <div className="flex min-w-0 items-center gap-3">
            <h1 className="text-lg font-semibold leading-tight">🥚 Telur ERP</h1>
            <label className="flex min-w-0 items-center gap-2" title="Perusahaan yang sedang dibuka - semua data & laporan hanya milik perusahaan ini">
              <span className="sr-only">Perusahaan</span>
              <select aria-label="Perusahaan" className="rounded-md border border-white/40 bg-white/15 px-2 py-1 text-sm font-semibold text-white [&>option]:text-slate-900" value={company.id} onChange={(e) => switchCompany(e.target.value)}>
                {cos.companies.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.display_name}</option>)}
              </select>
            </label>
          </div>
          <div className="flex items-center gap-1">
            {me.canSwitch && switchList && (
              <label className="hidden items-center gap-1 sm:flex" title="Lihat aplikasi dari sudut pandang user lain (hanya untuk pembuat aplikasi). Semua aksi tercatat sebagai user itu.">
                <span className="text-xs text-brand-100">👁</span>
                <select aria-label="Lihat sebagai" className="max-w-[9rem] rounded-md border border-white/40 bg-white/15 px-1.5 py-1 text-xs font-semibold text-white [&>option]:text-slate-900" value={getActAs() || ''} onChange={(e) => switchActAs(e.target.value)}>
                  <option value="">Diri sendiri</option>
                  {switchList.map((u) => <option key={u.id} value={u.id}>{u.name}{u.is_superadmin ? ' ⭐' : ''}</option>)}
                </select>
              </label>
            )}
            <span className="hidden px-2 text-right text-xs leading-tight text-brand-100 sm:block">
              <span className="block font-semibold text-white">{me.user.name}</span>{me.user.role_name || ROLE[me.user.role] || '-'}{me.user.is_superadmin ? ' ⭐' : ''}
            </span>
            <OnlinePill companies={cos.companies} selfId={me.actingAs ? me.actingAs.by.id : me.user.id} />
            <ThemeToggle />
            <button type="button" onClick={logout} className="rounded-md px-2 py-1 text-sm text-brand-100 transition-colors hover:bg-brand-600/50 hover:text-white">Keluar</button>
          </div>
        </header>
        {me.actingAs && (
          <div className="no-print flex items-center justify-between gap-2 bg-amber-400 px-4 py-1.5 text-sm font-medium text-amber-950 sm:px-6">
            <span>👁 Mode lihat sebagai <b>{me.actingAs.name}</b> — kamu ({me.actingAs.by.name}) sedang menguji sudut pandangnya. Setiap aksi tercatat sebagai {me.actingAs.name}.</span>
            <button type="button" onClick={() => switchActAs('')} className="shrink-0 rounded-md bg-amber-950/10 px-2 py-0.5 font-semibold hover:bg-amber-950/20">Kembali ke diri sendiri</button>
          </div>
        )}
        <nav className="no-print flex gap-1 overflow-x-auto border-b border-slate-200 bg-white px-2 dark:border-slate-700 dark:bg-slate-800 sm:px-6">
          {links.map(([to, label]) => (
            <NavLink key={to} to={to} className={({ isActive }) => `-mb-px whitespace-nowrap border-b-2 px-3 py-3 text-sm font-medium ${isActive
              ? 'border-brand-600 text-brand-700 dark:text-brand-400'
              : 'border-transparent text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'}`}>{label}</NavLink>
          ))}
        </nav>
        <main className="mx-auto w-full max-w-[1600px] flex-1 p-3 pb-10 sm:px-6">
          <Routes>
            <Route path="/" element={<Navigate to={links[0]?.[0] || '/pengaturan'} replace />} />
            <Route path="/penjualan" element={<InvoicesPage kind="sale" />} />
            <Route path="/pembelian" element={<InvoicesPage kind="purchase" />} />
            <Route path="/penjualan/baru" element={<InvoiceForm kind="sale" />} />
            <Route path="/pembelian/baru" element={<InvoiceForm kind="purchase" />} />
            <Route path="/invoice/:id/edit" element={<InvoiceForm />} />
            <Route path="/invoice/:id" element={<InvoiceDetail />} />
            <Route path="/invoice/:id/cetak" element={<InvoicePrint />} />
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/kas" element={<KasBank />} />
            {/* Uang Masuk/Keluar kini tab di dalam Kas & Bank — alamat lama tetap bisa dibuka (bookmark) */}
            <Route path="/uang-masuk" element={<Navigate to="/kas?tab=uangmasuk" replace />} />
            <Route path="/uang-keluar" element={<Navigate to="/kas?tab=uangkeluar" replace />} />
            <Route path="/penerimaan" element={<Navigate to="/kas?tab=uangmasuk" replace />} />
            <Route path="/pembayaran" element={<Navigate to="/kas?tab=uangkeluar" replace />} />
            <Route path="/laporan" element={<ReportsPage />} />
            <Route path="/master" element={<MastersPage />} />
            <Route path="/import" element={<ImportPage />} />
            <Route path="/user" element={<UsersPage />} />
            <Route path="/peran" element={<RolesPage />} />
            <Route path="/persetujuan" element={<ApprovalsPage />} />
            <Route path="/pengaturan" element={<SettingsPage />} />
            <Route path="/panduan" element={<PanduanPage />} />
            <Route path="*" element={<Navigate to={links[0]?.[0] || '/pengaturan'} replace />} />
          </Routes>
        </main>
        <VersionFooter />
      </div>
    </AuthCtx.Provider>
  );
}
