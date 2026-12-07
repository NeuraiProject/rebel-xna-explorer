# A local context for Compose; source code is fetched only inside the build.
FROM node:22-slim AS source

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    git \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /upstream
ARG BRANCH=main
# Commit to build. Empty = the head of BRANCH at build time.
ARG SOURCE_COMMIT=

# The branch head as GitHub reports it now. Docker downloads this small file
# on every build and keeps the cached sources (and everything after them) only
# while its content is unchanged, so a new commit on BRANCH always triggers a
# rebuild, and an unchanged branch rebuilds nothing. Kept outside /upstream so
# it never ends up in the image.
ADD https://api.github.com/repos/NeuraiProject/neurai-wallet-services/git/refs/heads/${BRANCH} /branch-head.json

# Fetches exactly the commit in that file (or SOURCE_COMMIT when set) and
# verifies it. The resolved commit is kept in /app/.source-revision.
RUN set -eu; \
    HEAD_COMMIT=$(sed -n 's/.*"sha": *"\([0-9a-f]\{40\}\)".*/\1/p' /branch-head.json | head -n 1); \
    COMMIT="${SOURCE_COMMIT:-$HEAD_COMMIT}"; \
    if ! printf '%s\n' "$COMMIT" | grep -Eq '^[0-9a-f]{40}$'; then \
        echo "Cannot resolve the commit to build: SOURCE_COMMIT must be a full 40-character lowercase Git commit, or empty to follow ${BRANCH}" >&2; \
        cat /branch-head.json >&2; \
        exit 1; \
    fi; \
    git init --quiet; \
    git remote add origin https://github.com/NeuraiProject/neurai-wallet-services.git; \
    git fetch --quiet --depth=1 origin "$COMMIT"; \
    git checkout --quiet --detach FETCH_HEAD; \
    test "$(git rev-parse HEAD)" = "$COMMIT"; \
    git log -1 --format='Building neurai-wallet-services %H (%cs): %s'; \
    rm -rf .git; \
    printf '%s\n' "$COMMIT" > .source-revision

# Runtime matches the upstream Dockerfile (docker/wallet-services/Dockerfile).
FROM node:22-slim
ENV NODE_ENV=production

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    openssl \
 && rm -rf /var/lib/apt/lists/*

ARG BRANCH=main
ARG SOURCE_COMMIT=
# The revision label is set only for a pinned build; a build that follows the
# branch records its commit in /app/.source-revision.
LABEL org.opencontainers.image.source="https://github.com/NeuraiProject/neurai-wallet-services" \
      org.opencontainers.image.ref.name="$BRANCH" \
      org.opencontainers.image.revision="$SOURCE_COMMIT"

WORKDIR /app
COPY --from=source /upstream/package.json /upstream/package-lock.json ./
RUN npm ci --omit=dev

COPY --from=source /upstream/ ./
COPY --from=source /upstream/docker/wallet-services/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

EXPOSE 19020
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
