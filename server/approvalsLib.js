// Antrean persetujuan — helper submit (dipakai invoices.js). Tidak bergantung pada route lain (hindari require melingkar).
async function pendingFor(db, cid, type, targetId) {
  const [[row]] = await db.query("SELECT id FROM pending_approvals WHERE company_id = ? AND type = ? AND target_id = ? AND status = 'pending'", [cid, type, targetId]);
  return row || null;
}

async function enqueue(db, cid, user, type, targetId, payload, summary) {
  const [ins] = await db.query('INSERT INTO pending_approvals SET ?', [{
    company_id: cid, type, target_id: targetId, payload: JSON.stringify(payload), summary,
    requested_by: user.id, requested_by_name: user.name,
  }]);
  return ins.insertId;
}

module.exports = { pendingFor, enqueue };
