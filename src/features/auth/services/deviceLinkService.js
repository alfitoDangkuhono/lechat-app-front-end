import axios from 'axios'
import { publicApi } from '../../../services/api'
import {
  importLinkedIdentity,
  importTrustedPeerKeys,
  wipeE2eeData,
} from '../../chat/services/e2eeService'
import { saveCachedCurrentUserProfile } from '../../profile/services/profileService'
import { saveAuthTokens } from './authTokenService'
import {
  buildLinkQrPayload,
  decryptLinkBundle,
  deriveLinkKey,
  DeviceLinkError,
  fromBase64,
  generateEphemeralKeyPair,
  generateLinkSecret,
  validateLinkBundle,
} from './deviceLinkCrypto'
import { wipeLocalSession } from './localSessionService'

export { DeviceLinkError } from './deviceLinkCrypto'

const DEFAULT_TTL_SECONDS = 120

function unwrap(response) {
  return response.data?.data ?? response.data
}

function linkHeaders(attempt) {
  return { 'X-Link-Token': attempt.pollToken }
}

function linkPath(attempt, suffix) {
  return `/device-links/${encodeURIComponent(attempt.linkId)}/${suffix}`
}

function browserName(userAgent, brands) {
  const brandNames = (brands ?? []).map((entry) => entry.brand)
  if (brandNames.some((brand) => /Edge/i.test(brand)) || /Edg\//.test(userAgent)) return 'Edge'
  if (brandNames.some((brand) => /Opera/i.test(brand)) || /OPR\//.test(userAgent)) return 'Opera'
  if (/Firefox\//.test(userAgent)) return 'Firefox'
  if (brandNames.some((brand) => /Chrom/i.test(brand)) || /Chrome\//.test(userAgent)) return 'Chrome'
  if (/Safari\//.test(userAgent)) return 'Safari'
  return 'Browser'
}

function platformName(userAgent, hintedPlatform) {
  const source = `${hintedPlatform ?? ''} ${userAgent}`
  if (/Windows/i.test(source)) return 'Windows'
  if (/Android/i.test(source)) return 'Android'
  if (/iPhone|iPad|iOS/i.test(source)) return 'iOS'
  if (/Mac/i.test(source)) return 'macOS'
  if (/CrOS|Chrome OS/i.test(source)) return 'ChromeOS'
  if (/Linux/i.test(source)) return 'Linux'
  return ''
}

/** Nama perangkat untuk layar konfirmasi di HP, mis. "Chrome di Windows". */
export function describeBrowserDevice() {
  const userAgent = globalThis.navigator?.userAgent ?? ''
  const hints = globalThis.navigator?.userAgentData
  const browser = browserName(userAgent, hints?.brands)
  const platform = platformName(userAgent, hints?.platform)
  return (platform ? `${browser} di ${platform}` : browser).slice(0, 120)
}

/**
 * Langkah 1–3 §5.3: buat `E_w` + `link_secret`, daftarkan link ke server,
 * susun isi QR. `E_w` dan `link_secret` hanya hidup di memori objek ini.
 */
export async function createDeviceLink({ signal } = {}) {
  const { privateKey, publicKeyRaw } = await generateEphemeralKeyPair()
  const linkSecret = generateLinkSecret()

  let data
  try {
    const response = await publicApi.post(
      '/device-links',
      { device_name: describeBrowserDevice(), platform: 'web' },
      { signal },
    )
    data = unwrap(response)
  } catch (error) {
    linkSecret.fill(0)
    throw error
  }

  if (typeof data?.link_id !== 'string' || typeof data?.poll_token !== 'string') {
    linkSecret.fill(0)
    throw new DeviceLinkError('server_error', 'Respons server untuk kode QR tidak valid.')
  }

  const ttlSeconds = Number(data.ttl_seconds) > 0 ? Number(data.ttl_seconds) : DEFAULT_TTL_SECONDS
  const serverExpiry = Date.parse(data.expires_at ?? '')
  // Jam browser bisa berbeda dengan server; pakai TTL relatif sebagai batas atas.
  const localExpiry = Date.now() + ttlSeconds * 1000
  const expiresAt = Number.isFinite(serverExpiry) ? Math.min(serverExpiry, localExpiry) : localExpiry

  return {
    linkId: data.link_id,
    pollToken: data.poll_token,
    expiresAt,
    ttlMs: ttlSeconds * 1000,
    privateKey,
    webPublicKeyRaw: publicKeyRaw,
    linkSecret,
    qrPayload: buildLinkQrPayload({ linkId: data.link_id, webPublicKeyRaw: publicKeyRaw, linkSecret }),
  }
}

/** Buang `E_w` dan `link_secret` dari memori (§5.3 langkah 7). */
export function disposeDeviceLinkAttempt(attempt) {
  if (!attempt) return
  attempt.linkSecret?.fill(0)
  attempt.linkSecret = null
  attempt.privateKey = null
  attempt.pollToken = null
  attempt.qrPayload = null
}

/**
 * `GET /device-links/{id}/status`, long-poll bila `waitSeconds` > 0.
 * Link tidak ada / token salah (404) dilaporkan sebagai `expired` agar web
 * membuat QR baru diam-diam (§4.6).
 */
export async function getDeviceLinkStatus(attempt, { waitSeconds = 25, signal } = {}) {
  try {
    const response = await publicApi.get(linkPath(attempt, 'status'), {
      headers: linkHeaders(attempt),
      params: waitSeconds > 0 ? { wait: waitSeconds } : undefined,
      timeout: (waitSeconds + 10) * 1000,
      signal,
    })
    const status = unwrap(response)?.status
    return typeof status === 'string' ? status : 'pending'
  } catch (error) {
    if (axios.isAxiosError(error) && [404, 410].includes(error.response?.status)) return 'expired'
    throw error
  }
}

async function revokeSessionQuietly(accessToken) {
  if (!accessToken) return
  try {
    await publicApi.delete('/sessions', {
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: 5000,
    })
  } catch {
    // Best effort: token lokal tetap dihapus.
  }
}

/**
 * Langkah 6 §5.3 + validasi §3.3. Mengembalikan
 * `{ status: 'linked', user, username }`, atau `{ status: 'not_approved' | 'expired' }`
 * bila consume belum bisa dilakukan. Gagal di langkah mana pun setelah consume →
 * sesi dicabut, data lokal dihapus, error dilempar.
 */
export async function completeDeviceLink(attempt) {
  let data
  try {
    const response = await publicApi.post(linkPath(attempt, 'consume'), null, {
      headers: linkHeaders(attempt),
    })
    data = unwrap(response)
  } catch (error) {
    const status = axios.isAxiosError(error) ? error.response?.status : undefined
    if (status === 409) return { status: 'not_approved' }
    if (status === 410 || status === 404) return { status: 'expired' }
    throw error
  }

  const accessToken = typeof data?.token === 'string' ? data.token : null
  try {
    if (!accessToken || typeof data?.refresh_token !== 'string' || !data.refresh_token || !data?.user?.id) {
      throw new DeviceLinkError('server_error', 'Respons server saat menautkan tidak lengkap.')
    }
    const phonePublicKeyRaw = fromBase64(data.phone_ephemeral_public_key, 'phone_ephemeral_public_key')
    const key = await deriveLinkKey({
      ownPrivateKey: attempt.privateKey,
      peerPublicKeyRaw: phonePublicKeyRaw,
      linkSecret: attempt.linkSecret,
      linkId: attempt.linkId,
      webPublicKeyRaw: attempt.webPublicKeyRaw,
      phonePublicKeyRaw,
    })
    const bundle = await decryptLinkBundle({
      key,
      ciphertextBase64: data.ciphertext,
      ivBase64: data.iv,
      linkId: attempt.linkId,
      userId: data.user.id,
    })
    const parsed = validateLinkBundle(bundle, data.user)

    saveAuthTokens(accessToken, data.refresh_token)

    // §3.3 langkah 4: kunci di bundle harus sama dengan yang tercatat di server.
    const profileResponse = await publicApi.get('/profile', {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
    const profile = unwrap(profileResponse)
    if (profile?.public_key !== parsed.identity.publicKey) {
      throw new DeviceLinkError(
        'identity_mismatch',
        'Kunci keamanan di HP kamu tidak cocok dengan yang tercatat di server. Selesaikan dulu peringatan kunci di aplikasi Lechat di HP, lalu pindai lagi.',
      )
    }

    // Mulai dari penyimpanan bersih supaya tidak ada sisa data akun lain.
    await wipeE2eeData()
    await importLinkedIdentity({
      username: parsed.username,
      d: parsed.identity.d,
      publicKey: parsed.identity.publicKey,
      createdAt: parsed.identity.createdAt,
    })
    await importTrustedPeerKeys(parsed.username, parsed.trustedPeerKeys)
    if (profile && typeof profile === 'object') saveCachedCurrentUserProfile(profile)

    return { status: 'linked', user: data.user, username: parsed.username }
  } catch (error) {
    await revokeSessionQuietly(accessToken)
    await wipeLocalSession().catch(() => {})
    throw error
  }
}

/** Pesan ramah pengguna untuk error apa pun dari alur penautan. */
export function deviceLinkErrorMessage(error) {
  if (error instanceof DeviceLinkError || error?.code === 'bundle_invalid') {
    return error.message
  }
  if (axios.isAxiosError(error)) {
    const status = error.response?.status
    if (status === 429) return 'Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.'
    if (!error.response) return 'Tidak dapat terhubung ke server Lechat. Periksa koneksi internet kamu.'
    const message = error.response?.data?.message
    if (typeof message === 'string' && message.trim()) return message
    return 'Server sedang bermasalah. Coba lagi sebentar lagi.'
  }
  return error instanceof Error && error.message
    ? error.message
    : 'Penautan gagal. Coba lagi.'
}
