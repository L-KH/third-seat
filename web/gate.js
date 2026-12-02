"use strict";
(() => {
  const referencePattern = /^[0-9a-f]{32}$/;
  function positive(text, maximum = Number.MAX_SAFE_INTEGER) {
    if (!/^[1-9]\d*$/.test(String(text))) throw new Error("Enter a positive whole number.");
    const value = Number(text);
    if (!Number.isSafeInteger(value) || value > maximum) throw new Error("Number outside the allowed range.");
    return value;
  }
  function newReference(random = crypto) {
    const bytes = random.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  }
  function attendeeLink(page, board, seat, reference) {
    if (!referencePattern.test(reference)) throw new Error("Invalid station code.");
    const url = new URL(page);
    url.search = ""; url.hash = "";
    url.searchParams.set("board", String(positive(board)));
    url.searchParams.set("seat", String(positive(seat, 32)));
    url.searchParams.set("ref", reference);
    return url.href;
  }
  // Only the station that generated the challenge should announce a new entry.
  function doorDecision(ticket, session, matches) {
    if (!ticket.redeemed) {
      if (session && session.owner !== ticket.owner) return "changed";
      return session ? "waiting" : "available";
    }
    if (!session || session.owner !== ticket.owner || !matches) return "spent";
    return session.seen ? "previous" : "admit";
  }
  function drawCode(text, box) {
    const code = qrcode(0, "M");
    code.addData(text, "Byte"); code.make();
    const cells = code.getModuleCount(), scale = 6, margin = 4;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = (cells + margin * 2) * scale;
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", "Attendee check-in link. A copy link button follows.");
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white"; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.fillStyle = "black";
    for (let row = 0; row < cells; row++) {
      for (let col = 0; col < cells; col++) {
        if (code.isDark(row, col)) ctx.fillRect((col + margin) * scale, (row + margin) * scale, scale, scale);
      }
    }
    box.replaceChildren(canvas);
  }
  // The public RedeemAt used 3,025,670 gas. Use the tested Onyx allowance
  // and simulate to catch predictable failures before broadcast.
  const checkInLimits = {gas: 30000000, fee: "30000ugnot", deposit: "5000000ugnot"};
  if (typeof module !== "undefined" && module.exports) module.exports = {positive, newReference, attendeeLink, doorDecision, checkInLimits};
  if (typeof document === "undefined") return;
  const el = id => document.getElementById(id);
  const net = window.THIRD_SEAT_NETWORK;
  const client = window.ThirdSeatClient;
  const url = new URL(location.href), holderMode = url.searchParams.has("ref"), incoming = url.searchParams.get("ref");
  if (url.searchParams.get("mode") === "recorded") {
    const replay = new URL("live.html", url);
    replay.searchParams.set("mode", "recorded");
    replay.searchParams.set("view", "door");
    replay.searchParams.set("stage", url.searchParams.get("stage") || "redeemed");
    replay.searchParams.set("board", url.searchParams.get("board") || "1");
    if (url.searchParams.has("seat")) replay.searchParams.set("seat", url.searchParams.get("seat"));
    location.replace(replay.href);
    return;
  }
  let board, seat, storageKey, session, link, timer, renderedRef;
  let busy = false, finished = false;
  function status(message, state = "") {
    el("status").textContent = message; el("status").dataset.state = state;
  }
  function button(label) {
    el("action").textContent = label; el("action").hidden = !label;
  }
  function save() {
    try { sessionStorage.setItem(storageKey, JSON.stringify(session)); } catch { /* tab can still use in-memory state */ }
  }
  async function firstPresentation() {
    const key = storageKey + "/" + session.reference;
    function remember() {
      try {
        if (localStorage.getItem(key)) return false;
        localStorage.setItem(key, "confirmed");
      } catch { /* session state still prevents a repeat in the current tab */ }
      return true;
    }
    // A duplicated staff tab can inherit sessionStorage. Serialize its first
    // admission with the original tab before either displays a green result.
    return navigator.locks ? navigator.locks.request(key, remember) : remember();
  }
  function clearCode() {
    for (const id of ["qr","copy","stamp"]) el(id).hidden = true;
    renderedRef = null;
  }
  function displayCode() {
    link = attendeeLink(url, board, seat, session.reference);
    if (renderedRef !== session.reference) { drawCode(link, el("qr")); renderedRef = session.reference; }
    for (const id of ["qr","copy","stamp"]) el(id).hidden = false;
    el("stamp").textContent = "Match on both devices · " + session.reference.slice(-6).toUpperCase();
    el("instruction-title").textContent = "Give the holder this code";
    el("instruction-body").textContent = "Scan the code or copy the link to the device with the holder’s wallet. Keep this station open while they sign.";
  }
  async function perform(task) {
    if (busy) return;
    clearTimeout(timer); busy = true;
    el("action").disabled = el("refresh").disabled = true;
    try { await task(); }
    catch (err) { status(err.message || String(err), "error"); }
    finally {
      busy = false; el("action").disabled = el("refresh").disabled = false;
      if (!holderMode && session && !finished) timer = setTimeout(() => perform(update), 4500);
    }
  }
  async function readTicket() {
    const snapshot = client.parseSnapshot(await client.evaluate(net, net.realmPath, "Snapshot(" + board + ")"), board);
    const current = snapshot.seats[seat - 1];
    if (!current) throw new Error("There is no seat " + seat + " on this board.");
    if (snapshot.status === "draft") throw new Error("The organizer must open the board before check-in.");
    el("ticket-id").textContent = snapshot.title + " · Board " + board + " / Seat " + seat;
    el("workshop").textContent = current.label;
    el("holder").textContent = "Current holder · " + current.owner;
    return current;
  }
  function verify(reference) {
    return client.evaluate(net, net.doorPath, "VerifyCheckIn(" + board + "," + seat + "," + JSON.stringify(reference) + ")");
  }
  async function update() {
    await client.verifyNetwork(net);
    const ticket = await readTicket();
    if (holderMode) {
      if (ticket.redeemed) {
        const matches = await verify(incoming);
        status(matches === true ? "Your check-in is recorded for this station. Staff can verify it on their screen." :
          "This seat has already been used. Ask staff to check their station.", matches === true ? "approved" : "spent");
        button(""); el("cli").hidden = true; el("handoff").hidden = true;
      } else {
        status(window.adena ? "Match the six characters on the station screen before signing. Signing spends this seat." :
          "Open this link on the device where your Adena extension is installed, or sign with gnokey. Signing spends this seat.");
        button("Sign check-in with Adena"); el("cli").hidden = false;
        el("handoff").hidden = !!window.adena;
      }
      return;
    }
    const matches = ticket.redeemed && session ? await verify(session.reference) : false;
    const state = doorDecision(ticket, session, matches === true);
    button(""); finished = false;
    if (state !== "waiting") clearCode();
    if (state === "available") {
      status("This seat is ready for its current holder.");
      button("Create check-in code");
    } else if (state === "waiting") {
      status("Awaiting the holder’s signature. This station checks the door realm automatically.");
      displayCode();
    } else if (state === "changed") {
      status("Ownership changed. Confirm the new holder and create a fresh code.", "spent");
      session = null; save(); button("Create a new check-in code");
    } else {
      finished = true;
      if (state === "admit" && await firstPresentation()) {
        session.seen = true; save();
        status("Admit one. The door realm confirmed this station’s code for this seat.", "approved");
      } else if (state === "previous" || state === "admit") {
        session.seen = true; save();
        status("This station already confirmed this ticket. No additional entry.", "spent");
      } else {
        status("Already used. This station has no fresh admission for this seat.", "spent");
      }
      el("instruction-title").textContent = "Check-in complete";
      el("instruction-body").textContent = "Look up the next attendee’s board and seat when you are ready.";
    }
  }
  async function startOrSign() {
    if (!holderMode) {
      await client.verifyNetwork(net);
      const ticket = await readTicket();
      if (!ticket.redeemed) {
        session = {reference:newReference(), owner:ticket.owner, seen:false}; save();
      }
      await update();
      return;
    }
    if (!window.adena) throw new Error("Open this link in an Adena-enabled browser or use the gnokey command below.");
    const connected = await window.adena.AddEstablish("Third Seat");
    if (connected?.status !== "success" && connected?.type !== "ALREADY_CONNECTED") {
      throw new Error(connected?.message || "Wallet connection declined.");
    }
    const account = await client.walletAccount(window.adena, net);
    const ticket = await readTicket();
    if (ticket.redeemed) { await update(); return; }
    if (account.address !== ticket.owner) throw new Error("This wallet does not hold the seat. Switch to the current holder’s wallet.");
    const hash = await client.submitCall(window.adena, net, account.address, "RedeemAt", [board, seat, incoming]);
    button(""); status("Signature submitted. Waiting for transaction confirmation.");
    const inspect = new URL("tx", net.rpcUrl.replace(/\/?$/, "/"));
    inspect.searchParams.set("hash", JSON.stringify(client.hashForRPC(hash)));
    el("tx").href = inspect.href; el("tx").hidden = false;
    await client.confirmTransaction(net, hash);
    await update();
  }
  function initialize() {
    if (holderMode) {
      el("title").textContent = "Check in to your workshop"; el("edition").textContent = "Attendee";
      el("intro").textContent = "Use the wallet that holds this seat. The venue sees confirmation on its own screen.";
      el("instruction-title").textContent = "Station code";
      if (!referencePattern.test(incoming || "")) throw new Error("Invalid station link. Scan a new code at the door.");
      el("instruction-body").textContent = incoming.slice(-6).toUpperCase() + " · Match this code at the door before signing.";
    } else el("lookup").hidden = false;
    if (net) el("edition").textContent += " · " + net.chainId;
    board = positive(url.searchParams.get("board") ?? net?.featuredBoard ?? 1);
    seat = positive(url.searchParams.get("seat") ?? 1, 32);
    el("board").value = board; el("seat").value = seat;
    el("desk").href = "live.html?view=door&board=" + board + "&seat=" + seat;
    if (!net) {
      el("workshop").textContent = "Network unavailable";
      status("This copy has no configured network. You can inspect the recorded check-in below."); return;
    }
    storageKey = ["thirdseat.gate",net.chainId,net.realmPath,board,seat].join("/");
    if (!holderMode) {
      try {
        const previous = JSON.parse(sessionStorage.getItem(storageKey));
        if (previous && referencePattern.test(previous.reference) && typeof previous.seen === "boolean") session = previous;
      } catch { /* a new station needs no stored state */ }
    } else {
      el("command").textContent = "gnokey maketx call -chainid '" + net.chainId + "' -remote '" + net.rpcUrl +
        "' -pkgpath '" + net.realmPath + "' -func RedeemAt -args " + board + " -args " + seat +
        " -args " + incoming + " -gas-wanted " + checkInLimits.gas + " -gas-fee " + checkInLimits.fee +
        " -max-deposit " + checkInLimits.deposit + " -simulate test -broadcast YOUR_ONYX_KEY";
    }
    el("refresh").hidden = false; perform(update);
  }
  el("lookup").addEventListener("submit", event => {
    event.preventDefault();
    const target = new URL(location.href);
    target.search = "";
    target.searchParams.set("board", el("board").value); target.searchParams.set("seat", el("seat").value);
    location.assign(target.href);
  });
  el("action").addEventListener("click", () => perform(startOrSign));
  el("refresh").addEventListener("click", () => perform(update));
  el("copy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(link); el("copy").textContent = "Attendee link copied"; }
    catch { el("instruction-body").textContent = link; }
  });
  el("handoff").addEventListener("click", async () => {
    try {
      if (navigator.share) await navigator.share({title:"Third Seat check-in",url:url.href});
      else { await navigator.clipboard.writeText(url.href); el("handoff").textContent = "Wallet device link copied"; }
    } catch (err) {
      if (err.name !== "AbortError") el("instruction-body").textContent = url.href;
    }
  });
  try { initialize(); } catch (err) { el("workshop").textContent = "Seat unavailable"; status(err.message, "error"); }
})();
