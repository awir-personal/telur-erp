// Export invoice ERP -> file import ESB "Simple Sales" (29 kolom) & "Simple Purchase" (25 kolom).
//
// "SAMA PERSIS dengan app ESB Telur Template" (Claude\esb-telur-template\app\core.js): fungsi murni di bawah
// (round2, r4, esbDate, esbItem, esbCustomer/aliasHit, mergeLines, sequenceInvoices) + konstanta (header, DEFAULTS,
// DEFAULT_DISCOUNTS, DEFAULT_ALIASES, SUPPLIER, HH_CUSTOMER) DISALIN dari core.js dan HARUS disamakan bila core.js berubah.
// Beda sumber: app template membaca SHEET mentah; di sini membaca INVOICE ERP yang sudah bersih (barang/qty/harga,
// hh_branch, hh_disc, ref_pi/po_ref/ref_gr, termin party). Jadi bagian sheet app template (deteksi kolom, parse angka
// ambigu, rumus Hari-Hari dari teks Status, kandidat Hub/Farm) TIDAK ada di sini -- sudah dibereskan ERP saat import.
//
// Aturan yang ditiru dari core.buildSales/buildPurchase:
//  - Gabung Sequence: No Inv sama + tanggal sama (+ customer sama utk Sales) & harga-per-barang sama -> 1 Sequence,
//    qty dijumlah; harga beda utk barang sama -> Sequence terpisah. (No Inv "dobel" hasil import ERP ikut aturan ini.)
//  - Pembulatan r4 pada Qty/Price (ESB tolak > 4 desimal).
//  - Purchase: Supplier tetap "APG / Farm", Unit "KG", Vat 0, Amount kosong, Notes = qty x harga.
//  - Sales: Hari-Hari -> Customer "Hari - Hari Swalayan" (cabang di Additional Info), Disc Value = hh_disc (baris teratas);
//    customer diskon % (default PT. Agrinesia Raya 0,25%) -> Disc % tiap baris; alias nama (default "tip top" -> "PT. Tip Top").
//  - Tanggal = teks "dd/mm/yyyy" (ESB tolak yyyy-mm-dd).

// ---------- angka & teks ----------
const round = (x, d) => { const f = 10 ** d; return Math.round((Number(x) + Number.EPSILON) * f) / f; };
export const round2 = (x) => round(x, 2);
// ESB menolak desimal > 4 digit; toFixed round-trip supaya tidak tersisa noise floating-point.
export const r4 = (x) => Number(Number(x).toFixed(4));
export const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const squash = (x) => norm(x).replace(/\s+/g, '');

// 'YYYY-MM-DD' -> 'DD/MM/YYYY' (dipotong dari string, tanpa Date -> tanpa geser zona waktu)
export const esbDate = (d) => { const [y, m, dd] = String(d).slice(0, 10).split('-'); return `${dd}/${m}/${y}`; };
// Nama barang ERP ("Telor Curah") -> master ESB ("Telur Curah")
export const esbItem = (name) => String(name || '').trim().replace(/\btelor\b/gi, 'Telur');

// ---------- konstanta (persis core.js) ----------
export const DEFAULTS = { purchaseTerm: 90, salesTerm: 90, branch: 'Head Office', location: 'Main Warehouse', paymentMethod: 'Credit' };
export const SUPPLIER = 'APG / Farm';
export const HH_CUSTOMER = 'Hari - Hari Swalayan';
export const DEFAULT_DISCOUNTS = { 'PT. Agrinesia Raya': 0.25 }; // kunci = nama Customer ESB (setelah alias); Disc % tiap baris
export const DEFAULT_ALIASES = [{ contains: 'tip top', customer: 'PT. Tip Top' }];

export const ESB_PURCHASE_HEADER = ['Sequence', 'Supplier', 'Date', 'Branch', 'Location', 'Payment Method', 'COANo', 'Cost Center', 'Project',
  'Credit Term', 'Supplier Invoice Number', 'Currency', 'Rate', 'Type', 'Item', 'Unit', 'Qty', 'Price', 'Disc', 'Vat', 'Other Tax', 'Tax Rate',
  'Amount', 'Notes', 'Additional Info'];

export const ESB_SALES_SHEET = 'Simple Sales';
export const ESB_SALES_HEADER = ['Sequence', 'Sales Type', 'Customer', 'Customer Branch', 'Address', 'Simple Sales Date', 'Branch', 'Location',
  'Payment Method', 'COANo', 'Credit Terms (days)', 'VAT Invoice Number', 'Currency', 'Rate', 'Type', 'Product Name', 'Product Code', 'Unit',
  'Qty', 'Price', 'Disc %', 'Disc Value', 'VAT', 'Other Tax', 'Tax Rate', 'Amount', 'Notes', 'Additional Info', 'Footnote'];
export const ESB_SALES_HELP = [
  'filled with a sequence of numbers starting from 1', 'Fill in sales type with Goods or Services', 'Fill in the Customer name.',
  'Customer Branch is optional. If filled, it must match the Customer Branch master data',
  'If left empty, it will be automatically filled from the Customer or Customer Branch address', 'Fill in with Simple Sales Date.',
  'Fill in the outlet name.', 'Fill in the location name.', 'Fill in the payment method.', 'Fill in with account number if the Payment Method is Cash',
  'Fill in credit terms (days) with number if the Payment Method is Credit',
  'Fill in with VAT Invoice Number that has been registered in master VAT Invoice Number\ne.g 011.111-11.00000001',
  'Fill in with Currency Sign that has been registered in master Currency\ne.g. IDR', 'Fill in with Rate that has been registered in master Currency\ne.g. 1',
  'Fill in Type with Cost and Item', 'Fill in with Account Number for Type = Cost and Product Name for Type = Item',
  'Fill in Product Code if the product name has product code', 'Fill in the unit of product as you want to sales',
  'Fill in with qty of product as you want to sales', 'Fill in with based price of product as you want to sales',
  'Fill in with percentage discount of product as you want to sales', 'Fill in with value discount of product as you want to sales',
  "Select 'YES' if the Product includes vat, and 'NO' if it does not.", 'Fill in with Other Tax that has been registered in Master Tax',
  'Fill in with Percentage Numbers of Tax Rate\n\ne.g. 10 for 10%',
  'This field will be mandatory for Type = Cost and optional for Type = Item, make sure for the calculation for Type = Item is price * qty - disc % or disc value  + vat value',
  'Fill in with notes of Cost or product as you want to sales', 'Fill in with additional information of this Simple Sales\n\nSet in the top line only',
  'Fill in with Foto Note of this Simple Sales\n\nSet in the top line only',
];

// ---------- alias nama customer (persis core.js) ----------
function aliasHit(name, aliases) {
  const n = squash(name);
  return (aliases || []).find((a) => squash(a.contains) && n.includes(squash(a.contains)) && String(a.customer || '').trim());
}
// HH ditangani terpisah (isHH); di sini hanya alias atau nama apa adanya.
export function esbCustomer(name, { aliases = DEFAULT_ALIASES } = {}) {
  const hit = aliasHit(name, aliases);
  return hit ? String(hit.customer).trim() : name;
}

// ---------- gabung Sequence (persis core.js) ----------
// Gabung baris barang sama + harga sama (qty dijumlah).
function mergeLines(invs) {
  const m = new Map();
  for (const inv of invs) for (const l of inv.outLines) {
    const k = `${l.item}|${l.price}`;
    const e = m.get(k) || { ...l, qty: 0 };
    e.qty = round(e.qty + l.qty, 4);
    m.set(k, e);
  }
  return [...m.values()];
}
// invs (urutan tampil) -> { seqs: [{invs, lines}], notes }. groupKey = kunci 1 Sequence; barang sama harga BEDA -> Sequence terpisah.
function sequenceInvoices(invs, groupKey, label) {
  const groups = new Map();
  for (const inv of invs) { const k = groupKey(inv); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(inv); }
  const seqs = [];
  const notes = [];
  for (const list of groups.values()) {
    const buckets = [];
    const conflict = new Set();
    for (const inv of list) {
      let b = buckets.find((x) => inv.outLines.every((l) => !x.price.has(l.item) || x.price.get(l.item) === l.price));
      if (!b) {
        for (const l of inv.outLines) if (buckets.some((x) => x.price.has(l.item) && x.price.get(l.item) !== l.price)) conflict.add(l.item);
        b = { invs: [], price: new Map() };
        buckets.push(b);
      }
      b.invs.push(inv);
      for (const l of inv.outLines) b.price.set(l.item, l.price);
    }
    if (list.length > 1) {
      const rows = (xs) => xs.map((i) => i.row).join(', ');
      if (buckets.length === 1) notes.push(`${label(list[0])}: ${rows(list)} digabung jadi 1 Sequence (barang & harga sama dijumlah)`);
      else notes.push(`${label(list[0])}: harga beda untuk ${[...conflict].join(', ')} -> dipisah jadi ${buckets.length} Sequence`);
    }
    for (const b of buckets) seqs.push({ invs: b.invs, lines: mergeLines(b.invs) });
  }
  return { seqs, notes };
}

// ---------- pemetaan invoice ERP -> baris builder ----------
const outLinesOf = (inv) => (inv.lines || []).filter((l) => Number(l.qty) > 0)
  .map((l) => ({ item: esbItem(l.item_name), qty: Number(l.qty), price: Number(l.price) }));
const hasLines = (inv) => (inv.lines || []).some((l) => Number(l.qty) > 0);
// Urut tanggal naik (seperti file app template), lalu id/No supaya stabil.
const byDate = (a, b) => String(a.date || '').localeCompare(String(b.date || '')) || (Number(a.id) || 0) - (Number(b.id) || 0)
  || String(a.number).localeCompare(String(b.number));

/**
 * Nota pembelian ERP (GET /invoices?kind=purchase) -> ESB Simple Purchase.
 * @param opt { termOf:(inv)=>hari, supplier=SUPPLIER, branch, location, paymentMethod }
 * @returns { aoa, count, skipped:[], adjusted:[], notes:[] }
 */
export function erpPurchaseAoa(invoices, opt = {}) {
  const { termOf = () => DEFAULTS.purchaseTerm, supplier = SUPPLIER, branch = DEFAULTS.branch, location = DEFAULTS.location, paymentMethod = DEFAULTS.paymentMethod } = opt;
  const aoa = [ESB_PURCHASE_HEADER];
  const skipped = [];
  const adjusted = [];
  const ready = [];
  for (const inv of [...invoices].sort(byDate)) {
    if (!hasLines(inv)) { skipped.push(`${inv.number} (${inv.party_name}): tidak ada baris barang`); continue; }
    if (Number(inv.adjusted)) adjusted.push(`${inv.number} (${inv.party_name})`); // retur/diskon tak bisa jadi baris Item
    ready.push({ ...inv, row: inv.number, term: termOf(inv), outLines: outLinesOf(inv) });
  }
  const { seqs, notes } = sequenceInvoices(ready, (inv) => `${inv.number}|${inv.date}`, (inv) => `Nota ${inv.number} (${esbDate(inv.date)})`);
  let seq = 0;
  for (const sq of seqs) {
    const inv = sq.invs[0];
    seq += 1;
    for (const l of sq.lines) {
      aoa.push([seq, supplier, esbDate(inv.date), branch, location, paymentMethod, '', '', '', inv.term,
        `Invoice ${inv.number}`, 'IDR', 1, 'Item', l.item, 'KG', r4(l.qty), r4(l.price), 0, 0, '', '', '', round2(l.qty * l.price),
        `${supplier} Invoice ${inv.number}`]);
    }
  }
  return { aoa, count: seq, skipped, adjusted, notes };
}

const salesInfo = (inv, isHH) => `${isHH ? `Hari-Hari ${inv.party_name}` : inv.party_name} - No GD :${inv.number}, No PI :${inv.ref_pi || ''}, No PO :${inv.po_ref || ''}, No GR Client :${inv.ref_gr || ''}`;

/**
 * Invoice penjualan ERP (GET /invoices?kind=sale) -> ESB Simple Sales.
 * HH: Disc Value = hh_disc (baris teratas). Non-HH: diskon % (discounts) di kolom Disc % tiap baris; alias nama.
 * Penyesuaian invoice non-HH TIDAK ikut file ESB (dilaporkan di `adjusted`), sama seperti app template.
 * @param opt { termOf:(inv)=>hari, discounts=DEFAULT_DISCOUNTS, aliases=DEFAULT_ALIASES, branch, location, paymentMethod }
 * @returns { aoa:[HELP,HEADER,...], count, skipped:[], adjusted:[], notes:[] }
 */
export function erpSalesAoa(invoices, opt = {}) {
  const { termOf = () => DEFAULTS.salesTerm, discounts = DEFAULT_DISCOUNTS, aliases = DEFAULT_ALIASES, branch = DEFAULTS.branch, location = DEFAULTS.location, paymentMethod = DEFAULTS.paymentMethod } = opt;
  const discPct = new Map(Object.entries(discounts).map(([k, v]) => [norm(k), Number(v) || 0]));
  const aoa = [ESB_SALES_HELP, ESB_SALES_HEADER];
  const skipped = [];
  const adjusted = [];
  const ready = [];
  for (const inv of [...invoices].sort(byDate)) {
    if (!hasLines(inv)) { skipped.push(`${inv.number} (${inv.party_name}): tidak ada baris barang`); continue; }
    const isHH = Boolean(Number(inv.hh_branch));
    const customer = isHH ? HH_CUSTOMER : esbCustomer(inv.party_name, { aliases });
    const pct = isHH ? 0 : (discPct.get(norm(customer)) || 0);
    const disc = isHH ? (Number(inv.hh_disc) || 0) : 0; // HH: Disc Value; non-HH pakai Disc %
    const adj = Number(inv.adjusted) || 0;
    if (!isHH && adj) adjusted.push(`${inv.number} (${inv.party_name})`); // penyesuaian customer biasa tidak masuk ESB
    ready.push({ ...inv, row: inv.number, term: termOf(inv), isHH, customer, pct, disc, outLines: outLinesOf(inv) });
  }
  const { seqs, notes } = sequenceInvoices(ready, (inv) => `${inv.number}|${inv.date}|${norm(inv.party_name)}`, (inv) => `Inv ${inv.number} (${inv.party_name}, ${esbDate(inv.date)})`);
  let seq = 0;
  for (const sq of seqs) {
    const first = sq.invs[0];
    const join = (k) => [...new Set(sq.invs.map((i) => i[k]).filter(Boolean))].join(' / ');
    const inv = { ...first, ref_pi: join('ref_pi'), po_ref: join('po_ref'), ref_gr: join('ref_gr') };
    const disc = round2(sq.invs.reduce((a, i) => a + i.disc, 0));
    const pct = first.pct;
    const info = salesInfo(inv, first.isHH);
    seq += 1;
    sq.lines.forEach((l, i) => {
      aoa.push([String(seq), 'Goods', first.customer, '', '', esbDate(inv.date), branch, location, paymentMethod, '',
        inv.term, '', 'IDR', 1, 'Item', l.item, '', 'Kg', r4(l.qty), r4(l.price), pct ? r4(pct) : '', pct ? '' : (i === 0 ? r4(disc) : 0), 'NO', '', '', '', '',
        i === 0 ? info : '', '']);
    });
  }
  return { aoa, count: seq, skipped, adjusted, notes };
}
