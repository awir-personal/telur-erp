// Catatan versi — bahasa sederhana untuk dibaca user biasa (klik badge versi di pojok kiri-bawah).
// ATURAN RILIS: tiap rilis, tambahkan SATU entri baru di PALING ATAS (terbaru dulu), 1–3 poin singkat & non-teknis.
export const RELEASE_NOTES = [
  { v: '5.18.0', d: '1 Jan 2027', notes: [
    'Laba Rugi & Neraca kini punya pilihan tampilan Bulanan (kolom per bulan, lihat pergerakan tiap bulan) dan Tahunan (satu ringkasan).',
    'Pilih satu rentang tanggal (mis. 1 Jan–31 Des), lalu ganti Bulanan/Tahunan sesuai kebutuhan.',
  ] },
  { v: '5.17.0', d: '31 Des 2026', notes: [
    'Tombol "Muat ulang" + auto-refresh ringan — data yang diisi orang lain ikut tampil tanpa perlu buka ulang halaman.',
    'Auto-refresh ditahan saat Anda sedang mengedit atau memilih baris, supaya ketikan/pilihan tak tertimpa.',
  ] },
  { v: '5.16.0', d: '31 Des 2026', notes: [
    'Klik nomor versi di pojok kiri-bawah untuk melihat "Apa yang baru" (catatan tiap versi).',
    'Titik kecil muncul di nomor versi saat ada catatan baru yang belum Anda buka.',
  ] },
  { v: '5.15.0', d: '31 Des 2026', notes: [
    'Dashboard: ada filter tanggal untuk angka KPI (penjualan & margin per periode).',
    'Rekap baru "Qty produk terjual" dengan filter tanggalnya sendiri — bisa pilih produk dan lihat total qty & kg.',
  ] },
  { v: '5.14.0', d: '31 Des 2026', notes: [
    'Laporan Cek Qty Beli↔Jual: batas "selisih wajar" sekarang bisa Anda atur sendiri.',
    'Bisa menandai sebuah baris "sudah dijelaskan" + beri catatan, supaya tak lagi dihitung sebagai selisih.',
    'Muncul saran kemungkinan pasangan nota beli↔jual yang belum tertaut.',
  ] },
  { v: '5.13.0', d: '31 Des 2026', notes: [
    'Panduan pemakaian aplikasi kini ada di dalam app (menu "Panduan") — bisa dibaca & dicetak.',
  ] },
  { v: '5.12.0', d: '31 Des 2026', notes: [
    'Indikator "siapa sedang online" di bagian atas.',
    'Daftar Penjualan/Pembelian bisa diurutkan dan disaring per kolom.',
  ] },
  { v: '5.11.0', d: '31 Des 2026', notes: [
    'Laporan baru "Cek Qty Beli↔Jual" (khusus GTA) untuk membandingkan qty beli vs qty jual.',
  ] },
  { v: '5.10.0', d: '31 Des 2026', notes: [
    'Setelan diskon % dan alias nama customer untuk Export ESB kini bisa diubah dari Pengaturan.',
  ] },
  { v: '5.9.0', d: '31 Des 2026', notes: [
    'Daftar Penjualan/Pembelian dapat kolom Aksi: Lihat, Edit, Cetak, dan Hapus.',
    'Bisa memilih banyak baris sekaligus lalu menghapusnya bersama.',
  ] },
  { v: '5.8.0', d: '31 Des 2026', notes: [
    'Tombol Export ESB & Excel di tiap halaman Penjualan/Pembelian dan di halaman Import.',
    'Nomor invoice otomatis mengikuti nomor tertinggi + 1 (nomor yang terhapus bisa dipakai lagi).',
  ] },
  { v: '5.7.0', d: '31 Des 2026', notes: [
    'Edit cepat langsung di daftar (seperti Excel), tanpa membuka satu per satu.',
    'Checklist persetujuan tampil langsung di daftar.',
  ] },
  { v: '5.5.0', d: '30 Des 2026', notes: [
    'Hak akses jadi lebih rinci: diatur per aksi (lihat / buat / ubah / hapus / setujui).',
  ] },
  { v: '5.4.0', d: '30 Des 2026', notes: [
    'Fitur "Hapus total data" di Master (khusus superadmin, wajib backup dulu).',
  ] },
  { v: '5.2.0', d: '30 Des 2026', notes: [
    'Alur persetujuan dokumen: Admin → Manager → CEO.',
    'Peran bisa berbeda tiap perusahaan; aplikasi otomatis keluar (logout) saat tengah malam.',
  ] },
];
