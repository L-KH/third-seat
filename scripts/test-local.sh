#!/usr/bin/env bash
# Three independent signers on a disposable loopback chain. Requires Bash,
# curl, Python 3 and the Gno v1.8.0-rc.1 tools with matching GNOROOT.
set -euo pipefail
umask 077
project=$(cd "$(dirname "$0")/.." && pwd)
if (( $# > 1 )); then echo "Usage: bash scripts/test-local.sh [replay-output.json]" >&2; exit 2; fi
record_path=
if (( $# == 1 )); then
    record_path=$(python3 -c 'import os,sys; print(os.path.abspath(sys.argv[1]))' "$1")
fi
cd "$project/gno"
for program in gno gnokey gnodev curl python3; do command -v "$program" >/dev/null; done
runtime=$(gno version | awk '{print $NF}')
printf 'gno version: %s\n' "$runtime"
: "${GNOROOT:?Set GNOROOT to a matching Gno source checkout}"

run_dir=$(mktemp -d "${TMPDIR:-/tmp}/third-seat-test-XXXXXXXX")
node_pid=
cleanup() {
    if [[ -n "$node_pid" ]]; then
        kill "$node_pid" 2>/dev/null || true
        wait "$node_pid" 2>/dev/null || true
    fi
    rm -r -- "$run_dir"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# A Gno workspace resolves its local packages before sending any remote
# queries. Include the release's test helpers to make the run self-contained.
test_workspace="$run_dir/workspace"
mkdir "$test_workspace"
cp -R "$project/gno/." "$test_workspace/"
for module in nt/testutils/v0 nt/uassert/v0 nt/ufmt/v0 onbloc/diff/v0; do
    dep="$test_workspace/dependencies/$module"
    mkdir -p "$dep"
    cp -R "$GNOROOT/examples/gno.land/p/$module/." "$dep/"
done
(
    cd "$test_workspace"
    gno lint ./seatcycle ./thirdseat ./seatdoor
    gno test -v ./seatcycle ./thirdseat ./seatdoor
)

keyring="$run_dir/keyring"
mkdir "$keyring"
password=$(python3 -c 'import secrets; print(secrets.token_hex(20))')
for signer in ada bo cy; do
    printf '%s\n%s\n' "$password" "$password" |
        gnokey add -home "$keyring" -insecure-password-stdin -nobackup "$signer" >/dev/null
done
address() {
    gnokey list -home "$keyring" | awk -v signer="$1" '$2 == signer { print $6 }'
}
ada=$(address ada); bo=$(address bo); cy=$(address cy)
[[ "$ada" == g1* && "$bo" == g1* && "$cy" == g1* && "$ada" != "$bo" && "$bo" != "$cy" && "$ada" != "$cy" ]]
printf 'Test signers\n  Ada  %s\n  Bo   %s\n  Cy   %s\n' "$ada" "$bo" "$cy"
port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
rpc="http://127.0.0.1:$port"
chain_id="third-seat-test-$$"
gnodev local -home "$keyring" -chain-id "$chain_id" -node-rpc-listener "127.0.0.1:$port" \
    -no-web -unsafe-api=false -no-watch -interactive=false >"$run_dir/node.log" 2>&1 &
node_pid=$!
realm=$(sed -n 's/^module *= *"\([^"]*\)".*/\1/p' thirdseat/gnomod.toml)
door=$(sed -n 's/^module *= *"\([^"]*\)".*/\1/p' seatdoor/gnomod.toml)
ready=false
for ((attempt=0; attempt<90; attempt++)); do
    if ! kill -0 "$node_pid" 2>/dev/null; then break; fi
    if curl -fsS --max-time 2 "$rpc/status" 2>/dev/null |
        python3 -c 'import json,sys; s=json.load(sys.stdin)["result"]; sys.exit(s["node_info"]["network"] != sys.argv[1] or int(s["sync_info"]["latest_block_height"]) < 1)' "$chain_id" 2>/dev/null &&
        gnokey query -home "$keyring" -remote "$rpc" -data "$realm.BoardCount()" vm/qeval 2>/dev/null | grep -Fq '(0 uint64)' &&
        gnokey query -home "$keyring" -remote "$rpc" "auth/accounts/$ada" 2>/dev/null | grep -Fq "$ada"; then
        ready=true
        break
    fi
    sleep 1
done
if [[ "$ready" != true ]]; then cat "$run_dir/node.log" >&2; exit 1; fi
printf 'Loopback chain %s\nRegistry %s\nIndependent consumer %s\n' "$chain_id" "$realm" "$door"

call() {
    local signer=$1 function=$2 value
    shift 2
    local args=()
    for value in "$@"; do args+=(-args "$value"); done
    printf '%s\n' "$password" | gnokey maketx call -home "$keyring" -insecure-password-stdin \
        -chainid "$chain_id" -remote "$rpc" -pkgpath "$realm" -func "$function" "${args[@]}" \
        -gas-fee 30000ugnot -gas-wanted 30000000 -broadcast -simulate skip "$signer"
}
tx() {
    local result
    if ! result=$(call "$@" 2>&1) || ! grep -q 'TX HASH:' <<<"$result"; then
        printf 'Failed %s %s\n%s\n' "$1" "$2" "$result" >&2; exit 1
    fi
    tx_height=$(awk '/HEIGHT:/{print $NF}' <<<"$result")
    tx_hash=$(awk '/TX HASH:/{print $NF}' <<<"$result")
    printf '%-5s %-12s height %s  tx %s\n' "$1" "$2" "$tx_height" "$tx_hash"
}
record() {
    python3 "$project/scripts/record-stage.py" "$run_dir/replay.json" "$rpc" "$chain_id" "$runtime" \
        "$realm" "$door" "$ada" "$bo" "$cy" "$1" "$tx_height" "$tx_hash" "$2" "${3:-}"
    printf 'Recorded %s at height %s · board snapshot and nine admission queries\n' "$1" "$tx_height"
}
rejected() {
    local label=$1 expected=$2 result
    shift 2
    if result=$(call "$@" 2>&1); then printf 'Unexpected success: %s\n' "$label" >&2; exit 1; fi
    if ! grep -qiF -- "$expected" <<<"$result"; then printf '%s\n' "$result" >&2; exit 1; fi
    printf 'Rejected %s (%s)\n' "$label" "$expected"
}
assert_admission() {
    local seat=$1 attendee=$2 expected=$3 result
    result=$(gnokey query -home "$keyring" -remote "$rpc" -data "$door.Admission(1,$seat,address(\"$attendee\"))" vm/qeval)
    if ! grep -Fq "\"$expected\"" <<<"$result"; then printf '%s\n' "$result" >&2; exit 1; fi
    printf 'Seat Door · seat %s · %s · %s\n' "$seat" "$attendee" "$expected"
}

tx ada CreateBoard 'Town Hall'
printf 'Issued roster · 1 Letterpress (Ada) · 2 Field Recording (Bo) · 3 Bookbinding (Cy)\n'
tx ada AddSeat 1 'Letterpress' "$ada"
tx ada AddSeat 1 'Field Recording' "$bo"
tx ada AddSeat 1 'Bookbinding' "$cy"
tx ada OpenBoard 1
record issued 'Ada opens the three-seat workshop roster.'
tx ada Offer 1 1 2
tx bo Offer 1 2 3
tx cy Offer 1 3 1
record consented 'Cy approves Letterpress, completing the ring.'
tx cy Withdraw 1 3
record withdrawn 'Cy withdraws the offer. Original seats stay with their holders.'
rejected 'withdrawn consent with current revisions' 'missing approval for next seat' ada Settle 1 1,2,3 1,1,2
assert_admission 1 "$ada" READY
assert_admission 2 "$bo" READY
assert_admission 3 "$cy" READY
tx cy Offer 1 3 1
record reoffered 'Cy restores consent with a fresh revision.'
rejected 'old revisions after re-offer' 'stale approval' ada Settle 1 1,2,3 1,1,1
tx ada Settle 1 1,2,3 1,1,3
record settled 'One transaction moves all three attendees to their requested workshops.'
assert_admission 1 "$cy" READY
assert_admission 2 "$ada" READY
assert_admission 3 "$bo" READY
assert_admission 1 "$ada" 'WRONG HOLDER'
door_challenge=0123456789abcdef0123456789abcdef
tx cy RedeemAt 1 1 "$door_challenge"
record redeemed 'Cy signs the Letterpress check-in with the door challenge.' "$door_challenge"
assert_admission 1 "$cy" 'CHECKED IN'
rejected 'second check-in' 'seat already checked in' cy Redeem 1 1
tx ada CreateBoard 'Atomic import'
tx ada CreateBoard 'Competing roster edits'
tx ada AddSeat 3 'Prior booking' "$cy"
tx ada CreateBoard 'Full workshop roster'
tx ada CreateBoard 'Sponsored pilot roster'
printf '%s\n' "$password" | python3 "$project/scripts/bulk-roster-test.py" \
    "$run_dir" "$keyring" "$rpc" "$chain_id" "$realm" "$ada" "$bo" "$cy"
if [[ -n "$record_path" ]]; then
    mkdir -p "$(dirname "$record_path")"
    cp "$run_dir/replay.json" "$record_path"
fi
printf 'PASS — three signed offers, rollback, atomic rotation and reusable admission.\n'
