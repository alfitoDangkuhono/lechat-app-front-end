import { useCallback, useEffect, useRef, useState } from 'react'
import axios from 'axios'
import QRCode from 'qrcode'
import {
  completeDeviceLink,
  createDeviceLink,
  DeviceLinkError,
  deviceLinkErrorMessage,
  disposeDeviceLinkAttempt,
  getDeviceLinkStatus,
} from '../services/deviceLinkService'

// Setelah sekian QR berturut-turut kedaluwarsa tanpa dipindai, berhenti
// membuat QR baru (hemat kuota rate limit & baterai, kontrak §5.2).
const MAX_UNSCANNED_EXPIRIES = 5
const LONG_POLL_SECONDS = 25
const FALLBACK_POLL_INTERVAL_MS = 2000

const INITIAL_STATE = {
  phase: 'creating',
  qrDataUrl: null,
  expiresAt: null,
  ttlMs: null,
  error: '',
  notice: '',
}

function abortError() {
  return new DOMException('Dibatalkan', 'AbortError')
}

function isAbort(error, signal) {
  return signal.aborted || axios.isCancel(error) || error?.name === 'AbortError'
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError())
      return
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort() {
      window.clearTimeout(timer)
      reject(abortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function waitUntilVisible(signal) {
  if (!document.hidden) return Promise.resolve()
  return new Promise((resolve, reject) => {
    function cleanup() {
      document.removeEventListener('visibilitychange', onChange)
      signal.removeEventListener('abort', onAbort)
    }
    function onChange() {
      if (document.hidden) return
      cleanup()
      resolve()
    }
    function onAbort() {
      cleanup()
      reject(abortError())
    }
    document.addEventListener('visibilitychange', onChange)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Satu request status. Bila `pauseWhenHidden`, request dibatalkan saat tab
 * disembunyikan dan fungsi mengembalikan `null`.
 */
async function pollStatusOnce(attempt, { signal, waitSeconds, pauseWhenHidden }) {
  const controller = new AbortController()
  const forwardAbort = () => controller.abort()
  signal.addEventListener('abort', forwardAbort, { once: true })
  let hiddenWhilePolling = false
  const onVisibility = () => {
    if (pauseWhenHidden && document.hidden) {
      hiddenWhilePolling = true
      controller.abort()
    }
  }
  document.addEventListener('visibilitychange', onVisibility)
  try {
    return await getDeviceLinkStatus(attempt, { waitSeconds, signal: controller.signal })
  } catch (error) {
    if (hiddenWhilePolling && !signal.aborted) return null
    throw error
  } finally {
    signal.removeEventListener('abort', forwardAbort)
    document.removeEventListener('visibilitychange', onVisibility)
  }
}

/** Pantau satu link sampai tertaut, ditolak, atau kedaluwarsa. */
async function watchLink(attempt, { signal, update }) {
  let status = 'pending'
  let scanned = false

  while (!signal.aborted) {
    const remainingMs = attempt.expiresAt - Date.now()
    if (remainingMs <= 0) return { type: 'expired', scanned }

    // Polling dihentikan saat tab tersembunyi, tapi hanya selama belum dipindai:
    // setelah dipindai pengguna sedang mengonfirmasi di HP dan bundle cepat kedaluwarsa.
    if (status === 'pending' && document.hidden) {
      await waitUntilVisible(signal)
      continue
    }

    const startedAt = Date.now()
    let next
    try {
      next = await pollStatusOnce(attempt, {
        signal,
        waitSeconds: Math.max(1, Math.min(LONG_POLL_SECONDS, Math.ceil(remainingMs / 1000))),
        pauseWhenHidden: status === 'pending',
      })
    } catch (error) {
      if (isAbort(error, signal)) throw error
      // Gangguan jaringan / 429: coba lagi sampai link kedaluwarsa.
      const retryMs = error?.response?.status === 429 ? 3000 : FALLBACK_POLL_INTERVAL_MS
      await delay(retryMs, signal)
      continue
    }
    if (next === null) continue

    if (next === 'scanned') {
      scanned = true
      if (status !== 'scanned') update({ phase: 'scanned' })
    } else if (next === 'approved') {
      scanned = true
      update({ phase: 'importing' })
      const result = await completeDeviceLink(attempt)
      if (result.status === 'linked') return { type: 'linked', result }
      if (result.status === 'expired') return { type: 'expired', scanned }
      // `not_approved`: lanjut polling.
    } else if (next === 'rejected') {
      return { type: 'rejected' }
    } else if (next === 'expired') {
      return { type: 'expired', scanned }
    } else if (next === 'consumed') {
      throw new DeviceLinkError('consumed', 'Kode QR ini sudah dipakai. Muat ulang kode QR lalu pindai lagi.')
    }

    // Server tanpa dukungan long-poll menjawab seketika: jaga interval 2 detik.
    const unchanged = next === status
    status = next
    if (unchanged && Date.now() - startedAt < 1000) {
      await delay(FALLBACK_POLL_INTERVAL_MS, signal)
    }
  }
  throw abortError()
}

async function runLinkLoop({ signal, update, onLinked }) {
  let unscannedExpiries = 0
  let carriedError = ''

  while (!signal.aborted) {
    await waitUntilVisible(signal)
    update({ phase: 'creating', qrDataUrl: null, expiresAt: null })

    let attempt
    try {
      attempt = await createDeviceLink({ signal })
      const qrDataUrl = await QRCode.toDataURL(attempt.qrPayload, {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 272,
        color: { dark: '#1f2a21', light: '#ffffff' },
      })
      if (signal.aborted) throw abortError()
      update({
        phase: 'pending',
        qrDataUrl,
        expiresAt: attempt.expiresAt,
        ttlMs: attempt.ttlMs,
        error: carriedError,
      })
    } catch (error) {
      disposeDeviceLinkAttempt(attempt)
      if (isAbort(error, signal)) return
      update({ phase: 'error', qrDataUrl: null, error: deviceLinkErrorMessage(error) })
      return
    }

    try {
      const outcome = await watchLink(attempt, { signal, update })
      if (outcome.type === 'linked') {
        onLinked(outcome.result)
        return
      }
      if (outcome.type === 'rejected') {
        update({ phase: 'rejected', qrDataUrl: null, error: '' })
        return
      }
      unscannedExpiries = outcome.scanned ? 0 : unscannedExpiries + 1
      carriedError = ''
      if (unscannedExpiries >= MAX_UNSCANNED_EXPIRIES) {
        update({ phase: 'stopped', qrDataUrl: null, error: '' })
        return
      }
    } catch (error) {
      if (isAbort(error, signal)) return
      // Gagal setelah dipindai (§3.3): data lokal sudah dihapus; tampilkan
      // pesan dan langsung sediakan QR baru.
      unscannedExpiries = 0
      carriedError = deviceLinkErrorMessage(error)
    } finally {
      disposeDeviceLinkAttempt(attempt)
    }
  }
}

/**
 * State machine layar QR (kontrak §5.2/§5.3):
 * creating → pending → scanned → importing → (onLinked)
 * dengan cabang rejected / stopped (terlalu sering kedaluwarsa) / error.
 */
export default function useDeviceLinkFlow({ onLinked }) {
  const [state, setState] = useState(INITIAL_STATE)
  const [runId, setRunId] = useState(0)
  const onLinkedRef = useRef(onLinked)

  useEffect(() => {
    onLinkedRef.current = onLinked
  }, [onLinked])

  useEffect(() => {
    const controller = new AbortController()
    const update = (patch) => {
      if (!controller.signal.aborted) setState((current) => ({ ...current, ...patch }))
    }
    runLinkLoop({
      signal: controller.signal,
      update,
      onLinked: (result) => onLinkedRef.current?.(result),
    }).catch((error) => {
      if (!controller.signal.aborted) {
        update({ phase: 'error', qrDataUrl: null, error: deviceLinkErrorMessage(error) })
      }
    })
    return () => controller.abort()
  }, [runId])

  const restart = useCallback(() => {
    setState(INITIAL_STATE)
    setRunId((current) => current + 1)
  }, [])

  return { ...state, restart }
}
