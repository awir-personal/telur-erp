# Rencana Perbaikan Keamanan + RBAC + Antrean Persetujuan

Status: **Lapis 1, 2, 3 (v5.0.0) + Fase A (v5.1.0) + Fase B workflow dokumen + auto‑logout 00:00 WIB + Fase C pemetaan/auto‑flow APG→GTA (v5.2.0) SELESAI & TERVERIFIKASI (lokal) di branch `security-rbac-approval`** — belum di‑push (app live, deploy = push ke main; menunggu review user). Catatan penting Fase B/C sebagaimana DIBANGUN (menyesuaikan/menggantikan keputusan di bawah): (a) workflow berlaku untuk **Penjualan DAN Pembelian**; (b) langkah **CEO = validasi final, LEPAS dari pembayaran** (keputusan final user 2026‑12‑30, membatalkan "validasi uang masuk"); (c) izin `approve` **dipecah** → `approve_manager` + `approve_ceo`; (d) **antrean `pending_approvals` (Lapis 3) DILEBUR** ke workflow — write‑off > Rp100rb kini butuh `approve_ceo`, `approvalsLib.js`/`applyWriteoff` dihapus; (e) **auto‑logout**: sesi berakhir 00:00 WIB (ganti TTL 12 jam). Uji: `npm test` 44/44, `scratchpad/sec` s8 17/17 + s9 16/16 + s10 11/11, build hijau.
Dasar: hasil security assessment 2026‑12‑29 + keputusan user. Satu paket besar, deploy menyusul persetujuan user.

## Keputusan user (acuan, jangan ditanya ulang)
1. Edit invoice yang sudah dibayar: **boleh**, tapi total baru **≥ yang sudah dibayar**, DAN lewat **antrean persetujuan**.
2. Write‑off/pembulatan: ada **ambang Rp 100.000**; di atas itu lewat antrean persetujuan.
3. Admin **tidak boleh** membuat pembayaran lewat Import (tegakkan pemisahan tugas).
4. Laporan keuangan/kas: **hanya master & finance** (admin tidak).
5. Peran **sepenuhnya konfigurable, tanpa hardcode** di logika. Selalu ada **1 user SUPERADMIN** yang tak bisa dihapus/dinonaktifkan (role‑nya boleh diedit).

## Prinsip keamanan RBAC (keputusan Claude atas "sisanya")
- Tidak ada `if role === 'master'` di kode. "master" = peran bibit yang kebetulan semua izinnya tercentang.
- **SUPERADMIN**: `users.is_superadmin = 1` pada user hasil setup pertama. Tak bisa dihapus, tak bisa dinonaktifkan. Role boleh diedit.
- **Aturan integritas (bukan hardcode peran):**
  - (a) **Anti naik‑diri‑sendiri:** aktor tak bisa memberi izin yang ia sendiri tak punya; tak bisa mengedit izin perannya sendiri.
  - (b) **Anti terkunci total:** izin `roles`/`users` tak bisa dicabut dari pemegang aktif terakhir.
  - Tanpa (a), antrean persetujuan tak berarti (orang bisa mencentang `approve` lalu ACC write‑off‑nya sendiri).

## Katalog izin (atomik) — 13 izin, nama MENGIKUTI yang lama (minim churn; `requirePerm` lama tak berubah)
`invoice` (input invoice jual/beli), `master` (master data), `import`, `payment`, `adjust`, `note`, `view`, `cash` (Kas & Bank + SEMUA laporan keuangan — jadi batas keputusan #4), `users`, `roles`, `settings`, `backup`, `approve`.
> Catatan: rencana awal memakai nama `sales/purchase/masterdata/reports`. Saat implementasi dipilih mempertahankan token lama (`invoice/master/note`, dan `cash` sekaligus memuat laporan keuangan) supaya seluruh `requirePerm(...)` di route tidak perlu diubah — jauh lebih kecil risikonya.

Peran bibit (id tetap 1/2/3):
- **master** (1) = semua 13 izin (dipakai SUPERADMIN).
- **admin** (2) = `invoice, master, import, note, view`.
- **finance** (3) = `payment, adjust, note, view, cash`.

## Lapis 1 — Perbaikan keamanan  ✅ SELESAI & TERVERIFIKASI (lokal)
- **T‑1 brute‑force/lockout** (`server/routes/auth.js`): hitungan gagal dibuat **atomik** (`UPDATE ... IF(failed_attempts+1>=MAX ...)`), + **rate‑limit per‑IP** opsional (`server/rateLimit.js`, nyala di `server/index.js` produksi: 30/15 menit, mati saat test). Terbukti: 20 salah paralel kini mengunci; request ke‑6/IP → 429.
- **T‑2 over‑alokasi pembayaran** (`server/routes/payments.js`): validasi sisa dipindah **ke dalam transaksi** + `SELECT ... FOR UPDATE` pada baris invoice. Terbukti: 6 bayar serentak → 1 lolos, 5 ditolak.
- Suite lama 40/40 hijau; tanpa dependency baru.

### Masih dalam Lapis 1 (pengerasan ringan, BELUM dikerjakan)
- Batasi rentang angka di `reqNum` (hindari 500 dari DECIMAL overflow → kembalikan 400).
- `req.body` null‑safe di endpoint publik (`auth.js` login/setup) — hindari 500 saat body non‑JSON.
- Header keamanan (helmet/CSP/HSTS/X‑Frame‑Options) di `app.js` — uji CSP (Tailwind).
- Rate‑limit global ringan + perkecil limit body untuk rute publik.
- `mysql2` ≥3.25.0 + `noBackslashEscapes: true` (upgrade minor aman); JANGAN `audit fix --force` (merusak vite/react‑router). Naikkan parameter scrypt; backup diperlakukan rahasia.

## Lapis 2 — RBAC konfigurable  ✅ SELESAI & TERVERIFIKASI (lokal)
Migrasi **008_rbac** (idempoten; tak mengubah entri lama):
- `roles(id, name UNIQUE)`, `role_permissions(role_id, perm, PK, FK ON DELETE CASCADE)`, `users.role_id`, `users.is_superadmin`.
- Kolom `role` lama di‑MODIFY jadi `VARCHAR(40) NULL` (muat nama peran kustom); tetap jadi cermin nama peran, `role_id` = sumber kebenaran.
- Seed 3 peran bibit (id 1/2/3) + izinnya; backfill `role_id` dari `role`; `is_superadmin=1` pada master pertama. **Backfill diuji lewat simulasi upgrade DB lama** (`scratchpad/sec/s7_upgrade.js`).
- `server/auth.js`: `can(user, perm)` baca set izin dari `role_permissions` (dimuat sekali per request di `authenticate`); tidak ada lagi `role==='master'`. Helper di `server/rbac.js`.
- Endpoint: `server/routes/roles.js` (CRUD peran + izin), `/users` pakai `role_id`. Aturan (a)/(b) + SUPERADMIN ditegakkan. Endpoint yang dulu hardcoded master kini pakai izin: `users`→'users', `settings`/`logs`→'settings', `backup`→'backup'.
- Keputusan #3: import TIDAK membuat payment kecuali pengimpor punya izin `payment` (field `paymentsSkipped`). Keputusan #4: GET laporan keuangan + Kas & Bank + dashboard‑cash butuh izin `cash`.
- Frontend: menu `Peran` (centang izin, nonaktif untuk izin yang aktor tak punya), dropdown peran + badge ⭐SUPERADMIN di Users, filter menu & tab Laporan per izin, kartu kas Dashboard disembunyikan tanpa `cash`.

## Lapis 3 — Antrean persetujuan  ✅ SELESAI & TERVERIFIKASI (lokal)
Migrasi **009_approvals**: `pending_approvals(id, company_id, type ENUM('invoice_edit','writeoff'), target_id, payload JSON, summary, status, requested_by(_name), decided_by(_name), decided_at, note, created_at)`.
- **2 jenis aksi** (dibatasi): (1) edit invoice yang `paid>0` — total baru ≥ terbayar lalu antre; (2) write‑off/pembulatan (`/round`) yang |nilai| > **Rp 100.000** (`WRITEOFF_APPROVAL_LIMIT` di `calc.js`). Di bawah ambang langsung berlaku.
- Submit menahan perubahan (satu pending per invoice/jenis). Pemegang izin `approve` menyetujui → diterapkan dalam transaksi (validasi ulang total≥paid, atas nama pengaju) / menolak (alasan wajib). `server/routes/approvals.js`; inti edit/write‑off difaktorkan jadi `applyInvoiceUpdate`/`applyWriteoff` di `invoices.js`.
- Dashboard: hitungan "menunggu persetujuan" untuk pemegang `approve`; menu `Persetujuan`; form invoice/round menampilkan status "menunggu persetujuan".
- **Keputusan desain (perlu konfirmasi user):** yang MENYETUJUI harus pemegang izin `approve` (bawaan hanya master). **Self‑approval diizinkan** (master boleh ACC permintaannya sendiri) supaya pemilik tunggal tidak terkunci; kontrol inti tetap jalan karena admin/finance tak punya `approve`. Kalau user mau wajib "orang lain", tinggal tambah cek `requested_by <> approver`.

## Fase A — Peran per‑perusahaan + switcher sudut pandang  ✅ SELESAI & TERVERIFIKASI (lokal, v5.1.0)
Migrasi **010_user_company_roles** (idempoten): tabel `user_company_roles(user_id, company_id, role_id)` + backfill (tiap user × tiap perusahaan = peran bawaannya). `users.role_id` tetap jadi peran BAWAAN / anchor SUPERADMIN.
- **Peran efektif di‑resolve PER‑PERUSAHAAN di `companyScope`** (setelah `req.cid` diketahui): penugasan khusus perusahaan itu kalau ada, selain itu peran bawaan. `authenticate` tak lagi memuat izin (hanya user + anchor). Jadi 1 user bisa Admin di APG, Manager di GTA.
- Kelola User (`routes/auth.js`): `GET /users` mengembalikan `companyRoles`; create/edit menerima `roles` = `{ <company_id>: role_id }` (atau `role_id` tunggal untuk semua perusahaan); `assertCanGrant` per peran; peran bawaan = peran APG. `routes/roles.js`: hitung pemakai & larangan hapus peran kini juga memperhitungkan `user_company_roles`.
- **Switcher "👁 Lihat sebagai"** (keputusan #6: hanya pembuat app / SUPERADMIN): header `X-Act-As: <userId>` dihormati HANYA bila pelaku sesungguhnya `is_superadmin`. `req.realUser` = pemilik sesi; `req.user` = user yang diperankan (sudut pandang + izin + audit = user itu — POV jujur). `/auth/me` → `canSwitch`, `actingAs`; `/auth/switch-users` (gate pelaku sesungguhnya). Frontend: dropdown header + banner kuning "Mode lihat sebagai …". `src/api.js` kirim `X-Act-As` dari localStorage; dibersihkan saat logout.
- **3 user contoh** lewat `scripts/seed-demo-users.js <db>` (LOKAL saja, pengaman menolak DB dengan SUPERADMIN lain): Admin1 (admin), Manager1 (peran baru `manager` = invoice/master/note/view/approve), **Adi Syah** (master / SUPERADMIN). Diuji visual di browser: login Adi → beralih ke Admin1 → menu menyusut jadi hak admin + banner; edit user → dropdown peran per perusahaan tersimpan.
- Verifikasi: `scratchpad/sec/s8_facea.js` **17/17** (resolve per‑perusahaan, requirePerm ikut perusahaan, switcher gate & POV, hapus peran dipakai ditolak); `npm test` 43/43; `vite build` hijau.

## Keputusan user lanjutan (2026‑12‑30, acuan Fase B/C — jangan ditanya ulang)
1. **Role dipakai bersama** antar perusahaan, hanya PENUGASANnya per‑perusahaan (sudah di Fase A).
2. **Workflow approval dokumen (Fase B)**: Admin buat → checklist **Manager** → checklist **CEO** (validasi "uang masuk"). Edit setelah suatu langkah di‑ACC → langkah itu (dan di atasnya) **batal & harus di‑ACC ulang**; sebelum di‑ACC, Admin bebas edit; setelah CEO validasi → terkunci untuk Admin & Manager (ubah lewat CEO). Approval = **checklist oleh user sesuai perannya**.
3. **CEO** = peran terpisah (boleh di‑rename). **Adi = master/SUPERADMIN**. Untuk 3 user contoh, master (Adi) memegang langkah CEO.
4. Workflow **diterapkan seluas mungkin** supaya langsung bisa dites (mulai Penjualan).
5. Notifikasi = highlight + indikator Dashboard saja (tanpa email/WA).
6. Switcher khusus Adi (sudah di Fase A).
7. **Auto‑flow APG→GTA (Fase C)**: penjualan APG bertanda "jual ke customer GTA" → otomatis jadi di GTA: Pembelian dari APG **dan** Penjualan ke customer hasil **Master Mapping** (mis. Angel → PT Agrinesia Raya; konsep `pairs` dari ESB Telur Template). **Harga jual GTA diinput manual.** Masuk workflow approval juga (Admin checklist → CEO).

## Uji & rilis
- `npm test` **43/43 hijau** (termasuk: pemisahan tugas #3, alur approval #1/#2, SUPERADMIN tak bisa nonaktif). Verifikasi tambahan di `scratchpad/sec/`: `s5_rbac.js` (22 cek RBAC), `s6_decisions.js` (#4), `s7_upgrade.js` (backfill upgrade DB lama). Frontend `vite build` hijau (62 modul).
- v5.0.0 (package.json). PROJECT_BRIEF + kedua salinan skill diperbarui. **Belum di‑push** — keputusan push ada di user (app live).
- Pengerasan ringan Lapis 1 (reqNum bound, helmet, mysql2 upgrade, scrypt) masih opsional, belum dikerjakan (lihat atas).

## Risiko/catatan
- Self‑approval diizinkan (lihat Lapis 3) — konfirmasi ke user.
- body‑parser 2.3.0 CVE‑2026‑111181: **crash tak tereproduksi** di Node 22 (5 varian payload). Upgrade tetap disarankan. Belum jadi temuan.
- mysql2 CVE‑2026‑139877: prasyarat `NO_BACKSLASH_ESCAPES` TIDAK aktif lokal; cek di Railway. Upgrade preventif.
