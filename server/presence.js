// v5.12 "Siapa sedang online" — presence di MEMORI server (bukan tabel DB), supaya tidak ada tulisan
// DB tiap heartbeat (hemat biaya Railway). State hilang saat server restart, tapi terisi ulang dalam
// 1 interval heartbeat (±45 dtk). Cocok untuk 1 instance (Railway). Pelaku yang dicatat = user
// SESUNGGUHNYA (req.realUser), bukan yang sedang "diperankan" lewat "Lihat sebagai".
const ONLINE_MS = 150000; // dianggap online bila terlihat dalam 2,5 menit terakhir
const SEEN = new Map(); // userId -> { id, name, role, companyId, at }

function touch({ id, name, role, companyId }) {
  if (!id) return;
  SEEN.set(id, { id, name, role: role || null, companyId: companyId || null, at: Date.now() });
}

function list(now = Date.now()) {
  const cut = now - ONLINE_MS;
  const out = [];
  for (const [id, v] of SEEN) {
    if (v.at < cut) { SEEN.delete(id); continue; }
    out.push({ id: v.id, name: v.name, role: v.role, companyId: v.companyId, secondsAgo: Math.round((now - v.at) / 1000) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// Untuk uji: kosongkan state.
function _reset() { SEEN.clear(); }

module.exports = { touch, list, _reset, ONLINE_MS };
