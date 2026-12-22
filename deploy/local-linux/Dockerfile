ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE}
ENV APP_PROJECT_ROOT=/app PYTHONUNBUFFERED=1
RUN apt-get -o Acquire::Retries=5 -o APT::Update::Error-Mode=any update \
    && apt-get -o Acquire::Retries=5 install -y --no-install-recommends ca-certificates \
    && sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=5 -o APT::Update::Error-Mode=any update \
    && apt-get -o Acquire::Retries=5 install -y --no-install-recommends chromium chromium-driver xvfb x11vnc python3 python3-venv python3-pip ffmpeg fonts-noto-cjk fonts-liberation curl tini unzip build-essential libnss3 libatk-bridge2.0-0 libgtk-3-0 libgbm1 libasound2 libx11-6 libxext6 libxrender1 libxtst6 \
    && rm -rf /var/lib/apt/lists/*
ENV PYTHONUTF8=1
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/server/package.json apps/server/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/runtime-config/package.json packages/runtime-config/package.json
RUN npm ci
COPY . .
RUN python3 -m venv /opt/buyin-venv && /opt/buyin-venv/bin/pip install --no-cache-dir playwright==1.66.1 -r scripts/buyin-video-requirements.txt && npm run build:web && npm run build:server
COPY deploy/local-linux/entrypoint.sh /usr/local/bin/longdao-entrypoint
RUN chmod +x /usr/local/bin/longdao-entrypoint && mkdir -p /data/bootstrap /data/buyin /data/chrome /data/object-storage
EXPOSE 4173 5900
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/longdao-entrypoint"]
