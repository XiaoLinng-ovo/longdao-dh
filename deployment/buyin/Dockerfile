FROM public.ecr.aws/docker/library/ubuntu:24.04

ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl fonts-noto-cjk \
        novnc python3-venv util-linux websockify x11vnc xauth xvfb \
    && curl -fsSL --retry 3 -o /tmp/google-chrome.deb \
        https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb \
    && apt-get install -y --no-install-recommends /tmp/google-chrome.deb \
    && rm -f /tmp/google-chrome.deb \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 10001 buyin

ARG PLAYWRIGHT_VERSION=1.56.0
ARG PIP_INDEX_URL=https://pypi.org/simple
RUN python3 -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir --index-url "${PIP_INDEX_URL}" "playwright==${PLAYWRIGHT_VERSION}"

WORKDIR /opt/buyin
COPY buyin_hot_video.py run.sh login.sh ./
RUN ln -s /data/profile .chrome-profile

ENV PATH="/opt/venv/bin:${PATH}" PYTHONUNBUFFERED=1
USER buyin
ENTRYPOINT ["bash", "/opt/buyin/run.sh"]
