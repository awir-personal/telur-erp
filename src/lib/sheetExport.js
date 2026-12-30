// Export daftar invoice -> 1 sheet Excel format "sheet lama": 2 baris header, pasangan (jumlah, Harga) per barang.
// Dipakai tombol "⬇ Excel" di Penjualan/Pembelian (Invoices.jsx) dan Export di halaman Import (satu workbook 2 tab).
import { STATUS } from '../format';
import { xlDate } from './excel';

// Kolom barang: barang aktif + barang yang dipakai di baris (kalau sudah nonaktif) — sama seperti tabel di layar.
export function colsFromRows(rows, items) {
  const used = new Set((rows || []).flatMap((r) => r.lines.map((l) => l.item_id)));
  return (items || []).filter((i) => i.active || used.has(i.id));
}

// Satu sheet (tab) untuk downloadXlsx. isSale: label "No Inv" vs "No Nota".
export function invoiceSheetSpec(rows, cols, isSale, name) {
  const head1 = ['Tanggal', isSale ? 'No Inv' : 'No Nota', 'Nama', ...cols.flatMap((c) => [c.name, '']), 'Total', 'Tgl Byr', 'Nominal', 'Sisa', 'Status', 'Keterangan'];
  const head2 = ['', '', '', ...cols.flatMap((c) => [c.unit_name, 'Harga']), '', '', '', '', '', ''];
  const body = rows.map((r) => [
    xlDate(r.date), r.number, r.party_name,
    ...cols.flatMap((c) => {
      const ls = r.lines.filter((l) => l.item_id === c.id);
      if (!ls.length) return ['', ''];
      const prices = [...new Set(ls.map((l) => l.price))];
      return [ls.reduce((a, l) => a + l.qty, 0), prices.length === 1 ? prices[0] : 'campur'];
    }),
    r.total, xlDate(r.last_paid), r.paid || '', r.outstanding || '', STATUS[r.status]?.label || r.status, [r.po_ref, r.notes].filter(Boolean).join(' | '),
  ]);
  const n = 3 + cols.length * 2;
  const merges = [
    ...[0, 1, 2].map((c) => ({ s: { r: 0, c }, e: { r: 1, c } })),
    ...cols.map((_, i) => ({ s: { r: 0, c: 3 + i * 2 }, e: { r: 0, c: 4 + i * 2 } })),
    ...[0, 1, 2, 3, 4, 5].map((k) => ({ s: { r: 0, c: n + k }, e: { r: 1, c: n + k } })),
  ];
  const widths = [10, 8, 26, ...cols.flatMap(() => [8, 10]), 13, 10, 13, 13, 12, 40];
  return { name, aoa: [head1, head2, ...body], merges, widths };
}
