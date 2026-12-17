FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends x11vnc \
    && rm -rf /var/lib/apt/lists/*
USER 10001:10001
ENTRYPOINT ["x11vnc"]
