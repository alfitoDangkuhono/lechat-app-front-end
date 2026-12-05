import { useEffect, useState } from 'react'
import AuthLayout from './AuthLayout'
import useDeviceLinkFlow from '../hooks/useDeviceLinkFlow'

const MOBILE_APP_URL = import.meta.env.VITE_MOBILE_APP_URL || ''

function useRemainingFraction(expiresAt, ttlMs) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!expiresAt) return undefined
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [expiresAt])

  if (!expiresAt || !ttlMs) return 1
  return Math.max(0, Math.min(1, (expiresAt - now) / ttlMs))
}

function QrPanel({ phase, qrDataUrl, expiresAt, ttlMs }) {
  const remaining = useRemainingFraction(phase === 'pending' ? expiresAt : null, ttlMs)
  const showQr = qrDataUrl && (phase === 'pending' || phase === 'scanned')

  return (
    <div className={`link-qr-panel is-${phase}`}>
      <div className="link-qr-frame">
        {showQr ? (
          <img
            className="link-qr-image"
            src={qrDataUrl}
            alt="Kode QR untuk menautkan Lechat Web. Pindai dari aplikasi Lechat di HP kamu."
            width="272"
            height="272"
          />
        ) : (
          <div className="link-qr-placeholder" aria-hidden="true" />
        )}

        {(phase === 'creating' || phase === 'importing') && (
          <div className="link-qr-overlay" role="status" aria-live="polite">
            <span className="session-loading-spinner" aria-hidden="true" />
            <span>{phase === 'importing' ? 'Menyiapkan pesan terenkripsi…' : 'Membuat kode QR…'}</span>
          </div>
        )}

        {phase === 'scanned' && (
          <div className="link-qr-overlay" role="status" aria-live="polite">
            <span className="link-qr-phone" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <rect x="7" y="2.5" width="10" height="19" rx="2.2" />
                <path d="M11 18.5h2" />
              </svg>
            </span>
            <span>Lanjutkan di HP kamu…</span>
          </div>
        )}
      </div>

      {phase === 'pending' && (
        <div
          className="link-qr-timer"
          role="progressbar"
          aria-label="Sisa waktu kode QR"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(remaining * 100)}
        >
          <span style={{ transform: `scaleX(${remaining})` }} />
        </div>
      )}
    </div>
  )
}

function LinkDevicePage({ onLinked, notice }) {
  const flow = useDeviceLinkFlow({ onLinked })
  const isTerminal = ['rejected', 'stopped', 'error'].includes(flow.phase)

  return (
    <AuthLayout
      kicker="LECHAT WEB"
      title="Pakai Lechat di browser"
      description="Masuk dengan memindai kode QR dari aplikasi Lechat di HP kamu."
    >
      <div className="link-device">
        {notice && <p className="link-notice" role="status">{notice}</p>}

        {!isTerminal && (
          <QrPanel
            phase={flow.phase}
            qrDataUrl={flow.qrDataUrl}
            expiresAt={flow.expiresAt}
            ttlMs={flow.ttlMs}
          />
        )}

        {flow.error && !isTerminal && (
          <p className="login-error link-error" role="alert">{flow.error}</p>
        )}

        {flow.phase === 'rejected' && (
          <div className="link-terminal" role="status">
            <p>Penautan dibatalkan di HP kamu.</p>
            <button className="login-submit" type="button" onClick={flow.restart}>Coba lagi</button>
          </div>
        )}

        {flow.phase === 'stopped' && (
          <div className="link-terminal" role="status">
            <p>Kode QR sudah kedaluwarsa.</p>
            <button className="login-submit" type="button" onClick={flow.restart}>Muat ulang kode QR</button>
          </div>
        )}

        {flow.phase === 'error' && (
          <div className="link-terminal" role="alert">
            <p>{flow.error || 'Penautan gagal.'}</p>
            <button className="login-submit" type="button" onClick={flow.restart}>Coba lagi</button>
          </div>
        )}

        <ol className="link-steps">
          <li>Buka Lechat di HP kamu</li>
          <li>Ketuk menu <strong>Perangkat tertaut</strong> lalu <strong>Tautkan perangkat</strong></li>
          <li>Arahkan kamera HP ke kode QR ini</li>
        </ol>

        <p className="login-demo-note link-security-note">
          <span>i</span>
          Pesanmu tetap terenkripsi. Kunci dikirim langsung dari HP ke browser ini dan tidak bisa dibaca server.
        </p>

        <p className="auth-switch">
          Belum punya akun? Daftar lewat aplikasi Lechat di HP kamu.
          {MOBILE_APP_URL && (
            <>
              {' '}
              <a href={MOBILE_APP_URL} target="_blank" rel="noopener noreferrer">Unduh aplikasinya</a>
            </>
          )}
        </p>
      </div>
    </AuthLayout>
  )
}

export default LinkDevicePage
