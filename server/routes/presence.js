const express = require('express');
const presence = require('../presence');

// v5.12 Heartbeat + daftar online dalam SATU panggilan (klien ping tiap ±45 dtk & langsung dapat daftarnya).
// Hanya butuh login (tanpa izin khusus) — semua user boleh melihat siapa yang online (keputusan user).
module.exports = function presenceRoutes() {
  const r = express.Router();
  r.post('/presence/ping', (req, res) => {
    const u = req.realUser; // pelaku sesungguhnya, bukan yang sedang diperankan
    presence.touch({ id: u.id, name: u.name, role: u.role, companyId: req.cid });
    res.json({ users: presence.list(), now: Date.now() });
  });
  return r;
};
