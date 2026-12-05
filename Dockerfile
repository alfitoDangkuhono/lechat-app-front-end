# syntax=docker/dockerfile:1

# ---------- Build stage ----------
FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# Variabel VITE_* di-inline ke bundle saat build. Nilainya dikirim docker-compose dari .env.
ARG VITE_API_BASE_URL
ARG VITE_WS_URL
ARG VITE_CALL_SIGNALING
ARG VITE_ICE_SERVERS
ARG VITE_MOBILE_APP_URL
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL \
    VITE_WS_URL=$VITE_WS_URL \
    VITE_CALL_SIGNALING=$VITE_CALL_SIGNALING \
    VITE_ICE_SERVERS=$VITE_ICE_SERVERS \
    VITE_MOBILE_APP_URL=$VITE_MOBILE_APP_URL

RUN npm run build

# ---------- Runtime stage ----------
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN npm install -g serve@14
COPY --from=build /app/dist ./dist
# Port diambil dari APP_PORT (.env) lewat docker-compose.
ENV PORT=5173
EXPOSE ${PORT}
HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/" >/dev/null || exit 1
# -s = SPA fallback ke index.html
CMD ["sh", "-c", "serve -s dist -l tcp://0.0.0.0:${PORT}"]
