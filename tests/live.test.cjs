"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  evaluate,
  parseValue,
  parseSnapshot,
  findRings,
  submitCall,
  confirmTransaction,
  hashForRPC,
} = require("../web/live.js");
const net = { chainId: "onyx-1", rpcUrl: "https://rpc.example", realmPath: "gno.land/r/demo/thirdseat" };
const holder = "g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5";
const other = "g1manfred47kzduec920z88wfr64ylksmdcedlf5";
const hash = Buffer.alloc(32, 0xfb).toString("base64");
const fetchResult = (result) => async () => ({ ok: true, json: async () => ({ result }) });
const node = (name) => fetchResult({ node_info: { network: name } });
const success = (data) => ({ status: "success", data });
const board = {
  id: 1,
  title: "Métal",
  organizer: holder,
  status: "open",
  lastRoute: "",
  settlements: 0,
  seats: [{ id: 1, label: "Pottery", owner: holder, wanted: 0, revision: 0, redeemed: false }],
};

test("qeval uses quoted UTF-8 base64 GET parameters and reads Onyx ResponseBase", async () => {
  const expression = "Snapshot(1)";
  const inner = JSON.stringify(board);
  const data = Buffer.from("(" + JSON.stringify(inner) + " string)").toString("base64");
  const value = await evaluate(net, net.realmPath, expression, async (url) => {
    assert.equal(url.pathname, "/abci_query");
    assert.equal(JSON.parse(url.searchParams.get("path")), "vm/qeval");
    assert.equal(
      Buffer.from(JSON.parse(url.searchParams.get("data")), "base64").toString(),
      net.realmPath + "." + expression,
    );
    return fetchResult({ response: { ResponseBase: { Error: null, Data: data } } })();
  });
  assert.deepEqual(parseSnapshot(value, 1), board);
});
test("failed ABCI queries, unsafe integers and mismatched snapshots fail closed", async () => {
  await assert.rejects(
    evaluate(
      net,
      net.realmPath,
      "BoardCount()",
      fetchResult({ response: { ResponseBase: { Error: {}, Log: "unknown board" } } }),
    ),
    /unknown board/,
  );
  assert.equal(parseValue("(3 uint64)"), 3);
  assert.throws(() => parseValue("(9007199254740992 uint64)"), /integer/);
  assert.throws(() => parseSnapshot(JSON.stringify(board), 2), /snapshot/);
  assert.throws(
    () => parseSnapshot(JSON.stringify({ ...board, seats: [{ ...board.seats[0], wanted: 9 }] }), 1),
    /seat/,
  );
});
test("cycle discovery extracts disjoint rings once, dropping incoming tails and spent seats", () => {
  const seats = [3, 3, 2, 5, 4, 7, 6, 0].map((wanted, i) => ({
    id: i + 1,
    wanted,
    revision: i + 10,
    redeemed: i === 6,
  }));
  assert.deepEqual(findRings(seats), [
    { route: [2, 3], revisions: [11, 12] },
    { route: [4, 5], revisions: [13, 14] },
  ]);
  assert.deepEqual(
    findRings([
      { id: 1, wanted: 2 },
      { id: 2, wanted: 3 },
      { id: 3, wanted: 0 },
    ]),
    [],
  );
});
test("wallet gets the exact versioned ring as one call with no coin transfer", async () => {
  let request;
  const adena = {
    GetAccount: async () => success({ chainId: net.chainId, address: holder }),
    DoContract: async (tx) => {
      request = tx;
      return success({ hash, checkTx: {}, deliverTx: {} });
    },
  };
  assert.equal(
    await submitCall(adena, net, holder, "Settle", [1, "2,3,4", "7,8,9"], node(net.chainId)),
    hash,
  );
  assert.deepEqual(request.messages, [
    {
      type: "/vm.m_call",
      value: {
        caller: holder,
        send: "",
        pkg_path: net.realmPath,
        func: "Settle",
        args: ["1", "2,3,4", "7,8,9"],
      },
    },
  ]);
  assert.deepEqual(request.networkInfo, { chainId: net.chainId, rpcUrl: net.rpcUrl });
});
test("wrong RPC, switched network, switched account and wallet refusal block completion", async () => {
  let signatures = 0;
  const adena = {
    GetAccount: async () => success({ chainId: "mainnet", address: holder }),
    DoContract: async () => {
      signatures++;
    },
  };
  await assert.rejects(submitCall(adena, net, holder, "OpenBoard", [1], node("mainnet")), /RPC network/);
  await assert.rejects(
    submitCall(adena, net, holder, "OpenBoard", [1], node(net.chainId)),
    /Switch Adena/,
  );
  adena.GetAccount = async () => success({ chainId: net.chainId, address: other });
  await assert.rejects(
    submitCall(adena, net, holder, "OpenBoard", [1], node(net.chainId)),
    /account changed/,
  );
  assert.equal(signatures, 0);
  adena.GetAccount = async () => success({ chainId: net.chainId, address: holder });
  adena.DoContract = async () => ({ status: "failure", message: "User declined" });
  await assert.rejects(submitCall(adena, net, holder, "OpenBoard", [1], node(net.chainId)), /declined/);
});
test("confirmation retries missing hash, verifies inclusion, and reads contract result", async () => {
  let polls = 0;
  const fetcher = async (url) => {
    assert.equal(JSON.parse(url.searchParams.get("hash")), hash);
    if (++polls === 1)
      return {
        ok: true,
        json: async () => ({
          error: { message: "Internal error", data: "Could not find tx result for hash #ab" },
        }),
      };
    return fetchResult({
      height: "42",
      hash,
      tx_result: { ResponseBase: { Error: null, Data: Buffer.from("(3 uint64)").toString("base64") } },
    })();
  };
  assert.deepEqual(
    await confirmTransaction(
      net,
      Buffer.from(hash, "base64").toString("hex"),
      fetcher,
      async () => {},
      2,
    ),
    { height: "42", raw: "(3 uint64)" },
  );
  assert.equal(polls, 2);
});
test("confirmation distinguishes failed execution, wrong hash, and pending hash", async () => {
  await assert.rejects(
    confirmTransaction(
      net,
      hash,
      fetchResult({
        height: "42",
        hash,
        tx_result: { ResponseBase: { Error: {}, Log: "stale approval" } },
      }),
    ),
    /stale approval/,
  );
  await assert.rejects(
    confirmTransaction(net, hash, fetchResult({ height: "42", hash: "other", tx_result: {} })),
    /Incomplete/,
  );
  await assert.rejects(
    confirmTransaction(
      net,
      hash,
      async () => ({ ok: true, json: async () => ({ error: { message: "Could not find tx result" } }) }),
      async () => {},
      1,
    ),
    /still pending/,
  );
  assert.throws(() => hashForRPC("bogus"), /hash format/);
});
