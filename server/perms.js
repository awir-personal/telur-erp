// Katalog izin GRANULAR (v5.5.0) — satu sumber kebenaran untuk server, migrasi 013, dan editor peran di UI.
// Izin berbentuk `fitur.aksi`, mis. 'penjualan.insert'. Aksi (kolom matriks): view, insert, update, delete, approve, release.
//   view    = boleh membuka menu/halaman fitur & melihat datanya
//   insert  = boleh menambah
//   update  = boleh mengubah
//   delete  = boleh menghapus
//   approve = persetujuan Manager (hanya Penjualan & Pembelian)
//   release = validasi & kunci CEO (Penjualan, Pembelian; + write-off besar di Penyesuaian)
// Katalog ini juga dikirim apa adanya ke UI (GET /roles) supaya matriks peran selalu sinkron dengan backend.

const ACTIONS = ['view', 'insert', 'update', 'delete', 'approve', 'release'];
const ACTION_LABEL = { view: 'View', insert: 'Insert', update: 'Update', delete: 'Delete', approve: 'Approve', release: 'Release' };

// Modul → fitur [key, label, aksi yang berlaku, keterangan singkat].
const CATALOG = [
  ['Dashboard', [
    ['dashboard', 'Dashboard', ['view'], 'Ringkasan & grafik beranda'],
  ]],
  ['Penjualan', [
    ['penjualan', 'Penjualan (nota jual)', ['view', 'insert', 'update', 'delete', 'approve', 'release'], 'Approve = Manager, Release = CEO (kunci)'],
  ]],
  ['Pembelian', [
    ['pembelian', 'Pembelian (nota beli)', ['view', 'insert', 'update', 'delete', 'approve', 'release'], 'Approve = Manager, Release = CEO (kunci)'],
  ]],
  ['Keuangan', [
    ['uangmasuk', 'Uang Masuk', ['view', 'insert', 'update', 'delete'], 'Penerimaan dari customer'],
    ['uangkeluar', 'Uang Keluar', ['view', 'insert', 'update', 'delete'], 'Pembayaran ke supplier'],
    ['kas', 'Kas & Bank', ['view', 'insert', 'update', 'delete'], 'Saldo, transaksi kas & jurnal'],
    ['rekon', 'Rekonsiliasi Bank', ['view', 'insert', 'update', 'delete'], 'Impor mutasi & pencocokan'],
    ['penyesuaian', 'Penyesuaian', ['view', 'insert', 'update', 'delete', 'release'], 'Retur/diskon/pembulatan; Release = CEO utk write-off besar'],
  ]],
  ['Laporan', [
    ['laporan', 'Laporan keuangan', ['view'], 'Buku besar, L/R, neraca, piutang/hutang'],
  ]],
  ['Master', [
    ['customer', 'Customer', ['view', 'insert', 'update', 'delete'], ''],
    ['supplier', 'Supplier', ['view', 'insert', 'update', 'delete'], ''],
    ['barang', 'Barang', ['view', 'insert', 'update', 'delete'], ''],
    ['satuan', 'Satuan', ['view', 'insert', 'update', 'delete'], ''],
    ['rekening', 'Rekening & Kategori', ['view', 'insert', 'update', 'delete'], 'Rekening kas/bank & kategori kas'],
    ['pemetaan', 'Pemetaan APG→GTA', ['view', 'insert', 'delete'], 'Customer APG → customer penjualan GTA'],
    ['import', 'Import sheet', ['view', 'insert'], 'View = pratinjau, Insert = commit'],
  ]],
  ['Pengaturan', [
    ['user', 'User', ['view', 'insert', 'update', 'delete'], 'Kelola pengguna & reset PIN'],
    ['peran', 'Peran', ['view', 'insert', 'update', 'delete'], 'Kelola peran & izin'],
    ['pengaturan', 'Pengaturan perusahaan', ['view', 'update'], 'Identitas perusahaan & log aktivitas'],
    ['backup', 'Backup', ['view'], 'View = unduh cadangan seluruh data'],
  ]],
];

// Semua izin granular (flat), urut sesuai katalog.
const ALL_PERMS = [];
for (const [, feats] of CATALOG) for (const [key, , acts] of feats) for (const a of acts) ALL_PERMS.push(`${key}.${a}`);
const ALL_PERMS_SET = new Set(ALL_PERMS);

// Izin pengelolaan sensitif: tak boleh hilang dari pemegang aktif terakhir (aturan integritas b).
// = kemampuan mengubah user & peran (jalur pemulihan jika seseorang salah set izin).
const GUARD_PERMS = ['user.update', 'peran.update'];

// ---- Pemetaan izin LAMA (datar) → izin baru (granular). Dipakai migrasi 013 agar akses tiap peran TETAP sama. ----
const CUD = ['view', 'insert', 'update', 'delete'];
const P = (key, acts) => acts.map((a) => `${key}.${a}`);

// oldPerms: Set/array nama izin lama. roleName: nama peran (untuk pengecualian admin: tak boleh Dashboard & Laporan).
function newPermsForRole(oldPerms, roleName) {
  const old = new Set(oldPerms);
  // Peran master (semua izin) → seluruh katalog.
  if (roleName === 'master') return new Set(ALL_PERMS);
  const out = new Set();
  const add = (...ps) => ps.forEach((p) => out.add(p));
  const has = (p) => old.has(p);

  // Menu yang dulu selalu tampil utk semua: Penjualan & Pembelian (lihat) + lihat penyesuaian di detail invoice.
  add('penjualan.view', 'pembelian.view', 'penyesuaian.view');
  // Dashboard: dulu tampil utk semua — KINI admin TIDAK boleh (permintaan user). Laporan ikut 'cash' (admin tak punya).
  if (roleName !== 'admin') add('dashboard.view');

  if (has('invoice')) add(...P('penjualan', ['insert', 'update', 'delete']), ...P('pembelian', ['insert', 'update', 'delete']));
  if (has('note')) add('penjualan.update', 'pembelian.update'); // catatan/justifikasi dilebur ke 'update'
  if (has('payment')) add(...P('uangmasuk', CUD), ...P('uangkeluar', CUD));
  if (has('adjust')) add(...P('penyesuaian', ['insert', 'update', 'delete']));
  // 'cash' lama menjaga Kas & Bank + rekonsiliasi + laporan + master rekening/kategori (semuanya di area Kas & Bank).
  if (has('cash')) add(...P('kas', CUD), ...P('rekon', CUD), ...P('rekening', CUD), 'laporan.view');
  // 'master' lama = customer/supplier/barang/satuan + pemetaan APG→GTA (rekening TIDAK, itu di 'cash').
  if (has('master')) add(...P('customer', CUD), ...P('supplier', CUD), ...P('barang', CUD), ...P('satuan', CUD), ...P('pemetaan', ['view', 'insert', 'delete']));
  if (has('import')) add('import.view', 'import.insert');
  if (has('users')) add(...P('user', CUD));
  if (has('roles')) add(...P('peran', CUD));
  if (has('settings')) add('pengaturan.view', 'pengaturan.update');
  if (has('backup')) add('backup.view');
  if (has('approve_manager')) add('penjualan.approve', 'pembelian.approve');
  if (has('approve_ceo')) add('penjualan.release', 'pembelian.release', 'penyesuaian.release');

  return out;
}

module.exports = { ACTIONS, ACTION_LABEL, CATALOG, ALL_PERMS, ALL_PERMS_SET, GUARD_PERMS, newPermsForRole };
