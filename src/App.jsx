import { useCallback, useEffect, useState } from 'react'
import AuthLayout from './features/auth/components/AuthLayout'
import { LinkDevicePage } from './features/auth'
import {
  checkLogin,
  logoutUser,
  revokeCurrentSessionQuietly,
} from './features/auth/services/authService'
import { getAuthToken } from './features/auth/services/authTokenService'
import { prepareLocalSession, wipeLocalSession } from './features/auth/services/localSessionService'
import {
  SESSION_ENDED_EVENT,
  SESSION_END_REASONS,
  sessionEndMessage,
} from './features/auth/services/sessionEvents'
import { Dashboard } from './features/chat'

function App() {
  const [authStatus, setAuthStatus] = useState('checking')
  const [sessionCheckError, setSessionCheckError] = useState('')
  const [sessionCheckAttempt, setSessionCheckAttempt] = useState(0)
  const [authNotice, setAuthNotice] = useState('')
  const [welcomeNotice, setWelcomeNotice] = useState('')

  useEffect(() => {
    // Logout, sesi dicabut dari HP, kunci berubah, kunci lokal hilang, atau
    // refresh gagal: hapus semua data lokal lalu kembali ke QR (§5.5).
    async function handleSessionEnded(event) {
      const reason = event.detail?.reason ?? SESSION_END_REASONS.EXPIRED
      setAuthNotice(sessionEndMessage(reason))
      setWelcomeNotice('')
      setAuthStatus('unauthenticated')
      await wipeLocalSession()
    }

    window.addEventListener(SESSION_ENDED_EVENT, handleSessionEnded)
    return () => window.removeEventListener(SESSION_ENDED_EVENT, handleSessionEnded)
  }, [])

  useEffect(() => {
    let isCurrent = true

    async function verify() {
      const prepared = await prepareLocalSession({ revokeLegacySession: revokeCurrentSessionQuietly })
      if (!isCurrent) return
      if (prepared.notice) setAuthNotice(prepared.notice)
      if (!prepared.hasSession) {
        setAuthStatus('unauthenticated')
        return
      }

      const isValid = await checkLogin(getAuthToken())
      if (!isCurrent) return
      if (!isValid) {
        await wipeLocalSession()
        if (!isCurrent) return
        setAuthNotice(sessionEndMessage(SESSION_END_REASONS.EXPIRED))
      }
      setAuthStatus(isValid ? 'authenticated' : 'unauthenticated')
    }

    verify().catch((error) => {
      if (!isCurrent) return
      setSessionCheckError(
        error instanceof Error && error.message
          ? error.message
          : 'Sesi tidak dapat diverifikasi. Silakan coba lagi.',
      )
      setAuthStatus('check-error')
    })

    return () => {
      isCurrent = false
    }
  }, [sessionCheckAttempt])

  const handleLinked = useCallback((result) => {
    setAuthNotice('')
    setWelcomeNotice(result?.username ? `Masuk sebagai @${result.username}.` : '')
    setAuthStatus('authenticated')
  }, [])

  async function handleLogout() {
    let notice = sessionEndMessage(SESSION_END_REASONS.LOGOUT)
    try {
      await logoutUser()
    } catch (error) {
      notice = error instanceof Error && error.message ? error.message : notice
    }
    setAuthNotice(notice)
    setWelcomeNotice('')
    setAuthStatus('unauthenticated')
  }

  if (authStatus === 'checking') {
    return (
      <AuthLayout
        kicker="MEMERIKSA SESI"
        title="Sebentar ya."
        description="Kami sedang memverifikasi sesi akun kamu."
      >
        <div className="session-loading" role="status" aria-live="polite">
          <span className="session-loading-spinner" aria-hidden="true" />
          <span>Memeriksa sesi...</span>
        </div>
      </AuthLayout>
    )
  }

  if (authStatus === 'check-error') {
    return (
      <AuthLayout
        kicker="KONEKSI BERMASALAH"
        title="Sesi belum dapat diperiksa."
        description={sessionCheckError}
      >
        <button
          className="login-submit"
          type="button"
          onClick={() => {
            setSessionCheckError('')
            setAuthStatus('checking')
            setSessionCheckAttempt((attempt) => attempt + 1)
          }}
        >
          Coba lagi
        </button>
        <p className="auth-switch">
          <button
            type="button"
            onClick={async () => {
              await logoutUser().catch(() => {})
              setSessionCheckError('')
              setAuthNotice('')
              setAuthStatus('unauthenticated')
            }}
          >
            Keluar dan tautkan ulang
          </button>
        </p>
      </AuthLayout>
    )
  }

  if (authStatus !== 'authenticated') {
    return <LinkDevicePage onLinked={handleLinked} notice={authNotice} />
  }

  return <Dashboard onLogout={handleLogout} welcomeNotice={welcomeNotice} />
}

export default App
