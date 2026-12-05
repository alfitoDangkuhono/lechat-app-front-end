import axios from 'axios'
import api, { extractValidationMessage, refreshAuthSession } from '../../../services/api'
import {
  clearAuthTokens,
  getAuthToken,
  getRefreshToken,
} from './authTokenService'
import { wipeLocalSession } from './localSessionService'

function toAuthError(error, fallbackMessage) {
  if (!axios.isAxiosError(error)) {
    return error
  }

  const responseData = error.response?.data
  const validationMessage = extractValidationMessage(responseData)
  const message = validationMessage
    ?? responseData?.message
    ?? fallbackMessage

  return new Error(message, { cause: error })
}

function verifySession(token) {
  return api.get('/sessions/check-session', {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  })
}

function hasUnauthorizedCode(payload, depth = 0) {
  if (!payload || depth > 5) return false

  if (typeof payload === 'string') {
    try {
      return hasUnauthorizedCode(JSON.parse(payload), depth + 1)
    } catch (error) {
      if (error instanceof SyntaxError) return false
      throw error
    }
  }

  if (typeof payload !== 'object') return false
  if ([401, 419].includes(Number(payload.code))) return true

  return ['data', 'response', 'error'].some((key) => (
    hasUnauthorizedCode(payload[key], depth + 1)
  ))
}

function isSessionUnauthorized(response) {
  return [401, 419].includes(Number(response.status))
    || hasUnauthorizedCode(response.data)
}

function isUnauthorizedHttpError(error) {
  return axios.isAxiosError(error) && [401, 419].includes(error.response?.status)
}

function isUnauthorizedError(error) {
  const cause = axios.isAxiosError(error) ? error : error?.cause
  return axios.isAxiosError(cause) && [401, 419].includes(cause.response?.status)
}

export async function refreshAuthToken(refreshToken = getRefreshToken()) {
  if (!refreshToken) {
    throw new Error('Refresh token tidak ditemukan. Silakan login kembali.')
  }

  try {
    return await refreshAuthSession(refreshToken)
  } catch (error) {
    if (axios.isAxiosError(error) && [401, 419].includes(error.response?.status)) {
      clearAuthTokens()
    }

    throw toAuthError(error, 'Sesi tidak dapat diperbarui. Silakan login kembali.')
  }
}

export async function checkLogin(token = getAuthToken()) {
  if (!token) {
    clearAuthTokens()
    return false
  }

  try {
    const response = await verifySession(token)
    if (!isSessionUnauthorized(response)) return true
    if (response.config?._retry) {
      clearAuthTokens()
      return false
    }
  } catch (error) {
    if (!isUnauthorizedHttpError(error)) {
      throw toAuthError(error, 'Sesi tidak dapat diverifikasi. Silakan coba lagi.')
    }
  }

  const refreshToken = getRefreshToken()
  if (!refreshToken) {
    clearAuthTokens()
    return false
  }

  try {
    await refreshAuthToken(refreshToken)
  } catch (error) {
    if (isUnauthorizedError(error)) {
      clearAuthTokens()
      return false
    }

    throw error
  }

  const refreshedAccessToken = getAuthToken()
  if (!refreshedAccessToken) {
    clearAuthTokens()
    return false
  }

  try {
    const response = await verifySession(refreshedAccessToken)
    if (isSessionUnauthorized(response)) {
      clearAuthTokens()
      return false
    }
    return true
  } catch (error) {
    if (isUnauthorizedHttpError(error)) {
      clearAuthTokens()
      return false
    }

    throw toAuthError(error, 'Sesi tidak dapat diverifikasi. Silakan coba lagi.')
  }
}

/**
 * Keluar dari web: cabut seluruh sesi perangkat ini di server (`DELETE /sessions`)
 * lalu hapus SEMUA data lokal, berhasil atau gagal (kontrak QR link §5.5).
 */
export async function logoutUser() {
  const token = getAuthToken()
  const refreshToken = getRefreshToken()

  try {
    if (!token) return null
    try {
      const response = await api.delete('/sessions', {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      })
      return response.data
    } catch (error) {
      if (!axios.isAxiosError(error) || error.response?.status !== 401 || !refreshToken) {
        throw error
      }

      await refreshAuthToken(refreshToken)
      const refreshedAccessToken = getAuthToken()
      const response = await api.delete('/sessions', {
        headers: {
          Authorization: `Bearer ${refreshedAccessToken}`,
        },
      })
      return response.data
    }
  } catch (error) {
    // 401 = sesi memang sudah tidak berlaku; tidak perlu dilaporkan.
    if (isUnauthorizedError(error)) return null
    throw toAuthError(error, 'Logout di server gagal, tetapi data di browser ini sudah dihapus.')
  } finally {
    await wipeLocalSession()
  }
}

/** Cabut sesi token lama tanpa mengubah state lain (dipakai migrasi §5.6). */
export async function revokeCurrentSessionQuietly() {
  const token = getAuthToken()
  if (!token) return
  await api.delete('/sessions', {
    headers: { Authorization: `Bearer ${token}` },
    timeout: 5000,
  })
}
