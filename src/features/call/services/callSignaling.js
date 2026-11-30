// Kontrak sinyal panggilan yang dikirim lewat WebSocket chat yang sudah ada.
// Lihat docs/WEBRTC_CALL_CONTRACT.md untuk detail payload yang diharapkan dari backend.
export const CALL_EVENTS = Object.freeze({
  INVITE: 'call.invite',
  RINGING: 'call.ringing',
  ACCEPT: 'call.accept',
  REJECT: 'call.reject',
  OFFER: 'call.offer',
  ANSWER: 'call.answer',
  ICE_CANDIDATE: 'call.ice_candidate',
  MEDIA_STATE: 'call.media_state',
  END: 'call.end',
  // Khusus panggilan grup (mesh). Lihat bagian "Panggilan grup" di kontrak.
  JOIN: 'call.join',
  JOINED: 'call.joined',
  LEAVE: 'call.leave',
  GROUP_STATE: 'call.group_state',
  GROUP_CALLS: 'call.group_calls',
})

export const CALL_SCOPE = Object.freeze({
  DIRECT: 'direct',
  GROUP: 'group',
})

// Mesh: tiap peserta mengirim stream ke semua peserta lain, jadi jumlahnya dibatasi.
export const MAX_GROUP_PARTICIPANTS = 8

export const CALL_STATUS = Object.freeze({
  RINGING: 'ringing',
  CONNECTING: 'connecting',
  ACTIVE: 'active',
  RECONNECTING: 'reconnecting',
  ENDED: 'ended',
})

export const END_REASONS = Object.freeze({
  HANGUP: 'hangup',
  DECLINED: 'declined',
  BUSY: 'busy',
  NO_ANSWER: 'no_answer',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  // Lokal saja (tidak pernah dikirim): peer terputus, ditandai backend lewat
  // `call.end` reason `failed` (kontrak poin 5).
  DROPPED: 'dropped',
  // Lokal saja: panggilan grup diambil alih perangkat lain milik akun ini.
  MOVED: 'moved',
})

// Pesan untuk frame `error` yang membawa `call_id` (kontrak poin 2).
export const CALL_ERROR_MESSAGES = Object.freeze({
  forbidden: 'Tidak dapat menelepon pengguna ini.',
  call_not_supported: 'Panggilan grup belum didukung.',
  rate_limited: 'Terlalu sering menelepon, coba lagi nanti.',
  bad_request: 'Panggilan gagal.',
  call_full: `Panggilan grup sudah penuh (maks. ${MAX_GROUP_PARTICIPANTS} peserta).`,
  call_not_found: 'Panggilan grup sudah berakhir.',
})

// Bila false, UI berjalan dalam mode simulasi (tanpa backend sinyal) agar alur
// panggilan tetap bisa dicoba. Set VITE_CALL_SIGNALING=true setelah backend siap.
export const CALL_SIGNALING_ENABLED = import.meta.env.VITE_CALL_SIGNALING === 'true'

export function isCallEvent(event) {
  return typeof event?.type === 'string' && event.type.startsWith('call.')
}

export function isCallErrorEvent(event) {
  return event?.type === 'error' && Boolean(event.call_id ?? event.data?.call_id)
}

// Backend bisa mengirim field di top-level atau di dalam `data`; normalisasi keduanya.
export function readCallPayload(event) {
  const data = event?.data && typeof event.data === 'object' ? event.data : {}
  return {
    callId: data.call_id ?? event.call_id ?? null,
    conversationId: data.conversation_id ?? event.conversation_id ?? null,
    media: data.media ?? event.media ?? 'audio',
    from: data.from ?? event.from ?? null,
    sdp: data.sdp ?? event.sdp ?? null,
    candidate: data.candidate ?? event.candidate ?? null,
    reason: data.reason ?? event.reason ?? null,
    audio: data.audio ?? event.audio,
    video: data.video ?? event.video,
    elsewhere: (data.elsewhere ?? event.elsewhere) === true,
    scope: data.scope ?? event.scope ?? null,
    to: data.to ?? event.to ?? null,
    participants: data.participants ?? event.participants ?? null,
    ended: (data.ended ?? event.ended) === true,
    activeCallId: data.active_call_id ?? event.active_call_id ?? null,
    calls: data.calls ?? event.calls ?? null,
  }
}

// Backend mewajibkan UUID; randomUUID hanya ada di secure context (https/localhost),
// jadi sediakan fallback UUID v4 dari getRandomValues.
export function createCallId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
