// Logika murni (tanpa DB) — dites langsung di test/calc.test.js.

const round2 = (x) => Math.round((Number(x) + Number.EPSILON) * 100) / 100;

// Selisih di bawah ini dianggap 0 (sisa floating point), BUKAN batas pembulatan bisnis.
// Selisih rupiah sungguhan selalu dimunculkan dan diselesaikan user lewat tombol pembulatan.
const EPS = 0.005;

// Keputusan #2: write-off/pembulatan yang NILAI MUTLAKNYA di atas ambang ini wajib disetujui (izin 'approve').
const WRITEOFF_APPROVAL_LIMIT = 100000;

const lineTotal = (l) => round2(Number(l.qty) * Number(l.price));

// adjustments: amount positif = mengurangi tagihan (retur, diskon), negatif = menambah.
function summarize(lines, paid, adjusted, importedTotal) {
  const total = round2(lines.reduce((s, l) => s + lineTotal(l), 0));
  const outstanding = round2(total - Number(adjusted || 0) - Number(paid || 0));
  const zeroPriceLines = lines.filter((l) => Number(l.qty) !== 0 && Number(l.price) === 0).length;
  let status;
  // Harga belum diisi = tagihan belum final; jangan pernah disebut lunas walau sisanya 0.
  if (Math.abs(outstanding) < EPS && zeroPriceLines && !Number(paid)) status = 'belum';
  else if (Math.abs(outstanding) < EPS) status = 'lunas';
  else if (outstanding < 0) status = 'lebih_bayar';
  else if (Number(paid) > 0) status = 'sebagian';
  else status = 'belum';
  const importDiff = importedTotal == null ? 0 : round2(Number(importedTotal) - total);
  const hasCost = lines.length > 0 && lines.every((l) => l.cost_price != null);
  const cost = hasCost ? round2(lines.reduce((s, l) => s + round2(Number(l.qty) * Number(l.cost_price)), 0)) : null;
  return {
    total, paid: round2(paid || 0), adjusted: round2(adjusted || 0), outstanding, status,
    importDiff: Math.abs(importDiff) < EPS ? 0 : importDiff,
    zeroPriceLines,
    cost, margin: cost == null ? null : round2(total - cost),
  };
}

function addDays(ymd, n) {
  const d = new Date(ymd + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + Number(n));
  return d.toISOString().slice(0, 10);
}

function daysBetween(fromYmd, toYmd) {
  return Math.round((Date.parse(toYmd + 'T00:00:00Z') - Date.parse(fromYmd + 'T00:00:00Z')) / 86400000);
}

const AGING_BUCKETS = ['belum_jatuh_tempo', 'd1_30', 'd31_60', 'd61_90', 'd90_plus'];
function agingBucket(dueDate, asOf) {
  const late = daysBetween(dueDate, asOf);
  if (late <= 0) return 'belum_jatuh_tempo';
  if (late <= 30) return 'd1_30';
  if (late <= 60) return 'd31_60';
  if (late <= 90) return 'd61_90';
  return 'd90_plus';
}

// Angka dari sheet. 'id': 1.234.567,89 (titik = ribuan). 'en': 1,234,567.89.
function parseNumber(v, format = 'id') {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  let s = String(v).trim().replace(/^Rp\.?\s*/i, '').replace(/\s/g, '');
  if (s === '' || s === '-') return null;
  if (format === 'id') s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(/,/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
  return Number(s);
}

const MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, mei: 5, jun: 6, jul: 7, aug: 8, agu: 8, agt: 8, agust: 8,
  sep: 9, sept: 9, oct: 10, okt: 10, nov: 11, dec: 12, des: 12,
};
const pad = (n) => String(n).padStart(2, '0');
const validYmd = (y, m, d) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
};
const fullYear = (y) => (y < 100 ? 2000 + y : y);

// Tanggal dari sheet: serial Excel, '1-Jan-26', '01/01/2026' (D/M/Y), '2026-01-01'.
function parseDate(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') {
    if (v < 20000 || v > 80000) return null;
    return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000).toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return validYmd(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-\s/]([A-Za-z]+)[-\s/](\d{2,4})$/);
  if (m) {
    const mon = MONTHS[m[2].toLowerCase()];
    return mon ? validYmd(fullYear(+m[3]), mon, +m[1]) : null;
  }
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) return validYmd(fullYear(+m[3]), +m[2], +m[1]);
  return null;
}

// ===== Cek Qty Beli ↔ Jual GTA (laporan v5.11) =====
// Membandingkan qty PEMBELIAN GTA (dari "APG / Farm") vs PENJUALAN GTA ke customer akhir.
// Keduanya dibuat "Tarik dari APG" (server/routes/gta.js) dan tertaut lewat source_invoice_id
// (= id penjualan APG asal) yang SAMA. Jadi pasangan beli↔jual bersifat intrinsik — tak perlu
// pemetaan nama. Customer akhir diambil dari nota penjualan (party_name).
//   HH (Hari-Hari): qty jual tersimpan sudah = kg×1,02 + susut HANYA bila hh_susut != null
//   (dihitung saat import). Aturan user: beli dibandingkan dengan kg×1,02; susut dianggap wajar
//   (selisih positif ≈ susut tidak di-flag). Penanda "sudah dinaikkan" = hh_susut != null (BUKAN hh_branch;
//   nota hasil tarik menyalin qty apa adanya dengan hh_susut NULL).
const HH_MARKUP = 1.02;
const qtyKg = (l) => (Number(l.kg_per_unit) ? Number(l.qty) * Number(l.kg_per_unit) : Number(l.qty));
const qtyUnit = (l) => (Number(l.kg_per_unit) ? 'kg' : l.unit_name);
// Ringkas baris invoice -> Map(key -> {item, unit, qty}) dalam kg bila satuan punya kg_per_unit.
function itemsOf(inv) {
  const m = new Map();
  for (const l of inv.lines || []) {
    const item = l.item_name, unit = qtyUnit(l), key = `${item}\u0000${unit}`;
    const e = m.get(key) || { item, unit, qty: 0 };
    e.qty = round2(e.qty + qtyKg(l));
    m.set(key, e);
  }
  return m;
}

// Rekap qty terjual per produk (dashboard). Kelompok per nama produk + satuan asli baris.
//   qty = jumlah dalam satuan baris (mis. 10 peti), kg = konversi kg (pakai kg_per_unit,
//   atau qty apa adanya bila satuan sudah kg). from/to opsional = saring tanggal invoice [from,to].
function productQtyRows(sales, from, to) {
  const m = new Map();
  for (const inv of sales || []) {
    if (from && inv.date < from) continue;
    if (to && inv.date > to) continue;
    for (const l of inv.lines || []) {
      const item = l.item_name || '', unit = l.unit_name || '', key = `${item}\u0000${unit}`;
      const e = m.get(key) || { item, unit, qty: 0, kg: 0 };
      e.qty = round2(e.qty + Number(l.qty || 0));
      e.kg = round2(e.kg + qtyKg(l));
      m.set(key, e);
    }
  }
  return [...m.values()].sort((a, b) => b.kg - a.kg || b.qty - a.qty);
}

// opts (semua bisa diatur user, default = aturan v5.11):
//   tolKg      selisih |kg| ≤ ini dianggap "cocok" (default 0,01)
//   tolPct     ATAU ≤ tolPct% dari "seharusnya" (diambil yang terbesar; default 0 = tak dipakai)
//   hhMarkup   pengali kg untuk cabang Hari-Hari (default 1,02)
//   dateWindow ±hari untuk menyarankan pasangan orphan jual↔beli (default 2)
function qtyCheckRows(sales, purchases, opts = {}) {
  const tolKg = Number(opts.tolKg ?? 0.01);
  const tolPct = Number(opts.tolPct ?? 0);
  const hhMarkup = Number(opts.hhMarkup ?? HH_MARKUP);
  const dateWindow = Number(opts.dateWindow ?? 2);
  const purBySrc = new Map();
  for (const p of purchases) if (p.source_invoice_id != null) purBySrc.set(p.source_invoice_id, p);
  const saleSrc = new Set(sales.map((s) => s.source_invoice_id).filter((x) => x != null));
  const rowsM = new Map();
  const orphanSales = [];
  const orphanPurchases = [];
  const itemList = (inv) => [...itemsOf(inv).values()].map(({ item, unit, qty }) => ({ item, unit, qty }));

  for (const s of sales) {
    const pur = s.source_invoice_id != null ? purBySrc.get(s.source_invoice_id) : null;
    if (!pur) { orphanSales.push({ number: s.number, date: s.date, customer: s.party_name, items: itemList(s) }); continue; }
    const hh = s.hh_susut != null;
    const sItems = itemsOf(s);
    const pItems = itemsOf(pur);
    for (const key of new Set([...sItems.keys(), ...pItems.keys()])) {
      const meta = sItems.get(key) || pItems.get(key);
      const rk = `${s.party_name}\u0000${s.date}\u0000${key}`;
      const row = rowsM.get(rk) || { customer: s.party_name, date: s.date, item: meta.item, unit: meta.unit, bought: 0, sold: 0, hh: false, susut: 0 };
      row.bought = round2(row.bought + (pItems.get(key)?.qty || 0));
      row.sold = round2(row.sold + (sItems.get(key)?.qty || 0));
      if (hh) row.hh = true;
      rowsM.set(rk, row);
    }
    if (hh) { // susut seluruh invoice (ditaruh di baris pertama saat import) -> catat di item penjualan pertama
      const firstKey = [...sItems.keys()][0];
      const r = firstKey && rowsM.get(`${s.party_name}\u0000${s.date}\u0000${firstKey}`);
      if (r) r.susut = round2(r.susut + (Number(s.hh_susut) || 0));
    }
  }
  for (const p of purchases) {
    if (p.source_invoice_id != null && saleSrc.has(p.source_invoice_id)) continue;
    orphanPurchases.push({ number: p.number, date: p.date, items: itemList(p) });
  }

  const rows = [...rowsM.values()].map((r) => {
    const expected = r.hh ? round2(r.bought * hhMarkup) : r.bought;
    const selisih = round2(r.sold - expected);
    const tol = Math.max(tolKg, round2(Math.abs(expected) * tolPct / 100));
    let status;
    if (r.hh) status = selisih < -tol ? 'kurang' : 'cocok'; // lebih (≈ susut) wajar
    else status = Math.abs(selisih) <= tol ? 'cocok' : (selisih > 0 ? 'lebih' : 'kurang');
    return { ...r, expected, selisih, status };
  }).sort((a, b) => a.customer.localeCompare(b.customer) || a.date.localeCompare(b.date) || a.item.localeCompare(b.item));

  // Petunjuk beda tanggal: sarankan pasangan jual↔beli yang punya barang+qty sama (dalam tolKg)
  // dan tanggalnya dalam ±dateWindow hari. Membantu merekonsiliasi nota yang belum tertaut.
  const sharedItem = (aItems, bItems) => {
    for (const a of aItems) for (const b of bItems) {
      if (a.item === b.item && a.unit === b.unit && Math.abs(Number(a.qty) - Number(b.qty)) <= tolKg) return a.item;
    }
    return null;
  };
  const topHints = (list) => list.filter(Boolean).sort((a, b) => a.daysApart - b.daysApart).slice(0, 3);
  for (const os of orphanSales) {
    os.hints = topHints(orphanPurchases.map((op) => {
      const d = Math.abs(daysBetween(os.date, op.date));
      const it = d <= dateWindow ? sharedItem(os.items, op.items) : null;
      return it ? { number: op.number, date: op.date, daysApart: d, item: it } : null;
    }));
  }
  for (const op of orphanPurchases) {
    op.hints = topHints(orphanSales.map((os) => {
      const d = Math.abs(daysBetween(os.date, op.date));
      const it = d <= dateWindow ? sharedItem(os.items, op.items) : null;
      return it ? { number: os.number, date: os.date, customer: os.customer, daysApart: d, item: it } : null;
    }));
  }

  const totals = {
    bought: round2(rows.reduce((s, r) => s + r.bought, 0)),
    sold: round2(rows.reduce((s, r) => s + r.sold, 0)),
    beda: rows.filter((r) => r.status !== 'cocok').length,
  };
  return { rows, orphanSales, orphanPurchases, totals };
}

module.exports = { round2, EPS, WRITEOFF_APPROVAL_LIMIT, lineTotal, summarize, addDays, daysBetween, agingBucket, AGING_BUCKETS, parseNumber, parseDate, qtyCheckRows, productQtyRows };

// Tanggal hari ini menurut WIB (server Railway berjalan di UTC).
const todayWIB = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Jakarta' });
module.exports.todayWIB = todayWIB;
