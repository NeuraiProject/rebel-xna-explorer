# ── Stage 1: Build ─────────────────────────────────────────────────────────
FROM debian:12 AS builder

ARG DEBIAN_FRONTEND=noninteractive
ARG BRANCH=DePIN-Test

RUN apt-get update && apt-get install -y --no-install-recommends \
    autoconf \
    automake \
    autotools-dev \
    binutils \
    bison \
    bsdmainutils \
    build-essential \
    ca-certificates \
    cmake \
    curl \
    git \
    gnupg \
    libffi-dev \
    libfontconfig1 \
    libfreetype6 \
    libssl-dev \
    libtool \
    libxcb-cursor0 \
    libxcb-icccm4 \
    libxcb-image0 \
    libxcb-keysyms1 \
    libxcb-randr0 \
    libxcb-render-util0 \
    libxcb-shape0 \
    libxcb-sync1 \
    libxcb-xfixes0 \
    libxcb-xkb1 \
    libxkbcommon0 \
    libxkbcommon-x11-0 \
    meson \
    ninja-build \
    pkg-config \
    python3 \
    unzip \
    wget \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /root

# Commit of BRANCH to build. Empty = the branch head at build time.
ARG SOURCE_COMMIT=

# The branch head as GitHub reports it now. Docker downloads this small file
# on every build and keeps the cached clone (and everything after it) only
# while its content is unchanged, so a new commit on BRANCH always triggers a
# rebuild, and an unchanged branch rebuilds nothing. Without it the clone
# layer would stay cached forever and later commits would never arrive.
ADD https://api.github.com/repos/NeuraiProject/Neurai/git/refs/heads/${BRANCH} /root/branch-head.json

# Builds exactly the commit in that file (or SOURCE_COMMIT when set), not
# whatever the branch points to a moment later.
RUN HEAD_COMMIT=$(sed -n 's/.*"sha": *"\([0-9a-f]\{40\}\)".*/\1/p' /root/branch-head.json | head -n 1) \
 && COMMIT="${SOURCE_COMMIT:-$HEAD_COMMIT}" \
 && if [ -z "${COMMIT}" ]; then echo "Cannot resolve the head of ${BRANCH}:" >&2; cat /root/branch-head.json >&2; exit 1; fi \
 && git clone --branch ${BRANCH} --single-branch \
    https://github.com/NeuraiProject/Neurai.git \
 && git -C Neurai checkout --detach "${COMMIT}" \
 && git -C Neurai log -1 --format='Building Neurai %H (%cs): %s'

WORKDIR /root/Neurai/depends

# Keep extracted sources owned by the builder, including install_db4.sh's tar.
ENV TAR_OPTIONS=--no-same-owner

# NO_QT=1: the image ships neuraid and neurai-cli only (configure runs
# --without-gui), so skip Qt and its packages (qrencode, protobuf, X11...).
# That saves a long build and qrencode's download from snapshot.debian.org.
RUN make HOST=x86_64-pc-linux-gnu NO_QT=1 -j$(nproc)

WORKDIR /root/Neurai

RUN contrib/install_db4.sh ../

ENV BDB_PREFIX=/root/db4

RUN ./autogen.sh

RUN CONFIG_SITE=$PWD/depends/x86_64-pc-linux-gnu/share/config.site \
    ./configure \
      --prefix=$PWD/depends/x86_64-pc-linux-gnu \
      --disable-shared \
      --disable-maintainer-mode \
      --disable-tests \
      --disable-bench \
      --without-gui \
      --with-pic \
      LDFLAGS="-L${BDB_PREFIX}/lib/" \
      CPPFLAGS="-I${BDB_PREFIX}/include/"

RUN make -j$(nproc)

# ── Stage 2: Runtime ───────────────────────────────────────────────────────
FROM debian:12

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY --from=builder /root/Neurai/src/neuraid     /usr/local/bin/neuraid
COPY --from=builder /root/Neurai/src/neurai-cli  /usr/local/bin/neurai-cli
COPY entrypoint.sh /usr/local/bin/entrypoint.sh

RUN chmod +x /usr/local/bin/entrypoint.sh

VOLUME ["/data"]

EXPOSE 19100 19101

ENTRYPOINT ["entrypoint.sh"]
