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
test("first-time wallet adds missing Onyx, verifies the switch, and respects a declined prompt", async () => {
  const {connectWallet} = require("../web/live.js");
  let chain = "gnoland-1", added = false, decline = false;
  const steps = [];
  const wallet = {
    AddEstablish: async () => ({status:"failure",type:"ALREADY_CONNECTED"}),
    GetNetwork: async () => success({chainId:chain}),
    GetAccount: async () => success({chainId:chain,address:holder}),
    SwitchNetwork: async (id) => {
      steps.push("switch");
      if (decline) return {status:"failure",type:"SWITCH_NETWORK_REJECTED",message:"User declined"};
      if (!added) return {status:"failure",type:"UNADDED_NETWORK"};
      chain = id; return success({});
    },
    AddNetwork: async (params) => {
      assert.deepEqual(params,{chainId:net.chainId,rpcUrl:net.rpcUrl,chainName:"Gno Onyx Testnet"});
      steps.push("add"); added = true; return success({});
    },
  };
  assert.equal((await connectWallet(wallet,net,node(net.chainId))).address,holder);
  assert.deepEqual(steps,["switch","add","switch"]);
  await connectWallet(wallet,net,node(net.chainId));
  assert.equal(steps.length,3);
  chain = "gnoland-1"; decline = true;
  await assert.rejects(connectWallet(wallet,net,node(net.chainId)), /declined/);
  assert.deepEqual(steps,["switch","add","switch","switch"]);
  await assert.rejects(connectWallet(wallet,net,node("other")), /does not match/);
  assert.equal(steps.length,4);
});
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

const {
  deskLink,
  admissionExpression,
  readCommand,
  selectRecorded,
  recordedAdmission,
  ugnotBalance,
  submitCalls,
} = require("../web/live.js");
test("all six bundled board snapshots agree with their fifty-four independent admission reads", () => {
  const feed = require("../web/evidence/local-run.json");
  const names = ["issued", "consented", "withdrawn", "reoffered", "settled", "redeemed"];
  assert.deepEqual(
    feed.stages.map((s) => s.key),
    names,
  );
  for (const key of names) {
    const { stage, board } = selectRecorded(feed, feed.boardId, key);
    assert.equal(stage.admissions.length, 9);
    for (const seat of board.seats)
      for (const address of Object.values(feed.actors)) {
        const expected =
          seat.owner !== address ? "WRONG HOLDER" : seat.redeemed ? "CHECKED IN" : "READY";
        assert.equal(recordedAdmission(stage, seat.id, address), expected, key + " seat " + seat.id);
      }
  }
});
test("share links isolate roles, credential and recorded stage, removing unrelated query fields", () => {
  const source = "https://example.test/event/live.html?board=99&address=secret&tag=session#other";
  const venue = new URL(deskLink(source, { board: 3, view: "door" }));
  assert.equal(venue.search, "?board=3&view=door");
  const credential = new URL(
    deskLink(source, {
      board: 3,
      view: "door",
      recorded: true,
      stage: "settled",
      seat: 2,
      address: holder,
    }),
  );
  assert.equal(credential.searchParams.get("address"), holder);
  assert.equal(credential.searchParams.get("stage"), "settled");
  assert.equal(credential.searchParams.get("mode"), "recorded");
  const boardUrl = new URL(deskLink(credential, { board: 3, seat: 2, address: holder }));
  assert.equal(boardUrl.search, "?board=3");
});
test("door query uses an explicit Gno address and puts the gnokey module after flags", () => {
  const expr = admissionExpression(3, 1, holder);
  assert.equal(expr, 'Admission(3,1,address("' + holder + '"))');
  assert.throws(() => admissionExpression(3, 1, '")'), /credential/);
  assert.equal(
    readCommand(net, net.realmPath, expr),
    "gnokey query -remote '" + net.rpcUrl + "' -data '" + net.realmPath + "." + expr + "' vm/qeval",
  );
});
test("Check-in verification handles Gno booleans as booleans only", () => {
  assert.equal(parseValue("(true bool)"), true);
  assert.equal(parseValue("(false bool)"), false);
  assert.throws(() => parseValue("(0 bool)"), /boolean/);
});
test("recording only returns observed door reads and rejects wrong chain kind or absent stage", () => {
  const stage = {
    key: "settled",
    hash,
    height: 27,
    board,
    admissions: [{ seat: 1, address: holder, result: "READY" }],
  };
  const feed = { schemaVersion: 1, network: { kind: "local" }, boardId: 1, stages: [stage] };
  assert.deepEqual(selectRecorded(feed, 1, "settled").board, board);
  assert.equal(recordedAdmission(stage, 1, holder), "READY");
  assert.equal(recordedAdmission(stage, 1, other), "UNRECORDED");
  assert.throws(() => selectRecorded(feed, 1, "redeemed"), /incomplete/);
  assert.throws(
    () => selectRecorded({ ...feed, network: { kind: "onyx" } }, 1, "settled"),
    /unavailable/,
  );
});
test("funding states distinguish missing information, other coins and Onyx ugnot", () => {
  assert.equal(ugnotBalance({}), null);
  assert.equal(ugnotBalance({ coins: "13ugnot" }), "13");
  assert.equal(ugnotBalance({ status: "IN_ACTIVE" }), "0");
  assert.equal(ugnotBalance({ coins: "8utan" }), "0");
  assert.equal(ugnotBalance({ coins: [{ denom: "ugnot", amount: "1850" }] }), "1850");
});
test("an unfunded account cannot initiate a wallet signature and a batch stays one request", async () => {
  let sent = [];
  const account = { chainId: net.chainId, address: holder, coins: "0ugnot" };
  const wallet = {
    GetAccount: async () => success(account),
    DoContract: async (req) => {
      sent.push(req);
      return success({ hash });
    },
  };
  const calls = [
    { func: "AssertEmptyDraft", args: ["1"] },
    { func: "AddSeat", args: ["1", "Bookbinding", holder] },
    { func: "OpenBoard", args: ["1"] },
  ];
  let liveCoins = "";
  const balanceRPC = (url) => url.pathname === "/status" ? node(net.chainId)() :
    fetchResult({response:{ResponseBase:{Data:Buffer.from(JSON.stringify(liveCoins)).toString("base64")}}})();
  await assert.rejects(submitCalls(wallet, net, holder, calls, balanceRPC), /Fund/);
  assert.equal(sent.length, 0);
  liveCoins = "300000ugnot"; // Sponsorship landed while Adena still reports zero.
  assert.equal(await submitCalls(wallet, net, holder, calls, balanceRPC), hash);
  assert.equal(sent.length, 1);
  assert.deepEqual(
    sent[0].messages.map((m) => m.value.func),
    calls.map((c) => c.func),
  );
});

test("public fixture names and receipts are scoped by chain, registry, consumer and event organizer", () => {
  const { publishedRun, receiptUrl } = require("../web/live.js");
  const proof = require("../web/evidence/onyx.json");
  const network = {
    chainId: proof.network.chainId,
    rpcUrl: proof.network.rpcUrl,
    realmPath: proof.registry,
    doorPath: proof.door,
  };
  const publicBoard = { id: 1, organizer: proof.registry.split("/")[2] };
  const fixture = publishedRun(network, publicBoard, proof);
  assert.equal(fixture.actors.Cy, proof.actors.Cy);
  assert.deepEqual(fixture.offers.map(({ actor, from, to }) => [actor, from, to]), [
    ["Ada", 1, 2], ["Bo", 2, 3], ["Cy", 3, 1],
  ]);
  assert.equal(publishedRun(network, { ...publicBoard, id: 2 }, proof), null);
  const broken = structuredClone(proof);
  broken.transactions.find((tx) => tx.signer === "ada").hash = "invalid";
  assert.deepEqual(publishedRun(network, publicBoard, broken).offers.map((offer) => offer.actor), ["Bo", "Cy"]);
  assert.equal(fixture.settle.height, 1526227);
  assert.equal(fixture.redeem.height, 1526228);
  const link = new URL(receiptUrl(network, fixture.settle.hash));
  assert.equal(JSON.parse(link.searchParams.get("hash")), hashForRPC(fixture.settle.hash));
  assert.equal(publishedRun(network, { ...publicBoard, organizer: holder }, proof), null);
  assert.equal(publishedRun({ ...network, chainId: "gnoland-1" }, publicBoard, proof), null);
  assert.equal(publishedRun({ ...network, doorPath: "other" }, publicBoard, proof), null);
  assert.equal(publishedRun({ ...network, realmPath: "other" }, publicBoard, proof), null);
});
