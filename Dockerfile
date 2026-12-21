# Stage 1: Build client and server
FROM node:20-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
COPY server/package.json server/package.json
COPY client/package.json client/package.json
RUN npm install

COPY db ./db
COPY server ./server
COPY client ./client

RUN npm run build

# Stage 2: Minimal production runtime (one service serving API, WS, and client/dist)
FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json* ./
COPY server/package.json server/package.json
RUN npm install --omit=dev --workspace=server

COPY --from=builder /app/server/dist ./server/dist
COPY --from=builder /app/client/dist ./client/dist
COPY --from=builder /app/db ./db

EXPOSE 3000
CMD ["node", "server/dist/index.js"]
