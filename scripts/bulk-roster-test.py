"""Sign native multi-message roster transactions against the isolated test chain."""
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit


def main():
    run_dir, keyring, rpc, chain, realm, ada, bo, cy = sys.argv[1:]
    if urlsplit(rpc).hostname != "127.0.0.1":
        raise ValueError("Expected a loopback devnet")
    password = sys.stdin.readline().strip()
    tx_file = Path(run_dir, "bulk.tx")

    def query(path, *args):
        raw = subprocess.run(["gnokey", "query", "-home", keyring, "-remote", rpc,
                              *args, path], capture_output=True, text=True, check=True).stdout
        return raw.split("data: ", 1)[1].strip()

    def snapshot(board):
        value = query("vm/qeval", "-data", f"{realm}.Snapshot({board})")
        return json.loads(json.loads(re.fullmatch(r"\((.*) string\)", value, re.S)[1]))

    def broadcast(board, owners, expected_error=None, labels=None, sponsor_amount=None):
        def call(name, *args):
            return {"@type": "/vm.m_call", "caller": ada, "pkg_path": realm,
                    "func": name, "args": [str(board), *args]}

        messages = [call("AssertEmptyDraft")]
        labels = labels or ["Letterpress", "Field Recording", "Bookbinding"]
        if len(labels) != len(owners):
            raise ValueError("Each allocation requires a workshop and an owner")
        for label, owner in zip(labels, owners):
            messages.append(call("AddSeat", label, owner))
        messages.append(call("OpenBoard"))
        if sponsor_amount:
            messages.extend({"@type": "/bank.MsgSend", "from_address": ada,
                             "to_address": owner, "amount": sponsor_amount} for owner in owners)
        tx_file.write_text(json.dumps({"msg": messages, "fee": {
            "gas_wanted": "300000000", "gas_fee": "300000ugnot"}, "signatures": None, "memo": ""}))
        account = json.loads(query("auth/accounts/" + ada))["BaseAccount"]
        subprocess.run(["gnokey", "sign", "-home", keyring, "-chainid", chain,
                        "-account-number", str(account["account_number"]), "-account-sequence",
                        str(account["sequence"]), "-tx-path", str(tx_file),
                        "-insecure-password-stdin", "ada"], input=password + "\n", text=True,
                       capture_output=True, check=True)
        result = subprocess.run(["gnokey", "broadcast", "-home", keyring, "-remote", rpc,
                                 str(tx_file)], capture_output=True, text=True)
        receipt = result.stdout + result.stderr
        if expected_error:
            if not result.returncode or expected_error not in receipt:
                raise RuntimeError(receipt)
            print(f"Rejected board {board} bulk transaction ({expected_error})")
        else:
            if result.returncode or not re.search(r"TX HASH:\s+\S+", receipt):
                raise RuntimeError(receipt)
            print(f"Confirmed board {board} in one transaction · AssertEmptyDraft + {len(owners)} × AddSeat + OpenBoard")
            print(re.search(r"HEIGHT:\s*\d+", receipt)[0], re.search(r"GAS USED:\s*\d+", receipt)[0],
                  re.search(r"TX HASH:\s*\S+", receipt)[0])

    before = snapshot(2)
    assert before["status"] == "draft" and before["seats"] == []
    broadcast(2, [ada, bo, ada], "holder already has a seat")
    assert snapshot(2) == before, "earlier AddSeat calls were not rolled back"
    print("Board 2 stayed an empty draft after the third allocation failed.")
    broadcast(2, [ada, bo, cy])
    after = snapshot(2)
    assert after["status"] == "open" and [s["owner"] for s in after["seats"]] == [ada, bo, cy]
    before = snapshot(3)
    assert before["status"] == "draft" and len(before["seats"]) == 1
    broadcast(3, [ada, bo, cy], "bulk roster requires an empty draft")
    assert snapshot(3) == before, "stale roster import modified a populated draft"
    print("Board 3 retained its prior roster after the empty-draft guard failed.")

    # Gno ships a local-devnet genesis roster. This run uses its public test
    # addresses only as workshop allocations. Ada is the only batch signer.
    genesis_fixture = Path(os.environ["GNOROOT"], "gno.land/genesis/genesis_balances.txt")
    owners = list(dict.fromkeys(re.findall(r"^(g1[a-z0-9]{38})=", genesis_fixture.read_text(), re.M)))[:32]
    assert len(owners) == 32
    labels = [f"Workshop {i:02d} ".ljust(80, "A") for i in range(32)]
    broadcast(4, owners, labels=labels)
    full = snapshot(4)
    assert full["status"] == "open" and len(full["seats"]) == 32
    assert [(s["label"], s["owner"]) for s in full["seats"]] == list(zip(labels, owners))
    print("Full-capacity roster verified · 32 unique owners, 32 ordered 80-byte labels.")

    attendees = [owner for owner in owners if owner != ada][:3]
    def balances():
        result = []
        for owner in attendees:
            coins = json.loads(query("bank/balances/" + owner))
            match = re.search(r"(?:^|,)(\d+)ugnot(?:,|$)", coins)
            result.append(int(match[1]) if match else 0)
        return result
    before = balances()
    broadcast(5, attendees, "insufficient", sponsor_amount="9000000000000000ugnot")
    assert snapshot(5)["status"] == "draft" and not snapshot(5)["seats"] and balances() == before
    broadcast(5, attendees, sponsor_amount="1000000ugnot")
    assert [s["owner"] for s in snapshot(5)["seats"]] == attendees
    assert snapshot(5)["status"] == "open"
    funded = [amount + 1000000 for amount in before]
    assert balances() == funded
    broadcast(5, attendees, "bulk roster requires an empty draft", sponsor_amount="1000000ugnot")
    assert balances() == funded
    print("Sponsored pilot verified · three exact transfers, rollback on insufficient funds, repeat blocked.")


if __name__ == "__main__":
    main()
