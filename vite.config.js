import basicSsl from '@vitejs/plugin-basic-ssl'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

const API_PATH = '/api/v1'

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const devHttps = command === 'serve' && env.DEV_HTTPS === 'true'

  let proxy
  if (devHttps) {
    // Halaman HTTPS tidak boleh memanggil API http:// (mixed content), jadi API & WebSocket
    // diteruskan lewat dev server (same-origin) ke backend di VITE_API_BASE_URL.
    const target = new URL(env.VITE_API_BASE_URL || 'http://localhost:8989').origin
    proxy = { '/api': { target, changeOrigin: true, ws: true, secure: false } }

    // Variabel di process.env didahulukan Vite di atas file .env.
    process.env.VITE_API_BASE_URL = API_PATH
    process.env.VITE_WS_URL = ''
  }

  return {
    plugins: [react(), devHttps && basicSsl()].filter(Boolean),
    server: {
      proxy,
      // Di container Docker (Windows/macOS) event file tidak sampai, jadi pakai polling.
      watch: env.VITE_USE_POLLING === 'true' ? { usePolling: true, interval: 300 } : undefined,
    },
  }
})
