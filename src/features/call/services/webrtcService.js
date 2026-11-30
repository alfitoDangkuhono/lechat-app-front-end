const DEFAULT_ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }]

// VITE_ICE_SERVERS berisi JSON array RTCIceServer, mis.
// [{"urls":"turn:turn.example.com:3478","username":"u","credential":"p"}]
export function getIceServers() {
  const configured = import.meta.env.VITE_ICE_SERVERS
  if (!configured) return DEFAULT_ICE_SERVERS
  try {
    const parsed = JSON.parse(configured)
    return Array.isArray(parsed) && parsed.length ? parsed : DEFAULT_ICE_SERVERS
  } catch {
    return DEFAULT_ICE_SERVERS
  }
}

export function isWebRtcSupported() {
  return typeof window !== 'undefined'
    && typeof window.RTCPeerConnection === 'function'
    && Boolean(navigator.mediaDevices?.getUserMedia)
}

// quality 'group': resolusi lebih rendah karena mesh mengirim stream ke tiap peserta.
export async function getLocalMedia(media, { quality = 'hd' } = {}) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Browser ini tidak mendukung akses kamera atau mikrofon.')
  }

  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: media === 'video'
        ? quality === 'group'
          ? { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24, max: 24 }, facingMode: 'user' }
          : { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }
        : false,
    })
  } catch (error) {
    if (error?.name === 'NotAllowedError') {
      throw new Error('Izin kamera atau mikrofon ditolak. Aktifkan dari pengaturan browser.', { cause: error })
    }
    if (error?.name === 'NotFoundError') {
      throw new Error(media === 'video'
        ? 'Kamera atau mikrofon tidak ditemukan.'
        : 'Mikrofon tidak ditemukan.', { cause: error })
    }
    throw new Error('Kamera atau mikrofon tidak dapat diakses.', { cause: error })
  }
}

export function stopStream(stream) {
  stream?.getTracks().forEach((track) => track.stop())
}

export function setTracksEnabled(stream, kind, enabled) {
  const tracks = kind === 'audio' ? stream?.getAudioTracks() : stream?.getVideoTracks()
  tracks?.forEach((track) => {
    track.enabled = enabled
  })
}

/**
 * Membungkus satu RTCPeerConnection untuk panggilan 1:1.
 * Sinyal (SDP/ICE) tidak dikirim di sini; service memanggil `onIceCandidate`
 * dan pemanggil (useCall) yang meneruskannya ke WebSocket.
 */
export function createPeerSession({ onIceCandidate, onRemoteStream, onConnectionStateChange }) {
  const peer = new RTCPeerConnection({ iceServers: getIceServers() })
  const remoteStream = new MediaStream()
  const pendingCandidates = []
  let closed = false

  peer.onicecandidate = (event) => {
    if (event.candidate) onIceCandidate?.(event.candidate.toJSON())
  }

  peer.ontrack = (event) => {
    const source = event.streams[0]
    const tracks = source ? source.getTracks() : [event.track]
    tracks.forEach((track) => {
      if (!remoteStream.getTracks().includes(track)) remoteStream.addTrack(track)
    })
    onRemoteStream?.(remoteStream)
  }

  peer.onconnectionstatechange = () => {
    onConnectionStateChange?.(peer.connectionState)
  }

  async function flushPendingCandidates() {
    while (pendingCandidates.length) {
      await peer.addIceCandidate(pendingCandidates.shift())
    }
  }

  return {
    peer,
    attachLocalStream(stream) {
      stream?.getTracks().forEach((track) => peer.addTrack(track, stream))
    },
    async createOffer() {
      const offer = await peer.createOffer()
      await peer.setLocalDescription(offer)
      return peer.localDescription.toJSON()
    },
    async acceptOffer(sdp) {
      await peer.setRemoteDescription(sdp)
      await flushPendingCandidates()
      const answer = await peer.createAnswer()
      await peer.setLocalDescription(answer)
      return peer.localDescription.toJSON()
    },
    async acceptAnswer(sdp) {
      await peer.setRemoteDescription(sdp)
      await flushPendingCandidates()
    },
    async addIceCandidate(candidate) {
      if (!candidate || closed) return
      // Kandidat bisa datang sebelum remote description terpasang; tahan dulu.
      if (!peer.remoteDescription) {
        pendingCandidates.push(candidate)
        return
      }
      await peer.addIceCandidate(candidate)
    },
    close() {
      if (closed) return
      closed = true
      peer.onicecandidate = null
      peer.ontrack = null
      peer.onconnectionstatechange = null
      peer.getSenders().forEach((sender) => sender.track?.stop())
      peer.close()
      remoteStream.getTracks().forEach((track) => remoteStream.removeTrack(track))
    },
  }
}
