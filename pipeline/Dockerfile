# The pinned PCB pipeline image: KiCad 10.0.8 (kicad-cli + the pcbnew Python API) plus Freerouting 2.6.0.
# Designers and the verifier run the same image, so the same inputs give the same board and the same report.
FROM kicad/kicad:10.0.8
USER root

# Freerouting's native CLI (no Java needed; the 2.x JAR wants Java 25). The tarball holds one file, `freerouting-cli`.
# URL that worked (checked against the published checksums file on 2026-12-01):
#   https://github.com/freerouting/freerouting/releases/download/v2.6.0/freerouting-cli-2.6.0-linux-x64.tar.gz
ARG FREEROUTING_VERSION=2.6.0
ARG FREEROUTING_SHA256=dafccebde17577c6752e755eaba40504a6b37df03842b57be8b1bc9d17132445
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3-pytest curl ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && curl -fsSL -o /tmp/freerouting.tgz "https://github.com/freerouting/freerouting/releases/download/v${FREEROUTING_VERSION}/freerouting-cli-${FREEROUTING_VERSION}-linux-x64.tar.gz" \
 && echo "${FREEROUTING_SHA256}  /tmp/freerouting.tgz" | sha256sum -c - \
 && tar -xzf /tmp/freerouting.tgz -C /usr/local/bin --no-same-owner freerouting-cli \
 && chmod 755 /usr/local/bin/freerouting-cli \
 && rm /tmp/freerouting.tgz

# HOME and the XDG dirs live in /tmp so KiCad can write its config as any uid (the runner passes the caller's
# uid:gid and may mount the root filesystem read-only with a tmpfs on /tmp).
ENV PCBX_FREEROUTING_VERSION=${FREEROUTING_VERSION} \
    PCBX_PIPELINE_ROOT=/pipeline \
    PYTHONDONTWRITEBYTECODE=1 \
    HOME=/tmp \
    XDG_CONFIG_HOME=/tmp/.config \
    XDG_DATA_HOME=/tmp/.local/share \
    XDG_CACHE_HOME=/tmp/.cache
WORKDIR /pipeline
COPY pytest.ini /pipeline/pytest.ini
COPY library /pipeline/library
COPY pcbpipe /pipeline/pcbpipe
COPY tests /pipeline/tests
RUN python3 /pipeline/library/copy_stock.py && chmod -R a+rX /pipeline

USER kicad
ENTRYPOINT ["python3", "-m", "pcbpipe"]
