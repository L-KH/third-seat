"""Capture one confirmed block from the loopback node for the public replay."""
import base64
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlencode, urlsplit
from urllib.request import urlopen


def read_block(rpc, height=None):
    url = rpc + "/block"
    if height is not None:
        url += "?" + urlencode({"height": json.dumps(str(height))})
    with urlopen(url, timeout=10) as reply:
        return json.load(reply)["result"]["block"]


def read_value(rpc, height, expression):
    result = subprocess.run(
        ["gnokey", "query", "-remote", rpc, "-height", str(height),
         "-data", expression, "vm/qeval"],
        check=True, capture_output=True, text=True,
    ).stdout
    match = re.fullmatch(r"height: (\d+)\s+data: \((.*) (string|bool)\)\s*", result, re.S)
    # The devnode's qeval response may be unversioned. Surround these reads
    # with the signed block check and the no-intervening-transactions check.
    if not match or int(match[1]) not in (0, height):
        raise ValueError(f"Unexpected query height or type for {expression}: {result}")
    return json.loads(match[2])


def capture():
    (filename, rpc, chain_id, runtime, registry, door, ada, bo, cy,
     key, block, tx_hash, action, reference) = sys.argv[1:]
    height = int(block)
    if urlsplit(rpc).hostname != "127.0.0.1" or len(base64.b64decode(tx_hash, validate=True)) != 32:
        raise ValueError("Expected a loopback RPC and a signed transaction hash")
    block = read_block(rpc, height)
    hashes = [hashlib.sha256(base64.b64decode(tx)).digest() for tx in block["data"]["txs"]]
    if int(block["header"]["height"]) != height or hashes != [base64.b64decode(tx_hash)]:
        raise ValueError("The confirmed block does not contain the signed transaction")
    actors = {"Ada": ada, "Bo": bo, "Cy": cy}
    entries = ["issued", "consented", "withdrawn", "reoffered", "settled", "redeemed"]
    path = Path(filename)
    replay = json.loads(path.read_text()) if path.exists() else {
        "schemaVersion": 1, "network": {"chainId": chain_id, "runtime": runtime, "kind": "local"},
        "registry": registry, "door": door, "boardId": 1, "actors": actors, "stages": [],
    }
    stages = replay["stages"]
    if key != entries[len(stages)] or stages and height <= stages[-1]["height"]:
        raise ValueError("Out-of-order stage or block")
    board = json.loads(read_value(rpc, height, f"{registry}.Snapshot(1)"))
    seats = board["seats"]
    if board["id"] != 1 or [s["id"] for s in seats] != [1, 2, 3]:
        raise ValueError("Unexpected board or seat roster")
    admissions = []
    for seat in seats:
        for account in actors.values():
            credential = f'{door}.Admission(1,{seat["id"]},address({json.dumps(account)}))'
            status = read_value(rpc, height, credential)
            expected = "WRONG HOLDER" if account != seat["owner"] else (
                "CHECKED IN" if seat["redeemed"] else "READY"
            )
            if status != expected:
                raise ValueError(f"{credential}: expected {expected}, received {status}")
            admissions.append({"seat": seat["id"], "address": account, "result": status})
    stage = {"key": key, "height": height, "hash": tx_hash, "action": action,
             "board": board, "admissions": admissions}
    if reference:
        def verify(ref):
            return read_value(rpc, height, f"{door}.VerifyCheckIn(1,1,{json.dumps(ref)})")
        match, wrong_match = verify(reference), verify("f" * 32)
        if match is not True or wrong_match is not False:
            raise ValueError("Door realm did not verify the exact challenge")
        stage["doorChallenge"] = {"reference": reference, "match": match, "wrongMatch": wrong_match}
    latest = int(read_block(rpc)["header"]["height"])
    if latest < height or any(read_block(rpc, other)["data"]["txs"] for other in range(height + 1, latest + 1)):
        raise ValueError("The chain changed while recording the stage")
    stages.append(stage)
    path.write_text(json.dumps(replay, indent=2, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    capture()
