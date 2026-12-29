---
name: telur-erp-continue
description: Muat konteks lengkap untuk melanjutkan development Telur ERP - ERP distribusi telur berbasis web (Node + Express + React + MySQL, hosting Railway, PWA) - penjualan format sheet, pembelian, pembayaran multi-invoice, selisih & pembulatan, piutang/hutang, Kas & Bank, rekonsiliasi bank, jurnal & laporan keuangan, backup, master user nama+PIN, import sheet. Pakai ini setiap mulai sesi baru untuk kerja di project ini.
---

# Melanjutkan Telur ERP

Lokasi: `C:\Users\Han\Downloads\Claude\telur-erp`. Repo private `awir-personal/telur-erp` (branch `main`). **LIVE: https://telur-erp-production.up.railway.app**, dan setiap push ke `main` langsung ter-deploy ke data asli user di server. Jadi rilis = produksi: tes dulu dengan lengkap, dan migrasi harus aman.

1. **Baca `PROJECT_BRIEF.md` sampai habis dulu.** Isinya keputusan user yang sudah dikonfirmasi, model data, hak akses, aturan import/rekonsiliasi/jurnal, dan jebakan yang pernah ditemui.
2. Cek kondisi nyata, jangan percaya ingatan: `git status`, `git log -5`, versi di `package.json`, service MySQL80 (`Get-Service MySQL80`).
3. **Data asli:** `telur_erp_db` (lokal) atau MySQL Railway berisi data sungguhan user. Jangan pernah tes di sana; baca-saja untuk inventarisasi. Untuk menguji migrasi: salin dulu ke DB `*_zz`.
4. **User menjalankan app-nya sendiri secara paralel** (`Jalankan Telur ERP.bat`, port 3200, folder `dist`). Untuk uji UI pakai preview `telur-erp-uitest` = `scripts/uitest.js` (port 3299, DB `telur_erp_uitest_zz`, build `npx vite build --outDir dist-uitest`). **Jangan pernah** `npm run build` / `vite build` ke `dist` saat app user mungkin jalan, dan hentikan hanya PID milik sendiri, bukan berdasarkan nama proses atau port.
5. Keputusan besar (model data, alur bisnis/akuntansi, hak akses, hosting) → **tanya & challenge user dulu** lewat AskUserQuestion.

## Aturan rilis (selalu, tanpa diminta)

1. Versi di `package.json` mengikuti **konvensi semua app user: vX.Y** (X = perubahan besar, Y = perubahan kecil/bug, angka ketiga selalu 0). Tampil di pojok kiri bawah.
2. `npm test` harus hijau. Untuk logika baru: tambah tes, lalu buktikan tes itu gagal kalau kodenya dirusak (mutation test).
3. Build sukses (ke `dist-uitest` untuk uji; `dist` dibangun sendiri oleh .bat user).
4. Update `PROJECT_BRIEF.md` (riwayat versi + keputusan baru).
5. Update **kedua** salinan skill ini (identik): `telur-erp\.claude\skills\telur-erp-continue\SKILL.md` dan `C:\Users\Han\Downloads\Claude\.claude\skills\telur-erp-continue\SKILL.md`.
6. Commit & push ke `main`.
7. Verifikasi UI di browser preview kalau perubahannya terlihat di layar. Klik lewat `find`/`ref` (koordinat sering meleset), ketik sungguhan.

## Yang paling mudah dilanggar

- Harga beli diketik per invoice; margin memakai itu. **Laporan keuangan** memakai HPP **periodik**, dengan selisih keduanya ditampilkan sebagai kontrol. Jangan satukan diam-diam.
- Rekening di pembayaran **opsional** (keputusan user). Pembayaran tanpa rekening masuk akun 1102 "Kas/Bank belum ditentukan" dan bisa diisi lewat cocok manual di rekonsiliasi.
- Mutasi kas sebelum tanggal saldo awal rekening: di Kas & Bank tidak dihitung, di jurnal sisi kasnya ke 3301 Ekuitas Saldo Awal. Dua aturan ini harus selalu sama.
- Selisih tidak boleh dihapus otomatis. Selalu tampilkan, lalu user justifikasi/ubah/bulatkan sendiri.
- Master tidak boleh bisa melihat PIN; hanya reset (PIN sementara tampil sekali, wajib diganti).
- Migrasi DB: tambah entri baru di `MIGRATIONS` (`server/db.js`), jangan ubah entri lama, dan setiap pernyataan harus aman diulang (IF NOT EXISTS / INSERT IGNORE / `addColumn`), karena DDL MySQL tidak bisa di-rollback.
- Transaksi yang sudah dicocokkan di rekonsiliasi tidak boleh dihapus sebelum cocoknya dibatalkan.
- Di PC user, `npm` di PowerShell diblokir. Suruh pakai `Jalankan Telur ERP.bat` atau `npm.cmd`.
- Heredoc Bash merusak backslash; pakai tool Edit/Write untuk kode yang penuh escape.
- Nilai angka dari mysql2 sudah berupa number (`decimalNumbers: true`). `{x && <JSX/>}` dengan x = 0 akan merender "0" di layar.
- Import sheet dibaca mulai kolom "Tanggal" (sheet user punya kolom centang A-B sejak Okt 2026). Sarankan upload .xlsx, bukan .csv: CSV Google Sheet membulatkan angka tampilan sehingga muncul selisih total palsu.
- **No Inv tidak unik sejak v3.3**: import = 1 baris sheet 1 invoice apa adanya (keputusan user), nomor dobel ditandai sampai diberi catatan. Jangan kembalikan ke "digabung" tanpa bertanya. Invoice manual tetap dicek dobel di aplikasi, bukan di DB.
- Export ESB Simple Purchase (`src/lib/esb.mjs`) harus tetap persis template user (25 kolom, Sheet1, kolom kosong = sel tidak ada). Ubah isian tetap (Head Office / Main Warehouse / Credit) hanya kalau user minta.
- **Multi-perusahaan sejak v4.0 (APG = 1, GTA = 2)**: SETIAP query transaksi/master customer-supplier/rekening wajib difilter `company_id = req.cid`; id dari request selalu dicek milik perusahaan aktif (404 kalau bukan). Tes isolasi di `test/api.test.js` memotret laporan APG sebelum/sesudah data GTA - tambahkan endpoint baru ke `snapPaths`. v4.1 sudah: "Tarik dari APG" (`server/routes/gta.js`, salinan ditandai `source_invoice_id`, perubahan hanya diterapkan kalau dicentang). v4.2 sudah: penjualan GTA - import sheet format GTA (`parseSheet` mode gta, Nominal = tagihan bukan pembayaran) + rumus Hari-Hari di `server/hariHari.js` (baris = qty kirim, diskon = penyesuaian "diskon", `parties.hh_branch`) + Export ESB Simple Sales (`esbSalesAoa`, 2 baris atas template disalin persis). Rencana bertahap v4.0-v4.2 SELESAI.
- **Peran per-perusahaan + switcher v5.1.0 (Fase A, branch `security-rbac-approval`, BELUM di-push)**: migrasi 010 `user_company_roles` — 1 user bisa beda peran tiap perusahaan; `users.role_id` = peran BAWAAN/anchor SUPERADMIN. Peran efektif di-resolve **per-perusahaan di `server/company.js` companyScope** (bukan lagi `authenticate`, yang kini cuma muat user + anchor). Kelola User: `roles` = {company_id: role_id}; `routes/roles.js` memperhitungkan `user_company_roles`. **Switcher "Lihat sebagai"** khusus Adi/SUPERADMIN: `X-Act-As` dihormati hanya bila `req.realUser.is_superadmin`; `req.realUser` (pemilik sesi) vs `req.user` (yang diperankan, jujur termasuk audit); `/auth/switch-users`, `canSwitch`/`actingAs`; `src/api.js` kirim `X-Act-As`; banner di `App.jsx`. `scripts/seed-demo-users.js <db>` (LOKAL, pengaman) = Admin1/Manager1/Adi Syah + peran `manager`. **Keputusan user 2026-12-30 untuk Fase B/C** (jangan tanya ulang) ada di `SECURITY_REDESIGN_PLAN.md`: Fase B workflow approval dokumen Penjualan (Admin→Manager→CEO, edit membatalkan ACC downstream, CEO-lock), CEO = peran terpisah (Adi=master pegang CEO), Fase C Master Mapping customer + auto-flow APG→GTA (harga jual GTA manual).
- **Keamanan + RBAC + persetujuan v5.0.0 (branch `security-rbac-approval`, BELUM di-push — tunggu review user)**: izin dibaca dari `roles`/`role_permissions` (migrasi 008); `can(user,perm)` di `server/auth.js` pakai `req.user.perms` (Set dari DB), **tak ada `role==='master'` di logika**. 13 izin: `invoice, master, import, payment, adjust, note, view, cash, users, roles, settings, backup, approve`. Selalu ada 1 **SUPERADMIN** (`users.is_superadmin`, tak bisa dihapus/nonaktif; setup set role_id=1+superadmin). Aturan integritas di `server/rbac.js` + `routes/roles.js`: (a) aktor tak bisa memberi izin yang ia tak punya / tak bisa ubah peran sendiri, (b) izin `users`/`roles` tak boleh kehilangan pemegang aktif terakhir. Keputusan #3: import tak buat payment kecuali punya `payment` (`paymentsSkipped`). Keputusan #4: laporan keuangan+Kas&Bank+saldo-kas dashboard butuh `cash` (gate `requirePerm('cash')`). **Antrean persetujuan** (migrasi 009 `pending_approvals`, `routes/approvals.js`): HANYA 2 jenis — edit invoice `paid>0` (total baru ≥ terbayar) & write-off `/round` di atas `WRITEOFF_APPROVAL_LIMIT` (Rp 100.000 di `calc.js`); inti di `applyInvoiceUpdate`/`applyWriteoff` (`invoices.js`). Self-approval diizinkan (perlu konfirmasi user). Lengkapnya: `SECURITY_REDESIGN_PLAN.md`. Pengerasan ringan Lapis 1 (helmet, reqNum bound, mysql2 upgrade, scrypt) masih opsional.
