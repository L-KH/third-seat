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
    const m = raw.trim().match(/^\(([\s\S]+) (string|u?int(?:8|16|32|64)?)\)$/);
    if (!m) fail("Unexpected Gno return type.");
    if (m[2] === "string") return JSON.parse(m[1]);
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
  function walletData(response) {
    if (response?.status !== "success") fail(response?.message || "Adena did not approve the request.");
    return response.data;
  }
  async function walletAccount(adena, net) {
    if (!adena) fail("Adena is unavailable. Use the native realm or gnokey tools below.");
    const account = walletData(await adena.GetAccount());
    if (account?.chainId !== net.chainId) fail("Switch Adena to " + net.chainId + " and reconnect.");
    if (!addressPattern.test(account.address)) fail("Adena returned an invalid address.");
    return account.address;
  }
  async function submitCall(adena, net, expected, func, args, fetcher) {
    if (!expected) fail("Connect your wallet first.");
    await verifyNetwork(net, fetcher);
    const caller = await walletAccount(adena, net);
    if (caller !== expected) fail("The active account changed. Reconnect before signing.");
    const receipt = walletData(
      await adena.DoContract({
        messages: [
          {
            type: "/vm.m_call",
            value: { caller, send: "", pkg_path: net.realmPath, func, args: args.map(String) },
          },
        ],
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
      confirmTransaction,
      hashForRPC,
    };
  if (typeof document === "undefined") return;
  const el = (id) => document.getElementById(id);
  const net = window.THIRD_SEAT_NETWORK;
  function notice(message, type = "") {
    el("notice").textContent = message;
    el("notice").dataset.type = type;
  }
  if (!net) {
    el("pending").hidden = false;
    notice("This copy has no configured deployment.");
    return;
  }
  const short = (value) => value.slice(0, 9) + "…" + value.slice(-5);
  const selected = new URL(location.href).searchParams.get("board");
  let currentId = positive(selected) ? Number(selected) : null;
  let board = null,
    account = "",
    busy = false,
    ready = false,
    doorRequest = 0;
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
    const enabled = !busy && ready,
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
    el("holder-panel").hidden = !mine || board.status === "draft";
    el("withdraw").disabled = !enabled || !mine?.wanted || board?.status !== "open" || mine.redeemed;
    el("redeem").disabled = !enabled || !mine || mine.redeemed;
    el("offer").querySelector("button").disabled =
      !enabled || !mine || mine.redeemed || board?.status !== "open" || !el("want").options.length;
    el("check-door").querySelector("button").disabled = busy || !ready;
    el("rings")
      .querySelectorAll("button")
      .forEach((b) => (b.disabled = !enabled || !account));
  }
  function render() {
    el("account").textContent = account ? short(account) : "Wallet disconnected";
    el("account").title = account;
    el("connect").textContent = account ? "Reconnect wallet" : "Connect Adena";
    el("board").hidden = !board;
    el("door").hidden = !board?.seats.length;
    el("seats").replaceChildren();
    el("rings").replaceChildren();
    el("door-result").textContent = "";
    doorRequest++;
    const expr = board ? "Snapshot(" + board.id + ")" : "BoardCount()";
    el("cli").textContent =
      'gnokey query vm/qeval -remote "' + net.rpcUrl + '" -data "' + net.realmPath + "." + expr + '"';
    if (board) {
      el("board-id").value = board.id;
      el("board-tag").textContent = "Board " + board.id + " / " + board.status;
      el("board-title").textContent = board.title;
      el("board-meta").textContent =
        board.seats.length +
        " seats · " +
        board.settlements +
        " settled rings · Organizer " +
        short(board.organizer) +
        (board.lastRoute ? " · Last route " + board.lastRoute.split(",").join(" → ") : "");
      for (const s of board.seats) {
        const card = textNode("article", "", "ticket");
        card.append(
          textNode("span", "SEAT " + String(s.id).padStart(2, "0"), "eyebrow"),
          textNode("h3", s.label),
        );
        const owner = textNode("span", short(s.owner) + (s.owner === account ? " · You" : ""), "addr");
        owner.title = s.owner;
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
        el("seats").append(card);
      }
      options(el("door-seat"), board.seats);
      const mine = mySeat();
      if (mine) {
        el("my-seat").textContent =
          "#" + mine.id + " · " + mine.label + (mine.redeemed ? " · Checked in" : "");
        options(
          el("want"),
          board.seats.filter((s) => s.id !== mine.id && !s.redeemed),
        );
        if (mine.wanted) el("want").value = mine.wanted;
      }
      if (board.status === "open") {
        const rings = findRings(board.seats);
        el("rings").append(textNode("h3", "Exchange rings"));
        if (!rings.length)
          el("rings").append(textNode("p", "No complete ring of approvals yet.", "minor"));
        for (const ring of rings) {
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
      if (count) {
        const id = requested || count;
        next = parseSnapshot(await evaluate(net, net.realmPath, "Snapshot(" + id + ")"), id);
      }
      currentId = next?.id ?? null;
      board = next;
      ready = true;
      el("total").textContent = count + (count === 1 ? " board" : " boards") + " on chain";
      const url = new URL(location.href);
      if (currentId) url.searchParams.set("board", currentId);
      else url.searchParams.delete("board");
      if (location.protocol !== "file:") history.replaceState(null, "", url);
      render();
    } catch (error) {
      board = null;
      currentId = null;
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
  function sign(func, args) {
    return guarded(async () => {
      notice("Review " + func + " in Adena.");
      const hash = await submitCall(window.adena, net, account, func, args);
      const inspection = new URL("tx", net.rpcUrl.replace(/\/?$/, "/"));
      inspection.searchParams.set("hash", JSON.stringify(hashForRPC(hash)));
      el("receipt-url").href = inspection.href;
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
        const m = receipt.raw.match(/^\((\d+) uint64\)/);
        target = m && positive(m[1]) ? Number(m[1]) : null;
      }
      try {
        await refresh(target);
      } catch (error) {
        fail(confirmed + ". Refresh failed. " + error.message);
      }
      notice(confirmed, "ok");
    });
  }
  el("online").hidden = false;
  el("chain").textContent = net.chainId;
  el("realm-url").href = net.realmUrl;
  el("door-url").href = net.doorUrl;
  el("connect").addEventListener("click", () =>
    guarded(async () => {
      account = "";
      render();
      const adena = window.adena;
      if (!adena)
        fail("Adena is unavailable in this browser. Use the native realm and command-line links below.");
      const result = await adena.AddEstablish("Third Seat");
      if (result?.status !== "success" && result?.type !== "ALREADY_CONNECTED")
        fail(result?.message || "Wallet connection declined.");
      account = await walletAccount(adena, net);
      el("door-address").value = account;
      render();
      notice("Connected to " + net.chainId + " with " + short(account) + ".", "ok");
    }),
  );
  const reload = (id) =>
    guarded(async () => {
      await refresh(id);
      notice(
        board
          ? "Board read from " + net.chainId + "."
          : "No boards yet. Connect a wallet to create the first board.",
        "ok",
      );
    });
  el("refresh").addEventListener("click", () => reload(currentId));
  el("lookup").addEventListener("submit", (e) => {
    e.preventDefault();
    const id = el("board-id").value;
    if (positive(id)) reload(Number(id));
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
    if (!addressPattern.test(holder)) fail("Enter a Gno address starting with g1.");
    sign("AddSeat", [board.id, validName(data.get("label")), holder]);
  });
  el("open-board").addEventListener("click", () => sign("OpenBoard", [board.id]));
  el("close-board").addEventListener("click", () => sign("CloseBoard", [board.id]));
  onForm("offer", () => sign("Offer", [board.id, mySeat().id, el("want").value]));
  el("withdraw").addEventListener("click", () => sign("Withdraw", [board.id, mySeat().id]));
  el("redeem").addEventListener("click", () => sign("Redeem", [board.id, mySeat().id]));
  function clearDoor() {
    doorRequest++;
    el("door-result").textContent = "";
  }
  el("door-address").addEventListener("input", clearDoor);
  el("door-seat").addEventListener("change", clearDoor);
  onForm("check-door", () => {
    const address = el("door-address").value.trim(),
      seat = Number(el("door-seat").value);
    if (!addressPattern.test(address) || !positive(seat)) fail("Enter a valid seat and Gno address.");
    const req = ++doorRequest;
    guarded(async () => {
      el("door-result").textContent = "";
      const result = await evaluate(
        net,
        net.doorPath,
        "Admission(" + board.id + "," + seat + "," + JSON.stringify(address) + ")",
      );
      if (req !== doorRequest) return;
      const guidance = {
        READY:
          "Ask the current holder to sign Check in with this seat in front of you. Admit once the transaction confirms.",
        "CHECKED IN": "This seat was already spent. A previously spent seat cannot grant another entry.",
        "WRONG HOLDER": "This address does not own the seat.",
        DRAFT: "The organizer has not opened this board.",
        "UNKNOWN SEAT": "This board has no matching seat.",
      };
      el("door-result").textContent =
        "Seat #" +
        seat +
        " · " +
        result +
        " — " +
        (guidance[result] || "Unrecognized door response. Check the native realm.");
    });
  });
  render();
  reload(currentId);
})();
