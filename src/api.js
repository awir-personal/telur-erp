// Satu pintu ke backend. Token disimpan di localStorage (dibungkus try/catch: mode privat bisa menolak).
const KEY = 'telur_erp_token';
const EKEY = 'telur_erp_token_exp'; // kapan sesi berakhir (epoch ms UTC) — untuk auto-logout 00:00 WIB
const store = {
  get: () => { try { return localStorage.getItem(KEY); } catch { return null; } },
  set: (v) => { try { if (v) { localStorage.setItem(KEY, v); } else { localStorage.removeItem(KEY); localStorage.removeItem(EKEY); } } catch { /* abaikan */ } },
};
let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };
export const getToken = store.get;
export const setToken = store.set;

// Auto-logout saat sesi berakhir (00:00 WIB). Server tetap otoritas (401), ini hanya menendang layar tepat waktu.
export const getTokenExpiry = () => { try { const v = localStorage.getItem(EKEY); return v ? Number(v) : null; } catch { return null; } };
export const setTokenExpiry = (ms) => { try { ms ? localStorage.setItem(EKEY, String(ms)) : localStorage.removeItem(EKEY); } catch { /* abaikan */ } };
let logoutTimer = null;
export function scheduleAutoLogout() {
  if (logoutTimer) { clearTimeout(logoutTimer); logoutTimer = null; }
  const exp = getTokenExpiry();
  if (!exp || !store.get()) return;
  const ms = exp - Date.now();
  if (ms <= 0) { onUnauthorized(); return; } // sudah lewat tengah malam → langsung keluar
  logoutTimer = setTimeout(() => { onUnauthorized(); }, Math.min(ms, 2 ** 31 - 1));
}

// v4.0 Perusahaan aktif (APG / GTA) dikirim di setiap request. Kosong = server memakai APG.
const CKEY = 'telur_erp_company';
export const getCompany = () => { try { return localStorage.getItem(CKEY) || ''; } catch { return ''; } };
export const setCompany = (id) => { try { id ? localStorage.setItem(CKEY, String(id)) : localStorage.removeItem(CKEY); } catch { /* abaikan */ } };

// Fase A — "Lihat sebagai" (switcher sudut pandang, hanya dihormati server untuk SUPERADMIN/pembuat app).
const AKEY = 'telur_erp_act_as';
export const getActAs = () => { try { return localStorage.getItem(AKEY) || ''; } catch { return ''; } };
export const setActAs = (id) => { try { id ? localStorage.setItem(AKEY, String(id)) : localStorage.removeItem(AKEY); } catch { /* abaikan */ } };

export async function api(method, path, body) {
  const token = store.get();
  const res = await fetch('/api' + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(getCompany() ? { 'x-company': getCompany() } : {}), ...(getActAs() ? { 'x-act-as': getActAs() } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* bukan JSON */ }
  if (res.status === 401 && token) onUnauthorized();
  if (!res.ok) {
    // Tanpa body JSON = bukan dari API kita (mis. proxy Vite saat server API mati).
    const err = new Error(data?.error || (res.status >= 500
      ? 'Server API tidak merespons. Tutup jendela server lalu jalankan ulang "Jalankan Telur ERP.bat", dan pastikan MySQL80 menyala.'
      : `Gagal (${res.status})`));
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}
export const get = (p) => api('GET', p);
export const post = (p, b) => api('POST', p, b ?? {});
export const put = (p, b) => api('PUT', p, b ?? {});
export const del = (p) => api('DELETE', p);
export const qs = (o) => {
  const s = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null)).toString();
  return s ? `?${s}` : '';
};
