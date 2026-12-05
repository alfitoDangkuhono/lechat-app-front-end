import axios from 'axios'
import {
  clearAuthTokens,
  getAuthToken,
  getRefreshToken,
  saveAuthTokens,
} from '../features/auth/services/authTokenService'
import { endSession, SESSION_END_REASONS } from '../features/auth/services/sessionEvents'

const DEFAULT_API_BASE_URL = 'http://localhost:8989/api/v1'

export function apiBaseUrl(
  baseUrl = import.meta.env.VITE_API_BASE_URL || DEFAULT_API_BASE_URL,
) {
  let normalizedBaseUrl = (baseUrl.trim() || DEFAULT_API_BASE_URL).replace(/\/+$/, '')

  // Path relatif (mis. "/api/v1" saat proxy dev HTTPS) diubah jadi URL absolut origin halaman.
  if (normalizedBaseUrl.startsWith('/') && globalThis.location?.origin) {
    normalizedBaseUrl = `${globalThis.location.origin}${normalizedBaseUrl}`
  }

  return normalizedBaseUrl.endsWith('/api/v1')
    ? normalizedBaseUrl
    : `${normalizedBaseUrl}/api/v1`
}

export const API_BASE_URL = apiBaseUrl()

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    Accept: 'application/json',
  },
})

/**
 * Klien untuk endpoint publik penautan perangkat (`/device-links`). Sengaja
 * terpisah dari `api` agar interceptor tidak pernah menempelkan
 * `Authorization` dan tidak mencoba refresh token (kontrak QR link §5.3).
 */
export const publicApi = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    Accept: 'application/json',
  },
})

let refreshPromise

export function isSessionRevokedResponse(responseData) {
  const message = responseData?.message ?? responseData?.error
  return typeof message === 'string' && message.trim().toLowerCase() === 'session revoked'
}

/**
 * Ambil pesan validasi pertama dari body error backend.
 * Backend Go mengirim `{ error: { Field: "pesan" }, message: "validation error" }`;
 * bentuk lama `{ errors: { field: ["pesan"] } }` tetap didukung.
 */
export function extractValidationMessage(responseData) {
  const fieldErrors = responseData?.errors ?? responseData?.error
  if (typeof fieldErrors === 'string') return fieldErrors.trim() || undefined
  if (!fieldErrors || typeof fieldErrors !== 'object') return undefined
  return Object.values(fieldErrors)
    .flat()
    .find((message) => typeof message === 'string' && message.trim())
}

function notifySessionExpired(responseData) {
  clearAuthTokens()
  endSession(isSessionRevokedResponse(responseData)
    ? SESSION_END_REASONS.REMOVED_BY_PRIMARY
    : SESSION_END_REASONS.EXPIRED)
}

function refreshSession(refreshToken = getRefreshToken()) {
  if (!refreshPromise) {
    if (!refreshToken) {
      return Promise.reject(new Error('Refresh token tidak ditemukan. Silakan login kembali.'))
    }

    refreshPromise = axios.post(`${API_BASE_URL}/sessions/refresh`, null, {
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${refreshToken}`,
      },
    })
      .then((response) => {
        const tokens = response.data?.data
        if (
          typeof tokens?.token !== 'string'
          || !tokens.token
          || typeof tokens?.refresh_token !== 'string'
          || !tokens.refresh_token
        ) {
          throw new Error('Respons refresh tidak berisi pasangan token yang valid.')
        }

        saveAuthTokens(tokens.token, tokens.refresh_token)
        return response.data
      })
      .catch((error) => {
        if ([401, 419].includes(error.response?.status)) {
          notifySessionExpired(error.response?.data)
        }
        throw error
      })
      .finally(() => {
        refreshPromise = null
      })
  }

  return refreshPromise
}

export function refreshAuthSession(refreshToken) {
  return refreshSession(refreshToken)
}

api.interceptors.request.use((config) => {
  const authorization = config.headers?.Authorization
    ?? config.headers?.get?.('Authorization')
  const token = getAuthToken()

  if (!authorization && token) {
    config.headers.Authorization = `Bearer ${token}`
  }

  return config
})

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const responseData = error.response?.data
    const validationMessage = extractValidationMessage(responseData)
    if (typeof validationMessage === 'string') {
      error.message = validationMessage
    } else if (typeof responseData?.message === 'string') {
      error.message = responseData.message
    }

    const request = error.config
    const isUnauthorized = error.response?.status === 401
    const url = request?.url ?? ''
    const isSessionRequest = (
      url === '/sessions'
      || url === '/sessions/'
      || url.includes('/sessions/refresh')
      || url.includes('/registers')
    )

    if (!isUnauthorized || !request || isSessionRequest) {
      return Promise.reject(error)
    }

    // Sesi dicabut dari HP: refresh pasti ditolak juga, langsung akhiri.
    if (isSessionRevokedResponse(responseData)) {
      notifySessionExpired(responseData)
      return Promise.reject(error)
    }

    if (request._retry || !getRefreshToken()) {
      notifySessionExpired(responseData)
      return Promise.reject(error)
    }

    request._retry = true

    try {
      const session = await refreshSession()
      request.headers.Authorization = `Bearer ${session.data.token}`
      return await api.request(request)
    } catch (refreshError) {
      return Promise.reject(refreshError)
    }
  },
)

export default api
