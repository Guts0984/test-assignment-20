# One image for api, worker and web: the workspace is installed once and each service starts its own entry point.
FROM node:24-bookworm-slim
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=1
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl curl && rm -rf /var/lib/apt/lists/* \
 && npm install -g pnpm@12.6.0
WORKDIR /repo

# Dependencies first: they change rarely, so editing code does not install everything again.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/testkit/package.json packages/testkit/
COPY scripts/chaos/package.json scripts/chaos/
COPY scripts/perf/package.json scripts/perf/
COPY infra/db/package.json infra/db/prisma.config.ts infra/db/
COPY infra/db/prisma infra/db/prisma
RUN pnpm install --frozen-lockfile
# The worker renders PDFs with a locked-down headless Chromium.
RUN pnpm --filter @docs/worker exec playwright-core install --with-deps chromium

COPY . .
# Next.js is compiled at build time; NEXT_PUBLIC_* values are fixed into the bundle here.
ARG NEXT_PUBLIC_TEST_HOOKS=0
ENV NEXT_PUBLIC_TEST_HOOKS=${NEXT_PUBLIC_TEST_HOOKS}
RUN pnpm --filter @docs/web build
