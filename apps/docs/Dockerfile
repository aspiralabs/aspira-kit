# syntax=docker/dockerfile:1.7
#
# The design-system site (design.aspiralabs.co). Build context is the REPO ROOT, because the
# site renders @aspiralabs/ui from the workspace (its dist and its docs/*.mdx):
#   docker build -f apps/docs/Dockerfile -t aspira-design-system .
#
# No registry token: every @aspiralabs/* dependency is a workspace link, nothing comes from
# GitHub Packages. Built by .github/workflows/design-deploy.yml.

ARG NODE_VERSION=24
FROM node:${NODE_VERSION}-alpine AS base
RUN apk add --no-cache libc6-compat && npm install -g pnpm@12.4.1
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app

# --- deps: the lockfile and every workspace manifest (a frozen install checks them all), then
# install only the site and what it depends on (@aspiralabs/ui, @aspiralabs/config) ---
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.base.json ./
COPY patches ./patches
COPY packages/ui/package.json ./packages/ui/
COPY packages/config/package.json ./packages/config/
COPY packages/ai/package.json ./packages/ai/
COPY apps/docs/package.json ./apps/docs/
RUN pnpm install --frozen-lockfile --filter "docs..."

# --- build: ui first (the site imports its dist), then the site ---
FROM deps AS builder
COPY . .
RUN pnpm --filter @aspiralabs/ui build && pnpm --filter docs build

# --- runner: Next.js standalone output. It mirrors the monorepo layout, so server.js sits at
# apps/docs/ and the traced @aspiralabs/ui docs/*.mdx it reads at runtime come with it. ---
FROM node:${NODE_VERSION}-alpine AS runner
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 nextjs
WORKDIR /app
COPY --from=builder --chown=nextjs:nodejs /app/apps/docs/.next/standalone ./
# Static assets, including the self-hosted GT Standard and next/font files under static/media.
COPY --from=builder --chown=nextjs:nodejs /app/apps/docs/.next/static ./apps/docs/.next/static
# apps/docs has no public/ folder today; add `COPY .../apps/docs/public ./apps/docs/public` if one appears.
USER nextjs
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/ >/dev/null || exit 1
CMD ["node", "apps/docs/server.js"]
