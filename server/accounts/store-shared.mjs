export const overviewSql = `SELECT
  (SELECT COUNT(*) FROM users WHERE role = 'member') AS members,
  (SELECT COALESCE(SUM(used_tokens), 0) FROM users) AS usedTokens,
  (SELECT COUNT(*) FROM ledger WHERE kind = 'usage' AND status = 'unconfirmed') AS pendingUsage`

export function accountError(message, status = 400) {
  return Object.assign(new Error(message), { status })
}
