FROM public.ecr.aws/docker/library/python:3.11-slim-bookworm@sha256:ef56ae98435cc40d8a27020b0b32a9941515acd5840f0fba34858bb34dd362d1

WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1

ARG DEBIAN_MIRROR=https://deb.debian.org
RUN sed -i "s|http://deb.debian.org|${DEBIAN_MIRROR}|g" /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::https::Timeout=15 update \
    && apt-get -o Acquire::https::Timeout=15 install -y --no-install-recommends libgl1 libglib2.0-0 libgomp1 libsndfile1 \
    && rm -rf /var/lib/apt/lists/*
COPY requirements.lock.txt /app/requirements.lock.txt
ARG PIP_INDEX_URL=https://pypi.org/simple
RUN --mount=type=cache,target=/root/.cache/pip pip install --index-url "$PIP_INDEX_URL" --only-binary=:all: -r /app/requirements.lock.txt
COPY gateway.py prepare.py /app/services/speech-gateway/

USER 1000:1000
CMD ["python", "-m", "uvicorn", "gateway:app", "--app-dir", "services/speech-gateway", "--host", "127.0.0.1", "--port", "8001", "--no-access-log"]
