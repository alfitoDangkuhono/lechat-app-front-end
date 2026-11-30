import { useCallback, useEffect, useRef, useState } from 'react'
import {
  CALL_ERROR_MESSAGES,
  CALL_EVENTS,
  CALL_SCOPE,
  CALL_SIGNALING_ENABLED,
  CALL_STATUS,
  END_REASONS,
  MAX_GROUP_PARTICIPANTS,
  createCallId,
  readCallPayload,
} from '../services/callSignaling'
import {
  createPeerSession,
  getLocalMedia,
  isWebRtcSupported,
  setTracksEnabled,
  stopStream,
} from '../services/webrtcService'

const RING_TIMEOUT_MS = 45000
const ENDED_SCREEN_MS = 1800
// Durasi palsu untuk mode simulasi (tanpa backend sinyal).
const SIMULATED_ANSWER_MS = 2800
const SIMULATED_CONNECT_MS = 1200
const MAX_CONFLICT_RETRIES = 2
// Kunci peer untuk panggilan 1:1; panggilan grup memakai user id peserta.
const DIRECT_PEER = 'peer'
const AVATAR_COLORS = ['peach', 'violet', 'blue', 'green', 'yellow']

const END_NOTICES = {
  [END_REASONS.BUSY]: 'Kontak sedang dalam panggilan lain.',
  [END_REASONS.NO_ANSWER]: 'Panggilan tidak dijawab.',
  [END_REASONS.FAILED]: 'Koneksi panggilan gagal.',
  [END_REASONS.DROPPED]: 'Panggilan terputus.',
  [END_REASONS.MOVED]: 'Panggilan dilanjutkan di perangkat lain.',
}

function isGroupChat(chat) {
  return chat?.isGroup === true || chat?.type === 'group' || chat?.status === 'group'
}

function initialsFromName(name) {
  const parts = String(name ?? '').trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return '?'
  return parts.slice(0, 2).map((part) => part[0]).join('').toUpperCase()
}

function colorFor(key) {
  const total = [...String(key ?? '')].reduce((sum, character) => sum + character.charCodeAt(0), 0)
  return AVATAR_COLORS[total % AVATAR_COLORS.length]
}

function toParticipant(raw, media) {
  const user = raw?.user ?? raw ?? {}
  const id = String(user.id ?? raw?.user_id ?? raw?.id ?? '')
  const username = user.username ?? raw?.username ?? ''
  const name = user.name || user.full_name || raw?.name || username || 'Peserta'
  return {
    id,
    username,
    name,
    initials: initialsFromName(name),
    color: colorFor(username || id),
    audio: raw?.audio ?? true,
    video: raw?.video ?? media === 'video',
    connection: 'connecting',
  }
}

function newCallState({ id, chat, media, kind, direction, status, inviter = null }) {
  return {
    id,
    conversationId: chat.id,
    chat,
    media,
    kind,
    direction,
    status,
    inviter,
    remoteRinging: false,
    remoteAudio: true,
    remoteVideo: media === 'video',
    participants: [],
    hasHadPeers: false,
    // Grup: backend sudah mencatat kita sebagai peserta ruang (lihat applyGroupState).
    inRoom: false,
    startedAt: null,
    endReason: null,
    minimized: false,
    conflictRetries: 0,
  }
}

function simulatedParticipants(chat, media, selfUsername) {
  const members = (chat.members ?? [])
    .map((member) => toParticipant(member, media))
    .filter((participant) => participant.id && participant.username !== selfUsername)
  const source = members.length
    ? members
    : ['Raka Pratama', 'Nadia Putri', 'Bima Santoso'].map((name, index) => (
      toParticipant({ id: `sim-${index}`, username: `sim${index}`, name }, media)
    ))
  return source.slice(0, 3).map((participant, index) => ({
    ...participant,
    connection: 'connected',
    audio: index !== 1,
    video: false,
  }))
}

/**
 * State machine panggilan 1:1 dan grup (mesh, satu RTCPeerConnection per peserta).
 *
 * Dashboard menyediakan:
 *  - sendSignal(frame): kirim frame ke WebSocket; return false bila socket belum siap.
 *  - resolveChat(conversationId): cari objek chat untuk panggilan masuk.
 *  - getCurrentUserId() / getCurrentUsername(): identitas akun sendiri.
 *  - onNotice(text): tampilkan toast.
 * lalu meneruskan event `call.*` ke `handleSignal`, frame `error` ber-`call_id` ke
 * `handleCallError`, dan memanggil `handleSocketAuthenticated` tiap kali socket menerima `auth.ok`.
 */
export function useCall({ sendSignal, resolveChat, getCurrentUserId, getCurrentUsername, onNotice }) {
  const [call, setCall] = useState(null)
  const [localStream, setLocalStream] = useState(null)
  const [remoteStreams, setRemoteStreams] = useState({})
  const [isMuted, setIsMuted] = useState(false)
  const [isCameraOff, setIsCameraOff] = useState(false)
  // Panggilan grup yang sedang berlangsung per conversation_id (untuk banner "Gabung").
  const [groupCalls, setGroupCalls] = useState({})

  const callRef = useRef(null)
  const sessionsRef = useRef(new Map())
  const localStreamRef = useRef(null)
  const timersRef = useRef([])
  const pendingSignalsRef = useRef([])
  const mediaStateRef = useRef({ muted: false, cameraOff: false })
  const groupCallsRef = useRef({})
  const depsRef = useRef({ sendSignal, resolveChat, getCurrentUserId, getCurrentUsername, onNotice })

  useEffect(() => {
    depsRef.current = { sendSignal, resolveChat, getCurrentUserId, getCurrentUsername, onNotice }
  })

  const commitCall = useCallback((next) => {
    callRef.current = next
    setCall(next)
  }, [])

  const patchCall = useCallback((patch) => {
    if (!callRef.current) return
    const next = typeof patch === 'function' ? patch(callRef.current) : patch
    commitCall({ ...callRef.current, ...next })
  }, [commitCall])

  const notify = useCallback((text) => {
    if (text) depsRef.current.onNotice?.(text)
  }, [])

  const isSelfUser = useCallback((user) => {
    if (!user) return false
    const myId = depsRef.current.getCurrentUserId?.()
    const myUsername = depsRef.current.getCurrentUsername?.()
    return Boolean(
      (myId !== null && myId !== undefined && user.id !== undefined && String(user.id) === String(myId))
      || (myUsername && user.username === myUsername),
    )
  }, [])

  const commitGroupCalls = useCallback((next) => {
    groupCallsRef.current = next
    setGroupCalls(next)
  }, [])

  const clearTimers = useCallback(() => {
    timersRef.current.forEach((timer) => window.clearTimeout(timer))
    timersRef.current = []
  }, [])

  const schedule = useCallback((callback, delay) => {
    const timer = window.setTimeout(callback, delay)
    timersRef.current.push(timer)
  }, [])

  const sendFrame = useCallback((frame) => {
    if (!CALL_SIGNALING_ENABLED) return true
    const sent = depsRef.current.sendSignal?.(frame)
    // Socket sedang reconnect (mis. pindah percakapan): antrekan, dikirim ulang
    // oleh handleSocketAuthenticated saat socket kembali terhubung.
    if (!sent) pendingSignalsRef.current.push(frame)
    return Boolean(sent)
  }, [])

  const send = useCallback((type, extra = {}) => {
    const current = callRef.current
    if (!current) return false
    return sendFrame({
      type,
      call_id: current.id,
      conversation_id: current.conversationId,
      ...extra,
    })
  }, [sendFrame])

  const flushPendingSignals = useCallback(() => {
    const queue = pendingSignalsRef.current
    pendingSignalsRef.current = []
    queue.forEach((frame) => {
      if (!depsRef.current.sendSignal?.(frame)) pendingSignalsRef.current.push(frame)
    })
  }, [])

  const closePeer = useCallback((key) => {
    sessionsRef.current.get(key)?.close()
    sessionsRef.current.delete(key)
    setRemoteStreams((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }, [])

  const releaseMedia = useCallback(() => {
    clearTimers()
    sessionsRef.current.forEach((session) => session.close())
    sessionsRef.current.clear()
    stopStream(localStreamRef.current)
    localStreamRef.current = null
    setLocalStream(null)
    setRemoteStreams({})
  }, [clearTimers])

  // signal: undefined = frame default (direct → call.end, grup → call.leave); null = tanpa frame.
  const finishCall = useCallback((reason, { signal, notice } = {}) => {
    const current = callRef.current
    if (!current || current.status === CALL_STATUS.ENDED) return

    const frameType = signal === undefined
      ? (current.kind === CALL_SCOPE.GROUP ? CALL_EVENTS.LEAVE : CALL_EVENTS.END)
      : signal
    if (frameType) send(frameType, { reason })
    releaseMedia()
    patchCall({ status: CALL_STATUS.ENDED, endReason: reason, minimized: false })
    notify(notice ?? END_NOTICES[reason])

    const endedId = current.id
    schedule(() => {
      if (callRef.current?.id === endedId && callRef.current.status === CALL_STATUS.ENDED) {
        commitCall(null)
      }
    }, ENDED_SCREEN_MS)
  }, [commitCall, notify, patchCall, releaseMedia, schedule, send])

  // Return false bila panggilan sudah berakhir/berganti selama menunggu izin media.
  const acquireMedia = useCallback(async (callId, media, kind) => {
    mediaStateRef.current = { muted: false, cameraOff: media !== 'video' }
    setIsMuted(false)
    setIsCameraOff(media !== 'video')
    try {
      const stream = await getLocalMedia(media, { quality: kind === CALL_SCOPE.GROUP ? 'group' : 'hd' })
      if (callRef.current?.id !== callId || callRef.current.status === CALL_STATUS.ENDED) {
        stopStream(stream)
        return false
      }
      localStreamRef.current = stream
      setLocalStream(stream)
      return true
    } catch (error) {
      // Mode simulasi tetap jalan tanpa kamera/mikrofon agar UI bisa dicoba.
      if (!CALL_SIGNALING_ENABLED) {
        notify(error.message)
        mediaStateRef.current = { muted: true, cameraOff: true }
        setIsMuted(true)
        setIsCameraOff(true)
        return callRef.current?.id === callId
      }
      throw error
    }
  }, [notify])

  const updateParticipant = useCallback((participantId, patch) => {
    patchCall((current) => ({
      participants: current.participants.map((participant) => (
        participant.id === participantId ? { ...participant, ...patch } : participant
      )),
    }))
  }, [patchCall])

  const ensureParticipant = useCallback((raw) => {
    const current = callRef.current
    if (!current) return null
    const participant = toParticipant(raw, current.media)
    if (!participant.id || isSelfUser(participant)) return null
    if (!current.participants.some((item) => item.id === participant.id)) {
      // Sisi klien ikut menjaga batas mesh; backend tetap sumber kebenaran (call_full).
      if (current.participants.length >= MAX_GROUP_PARTICIPANTS - 1) return null
      patchCall((latest) => ({
        participants: [...latest.participants, participant],
        hasHadPeers: true,
        status: latest.status === CALL_STATUS.RINGING ? CALL_STATUS.CONNECTING : latest.status,
      }))
    }
    return participant.id
  }, [isSelfUser, patchCall])

  const handlePeerState = useCallback((key, state) => {
    const current = callRef.current
    if (!current || current.status === CALL_STATUS.ENDED) return

    if (current.kind !== CALL_SCOPE.GROUP) {
      if (state === 'connected') {
        patchCall({ status: CALL_STATUS.ACTIVE, startedAt: current.startedAt ?? Date.now() })
      } else if (state === 'disconnected') {
        patchCall({ status: CALL_STATUS.RECONNECTING })
      } else if (state === 'failed') {
        finishCall(END_REASONS.FAILED)
      }
      return
    }

    // Grup: satu peer gagal tidak mengakhiri panggilan; backend akan mengirim
    // call.group_state tanpa peserta itu bila ia memang keluar.
    if (state === 'connected') {
      updateParticipant(key, { connection: 'connected' })
      patchCall((latest) => ({
        status: CALL_STATUS.ACTIVE,
        startedAt: latest.startedAt ?? Date.now(),
      }))
    } else if (state === 'disconnected') {
      updateParticipant(key, { connection: 'reconnecting' })
    } else if (state === 'failed') {
      closePeer(key)
      updateParticipant(key, { connection: 'failed' })
    }
  }, [closePeer, finishCall, patchCall, updateParticipant])

  // `target` = user id peserta tujuan (grup). Panggilan 1:1 tidak memakai `to`.
  const createSession = useCallback((key = DIRECT_PEER, target = null) => {
    sessionsRef.current.get(key)?.close()
    const withTarget = (extra) => (target ? { ...extra, to: target } : extra)
    const session = createPeerSession({
      onIceCandidate: (candidate) => send(CALL_EVENTS.ICE_CANDIDATE, withTarget({ candidate })),
      onRemoteStream: (stream) => setRemoteStreams((current) => ({
        ...current,
        [key]: new MediaStream(stream.getTracks()),
      })),
      onConnectionStateChange: (state) => handlePeerState(key, state),
    })
    session.attachLocalStream(localStreamRef.current)
    sessionsRef.current.set(key, session)
    return session
  }, [handlePeerState, send])

  const offerTo = useCallback(async (participantId) => {
    if (sessionsRef.current.has(participantId)) return
    const session = createSession(participantId, participantId)
    const sdp = await session.createOffer()
    send(CALL_EVENTS.OFFER, { to: participantId, sdp })
  }, [createSession, send])

  const scheduleRingTimeout = useCallback((callId) => {
    schedule(() => {
      const current = callRef.current
      if (current?.id === callId && current.status === CALL_STATUS.RINGING && current.direction === 'outgoing') {
        finishCall(END_REASONS.NO_ANSWER, {
          notice: current.kind === CALL_SCOPE.GROUP ? 'Tidak ada anggota yang menjawab.' : undefined,
        })
      }
    }, RING_TIMEOUT_MS)
  }, [finishCall, schedule])

  // Tutup UI dering tanpa mengirim sinyal (dijawab/ditolak di perangkat lain).
  const dismissCall = useCallback(() => {
    releaseMedia()
    commitCall(null)
  }, [commitCall, releaseMedia])

  const isBusy = useCallback(
    () => Boolean(callRef.current && callRef.current.status !== CALL_STATUS.ENDED),
    [],
  )

  const runSimulatedGroupJoin = useCallback((callId) => {
    schedule(() => {
      const current = callRef.current
      if (current?.id !== callId || current.status === CALL_STATUS.ENDED) return
      patchCall({
        participants: simulatedParticipants(current.chat, current.media, depsRef.current.getCurrentUsername?.()),
        hasHadPeers: true,
        status: CALL_STATUS.ACTIVE,
        startedAt: Date.now(),
      })
    }, simulatedJoinDelay(callRef.current))
  }, [patchCall, schedule])

  // Masuk ke panggilan grup yang sudah ada (dari undangan atau banner "Gabung").
  const joinGroup = useCallback(async (callState) => {
    clearTimers()
    commitCall({ ...callState, status: CALL_STATUS.CONNECTING, direction: 'incoming' })

    try {
      if (!(await acquireMedia(callState.id, callState.media, CALL_SCOPE.GROUP))) return
    } catch (error) {
      notify(error.message)
      finishCall(END_REASONS.FAILED, { signal: null })
      return
    }

    if (!CALL_SIGNALING_ENABLED) {
      runSimulatedGroupJoin(callState.id)
      return
    }
    // Backend membalas call.joined berisi peserta yang sudah ada; kita yang mengirim offer.
    send(CALL_EVENTS.JOIN)
  }, [acquireMedia, clearTimers, commitCall, finishCall, notify, runSimulatedGroupJoin, send])

  const joinGroupCall = useCallback((chat) => {
    const info = groupCallsRef.current[String(chat?.id)]
    if (!chat || !info) return
    if (isBusy()) {
      notify('Masih ada panggilan yang berlangsung.')
      return
    }
    joinGroup(newCallState({
      id: info.callId,
      chat,
      media: info.media,
      kind: CALL_SCOPE.GROUP,
      direction: 'incoming',
      status: CALL_STATUS.CONNECTING,
    }))
  }, [isBusy, joinGroup, notify])

  const startCall = useCallback(async (chat, media = 'audio') => {
    if (!chat) return
    if (isBusy()) {
      notify('Masih ada panggilan yang berlangsung.')
      return
    }
    if (CALL_SIGNALING_ENABLED && !isWebRtcSupported()) {
      notify('Browser ini tidak mendukung panggilan WebRTC.')
      return
    }

    const kind = isGroupChat(chat) ? CALL_SCOPE.GROUP : CALL_SCOPE.DIRECT
    // Grup hanya boleh punya satu panggilan aktif: tombol panggil = gabung.
    if (kind === CALL_SCOPE.GROUP && groupCallsRef.current[String(chat.id)]) {
      joinGroupCall(chat)
      return
    }

    clearTimers()
    const id = createCallId()
    commitCall(newCallState({ id, chat, media, kind, direction: 'outgoing', status: CALL_STATUS.RINGING }))

    try {
      if (!(await acquireMedia(id, media, kind))) return
    } catch (error) {
      notify(error.message)
      finishCall(END_REASONS.FAILED, { signal: null })
      return
    }

    if (!CALL_SIGNALING_ENABLED) {
      if (kind === CALL_SCOPE.GROUP) {
        runSimulatedGroupJoin(id)
        return
      }
      schedule(() => patchCall({ remoteRinging: true }), 700)
      schedule(() => patchCall({ status: CALL_STATUS.CONNECTING }), SIMULATED_ANSWER_MS)
      schedule(() => patchCall({ status: CALL_STATUS.ACTIVE, startedAt: Date.now() }), SIMULATED_ANSWER_MS + SIMULATED_CONNECT_MS)
      return
    }

    send(CALL_EVENTS.INVITE, { media })
    scheduleRingTimeout(id)
  }, [acquireMedia, clearTimers, commitCall, finishCall, isBusy, joinGroupCall, notify, patchCall, runSimulatedGroupJoin, schedule, scheduleRingTimeout, send])

  const receiveInvite = useCallback((payload) => {
    if (isSelfUser(payload.from)) return

    const resolved = depsRef.current.resolveChat?.(payload.conversationId)
    const kind = payload.scope === CALL_SCOPE.GROUP || isGroupChat(resolved)
      ? CALL_SCOPE.GROUP
      : CALL_SCOPE.DIRECT
    const media = payload.media === 'video' ? 'video' : 'audio'

    if (kind === CALL_SCOPE.GROUP) {
      commitGroupCalls({
        ...groupCallsRef.current,
        [String(payload.conversationId)]: {
          callId: payload.callId,
          conversationId: payload.conversationId,
          media,
          participants: [toParticipant(payload.from, media)],
        },
      })
    }

    if (isBusy()) {
      // Grup: cukup tidak berdering; banner "Gabung" tetap tersedia.
      if (kind === CALL_SCOPE.DIRECT) {
        sendFrame({
          type: CALL_EVENTS.REJECT,
          call_id: payload.callId,
          conversation_id: payload.conversationId,
          reason: END_REASONS.BUSY,
        })
      }
      return
    }

    const name = payload.from?.name || payload.from?.username || 'Kontak'
    const chat = resolved ?? {
      id: payload.conversationId,
      name: kind === CALL_SCOPE.GROUP ? 'Grup' : name,
      initials: initialsFromName(kind === CALL_SCOPE.GROUP ? 'Grup' : name),
      color: 'green',
      status: kind === CALL_SCOPE.GROUP ? 'group' : 'offline',
    }

    clearTimers()
    commitCall(newCallState({
      id: payload.callId,
      chat,
      media,
      kind,
      direction: 'incoming',
      status: CALL_STATUS.RINGING,
      inviter: payload.from ? { ...payload.from, name } : null,
    }))
    if (kind === CALL_SCOPE.DIRECT) send(CALL_EVENTS.RINGING)
    schedule(() => {
      if (callRef.current?.id === payload.callId && callRef.current.status === CALL_STATUS.RINGING) {
        finishCall(END_REASONS.NO_ANSWER, { signal: null, notice: '' })
      }
    }, RING_TIMEOUT_MS)
  }, [clearTimers, commitCall, commitGroupCalls, finishCall, isBusy, isSelfUser, schedule, send, sendFrame])

  const acceptCall = useCallback(async () => {
    const current = callRef.current
    if (!current || current.direction !== 'incoming' || current.status !== CALL_STATUS.RINGING) return

    if (current.kind === CALL_SCOPE.GROUP) {
      await joinGroup(current)
      return
    }

    clearTimers()
    patchCall({ status: CALL_STATUS.CONNECTING })

    try {
      if (!(await acquireMedia(current.id, current.media, current.kind))) return
    } catch (error) {
      notify(error.message)
      finishCall(END_REASONS.FAILED)
      return
    }

    if (!CALL_SIGNALING_ENABLED) {
      schedule(() => patchCall({ status: CALL_STATUS.ACTIVE, startedAt: Date.now() }), SIMULATED_CONNECT_MS)
      return
    }

    // Callee menyiapkan peer lalu menunggu `call.offer` dari caller.
    createSession()
    send(CALL_EVENTS.ACCEPT)
  }, [acquireMedia, clearTimers, createSession, finishCall, joinGroup, notify, patchCall, schedule, send])

  const rejectCall = useCallback(() => {
    const current = callRef.current
    if (!current || current.direction !== 'incoming' || current.status !== CALL_STATUS.RINGING) return
    send(CALL_EVENTS.REJECT, { reason: END_REASONS.DECLINED })
    if (current.kind === CALL_SCOPE.GROUP) {
      // Menolak panggilan grup tidak berarti apa-apa bagi peserta lain; tutup saja.
      dismissCall()
      return
    }
    finishCall(END_REASONS.DECLINED, { signal: null })
  }, [dismissCall, finishCall, send])

  const endCall = useCallback(() => {
    const current = callRef.current
    if (!current) return
    if (current.status === CALL_STATUS.ENDED) {
      clearTimers()
      commitCall(null)
      return
    }
    const isCancelling = current.direction === 'outgoing' && current.status === CALL_STATUS.RINGING
    finishCall(isCancelling ? END_REASONS.CANCELLED : END_REASONS.HANGUP)
  }, [clearTimers, commitCall, finishCall])

  // Grup: tanpa `to`, backend meneruskan ke semua peserta.
  const broadcastMediaState = useCallback(() => {
    const { muted, cameraOff } = mediaStateRef.current
    send(CALL_EVENTS.MEDIA_STATE, { audio: !muted, video: !cameraOff })
  }, [send])

  const toggleMute = useCallback(() => {
    if (!localStreamRef.current?.getAudioTracks().length) return
    const muted = !mediaStateRef.current.muted
    mediaStateRef.current = { ...mediaStateRef.current, muted }
    setTracksEnabled(localStreamRef.current, 'audio', !muted)
    setIsMuted(muted)
    broadcastMediaState()
  }, [broadcastMediaState])

  const toggleCamera = useCallback(() => {
    if (callRef.current?.media !== 'video') return
    if (!localStreamRef.current?.getVideoTracks().length) return
    const cameraOff = !mediaStateRef.current.cameraOff
    mediaStateRef.current = { ...mediaStateRef.current, cameraOff }
    setTracksEnabled(localStreamRef.current, 'video', !cameraOff)
    setIsCameraOff(cameraOff)
    broadcastMediaState()
  }, [broadcastMediaState])

  const setMinimized = useCallback((minimized) => {
    patchCall({ minimized })
  }, [patchCall])

  // call.group_state: snapshot peserta satu panggilan grup, dikirim ke semua anggota grup.
  const applyGroupState = useCallback((payload) => {
    const key = String(payload.conversationId)
    const media = payload.media === 'video' ? 'video' : 'audio'
    const rawParticipants = Array.isArray(payload.participants) ? payload.participants : []
    const isEnded = payload.ended || rawParticipants.length === 0

    const nextCalls = { ...groupCallsRef.current }
    if (isEnded) {
      delete nextCalls[key]
    } else {
      nextCalls[key] = {
        callId: payload.callId,
        conversationId: payload.conversationId,
        media,
        participants: rawParticipants.map((raw) => toParticipant(raw, media)),
      }
    }
    commitGroupCalls(nextCalls)

    const current = callRef.current
    if (!current || current.kind !== CALL_SCOPE.GROUP || String(current.id) !== String(payload.callId)) return
    if (current.status === CALL_STATUS.ENDED) return

    const isRingingIncoming = current.direction === 'incoming' && current.status === CALL_STATUS.RINGING
    if (isEnded) {
      if (isRingingIncoming) dismissCall()
      else finishCall(END_REASONS.HANGUP, { signal: null })
      return
    }
    if (isRingingIncoming) return

    // Kita tidak lagi tercantum padahal sudah pernah jadi peserta: dikeluarkan dari grup
    // atau masa tenggang socket 15 detik habis. Peer P2P mungkin masih hidup, jadi tutup
    // lokal tanpa call.leave (ruang sudah tidak menganggap kita peserta).
    const isSelfListed = rawParticipants.some((raw) => isSelfUser(toParticipant(raw, media)))
    if (current.inRoom && !isSelfListed) {
      finishCall(END_REASONS.DROPPED, { signal: null })
      return
    }

    const others = rawParticipants
      .map((raw) => ({ raw, participant: toParticipant(raw, media) }))
      .filter(({ participant }) => participant.id && !isSelfUser(participant))
    const otherIds = new Set(others.map(({ participant }) => participant.id))

    // Peserta yang keluar: tutup peer-nya.
    current.participants
      .filter((participant) => !otherIds.has(participant.id))
      .forEach((participant) => closePeer(participant.id))

    // Peserta baru: tampilkan tile dan tunggu offer dari mereka. Status mik/kamera
    // dari snapshot juga dipakai untuk mengejar call.media_state yang terlewat.
    const nextParticipants = others.map(({ raw, participant }) => {
      const existing = current.participants.find((item) => item.id === participant.id)
      return existing
        ? { ...existing, audio: raw.audio ?? existing.audio, video: raw.video ?? existing.video }
        : participant
    })
    const hasHadPeers = current.hasHadPeers || nextParticipants.length > 0

    if (hasHadPeers && nextParticipants.length === 0 && current.status !== CALL_STATUS.RINGING) {
      finishCall(END_REASONS.HANGUP, { notice: 'Semua peserta telah keluar.' })
      return
    }

    patchCall({
      participants: nextParticipants,
      hasHadPeers,
      inRoom: current.inRoom || isSelfListed,
      status: current.status === CALL_STATUS.RINGING && nextParticipants.length
        ? CALL_STATUS.CONNECTING
        : current.status,
    })
    if (current.direction === 'outgoing' && current.status === CALL_STATUS.RINGING && nextParticipants.length) {
      clearTimers()
    }
  }, [clearTimers, closePeer, commitGroupCalls, dismissCall, finishCall, isSelfUser, patchCall])

  const handleGroupSignal = useCallback(async (event, payload, current) => {
    const fromId = payload.from?.id !== undefined ? String(payload.from.id) : null

    switch (event.type) {
      case CALL_EVENTS.JOINED: {
        const others = (payload.participants ?? [])
          .map((raw) => toParticipant(raw, current.media))
          .filter((participant) => participant.id && !isSelfUser(participant))
        if (!others.length) {
          finishCall(END_REASONS.HANGUP, { notice: CALL_ERROR_MESSAGES.call_not_found })
          return
        }
        patchCall({ inRoom: true })
        others.forEach((participant) => ensureParticipant(participant))
        // Backend menganggap peserta baru: audio on, video = media ruang. Koreksi bila beda.
        const { muted, cameraOff } = mediaStateRef.current
        if (muted || cameraOff !== (current.media !== 'video')) broadcastMediaState()
        // Peserta baru yang membuat offer ke semua peserta lama (menghindari glare).
        await Promise.all(others.map((participant) => offerTo(participant.id)))
        return
      }
      case CALL_EVENTS.OFFER: {
        const participantId = ensureParticipant(payload.from)
        if (!participantId) return
        // Di mesh ini tidak ada renegosiasi: offer baru dari peserta yang sama berarti ia
        // bergabung ulang dari perangkat/socket lain. Ganti peer lama dengan yang baru.
        if (sessionsRef.current.has(participantId)) closePeer(participantId)
        updateParticipant(participantId, { connection: 'connecting' })
        const session = createSession(participantId, participantId)
        const sdp = await session.acceptOffer(payload.sdp)
        send(CALL_EVENTS.ANSWER, { to: participantId, sdp })
        return
      }
      case CALL_EVENTS.ANSWER:
        if (fromId) await sessionsRef.current.get(fromId)?.acceptAnswer(payload.sdp)
        return
      case CALL_EVENTS.ICE_CANDIDATE:
        if (fromId) await sessionsRef.current.get(fromId)?.addIceCandidate(payload.candidate)
        return
      case CALL_EVENTS.MEDIA_STATE:
        if (fromId) {
          const existing = current.participants.find((item) => item.id === fromId)
          updateParticipant(fromId, {
            audio: payload.audio ?? existing?.audio,
            video: payload.video ?? existing?.video,
          })
        }
        return
      case CALL_EVENTS.END:
        finishCall(payload.reason === END_REASONS.FAILED ? END_REASONS.DROPPED : END_REASONS.HANGUP, { signal: null })
        return
      default:
        return
    }
  }, [broadcastMediaState, closePeer, createSession, ensureParticipant, finishCall, isSelfUser, offerTo, patchCall, send, updateParticipant])

  const handleSignal = useCallback(async (event) => {
    if (!CALL_SIGNALING_ENABLED) return
    const payload = readCallPayload(event)

    // Snapshot semua panggilan grup aktif milik user, dikirim backend setelah auth.ok.
    if (event.type === CALL_EVENTS.GROUP_CALLS) {
      const next = {}
      for (const item of payload.calls ?? []) {
        const itemPayload = readCallPayload({ data: item })
        const media = itemPayload.media === 'video' ? 'video' : 'audio'
        if (!itemPayload.callId || !itemPayload.participants?.length) continue
        next[String(itemPayload.conversationId)] = {
          callId: itemPayload.callId,
          conversationId: itemPayload.conversationId,
          media,
          participants: itemPayload.participants.map((raw) => toParticipant(raw, media)),
        }
      }
      commitGroupCalls(next)
      return
    }

    if (!payload.callId) return

    if (event.type === CALL_EVENTS.INVITE) {
      receiveInvite(payload)
      return
    }
    if (event.type === CALL_EVENTS.GROUP_STATE) {
      applyGroupState(payload)
      return
    }

    const current = callRef.current
    // Frame untuk call_id lain ditangani perangkat lain milik akun ini.
    if (!current || String(current.id) !== String(payload.callId)) return
    if (current.status === CALL_STATUS.ENDED) return

    // Balasan call.join khusus untuk socket ini; proses sebelum cek "dari diri sendiri".
    if (event.type === CALL_EVENTS.JOINED) {
      if (current.kind !== CALL_SCOPE.GROUP) return
      try {
        await handleGroupSignal(event, payload, current)
      } catch (error) {
        console.error('[call] gagal bergabung ke panggilan grup', error)
        finishCall(END_REASONS.FAILED)
      }
      return
    }

    // Salinan accept/join/reject dari perangkat sendiri yang lain: bukan jawaban peer.
    if (payload.elsewhere || isSelfUser(payload.from)) {
      const isAnsweredElsewhere = [CALL_EVENTS.ACCEPT, CALL_EVENTS.REJECT, CALL_EVENTS.JOIN].includes(event.type)
      if (isAnsweredElsewhere && current.direction === 'incoming' && current.status === CALL_STATUS.RINGING) {
        dismissCall()
        return
      }
      // Panggilan grup yang sedang kita ikuti diambil alih perangkat lain milik akun ini.
      // JANGAN kirim call.leave: backend akan mengeluarkan user (termasuk perangkat baru).
      if (event.type === CALL_EVENTS.JOIN && current.kind === CALL_SCOPE.GROUP) {
        finishCall(END_REASONS.MOVED, { signal: null })
      }
      return
    }

    try {
      if (current.kind === CALL_SCOPE.GROUP) {
        await handleGroupSignal(event, payload, current)
        return
      }

      switch (event.type) {
        case CALL_EVENTS.RINGING:
          patchCall({ remoteRinging: true })
          break
        case CALL_EVENTS.ACCEPT: {
          if (current.direction !== 'outgoing') break
          clearTimers()
          patchCall({ status: CALL_STATUS.CONNECTING })
          const session = createSession()
          const sdp = await session.createOffer()
          send(CALL_EVENTS.OFFER, { sdp })
          break
        }
        case CALL_EVENTS.OFFER: {
          const session = sessionsRef.current.get(DIRECT_PEER) ?? createSession()
          const sdp = await session.acceptOffer(payload.sdp)
          send(CALL_EVENTS.ANSWER, { sdp })
          break
        }
        case CALL_EVENTS.ANSWER:
          await sessionsRef.current.get(DIRECT_PEER)?.acceptAnswer(payload.sdp)
          break
        case CALL_EVENTS.ICE_CANDIDATE:
          await sessionsRef.current.get(DIRECT_PEER)?.addIceCandidate(payload.candidate)
          break
        case CALL_EVENTS.MEDIA_STATE:
          patchCall({
            remoteAudio: payload.audio ?? current.remoteAudio,
            remoteVideo: payload.video ?? current.remoteVideo,
          })
          break
        case CALL_EVENTS.REJECT:
          finishCall(payload.reason === END_REASONS.BUSY ? END_REASONS.BUSY : END_REASONS.DECLINED, { signal: null })
          break
        case CALL_EVENTS.END:
          // `failed` dari backend = peer terputus.
          finishCall(
            payload.reason === END_REASONS.FAILED ? END_REASONS.DROPPED : (payload.reason || END_REASONS.HANGUP),
            { signal: null },
          )
          break
        default:
          break
      }
    } catch (error) {
      console.error('[call] gagal memproses sinyal', event.type, error)
      if (current.kind === CALL_SCOPE.GROUP && payload.from?.id !== undefined) {
        // Satu peserta bermasalah tidak menjatuhkan seluruh panggilan grup.
        const participantId = String(payload.from.id)
        closePeer(participantId)
        updateParticipant(participantId, { connection: 'failed' })
        return
      }
      finishCall(END_REASONS.FAILED)
    }
  }, [applyGroupState, clearTimers, closePeer, commitGroupCalls, createSession, dismissCall, finishCall, handleGroupSignal, isSelfUser, patchCall, receiveInvite, send, updateParticipant])

  // Frame `error` dari backend yang membawa call_id.
  const handleCallError = useCallback((event) => {
    const callId = event.call_id ?? event.data?.call_id
    const code = event.error ?? event.data?.error
    const callType = event.call_type ?? event.data?.call_type
    const activeCallId = event.active_call_id ?? event.data?.active_call_id
    const current = callRef.current
    if (!current || String(current.id) !== String(callId) || current.status === CALL_STATUS.ENDED) return

    // call_id bentrok: buat id baru lalu kirim ulang undangan.
    if (code === 'conflict'
      && callType === CALL_EVENTS.INVITE
      && current.direction === 'outgoing'
      && current.status === CALL_STATUS.RINGING
      && current.conflictRetries < MAX_CONFLICT_RETRIES) {
      const id = createCallId()
      clearTimers()
      patchCall({ id, conflictRetries: current.conflictRetries + 1 })
      send(CALL_EVENTS.INVITE, { media: current.media })
      scheduleRingTimeout(id)
      return
    }

    // Grup sudah punya panggilan aktif (anggota lain memulai lebih dulu): gabung saja.
    if (code === 'call_in_progress' && current.kind === CALL_SCOPE.GROUP && activeCallId) {
      clearTimers()
      patchCall({ id: activeCallId, direction: 'incoming', status: CALL_STATUS.CONNECTING })
      send(CALL_EVENTS.JOIN)
      return
    }

    if (code === 'call_not_found' && current.kind === CALL_SCOPE.GROUP) {
      const nextCalls = { ...groupCallsRef.current }
      delete nextCalls[String(current.conversationId)]
      commitGroupCalls(nextCalls)
    }

    if (code === 'bad_request' || !CALL_ERROR_MESSAGES[code]) {
      console.warn('[call] backend menolak frame', { code, callType, callId })
    }
    finishCall(END_REASONS.FAILED, {
      signal: null,
      notice: CALL_ERROR_MESSAGES[code] ?? CALL_ERROR_MESSAGES.bad_request,
    })
  }, [clearTimers, commitGroupCalls, finishCall, patchCall, scheduleRingTimeout, send])

  // Dipanggil setiap auth.ok pada socket (baru). Backend mengikat panggilan ke socket;
  // tanpa frame dari socket baru dalam 15 detik, backend menganggap kita terputus.
  const handleSocketAuthenticated = useCallback(() => {
    if (!CALL_SIGNALING_ENABLED) return
    flushPendingSignals()
    const current = callRef.current
    if (!current || current.status === CALL_STATUS.ENDED) return
    if (current.direction === 'incoming' && current.status === CALL_STATUS.RINGING) return
    broadcastMediaState()
  }, [broadcastMediaState, flushPendingSignals])

  // Hanya untuk mencoba UI panggilan masuk saat backend sinyal belum ada.
  const simulateIncomingCall = useCallback((chat, media = 'audio') => {
    if (CALL_SIGNALING_ENABLED || !chat || isBusy()) return
    const kind = isGroupChat(chat) ? CALL_SCOPE.GROUP : CALL_SCOPE.DIRECT
    const inviter = kind === CALL_SCOPE.GROUP
      ? simulatedParticipants(chat, media, depsRef.current.getCurrentUsername?.())[0]
      : null
    clearTimers()
    commitCall(newCallState({
      id: createCallId(),
      chat,
      media,
      kind,
      direction: 'incoming',
      status: CALL_STATUS.RINGING,
      inviter,
    }))
  }, [clearTimers, commitCall, isBusy])

  // Akhiri panggilan bila Dashboard di-unmount (logout) atau tab ditutup.
  const finishCallRef = useRef(finishCall)
  useEffect(() => {
    finishCallRef.current = finishCall
  })
  useEffect(() => {
    const handlePageHide = () => finishCallRef.current(END_REASONS.HANGUP)
    window.addEventListener('pagehide', handlePageHide)
    return () => {
      window.removeEventListener('pagehide', handlePageHide)
      finishCallRef.current(END_REASONS.HANGUP)
    }
  }, [])

  return {
    call,
    localStream,
    remoteStream: remoteStreams[DIRECT_PEER] ?? null,
    remoteStreams,
    groupCalls,
    isMuted,
    isCameraOff,
    isSimulated: !CALL_SIGNALING_ENABLED,
    startCall,
    joinGroupCall,
    acceptCall,
    rejectCall,
    endCall,
    toggleMute,
    toggleCamera,
    setMinimized,
    handleSignal,
    handleCallError,
    handleSocketAuthenticated,
    simulateIncomingCall,
  }
}

function simulatedJoinDelay(current) {
  // Pemanggil keluar menunggu "dijawab"; yang bergabung langsung tersambung.
  return current?.direction === 'outgoing' ? SIMULATED_ANSWER_MS : SIMULATED_CONNECT_MS
}
