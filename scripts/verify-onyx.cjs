// Read-only public evidence check. Run with Node 22+ from any directory.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {rpc, evaluate, parseSnapshot, readBase, verifyNetwork, hashForRPC} = require("../web/live.js");
const evidence = require("../web/evidence/onyx.json");
const {checkInLimits} = require("../web/gate.js");

async function verify() {
  const {network, registry, door, actors, reference} = evidence;
  await verifyNetwork(network);
  for (const entry of evidence.transactions) {
    const hash = hashForRPC(entry.hash);
    const tx = await rpc(network, "tx", {hash});
    assert.equal(tx.hash, hash);
    assert.equal(Number(tx.height), entry.height);
    assert.equal(crypto.createHash("sha256").update(Buffer.from(tx.tx, "base64")).digest("base64"), hash);
    readBase(tx.tx_result.ResponseBase ?? tx.tx_result);
    const {block} = await rpc(network, "block", {height: String(entry.height)});
    assert.equal(block.header.chain_id, network.chainId);
    assert.equal(Number(block.header.height), entry.height);
    assert.equal(block.data.txs[tx.index], tx.tx);
    if (entry.action.startsWith("RedeemAt ")) {
      assert(Number(tx.tx_result.GasUsed) > 0 && Number(tx.tx_result.GasUsed) <= checkInLimits.gas,
        "Published command would run out of gas for the demo check-in");
    }
    console.log(entry.height, entry.action, entry.hash);
  }

  const board = parseSnapshot(await evaluate(network, registry, "Snapshot(1)"), 1);
  assert.equal(board.status, "closed");
  assert.equal(board.settlements, 1);
  assert.equal(board.lastRoute, "1,2,3");
  assert.deepEqual(board.seats.map(s => s.owner), [actors.Cy, actors.Ada, actors.Bo]);
  const admission = address => evaluate(network, door, 'Admission(1,1,address("' + address + '"))');
  assert.equal(await admission(actors.Ada), "WRONG HOLDER");
  assert.equal(await admission(actors.Cy), "CHECKED IN");
  const check = code => evaluate(network, door, 'VerifyCheckIn(1,1,"' + code + '")');
  assert.equal(await check(reference), true);
  assert.equal(await check("0".repeat(32)), false);
  console.log("Verified all nine transactions in their Onyx blocks, all three final owners, and the independent door response.");
}
verify().catch(err => { console.error(err.message); process.exitCode = 1; });
