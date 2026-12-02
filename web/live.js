"use strict";
(() => {
  const addressPattern = /^g1[023456789acdefghjklmnpqrstuvwxyz]{38}$/;
  const positive = (n) => /^[1-9]\d*$/.test(String(n)) && Number.isSafeInteger(Number(n));
  function fail(msg) {
    throw new Error(msg);
  }
  const encode = (s) =>
    btoa(Array.from(new TextEncoder().encode(s), (b) => String.fromCharCode(b)).join(""));
  const decode = (s) => new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
  async function rpc(net, method, params = {}, fetcher = fetch) {
    const url = new URL(method, net.rpcUrl.replace(/\/?$/, "/"));
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, JSON.stringify(value));
    const res = await fetcher(url, { cache: "no-store", signal: AbortSignal.timeout(15000) });
    if (!res.ok) fail("RPC returned HTTP " + res.status + ".");
    const body = await res.json();
    if (body.error) fail([body.error.message, body.error.data].filter(Boolean).join(" · "));
    return body.result ?? fail("Missing RPC result.");
  }
  function readBase(base) {
    if (!base) fail("Missing chain response.");
    if (base.Error || base.error || Number(base.code ?? base.Code ?? 0) !== 0)
      fail(
        base.Log || base.log || JSON.stringify(base.Error || base.error || "Chain refused the request."),
      );
    return base.Data ?? base.data;
  }
  function parseValue(raw) {
    const m = raw.trim().match(/^\(([\s\S]+) (string|bool|u?int(?:8|16|32|64)?)\)$/);
    if (!m) fail("Unexpected Gno return type.");
    if (m[2] === "string") return JSON.parse(m[1]);
    if (m[2] === "bool") {
      if (m[1] === "true") return true;
      if (m[1] === "false") return false;
      fail("Invalid chain boolean.");
    }
    if (!/^\d+$/.test(m[1]) || !Number.isSafeInteger(Number(m[1]))) fail("Invalid chain integer.");
    return Number(m[1]);
  }
  async function evaluate(net, path, expression, fetcher) {
    const result = await rpc(
      net,
      "abci_query",
      { path: "vm/qeval", data: encode(path + "." + expression) },
      fetcher,
    );
    const data = readBase(result.response?.ResponseBase ?? result.response);
    if (!data) fail("No query data returned.");
    return parseValue(decode(data));
  }
  async function verifyNetwork(net, fetcher) {
    const status = await rpc(net, "status", {}, fetcher);
    if (status.node_info?.network !== net.chainId)
      fail("RPC network does not match " + net.chainId + ".");
  }
  function findRings(seats) {
    const byId = new Map(seats.map((s) => [s.id, s])),
      done = new Set(),
      rings = [];
    for (const seat of seats) {
      if (done.has(seat.id)) continue;
      const path = [],
        at = new Map();
      let step = seat;
      while (step && !step.redeemed && step.wanted && !done.has(step.id) && !at.has(step.id)) {
        at.set(step.id, path.length);
        path.push(step.id);
        step = byId.get(step.wanted);
      }
      if (step && at.has(step.id)) {
        const ring = path.slice(at.get(step.id));
        if (ring.length >= 2) {
          const start = ring.indexOf(Math.min(...ring));
          const route = ring.slice(start).concat(ring.slice(0, start));
          rings.push({ route, revisions: route.map((id) => byId.get(id).revision) });
        }
      }
      path.forEach((id) => done.add(id));
    }
    return rings;
  }
  function parseSnapshot(text, id) {
    const b = JSON.parse(text);
    if (
      b.id !== id ||
      !["draft", "open", "closed"].includes(b.status) ||
      typeof b.title !== "string" ||
      !addressPattern.test(b.organizer) ||
      !Array.isArray(b.seats) ||
      b.seats.length > 32 ||
      !Number.isSafeInteger(b.settlements) ||
      b.settlements < 0 ||
      typeof b.lastRoute !== "string"
    )
      fail("Unexpected board snapshot.");
    b.seats.forEach((s, i) => {
      if (
        s.id !== i + 1 ||
        typeof s.label !== "string" ||
        !addressPattern.test(s.owner) ||
        !Number.isSafeInteger(s.wanted) ||
        s.wanted < 0 ||
        s.wanted > b.seats.length ||
        !Number.isSafeInteger(s.revision) ||
        s.revision < 0 ||
        typeof s.redeemed !== "boolean"
      )
        fail("Unexpected seat record.");
    });
    return b;
  }
  function deskLink(base, { board, view = "board", recorded = false, stage, seat, address } = {}) {
    const url = new URL(base);
    url.search = "";
    url.hash = "";
    if (recorded) url.searchParams.set("mode", "recorded");
    if (positive(board)) url.searchParams.set("board", board);
    if (["organizer", "door"].includes(view)) url.searchParams.set("view", view);
    if (recorded && stage) url.searchParams.set("stage", stage);
    if (view === "door" && positive(seat)) {
      url.searchParams.set("seat", seat);
      if (addressPattern.test(address)) url.searchParams.set("address", address);
    }
    return url.href;
  }
  function admissionExpression(board, seat, address) {
    if (!positive(board) || !positive(seat) || !addressPattern.test(address))
      fail("Invalid credential.");
    return "Admission(" + board + "," + seat + ",address(" + JSON.stringify(address) + "))";
  }
  function readCommand(network, path, expr) {
    // These values originate from our deployment config and typed query builders.
    // Single quotes preserve the address literal in both Bash and PowerShell.
    return "gnokey query -remote '" + network.rpcUrl + "' -data '" + path + "." + expr + "' vm/qeval";
  }
  const stageKeys = ["issued", "consented", "withdrawn", "reoffered", "settled", "redeemed"];
  function selectRecorded(feed, id, key) {
    if (
      feed?.schemaVersion !== 1 ||
      feed.network?.kind !== "local" ||
      feed.boardId !== id ||
      !Array.isArray(feed.stages) ||
      !stageKeys.includes(key)
    )
      fail("Recorded board or stage unavailable.");
    const stage = feed.stages.find((s) => s.key === key);
    if (!stage || !positive(stage.height) || !Array.isArray(stage.admissions) || !stage.hash)
      fail("The recorded stage is incomplete.");
    hashForRPC(stage.hash);
    return { stage, board: parseSnapshot(JSON.stringify(stage.board), id) };
  }
  function recordedAdmission(stage, seat, address) {
    return (
      stage.admissions.find((read) => read.seat === seat && read.address === address)?.result ??
      "UNRECORDED"
    );
  }
  function publishedRun(net, board, proof) {
    if (
      !net ||
      !board ||
      board.id !== 1 ||
      !proof ||
      net.chainId !== "onyx-1" ||
      proof.network?.chainId !== net.chainId ||
      proof.registry !== net.realmPath ||
      proof.door !== net.doorPath ||
      net.realmPath.split("/")[2] !== board.organizer ||
      !Array.isArray(proof.transactions)
    )
      return null;
    const actors = proof.actors;
    if (!actors || !["Ada", "Bo", "Cy"].every((n) => addressPattern.test(actors[n]))) return null;
    const settle = proof.transactions.find((t) => /^Settle 1 /.test(t.action));
    const redeem = proof.transactions.find((t) => /^RedeemAt 1 1 /.test(t.action));
    if (!settle || !redeem || !positive(settle.height) || !positive(redeem.height)) return null;
    try {
      hashForRPC(settle.hash);
      hashForRPC(redeem.hash);
    } catch {
      return null;
    }
    const offers = [];
    for (const [actor, from, to] of [["Ada", 1, 2], ["Bo", 2, 3], ["Cy", 3, 1]]) {
      const tx = proof.transactions.find((entry) =>
        entry.action === `Offer 1 ${from} ${to}` && entry.signer === actor.toLowerCase());
      if (!tx || !positive(tx.height) || tx.height >= settle.height) continue;
      try {
        hashForRPC(tx.hash);
        offers.push({ actor, from, to, tx });
      } catch {
        continue;
      }
    }
    return { actors, offers, settle, redeem };
  }
  function receiptUrl(net, hash) {
    const url = new URL("tx", net.rpcUrl.replace(/\/?$/, "/"));
    url.searchParams.set("hash", JSON.stringify(hashForRPC(hash)));
    return url.href;
  }
  function ugnotBalance(account) {
    if (Array.isArray(account.coins)) {
      const coin = account.coins.find((c) => c.denom === "ugnot");
      return coin && /^\d+$/.test(String(coin.amount)) ? String(coin.amount) : coin ? null : "0";
    }
    if (typeof account.coins === "string") {
      const match = account.coins.match(/(?:^|,\s*)(\d+)ugnot(?:,|$)/);
      if (match) return match[1];
      if (account.coins === "" || /^\d+[\w/-]+(,\s*\d+[\w/-]+)*$/.test(account.coins)) return "0";
    }
    return account.status === "IN_ACTIVE" ? "0" : null;
  }
  function walletData(response) {
    if (response?.status !== "success") fail(response?.message || "Adena did not approve the request.");
    return response.data;
  }
  async function walletAccount(adena, net) {
    if (!adena) fail("Adena is unavailable. Use the native realm or gnokey tools below.");
    const account = walletData(await adena.GetAccount());
    if (account?.chainId !== net.chainId) fail("Switch Adena to " + net.chainId + " and reconnect.");
    if (!addressPattern.test(account.address)) fail("Adena returned an invalid address.");
    return account;
  }
  async function connectWallet(adena, net, fetcher) {
    if (!adena) fail("Open this page in desktop Chrome with Adena installed, then reload it.");
    const connection = await adena.AddEstablish("Third Seat");
    if (connection?.type !== "ALREADY_CONNECTED") walletData(connection);
    const current = walletData(await (adena.GetNetwork ? adena.GetNetwork() : adena.GetAccount()));
    if (current?.chainId !== net.chainId) {
      if (net.chainId !== "onyx-1" || !adena.SwitchNetwork)
        fail("In Adena settings, choose " + net.chainId + ", then connect again.");
      await verifyNetwork(net, fetcher);
      let switched = await adena.SwitchNetwork(net.chainId);
      if (switched?.type === "UNADDED_NETWORK" && adena.AddNetwork) {
        const added = await adena.AddNetwork({chainId: net.chainId, rpcUrl: net.rpcUrl, chainName: "Gno Onyx Testnet"});
        if (added?.type !== "NETWORK_ALREADY_EXISTS") walletData(added);
        switched = await adena.SwitchNetwork(net.chainId);
      }
      if (switched?.type !== "REDUNDANT_CHANGE_REQUEST") walletData(switched);
    }
    return walletAccount(adena, net);
  }
  async function onyxBalance(net, address, fetcher) {
    if (net.chainId !== "onyx-1" || !addressPattern.test(address)) fail("Expected an Onyx wallet.");
    await verifyNetwork(net, fetcher);
    const {response} = await rpc(net, "abci_query", {path: "bank/balances/" + address}, fetcher);
    const data = readBase(response?.ResponseBase ?? response);
    if (!data) fail("Onyx did not return a balance. Try again.");
    const coins = JSON.parse(decode(data));
    const balance = ugnotBalance({coins});
    if (balance === null) fail("Onyx returned an unreadable balance. Try again.");
    return balance;
  }
  async function availableBalance(net, info, fetcher, minimum = 0n) {
    const cached = ugnotBalance(info);
    if (net.chainId === "onyx-1" && (cached === null ? minimum > 0n : BigInt(cached) <= minimum))
      return onyxBalance(net, info.address, fetcher);
    return cached;
  }
  async function submitCall(adena, net, expected, func, args, fetcher) {
    return submitCalls(adena, net, expected, [{ func, args }], fetcher);
  }
  async function submitCalls(adena, net, expected, calls, fetcher, sponsorPilot = false) {
    if (!expected) fail("Connect your wallet first.");
    await verifyNetwork(net, fetcher);
    const account = await walletAccount(adena, net);
    const caller = account.address;
    if (caller !== expected) fail("The active account changed. Reconnect before signing.");
    const funds = await availableBalance(net, account, fetcher, sponsorPilot ? 3000000n : 0n);
    if (funds === "0") fail("Fund this address with testnet ugnot before signing.");
    const messages = calls.map(({ func, args }) => ({
      type: "/vm.m_call",
      value: { caller, send: "", pkg_path: net.realmPath, func, args: args.map(String) },
    }));
    if (sponsorPilot) {
      const seats = calls.slice(1, -1);
      const boardId = calls[0]?.args[0];
      const owners = seats.map((s) => s.args[2]);
      if (net.chainId !== "onyx-1" || calls[0]?.func !== "AssertEmptyDraft" ||
          calls.at(-1)?.func !== "OpenBoard" || !positive(boardId) || calls.at(-1).args[0] !== boardId ||
          seats.length !== 3 || seats.some((s) => s.func !== "AddSeat" || s.args[0] !== boardId) ||
          new Set(owners).size !== 3 || owners.includes(caller) || owners.some((a) => !addressPattern.test(a)))
        fail("Sponsorship requires a new Onyx roster with three distinct attendee wallets.");
      if (funds !== null && BigInt(funds) <= 3000000n)
        fail("The organizer needs 3 test GNOT for attendees plus the network fee and storage deposit.");
      for (const to of owners) messages.push({
        type: "/bank.MsgSend", value: {from_address: caller, to_address: to, amount: "1000000ugnot"},
      });
    }
    const receipt = walletData(
      await adena.DoContract({
        messages,
        networkInfo: { chainId: net.chainId, rpcUrl: net.rpcUrl },
      }),
    );
    if (receipt?.checkTx) readBase(receipt.checkTx.ResponseBase ?? receipt.checkTx);
    if (receipt?.deliverTx) readBase(receipt.deliverTx.ResponseBase ?? receipt.deliverTx);
    if (!receipt?.hash) fail("Adena returned no hash. Check your wallet history before retrying.");
    return receipt.hash;
  }
  function hashForRPC(hash) {
    const hex = hash.replace(/^0x/i, "");
    if (/^[a-f\d]{64}$/i.test(hex))
      return btoa(String.fromCharCode(...hex.match(/../g).map((x) => parseInt(x, 16))));
    if (/^[A-Za-z0-9+/]{43}=$/.test(hash)) return hash;
    fail("Unexpected transaction hash format.");
  }
  async function confirmTransaction(
    net,
    hash,
    fetcher,
    wait = (ms) => new Promise((r) => setTimeout(r, ms)),
    attempts = 12,
  ) {
    const key = hashForRPC(hash);
    for (let i = 0; i < attempts; i++) {
      let tx;
      try {
        tx = await rpc(net, "tx", { hash: key }, fetcher);
      } catch (error) {
        if (!/could not find tx|tx .*not found|tx result.*not found/i.test(error.message)) throw error;
        if (i + 1 < attempts) await wait(1800);
        continue;
      }
      if (tx.hash !== key || !positive(tx.height) || !tx.tx_result)
        fail("Incomplete transaction receipt.");
      const data = readBase(tx.tx_result.ResponseBase ?? tx.tx_result);
      return { height: tx.height, raw: data ? decode(data) : "" };
    }
    fail("Confirmation is still pending. Check this hash before retrying.");
  }
  if (typeof module !== "undefined" && module.exports)
    module.exports = {
      rpc,
      evaluate,
      verifyNetwork,
      readBase,
      parseValue,
      parseSnapshot,
      findRings,
      submitCall,
      submitCalls,
      confirmTransaction,
      hashForRPC,
      deskLink,
      admissionExpression,
      readCommand,
      selectRecorded,
      recordedAdmission,
      ugnotBalance,
      connectWallet,
      onyxBalance,
      publishedRun,
      receiptUrl,
    };
  if (typeof document === "undefined") return;
  window.ThirdSeatClient = {
    evaluate,
    parseSnapshot,
    verifyNetwork,
    walletAccount,
    connectWallet,
    onyxBalance,
    submitCall,
    confirmTransaction,
    hashForRPC,
  };
  if (document.body?.dataset.page === "gate" || !document.getElementById("notice")) return;
  const el = (id) => document.getElementById(id);
  const net = window.THIRD_SEAT_NETWORK;
  function notice(message, type = "") {
    el("notice").hidden = false;
    el("notice").textContent = message;
    el("notice").dataset.type = type;
  }
  const params = new URL(location.href).searchParams;
  const recorded = params.get("mode") === "recorded";
  const role = ["organizer", "door"].includes(params.get("view")) ? params.get("view") : "board";
  const requestedStage = params.get("stage") || "settled";
  const newEvent = role === "organizer" && !recorded && params.get("new") === "1";
  if (!net && !recorded) {
    el("pending").hidden = false;
    el("preview-link").href = deskLink(location.href, {
      board: 1,
      view: role,
      stage: "settled",
      recorded: true,
    });
    notice("Public Onyx deployment is pending. The recorded desk below works without a wallet.");
    return;
  }
  const short = (value) => value.slice(0, 9) + "…" + value.slice(-5);
  const selected = new URL(location.href).searchParams.get("board");
  let currentId = positive(selected)
    ? Number(selected)
    : !recorded && !newEvent && selected === null && positive(net?.featuredBoard)
      ? Number(net.featuredBoard)
      : null;
  let board = null,
    account = "",
    busy = false,
    ready = false,
    doorRequest = 0;
  let balance = null,
    feed = null,
    stage = null,
    rosterEditor = null;
  let proofIndex;
  let scrollToProof = location.hash === "#public-proof";
  let credential = { seat: params.get("seat"), address: params.get("address") };
  const roleTitles = {
    board: [
      "Attendee board.",
      "Find your workshop, approve the exact seat you want, and settle a complete ring.",
    ],
    organizer: [
      "Organizer desk.",
      "Create a workshop board, assign the first seats, then send each group the right link.",
    ],
    door: [
      "Door register.",
      "Check the workshop and wallet against the separate admission realm. Venue staff can use this view without a wallet.",
    ],
  };
  el("headline").textContent = roleTitles[role][0];
  el("lede").textContent = roleTitles[role][1];
  if (recorded)
    el("lede").textContent = {
      board: "See who held each workshop seat at six points in one signed exchange.",
      organizer: "Follow the event roster from its first allocations to the venue handoff.",
      door: "Inspect the admission decisions returned by the independent door realm.",
    }[role];
  el("context").textContent = recorded
    ? "Evidence / Recorded local chain"
    : net.chainId + " / Event desk";
  document.title = roleTitles[role][0].replace(/\.$/, "") + " · Third Seat";
  function link(view, extra = {}) {
    return deskLink(location.href, {
      board: board?.id ?? currentId,
      view,
      recorded,
      stage: stage?.key ?? requestedStage,
      ...extra,
    });
  }
  function setRoles() {
    for (const view of ["board", "organizer", "door"]) {
      const item = el("role-" + view);
      item.href = link(view);
      if (view === role) item.setAttribute("aria-current", "page");
    }
  }
  async function copy(text) {
    if (text.startsWith("file:")) {
      el("copy-status").textContent =
        "This link belongs to a file on this computer. Open the hosted desk to copy a shareable link.";
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      el("copy-status").textContent = "Copied to clipboard.";
    } catch {
      el("copy-status").textContent = "Select and copy: " + text;
    }
  }
  function textNode(tag, value, cls) {
    const node = document.createElement(tag);
    node.textContent = value;
    if (cls) node.className = cls;
    return node;
  }
  function options(select, seats) {
    select.replaceChildren(...seats.map((s) => new Option("#" + s.id + " · " + s.label, s.id)));
  }
  function mySeat() {
    return board?.seats.find((s) => s.owner === account);
  }
  function controls() {
    const enabled = !recorded && !busy && ready && balance !== "0",
      mine = mySeat(),
      admin = account && account === board?.organizer;
    el("connect").disabled = busy || !ready;
    el("refresh").disabled = busy;
    el("lookup").querySelector("button").disabled = busy;
    el("create").querySelector("button").disabled = !enabled || !account;
    el("roster").hidden = !(admin && board.status === "draft");
    el("close-tools").hidden = !(admin && board.status === "open");
    el("open-board").disabled = !enabled || !board || board.seats.length < 2;
    el("close-board").disabled = !enabled;
    el("add").querySelector("button").disabled = !enabled || !board || board.seats.length >= 32;
    el("holder-panel").hidden = recorded || role !== "board" || !mine || board.status === "draft";
    el("withdraw").disabled = !enabled || !mine?.wanted || board?.status !== "open" || mine.redeemed;
    el("want").disabled = !enabled || !mine || mine.redeemed ||
      board?.status !== "open" || el("want").options.length <= 1;
    el("offer").querySelector("button").disabled =
      !enabled || !mine || mine.redeemed || board?.status !== "open" ||
      !el("want").value || Number(el("want").value) === mine.wanted;
    el("check-door").querySelector("button").disabled = busy || !ready;
    el("rings")
      .querySelectorAll("button")
      .forEach((b) => (b.disabled = !enabled || !account));
    rosterEditor?.setContext({ board, account, ready: ready && balance !== "0", busy, recorded });
  }
  function organizerView() {
    el("organizer").hidden = role !== "organizer";
    if (role !== "organizer") return;
    const mine = account && account === board?.organizer;
    const draft = board?.status === "draft";
    el("create-box").hidden = recorded;
    el("create-box").open = !mine;
    el("create-label").textContent = mine ? "Start another board" : "New board";
    el("organizer-guide").hidden = !recorded;
    el("organizer-title").textContent = recorded
      ? "Follow the handoff."
      : mine && draft
        ? "Prepare your roster."
        : mine
          ? "Your board is " + board.status + "."
          : "Start a workshop board.";
    el("organizer-next").textContent = recorded
      ? "Inspect the recorded roster and each signed step. Share the attendee board and the separate door register below."
      : mine && draft
        ? "Paste the workshop names and wallet addresses. Review the allocations before you sign."
        : mine
          ? "Send attendees their board and venue staff the door link. Each link opens the current roster."
          : account
            ? "Name your event. Once your first transaction confirms, allocate seats to attendee wallets."
            : "Connect the wallet that will manage the event. You can prepare a roster before connecting.";
    el("roster-count").textContent = (board?.seats.length || 0) + " of 32 seats allocated";
    if (recorded && stage) {
      const next = stageKeys[(stageKeys.indexOf(stage.key) + 1) % stageKeys.length];
      el("next-stage").href = link(role, { stage: next });
      el("next-stage").textContent = "Inspect " + next + " roster →";
    }
  }
  function walletView() {
    el("wallet").hidden = recorded || role === "door";
    el("setup").hidden = recorded || role === "door" || (!!account && balance !== "0");
    if (recorded || role === "door") return;
    el("copy-wallet").hidden = !account;
    el("copy-balance").hidden = !account;
    el("setup-title").textContent =
      balance === "0" && account
        ? "Fund your testnet wallet."
        : role === "organizer"
          ? "Connect your organizer wallet."
          : "Connect to sign for your seat.";
    el("funding").textContent =
      balance === "0" && account
        ? "Your wallet is empty. If the organizer is funding your seat, wait for the board to open. Otherwise use the testnet faucet. Reconnect after funding."
        : "Connect Adena to " + net.chainId + ". You'll be asked to approve a network change if needed. Reading the board is free.";
    el("faucet").hidden = net.chainId !== "onyx-1";
  }
  function render() {
    el("account").textContent = account ? short(account) : "Wallet disconnected";
    el("account").title = account;
    el("connect").textContent = account ? "Reconnect wallet" : "Connect Adena";
    el("board").hidden = !board;
    setRoles();
    organizerView();
    walletView();
    el("door").hidden = role !== "door" || !board?.seats.length;
    el("seats").hidden = role === "door";
    el("sharing").hidden = role === "door";
    el("native").hidden = recorded;
    el("rings").hidden = role !== "board";
    el("seats").replaceChildren();
    el("rings").replaceChildren();
    el("public-proof").hidden = true;
    el("proof-links").replaceChildren();
    el("proof-offers").replaceChildren();
    el("proof-retry").hidden = !(proofIndex === null && board?.id === 1 && role === "board");
    el("door-result").textContent = "";
    doorRequest++;
    const expr = board ? "Snapshot(" + board.id + ")" : "BoardCount()";
    if (!recorded) el("cli").textContent = readCommand(net, net.realmPath, expr);
    if (board) {
      const known = recorded ? null : publishedRun(net, board, proofIndex);
      const actors = feed?.actors || known?.actors;
      if (known && role === "board") {
        function proofLink(text, href, container = el("proof-links")) {
          const a = textNode("a", text);
          a.href = href;
          if (new URL(href).origin !== location.origin) {
            a.target = "_blank";
            a.rel = "noopener noreferrer";
          }
          container.append(a);
        }
        el("public-proof").hidden = false;
        for (const {actor, from, to, tx} of known.offers) {
          const origin = board.seats[from - 1], destination = board.seats[to - 1];
          if (!origin || !destination) continue;
          const row = document.createElement("li");
          row.append(textNode("strong", actor), textNode("span", origin.label + " → " + destination.label));
          proofLink("Approval · block " + tx.height, receiptUrl(net, tx.hash), row);
          el("proof-offers").append(row);
        }
        proofLink("Settlement · block " + known.settle.height, receiptUrl(net, known.settle.hash));
        proofLink("Holder check-in · block " + known.redeem.height, receiptUrl(net, known.redeem.hash));
        proofLink("Verify Cy at the door →", link("door", { seat: 1, address: known.actors.Cy }));
        if (scrollToProof) {
          scrollToProof = false;
          requestAnimationFrame(() => el("public-proof").scrollIntoView({block:"center"}));
        }
      }
      el("board-id").value = board.id;
      el("board-tag").textContent = "Board " + board.id + " / " + board.status;
      el("board-title").textContent = board.title;
      const connectedHolder = role === "board" && !!mySeat() && !recorded;
      el("staff-link").hidden = connectedHolder;
      el("share-door").hidden = connectedHolder;
      el("staff-link").href = link("door");
      el("holder-link").href = link("board");
      el("board-meta").textContent =
        board.seats.length +
        " seats · " +
        board.settlements +
        (board.settlements === 1 ? " settled ring · Organizer " : " settled rings · Organizer ") +
        short(board.organizer) +
        (board.lastRoute ? " · Last route " + board.lastRoute.split(",").join(" → ") : "");
      for (const s of board.seats) {
        const card = textNode("article", "", "ticket");
        card.append(
          textNode("span", "SEAT " + String(s.id).padStart(2, "0"), "eyebrow"),
          textNode("h3", s.label),
        );
        const alias = actors
          ? Object.entries(actors).find(([, address]) => address === s.owner)?.[0]
          : null;
        const owner = textNode(
          "span",
          (alias ? alias + " · " : "") + short(s.owner) + (s.owner === account ? " · You" : ""),
          "addr",
        );
        owner.title = s.owner;
        if (recorded) {
          const print = {
            Letterpress: "letterpress",
            "Field Recording": "field-recording",
            Bookbinding: "bookbinding",
          }[s.label];
          if (print) {
            const image = document.createElement("img");
            image.src = "assets/" + print + ".png";
            image.alt = "";
            image.className = "ticket-print";
            card.prepend(image);
          }
        }
        card.append(
          owner,
          textNode(
            "p",
            s.redeemed
              ? "Checked in"
              : s.wanted
                ? "Wants #" + s.wanted + " · " + board.seats[s.wanted - 1].label
                : "Holding this seat",
          ),
        );
        if (connectedHolder && s.owner === account && board.status !== "draft") {
          const showSeat = textNode("a", "Show my seat details →", "ticket-link");
          showSeat.href = "#my-seat";
          card.append(showSeat);
        } else if (!connectedHolder) {
          const lookup = textNode("a", recorded ? "Inspect recorded door result →" : "Read door status →", "ticket-link");
          lookup.href = link("door", { seat: s.id, address: s.owner });
          card.append(lookup);
        }
        el("seats").append(card);
      }
      options(el("door-seat"), board.seats);
      if (positive(credential.seat) && board.seats.some((s) => s.id === Number(credential.seat)))
        el("door-seat").value = credential.seat;
      if (addressPattern.test(credential.address)) el("door-address").value = credential.address;
      updateDoorLink();
      const mine = mySeat();
      if (mine) {
        el("my-seat").textContent = "Board " + board.id + " · Seat " + mine.id + " · " + mine.label;
        el("holder-arrival-title").textContent = mine.redeemed ? "Already checked in" : "At the venue";
        el("holder-arrival").textContent = mine.redeemed
          ? "This seat has been spent. Staff can check the result on their station."
          : "Show staff your board and seat number. Scan the fresh QR code they display, or open the attendee link they give you on your wallet device. Match the six characters on both screens, then sign. Staff will see “Admit one” on their station.";
        options(
          el("want"),
          board.seats.filter((s) => s.id !== mine.id && !s.redeemed),
        );
        const want = el("want");
        const available = want.options.length > 0;
        want.add(new Option(available ? "Choose a destination seat" : "No available destination seats", ""), 0);
        want.options[0].disabled = true;
        want.value = String(mine.wanted || "");
        if (want.selectedIndex < 0) want.selectedIndex = 0;
        let approval = "You have not approved an exchange.";
        if (board.status !== "open") approval = "This board is closed to exchanges.";
        else if (mine.redeemed) approval = "You have already checked in.";
        else if (mine.wanted) {
          const target = board.seats[mine.wanted - 1];
          approval = "Current approval: #" + target.id + " · " + target.label + ".";
          if (target.redeemed) approval += " Its holder has already checked in. Change or withdraw this approval.";
        }
        el("offer-status").textContent = approval;
      }
      if (board.status === "open" && role === "board") {
        const rings = findRings(board.seats);
        el("rings").append(textNode("h3", "Exchange rings"));
        if (!rings.length)
          el("rings").append(textNode("p", "No complete ring of approvals yet.", "minor"));
        for (const ring of rings) {
          if (recorded) {
            el("rings").append(
              textNode(
                "p",
                "Recorded approvals · " +
                  ring.route
                    .concat(ring.route[0])
                    .map((i) => "#" + i)
                    .join(" → "),
              ),
            );
            continue;
          }
          const settle = textNode(
            "button",
            "Settle " +
              ring.route
                .concat(ring.route[0])
                .map((i) => "#" + i)
                .join(" → "),
          );
          settle.type = "button";
          settle.addEventListener("click", () =>
            sign("Settle", [board.id, ring.route.join(","), ring.revisions.join(",")]),
          );
          el("rings").append(settle);
        }
      }
    }
    controls();
  }
  async function refresh(requested = currentId) {
    ready = false;
    controls();
    try {
      await verifyNetwork(net);
      const count = await evaluate(net, net.realmPath, "BoardCount()");
      if (!Number.isSafeInteger(count) || count < 0) fail("Invalid board count.");
      let next = null;
      if (requested != null && (!positive(requested) || requested > count))
        fail("Board " + requested + " does not exist. The chain has " + count + " boards.");
      if (count && (requested != null || !newEvent)) {
        const id = requested || count;
        next = parseSnapshot(await evaluate(net, net.realmPath, "Snapshot(" + id + ")"), id);
      }
      if (proofIndex == null && next?.id === 1 && net.chainId === "onyx-1" && location.protocol !== "file:") {
        try {
          const res = await fetch("evidence/onyx.json", { signal: AbortSignal.timeout(4000) });
          proofIndex = res.ok ? await res.json() : null;
        } catch {
          proofIndex = null;
        }
      }
      currentId = next?.id ?? null;
      board = next;
      ready = true;
      el("live-recovery").hidden = true;
      el("total").textContent = count + (count === 1 ? " board" : " boards") + " on chain";
      const url = new URL(location.href);
      if (currentId) {
        url.searchParams.set("board", currentId);
        url.searchParams.delete("new");
      }
      else url.searchParams.delete("board");
      if (location.protocol !== "file:") history.replaceState(null, "", url);
      render();
    } catch (error) {
      el("live-recovery").hidden = false;
      board = null;
      currentId = requested;
      el("total").textContent = "";
      render();
      throw error;
    }
  }
  async function guarded(work) {
    if (busy) return;
    busy = true;
    controls();
    try {
      await work();
    } catch (error) {
      notice(error.message || String(error), "error");
    } finally {
      busy = false;
      controls();
    }
  }
  function sign(func, args, submit) {
    if (recorded) return;
    return guarded(async () => {
      notice("Review " + func + " in Adena.");
      const hash = submit ? await submit() : await submitCall(window.adena, net, account, func, args);
      el("receipt-url").href = receiptUrl(net, hash);
      el("receipt").hidden = false;
      notice("Awaiting confirmation · " + hash);
      let receipt;
      try {
        receipt = await confirmTransaction(net, hash);
      } catch (error) {
        fail(error.message + " Hash " + hash);
      }
      const confirmed = func + " confirmed in block " + receipt.height + " · " + hash;
      let target = currentId;
      if (func === "CreateBoard") {
        const m = receipt.raw.match(/\((\d+) uint64\)/);
        target = m && positive(m[1]) ? Number(m[1]) : null;
      }
      try {
        await refresh(target);
      } catch (error) {
        fail(confirmed + ". Refresh failed. " + error.message);
      }
      if (func === "CreateBoard" && target === null) {
        const last = board?.id;
        board = null;
        currentId = null;
        render();
        el("board-id").value = "";
        notice(
          confirmed +
            ". The RPC did not return the new board number. Inspect the transaction or native realm, then load that board. Latest board number: " +
            (last ?? "unknown") +
            ".",
        );
        return;
      }
      if (func === "AddSeat") {
        el("add").reset();
        el("add").elements.label.focus();
      }
      notice(confirmed, "ok");
    });
  }
  el("online").hidden = false;
  el("live-tools").hidden = recorded;
  el("record-panel").hidden = !recorded;
  document.body.dataset.role = role;
  if (!recorded) {
    el("chain").textContent = net.chainId;
    el("realm-url").href = net.realmUrl;
    el("door-url").href = net.doorUrl;
  }
  if (role === "organizer" && window.ThirdSeatRoster) {
    rosterEditor = window.ThirdSeatRoster.mount(el("bulk-roster"), {
      allowSponsorship: !recorded && net?.chainId === "onyx-1",
      onPublish: ({ text, boardId, organizer, sponsorPilot }) =>
        sign("Publish roster", [], () =>
          window.ThirdSeatRoster.publish({
            text,
            boardId,
            organizer,
            loadBoard: async (id) =>
              parseSnapshot(await evaluate(net, net.realmPath, "Snapshot(" + id + ")"), id),
            sendCalls: (calls) => submitCalls(window.adena, net, organizer, calls, undefined, sponsorPilot),
          }),
        ),
    });
  }
  el("share-board").addEventListener("click", () => copy(link("board")));
  el("share-door").addEventListener("click", () => copy(link("door")));
  el("copy-cli").addEventListener("click", () => copy(el("cli").textContent));
  el("copy-wallet").addEventListener("click", () => copy(account));
  el("copy-balance").addEventListener("click", () => {
    if (addressPattern.test(account))
      copy("gnokey query -remote '" + net.rpcUrl + "' 'bank/balances/" + account + "'");
  });
  el("connect").addEventListener("click", () =>
    guarded(async () => {
      account = "";
      balance = null;
      render();
      const info = await connectWallet(window.adena, net);
      const freshBalance = await availableBalance(net, info);
      account = info.address;
      balance = freshBalance;
      el("door-address").value = account;
      render();
      notice("Connected to " + net.chainId + " with " + short(account) + ".", "ok");
    }),
  );
  const reload = (id) =>
    guarded(async () => {
      await refresh(id);
      if (!account && role !== "door" && window.adena) {
        try {
          const saved = sessionStorage.getItem("thirdseat.pilot." + net.chainId);
          if (saved) {
            const info = await walletAccount(window.adena, net);
            if (info.address === saved) {
              const freshBalance = await availableBalance(net, info);
              account = saved;
              balance = freshBalance;
              el("door-address").value = account;
              render();
            }
          }
        } catch { /* A different account or browser requires an explicit connection. */ }
      }
      notice(
        board
          ? "Board read from " + net.chainId + "."
          : newEvent ? "Create a new board for your event." : "No boards yet. Connect a wallet to create the first board.",
        "ok",
      );
    });
  el("refresh").addEventListener("click", () => reload(currentId));
  el("lookup").addEventListener("submit", (e) => {
    e.preventDefault();
    const id = el("board-id").value;
    if (positive(id)) {
      if (Number(id) !== currentId) {
        credential = {};
        el("door-address").value = "";
        const url = new URL(location.href);
        url.searchParams.delete("seat");
        url.searchParams.delete("address");
        if (location.protocol !== "file:") history.replaceState(null, "", url);
      }
      reload(Number(id));
    }
  });
  function onForm(id, work) {
    el(id).addEventListener("submit", (e) => {
      e.preventDefault();
      try {
        work(new FormData(e.currentTarget));
      } catch (error) {
        notice(error.message, "error");
      }
    });
  }
  function validName(value) {
    const name = String(value ?? "").trim();
    if (!name || new TextEncoder().encode(name).length > 80 || !/^[\p{L}\p{Nd} '.,&()-]+$/u.test(name))
      fail("Use a name of up to 80 bytes with letters, digits, spaces or simple punctuation.");
    return name;
  }
  onForm("create", (data) => sign("CreateBoard", [validName(data.get("title"))]));
  onForm("add", (data) => {
    const holder = data.get("holder").trim();
    if (!window.ThirdSeatRoster.validAddress(holder)) fail("Check the holder’s Gno address and paste it again.");
    sign("AddSeat", [board.id, validName(data.get("label")), holder]);
  });
  el("open-board").addEventListener("click", () => sign("OpenBoard", [board.id]));
  el("close-board").addEventListener("click", () => sign("CloseBoard", [board.id]));
  el("want").addEventListener("change", controls);
  onForm("offer", () => {
    if (!el("offer").querySelector("button").disabled)
      sign("Offer", [board.id, mySeat().id, el("want").value]);
  });
  el("withdraw").addEventListener("click", () => sign("Withdraw", [board.id, mySeat().id]));
  function clearDoor() {
    doorRequest++;
    el("door-result").textContent = "";
    credential = { seat: el("door-seat").value, address: el("door-address").value.trim() };
    updateDoorLink();
  }
  function updateDoorLink() {
    if (!board) return;
    if (recorded) {
      el("gate-link").hidden = stage?.key === "redeemed";
      el("gate-link").textContent = "Inspect the recorded check-in →";
      el("gate-link").href = link("door", {stage:"redeemed", seat:el("door-seat").value, address:el("door-address").value.trim()});
      return;
    }
    const gate = new URL("gate.html", location.href);
    gate.searchParams.set("board", board.id);
    gate.searchParams.set("seat", el("door-seat").value || "1");
    el("gate-link").href = gate.href;
    if (role === "door") {
      const seat = el("door-seat").value, address = el("door-address").value.trim();
      el("cli").textContent = positive(seat) && window.ThirdSeatRoster.validAddress(address)
        ? readCommand(net, net.doorPath, admissionExpression(board.id, seat, address))
        : readCommand(net, net.realmPath, "Snapshot(" + board.id + ")");
    }
  }
  el("door-address").addEventListener("input", clearDoor);
  el("door-seat").addEventListener("change", clearDoor);
  onForm("check-door", () => {
    const address = el("door-address").value.trim(),
      seat = Number(el("door-seat").value);
    if (!window.ThirdSeatRoster.validAddress(address) || !positive(seat)) fail("Check the seat number and paste the holder’s full Gno address again.");
    const req = ++doorRequest;
    guarded(async () => {
      el("door-result").textContent = "";
      const result = recorded
        ? recordedAdmission(stage, seat, address)
        : await evaluate(net, net.doorPath, admissionExpression(board.id, seat, address));
      if (req !== doorRequest) return;
      const guidance = {
        READY:
          "Open two-device check-in and create a fresh code for this seat. Have the holder scan it or open the attendee link. Admit them when your station displays “Admit one.”",
        "CHECKED IN": "This seat was already spent. A previously spent seat cannot grant another entry.",
        "WRONG HOLDER": "This address does not own the seat.",
        DRAFT: "The organizer has not opened this board.",
        "UNKNOWN SEAT": "This board has no matching seat.",
        UNRECORDED: "This address and seat were not queried at this moment in the local run.",
      };
      const recordedText = {
        READY: "The independent realm reported an unused seat for this address.",
        "CHECKED IN": "The independent realm reported that this seat had already been spent.",
        "WRONG HOLDER": "The independent realm rejected this address for the selected seat.",
        DRAFT: "The recorded board had not yet opened.",
        "UNKNOWN SEAT": "The realm reported no matching seat.",
        UNRECORDED: guidance.UNRECORDED,
      };
      el("door-result").textContent =
        (recorded ? "Recorded after block " + stage.height + " · " : "") +
        "Seat #" +
        seat +
        " · " +
        result +
        " — " +
        ((recorded ? recordedText : guidance)[result] ||
          "Unrecognized door response. Check the native realm.");
    });
  });
  async function showRecording(key) {
    if (!feed) {
      if (location.protocol === "file:") {
        el("record-recovery").hidden = false;
        fail("Open the local-run.json recording below, or serve the web folder over HTTP.");
      }
      const res = await fetch("evidence/local-run.json", { cache: "no-store" });
      if (!res.ok) fail("The signed recording could not be loaded. Open the rehearsal or retry.");
      feed = await res.json();
    }
    const chosen = selectRecorded(feed, currentId || feed.boardId, key);
    stage = chosen.stage;
    board = chosen.board;
    currentId = board.id;
    ready = true;
    el("record-recovery").hidden = true;
    el("stage").replaceChildren(
      ...feed.stages.map(
        (s) => new Option(s.key[0].toUpperCase() + s.key.slice(1) + " · block " + s.height, s.key),
      ),
    );
    el("stage").value = key;
    el("record-meta").textContent =
      stage.action + " · block " + stage.height + " · " + feed.network.chainId;
    el("record-hash").textContent = stage.hash;
    el("sample-actors").hidden = false;
    el("sample-actors").replaceChildren(textNode("span", "Recorded wallets"));
    for (const [name, address] of Object.entries(feed.actors)) {
      const b = textNode("button", name, "quiet");
      b.type = "button";
      b.addEventListener("click", () => {
        el("door-address").value = address;
        clearDoor();
      });
      el("sample-actors").append(b);
    }
    el("door-instructions").textContent =
      "Select a workshop and recorded wallet to inspect the independent realm’s reply at this moment.";
    el("check-btn").textContent = "Inspect recorded result";
    render();
    if (location.protocol !== "file:")
      history.replaceState(null, "", link(role, { seat: credential.seat, address: credential.address }));
    el("notice").hidden = true;
  }
  el("stage").addEventListener("change", () => guarded(() => showRecording(el("stage").value)));
  el("record-file").addEventListener("change", () =>
    guarded(async () => {
      const selectedFile = el("record-file").files[0];
      if (!selectedFile) return;
      if (selectedFile.size > 2 * 1024 * 1024)
        fail("Choose the recorded local-run.json file from this project.");
      feed = JSON.parse(await selectedFile.text());
      await showRecording(requestedStage);
    }),
  );
  render();
  if (selected !== null && !positive(selected)) {
    notice("This link has an invalid board number. Choose a positive board number.", "error");
    if (recorded) el("record-recovery").hidden = false;
  } else if (recorded)
    guarded(async () => {
      try {
        await showRecording(requestedStage);
      } catch (error) {
        el("record-recovery").hidden = false;
        throw error;
      }
    });
  else reload(currentId);
})();
