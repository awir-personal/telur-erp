// Koneksi MySQL + migrasi otomatis saat server start.
// Lokal: DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME. Railway: MYSQL_URL.
const mysql = require('mysql2/promise');
const { newPermsForRole } = require('./perms');

const POOL_OPTS = { dateStrings: true, decimalNumbers: true, supportBigNumbers: true, timezone: 'Z', charset: 'utf8mb4' };

function connConfig(dbName) {
  if (process.env.MYSQL_URL) {
    const u = new URL(process.env.MYSQL_URL);
    return {
      host: u.hostname, port: Number(u.port || 3306),
      user: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
      database: dbName || u.pathname.replace(/^\//, ''),
    };
  }
  return {
    host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root', password: process.env.DB_PASSWORD || '',
    database: dbName || process.env.DB_NAME || 'telur_erp_db',
  };
}

async function createPool(dbName) {
  const cfg = connConfig(dbName);
  // Lokal: buat database kalau belum ada. Di Railway database sudah disediakan.
  if (!process.env.MYSQL_URL) {
    const c = await mysql.createConnection({ ...cfg, database: undefined });
    await c.query(`CREATE DATABASE IF NOT EXISTS \`${cfg.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await c.end();
  }
  const pool = mysql.createPool({ ...cfg, ...POOL_OPTS, connectionLimit: 10 });
  // created_at / log tercatat dalam WIB, sama di PC lokal maupun server Railway (UTC).
  pool.pool.on('connection', (c) => c.query("SET time_zone = '+07:00'"));
  return pool;
}

// Setiap entri dijalankan sekali, dicatat di schema_migrations. Jangan ubah entri lama — tambah entri baru.
const MIGRATIONS = [
  ['001_init', [
    `CREATE TABLE IF NOT EXISTS users (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(60) NOT NULL UNIQUE,
      role ENUM('master','admin','finance') NOT NULL,
      pin_hash VARCHAR(200) NOT NULL,
      must_change_pin TINYINT NOT NULL DEFAULT 1,
      active TINYINT NOT NULL DEFAULT 1,
      failed_attempts INT NOT NULL DEFAULT 0,
      locked_until DATETIME NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS sessions (
      token_hash CHAR(64) PRIMARY KEY,
      user_id INT NOT NULL,
      expires_at DATETIME NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS settings (k VARCHAR(50) PRIMARY KEY, v VARCHAR(255) NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS parties (
      id INT AUTO_INCREMENT PRIMARY KEY,
      kind ENUM('customer','supplier') NOT NULL,
      name VARCHAR(120) NOT NULL,
      phone VARCHAR(40) NULL,
      address VARCHAR(255) NULL,
      term_days INT NOT NULL DEFAULT 30,
      price_rule TEXT NULL,
      notes TEXT NULL,
      active TINYINT NOT NULL DEFAULT 1,
      UNIQUE KEY uq_party (kind, name)
    )`,
    `CREATE TABLE IF NOT EXISTS units (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(30) NOT NULL UNIQUE,
      kg_per_unit DECIMAL(12,4) NULL,
      active TINYINT NOT NULL DEFAULT 1
    )`,
    `CREATE TABLE IF NOT EXISTS items (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(80) NOT NULL UNIQUE,
      default_unit_id INT NOT NULL,
      sort_order INT NOT NULL DEFAULT 0,
      active TINYINT NOT NULL DEFAULT 1,
      FOREIGN KEY (default_unit_id) REFERENCES units(id)
    )`,
    `CREATE TABLE IF NOT EXISTS party_prices (
      id INT AUTO_INCREMENT PRIMARY KEY,
      party_id INT NOT NULL,
      item_id INT NOT NULL,
      unit_id INT NOT NULL,
      price DECIMAL(15,2) NOT NULL,
      note VARCHAR(255) NULL,
      UNIQUE KEY uq_pp (party_id, item_id, unit_id),
      FOREIGN KEY (party_id) REFERENCES parties(id) ON DELETE CASCADE,
      FOREIGN KEY (item_id) REFERENCES items(id),
      FOREIGN KEY (unit_id) REFERENCES units(id)
    )`,
    `CREATE TABLE IF NOT EXISTS invoices (
      id INT AUTO_INCREMENT PRIMARY KEY,
      kind ENUM('sale','purchase') NOT NULL,
      number VARCHAR(40) NOT NULL,
      date DATE NOT NULL,
      party_id INT NOT NULL,
      due_date DATE NOT NULL,
      po_ref VARCHAR(120) NULL,
      notes TEXT NULL,
      imported_total DECIMAL(15,2) NULL,
      diff_note TEXT NULL,
      created_by INT NULL,
      updated_by INT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inv (kind, number),
      KEY ix_inv_date (kind, date),
      FOREIGN KEY (party_id) REFERENCES parties(id)
    )`,
    `CREATE TABLE IF NOT EXISTS invoice_lines (
      id INT AUTO_INCREMENT PRIMARY KEY,
      invoice_id INT NOT NULL,
      item_id INT NOT NULL,
      unit_id INT NOT NULL,
      qty DECIMAL(14,3) NOT NULL,
      price DECIMAL(15,2) NOT NULL,
      cost_price DECIMAL(15,2) NULL,
      note VARCHAR(255) NULL,
      sort INT NOT NULL DEFAULT 0,
      FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE,
      FOREIGN KEY (item_id) REFERENCES items(id),
      FOREIGN KEY (unit_id) REFERENCES units(id)
    )`,
    `CREATE TABLE IF NOT EXISTS payments (
      id INT AUTO_INCREMENT PRIMARY KEY,
      kind ENUM('sale','purchase') NOT NULL,
      date DATE NOT NULL,
      party_id INT NOT NULL,
      method ENUM('cash','transfer','giro','lainnya') NOT NULL,
      reference VARCHAR(120) NULL,
      amount DECIMAL(15,2) NOT NULL,
      notes TEXT NULL,
      created_by INT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (party_id) REFERENCES parties(id)
    )`,
    `CREATE TABLE IF NOT EXISTS allocations (
      id INT AUTO_INCREMENT PRIMARY KEY,
      payment_id INT NOT NULL,
      invoice_id INT NOT NULL,
      amount DECIMAL(15,2) NOT NULL,
      UNIQUE KEY uq_alloc (payment_id, invoice_id),
      FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE CASCADE,
      FOREIGN KEY (invoice_id) REFERENCES invoices(id)
    )`,
    `CREATE TABLE IF NOT EXISTS adjustments (
      id INT AUTO_INCREMENT PRIMARY KEY,
      invoice_id INT NOT NULL,
      date DATE NOT NULL,
      type ENUM('retur','susut','pembulatan','diskon','lainnya') NOT NULL,
      amount DECIMAL(15,2) NOT NULL,
      qty DECIMAL(14,3) NULL,
      note VARCHAR(255) NOT NULL,
      created_by INT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS activity_log (
      id INT AUTO_INCREMENT PRIMARY KEY,
      at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      user_id INT NULL,
      user_name VARCHAR(60) NULL,
      action VARCHAR(40) NOT NULL,
      entity VARCHAR(40) NOT NULL,
      entity_id INT NULL,
      detail TEXT NULL,
      KEY ix_log_at (at)
    )`,
    `INSERT IGNORE INTO units (name, kg_per_unit) VALUES ('kg',1),('ikat',15),('peti',NULL),('tray',NULL),('butir',NULL)`,
    `INSERT IGNORE INTO items (name, default_unit_id, sort_order) VALUES
      ('Telor Curah',1,10),('Telor Omega',1,20),('Telor Putih',1,30),('Tray/Peti',4,40),('Telor Retak',1,50),('Telor Bocor',1,60)`,
    `INSERT IGNORE INTO settings (k, v) VALUES ('next_sale_no','1'),('company_name','Distribusi Telur')`,
  ]],
  // v2.0 — Kas & Bank. Rekening di pembayaran OPSIONAL (keputusan user).
  ['002_kas_bank', [
    `CREATE TABLE IF NOT EXISTS accounts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(80) NOT NULL UNIQUE,
      type ENUM('kas','bank') NOT NULL,
      bank VARCHAR(30) NULL,
      account_no VARCHAR(40) NULL,
      opening_balance DECIMAL(15,2) NOT NULL DEFAULT 0,
      opening_date DATE NULL,
      sort_order INT NOT NULL DEFAULT 0,
      active TINYINT NOT NULL DEFAULT 1
    )`,
    `CREATE TABLE IF NOT EXISTS cash_categories (
      id INT AUTO_INCREMENT PRIMARY KEY,
      kind ENUM('biaya','pemasukan','modal','prive') NOT NULL,
      name VARCHAR(80) NOT NULL,
      active TINYINT NOT NULL DEFAULT 1,
      UNIQUE KEY uq_cat (kind, name)
    )`,
    `CREATE TABLE IF NOT EXISTS cash_txns (
      id INT AUTO_INCREMENT PRIMARY KEY,
      date DATE NOT NULL,
      kind ENUM('biaya','pemasukan','modal','prive','transfer') NOT NULL,
      account_id INT NOT NULL,
      to_account_id INT NULL,
      category_id INT NULL,
      amount DECIMAL(15,2) NOT NULL,
      reference VARCHAR(120) NULL,
      note VARCHAR(255) NULL,
      created_by INT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY ix_cash_date (date),
      FOREIGN KEY (account_id) REFERENCES accounts(id),
      FOREIGN KEY (to_account_id) REFERENCES accounts(id),
      FOREIGN KEY (category_id) REFERENCES cash_categories(id)
    )`,
    addColumn('payments', 'account_id', 'INT NULL'),
    `INSERT IGNORE INTO accounts (name, type, sort_order) VALUES ('Kas Tunai', 'kas', 0)`,
    `INSERT IGNORE INTO cash_categories (kind, name) VALUES
      ('biaya','Transport & Ongkir'),('biaya','Gaji & Upah'),('biaya','Sewa'),('biaya','Listrik, Air & Internet'),
      ('biaya','Kemasan & Tray'),('biaya','Biaya Bank'),('biaya','Lain-lain'),
      ('pemasukan','Pendapatan Lain'),('pemasukan','Bunga Bank'),('modal','Setoran Modal'),('prive','Penarikan Pemilik')`,
    `INSERT IGNORE INTO settings (k, v) VALUES ('company_address',''),('company_phone','')`,
  ]],
  // v3.0 — rekonsiliasi bank + jurnal memorial.
  ['003_rekonsiliasi_jurnal', [
    `CREATE TABLE IF NOT EXISTS bank_lines (
      id INT AUTO_INCREMENT PRIMARY KEY,
      account_id INT NOT NULL,
      date DATE NOT NULL,
      description VARCHAR(500) NOT NULL DEFAULT '',
      amount DECIMAL(15,2) NOT NULL,
      balance DECIMAL(15,2) NULL,
      line_key CHAR(64) NOT NULL,
      batch VARCHAR(60) NULL,
      status ENUM('unmatched','matched','ignored') NOT NULL DEFAULT 'unmatched',
      match_src ENUM('payment','cash') NULL,
      match_id INT NULL,
      note VARCHAR(255) NULL,
      created_by INT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_bank_line (account_id, line_key),
      KEY ix_bank_date (account_id, date),
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    )`,
    `CREATE TABLE IF NOT EXISTS journal_entries (
      id INT AUTO_INCREMENT PRIMARY KEY,
      date DATE NOT NULL,
      memo VARCHAR(255) NOT NULL,
      created_by INT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY ix_je_date (date)
    )`,
    `CREATE TABLE IF NOT EXISTS journal_lines (
      id INT AUTO_INCREMENT PRIMARY KEY,
      entry_id INT NOT NULL,
      coa VARCHAR(20) NOT NULL,
      debit DECIMAL(15,2) NOT NULL DEFAULT 0,
      credit DECIMAL(15,2) NOT NULL DEFAULT 0,
      note VARCHAR(255) NULL,
      FOREIGN KEY (entry_id) REFERENCES journal_entries(id) ON DELETE CASCADE
    )`,
  ]],
  // v3.3 — import "1 baris sheet = 1 invoice apa adanya": No Inv boleh dobel (hasil import), user memberi
  // catatan. Invoice yang diketik manual tetap dicek dobel di aplikasi (routes/invoices.js).
  ['004_no_inv_boleh_dobel', [
    addIndex('invoices', 'ix_inv_number', '(kind, number)'), // dulu sebelum unik dilepas: FK/query tetap punya indeks
    dropIndex('invoices', 'uq_inv'),
    addColumn('invoices', 'import_seq', 'SMALLINT NULL'), // urutan kemunculan No Inv di sheet (1, 2, ...); NULL = manual / import lama (digabung)
    addColumn('invoices', 'dup_note', 'TEXT NULL'), // catatan user untuk No Inv dobel
  ]],
  // v4.0 — multi-perusahaan (keputusan user 2026-10-29): APG = perusahaan 1 (SEMUA data lama), GTA = perusahaan 2 dengan
  // pembukuan lengkap sendiri. Data transaksi & master customer/supplier & rekening per perusahaan; barang, satuan,
  // kategori kas & user dipakai bersama. Pengaturan per perusahaan: kunci settings berawalan "c<id>." (lib.skey).
  ['005_multi_perusahaan', [
    `CREATE TABLE IF NOT EXISTS companies (
      id INT PRIMARY KEY,
      code VARCHAR(10) NOT NULL UNIQUE,
      name VARCHAR(120) NOT NULL,
      sort_order INT NOT NULL DEFAULT 0
    )`,
    `INSERT IGNORE INTO companies (id, code, name, sort_order) VALUES (1, 'APG', 'APG / Farm', 1), (2, 'GTA', 'PT Gudang Telur Anugrah', 2)`,
    ...['parties', 'invoices', 'payments', 'accounts', 'cash_txns', 'journal_entries'].map((t) => addColumn(t, 'company_id', 'INT NOT NULL DEFAULT 1')),
    addColumn('activity_log', 'company_id', 'INT NULL'),
    // customer APG yang penjualannya = PEMBELIAN PT GTA dari APG (tag di sheet Global)
    addColumn('parties', 'gta_purchase', 'TINYINT NOT NULL DEFAULT 0'),
    // nama customer/supplier & rekening unik PER perusahaan (indeks baru dibuat dulu, baru yang lama dilepas)
    addIndex('parties', 'uq_party_co', '(company_id, kind, name)', true),
    dropIndex('parties', 'uq_party'),
    addIndex('accounts', 'uq_account_co', '(company_id, name)', true),
    dropIndex('accounts', 'name'),
    addIndex('invoices', 'ix_inv_co_number', '(company_id, kind, number)'),
    addIndex('invoices', 'ix_inv_co_date', '(company_id, kind, date)'),
    addIndex('payments', 'ix_pay_co_date', '(company_id, kind, date)'),
    `UPDATE parties SET gta_purchase = 1 WHERE company_id = 1 AND kind = 'customer' AND name IN ('Angel', 'Adi', 'Adi D', 'Potteria Restaurant')`,
    `INSERT IGNORE INTO accounts (company_id, name, type, sort_order) VALUES (2, 'Kas Tunai', 'kas', 0)`,
  ]],
  // v4.1 — "Tarik dari APG": nota pembelian GTA hasil salinan invoice penjualan APG (customer bertanda Pembelian GTA)
  // menyimpan id invoice APG asalnya: tarik ulang tidak dobel, perubahan di APG terdeteksi.
  ['006_tarik_dari_apg', [
    addColumn('invoices', 'source_invoice_id', 'INT NULL'),
    addIndex('invoices', 'ix_inv_source', '(company_id, source_invoice_id)'),
  ]],
  // v4.2 — penjualan GTA dari sheet "SiscaAR Telur - GTA": referensi No Nota Tagihan (PI) & No Receive (GR) di samping
  // NO PO (po_ref); customer bertanda cabang Hari-Hari dihitung dengan rumus Hari-Hari (server/hariHari.js).
  ['007_penjualan_gta', [
    addColumn('parties', 'hh_branch', 'TINYINT NOT NULL DEFAULT 0'),
    addColumn('invoices', 'ref_pi', 'VARCHAR(60) NULL'),
    addColumn('invoices', 'ref_gr', 'VARCHAR(60) NULL'),
    addColumn('invoices', 'hh_susut', 'DECIMAL(14,3) NULL'), // terisi = invoice dihitung rumus Hari-Hari saat import
    addColumn('invoices', 'hh_disc', 'DECIMAL(15,2) NULL'), // diskon Hari-Hari (juga dicatat sebagai penyesuaian "diskon")
  ]],
  // v5.0 — Peran & izin yang bisa diatur (RBAC). TIDAK ada peran yang di-hardcode di logika; "master" hanyalah peran
  // bibit yang kebetulan semua izinnya tercentang. Selalu ada 1 user SUPERADMIN (tak bisa dihapus/dinonaktifkan).
  // Izin lama (PERMS statis) dipindah ke tabel; kolom users.role lama DIBIARKAN demi aman (tidak di-drop).
  ['008_rbac', [
    `CREATE TABLE IF NOT EXISTS roles (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(40) NOT NULL UNIQUE,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS role_permissions (
      role_id INT NOT NULL,
      perm VARCHAR(40) NOT NULL,
      PRIMARY KEY (role_id, perm),
      FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE
    )`,
    addColumn('users', 'role_id', 'INT NULL'),
    addColumn('users', 'is_superadmin', 'TINYINT NOT NULL DEFAULT 0'),
    addIndex('users', 'ix_user_role', '(role_id)'),
    // Longgarkan kolom role lama (ENUM) jadi VARCHAR agar bisa memuat nama peran kustom (role_id = sumber kebenaran).
    async (conn) => {
      const [[c]] = await conn.query("SELECT COLUMN_TYPE t FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'users' AND column_name = 'role'");
      if (c && /^enum/i.test(c.t)) await conn.query('ALTER TABLE users MODIFY COLUMN role VARCHAR(40) NULL');
    },
    // Peran bibit dengan id tetap (deterministik untuk seed izin & backfill).
    `INSERT IGNORE INTO roles (id, name) VALUES (1, 'master'), (2, 'admin'), (3, 'finance')`,
    // Nama izin SAMA dengan PERMS lama (invoice, master=master data, import, payment, adjust, note, view, cash) supaya
    // requirePerm di seluruh route tak berubah; ditambah izin pengelolaan yang dulu di-hardcode role master.
    // master = semua izin
    `INSERT IGNORE INTO role_permissions (role_id, perm) VALUES
      (1,'invoice'),(1,'master'),(1,'import'),(1,'payment'),(1,'adjust'),(1,'note'),(1,'view'),(1,'cash'),
      (1,'users'),(1,'roles'),(1,'settings'),(1,'backup'),(1,'approve')`,
    // admin = invoice, master data, import, catatan, lihat (sama seperti PERMS.admin lama)
    `INSERT IGNORE INTO role_permissions (role_id, perm) VALUES
      (2,'invoice'),(2,'master'),(2,'import'),(2,'note'),(2,'view')`,
    // finance = pembayaran, penyesuaian, catatan, lihat, kas (sama seperti PERMS.finance lama)
    `INSERT IGNORE INTO role_permissions (role_id, perm) VALUES
      (3,'payment'),(3,'adjust'),(3,'note'),(3,'view'),(3,'cash')`,
    // backfill role_id dari kolom role lama (hanya mengisi yang masih NULL)
    `UPDATE users SET role_id = CASE role WHEN 'master' THEN 1 WHEN 'admin' THEN 2 WHEN 'finance' THEN 3 END WHERE role_id IS NULL`,
    // SUPERADMIN = master pertama (instalasi lama). DB baru: di-set saat setup user pertama.
    `UPDATE users SET is_superadmin = 1 WHERE role_id = 1 ORDER BY id LIMIT 1`,
  ]],
  // v5.1 — Antrean persetujuan (2 jenis saja): edit invoice yang sudah dibayar (keputusan #1) &
  // write-off/pembulatan di atas ambang Rp 100.000 (keputusan #2). Perubahan ditahan sampai pemegang izin 'approve' menyetujui.
  ['009_approvals', [
    `CREATE TABLE IF NOT EXISTS pending_approvals (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      type ENUM('invoice_edit','writeoff') NOT NULL,
      target_id INT NOT NULL,
      payload JSON NOT NULL,
      summary VARCHAR(255) NULL,
      status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
      requested_by INT NULL,
      requested_by_name VARCHAR(60) NULL,
      decided_by INT NULL,
      decided_by_name VARCHAR(60) NULL,
      decided_at DATETIME NULL,
      note VARCHAR(255) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX ix_pa_queue (company_id, status, type, target_id)
    )`,
  ]],
  // Fase A — Peran per-perusahaan: 1 user bisa punya peran berbeda di tiap perusahaan (mis. Admin di APG, Manager di GTA).
  // users.role_id tetap jadi peran BAWAAN (dipakai bila perusahaan belum punya penugasan khusus & untuk anchor SUPERADMIN).
  ['010_user_company_roles', [
    `CREATE TABLE IF NOT EXISTS user_company_roles (
      user_id INT NOT NULL,
      company_id INT NOT NULL,
      role_id INT NOT NULL,
      PRIMARY KEY (user_id, company_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (role_id) REFERENCES roles(id)
    )`,
    // Backfill idempoten: tiap user × tiap perusahaan yang sudah ada = peran bawaan user. Tetap seperti sekarang
    // sampai master menetapkan peran berbeda per perusahaan lewat layar Kelola User.
    `INSERT IGNORE INTO user_company_roles (user_id, company_id, role_id)
       SELECT u.id, c.id, u.role_id FROM users u CROSS JOIN companies c WHERE u.role_id IS NOT NULL`,
  ]],
  // Fase B — Workflow persetujuan dokumen (Penjualan & Pembelian): Admin buat → Manager setujui → CEO validasi (kunci).
  // Antrean 2-aksi lama (pending_approvals) DILEBUR ke sini: izin 'approve' dipecah jadi 'approve_manager' & 'approve_ceo'.
  ['011_doc_workflow', [
    addColumn('invoices', 'wf_mgr_by', 'INT NULL'),
    addColumn('invoices', 'wf_mgr_name', 'VARCHAR(60) NULL'),
    addColumn('invoices', 'wf_mgr_at', 'DATETIME NULL'),
    addColumn('invoices', 'wf_ceo_by', 'INT NULL'),
    addColumn('invoices', 'wf_ceo_name', 'VARCHAR(60) NULL'),
    addColumn('invoices', 'wf_ceo_at', 'DATETIME NULL'),
    addIndex('invoices', 'ix_inv_wf', '(company_id, kind, wf_mgr_at, wf_ceo_at)'),
    // Pecah izin 'approve' lama jadi dua langkah. master (role 1) memegang keduanya.
    `DELETE FROM role_permissions WHERE perm = 'approve'`,
    `INSERT IGNORE INTO role_permissions (role_id, perm) VALUES (1,'approve_manager'),(1,'approve_ceo')`,
  ]],
  // Fase C — Pemetaan APG→GTA: customer APG (mis. "Angel") → customer PENJUALAN GTA (mis. "PT Agrinesia Raya").
  // Saat "Tarik dari APG", selain nota pembelian GTA dari APG/Farm, dibuat juga draft PENJUALAN GTA ke customer
  // hasil pemetaan ini (harga diisi manual). company_id = perusahaan GTA yang menjual. 1 customer APG → 1 customer GTA.
  ['012_gta_sale_mapping', [
    `CREATE TABLE IF NOT EXISTS gta_sale_mapping (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      apg_party_id INT NOT NULL,
      gta_party_id INT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_gta_map (company_id, apg_party_id)
    )`,
  ]],
  // v5.5.0 — RBAC GRANULAR: izin lama yang "digabung" (invoice, master, cash, …) diturunkan jadi izin
  // per-fitur-per-aksi (penjualan.insert, barang.delete, …) di perms.js. ADITIF & idempoten: izin granular
  // DITAMBAHKAN berdasarkan izin lama tiap peran, jadi akses tiap peran TETAP SAMA setelah deploy —
  // KECUALI peran 'admin' tidak mendapat dashboard.view & laporan.view (permintaan user). Izin lama dibiarkan
  // (diabaikan kode baru; hilang sendiri saat peran diedit lewat editor baru). Aman di-rollback ke v5.4.x.
  ['013_granular_rbac', [
    async (conn) => {
      const [roles] = await conn.query('SELECT id, name FROM roles');
      const [perms] = await conn.query('SELECT role_id, perm FROM role_permissions');
      const oldByRole = new Map();
      for (const p of perms) { if (!oldByRole.has(p.role_id)) oldByRole.set(p.role_id, new Set()); oldByRole.get(p.role_id).add(p.perm); }
      for (const role of roles) {
        const want = newPermsForRole(oldByRole.get(role.id) || new Set(), role.name);
        if (!want.size) continue;
        await conn.query('INSERT IGNORE INTO role_permissions (role_id, perm) VALUES ?', [[...want].map((p) => [role.id, p])]);
      }
    },
  ]],
  // Justifikasi per baris laporan Cek Qty Beli↔Jual: catatan + tanda "sudah dijelaskan".
  // Kunci = perusahaan + customer + tanggal + barang + satuan (sama dengan grup baris laporan).
  ['014_qty_check_notes', [
    `CREATE TABLE IF NOT EXISTS qty_check_notes (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      customer VARCHAR(120) NOT NULL,
      trx_date DATE NOT NULL,
      item VARCHAR(120) NOT NULL,
      unit VARCHAR(30) NOT NULL,
      note TEXT NULL,
      acknowledged TINYINT NOT NULL DEFAULT 0,
      updated_by INT NULL,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_qcn (company_id, customer, trx_date, item, unit)
    )`,
  ]],
];

function indexExists(conn, table, name) {
  return conn.query('SELECT COUNT(*) AS n FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?', [table, name])
    .then(([[{ n }]]) => n > 0);
}
function addIndex(table, name, cols, unique = false) {
  return async (conn) => { if (!await indexExists(conn, table, name)) await conn.query(`ALTER TABLE \`${table}\` ADD ${unique ? 'UNIQUE ' : ''}INDEX \`${name}\` ${cols}`); };
}
function dropIndex(table, name) {
  return async (conn) => { if (await indexExists(conn, table, name)) await conn.query(`ALTER TABLE \`${table}\` DROP INDEX \`${name}\``); };
}

// ALTER TABLE ADD COLUMN yang aman diulang (MySQL 8 tidak punya ADD COLUMN IF NOT EXISTS).
function addColumn(table, column, def) {
  return async (conn) => {
    const [[{ n }]] = await conn.query(
      'SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?', [table, column]);
    if (!n) await conn.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${def}`);
  };
}

// DDL MySQL tidak bisa di-rollback, jadi migrasi yang terputus meninggalkan sebagian tabel.
// Karena itu setiap pernyataan wajib aman diulang (IF NOT EXISTS / INSERT IGNORE): start berikutnya
// melanjutkan sisanya. GET_LOCK mencegah dua proses yang start bersamaan bermigrasi berbarengan.
async function migrate(pool) {
  const conn = await pool.getConnection();
  try {
    const [[{ ok }]] = await conn.query("SELECT GET_LOCK('telur_erp_migrate', 30) AS ok");
    if (ok !== 1) throw new Error('Migrasi database sedang dijalankan proses lain, coba lagi sebentar');
    await conn.query(`CREATE TABLE IF NOT EXISTS schema_migrations (id VARCHAR(60) PRIMARY KEY, applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
    const [done] = await conn.query('SELECT id FROM schema_migrations');
    const applied = new Set(done.map((r) => r.id));
    for (const [id, stmts] of MIGRATIONS) {
      if (applied.has(id)) continue;
      for (const s of stmts) await (typeof s === 'function' ? s(conn) : conn.query(s));
      await conn.query('INSERT INTO schema_migrations (id) VALUES (?)', [id]);
    }
  } finally {
    await conn.query("SELECT RELEASE_LOCK('telur_erp_migrate')").catch(() => {});
    conn.release();
  }
}

module.exports = { createPool, migrate, connConfig };
