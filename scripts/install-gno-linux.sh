#!/usr/bin/env bash
# Install the Onyx runtime in a new directory without changing the shell or
# system profile. Requires Linux x86_64, curl, sha256sum, tar and coreutils.
set -euo pipefail
if [[ $# != 1 || $(uname -s) != Linux || $(uname -m) != x86_64 ]]; then
    echo "Usage on Linux x86_64: bash scripts/install-gno-linux.sh NEW_DIRECTORY" >&2
    exit 2
fi
mkdir -- "$1"
cd -- "$1"
prefix=$PWD
release=v1.8.0-rc.1
commit=fc79041f4cd1a7b3ed4b316dc5ac14162eb78730
mkdir bin sources downloads home
cd downloads
for tool in gno gnokey gnodev; do
    curl --fail --silent --show-error --location --retry 3 \
        --output "${tool}_linux_amd64" \
        "https://github.com/gnolang/gno/releases/download/$release/${tool}_linux_amd64"
done
curl --fail --silent --show-error --location --retry 3 --output source.tar.gz \
    "https://codeload.github.com/gnolang/gno/tar.gz/$commit"
sha256sum --check - <<'CHECKSUMS'
3bd1ba8771eee682d3cb82b079c5bc464345efbfcbf85cbd0d3e8b0e10659c4c  gno_linux_amd64
cd66b953213e3f7a1c8d62282769aa94bddc6cceb98ddf35c87e3d5e398b57b2  gnokey_linux_amd64
9c84301475adf5aaf6b58b5c45ea1a3b0b879e2dd39d9dbb4b88dcb076916b09  gnodev_linux_amd64
141664d5d46ee114cb80c800580ca3a4f2529ff53aa41d2116446984ccc32842  source.tar.gz
CHECKSUMS
for tool in gno gnokey gnodev; do install -m 755 "${tool}_linux_amd64" "../bin/$tool"; done
tar xzf source.tar.gz --strip-components=1 -C ../sources

printf 'export GNOROOT=%q\nexport GNOHOME=%q\nexport PATH=%q:$PATH\n' "$prefix/sources" "$prefix/home" "$prefix/bin"
