#!/usr/bin/env bash
# Materialize address-owned sources, then publish and verify them on Onyx.
set -euo pipefail
usage() {
    echo "Usage: bash scripts/deploy.sh {stage|publish|verify} DIRECTORY [g1-owner-address]" >&2
    echo "For publish, set KEY_HOME and KEY_NAME. Optional: KEY_PASSWORD_FILE." >&2
    exit 2
}
[[ $# -ge 2 && $# -le 3 ]] || usage
action=$1
stage=$2
owner=${3:-g1v8fvz5nxrej2mdrxqleaw0dcrm5sl2qje8ns79}
[[ $owner =~ ^g1[023456789acdefghjklmnpqrstuvwxyz]{38}$ ]] || usage
root=$(cd "$(dirname "$0")/.." && pwd)
packages=(seatcycle thirdseat seatdoor)
paths=("gno.land/p/$owner/seatcycle" "gno.land/r/$owner/thirdseat" "gno.land/r/$owner/seatdoor")
rpc=https://rpc.onyx.testnets.gno.land:443

if [[ $action == stage ]]; then
    # Use a new directory to avoid stale files from other builds.
    mkdir -- "$stage"
    cp "$root/gno/gnowork.toml" "$stage/"
    for package in "${packages[@]}"; do
        mkdir -- "$stage/$package"
        for input in "$root/gno/$package/"*.gno "$root/gno/$package/gnomod.toml"; do
            sed -e "s|gno\.land/p/demo/seatcycle|${paths[0]}|g" \
                -e "s|gno\.land/r/demo/thirdseat|${paths[1]}|g" \
                -e "s|gno\.land/r/demo/seatdoor|${paths[2]}|g" \
                "$input" > "$stage/$package/$(basename "$input")"
        done
    done
    printf 'Staged %s\n' "${paths[@]}"
    exit 0
fi
[[ $action == publish || $action == verify ]] || usage
stage=$(cd "$stage" && pwd)
for i in "${!packages[@]}"; do
    grep -Fxq "module = \"${paths[i]}\"" "$stage/${packages[i]}/gnomod.toml" || {
        echo "Wrong manifest path for ${packages[i]} in $stage" >&2; exit 1
    }
done
status() {
    gnokey query -remote "$rpc" -data "$1" vm/qpkgmeta_json |
        sed '1d;2s/^data: //' | python3 -c 'import json,sys; print(json.load(sys.stdin)["status"])'
}
verify_source() {
    python3 - "$rpc" "$1" "$2" <<'PY'
from pathlib import Path
import subprocess
import sys

rpc, module, directory = sys.argv[1:]
def query(path):
    result = subprocess.check_output(["gnokey", "query", "-remote", rpc, "-data", path, "vm/qfile"])
    _, body = result.split(b"\ndata: ", 1)
    return body.removesuffix(b"\n")

local = {p.name: p for p in Path(directory).iterdir() if p.is_file()}
if set(query(module).decode().splitlines()) != set(local):
    sys.exit(f"{module}: on-chain and staged filenames differ")
for name, source in sorted(local.items()):
    remote, staged = query(f"{module}/{name}"), source.read_bytes()
    if name == "gnomod.toml":
        # Onyx adds chain-managed creator, height and storage metadata.
        remote = remote.split(b"\n[addpkg]", 1)[0].rstrip()
        staged = staged.rstrip()
    if remote != staged:
        sys.exit(f"{module}/{name}: on-chain and staged source differ")
print(f"Verified {module} ({len(local)} files)")
PY
}
if [[ $action == publish ]]; then
    : "${KEY_NAME:?Set KEY_NAME to your Onyx-only key}"
    : "${KEY_HOME:?Set KEY_HOME to your gnokey keyring directory}"
    signer=$(gnokey list -home "$KEY_HOME" | awk -v signer="$KEY_NAME" '$2 == signer {print $6}')
    [[ $signer == "$owner" ]] || { echo "Key must own the staged namespace" >&2; exit 1; }
    (cd "$stage" && gno lint ./... && gno test -v ./...)
    if [[ -n ${KEY_PASSWORD_FILE:-} ]]; then
        [[ -r $KEY_PASSWORD_FILE ]] || { echo "Cannot read key password file" >&2; exit 1; }
    fi
fi
for i in "${!packages[@]}"; do
    path=${paths[i]}
    dir=$stage/${packages[i]}
    state=$(status "$path")
    if [[ $action == publish && $state == absent ]]; then
        flags=(maketx addpkg -home "$KEY_HOME" -chainid onyx-1 -remote "$rpc"
            -pkgpath "$path" -pkgdir "$dir" -gas-wanted 30000000 -gas-fee 30000ugnot
            -max-deposit 30000000ugnot -broadcast -simulate test)
        if [[ -n ${KEY_PASSWORD_FILE:-} ]]; then
            gnokey "${flags[@]}" -insecure-password-stdin "$KEY_NAME" < "$KEY_PASSWORD_FILE"
        else
            gnokey "${flags[@]}" "$KEY_NAME"
        fi
        state=$(status "$path")
    fi
    if [[ $action == publish ]]; then
        # Onyx enables packages asynchronously. Publishing resumes on rerun.
        for ((n=0; n<30; n++)); do
            [[ $state == live || $state == rejected ]] && break
            sleep 4
            state=$(status "$path")
        done
    fi
    [[ $state == live ]] || { echo "$path is $state on Onyx" >&2; exit 1; }
    verify_source "$path" "$dir"
    printf 'https://onyx.testnets.gno.land/%s\n' "${path#gno.land/}"
done
