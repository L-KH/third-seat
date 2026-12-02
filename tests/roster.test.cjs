const {test} = require("node:test");
const assert = require("node:assert/strict");
const {validAddress, validName, parseRoster, buildCalls, publish} = require("../web/roster.js");
const {submitCalls} = require("../web/live.js");

// Public addresses from evidence/local-chain.txt; test code performs no signing.
const ada = "g1v9egh6yeqaehnyqlyjmqkwxgkzx7d988vmw263";
const bo = "g1mkne4lkyuve8zfxuwpkm6av5e6mvhqd7lm7vqk";
const cy = "g1a3nc7mstpurrdql3ypaxl7t2mcqhlaa75gc82u";
const csv = `Letterpress,${ada}\nField Recording,${bo}\nBookbinding,${cy}`;
const draft = {id: 12, status: "draft", seats: [], organizer: ada};

test("sponsor sends exactly one test GNOT to each reviewed wallet after the empty-draft guard", async () => {
  const host = "g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5";
  const net = {chainId:"onyx-1", rpcUrl:"https://rpc.example", realmPath:"gno.land/r/demo/thirdseat"};
  const calls = buildCalls({...draft, organizer:host}, host, csv);
  let coins = "6000000ugnot", chain = net.chainId;
  const sent = [];
  const wallet = {
    GetAccount: async () => ({status:"success", data:{chainId:chain, address:host, coins}}),
    DoContract: async (tx) => { sent.push(tx); return {status:"success",data:{hash:"test-hash"}}; },
  };
  const rpc = async (url) => ({ok:true, json:async () => ({result:url.pathname === "/status" ?
    {node_info:{network:chain}} : {response:{ResponseBase:{Data:Buffer.from(JSON.stringify(coins)).toString("base64")}}}})});
  await submitCalls(wallet, net, host, calls, rpc, true);
  assert.deepEqual(sent[0].messages.slice(5).map(m => [m.type,m.value.from_address,m.value.to_address,m.value.amount]),
    [ada,bo,cy].map(to => ["/bank.MsgSend",host,to,"1000000ugnot"]));
  assert.equal(sent[0].messages[0].value.func, "AssertEmptyDraft");
  assert.equal(sent[0].messages[4].value.func, "OpenBoard");
  await assert.rejects(submitCalls(wallet, net, host, calls.slice(1), rpc, true), /Sponsorship/);
  await assert.rejects(submitCalls(wallet, net, host, buildCalls({...draft,organizer:host},host,csv.replace(ada,host)), rpc, true), /Sponsorship/);
  coins = "3000000ugnot";
  await assert.rejects(submitCalls(wallet, net, host, calls, rpc, true), /plus the network fee/);
  chain = "gnoland-1";
  await assert.rejects(submitCalls(wallet, {...net,chainId:chain}, host, calls, rpc, true), /Sponsorship/);
  assert.equal(sent.length,1);
});

test("accepts public Gno addresses and rejects corrupted checksums, casing and wallet prefixes", () => {
  assert.ok([ada, bo, cy].every(validAddress));
  for (const bad of [ada.slice(0, -1) + "q", ada.toUpperCase(), ada.replace("g1","a1"), ada.slice(1), ada + " ", 12]) {
    assert.equal(validAddress(bad), false);
  }
});

test("uses the realm's UTF-8 byte limit, permitted punctuation and decimal digits", () => {
  for (const good of [" Café & Doors (2) ", "美術 ٣", "A's - a.b,c", "é".repeat(40)]) assert.ok(validName(good));
  for (const bad of ["", "  ", "é".repeat(41), "A/B", "🎨", "A\tB", "e\u0301", null]) assert.equal(validName(bad), false);
});

test("preserves quoted CSV commas and spreadsheet tabs and supports CRLF, BOM and optional headings", () => {
  const text = `\uFEFFWorkshop,Address\r\n\r\n"Print, Ink", ${ada}\r\n"Print, Ink"\t${bo}\r\n`;
  assert.deepEqual(parseRoster(text), {rows: [
    {line:3,label:"Print, Ink",address:ada},
    {line:4,label:"Print, Ink",address:bo}
  ], errors:[]});
});

test("shows duplicate line numbers and actionable failures for invalid names, extra fields and short rosters", () => {
  const issues = parseRoster(` \nArt,${ada}\nPaint,${ada}\nDraw!,broken\nPrint, Ink,${bo}`).errors.join(" ");
  assert.match(issues, /Line 3 repeats the wallet on line 2/);
  assert.match(issues, /Line 4.*workshop name/);
  assert.match(issues, /Line 4 needs a complete lowercase/);
  assert.match(issues, /Line 5 needs two columns/);
  assert.match(parseRoster(`Art,${ada}`).errors.join(" "), /2 and 32/);
  assert.match(parseRoster("x".repeat(16385)).errors.join(" "), /16,384/);
  const maxRows = Array.from({length:32}, (_,i) => `Art ${i+1},${ada}`);
  assert.doesNotMatch(parseRoster(maxRows.join("\n")).errors.join(" "), /between 2 and 32/);
  assert.match(parseRoster(maxRows.concat(maxRows[0]).join("\n")).errors.join(" "), /between 2 and 32/);
});

test("only builds the reviewed ordered allocations for a fresh empty draft and its organizer", () => {
  assert.deepEqual(buildCalls(draft, ada, csv), [
    {func:"AssertEmptyDraft",args:["12"]},
    {func:"AddSeat",args:["12","Letterpress",ada]},
    {func:"AddSeat",args:["12","Field Recording",bo]},
    {func:"AddSeat",args:["12","Bookbinding",cy]},
    {func:"OpenBoard",args:["12"]}
  ]);
  assert.throws(() => buildCalls(draft, bo, csv), /wallet that created/);
  assert.throws(() => buildCalls({...draft, seats:[{}]}, ada, csv), /empty draft/);
  assert.throws(() => buildCalls({...draft, status:"open"}, ada, csv), /empty draft/);
  assert.throws(() => buildCalls({...draft, id:-1}, ada, csv), /board number/);
  assert.throws(() => buildCalls(draft, ada, csv.replace(bo,ada)), /repeats/);
});

test("submits all reviewed calls once and blocks changing board data before submission", async () => {
  const sent = [];
  const payload = {text:csv, boardId:12, organizer:ada, loadBoard:async id => { assert.equal(id,12); return draft; },
    sendCalls:async calls => { sent.push(calls); return "mock-receipt"; }};
  assert.equal(await publish(payload),"mock-receipt");
  assert.deepEqual(sent,[buildCalls(draft,ada,csv)]);
  for (const changed of [{...draft,id:13},{...draft,seats:[{}]},{...draft,organizer:bo}]) {
    await assert.rejects(publish({...payload, loadBoard:async () => changed}));
  }
  assert.equal(sent.length,1);
});

test("the organizer's exact roster becomes one Adena request with no attached coins", async () => {
  const net = {chainId:"onyx-1", rpcUrl:"https://rpc.example", realmPath:"gno.land/r/demo/thirdseat"};
  const requests = [];
  let chain = net.chainId;
  let account = {chainId:net.chainId, address:ada, coins:"1000ugnot"};
  const wallet = {
    GetAccount:async () => ({status:"success",data:account}),
    DoContract:async tx => {
      requests.push(tx);
      return {status:"success", data:{hash:"test-hash",checkTx:{},deliverTx:{}}};
    }
  };
  const rpc = async () => ({ok:true, json:async () => ({result:{node_info:{network:chain}}})});
  const payload = {text:csv, boardId:12, organizer:ada, loadBoard:async () => draft,
    sendCalls:calls => submitCalls(wallet,net,ada,calls,rpc)};
  assert.equal(await publish(payload),"test-hash");
  assert.deepEqual(requests[0].messages, buildCalls(draft,ada,csv).map(({func,args}) => ({
    type:"/vm.m_call", value:{caller:ada,send:"",pkg_path:net.realmPath,func,args}
  })));
  assert.deepEqual(requests[0].networkInfo,{chainId:net.chainId,rpcUrl:net.rpcUrl});
  account = {...account,address:bo};
  await assert.rejects(publish(payload), /account changed/);
  account = {...account,address:ada,chainId:"different-chain"};
  await assert.rejects(publish(payload), /Switch Adena/);
  account = {...account,chainId:net.chainId};
  chain = "different-chain";
  await assert.rejects(publish(payload), /RPC network/);
  assert.equal(requests.length,1);
});
