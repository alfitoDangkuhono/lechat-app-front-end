import { inspectStoredIdentities, wipeE2eeData } from '../../chat/services/e2eeService'
import { clearCachedCurrentUserProfile } from '../../profile/services/profileService'
import { clearAuthTokens, getAuthToken } from './authTokenService'

// Data lokal per akun di localStorage yang ikut dihapus saat sesi berakhir.
// Preferensi tampilan (tema, ukuran font, notifikasi) sengaja dipertahankan.
const ACCOUNT_STORAGE_KEYS = ['lechat-archived-conversations']
const ACCOUNT_STORAGE_PREFIXES = ['lechat-group-member-snapshots:']
const MIGRATION_NOTICE_KEY = 'lechat-web-link-migration-notice'

function clearAccountStorage() {
  try {
    for (const key of ACCOUNT_STORAGE_KEYS) localStorage.removeItem(key)
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index)
      if (key && ACCOUNT_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
        localStorage.removeItem(key)
      }
    }
  } catch {
    // localStorage tidak tersedia.
  }
}

/**
 * Hapus seluruh data sesi lokal (kontrak QR link §5.5): cookie token, cache
 * profil, IndexedDB `lechat-e2ee` beserta cache memori E2EE, dan data akun
 * di localStorage.
 */
export async function wipeLocalSession() {
  clearAuthTokens()
  clearCachedCurrentUserProfile()
  clearAccountStorage()
  try {
    await wipeE2eeData()
  } catch (error) {
    console.warn('Data kunci lokal gagal dihapus:', error?.message ?? error)
  }
}

function migrationNoticeShown() {
  try {
    return localStorage.getItem(MIGRATION_NOTICE_KEY) === 'shown'
  } catch {
    return true
  }
}

function markMigrationNoticeShown() {
  try {
    localStorage.setItem(MIGRATION_NOTICE_KEY, 'shown')
  } catch {
    // Abaikan.
  }
}

/**
 * Dipanggil sekali saat aplikasi dibuka (kontrak QR link §5.6).
 * - Identity buatan web lama (tanpa `source: 'linked'`) → hapus semua data lokal.
 * - Token ada tapi tidak ada identity tertaut (login password versi lama) → sama.
 * Mengembalikan `{ hasSession, notice }`.
 */
export async function prepareLocalSession({ revokeLegacySession } = {}) {
  const hadToken = Boolean(getAuthToken())
  let identities = { linked: 0, legacy: 0 }
  try {
    identities = await inspectStoredIdentities()
  } catch {
    // IndexedDB tidak bisa dibuka: perlakukan seperti tidak ada identity.
  }

  const isLegacy = identities.legacy > 0 || (hadToken && identities.linked === 0)
  if (!isLegacy) {
    return { hasSession: hadToken, notice: '' }
  }

  if (hadToken && revokeLegacySession) {
    await revokeLegacySession().catch(() => {})
  }
  await wipeLocalSession()

  let notice = ''
  if (!migrationNoticeShown()) {
    notice = 'Cara masuk Lechat Web sudah berubah. Sekarang cukup pindai kode QR dari HP kamu.'
    markMigrationNoticeShown()
  } else if (identities.legacy === 0) {
    // Pernah tertaut, tapi data kunci di browser hilang (mis. dibersihkan browser).
    notice = 'Data kunci di browser ini hilang. Tautkan ulang dari HP kamu.'
  }
  return { hasSession: false, notice }
}
