// Kriptografi penautan perangkat via QR (kontrak QR link §3).
// Hanya memakai WebCrypto standar sehingga bisa dijalankan juga di Node ≥ 20
// (skrip vektor uji `scripts/device-link-vectors.mjs`).

export const LINK_QR_SCHEME = 'lechat-link:v1'
export const LINK_SECRET_BYTES = 32
export const MAX_BUNDLE_PLAINTEXT_BYTES = 48 * 1024
export const MAX_BUNDLE_CIPHERTEXT_BASE64_CHARS = 64 * 1024

const ECDH_P256 = { name: 'ECDH', namedCurve: 'P-256' }
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

export class DeviceLinkError extends Error {
  constructor(code, message, options) {
    super(message, options)
    this.name = 'DeviceLinkError'
    this.code = code
  }
}

function subtle() {
  const api = globalThis.crypto?.subtle
  if (!api) {
    throw new DeviceLinkError(
      'unsupported',
      'Browser ini tidak mendukung enkripsi yang dibutuhkan Lechat Web. Gunakan browser terbaru lewat HTTPS.',
    )
  }
  return api
}

export function toBase64(bytes) {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

export function toBase64Url(bytes) {
  return toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64(value, label = 'data') {
  if (typeof value !== 'string' || !value) {
    throw new DeviceLinkError('bundle_invalid', `Data base64 tidak valid (${label}).`)
  }
  const standard = value.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  const remainder = standard.length % 4
  const padded = remainder ? standard + '='.repeat(4 - remainder) : standard
  let binary
  try {
    binary = atob(padded)
  } catch (error) {
    throw new DeviceLinkError('bundle_invalid', `Data base64 tidak valid (${label}).`, { cause: error })
  }
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

function assertP256Raw(bytes, label) {
  if (bytes.length !== 65 || bytes[0] !== 4) {
    throw new DeviceLinkError('bundle_invalid', `Public key ${label} bukan P-256 uncompressed.`)
  }
  return bytes
}

/** Keypair ephemeral web `E_w`: private non-extractable, public diekspor raw 65 byte. */
export async function generateEphemeralKeyPair() {
  const pair = await subtle().generateKey(ECDH_P256, false, ['deriveBits'])
  const publicKeyRaw = new Uint8Array(await subtle().exportKey('raw', pair.publicKey))
  return { privateKey: pair.privateKey, publicKeyRaw }
}

export function generateLinkSecret() {
  return globalThis.crypto.getRandomValues(new Uint8Array(LINK_SECRET_BYTES))
}

/** `lechat-link:v1?lid={link_id}&pk={E_w.pub b64url}&s={link_secret b64url}` (§3.1). */
export function buildLinkQrPayload({ linkId, webPublicKeyRaw, linkSecret }) {
  return `${LINK_QR_SCHEME}?lid=${encodeURIComponent(linkId)}`
    + `&pk=${toBase64Url(webPublicKeyRaw)}`
    + `&s=${toBase64Url(linkSecret)}`
}

export function linkKdfInfo({ linkId, webPublicKeyRaw, phonePublicKeyRaw }) {
  // Urutan tetap: web dulu, HP kedua; base64 standar dengan padding.
  return `lechat-link-v1|${linkId}|${toBase64(webPublicKeyRaw)}|${toBase64(phonePublicKeyRaw)}`
}

export function linkAad({ linkId, userId }) {
  return `device-link:${linkId}:${userId}`
}

/**
 * K = HKDF-SHA256(ECDH(ownPrivate, peerPublic), salt = link_secret, info) → AES-256-GCM.
 * Web memanggil dengan E_w.priv + E_p.pub; HP (dan vektor uji) dengan E_p.priv + E_w.pub.
 */
export async function deriveLinkKey({
  ownPrivateKey,
  peerPublicKeyRaw,
  linkSecret,
  linkId,
  webPublicKeyRaw,
  phonePublicKeyRaw,
  usages = ['decrypt'],
}) {
  if (!(linkSecret instanceof Uint8Array) || linkSecret.length !== LINK_SECRET_BYTES) {
    throw new DeviceLinkError('bundle_invalid', 'link_secret harus 32 byte.')
  }
  assertP256Raw(webPublicKeyRaw, 'web')
  assertP256Raw(phonePublicKeyRaw, 'HP')
  let peerPublicKey
  try {
    peerPublicKey = await subtle().importKey('raw', assertP256Raw(peerPublicKeyRaw, 'lawan'), ECDH_P256, false, [])
  } catch (error) {
    if (error instanceof DeviceLinkError) throw error
    throw new DeviceLinkError('bundle_invalid', 'Public key ephemeral HP tidak valid.', { cause: error })
  }
  const sharedSecret = await subtle().deriveBits(
    { name: 'ECDH', public: peerPublicKey },
    ownPrivateKey,
    256,
  )
  const hkdfKey = await subtle().importKey('raw', sharedSecret, 'HKDF', false, ['deriveKey', 'deriveBits'])
  const params = {
    name: 'HKDF',
    hash: 'SHA-256',
    salt: linkSecret,
    info: encoder.encode(linkKdfInfo({ linkId, webPublicKeyRaw, phonePublicKeyRaw })),
  }
  return subtle().deriveKey(params, hkdfKey, { name: 'AES-GCM', length: 256 }, false, usages)
}

/** Varian yang mengembalikan byte K mentah — hanya untuk vektor uji. */
export async function deriveLinkKeyBytesForTest({
  ownPrivateKey,
  peerPublicKeyRaw,
  linkSecret,
  linkId,
  webPublicKeyRaw,
  phonePublicKeyRaw,
}) {
  const peerPublicKey = await subtle().importKey('raw', peerPublicKeyRaw, ECDH_P256, false, [])
  const sharedSecret = await subtle().deriveBits({ name: 'ECDH', public: peerPublicKey }, ownPrivateKey, 256)
  const hkdfKey = await subtle().importKey('raw', sharedSecret, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await subtle().deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: linkSecret,
      info: encoder.encode(linkKdfInfo({ linkId, webPublicKeyRaw, phonePublicKeyRaw })),
    },
    hkdfKey,
    256,
  ))
}

/** Enkripsi bundle (sisi HP). Di web hanya dipakai vektor uji. */
export async function encryptLinkBundle({ key, iv, plaintext, linkId, userId }) {
  const bytes = typeof plaintext === 'string' ? encoder.encode(plaintext) : plaintext
  const ciphertext = await subtle().encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(linkAad({ linkId, userId })), tagLength: 128 },
    key,
    bytes,
  )
  return toBase64(new Uint8Array(ciphertext))
}

/** Dekripsi bundle → objek JSON. Gagal apa pun → `bundle_invalid`. */
export async function decryptLinkBundle({ key, ciphertextBase64, ivBase64, linkId, userId }) {
  if (typeof ciphertextBase64 !== 'string' || ciphertextBase64.length > MAX_BUNDLE_CIPHERTEXT_BASE64_CHARS) {
    throw new DeviceLinkError('bundle_invalid', 'Ukuran data kunci dari HP tidak valid.')
  }
  const iv = fromBase64(ivBase64, 'iv')
  if (iv.length !== 12) {
    throw new DeviceLinkError('bundle_invalid', 'IV data kunci dari HP tidak valid.')
  }
  const ciphertext = fromBase64(ciphertextBase64, 'ciphertext')
  let plaintext
  try {
    plaintext = new Uint8Array(await subtle().decrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(linkAad({ linkId, userId })), tagLength: 128 },
      key,
      ciphertext,
    ))
  } catch (error) {
    throw new DeviceLinkError(
      'bundle_invalid',
      'Data kunci dari HP tidak dapat dibuka. Muat ulang kode QR lalu pindai lagi.',
      { cause: error },
    )
  }
  if (plaintext.length > MAX_BUNDLE_PLAINTEXT_BYTES) {
    throw new DeviceLinkError('bundle_invalid', 'Data kunci dari HP terlalu besar.')
  }
  try {
    return JSON.parse(decoder.decode(plaintext))
  } catch (error) {
    throw new DeviceLinkError('bundle_invalid', 'Data kunci dari HP rusak.', { cause: error })
  }
}

/**
 * Validasi bentuk bundle (§3.2) dan langkah 1 §3.3. Validasi pasangan kunci
 * dan kecocokan dengan server dilakukan terpisah.
 */
export function validateLinkBundle(bundle, consumedUser) {
  if (!bundle || typeof bundle !== 'object' || bundle.v !== 1) {
    throw new DeviceLinkError('bundle_invalid', 'Versi data kunci dari HP tidak didukung. Perbarui aplikasi Lechat di HP kamu.')
  }
  if (String(bundle.user_id ?? '') !== String(consumedUser?.id ?? '') || !String(bundle.user_id ?? '')) {
    throw new DeviceLinkError('bundle_invalid', 'Data kunci dari HP bukan milik akun yang masuk.')
  }
  const identity = bundle.identity
  if (
    typeof identity?.public_key !== 'string'
    || typeof identity?.private_key_d !== 'string'
  ) {
    throw new DeviceLinkError('bundle_invalid', 'Data kunci dari HP tidak lengkap.')
  }
  const publicKeyRaw = assertP256Raw(fromBase64(identity.public_key, 'identity.public_key'), 'identity')
  if (fromBase64(identity.private_key_d, 'identity.private_key_d').length !== 32) {
    throw new DeviceLinkError('bundle_invalid', 'Kunci privat dari HP tidak valid.')
  }
  // Identity disimpan per username; pakai username dari server (respons consume)
  // karena itu yang dipakai Dashboard lewat GET /profile.
  const username = typeof consumedUser?.username === 'string' && consumedUser.username.trim()
    ? consumedUser.username.trim()
    : String(bundle.username ?? '').trim()
  if (!username) {
    throw new DeviceLinkError('bundle_invalid', 'Data akun dari HP tidak lengkap.')
  }
  return {
    userId: String(bundle.user_id),
    username,
    identity: {
      d: identity.private_key_d,
      publicKey: toBase64(publicKeyRaw),
      createdAt: identity.created_at ?? null,
    },
    trustedPeerKeys: Array.isArray(bundle.trusted_peer_keys) ? bundle.trusted_peer_keys : [],
  }
}
