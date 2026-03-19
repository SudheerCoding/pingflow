# ==============================================================================
# Pingflow — Dockerfile
# ==============================================================================
# Multi-stage build for a lean production image.
#
# Build:   docker build -t pingflow .
# Run:     docker run --env-file .env -p 8787:8787 pingflow
# ==============================================================================

# Stage 1: Build
FROM node:22-alpine AS builder

WORKDIR /app

# Install dependencies
COPY package.json package-lock.json* ./
RUN npm ci

# Copy source
COPY src/ ./src/
COPY tsconfig.json ./

# Type-check (optional — remove for faster builds)
RUN node_modules/.bin/tsc --noEmit

# Stage 2: Production
FROM node:22-alpine AS production

WORKDIR /app

ENV NODE_ENV=production

# Install only production dependencies
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev && npm cache clean --force

# Copy source (we run via tsx in production for simplicity;
# for compiled output, add a tsc build step above)
COPY src/ ./src/
COPY --from=builder /app/node_modules/.bin/tsx ./node_modules/.bin/tsx

# Create non-root user
RUN addgroup -g 1001 -S pingflow && adduser -S -u 1001 -G pingflow pingflow
USER pingflow

# Expose webhook port
EXPOSE 8787

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
  CMD wget -q --spider http://localhost:8787/api/health || exit 1

# Start
CMD ["node", "--import", "tsx", "src/pingflow/main.ts"]
