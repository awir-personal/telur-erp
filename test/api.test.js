// Tes alur API lengkap terhadap database TERPISAH (telur_erp_test_zz) yang dibuat & dihapus sendiri.
// Butuh MySQL lokal menyala. Tidak pernah menyentuh telur_erp_db.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const { createPool, migrate, connConfig } = require('../server/db');
const { createApp } = require('../server/app');
const sample = require('./fixtures/sheet-sample');
const { round2 } = require('../server/calc');

const DB = 'telur_erp_test_zz';
let pool, server, base;

async function dropDb() {
  const cfg = connConfig(DB);
  const c = await mysql.createConnection({ ...cfg, database: undefined });
  await c.query(`DROP DATABASE IF EXISTS \`${DB}\``);
  await c.end();
}

async function call(method, path, body, token) {
  const res = await fetch(base + path, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}
const ok = async (p) => { const r = await p; assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r.body; };
// v4.0: request atas nama perusahaan tertentu (header X-Company). Tanpa header = APG (perusahaan 1).
async function callC(cid, method, path, body, token) {
  const res = await fetch(base + path, {
    method, headers: { 'content-type': 'application/json', 'x-company': String(cid), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

test.before(async () => {
  await dropDb();
  pool = await createPool(DB);
  await migrate(pool);
  await migrate(pool); // migrasi idempoten
  const app = createApp(pool, { setupCode: 'kode-uji', loginDelayMs: 0, quiet: true });
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
test.after(async () => {
  server?.close();
  await pool?.end();
  await dropDb();
});

const S = {};

test('setup master pertama, hanya sekali, wajib kode setup', async () => {
  assert.equal((await ok(call('GET', '/auth/status'))).needsSetup, true);
  assert.equal((await call('POST', '/auth/setup', { name: 'Bos', pin: '135790', setupCode: 'salah' })).status, 400);
  assert.equal((await call('POST', '/auth/setup', { name: 'Bos', pin: '111111', setupCode: 'kode-uji' })).status, 400); // PIN lemah
  await ok(call('POST', '/auth/setup', { name: 'Bos', pin: '135790', setupCode: 'kode-uji' }));
  assert.equal((await call('POST', '/auth/setup', { name: 'Lain', pin: '135790', setupCode: 'kode-uji' })).status, 400);
  S.master = (await ok(call('POST', '/auth/login', { name: 'bos', pin: '135790' }))).token; // nama tidak peka huruf besar
});

test('sesi berakhir 00:00 WIB: expiry = tengah malam WIB berikutnya, dan ditolak setelah lewat', async () => {
  const A = require('../server/auth');
  // invarian: selalu jatuh di 00:00:00 WIB, selalu di masa depan, ≤ 24 jam
  const WIB = 7 * 3600000;
  for (const now of [Date.UTC(2026, 11, 30, 10), Date.UTC(2026, 11, 30, 20), Date.UTC(2026, 11, 30, 16, 59)]) {
    const r = A.nextMidnightWibUtc(now);
    const wib = new Date(r.getTime() + WIB);
    assert.deepEqual([wib.getUTCHours(), wib.getUTCMinutes(), wib.getUTCSeconds()], [0, 0, 0]);
    assert.ok(r.getTime() > now && r.getTime() - now <= 24 * 3600000);
  }
  // login mengembalikan expiresAt = tengah malam WIB berikutnya (toleransi 5 dtk)
  const lr = await ok(call('POST', '/auth/login', { name: 'bos', pin: '135790' }));
  assert.ok(typeof lr.expiresAt === 'number' && Math.abs(lr.expiresAt - A.nextMidnightWibUtc().getTime()) < 5000, String(lr.expiresAt));
  assert.ok(lr.expiresAt > Date.now());
  // paksa sesi ke masa lalu → request berikutnya 401
  await pool.query('UPDATE sessions SET expires_at = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE token_hash = ?', [A.sha256(lr.token)]);
  assert.equal((await call('GET', '/auth/me', null, lr.token)).status, 401);
});

test('master buat user, PIN sementara wajib diganti, reset PIN, kunci setelah 5x salah', async () => {
  assert.equal((await call('GET', '/users')).status, 401);
  const a = await ok(call('POST', '/users', { name: 'Admin1', role: 'admin' }, S.master));
  const f = await ok(call('POST', '/users', { name: 'Fin1', role: 'finance' }, S.master));
  assert.match(a.tempPin, /^\d{6}$/);
  const la = await ok(call('POST', '/auth/login', { name: 'Admin1', pin: a.tempPin }));
  assert.equal(la.user.must_change_pin, 1);
  assert.equal((await call('GET', '/parties', null, la.token)).status, 403); // belum ganti PIN
  await ok(call('POST', '/auth/change-pin', { oldPin: a.tempPin, newPin: '246813' }, la.token));
  S.admin = la.token;
  assert.equal((await call('GET', '/parties', null, S.admin)).status, 200);

  const lf = await ok(call('POST', '/auth/login', { name: 'Fin1', pin: f.tempPin }));
  await ok(call('POST', '/auth/change-pin', { oldPin: f.tempPin, newPin: '975310' }, lf.token));
  S.fin = lf.token;

  // User list tidak pernah memuat PIN/hash
  const users = await ok(call('GET', '/users', null, S.master));
  assert.ok(users.every((u) => !('pin_hash' in u)));
  assert.equal((await call('GET', '/users', null, S.admin)).status, 403);

  // 5x salah → terkunci, PIN benar pun ditolak; reset master membuka kunci
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/auth/login', { name: 'Fin1', pin: '000001' })).status, 401);
  assert.equal((await call('POST', '/auth/login', { name: 'Fin1', pin: '975310' })).status, 429);
  const reset = await ok(call('POST', `/users/${f.id}/reset-pin`, null, S.master));
  assert.equal((await call('GET', '/auth/me', null, S.fin)).status, 401); // sesi lama diputus
  const lf2 = await ok(call('POST', '/auth/login', { name: 'Fin1', pin: reset.tempPin }));
  await ok(call('POST', '/auth/change-pin', { oldPin: reset.tempPin, newPin: '864209' }, lf2.token));
  S.fin = lf2.token;

  // Master terakhir tidak bisa dinonaktifkan
  const me = (await ok(call('GET', '/auth/me', null, S.master))).user;
  assert.equal((await call('PUT', `/users/${me.id}`, { active: false }, S.master)).status, 400);
});

test('master data + hak akses per peran', async () => {
  const c = await ok(call('POST', '/parties', { kind: 'customer', name: 'Toko Uji 2099', term_days: 14 }, S.admin));
  S.cust = c.id;
  S.cust2 = (await ok(call('POST', '/parties', { kind: 'customer', name: 'Toko Lain 2099' }, S.admin))).id;
  S.supp = (await ok(call('POST', '/parties', { kind: 'supplier', name: 'Peternak Uji 2099' }, S.admin))).id;
  assert.equal((await call('POST', '/parties', { kind: 'customer', name: 'toko uji 2099' }, S.admin)).status, 400); // dobel
  assert.equal((await call('POST', '/parties', { kind: 'customer', name: 'X' }, S.fin)).status, 403);
  const items = await ok(call('GET', '/items', null, S.fin));
  S.curah = items.find((i) => i.name === 'Telor Curah').id;
  S.putih = items.find((i) => i.name === 'Telor Putih').id;
  const units = await ok(call('GET', '/units', null, S.fin));
  S.kg = units.find((u) => u.name === 'kg').id;
  S.ikat = units.find((u) => u.name === 'ikat').id;
  await ok(call('PUT', `/parties/${S.cust}/prices`, { prices: [{ item_id: S.curah, unit_id: S.kg, price: 28500 }] }, S.admin));
  const sug = await ok(call('GET', `/price-suggest?party_id=${S.cust}&item_id=${S.curah}&unit_id=${S.kg}`, null, S.admin));
  assert.deepEqual(sug, { price: 28500, source: 'master' });
});

test('invoice penjualan: nomor otomatis (tertinggi + 1), jatuh tempo dari termin, finance tidak bisa buat', async () => {
  const body = { kind: 'sale', date: '2099-01-10', party_id: S.cust, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 100.8, price: 29000, cost_price: 27000 }] };
  assert.equal((await call('POST', '/invoices', body, S.fin)).status, 403);
  const a = await ok(call('POST', '/invoices', { ...body, number: '5000' }, S.admin)); // nomor awal diketik manual (tak ada lagi setting "nomor berikutnya")
  assert.equal(a.number, '5000');
  const b = await ok(call('POST', '/invoices', { ...body, lines: [{ item_id: S.putih, unit_id: S.ikat, qty: 2, price: 420000 }] }, S.admin));
  assert.equal(b.number, '5001');
  const manual = await ok(call('POST', '/invoices', { ...body, number: '5010' }, S.admin));
  assert.equal(manual.number, '5010');
  assert.equal((await ok(call('POST', '/invoices', body, S.admin))).number, '5011'); // otomatis = tertinggi (5010) + 1
  assert.equal((await call('POST', '/invoices', { ...body, number: '5000' }, S.admin)).status, 400); // dobel
  assert.equal((await call('POST', '/invoices', { ...body, party_id: S.supp }, S.admin)).status, 400); // supplier bukan customer
  assert.equal((await call('POST', '/invoices', { ...body, lines: [] }, S.admin)).status, 400);

  const inv = await ok(call('GET', `/invoices/${a.id}`, null, S.fin));
  assert.equal(inv.total, 2923200);
  assert.equal(inv.due_date, '2099-01-24'); // termin 14 hari
  assert.equal(inv.margin, 201600);
  assert.equal(inv.status, 'belum');
  S.invA = a.id; S.invB = b.id; S.invManual = manual.id;
});

test('pembayaran: banyak bayar ke 1 invoice, 1 bayar ke banyak invoice, batas alokasi', async () => {
  const pay = (body, tok = S.fin) => call('POST', '/payments', { kind: 'sale', party_id: S.cust, method: 'transfer', date: '2099-01-15', ...body }, tok);
  assert.equal((await pay({ amount: 1000, allocations: [] }, S.admin)).status, 403); // admin bukan validator bayar
  await ok(pay({ amount: 1000000, allocations: [{ invoice_id: S.invA, amount: 1000000 }] }));
  await ok(pay({ amount: 900000, method: 'cash', allocations: [{ invoice_id: S.invA, amount: 900000 }] }));
  let inv = await ok(call('GET', `/invoices/${S.invA}`, null, S.fin));
  assert.equal(inv.status, 'sebagian');
  assert.equal(inv.allocations.length, 2);
  assert.equal(inv.outstanding, 1023200);

  // alokasi melebihi sisa ditolak; total alokasi > nominal ditolak
  assert.equal((await pay({ amount: 2000000, allocations: [{ invoice_id: S.invA, amount: 1023201 }] })).status, 400);
  assert.equal((await pay({ amount: 100, allocations: [{ invoice_id: S.invA, amount: 200 }] })).status, 400);
  // invoice customer lain ditolak
  const other = await ok(call('POST', '/invoices', { kind: 'sale', date: '2099-01-10', party_id: S.cust2, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 1, price: 1 }] }, S.admin));
  assert.equal((await pay({ amount: 1, allocations: [{ invoice_id: other.id, amount: 1 }] })).status, 400);

  // satu transfer melunasi sisa A + seluruh B, kurang 113 rupiah, plus sisa 50.000 belum dialokasi
  const p = await ok(pay({ amount: 1023200 + 840000 - 113 + 50000, allocations: [{ invoice_id: S.invA, amount: 1023200 - 113 }, { invoice_id: S.invB, amount: 840000 }] }));
  inv = await ok(call('GET', `/invoices/${S.invA}`, null, S.fin));
  assert.equal(inv.outstanding, 113);
  assert.equal((await ok(call('GET', `/invoices/${S.invB}`, null, S.fin))).status, 'lunas');
  const pd = await ok(call('GET', `/payments/${p.id}`, null, S.fin));
  assert.equal(pd.unallocated, 50000);
  S.bigPay = p.id;

  // tidak bisa hapus invoice yang sudah dibayar
  assert.equal((await call('DELETE', `/invoices/${S.invA}`, null, S.admin)).status, 400);
});

test('selisih: tombol pembulatan, penyesuaian retur, hanya finance/master', async () => {
  assert.equal((await call('POST', `/invoices/${S.invA}/round`, {}, S.admin)).status, 403);
  await ok(call('POST', `/invoices/${S.invA}/round`, { date: '2099-01-15' }, S.fin));
  let inv = await ok(call('GET', `/invoices/${S.invA}`, null, S.fin));
  assert.equal(inv.status, 'lunas');
  assert.equal(inv.adjustments[0].type, 'pembulatan');
  assert.equal(inv.adjustments[0].amount, 113);
  assert.equal((await call('POST', `/invoices/${S.invA}/round`, {}, S.fin)).status, 400); // sudah 0

  // retur mengurangi tagihan invoice manual; keterangan wajib
  assert.equal((await call('POST', `/invoices/${S.invManual}/adjustments`, { date: '2099-01-12', type: 'retur', amount: 290000, qty: 10 }, S.fin)).status, 400);
  await ok(call('POST', `/invoices/${S.invManual}/adjustments`, { date: '2099-01-12', type: 'retur', amount: 290000, qty: 10, note: 'Return 10kg' }, S.fin));
  inv = await ok(call('GET', `/invoices/${S.invManual}`, null, S.fin));
  assert.equal(inv.outstanding, 2923200 - 290000);

  // pembulatan lebih bayar: alokasi dari pembayaran besar, lalu bulatkan negatif
  const pd = await ok(call('GET', `/payments/${S.bigPay}`, null, S.fin));
  await ok(call('PUT', `/payments/${S.bigPay}`, { ...pd, allocations: [...pd.allocations, { invoice_id: S.invManual, amount: 50000 }] }, S.fin));
  assert.equal((await ok(call('GET', `/payments/${S.bigPay}`, null, S.fin))).unallocated, 0);
});

test('laporan aging & margin & stok', async () => {
  const aging = await ok(call('GET', '/reports/aging?kind=sale&as_of=2099-03-01', null, S.fin));
  const row = aging.rows.find((r) => r.party_name === 'Toko Uji 2099');
  const manual = await ok(call('GET', `/invoices/${S.invManual}`, null, S.fin));
  assert.ok(row.total > 0);
  assert.ok(row.invoices.some((i) => i.id === S.invManual && i.outstanding === manual.outstanding && i.bucket === 'd31_60'));
  assert.ok(!row.invoices.some((i) => i.id === S.invA)); // lunas tidak muncul

  await ok(call('POST', '/invoices', { kind: 'purchase', date: '2099-01-09', party_id: S.supp, lines: [{ item_id: S.curah, unit_id: S.ikat, qty: 20, price: 400000 }] }, S.admin));
  const stock = await ok(call('GET', '/reports/stock?from=2099-01-01&to=2099-01-31', null, S.fin));
  const cur = stock.items.find((i) => i.item === 'Telor Curah' && i.unit === 'kg');
  assert.equal(cur.in, 300); // 20 ikat × 15 kg
  assert.ok(cur.out > 0);

  const margin = await ok(call('GET', '/reports/margin?from=2099-01-01&to=2099-01-31', null, S.fin));
  assert.equal(margin.rows.find((r) => r.id === S.invA).margin, 201600);
  assert.equal(margin.rows.find((r) => r.id === S.invB).missingCost, 1);
});

test('import sheet contoh: preview, commit, selisih 3860 muncul & bisa dijustifikasi', async () => {
  assert.equal((await call('POST', '/import/preview', { rows: sample }, S.fin)).status, 403);
  const prev = await ok(call('POST', '/import/preview', { rows: sample }, S.admin));
  assert.equal(prev.invoices.length, 17); // v3.3: 1 baris sheet = 1 invoice, 3860 (2 baris) jadi 2 invoice
  const res = await ok(call('POST', '/import/commit', { rows: sample }, S.master)); // master: punya import + payment (lihat pemisahan tugas #3)
  assert.equal(res.imported.length, 17);
  assert.ok(res.imported.includes('3860 (baris 12)') && res.imported.includes('3860 (baris 13)'));
  assert.ok(res.created.customers.includes('Home Made'));
  assert.ok(res.created.items.length === 0); // semua barang sudah ada di master
  const again = await ok(call('POST', '/import/commit', { rows: sample }, S.admin));
  assert.equal(again.imported.length, 0); // tidak dobel, termasuk kedua baris 3860
  assert.equal(again.skipped.length, 17);
  assert.ok(again.skipped.includes('3860 (baris 13): baris ini sudah pernah diimport'));
  assert.ok((await ok(call('POST', '/import/preview', { rows: sample }, S.admin))).invoices.every((i) => i.exists));

  // 3860: 2 invoice bernomor sama, data tiap baris apa adanya; Nominal baris ke-2 membayar keduanya
  const list = await ok(call('GET', '/invoices?kind=sale&q=3860', null, S.fin));
  const both = list.filter((x) => x.number === '3860').sort((x, y) => x.import_seq - y.import_seq);
  assert.equal(both.length, 2);
  const [i3860, i3860b] = both;
  assert.deepEqual([i3860.import_seq, i3860.total, i3860.importDiff, i3860.diffOpen], [1, 9057043, 16070, true]);
  assert.deepEqual([i3860b.import_seq, i3860b.total, i3860b.paid, i3860b.status, i3860b.importDiff], [2, 2160000, 2160000, 'lunas', 0]);
  assert.equal(i3860.paid, 10933000 - 2160000);
  for (const x of both) assert.deepEqual([x.dupCount, x.dupOpen], [2, true]);
  const pays3860 = await ok(call('GET', `/payments?kind=sale&party_id=${i3860.party_id}`, null, S.fin));
  assert.equal(pays3860.find((p) => p.amount === 10933000).unallocated, 0);
  const selisih = await ok(call('GET', '/invoices?kind=sale&status=selisih', null, S.fin));
  assert.equal(selisih.filter((x) => x.number === '3860').length, 2); // nomor dobel belum dicatat
  assert.ok(selisih.some((x) => x.number === '3858')); // harga kosong
  assert.equal((await ok(call('GET', '/dashboard', null, S.fin))).todo.dupOpen, 2);

  // catatan No Inv dobel -> hilang dari daftar tindak lanjut
  assert.equal((await call('PUT', `/invoices/${i3860b.id}/dup-note`, { dup_note: 'x' }, S.fin)).status, 200);
  await ok(call('PUT', `/invoices/${i3860b.id}/dup-note`, { dup_note: 'Baris tambahan Super (Cash) di invoice yang sama' }, S.fin));
  assert.equal((await ok(call('GET', `/invoices/${i3860b.id}`, null, S.fin))).dupOpen, false);
  assert.equal((await ok(call('GET', `/invoices/${i3860.id}`, null, S.fin))).dupOpen, true); // tiap invoice dicatat sendiri
  assert.equal((await ok(call('GET', '/dashboard', null, S.fin))).todo.dupOpen, 1);

  // invoice manual tetap tidak boleh memakai nomor yang sudah ada; invoice dobel hasil import tetap bisa diedit
  const manualBody = { kind: 'sale', date: '2026-01-02', party_id: i3860.party_id, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 1, price: 1 }] };
  assert.equal((await call('POST', '/invoices', { ...manualBody, number: '3860' }, S.admin)).status, 400);
  // i3860b SUDAH lunas → edit langsung berlaku selama total ≥ terbayar (Fase B: lock/approval, bukan antrean terpisah).
  const full = await ok(call('GET', `/invoices/${i3860b.id}`, null, S.fin));
  const sameLines = full.lines.map((l) => ({ item_id: l.item_id, unit_id: l.unit_id, qty: l.qty, price: l.price }));
  await ok(call('PUT', `/invoices/${i3860b.id}`, { ...manualBody, number: '3860', notes: 'diedit', lines: sameLines }, S.admin));
  assert.equal((await ok(call('GET', `/invoices/${i3860b.id}`, null, S.fin))).notes, 'diedit');

  // nomor yang dulu diimport dengan cara LAMA (digabung, import_seq NULL) / diketik manual -> semua barisnya dilewati
  const legacy = await ok(call('POST', '/invoices', { ...manualBody, number: 'LAMA-2099' }, S.admin));
  const rowsLegacy = [sample[0], sample[1], ...[1, 2].map(() => ['5-Jan-99', 'LAMA-2099', 'Cash', '1', '1.000', ...Array(10).fill(''), '1.000', '', '', ''])];
  const rl = await ok(call('POST', '/import/commit', { rows: rowsLegacy }, S.admin));
  assert.deepEqual([rl.imported.length, rl.skipped], [0, ['LAMA-2099 (baris 3): nomor sudah ada', 'LAMA-2099 (baris 4): nomor sudah ada']]);
  await ok(call('DELETE', `/invoices/${legacy.id}`, null, S.admin));

  assert.equal((await call('POST', `/invoices/${i3860.id}/accept-import-total`, {}, S.fin)).status, 400); // alasan wajib
  await ok(call('POST', `/invoices/${i3860.id}/accept-import-total`, { note: 'Ongkir 16.070 tidak tercatat di kolom' }, S.fin));
  const after = await ok(call('GET', `/invoices/${i3860.id}`, null, S.fin));
  assert.equal(after.diffOpen, false);
  assert.equal(after.outstanding, 9073113 - (10933000 - 2160000)); // = 300.113, sama seperti saat masih digabung

  // Nominal di sheet lebih besar dari invoice → sisanya jadi saldo belum dialokasi, bukan lebih bayar.
  const over = [sample[0], sample[1], ['5-Jan-99', 'X99', 'Lebih Bayar 2099', '10', '1.000', ...Array(10).fill(''), '10.000', '5-Jan-99', '15.000,00', 'Cash']];
  await ok(call('POST', '/import/commit', { rows: over }, S.master));
  const [inv] = await ok(call('GET', '/invoices?kind=sale&q=X99', null, S.fin));
  assert.equal(inv.status, 'lunas');
  assert.equal(inv.paid, 10000);
  const pays = await ok(call('GET', `/payments?kind=sale&party_id=${inv.party_id}`, null, S.fin));
  assert.equal(pays[0].unallocated, 5000);
});

test('pemisahan tugas #3: admin boleh impor invoice tapi TIDAK membuat pembayaran dari kolom Nominal', async () => {
  const rows = [sample[0], sample[1], ['5-Jan-99', 'ADM99', 'Admin TanpaBayar 2099', '10', '1.000', ...Array(10).fill(''), '10.000', '5-Jan-99', '8.000,00', 'Cash']];
  const res = await ok(call('POST', '/import/commit', { rows }, S.admin));
  assert.equal(res.paymentsSkipped, 1); // 1 pembayaran dilewati karena admin tak punya izin bayar
  assert.ok(res.skipped.some((s) => /tidak punya izin pembayaran/i.test(s)));
  const [inv] = await ok(call('GET', '/invoices?kind=sale&q=ADM99', null, S.fin));
  assert.equal(inv.paid, 0); // invoice masuk, tapi tanpa pembayaran
  const pays = await ok(call('GET', `/payments?kind=sale&party_id=${inv.party_id}`, null, S.fin));
  assert.equal(pays.length, 0);
});

test('Workflow #1: edit invoice lunas (total ≥ terbayar) langsung berlaku; rantai Manager→CEO + lock', async () => {
  // invoice baru total 200.000, dibayar 150.000
  const inv = await ok(call('POST', '/invoices', { kind: 'sale', date: '2099-08-01', party_id: S.cust, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 10, price: 20000 }] }, S.admin));
  await ok(call('POST', '/payments', { kind: 'sale', party_id: S.cust, method: 'cash', date: '2099-08-02', amount: 150000, allocations: [{ invoice_id: inv.id, amount: 150000 }] }, S.fin));
  const line = (qty, price) => ({ kind: 'sale', date: '2099-08-01', party_id: S.cust, lines: [{ item_id: S.curah, unit_id: S.kg, qty, price }] });
  // total baru 100.000 < 150.000 terbayar → ditolak
  assert.equal((await call('PUT', `/invoices/${inv.id}`, line(10, 10000), S.admin)).status, 400);
  // total baru 250.000 ≥ terbayar → langsung berlaku (tak ada antrean)
  await ok(call('PUT', `/invoices/${inv.id}`, line(10, 25000), S.admin));
  assert.equal((await ok(call('GET', `/invoices/${inv.id}`, null, S.fin))).total, 250000);

  // Rantai persetujuan: admin tak boleh menyetujui; CEO tak bisa sebelum Manager
  assert.equal((await call('POST', `/invoices/${inv.id}/approve-manager`, {}, S.admin)).status, 403);
  assert.equal((await call('POST', `/invoices/${inv.id}/approve-ceo`, {}, S.master)).status, 400); // belum disetujui Manager
  await ok(call('POST', `/invoices/${inv.id}/approve-manager`, {}, S.master));
  assert.equal((await ok(call('GET', `/invoices/${inv.id}`, null, S.fin))).wf_status, 'manager');
  await ok(call('POST', `/invoices/${inv.id}/approve-ceo`, {}, S.master));
  const locked = await ok(call('GET', `/invoices/${inv.id}`, null, S.fin));
  assert.deepEqual([locked.wf_status, locked.wf_locked], ['ceo', true]);
  // terkunci: admin tak bisa edit; master (approve_ceo) bisa, & editnya mereset ke draft
  assert.equal((await call('PUT', `/invoices/${inv.id}`, line(10, 25000), S.admin)).status, 403);
  await ok(call('PUT', `/invoices/${inv.id}`, { ...line(10, 25000), notes: 'oleh CEO' }, S.master));
  assert.equal((await ok(call('GET', `/invoices/${inv.id}`, null, S.fin))).wf_status, 'draft'); // edit mereset persetujuan
});

test('Workflow #1b: setelah disetujui Manager, admin/finance TAK bisa mengubah dokumen; Manager/CEO bisa; batalkan persetujuan membukanya lagi', async () => {
  const body = { kind: 'sale', date: '2099-09-01', party_id: S.cust, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 10, price: 20000 }] };
  const edit = { ...body, notes: 'ubah', lines: [{ item_id: S.curah, unit_id: S.kg, qty: 10, price: 21000 }] };
  const inv = await ok(call('POST', '/invoices', body, S.admin));
  // draft: admin boleh edit, finance boleh tambah penyesuaian
  await ok(call('PUT', `/invoices/${inv.id}`, edit, S.admin));
  const adj = (await ok(call('POST', `/invoices/${inv.id}/adjustments`, { date: '2099-09-01', type: 'diskon', amount: -1000, note: 'diskon uji' }, S.fin))).id;

  // Manager (master pegang approve) menyetujui → status 'manager'
  await ok(call('POST', `/invoices/${inv.id}/approve-manager`, {}, S.master));
  assert.equal((await ok(call('GET', `/invoices/${inv.id}`, null, S.fin))).wf_status, 'manager');

  // INTI v5.6: begitu disetujui Manager, admin & finance tak boleh mengubah LEWAT CELAH MANA PUN
  assert.equal((await call('PUT', `/invoices/${inv.id}`, edit, S.admin)).status, 403);            // edit isi
  assert.equal((await call('DELETE', `/invoices/${inv.id}`, null, S.admin)).status, 403);         // hapus invoice
  assert.equal((await call('POST', `/invoices/${inv.id}/adjustments`, { date: '2099-09-01', type: 'diskon', amount: -500, note: 'x' }, S.fin)).status, 403); // tambah penyesuaian
  assert.equal((await call('POST', `/invoices/${inv.id}/round`, {}, S.fin)).status, 403);         // pembulatan/write-off
  assert.equal((await call('DELETE', `/adjustments/${adj}`, null, S.fin)).status, 403);           // hapus penyesuaian
  assert.equal((await ok(call('GET', `/invoices/${inv.id}`, null, S.fin))).wf_status, 'manager'); // tak ada yang berubah

  // Pengecualian: Manager/CEO (master) boleh ubah langsung; edit mereset ke draft
  await ok(call('PUT', `/invoices/${inv.id}`, { ...edit, notes: 'oleh atasan' }, S.master));
  assert.equal((await ok(call('GET', `/invoices/${inv.id}`, null, S.fin))).wf_status, 'draft');

  // Jalan keluar: setujui lagi → admin tetap diblokir → Manager batalkan persetujuan → admin boleh edit lagi
  await ok(call('POST', `/invoices/${inv.id}/approve-manager`, {}, S.master));
  assert.equal((await call('PUT', `/invoices/${inv.id}`, edit, S.admin)).status, 403);
  await ok(call('POST', `/invoices/${inv.id}/unapprove-manager`, {}, S.master));
  assert.equal((await ok(call('GET', `/invoices/${inv.id}`, null, S.fin))).wf_status, 'draft');
  await ok(call('PUT', `/invoices/${inv.id}`, edit, S.admin)); // kembali bisa diedit admin
});

test('Inline (v5.7): edit 1 sel lewat PUT mempertahankan nomor, jatuh tempo & baris lain; qty 0 membuang barang', async () => {
  // Kontrak yang diandalkan editor sel di daftar: kirim ulang seluruh baris + field head dari data baris.
  const number = 'INLINE-1', due = '2099-10-20';
  const body = { kind: 'sale', number, date: '2099-10-01', due_date: due, po_ref: 'PO-9', notes: 'catatan', party_id: S.cust,
    lines: [{ item_id: S.curah, unit_id: S.kg, qty: 10, price: 20000 }, { item_id: S.putih, unit_id: S.ikat, qty: 2, price: 5000 }] };
  const inv = await ok(call('POST', '/invoices', body, S.admin));
  const keep = { date: body.date, party_id: S.cust, due_date: due, number, po_ref: 'PO-9', notes: 'catatan' };
  // "edit sel harga curah": baris putih tetap dikirim apa adanya
  await ok(call('PUT', `/invoices/${inv.id}`, { ...keep, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 10, price: 25000 }, { item_id: S.putih, unit_id: S.ikat, qty: 2, price: 5000 }] }, S.admin));
  const d1 = await ok(call('GET', `/invoices/${inv.id}`, null, S.admin));
  assert.equal(d1.number, number);                              // nomor tak berubah
  assert.equal(d1.due_date, due);                               // jatuh tempo tak di-reset
  assert.equal(d1.lines.length, 2);                             // baris lain tetap ada
  assert.equal(Number(d1.lines.find((l) => l.item_id === S.curah).price), 25000); // sel yang diedit berubah
  assert.equal(Number(d1.lines.find((l) => l.item_id === S.putih).price), 5000);  // baris lain utuh
  assert.equal(Number(d1.total), 10 * 25000 + 2 * 5000);        // total dihitung ulang
  // "qty 0 = buang barang": frontend tak menyertakan baris putih
  await ok(call('PUT', `/invoices/${inv.id}`, { ...keep, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 10, price: 25000 }] }, S.admin));
  const d2 = await ok(call('GET', `/invoices/${inv.id}`, null, S.admin));
  assert.equal(d2.lines.length, 1);
  assert.ok(d2.lines.find((l) => l.item_id === S.curah) && !d2.lines.find((l) => l.item_id === S.putih));
});

test('Workflow #2: write-off > Rp100.000 butuh CEO; ≤ ambang cukup adjust; dokumen terkunci butuh CEO', async () => {
  // outstanding 150.000 (>100rb): finance (adjust, tanpa approve_ceo) → 403; master (approve_ceo) → berlaku
  const big = await ok(call('POST', '/invoices', { kind: 'sale', date: '2099-08-10', party_id: S.cust, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 10, price: 15000 }] }, S.admin));
  assert.equal((await call('POST', `/invoices/${big.id}/round`, { date: '2099-08-11' }, S.fin)).status, 403);
  await ok(call('POST', `/invoices/${big.id}/round`, { date: '2099-08-11' }, S.master));
  assert.equal((await ok(call('GET', `/invoices/${big.id}`, null, S.fin))).outstanding, 0);
  // ≤ ambang: 50.000 → finance langsung
  const small = await ok(call('POST', '/invoices', { kind: 'sale', date: '2099-08-12', party_id: S.cust, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 10, price: 5000 }] }, S.admin));
  await ok(call('POST', `/invoices/${small.id}/round`, { date: '2099-08-13' }, S.fin));
  assert.equal((await ok(call('GET', `/invoices/${small.id}`, null, S.fin))).outstanding, 0);
  // dokumen terkunci CEO: finance tak bisa menambah penyesuaian walau kecil; CEO bisa
  const lk = await ok(call('POST', '/invoices', { kind: 'sale', date: '2099-08-14', party_id: S.cust, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 10, price: 5000 }] }, S.admin));
  await ok(call('POST', `/invoices/${lk.id}/approve-manager`, {}, S.master));
  await ok(call('POST', `/invoices/${lk.id}/approve-ceo`, {}, S.master));
  assert.equal((await call('POST', `/invoices/${lk.id}/round`, { date: '2099-08-15' }, S.fin)).status, 403);
  await ok(call('POST', `/invoices/${lk.id}/round`, { date: '2099-08-15' }, S.master));
  assert.equal((await ok(call('GET', `/invoices/${lk.id}`, null, S.fin))).outstanding, 0);
});

test('nomor otomatis = tertinggi + 1; nomor invoice yang DIHAPUS bebas dipakai lagi', async () => {
  const body = { kind: 'sale', date: '2099-02-01', party_id: S.cust, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 1, price: 1 }] };
  // titik tertinggi dipatok lewat nomor manual besar supaya lepas dari data uji sebelumnya
  const hi = await ok(call('POST', '/invoices', { ...body, number: '90000' }, S.admin));
  const n1 = await ok(call('POST', '/invoices', body, S.admin));
  assert.equal(n1.number, '90001'); // otomatis = tertinggi (90000) + 1
  // hapus 90001 → nomornya bebas → pembuatan berikutnya memakai 90001 LAGI (tidak dilewati permanen)
  await ok(call('DELETE', `/invoices/${n1.id}`, null, S.master));
  const n2 = await ok(call('POST', '/invoices', body, S.admin));
  assert.equal(n2.number, '90001');
  // bersihkan supaya tidak menggeser nomor di test lain
  await ok(call('DELETE', `/invoices/${n2.id}`, null, S.master));
  await ok(call('DELETE', `/invoices/${hi.id}`, null, S.master));
});

test('v2 Kas & Bank: saldo = saldo awal + penerimaan − pembayaran − biaya ± transfer', async () => {
  const accs = await ok(call('GET', '/accounts', null, S.fin));
  const kas = accs.find((a) => a.name === 'Kas Tunai');
  assert.ok(kas);
  assert.equal((await call('POST', '/accounts', { name: 'BCA 2099', type: 'bank' }, S.admin)).status, 403); // admin bukan pengelola kas
  const bca = await ok(call('POST', '/accounts', { name: 'BCA 2099', type: 'bank', bank: 'BCA', opening_balance: 1000000, opening_date: '2099-03-01' }, S.fin));
  S.bca = bca.id; S.kas = kas.id;
  const cats = await ok(call('GET', '/cash/categories', null, S.fin));
  const ongkir = cats.find((c) => c.name === 'Transport & Ongkir');
  const modal = cats.find((c) => c.kind === 'modal');

  // penerimaan customer ke BCA (rekening opsional: tanpa rekening tetap boleh)
  await ok(call('POST', '/payments', { kind: 'sale', party_id: S.cust, method: 'transfer', date: '2099-03-02', amount: 500000, account_id: S.bca, allocations: [] }, S.fin));
  await ok(call('POST', '/payments', { kind: 'sale', party_id: S.cust, method: 'cash', date: '2099-03-02', amount: 7000, allocations: [] }, S.fin));
  // bayar supplier dari BCA
  await ok(call('POST', '/payments', { kind: 'purchase', party_id: S.supp, method: 'transfer', date: '2099-03-03', amount: 200000, account_id: S.bca, allocations: [] }, S.fin));
  // biaya, setor modal ke kas, transfer BCA → kas
  await ok(call('POST', '/cash/txns', { kind: 'biaya', date: '2099-03-04', account_id: S.bca, category_id: ongkir.id, amount: 25000, note: 'Ongkir' }, S.fin));
  await ok(call('POST', '/cash/txns', { kind: 'modal', date: '2099-03-04', account_id: S.kas, category_id: modal.id, amount: 300000 }, S.fin));
  await ok(call('POST', '/cash/txns', { kind: 'transfer', date: '2099-03-05', account_id: S.bca, to_account_id: S.kas, amount: 100000 }, S.fin));
  // sebelum tanggal saldo awal: tidak dihitung (sudah termasuk saldo awal)
  await ok(call('POST', '/cash/txns', { kind: 'biaya', date: '2099-02-20', account_id: S.bca, category_id: ongkir.id, amount: 999, note: 'lama' }, S.fin));
  // validasi
  const same = await call('POST', '/cash/txns', { kind: 'transfer', date: '2099-03-05', account_id: S.bca, to_account_id: S.bca, amount: 1 }, S.fin);
  assert.equal(same.status, 400);
  assert.match(same.body.error, /tidak boleh sama/);
  assert.equal((await call('POST', '/cash/txns', { kind: 'biaya', date: '2099-03-05', account_id: S.bca, category_id: modal.id, amount: 1 }, S.fin)).status, 400);
  assert.equal((await call('POST', '/cash/txns', { kind: 'biaya', date: '2099-03-05', account_id: S.bca, category_id: ongkir.id, amount: 1 }, S.admin)).status, 403);

  const bal = await ok(call('GET', '/cash/balances?as_of=2099-03-31', null, S.fin));
  const b = bal.accounts.find((a) => a.id === S.bca);
  assert.equal(b.balance, 1000000 + 500000 - 200000 - 25000 - 100000);
  assert.equal(b.ignoredBeforeOpening, 1);
  assert.equal(bal.accounts.find((a) => a.id === S.kas).balance, 300000 + 100000);
  assert.ok(bal.paymentsWithoutAccount.count >= 1);

  const led = await ok(call('GET', `/cash/ledger?account_id=${S.bca}&from=2099-03-03&to=2099-03-31`, null, S.fin));
  assert.equal(led.opening, 1500000); // saldo awal + penerimaan 2 Mar
  assert.equal(led.closing, 1175000);
  assert.equal(led.rows.at(-1).balance, 1175000);
  assert.deepEqual(led.rows.map((x) => x.amount), [-200000, -25000, -100000]);
});

test('v2 dashboard: piutang lewat jatuh tempo, hal yang perlu ditindaklanjuti, saldo kas', async () => {
  // invoice yang BELUM jatuh tempo (30 Mar + termin 14 hari) tidak boleh ikut dihitung lewat jatuh tempo
  await ok(call('POST', '/invoices', { kind: 'sale', date: '2099-03-30', party_id: S.cust, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 10, price: 30000 }] }, S.admin));
  const d = await ok(call('GET', '/dashboard?today=2099-03-31', null, S.fin));
  assert.ok(d.receivable.total > 0);
  assert.ok(d.receivable.overdue > 0);
  assert.ok(d.receivable.total - d.receivable.overdue >= 300000);
  assert.ok(d.topOverdue.some((p) => p.party_name === 'Toko Uji 2099'));
  assert.ok(d.todo.zeroPrice >= 1); // 3858 Adi D
  assert.ok(d.todo.unallocatedSale >= 507000);
  assert.equal(d.cash.find((c) => c.id === S.bca).balance, 1175000);
});

test('v3 rekonsiliasi bank: impor, auto-cocok, cocok manual (isi rekening), buat biaya dari mutasi, saldo sama', async () => {
  const pay7000 = (await ok(call('GET', `/payments?kind=sale&party_id=${S.cust}`, null, S.fin))).find((p) => p.amount === 7000 && !p.account_id);
  assert.ok(pay7000);
  const rows = [
    ['Post Date', 'Description', 'Debit', 'Credit', 'Balance'],
    ['02/03/2099', 'TRF MASUK TOKO UJI', '0.00', '500,000.00', '1,500,000.00'],
    ['02/03/2099', 'SETOR TUNAI', '0.00', '7,000.00', '1,507,000.00'],
    ['03/03/2099', 'TRF KE PETERNAK', '200,000.00', '0.00', '1,307,000.00'],
    ['04/03/2099', 'ONGKIR', '25,000.00', '0.00', '1,282,000.00'],
    ['05/03/2099', 'PINDAH KE KAS', '100,000.00', '0.00', '1,182,000.00'],
    ['06/03/2099', 'BIAYA ADM', '6,500.00', '0.00', '1,175,500.00'],
  ];
  assert.equal((await call('POST', '/recon/import', { account_id: S.bca, rows }, S.admin)).status, 403);
  const prev = await ok(call('POST', '/recon/preview', { account_id: S.bca, rows }, S.fin));
  assert.equal(prev.lines.length, 6);
  assert.equal(prev.direction, 'debet_keluar');
  const imp = await ok(call('POST', '/recon/import', { account_id: S.bca, rows }, S.fin));
  assert.deepEqual([imp.inserted, imp.autoMatched], [6, 4]);
  const again = await ok(call('POST', '/recon/import', { account_id: S.bca, rows }, S.fin));
  assert.deepEqual([again.inserted, again.duplicates], [0, 6]);

  const lines = await ok(call('GET', `/recon/lines?account_id=${S.bca}`, null, S.fin));
  const setor = lines.find((l) => l.description === 'SETOR TUNAI');
  const adm = lines.find((l) => l.description === 'BIAYA ADM');
  assert.equal(setor.status, 'unmatched'); // pembayaran tanpa rekening tidak dicocokkan otomatis
  const cand = await ok(call('GET', `/recon/candidates?line_id=${setor.id}`, null, S.fin));
  assert.ok(cand.exact.some((c) => c.src === 'payment' && c.id === pay7000.id && c.assigned === false));
  // arah berbeda ditolak
  const out = lines.find((l) => l.description === 'ONGKIR');
  assert.equal((await call('POST', `/recon/lines/${out.id}/unmatch`, {}, S.fin)).status, 200);
  assert.equal((await call('POST', `/recon/lines/${out.id}/match`, { src: 'payment', id: pay7000.id }, S.fin)).status, 400);
  await ok(call('POST', '/recon/auto-match', { account_id: S.bca }, S.fin)); // ongkir dicocokkan lagi
  await ok(call('POST', `/recon/lines/${setor.id}/match`, { src: 'payment', id: pay7000.id }, S.fin));
  assert.equal((await ok(call('GET', `/payments/${pay7000.id}`, null, S.fin))).account_id, S.bca); // rekening terisi otomatis

  const cats = await ok(call('GET', '/cash/categories', null, S.fin));
  const adminBank = cats.find((c) => c.name === 'Biaya Bank');
  assert.equal((await call('POST', `/recon/lines/${adm.id}/create-cash`, { category_id: cats.find((c) => c.kind === 'pemasukan').id }, S.fin)).status, 400);
  const created = await ok(call('POST', `/recon/lines/${adm.id}/create-cash`, { category_id: adminBank.id }, S.fin));
  assert.equal((await call('DELETE', `/cash/txns/${created.id}`, null, S.fin)).status, 400); // sudah direkonsiliasi

  assert.equal((await call('DELETE', `/payments/${pay7000.id}`, null, S.fin)).status, 400); // sudah direkonsiliasi

  const sum = await ok(call('GET', `/recon/summary?account_id=${S.bca}`, null, S.fin));
  assert.equal(sum.statement.balance, 1175500);
  assert.equal(sum.system.balance, 1175500);
  assert.equal(sum.difference, 0);
  assert.equal(sum.counts.matched.n, 6);
  assert.equal(sum.counts.unmatched, undefined);
  assert.equal((await call('POST', `/recon/lines/${adm.id}/ignore`, {}, S.fin)).status, 400); // alasan wajib

  // Ragu: dua biaya 12.345 berjarak sama dari mutasi → tidak dicocokkan otomatis.
  const lain = cats.find((c) => c.name === 'Lain-lain');
  await ok(call('POST', '/cash/txns', { kind: 'biaya', date: '2099-03-09', account_id: S.bca, category_id: lain.id, amount: 12345 }, S.fin));
  await ok(call('POST', '/cash/txns', { kind: 'biaya', date: '2099-03-11', account_id: S.bca, category_id: lain.id, amount: 12345 }, S.fin));
  const imp2 = await ok(call('POST', '/recon/import', { account_id: S.bca, rows: [['Post Date', 'Description', 'Debit', 'Credit'], ['10/03/2099', 'DUA KANDIDAT', '12,345.00', '0.00']] }, S.fin));
  assert.deepEqual([imp2.inserted, imp2.autoMatched], [1, 0]);
});

test('v3 laporan keuangan: neraca seimbang, HPP periodik dengan nilai persediaan, jurnal memorial', async () => {
  // Barang baru: beli 100 kg @25.000, jual 40 kg → sisa 60 kg bernilai 1.500.000
  const it = await ok(call('POST', '/items', { name: 'Telor Uji 2099', default_unit_id: S.kg, sort_order: 999 }, S.admin));
  await ok(call('POST', '/invoices', { kind: 'purchase', date: '2099-04-01', party_id: S.supp, lines: [{ item_id: it.id, unit_id: S.kg, qty: 100, price: 25000 }] }, S.admin));
  await ok(call('POST', '/invoices', { kind: 'sale', date: '2099-04-02', party_id: S.cust, lines: [{ item_id: it.id, unit_id: S.kg, qty: 40, price: 30000, cost_price: 25000 }] }, S.admin));
  const pl = await ok(call('GET', '/reports/profit-loss?from=2099-04-01&to=2099-04-30', null, S.fin));
  assert.equal(pl.purchases, 2500000);
  assert.equal(pl.inventory.find((x) => x.item === 'Telor Uji 2099').value, 1500000);
  assert.equal(pl.hpp, pl.purchases - pl.purchAdj + pl.invStart - pl.invEnd);
  assert.equal(pl.netIncome, pl.gross + pl.totalOther - pl.totalExp);
  assert.equal(pl.control.hppTyped, 1000000); // 40 kg × 25.000
  assert.equal(pl.sales, 1200000);
  // Telor Curah dijual jauh lebih banyak dari yang dibeli → stok negatif dinilai 0, bukan minus.
  const curah = pl.inventory.find((x) => x.item === 'Telor Curah');
  assert.ok(curah.negative && curah.qty < 0);
  assert.equal(curah.value, 0);

  const bs = await ok(call('GET', '/reports/balance-sheet?as_of=2099-12-31', null, S.fin));
  assert.equal(bs.difference, 0);
  assert.equal(bs.unknown.length, 0);
  assert.equal(bs.assets.find((a) => a.code === `1101-${S.bca}`).amount, 1175500 - 12345 * 2);
  // Uang Muka Pelanggan = sisa penerimaan customer yang belum dialokasikan.
  const pays = await ok(call('GET', '/payments?kind=sale', null, S.fin));
  const unalloc = pays.reduce((s, p) => s + p.unallocated, 0);
  assert.ok(unalloc > 0);
  assert.equal(bs.liabilities.find((x) => x.code === '2201').amount, Math.round(unalloc * 100) / 100);
  const tb = await ok(call('GET', '/reports/ledger?from=2099-01-01&to=2099-12-31', null, S.fin));
  assert.equal(tb.totals.debit, tb.totals.credit);

  // Jurnal memorial: tidak seimbang ditolak; seimbang masuk & neraca tetap seimbang
  const coa = await ok(call('GET', '/coa', null, S.fin));
  const exp = coa.find((c) => c.group === 'biaya').code;
  assert.equal((await call('POST', '/journals', { date: '2099-04-30', memo: 'x', lines: [{ coa: exp, debit: 100 }, { coa: '3101', credit: 90 }] }, S.fin)).status, 400);
  assert.equal((await call('POST', '/journals', { date: '2099-04-30', memo: 'x', lines: [{ coa: 'ngawur', debit: 100 }, { coa: '3101', credit: 100 }] }, S.fin)).status, 400);
  await ok(call('POST', '/journals', { date: '2099-04-30', memo: 'Penyusutan timbangan', lines: [{ coa: exp, debit: 50000 }, { coa: '3101', credit: 50000 }] }, S.fin));
  const bs2 = await ok(call('GET', '/reports/balance-sheet?as_of=2099-12-31', null, S.fin));
  assert.equal(bs2.difference, 0);
  const j = await ok(call('GET', '/reports/journal?from=2099-04-30&to=2099-04-30', null, S.fin));
  assert.ok(j.entries.some((e) => e.src === 'manual' && e.memo === 'Penyusutan timbangan'));
  for (const e of (await ok(call('GET', '/reports/journal?from=2099-01-01&to=2099-12-31', null, S.fin))).entries) {
    const d = e.lines.reduce((s, l) => s + l.debit, 0);
    const c = e.lines.reduce((s, l) => s + l.credit, 0);
    assert.ok(Math.abs(d - c) < 0.005, `jurnal tidak seimbang: ${e.memo}`);
  }
  const cf = await ok(call('GET', '/reports/cashflow?from=2099-03-01&to=2099-03-31', null, S.fin));
  assert.ok(cf.rows.some((x) => x.label === 'Penerimaan dari customer'));
});

test('v5.18 laporan bulanan: kolom per bulan, jumlah = total; neraca per akhir bulan', async () => {
  // Rentang Mar–Apr 2099 → 2 kolom bulan + kolom total. April berisi beli 2.5jt & jual (dari tes v3).
  const pls = await ok(call('GET', '/reports/profit-loss-series?from=2099-03-01&to=2099-04-30', null, S.fin));
  assert.deepEqual(pls.months.map((m) => m.key), ['2099-03', '2099-04']);
  assert.equal(pls.months.find((m) => m.key === '2099-04').pl.purchases, 2500000);
  // Jumlah tiap metrik per bulan = kolom total (HPP tersambung lewat persediaan awal/akhir).
  for (const f of ['sales', 'salesAdj', 'netSales', 'hpp', 'gross', 'totalOther', 'totalExp', 'netIncome']) {
    assert.equal(round2(pls.months.reduce((s, m) => s + m.pl[f], 0)), pls.total[f], `${f}: jumlah bulan != total`);
  }
  // Kolom total = panggilan profit-loss periode penuh.
  const plTot = await ok(call('GET', '/reports/profit-loss?from=2099-03-01&to=2099-04-30', null, S.fin));
  assert.equal(pls.total.netIncome, plTot.netIncome);

  // Neraca per akhir bulan: 2 kolom, tiap bulan seimbang, kolom terakhir = neraca per 'to'.
  const bss = await ok(call('GET', '/reports/balance-sheet-series?from=2099-03-01&to=2099-04-30', null, S.fin));
  assert.deepEqual(bss.months.map((m) => m.key), ['2099-03', '2099-04']);
  assert.deepEqual(bss.months.map((m) => m.asOf), ['2099-03-31', '2099-04-30']);
  for (const m of bss.months) assert.equal(m.bs.difference, 0, `neraca ${m.key} tidak seimbang`);
  const bsApr = await ok(call('GET', '/reports/balance-sheet?as_of=2099-04-30', null, S.fin));
  assert.equal(bss.months.find((m) => m.key === '2099-04').bs.totalAssets, bsApr.totalAssets);

  assert.equal((await call('GET', '/reports/profit-loss-series?from=2099-04-01&to=2099-04-30', null, S.admin)).status, 403); // admin tak berhak laporan
});

test('v4 multi-perusahaan: GTA punya pembukuan sendiri, data & laporan APG tidak berubah sedikit pun', async () => {
  const G = (m, p, b, tok = S.master) => callC(2, m, p, b, tok);
  const cos = await ok(call('GET', '/companies', null, S.fin));
  assert.deepEqual([cos.current, cos.companies.map((c) => c.code)], [1, ['APG', 'GTA']]);
  assert.equal((await callC(99, 'GET', '/invoices', null, S.fin)).status, 400); // perusahaan tidak dikenal
  assert.equal((await callC('abc', 'GET', '/invoices', null, S.fin)).status, 400);

  // Potret SEMUA laporan & daftar APG sebelum GTA diisi
  const R = '?from=2000-01-01&to=2099-12-31';
  const snapPaths = ['/reports/balance-sheet?as_of=2099-12-31', `/reports/profit-loss${R}`, '/dashboard?today=2099-03-31', '/reports/aging?kind=sale&as_of=2099-12-31',
    '/reports/aging?kind=purchase&as_of=2099-12-31', '/invoices?kind=sale', '/invoices?kind=purchase', '/payments?kind=sale', '/payments?kind=purchase',
    '/parties?kind=customer', '/parties?kind=supplier', '/accounts', '/cash/balances?as_of=2099-12-31', `/reports/journal${R}`, `/reports/ledger${R}`,
    `/reports/stock${R}`, `/reports/margin${R}`, `/journals${R}`, '/cash/txns', `/reports/cashflow${R}`, '/coa', `/recon/lines?account_id=${S.bca}`];
  const snap = async () => Object.fromEntries(await Promise.all(snapPaths.map(async (p) => [p, await ok(call('GET', p, null, S.master))])));
  const before = await snap();

  // ===== GTA: master sendiri (nama boleh sama dengan APG), nomor invoice sendiri, rekening sendiri =====
  assert.deepEqual(await ok(G('GET', '/parties?kind=customer')), []);
  const accsG = await ok(G('GET', '/accounts'));
  assert.deepEqual(accsG.map((a) => a.name), ['Kas Tunai']);
  const kasG = accsG[0].id;
  const custApgName = before['/parties?kind=customer'].find((p) => p.id === S.cust).name;
  const custG = (await ok(G('POST', '/parties', { kind: 'customer', name: custApgName, term_days: 90 }))).id; // nama sama dengan customer APG: boleh
  assert.notEqual(custG, S.cust);
  assert.equal((await G('POST', '/parties', { kind: 'customer', name: custApgName })).status, 400); // tetap unik di dalam GTA
  const suppG = (await ok(G('POST', '/parties', { kind: 'supplier', name: 'APG / Farm', gta_purchase: true }))).id;
  const buy = await ok(G('POST', '/invoices', { kind: 'purchase', date: '2099-05-01', party_id: suppG, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 100, price: 25000 }] }));
  const sale = await ok(G('POST', '/invoices', { kind: 'sale', date: '2099-05-02', party_id: custG, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 90, price: 27000, cost_price: 25000 }] }));
  assert.deepEqual([buy.number, sale.number], ['PB-1', '1']); // penghitung nomor GTA mulai sendiri
  await ok(G('POST', '/payments', { kind: 'sale', date: '2099-05-03', party_id: custG, method: 'transfer', amount: 1000000, account_id: kasG, allocations: [{ invoice_id: sale.id, amount: 1000000 }] }));
  await ok(G('POST', '/payments', { kind: 'purchase', date: '2099-05-03', party_id: suppG, method: 'cash', amount: 500000, account_id: kasG, allocations: [{ invoice_id: buy.id, amount: 500000 }] }));
  await ok(G('POST', '/payments', { kind: 'sale', date: '2099-05-03', party_id: custG, method: 'cash', amount: 250000, account_id: kasG })); // uang muka, belum dialokasikan
  const cat = (await ok(G('GET', '/cash/categories'))).find((c) => c.kind === 'biaya');
  await ok(G('POST', '/cash/txns', { kind: 'biaya', date: '2099-05-04', account_id: kasG, category_id: cat.id, amount: 15000, note: 'ongkir GTA' }));
  await ok(G('POST', '/journals', { date: '2099-05-05', memo: 'Setoran modal GTA', lines: [{ coa: `1101-${kasG}`, debit: 2000000 }, { coa: '3101', credit: 2000000 }] }));
  const bankG = (await ok(G('POST', '/accounts', { name: 'BCA', type: 'bank', bank: 'BCA', opening_balance: 0, opening_date: '2099-05-01' }))).id; // nama sama dengan rekening APG: boleh
  await ok(G('POST', '/recon/import', { account_id: bankG, rows: [['Post Date', 'Description', 'Debit', 'Credit'], ['06/05/2099', 'MUTASI GTA', '0.00', '777.00']] }));
  await ok(G('PUT', '/settings', { company_name: 'PT Gudang Telur Anugrah (uji)' }));

  // ===== APG sama persis seperti sebelum GTA diisi =====
  const after = await snap();
  for (const p of snapPaths) assert.deepEqual(after[p], before[p], `APG berubah di ${p}`);
  assert.notEqual((await ok(call('GET', '/settings', null, S.fin))).company_name, 'PT Gudang Telur Anugrah (uji)');

  // ===== laporan GTA hanya berisi data GTA, neraca seimbang =====
  const bsG = await ok(G('GET', '/reports/balance-sheet?as_of=2099-12-31'));
  assert.equal(bsG.difference, 0);
  assert.equal(bsG.assets.find((a) => a.code === '1201').amount, 90 * 27000 - 1000000); // piutang GTA
  assert.equal(bsG.liabilities.find((a) => a.code === '2101').amount, 100 * 25000 - 500000); // hutang GTA ke APG / Farm
  assert.equal(bsG.assets.find((a) => a.code === `1101-${kasG}`).amount, 1000000 - 500000 - 15000 + 2000000 + 250000);
  assert.equal(bsG.liabilities.find((a) => a.code === '2201').amount, 250000); // uang muka pelanggan GTA
  const plG = await ok(G('GET', `/reports/profit-loss${R}`));
  assert.deepEqual([plG.sales, plG.purchases, plG.totalExp], [2430000, 2500000, 15000]);
  const dG = await ok(G('GET', '/dashboard?today=2099-05-02'));
  assert.deepEqual([dG.salesRange.total, dG.cash.map((c) => c.name)], [2430000, ['Kas Tunai', 'BCA']]); // v5.15: KPI pakai rentang (default awal bulan s/d 'today')
  assert.equal(dG.todo.unallocatedSale, 250000);
  assert.deepEqual((await ok(G('GET', '/invoices?kind=sale'))).map((i) => i.number), ['1']);
  assert.equal((await ok(G('GET', '/settings'))).company_name, 'PT Gudang Telur Anugrah (uji)');
  assert.equal((await ok(G('GET', '/companies'))).companies.find((c) => c.code === 'GTA').display_name, 'PT Gudang Telur Anugrah (uji)');
  assert.deepEqual((await ok(G('GET', '/parties?kind=supplier'))).map((p) => [p.name, p.gta_purchase]), [['APG / Farm', 0]]); // tanda GTA hanya untuk customer

  // ===== tidak bisa menyentuh data perusahaan lain lewat id =====
  const jApg = before[`/journals${R}`][0];
  const lineApg = before[`/recon/lines?account_id=${S.bca}`][0];
  const cross = [
    ['GET', `/invoices/${S.invA}`], ['PUT', `/invoices/${S.invA}/dup-note`, { dup_note: 'x' }], ['DELETE', `/invoices/${S.invA}`],
    ['POST', '/payments', { kind: 'sale', date: '2099-05-03', party_id: S.cust, method: 'cash', amount: 1 }],
    ['POST', '/payments', { kind: 'sale', date: '2099-05-03', party_id: custG, method: 'cash', amount: 1, account_id: S.bca }],
    ['POST', '/payments', { kind: 'sale', date: '2099-05-03', party_id: custG, method: 'cash', amount: 1, allocations: [{ invoice_id: S.invA, amount: 1 }] }],
    ['POST', '/invoices', { kind: 'sale', date: '2099-05-02', party_id: S.cust, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 1, price: 1 }] }],
    ['GET', `/cash/ledger?account_id=${S.bca}`], ['PUT', `/accounts/${S.bca}`, { name: 'x', type: 'bank' }],
    ['POST', '/cash/txns', { kind: 'biaya', date: '2099-05-04', account_id: S.bca, category_id: cat.id, amount: 1 }],
    ['GET', `/recon/lines?account_id=${S.bca}`], ['POST', `/recon/lines/${lineApg.id}/unmatch`], ['POST', `/recon/lines/${lineApg.id}/ignore`, { note: 'x' }],
    ['GET', `/parties/${S.cust}/prices`], ['PUT', `/parties/${S.cust}`, { name: 'Diubah GTA' }], ['DELETE', `/journals/${jApg.id}`],
  ];
  for (const [m, p, b] of cross) assert.ok([400, 404].includes((await G(m, p, b)).status), `${m} ${p} harusnya ditolak dari GTA`);
  const again = await snap();
  for (const p of snapPaths) assert.deepEqual(again[p], before[p], `APG berubah (akses silang) di ${p}`);

  // log mencatat perusahaannya
  const [[lg]] = await pool.query("SELECT company_id FROM activity_log WHERE action = 'create' AND entity = 'invoice_sale' ORDER BY id DESC LIMIT 1");
  assert.equal(lg.company_id, 2);
});

test('v4.1 Tarik dari APG: penjualan APG ke customer bertanda GTA jadi pembelian GTA dari APG / Farm, perubahan dilaporkan', async () => {
  const G = (m, p, b, tok = S.admin) => callC(2, m, p, b, tok);
  // APG: customer bertanda Pembelian GTA + 2 invoice; customer biasa tidak ikut
  const tag = (await ok(call('POST', '/parties', { kind: 'customer', name: 'Angel Uji 2099', gta_purchase: true }, S.admin))).id;
  const a1 = await ok(call('POST', '/invoices', { kind: 'sale', number: 'G-1', date: '2099-06-01', party_id: tag, po_ref: 'PO 7 Ikat', lines: [{ item_id: S.curah, unit_id: S.kg, qty: 783.07, price: 27600 }, { item_id: S.putih, unit_id: S.kg, qty: 167.2, price: 26600 }] }, S.admin));
  const a2 = await ok(call('POST', '/invoices', { kind: 'sale', number: 'G-2', date: '2099-06-02', party_id: tag, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 765, price: 26600 }] }, S.admin));
  await ok(call('POST', '/invoices', { kind: 'sale', number: 'BUKAN-GTA', date: '2099-06-02', party_id: S.cust, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 1, price: 1 }] }, S.admin));
  const apgBefore = await ok(call('GET', '/reports/balance-sheet?as_of=2099-12-31', null, S.fin));

  assert.equal((await call('GET', '/gta/apg-plan', null, S.fin)).status, 400); // dari APG sendiri tidak bisa
  const plan = await ok(G('GET', '/gta/apg-plan'));
  assert.deepEqual([plan.fresh.map((x) => x.number), plan.same, plan.changed, plan.orphan], [['G-1', 'G-2'], 0, [], []]);
  assert.equal((await callC(2, 'POST', '/gta/apg-pull', {}, S.fin)).status, 403); // finance tidak boleh membuat nota
  const res = await ok(G('POST', '/gta/apg-pull', {}));
  // supplier "APG / Farm" sudah dibuat di tes isolasi (termin 30) -> dipakai, tidak dibuat dobel
  assert.deepEqual([res.added, res.supplier, res.supplierCreated], [['G-1', 'G-2'], 'APG / Farm', false]);

  // nota GTA: supplier APG / Farm (termin 90), nomor/tanggal/barang/harga sama dengan invoice APG
  const buys = await ok(G('GET', '/invoices?kind=purchase&q=G-'));
  const b1 = buys.find((x) => x.number === 'G-1');
  assert.deepEqual([b1.party_name, b1.date, b1.due_date, b1.po_ref, b1.total, b1.source_invoice_id], ['APG / Farm', '2099-06-01', '2099-07-01', 'PO 7 Ikat', round2(783.07 * 27600) + round2(167.2 * 26600), a1.id]);
  assert.deepEqual(b1.lines.map((l) => [l.item_id, l.qty, l.price]), [[S.curah, 783.07, 27600], [S.putih, 167.2, 26600]]);
  assert.match(b1.notes, /Dari APG: penjualan ke Angel Uji 2099 No Inv G-1/);
  const sup = (await ok(G('GET', '/parties?kind=supplier'))).find((p) => p.name === 'APG / Farm');
  assert.equal(sup.term_days, 30); // termin supplier yang sudah ada dipakai apa adanya
  // supplier diganti nama -> tetap dikenali (id diingat), tidak membuat "APG / Farm" baru
  await ok(G('PUT', `/parties/${sup.id}`, { name: 'APG Farm (ESB)', term_days: 30 }, S.admin));
  assert.equal((await ok(G('POST', '/gta/apg-pull', {}))).supplierCreated, false);
  assert.equal((await ok(G('GET', '/parties?kind=supplier'))).filter((p) => /APG/.test(p.name)).length, 1);
  await ok(G('PUT', `/parties/${sup.id}`, { name: 'APG / Farm', term_days: 30 }, S.admin));

  // tarik ulang: tidak dobel; APG tidak berubah karena ditarik
  assert.deepEqual((await ok(G('POST', '/gta/apg-pull', {}))).added, []);
  assert.equal((await ok(G('GET', '/gta/apg-plan'))).same, 2);
  assert.deepEqual(await ok(call('GET', '/reports/balance-sheet?as_of=2099-12-31', null, S.fin)), apgBefore);

  // invoice APG diubah -> dilaporkan "berbeda", nota GTA TIDAK ikut berubah sampai diterapkan
  await ok(call('PUT', `/invoices/${a2.id}`, { date: '2099-06-03', party_id: tag, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 780, price: 26600 }] }, S.admin));
  const p2 = await ok(G('GET', '/gta/apg-plan'));
  assert.equal(p2.changed.length, 1);
  assert.deepEqual(p2.changed[0].beda, ['Tanggal 2099-06-02 → 2099-06-03', 'Barang: Telor Curah 765 kg × 26600 → Telor Curah 780 kg × 26600']);
  assert.equal((await ok(G('GET', '/invoices?kind=purchase&q=G-2')))[0].total, 765 * 26600);
  await ok(G('POST', '/gta/apg-pull', {})); // tarik tanpa mencentang: perubahan TIDAK diterapkan
  assert.equal((await ok(G('GET', '/invoices?kind=purchase&q=G-2')))[0].total, 765 * 26600);
  await ok(G('POST', '/gta/apg-pull', { createNew: false, apply: [p2.changed[0].copyId] }));
  const b2 = (await ok(G('GET', '/invoices?kind=purchase&q=G-2')))[0];
  assert.deepEqual([b2.date, b2.total], ['2099-06-03', 780 * 26600]);
  assert.equal((await ok(G('GET', '/gta/apg-plan'))).changed.length, 0);

  // tanda GTA dilepas di APG -> nota GTA dilaporkan (yatim), tidak dihapus otomatis
  await ok(call('PUT', `/parties/${tag}`, { name: 'Angel Uji 2099', gta_purchase: false }, S.admin));
  const p3 = await ok(G('GET', '/gta/apg-plan'));
  assert.deepEqual([p3.orphan.map((o) => o.number).sort(), p3.same], [['G-1', 'G-2'], 0]);
  assert.equal((await ok(G('GET', '/invoices?kind=purchase&q=G-'))).length, 2);
  await ok(call('PUT', `/parties/${tag}`, { name: 'Angel Uji 2099', gta_purchase: true }, S.admin));

  // neraca GTA tetap seimbang: hutang ke APG / Farm bertambah sebesar nota tarikan
  assert.equal((await ok(G('GET', '/reports/balance-sheet?as_of=2099-12-31', null, S.master))).difference, 0); // laporan keuangan butuh izin cash (#4)

  // perusahaan yang belum punya supplier APG -> "APG / Farm" dibuat otomatis dengan termin 90 hari (keputusan GTA)
  await pool.query("INSERT INTO companies (id, code, name, sort_order) VALUES (3, 'UJI', 'Perusahaan Uji 3', 3)");
  try {
    const r3 = await ok(callC(3, 'POST', '/gta/apg-pull', {}, S.admin));
    assert.deepEqual([r3.supplierCreated, r3.supplier, r3.added], [true, 'APG / Farm', ['G-1', 'G-2']]);
    const n1 = (await ok(callC(3, 'GET', '/invoices?kind=purchase&q=G-1', null, S.admin)))[0];
    assert.equal(n1.due_date, '2099-08-30'); // 1 Jun + 90 hari
    assert.equal((await ok(callC(3, 'POST', '/gta/apg-pull', {}, S.admin))).supplierCreated, false);
  } finally {
    const [ids] = await pool.query('SELECT id FROM invoices WHERE company_id = 3');
    if (ids.length) await pool.query('DELETE FROM invoices WHERE id IN (?)', [ids.map((x) => x.id)]);
    await pool.query('DELETE FROM parties WHERE company_id = 3');
    await pool.query("DELETE FROM settings WHERE k LIKE 'c3.%'");
    await pool.query("UPDATE activity_log SET company_id = NULL WHERE company_id = 3");
    await pool.query('DELETE FROM companies WHERE id = 3');
  }
});

test('v4.2 import sheet GTA: Nominal = tagihan, cabang Hari-Hari pakai rumus (pilihan user untuk nama baru), import ulang tidak dobel', async () => {
  const G = (m, p, b, tok = S.admin) => callC(2, m, p, b, tok);
  const sheet = [
    ['', 'No GD', 'No PI', 'No PO', 'No GR', '', 'Telor Curah', '', '', '', '', '', ''],
    ['Tanggal', 'No Inv', 'No Nota Tagihan', 'NO PO', 'No Receive', 'Nama Pelanggan', 'kg', 'Harga', 'Total', 'Tgl Tagihan', 'Nominal', 'Status'],
    ['1-Jul-2099', 'HH-1', 20054, 5216760, '', 'Kalideres', 750, 25100, 18825000, '', 18777937.5, ''],
    ['1-Jul-2099', 'HH-2', 20057, 5217475, 'GR-9', 'Duta Harapan Indah', 750, 25100, 18825000, '', 18777937.5, 'Susut 1.4 kg'],
    ['2-Jul-2099', 'HH-3', 2800, 4800000, '', 'Pluit Uji', 750, 29700, 22275000, '', 21663829.7, '-'],
    ['2-Jul-2099', 'REG-1', '', '', '', 'Toko GTA Uji', 1799.76, 27800, 50033328, '', 50063328, 'Plus Ongkir 30k'],
    ['3-Jul-2099', 'HH-4', 1, 2, 3, 'Cabang Lama Uji', 750, 25100, 18825000, '', 18777937.5, ''],
  ];
  // customer GTA yang sudah ada dan bertanda cabang Hari-Hari di master -> ikut tanda master
  await ok(G('POST', '/parties', { kind: 'customer', name: 'Cabang Lama Uji', hh_branch: true }));
  assert.equal((await call('POST', '/import/preview', { rows: sheet }, S.admin)).status, 400); // sheet GTA tidak boleh masuk APG

  const prev = await ok(G('POST', '/import/preview', { rows: sheet }));
  assert.equal(prev.format, 'gta');
  // nama baru: hanya 13 cabang yang dikenal yang dicentang otomatis, sisanya tidak ditebak
  assert.deepEqual(prev.newParties, [{ name: 'Kalideres', hh: true }, { name: 'Duta Harapan Indah', hh: true }, { name: 'Pluit Uji', hh: false }, { name: 'Toko GTA Uji', hh: false }]);
  assert.deepEqual(prev.invoices.map((i) => !!i.hh), [true, true, false, false, true]);
  const hhNames = ['Kalideres', 'Duta Harapan Indah', 'Pluit Uji'];
  assert.deepEqual((await ok(G('POST', '/import/preview', { rows: sheet, hhNames }))).invoices.map((i) => !!i.hh), [true, true, true, false, true]);

  const res = await ok(G('POST', '/import/commit', { rows: sheet, hhNames }));
  assert.equal(res.imported.length, 5);
  const custs = await ok(G('GET', '/parties?kind=customer'));
  const flag = (n) => custs.find((p) => p.name === n).hh_branch;
  assert.deepEqual(['Kalideres', 'Pluit Uji', 'Toko GTA Uji', 'Cabang Lama Uji'].map(flag), [1, 1, 0, 1]);

  const inv = Object.fromEntries((await ok(G('GET', '/invoices?kind=sale&from=2099-07-01&to=2099-07-31'))).map((i) => [i.number, i]));
  const d2 = inv['HH-2'];
  assert.deepEqual([d2.lines[0].qty, d2.total, d2.adjusted, d2.outstanding, d2.paid, d2.importDiff], [766.4, round2(766.4 * 25100), 458702.5, 18777937.5, 0, 0]);
  assert.deepEqual([d2.ref_pi, d2.po_ref, d2.ref_gr, d2.hh_susut, d2.hh_disc, d2.hh_branch], ['20057', '5217475', 'GR-9', 1.4, 458702.5, 1]);
  const det = await ok(G('GET', `/invoices/${d2.id}`));
  assert.deepEqual(det.adjustments.map((a) => [a.type, a.amount]), [['diskon', 458702.5]]);
  assert.match(det.adjustments[0].note, /susut 1.4 kg/);
  assert.deepEqual([inv['HH-1'].lines[0].qty, inv['HH-1'].outstanding], [765, 18777937.5]);
  assert.deepEqual([inv['HH-4'].lines[0].qty, inv['HH-4'].outstanding, inv['HH-4'].ref_gr], [765, 18777937.5, '3']);
  // Nominal sheet beda dari rumus -> selisih terbuka; "samakan dengan sheet" -> sisa = Nominal sheet
  const d3 = inv['HH-3'];
  assert.deepEqual([d3.importDiff, d3.diffOpen, d3.outstanding], [round2(21663829.7 - 22219312.5), true, 22219312.5]);
  await ok(G('POST', `/invoices/${d3.id}/accept-import-total`, { note: 'potongan PO di nota tagihan' }, S.fin));
  assert.equal((await ok(G('GET', `/invoices/${d3.id}`))).outstanding, 21663829.7);
  // customer biasa: baris apa adanya, ongkir 30rb = selisih Nominal untuk dijustifikasi; Nominal bukan pembayaran
  const r1 = inv['REG-1'];
  assert.deepEqual([r1.lines[0].qty, r1.adjusted, r1.outstanding, r1.importDiff, r1.hh_disc], [1799.76, 0, 50033328, 30000, null]);
  const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM payments WHERE company_id = 2 AND date >= "2099-07-01" AND date < "2099-08-01"');
  assert.equal(n, 0);
  assert.ok((await ok(G('GET', '/invoices?kind=sale&status=selisih&from=2099-07-01&to=2099-07-31'))).some((i) => i.number === 'REG-1'));

  // import ulang: tidak dobel; APG tidak tersentuh; neraca GTA seimbang
  const again = await ok(G('POST', '/import/commit', { rows: sheet, hhNames }));
  assert.deepEqual([again.imported.length, again.skipped.length], [0, 5]);
  assert.deepEqual(await ok(call('GET', '/invoices?kind=sale&from=2099-07-01&to=2099-07-31', null, S.fin)), []);
  assert.equal((await ok(G('GET', '/reports/balance-sheet?as_of=2099-12-31', null, S.master))).difference, 0); // laporan keuangan butuh izin cash (#4)
  // tanda cabang Hari-Hari hanya untuk customer
  const sup = await ok(G('POST', '/parties', { kind: 'supplier', name: 'Supplier HH Uji', hh_branch: true }));
  assert.equal((await ok(G('GET', '/parties?kind=supplier'))).find((p) => p.id === sup.id).hh_branch, 0);
});

test('v3 backup → restore ke database kosong menghasilkan laporan yang sama', async () => {
  assert.equal((await call('GET', '/backup', null, S.fin)).status, 403);
  const res = await fetch(base + '/backup', { headers: { authorization: `Bearer ${S.master}` } });
  assert.equal(res.status, 200);
  const file = require('path').join(require('os').tmpdir(), `telur-backup-test-${process.pid}.json.gz`);
  require('fs').writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  const { restore } = require('../scripts/restore');
  const RDB = 'telur_erp_restoretest_zz';
  const drop = async () => { const c = await mysql.createConnection({ ...connConfig(RDB), database: undefined }); await c.query(`DROP DATABASE IF EXISTS \`${RDB}\``); await c.end(); };
  await drop();
  const rpool = await createPool(RDB);
  try {
    const r = await restore(rpool, file);
    assert.ok(r.counts.invoices > 20);
    await assert.rejects(restore(rpool, file), /tidak kosong/); // tidak pernah menimpa database berisi
    const J = require('../server/journal');
    for (const cid of [1, 2]) { // tiap perusahaan (v4.0) sama persis setelah restore
      const a = await J.balanceSheet(pool, cid, '2099-12-31');
      const b = await J.balanceSheet(rpool, cid, '2099-12-31');
      assert.deepEqual([b.totalAssets, b.totalLE, b.difference], [a.totalAssets, a.totalLE, a.difference], `perusahaan ${cid}`);
    }
    const [cs] = await rpool.query('SELECT id, code FROM companies ORDER BY id');
    assert.deepEqual(cs.map((c) => c.code), ['APG', 'GTA']);
    const d = await ok(call('GET', '/dashboard?today=2099-03-31', null, S.master));
    assert.ok(d.lastBackupAt);
  } finally {
    await rpool.end();
    await drop();
    require('fs').rmSync(file, { force: true });
  }
});

test('log aktivitas mencatat siapa melakukan apa, tanpa PIN', async () => {
  const logs = await ok(call('GET', '/logs?limit=500', null, S.master));
  const actions = new Set(logs.map((l) => l.action));
  for (const a of ['setup', 'login', 'reset_pin', 'locked', 'create', 'adjust', 'import']) assert.ok(actions.has(a), a);
  assert.ok(!JSON.stringify(logs).match(/135790|246813|864209/));
  assert.equal((await call('GET', '/logs', null, S.fin)).status, 403);
});

// v5.4.0 — fitur Wipe. Taruh PALING AKHIR: menghapus data nyata yang dibangun tes sebelumnya.
test('wipe: hanya SUPERADMIN, butuh konfirmasi + PIN, hormati ketergantungan', async () => {
  // Gate akses & konfirmasi
  assert.equal((await call('GET', '/wipe/preview', null, S.admin)).status, 403);
  assert.equal((await call('GET', '/wipe/preview', null, S.fin)).status, 403);
  const pv = await ok(call('GET', '/wipe/preview', null, S.master));
  assert.equal(typeof pv.counts.penjualan, 'number');
  assert.equal((await call('POST', '/wipe', { categories: ['penjualan'], confirm: 'HAPUS SEMUA', pin: '135790' }, S.admin)).status, 403);
  assert.equal((await call('POST', '/wipe', { categories: ['penjualan'], confirm: 'salah', pin: '135790' }, S.master)).status, 400);
  assert.equal((await call('POST', '/wipe', { categories: ['penjualan'], confirm: 'HAPUS SEMUA', pin: '000000' }, S.master)).status, 400);
  assert.equal((await call('POST', '/wipe', { categories: [], confirm: 'HAPUS SEMUA', pin: '135790' }, S.master)).status, 400);

  // Graf kecil yang diketahui: 1 nota beli (harus tetap) + 1 nota jual + uang masuk teralokasi (harus hilang)
  const [cu] = await pool.query("INSERT INTO parties (kind,name,company_id) VALUES ('customer','WipeCust',1)");
  const [su] = await pool.query("INSERT INTO parties (kind,name,company_id) VALUES ('supplier','WipeSupp',1)");
  const [si] = await pool.query("INSERT INTO invoices (kind,number,date,party_id,due_date,company_id) VALUES ('sale','WZ-S','2099-01-01',?,'2099-01-31',1)", [cu.insertId]);
  const [pi] = await pool.query("INSERT INTO invoices (kind,number,date,party_id,due_date,company_id) VALUES ('purchase','WZ-P','2099-01-01',?,'2099-01-31',1)", [su.insertId]);
  const [sp] = await pool.query("INSERT INTO payments (kind,date,party_id,method,amount,company_id) VALUES ('sale','2099-01-02',?,'cash',1000,1)", [cu.insertId]);
  await pool.query('INSERT INTO allocations (payment_id,invoice_id,amount) VALUES (?,?,1000)', [sp.insertId, si.insertId]);

  const r = await ok(call('POST', '/wipe', { categories: ['penjualan'], confirm: 'HAPUS SEMUA', pin: '135790' }, S.master));
  assert.ok(r.wiped.includes('uangmasuk'), 'penjualan menyeret uangmasuk');
  const [[sale]] = await pool.query("SELECT COUNT(*) n FROM invoices WHERE kind='sale'");
  const [[spay]] = await pool.query("SELECT COUNT(*) n FROM payments WHERE kind='sale'");
  const [[pur]] = await pool.query('SELECT id FROM invoices WHERE id = ?', [pi.insertId]);
  const [[users]] = await pool.query('SELECT COUNT(*) n FROM users');
  assert.equal(sale.n, 0, 'semua nota jual terhapus');
  assert.equal(spay.n, 0, 'semua uang masuk terhapus (cascade alokasi)');
  assert.ok(pur, 'nota beli TETAP');
  assert.ok(users.n >= 3, 'user tidak tersentuh');
});

test('wipe: pulihkan master default — SUPERADMIN, aditif & idempoten', async () => {
  assert.equal((await call('POST', '/wipe/restore-defaults', {}, S.admin)).status, 403);
  const r = await ok(call('POST', '/wipe/restore-defaults', {}, S.master));
  assert.equal(typeof r.created.units, 'number');
  assert.equal(r.created.units, 0, 'DB sudah punya default → tidak menambah (idempoten)');
  const [[u]] = await pool.query('SELECT COUNT(*) n FROM units');
  const [[bad]] = await pool.query('SELECT COUNT(*) n FROM items i LEFT JOIN units x ON i.default_unit_id = x.id WHERE x.id IS NULL');
  assert.ok(u.n >= 5, 'satuan default tetap ada');
  assert.equal(bad.n, 0, 'tidak ada barang dengan satuan menggantung');
});

test('v5.5.0 RBAC granular: admin tanpa Dashboard/Laporan, peran view-only tak bisa insert, katalog dikirim', async () => {
  // GET /roles mengirim katalog + izin granular per peran.
  const rr = await ok(call('GET', '/roles', null, S.master));
  assert.ok(Array.isArray(rr.catalog) && rr.catalog.length, 'katalog izin dikirim ke UI');
  const admin = rr.roles.find((r) => r.name === 'admin');
  const finance = rr.roles.find((r) => r.name === 'finance');
  // Permintaan user: admin TIDAK boleh Dashboard & Laporan.
  assert.ok(!admin.perms.includes('dashboard.view'), 'admin tidak punya dashboard.view');
  assert.ok(!admin.perms.includes('laporan.view'), 'admin tidak punya laporan.view');
  assert.ok(admin.perms.includes('penjualan.insert'), 'admin tetap bisa input penjualan');
  // finance (dari izin lama cash) tetap dapat laporan + kas, tapi tidak boleh input penjualan.
  assert.ok(finance.perms.includes('laporan.view') && finance.perms.includes('kas.view'));
  assert.ok(!finance.perms.includes('penjualan.insert'), 'finance tidak boleh buat penjualan');

  // admin di endpoint: Dashboard & Laporan ditolak, tapi buat penjualan boleh (dibuktikan di tes lain).
  assert.equal((await call('GET', '/dashboard', null, S.admin)).status, 403, 'admin tak bisa buka dashboard');
  assert.equal((await call('GET', '/reports/aging?kind=sale', null, S.admin)).status, 403, 'admin tak bisa buka laporan');

  // Peran baru view-only penjualan: lihat boleh, insert ditolak, pembelian tak terlihat.
  const role = await ok(call('POST', '/roles', { name: 'Lihat Jual', perms: ['penjualan.view'] }, S.master));
  const u = await ok(call('POST', '/users', { name: 'ViewerJual', role_id: role.id }, S.master));
  const lv = await ok(call('POST', '/auth/login', { name: 'ViewerJual', pin: u.tempPin }));
  await ok(call('POST', '/auth/change-pin', { oldPin: u.tempPin, newPin: '515253' }, lv.token));
  const tok = lv.token;
  assert.equal((await call('GET', '/invoices?kind=sale', null, tok)).status, 200, 'boleh lihat penjualan');
  assert.equal((await call('GET', '/invoices?kind=purchase', null, tok)).status, 403, 'tak punya pembelian.view');
  assert.equal((await call('POST', '/invoices', { kind: 'sale', date: '2099-02-01', party_id: S.cust, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 1, price: 1 }] }, tok)).status, 403, 'view-only tak bisa buat');
  assert.equal((await call('GET', '/dashboard', null, tok)).status, 403);

  // Integritas (a): aktor hanya bisa memberi izin yang ia punya — viewer tak bisa buat peran berisi izin lain.
  // (viewer tak punya izin peran.insert sama sekali → 403 lebih dulu)
  assert.equal((await call('POST', '/roles', { name: 'X', perms: ['penjualan.insert'] }, tok)).status, 403);
});

test('setelan ESB (diskon % + alias) disimpan & dibaca per perusahaan, disaring tipe/rentang', async () => {
  // nilai valid bolak-balik
  await ok(call('PUT', '/settings', { esb_discounts: { 'PT. Mawar': 0.5 }, esb_aliases: [{ contains: 'mawar', customer: 'PT. Mawar' }] }, S.master));
  let s = await ok(call('GET', '/settings', null, S.master));
  assert.deepEqual(s.esb_discounts, { 'PT. Mawar': 0.5 });
  assert.deepEqual(s.esb_aliases, [{ contains: 'mawar', customer: 'PT. Mawar' }]);
  // sanitasi: diskon di luar 0..100 & nama kosong dibuang; alias tanpa contains/customer dibuang
  await ok(call('PUT', '/settings', { esb_discounts: { OK: 10, Bad: 200, '': 5 }, esb_aliases: [{ contains: 'x', customer: 'PT X' }, { contains: '', customer: 'Y' }, { contains: 'z', customer: '' }] }, S.master));
  s = await ok(call('GET', '/settings', null, S.master));
  assert.deepEqual(s.esb_discounts, { OK: 10 });
  assert.deepEqual(s.esb_aliases, [{ contains: 'x', customer: 'PT X' }]);
});

test('presence: ping mencatat pelaku & mengembalikan daftar online', async () => {
  const d = await ok(call('POST', '/presence/ping', {}, S.master));
  assert.ok(Array.isArray(d.users) && d.users.length >= 1);
  assert.ok(d.users.every((u) => typeof u.id === 'number' && typeof u.name === 'string' && typeof u.secondsAgo === 'number'));
  assert.ok(d.users.some((u) => u.secondsAgo <= 5)); // pelaku baru saja terlihat
});

test('v5.14 Cek Qty lanjutan: toleransi dari setelan (clamp), & justifikasi "sudah dijelaskan" keluar dari hitungan beda', async () => {
  const QG = (m, p, b) => callC(2, m, p, b, S.master); // GTA, SUPERADMIN (admin kehilangan laporan.view)
  // Pasangan beli↔jual tertaut via "Tarik dari APG": APG customer bertanda GTA → dipetakan → tarik membuat draft jual GTA.
  const tagId = (await ok(call('POST', '/parties', { kind: 'customer', name: 'QCekTag 2099', gta_purchase: true }, S.master))).id;
  const apgSale = await ok(call('POST', '/invoices', { kind: 'sale', number: 'QC-1', date: '2099-09-01', party_id: tagId, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 100, price: 27000 }] }, S.master));
  await ok(QG('POST', '/gta/sale-mapping', { apg_party_id: tagId, gta_party_name: 'QCek Cust' }));
  await ok(QG('POST', '/gta/apg-pull', {}));
  const gsale = (await ok(QG('GET', '/invoices?kind=sale'))).find((i) => i.source_invoice_id === apgSale.id);
  assert.ok(gsale, 'draft penjualan GTA lanjutan dibuat');
  // Buat selisih: jual 99 vs beli 100.
  await ok(QG('PUT', `/invoices/${gsale.id}`, { date: '2099-09-01', party_id: gsale.party_id, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 99, price: 27000 }] }));

  const R = '?from=2099-09-01&to=2099-09-30';
  const findRow = (d) => d.rows.find((r) => r.customer === 'QCek Cust' && r.date === '2099-09-01' && r.item === 'Telor Curah');
  let d = await ok(QG('GET', `/reports/qty-check${R}`));
  let row = findRow(d);
  assert.ok(row, 'baris tertaut muncul');
  assert.deepEqual([row.bought, row.sold, row.selisih, row.status], [100, 99, -1, 'kurang']);
  const beda0 = d.totals.beda;
  assert.ok(beda0 >= 1);

  // Toleransi dari setelan diterapkan (wiring settings → opts): tol 5 kg → selisih 1 kg jadi "cocok".
  await ok(QG('PUT', '/settings', { qtycheck_tol_kg: 5 }));
  d = await ok(QG('GET', `/reports/qty-check${R}`));
  assert.equal(d.opts.tolKg, 5);
  assert.equal(findRow(d).status, 'cocok', 'toleransi kg dari setelan diterapkan');
  await ok(QG('PUT', '/settings', { qtycheck_tol_kg: 0.01 })); // reset

  // Clamp setelan di luar rentang.
  await ok(QG('PUT', '/settings', { qtycheck_tol_pct: 999, qtycheck_hh_markup: 9, qtycheck_date_window: 99 }));
  const s = await ok(QG('GET', '/settings'));
  assert.deepEqual([s.qtycheck_tol_pct, s.qtycheck_hh_markup, s.qtycheck_date_window], [100, 2, 30]);
  await ok(QG('PUT', '/settings', { qtycheck_tol_pct: 0, qtycheck_hh_markup: 1.02, qtycheck_date_window: 2 })); // reset

  // Justifikasi: catatan + "sudah dijelaskan" → baris tak dihitung beda, tapi status tetap.
  await ok(QG('POST', '/reports/qty-check/note', { customer: 'QCek Cust', date: '2099-09-01', item: 'Telor Curah', unit: 'kg', note: 'retur 1 kg', acknowledged: true }));
  d = await ok(QG('GET', `/reports/qty-check${R}`));
  row = findRow(d);
  assert.equal(row.acknowledged, true);
  assert.equal(row.note, 'retur 1 kg');
  assert.equal(row.status, 'kurang', 'justifikasi tidak mengubah status, hanya hitungan');
  assert.equal(d.totals.dijelaskan, 1);
  assert.equal(d.totals.beda, beda0 - 1, 'baris yang dijelaskan keluar dari hitungan beda');

  // Hapus justifikasi (kosong + tak di-ack) → dihitung beda lagi.
  await ok(QG('POST', '/reports/qty-check/note', { customer: 'QCek Cust', date: '2099-09-01', item: 'Telor Curah', unit: 'kg', note: '', acknowledged: false }));
  d = await ok(QG('GET', `/reports/qty-check${R}`));
  assert.equal(findRow(d).acknowledged, false);
  assert.equal(d.totals.beda, beda0, 'baris kembali dihitung beda setelah justifikasi dihapus');
});

// v5.15: rekap qty produk di dashboard — filter tanggal sendiri, penjualan saja, gated dashboard.view.
test('v5.15 Rekap qty produk (dashboard): penjualan dijumlah per produk, filter tanggal, abaikan pembelian', async () => {
  const cst = (await ok(call('POST', '/parties', { kind: 'customer', name: 'PQ Cust 2097' }, S.admin))).id;
  const sale = (date, qty) => call('POST', '/invoices', { kind: 'sale', date, party_id: cst, lines: [{ item_id: S.curah, unit_id: S.kg, qty, price: 1 }] }, S.admin);
  await ok(sale('2097-03-10', 40));
  await ok(sale('2097-03-20', 37));
  await ok(sale('2097-04-05', 1000)); // di luar rentang Maret → diabaikan
  // Pembelian Telor Curah di Maret tidak boleh ikut dihitung (penjualan saja).
  await ok(call('POST', '/invoices', { kind: 'purchase', date: '2097-03-15', party_id: S.supp, lines: [{ item_id: S.curah, unit_id: S.kg, qty: 500, price: 1 }] }, S.admin));

  const d = await ok(call('GET', '/dashboard/product-qty?from=2097-03-01&to=2097-03-31', null, S.master));
  const curah = d.rows.find((r) => r.item === 'Telor Curah');
  assert.ok(curah, 'produk Telor Curah muncul di rekap');
  assert.equal(curah.qty, 77, '40 + 37 (April di luar rentang, pembelian tak dihitung)');
  // Filter tanggal lepas dari KPI: rentang April memberi qty berbeda.
  const apr = await ok(call('GET', '/dashboard/product-qty?from=2097-04-01&to=2097-04-30', null, S.master));
  assert.equal(apr.rows.find((r) => r.item === 'Telor Curah').qty, 1000);
  // Gated: admin kehilangan dashboard.view (v5.5.0) → 403.
  assert.equal((await call('GET', '/dashboard/product-qty', null, S.admin)).status, 403);
});
