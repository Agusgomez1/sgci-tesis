#!/usr/bin/env bash
set -euo pipefail
# Build from a clean checkout. No migrations, bootstrap account or local demo assets.
# Git Bash must not rewrite the URL path into a Windows filesystem path during QA.
export MSYS2_ENV_CONV_EXCL=VITE_API_BASE_URL
export VITE_API_BASE_URL=/api
node -e 'if (process.env.VITE_API_BASE_URL !== "/api") process.exit(1)'
npm ci --prefix backend --include=dev --no-audit --no-fund
npm ci --prefix web --include=dev --no-audit --no-fund
npm run typecheck --prefix backend
npm run build --prefix web
npm prune --prefix backend --omit=dev --no-audit --no-fund
