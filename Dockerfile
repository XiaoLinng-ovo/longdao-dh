FROM public.ecr.aws/docker/library/node:22-bookworm-slim@sha256:170fab707454b1350981adcdc2f536ec21f24d06d7f008e8d40064afeacb8a94 AS node-base
WORKDIR /app

FROM node-base AS manifests
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/server/package.json apps/server/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/runtime-config/package.json packages/runtime-config/package.json

FROM manifests AS build-dependencies
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

FROM build-dependencies AS web-build
COPY apps/web apps/web
COPY packages packages
ENV VITE_API_MODE=server VITE_API_BASE_URL=same-origin
RUN npm run build:web

FROM public.ecr.aws/docker/library/nginx:alpine@sha256:7fc0fb4af7bf006aeb31aea88069976060f8f0a0a86b667126742cc17f4e31ae AS web
COPY deployment-nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /app/apps/web/dist/ /usr/share/nginx/html/

FROM build-dependencies AS api-build
COPY apps/server apps/server
COPY packages/contracts/caption-content.mjs packages/contracts/caption-content.d.mts ./packages/contracts/
COPY packages/runtime-config packages/runtime-config
RUN npm run build:server

FROM manifests AS api-dependencies
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --workspace @longdao/server --no-audit --no-fund

FROM node-base AS api
ARG DEBIAN_MIRROR=deb.debian.org
RUN sed -i "s@http://deb.debian.org/@http://${DEBIAN_MIRROR}/@g" /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=20 update \
    && apt-get install -y --no-install-recommends ca-certificates curl ffmpeg fonts-noto-cjk python3-venv \
    && curl -fsSL --retry 3 -o /tmp/google-chrome.deb \
        https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb \
    && apt-get install -y --no-install-recommends /tmp/google-chrome.deb \
    && rm -f /tmp/google-chrome.deb \
    && rm -rf /var/lib/apt/lists/*
ARG PIP_INDEX_URL=https://pypi.org/simple
RUN python3 -m venv /opt/buyin-venv \
    && /opt/buyin-venv/bin/pip install --no-cache-dir --index-url "${PIP_INDEX_URL}" \
        playwright==1.56.0 pyee==13.0.1 greenlet==3.5.6 typing-extensions==4.16.0
COPY scripts/buyin-video-requirements.txt ./scripts/
RUN --mount=type=cache,target=/root/.cache/pip /opt/buyin-venv/bin/pip install \
    --index-url "${PIP_INDEX_URL}" -r scripts/buyin-video-requirements.txt
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers
RUN /opt/buyin-venv/bin/python -m playwright install --no-shell chromium
COPY --from=api-dependencies /app/node_modules ./node_modules
COPY --from=api-dependencies /app/package.json ./package.json
COPY --from=api-build /app/apps/server/package.json ./apps/server/package.json
COPY --from=api-build /app/apps/server/dist ./apps/server/dist
COPY --from=api-build /app/apps/server/migrations/postgres ./apps/server/migrations/postgres
COPY --from=api-build /app/packages/contracts/caption-content.mjs ./packages/contracts/
COPY packages/contracts/data ./packages/contracts/data
COPY --from=api-build /app/packages/runtime-config ./packages/runtime-config
COPY scripts/buyin-browser-login.py scripts/buyin-single-product-collector.py scripts/buyin-video-download.py scripts/check-buyin-runtime.py ./scripts/
COPY ["爬取抖音百应/buyin_hot_video.py", "爬取抖音百应/"]
ENV NODE_ENV=production APP_PROJECT_ROOT=/app HOST=0.0.0.0 PORT=4000
USER node
CMD ["node", "apps/server/dist/index.js"]
