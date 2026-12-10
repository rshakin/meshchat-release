# MeshChat in one container: the radio back end, which also serves the page. Build from the repository root;
# see docs/INSTALL-DOCKER.md.

# The packages are installed here (no dev/test dependencies); only the finished environment goes into the image, not
# the installer (uv) or its downloads
FROM python:3.14-slim AS packages
WORKDIR /app
COPY --from=ghcr.io/astral-sh/uv:0.6 /uv /usr/local/bin/uv
COPY meshchat-backend/pyproject.toml meshchat-backend/uv.lock ./
RUN uv sync --frozen --no-dev

FROM python:3.14-slim

# the release check keeps this number in step with meshchat-backend/pyproject.toml
LABEL org.opencontainers.image.title="MeshChat" \
    org.opencontainers.image.description="Web page for a MeshCore radio; not related to other projects called MeshChat, such as Reticulum MeshChat" \
    org.opencontainers.image.version="1.1.16" \
    org.opencontainers.image.licenses="MIT"

ARG COMMIT_HASH=unknown
ENV COMMIT_HASH=${COMMIT_HASH} \
    MESHCORE_WEB_DIR=/app/web

WORKDIR /app

# Dependencies first, for layer caching
COPY meshchat-backend/pyproject.toml meshchat-backend/uv.lock ./
COPY --from=packages /app/.venv ./.venv

COPY meshchat-backend/app/ ./app/
COPY meshchat-backend/tools/restore_backup.py ./tools/
COPY LICENSE meshchat-backend/LICENSE.md meshchat-backend/LICENSES.md ./

# The page, with neutral page settings instead of app/config.js (which belongs to one install)
COPY app/ ./web/
COPY deploy/container/config.js ./web/config.js

# Everything MeshChat stores: database, key file, backups
RUN mkdir -p /app/data
VOLUME /app/data

EXPOSE 8000

# 401 means the server is up and asks for a sign-in
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD ["/app/.venv/bin/python", "-m", "app.healthcheck"]

# started straight from the environment built above, so nothing is downloaded at start
CMD ["/app/.venv/bin/uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
