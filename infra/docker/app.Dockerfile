# One image for api, worker and web: the workspace is installed once and each service starts its own entry point.
FROM node:24-bookworm-slim AS app
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=1
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl curl && rm -rf /var/lib/apt/lists/* \
 && npm install -g pnpm@12.6.0
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile
# Next.js is compiled at build time; NEXT_PUBLIC_* values are fixed into the bundle here.
ARG NEXT_PUBLIC_TEST_HOOKS=0
ENV NEXT_PUBLIC_TEST_HOOKS=${NEXT_PUBLIC_TEST_HOOKS}
RUN pnpm --filter @docs/web build
# The worker renders PDFs with a locked-down headless Chromium.
RUN pnpm --filter @docs/worker exec playwright-core install --with-deps chromium
