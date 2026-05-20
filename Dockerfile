# Dockerfile — cential-motion-mcp
#
# Multi-stage: builder compiles TypeScript, runtime runs the compiled JS
# with only production deps. Keeps the runtime image small.

# ─── Builder ─────────────────────────────────────────────────────────────────
FROM node:22-alpine AS builder

WORKDIR /app

# Install all deps (including dev) so tsc + types are available.
COPY package.json package-lock.json* ./
RUN npm ci

# Copy sources and build.
COPY tsconfig.json ./
COPY src/ ./src/
RUN npm run build

# ─── Runtime ─────────────────────────────────────────────────────────────────
FROM node:22-alpine AS runtime

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

# Install only production deps in the final image.
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev && npm cache clean --force

# Copy compiled output from the builder stage.
COPY --from=builder /app/dist ./dist

EXPOSE 3000

CMD ["node", "dist/index.js"]
