// Jembatan invoice ERP -> spesifikasi sheet downloadXlsx untuk file import ESB (Simple Sales / Simple Purchase).
// Logika ESB "sama persis app template" ada di esbTemplate.mjs; di sini hanya: termin per party + lebar kolom + nama sheet.
import { erpSalesAoa, erpPurchaseAoa, ESB_SALES_SHEET } from './esbTemplate.mjs';

const SALES_WIDTHS = [9, 8, 24, 10, 10, 12, 12, 15, 10, 8, 10, 10, 8, 6, 6, 16, 9, 6, 9, 9, 7, 11, 5, 8, 8, 10, 10, 60, 10];
const PURCHASE_WIDTHS = [9, 22, 10, 12, 15, 14, 9, 11, 9, 11, 22, 9, 6, 7, 18, 7, 10, 10, 6, 6, 9, 9, 10, 14, 30];
const days = (a, b) => (a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 86400000) : undefined);

// termMap: Map(party_id -> term_days). Fallback ke selisih tanggal jatuh tempo bila termin party kosong.
const termOfFrom = (termMap) => (inv) => {
  const t = termMap.get(inv.party_id);
  return Number.isFinite(t) ? t : days(inv.date, inv.due_date);
};

// invoices = GET /invoices?kind=sale. -> { sheet, count, skipped, adjusted, notes } (sheet = argumen downloadXlsx).
// opt = { discounts, aliases } dari Pengaturan (kosong -> default bawaan esbTemplate).
export function esbSalesFile(invoices, termMap, opt = {}) {
  const r = erpSalesAoa(invoices, { termOf: termOfFrom(termMap), ...opt });
  return { ...r, sheet: { name: ESB_SALES_SHEET, aoa: r.aoa, widths: SALES_WIDTHS, plainNumbers: true } };
}

// Ambil setelan diskon/alias ESB dari /settings; hanya kirim yang terisi supaya kosong = default bawaan.
export function esbSalesOpt(settings) {
  const opt = {};
  if (settings && settings.esb_discounts && Object.keys(settings.esb_discounts).length) opt.discounts = settings.esb_discounts;
  if (settings && Array.isArray(settings.esb_aliases) && settings.esb_aliases.length) opt.aliases = settings.esb_aliases;
  return opt;
}

// invoices = GET /invoices?kind=purchase. supplier default "APG / Farm" (konvensi app template).
export function esbPurchaseFile(invoices, termMap, opt = {}) {
  const r = erpPurchaseAoa(invoices, { termOf: termOfFrom(termMap), ...opt });
  return { ...r, sheet: { name: 'Sheet1', aoa: r.aoa, widths: PURCHASE_WIDTHS, plainNumbers: true } };
}
