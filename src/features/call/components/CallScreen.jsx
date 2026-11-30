import { useEffect, useRef, useState } from 'react'
import {
  FiChevronDown,
  FiLock,
  FiMaximize2,
  FiMic,
  FiMicOff,
  FiPhone,
  FiPhoneOff,
  FiUsers,
  FiVideo,
  FiVideoOff,
} from 'react-icons/fi'
import { CALL_SCOPE, CALL_STATUS, END_REASONS } from '../services/callSignaling'
import './CallScreen.css'

const END_LABELS = {
  [END_REASONS.HANGUP]: 'Panggilan berakhir',
  [END_REASONS.DECLINED]: 'Panggilan ditolak',
  [END_REASONS.BUSY]: 'Sedang sibuk',
  [END_REASONS.NO_ANSWER]: 'Tidak dijawab',
  [END_REASONS.FAILED]: 'Panggilan gagal',
  [END_REASONS.CANCELLED]: 'Panggilan dibatalkan',
  [END_REASONS.DROPPED]: 'Panggilan terputus',
  [END_REASONS.MOVED]: 'Dilanjutkan di perangkat lain',
}

const TILE_CONNECTION_LABELS = {
  connecting: 'Menyambungkan…',
  reconnecting: 'Menyambungkan ulang…',
  failed: 'Tidak tersambung',
}

function formatDuration(totalSeconds) {
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const pad = (value) => String(value).padStart(2, '0')
  return hours ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`
}

function useElapsed(startedAt, isRunning) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!startedAt || !isRunning) return undefined
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [startedAt, isRunning])

  if (!startedAt) return null
  return formatDuration(Math.max(0, Math.floor((now - startedAt) / 1000)))
}

function getStatusLabel(call, elapsed) {
  const isGroup = call.kind === CALL_SCOPE.GROUP
  switch (call.status) {
    case CALL_STATUS.RINGING:
      if (call.direction === 'incoming') {
        if (isGroup) {
          const who = call.inviter?.name ?? 'Anggota grup'
          return `${who} mengajak panggilan ${call.media === 'video' ? 'video' : 'suara'} grup`
        }
        return call.media === 'video' ? 'Panggilan video masuk' : 'Panggilan suara masuk'
      }
      if (isGroup) return 'Memanggil anggota grup…'
      return call.remoteRinging ? 'Berdering…' : 'Memanggil…'
    case CALL_STATUS.CONNECTING:
      return 'Menyambungkan…'
    case CALL_STATUS.RECONNECTING:
      return 'Menyambungkan ulang…'
    case CALL_STATUS.ACTIVE:
      return elapsed ?? '00:00'
    case CALL_STATUS.ENDED: {
      const label = END_LABELS[call.endReason] ?? END_LABELS[END_REASONS.HANGUP]
      return elapsed ? `${label} · ${elapsed}` : label
    }
    default:
      return ''
  }
}

function hasLiveTrack(stream, kind) {
  const tracks = kind === 'audio' ? stream?.getAudioTracks() : stream?.getVideoTracks()
  return Boolean(tracks?.some((track) => track.readyState === 'live'))
}

function gridColumns(total) {
  if (total <= 1) return 1
  if (total <= 4) return 2
  if (total <= 6) return 3
  return 4
}

function MediaVideo({ stream, className, mirrored = false }) {
  const ref = useRef(null)

  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream ?? null
  }, [stream])

  // Audio selalu diputar lewat <audio> terpisah, jadi video selalu muted.
  return (
    <video
      ref={ref}
      className={`${className}${mirrored ? ' is-mirrored' : ''}`}
      autoPlay
      playsInline
      muted
    />
  )
}

function RemoteAudio({ stream }) {
  const ref = useRef(null)

  useEffect(() => {
    if (!ref.current) return
    ref.current.srcObject = stream ?? null
    if (stream) ref.current.play?.().catch(() => {})
  }, [stream])

  return <audio ref={ref} autoPlay hidden />
}

function CallAvatar({ chat, size = 'large', pulsing = false }) {
  return (
    <span className={`call-avatar-wrap call-avatar-${size}${pulsing ? ' is-pulsing' : ''}`}>
      <span className={`call-avatar avatar-${chat.color ?? 'green'}`}>{chat.initials ?? '?'}</span>
    </span>
  )
}

function ControlButton({ label, onClick, variant = 'neutral', active = false, disabled = false, children }) {
  return (
    <span className="call-control">
      <button
        type="button"
        className={`call-control-button is-${variant}${active ? ' is-active' : ''}`}
        aria-label={label}
        aria-pressed={variant === 'neutral' ? active : undefined}
        disabled={disabled}
        onClick={onClick}
      >
        {children}
      </button>
      <span className="call-control-label" aria-hidden="true">{label}</span>
    </span>
  )
}

function GroupTile({ name, initials, color, stream, showVideo, mirrored, audio, connection }) {
  const connectionLabel = TILE_CONNECTION_LABELS[connection]
  return (
    <div className={`call-tile${connection === 'failed' ? ' is-failed' : ''}`}>
      {showVideo
        ? <MediaVideo className="call-tile-video" stream={stream} mirrored={mirrored} />
        : <CallAvatar chat={{ initials, color }} size="tile" />}
      <span className="call-tile-name">
        {!audio && <FiMicOff aria-label="Mikrofon dibisukan" />}
        {name}
      </span>
      {connectionLabel && <span className="call-tile-state">{connectionLabel}</span>}
    </div>
  )
}

function CallScreen({
  call,
  localStream,
  remoteStream,
  remoteStreams = {},
  isMuted,
  isCameraOff,
  isSimulated,
  selfInitials,
  onAccept,
  onReject,
  onEnd,
  onToggleMute,
  onToggleCamera,
  onMinimizeChange,
}) {
  const dialogRef = useRef(null)
  const isRunning = call?.status === CALL_STATUS.ACTIVE || call?.status === CALL_STATUS.RECONNECTING
  const elapsed = useElapsed(call?.startedAt, isRunning)
  const isMinimized = Boolean(call?.minimized)

  useEffect(() => {
    if (call && !isMinimized) dialogRef.current?.focus()
  }, [call?.id, isMinimized]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!call) return null

  const { chat, media, status, direction } = call
  const isGroup = call.kind === CALL_SCOPE.GROUP
  const isVideo = media === 'video'
  const isIncomingRinging = direction === 'incoming' && status === CALL_STATUS.RINGING
  const isEnded = status === CALL_STATUS.ENDED
  const isPreAnswer = status === CALL_STATUS.RINGING || status === CALL_STATUS.CONNECTING
  const statusLabel = getStatusLabel(call, elapsed)
  const participantCount = call.participants.length + 1
  const showLocalVideo = isVideo && hasLiveTrack(localStream, 'video') && !isCameraOff
  const showGrid = isGroup && !isIncomingRinging && !isEnded && call.participants.length > 0
  const showRemoteVideo = !isGroup && isVideo && isRunning && call.remoteVideo && hasLiveTrack(remoteStream, 'video')
  // Sebelum tersambung, kamera sendiri tampil penuh sebagai latar (seperti aplikasi panggilan umumnya).
  const localAsBackdrop = showLocalVideo && (isPreAnswer || isEnded) && !isIncomingRinging && !showGrid
  const canToggleMic = hasLiveTrack(localStream, 'audio') && !isEnded && !isIncomingRinging
  const canToggleCamera = isVideo && hasLiveTrack(localStream, 'video') && !isEnded && !isIncomingRinging
  const miniLabel = isGroup && isRunning ? `${statusLabel} · ${participantCount} peserta` : statusLabel
  const columns = gridColumns(participantCount)

  const handleKeyDown = (event) => {
    if (event.key === 'Escape' && !isIncomingRinging && !isEnded) {
      event.stopPropagation()
      onMinimizeChange(true)
    }
  }

  return (
    <>
      {Object.entries(remoteStreams).map(([key, stream]) => (
        <RemoteAudio key={key} stream={stream} />
      ))}

      {isMinimized ? (
        <div className={`call-mini is-${status}`} role="status" aria-live="polite">
          <button
            type="button"
            className="call-mini-body"
            onClick={() => onMinimizeChange(false)}
            aria-label={`Buka panggilan dengan ${chat.name}`}
          >
            <CallAvatar chat={chat} size="small" />
            <span className="call-mini-copy">
              <strong>{chat.name}</strong>
              <span>
                {isVideo ? <FiVideo aria-hidden="true" /> : <FiPhone aria-hidden="true" />}
                {miniLabel}
              </span>
            </span>
            <FiMaximize2 className="call-mini-expand" aria-hidden="true" />
          </button>
          {!isEnded && (
            <button type="button" className="call-mini-end" aria-label="Akhiri panggilan" onClick={onEnd}>
              <FiPhoneOff aria-hidden="true" />
            </button>
          )}
        </div>
      ) : (
        <div className="call-overlay">
          <section
            ref={dialogRef}
            className={`call-screen call-${media} call-${call.kind} is-${status}${showRemoteVideo || localAsBackdrop ? ' has-video-stage' : ''}`}
            role="dialog"
            aria-modal="true"
            aria-label={`${isVideo ? 'Panggilan video' : 'Panggilan suara'}${isGroup ? ' grup' : ''} dengan ${chat.name}`}
            tabIndex={-1}
            onKeyDown={handleKeyDown}
          >
            {isVideo && !showGrid && (
              <div className="call-stage" aria-hidden="true">
                {showRemoteVideo && <MediaVideo className="call-stage-video" stream={remoteStream} />}
                {!showRemoteVideo && localAsBackdrop && (
                  <MediaVideo className="call-stage-video is-backdrop" stream={localStream} mirrored />
                )}
              </div>
            )}

            <header className="call-topbar">
              <span className="call-badge">
                <FiLock aria-hidden="true" />
                {isSimulated ? 'Mode simulasi' : 'Terenkripsi end-to-end'}
              </span>
              {!isIncomingRinging && !isEnded && (
                <button
                  type="button"
                  className="call-topbar-button"
                  aria-label="Perkecil panggilan"
                  onClick={() => onMinimizeChange(true)}
                >
                  <FiChevronDown aria-hidden="true" />
                </button>
              )}
            </header>

            {showGrid ? (
              <div className="call-group-body">
                <div className="call-group-caption">
                  <strong>{chat.name}</strong>
                  <span aria-live="polite">
                    {statusLabel}
                    <span className="call-group-count">
                      <FiUsers aria-hidden="true" /> {participantCount} peserta
                    </span>
                  </span>
                </div>
                <div
                  className="call-grid"
                  style={{
                    '--call-grid-cols': columns,
                    '--call-grid-cols-mobile': participantCount <= 2 ? 1 : 2,
                  }}
                >
                  <GroupTile
                    name="Anda"
                    initials={selfInitials || 'A'}
                    color="profile"
                    stream={localStream}
                    showVideo={showLocalVideo}
                    mirrored
                    audio={!isMuted}
                    connection="connected"
                  />
                  {call.participants.map((participant) => {
                    const stream = remoteStreams[participant.id]
                    return (
                      <GroupTile
                        key={participant.id}
                        name={participant.name}
                        initials={participant.initials}
                        color={participant.color}
                        stream={stream}
                        showVideo={isVideo && participant.video && hasLiveTrack(stream, 'video')}
                        audio={participant.audio}
                        connection={participant.connection}
                      />
                    )
                  })}
                </div>
              </div>
            ) : showRemoteVideo ? (
              <div className="call-caption">
                <strong>{chat.name}</strong>
                <span aria-live="polite">{statusLabel}</span>
              </div>
            ) : (
              <div className="call-identity">
                <CallAvatar chat={chat} pulsing={status === CALL_STATUS.RINGING} />
                <h2>{chat.name}</h2>
                <p aria-live="polite">{statusLabel}</p>
                {!isGroup && isVideo && isRunning && !call.remoteVideo && (
                  <span className="call-hint"><FiVideoOff aria-hidden="true" /> Kamera {chat.name} mati</span>
                )}
                {!isGroup && isRunning && !call.remoteAudio && (
                  <span className="call-hint"><FiMicOff aria-hidden="true" /> {chat.name} membisukan mikrofon</span>
                )}
              </div>
            )}

            {isVideo && !isGroup && !localAsBackdrop && !isIncomingRinging && !isEnded && (
              <div className={`call-self-view${showLocalVideo ? '' : ' is-off'}`}>
                {showLocalVideo
                  ? <MediaVideo className="call-self-video" stream={localStream} mirrored />
                  : (
                    <span className="call-self-off">
                      <FiVideoOff aria-hidden="true" />
                      Kamera mati
                    </span>
                  )}
                {isMuted && <span className="call-self-muted" aria-label="Mikrofon dibisukan"><FiMicOff aria-hidden="true" /></span>}
              </div>
            )}

            <footer className="call-controls">
              {isIncomingRinging ? (
                <>
                  <ControlButton label="Tolak" variant="danger" onClick={onReject}>
                    <FiPhoneOff aria-hidden="true" />
                  </ControlButton>
                  <ControlButton label={isGroup ? 'Gabung' : 'Terima'} variant="accept" onClick={onAccept}>
                    {isVideo ? <FiVideo aria-hidden="true" /> : <FiPhone aria-hidden="true" />}
                  </ControlButton>
                </>
              ) : (
                <>
                  <ControlButton
                    label={isMuted ? 'Nyalakan mik' : 'Bisukan'}
                    active={isMuted}
                    disabled={!canToggleMic}
                    onClick={onToggleMute}
                  >
                    {isMuted ? <FiMicOff aria-hidden="true" /> : <FiMic aria-hidden="true" />}
                  </ControlButton>
                  {isVideo && (
                    <ControlButton
                      label={isCameraOff ? 'Nyalakan kamera' : 'Matikan kamera'}
                      active={isCameraOff}
                      disabled={!canToggleCamera}
                      onClick={onToggleCamera}
                    >
                      {isCameraOff ? <FiVideoOff aria-hidden="true" /> : <FiVideo aria-hidden="true" />}
                    </ControlButton>
                  )}
                  <ControlButton
                    label={isEnded ? 'Tutup' : isGroup ? 'Keluar' : 'Akhiri'}
                    variant="danger"
                    onClick={onEnd}
                  >
                    <FiPhoneOff aria-hidden="true" />
                  </ControlButton>
                </>
              )}
            </footer>
          </section>
        </div>
      )}
    </>
  )
}

export default CallScreen
