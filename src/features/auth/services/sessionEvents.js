// Satu jalur untuk semua kondisi yang wajib mengakhiri sesi web dan menghapus
// seluruh data lokal (kontrak QR link §5.5). App.jsx yang melakukan wipe.
export const SESSION_ENDED_EVENT = 'lechat:session-ended'

export const SESSION_END_REASONS = Object.freeze({
  LOGOUT: 'logout',
  REMOVED_BY_PRIMARY: 'removed_by_primary',
  IDENTITY_CHANGED: 'identity_changed',
  IDENTITY_MISSING: 'identity_missing',
  EXPIRED: 'expired',
})

const MESSAGES = {
  [SESSION_END_REASONS.LOGOUT]: 'Kamu sudah keluar.',
  [SESSION_END_REASONS.REMOVED_BY_PRIMARY]: 'Perangkat ini sudah dikeluarkan dari HP kamu.',
  [SESSION_END_REASONS.IDENTITY_CHANGED]: 'Kunci keamanan di HP kamu berubah. Tautkan ulang browser ini.',
  [SESSION_END_REASONS.IDENTITY_MISSING]: 'Data kunci di browser ini hilang. Tautkan ulang dari HP kamu.',
  [SESSION_END_REASONS.EXPIRED]: 'Sesi berakhir. Pindai ulang kode QR dari HP kamu.',
}

export function sessionEndMessage(reason) {
  return MESSAGES[reason] ?? MESSAGES[SESSION_END_REASONS.REMOVED_BY_PRIMARY]
}

// Makin tinggi makin spesifik: dalam jendela dedup, alasan yang lebih
// spesifik boleh menimpa alasan generik yang datang lebih dulu.
const REASON_RANK = {
  [SESSION_END_REASONS.EXPIRED]: 0,
  [SESSION_END_REASONS.IDENTITY_MISSING]: 1,
  [SESSION_END_REASONS.REMOVED_BY_PRIMARY]: 2,
  [SESSION_END_REASONS.LOGOUT]: 3,
  [SESSION_END_REASONS.IDENTITY_CHANGED]: 4,
}

let lastDispatch = null

export function endSession(reason = SESSION_END_REASONS.EXPIRED) {
  // Beberapa jalur (WS close 4001, event session.revoked, 401 API) bisa
  // terpicu hampir bersamaan; cukup satu event per kejadian.
  const now = Date.now()
  if (
    lastDispatch
    && now - lastDispatch.at < 3000
    && (REASON_RANK[reason] ?? 0) <= (REASON_RANK[lastDispatch.reason] ?? 0)
  ) return
  lastDispatch = { at: now, reason }
  window.dispatchEvent(new CustomEvent(SESSION_ENDED_EVENT, { detail: { reason } }))
}
