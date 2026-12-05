// Vektor uji bersama penautan perangkat (kontrak QR link §7.5).
//
//   node scripts/device-link-vectors.mjs           → verifikasi berkas vektor
//   node scripts/device-link-vectors.mjs --write   → buat ulang berkas vektor
//
// Memakai modul kripto yang sama dengan web (src/features/auth/services/deviceLinkCrypto.js),
// jadi lolosnya skrip ini berarti web menghasilkan byte yang sama dengan vektor.
// Implementasi Flutter wajib menghasilkan K dan ciphertext yang identik.
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildLinkQrPayload,
  decryptLinkBundle,
  deriveLinkKey,
  deriveLinkKeyBytesForTest,
  encryptLinkBundle,
  fromBase64,
  linkAad,
  linkKdfInfo,
  toBase64,
  toBase64Url,
  validateLinkBundle,
} from '../src/features/auth/services/deviceLinkCrypto.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const vectorPath = resolve(root, 'docs/test-vectors/device-link-v1.json')
const ECDH = { name: 'ECDH', namedCurve: 'P-256' }
const { subtle } = globalThis.crypto

async function newKeyPair() {
  const pair = await subtle.generateKey(ECDH, true, ['deriveBits'])
  const jwk = await subtle.exportKey('jwk', pair.privateKey)
  const raw = new Uint8Array(await subtle.exportKey('raw', pair.publicKey))
  return { private_key_d: jwk.d, public_key: toBase64(raw) }
}

async function importPrivate({ private_key_d: d, public_key: publicKey }) {
  const raw = fromBase64(publicKey)
  return subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', d, x: toBase64Url(raw.subarray(1, 33)), y: toBase64Url(raw.subarray(33, 65)) },
    ECDH,
    false,
    ['deriveBits'],
  )
}

function hex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function generate() {
  const web = await newKeyPair()
  const phone = await newKeyPair()
  const identity = await newKeyPair()
  const linkSecret = globalThis.crypto.getRandomValues(new Uint8Array(32))
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12))
  const linkId = '3f1c9a52-8d47-4e0b-9b6a-2c5e7d1f0a93'
  const userId = 42
  const bundle = {
    v: 1,
    user_id: userId,
    username: 'budi',
    identity: {
      public_key: identity.public_key,
      private_key_d: identity.private_key_d,
      created_at: '2026-11-20T08:00:00Z',
    },
    trusted_peer_keys: [
      { user_id: '7', username: 'sari', public_key: (await newKeyPair()).public_key, updated_at: '2026-11-21T10:00:00Z' },
    ],
    issued_at: '2026-12-03T09:00:00Z',
  }
  const plaintext = JSON.stringify(bundle)
  const webRaw = fromBase64(web.public_key)
  const phoneRaw = fromBase64(phone.public_key)

  const keyBytes = await deriveLinkKeyBytesForTest({
    ownPrivateKey: await importPrivate(phone),
    peerPublicKeyRaw: webRaw,
    linkSecret,
    linkId,
    webPublicKeyRaw: webRaw,
    phonePublicKeyRaw: phoneRaw,
  })
  const phoneKey = await deriveLinkKey({
    ownPrivateKey: await importPrivate(phone),
    peerPublicKeyRaw: webRaw,
    linkSecret,
    linkId,
    webPublicKeyRaw: webRaw,
    phonePublicKeyRaw: phoneRaw,
    usages: ['encrypt'],
  })
  const ciphertext = await encryptLinkBundle({ key: phoneKey, iv, plaintext, linkId, userId })

  return {
    description: 'Vektor uji penautan perangkat lechat-link v1 (WEB_QR_LINK_E2EE_CONTRACT.md §3, §7.5). Kunci di berkas ini HANYA untuk pengujian.',
    encoding: {
      public_key: 'base64 standar, raw uncompressed 65 byte',
      private_key_d: 'base64url tanpa padding, 32 byte (JWK d)',
      link_secret: 'base64url tanpa padding (seperti di QR) dan base64 standar',
    },
    link_id: linkId,
    user_id: userId,
    web_ephemeral: web,
    phone_ephemeral: phone,
    link_secret_b64url: toBase64Url(linkSecret),
    link_secret_b64: toBase64(linkSecret),
    qr_payload: buildLinkQrPayload({ linkId, webPublicKeyRaw: webRaw, linkSecret }),
    hkdf_info: linkKdfInfo({ linkId, webPublicKeyRaw: webRaw, phonePublicKeyRaw: phoneRaw }),
    aad: linkAad({ linkId, userId }),
    expected_key_hex: hex(keyBytes),
    iv: toBase64(iv),
    plaintext,
    expected_ciphertext: ciphertext,
  }
}

function check(label, actual, expected) {
  if (actual !== expected) {
    throw new Error(`${label} tidak cocok.\n  dapat:   ${actual}\n  harusnya: ${expected}`)
  }
  console.log(`  ✓ ${label}`)
}

async function verify(vector) {
  const webRaw = fromBase64(vector.web_ephemeral.public_key)
  const phoneRaw = fromBase64(vector.phone_ephemeral.public_key)
  const linkSecret = fromBase64(vector.link_secret_b64url)
  const common = { linkSecret, linkId: vector.link_id, webPublicKeyRaw: webRaw, phonePublicKeyRaw: phoneRaw }

  check('link_secret b64url ↔ b64', toBase64(linkSecret), vector.link_secret_b64)
  check('isi QR', buildLinkQrPayload({ linkId: vector.link_id, webPublicKeyRaw: webRaw, linkSecret }), vector.qr_payload)
  check('HKDF info', linkKdfInfo({ linkId: vector.link_id, webPublicKeyRaw: webRaw, phonePublicKeyRaw: phoneRaw }), vector.hkdf_info)
  check('AAD', linkAad({ linkId: vector.link_id, userId: vector.user_id }), vector.aad)

  const webSideKey = await deriveLinkKeyBytesForTest({
    ...common,
    ownPrivateKey: await importPrivate(vector.web_ephemeral),
    peerPublicKeyRaw: phoneRaw,
  })
  const phoneSideKey = await deriveLinkKeyBytesForTest({
    ...common,
    ownPrivateKey: await importPrivate(vector.phone_ephemeral),
    peerPublicKeyRaw: webRaw,
  })
  check('K dari sisi web', hex(webSideKey), vector.expected_key_hex)
  check('K dari sisi HP', hex(phoneSideKey), vector.expected_key_hex)

  const encryptKey = await deriveLinkKey({
    ...common,
    ownPrivateKey: await importPrivate(vector.phone_ephemeral),
    peerPublicKeyRaw: webRaw,
    usages: ['encrypt'],
  })
  const ciphertext = await encryptLinkBundle({
    key: encryptKey,
    iv: fromBase64(vector.iv),
    plaintext: vector.plaintext,
    linkId: vector.link_id,
    userId: vector.user_id,
  })
  check('ciphertext', ciphertext, vector.expected_ciphertext)

  const decryptKey = await deriveLinkKey({
    ...common,
    ownPrivateKey: await importPrivate(vector.web_ephemeral),
    peerPublicKeyRaw: phoneRaw,
  })
  const bundle = await decryptLinkBundle({
    key: decryptKey,
    ciphertextBase64: vector.expected_ciphertext,
    ivBase64: vector.iv,
    linkId: vector.link_id,
    userId: vector.user_id,
  })
  check('dekripsi web', JSON.stringify(bundle), vector.plaintext)
  const parsed = validateLinkBundle(bundle, { id: vector.user_id, username: 'budi' })
  check('validasi bundle (user_id)', parsed.userId, String(vector.user_id))

  // Server jahat menukar kunci ephemeral HP → dekripsi wajib gagal (§8).
  const attacker = await newKeyPair()
  const forgedKey = await deriveLinkKey({
    ...common,
    phonePublicKeyRaw: fromBase64(attacker.public_key),
    ownPrivateKey: await importPrivate(vector.web_ephemeral),
    peerPublicKeyRaw: fromBase64(attacker.public_key),
  })
  let rejected = false
  try {
    await decryptLinkBundle({
      key: forgedKey,
      ciphertextBase64: vector.expected_ciphertext,
      ivBase64: vector.iv,
      linkId: vector.link_id,
      userId: vector.user_id,
    })
  } catch (error) {
    rejected = error.code === 'bundle_invalid'
  }
  check('kunci HP palsu ditolak', String(rejected), 'true')
}

if (process.argv.includes('--write')) {
  const vector = await generate()
  await mkdir(dirname(vectorPath), { recursive: true })
  await writeFile(vectorPath, `${JSON.stringify(vector, null, 2)}\n`)
  console.log(`Vektor ditulis ke ${vectorPath}`)
}

const vector = JSON.parse(await readFile(vectorPath, 'utf8'))
console.log('Verifikasi vektor device-link-v1:')
await verify(vector)
console.log('Semua cocok.')
