"use strict";

(() => {
  const el = id => document.getElementById(id);
  const source = "evidence/local-run.json";
  let record, step;

  function readHandoff(run) {
    const settled = run.stages.find(stage => stage.key === "settled");
    const redeemed = run.stages.find(stage => stage.key === "redeemed");
    const cy = run.actors.Cy;
    const before = settled.board.seats.find(seat => seat.id === 1);
    const after = redeemed.board.seats.find(seat => seat.id === before.id);
    const admission = stage => stage.admissions.find(item => item.seat === before.id && item.address === cy)?.result;
    const challenge = redeemed.doorChallenge;
    if (run.network.kind !== "local" || run.boardId !== settled.board.id || run.boardId !== redeemed.board.id ||
        before.owner !== cy || after.owner !== cy || before.redeemed || !after.redeemed ||
        admission(settled) !== "READY" || admission(redeemed) !== "CHECKED IN" ||
        !(settled.height < redeemed.height) || atob(redeemed.hash).length !== 32 ||
        !/^[a-f0-9]{32}$/.test(challenge.reference) || challenge.match !== true || challenge.wrongMatch !== false) {
      throw new Error("Incomplete handoff record");
    }
    return {chain:run.network.chainId, board:run.boardId, seat:before.id, workshop:before.label,
      venue:settled.board.title, cy, ready:settled.height, height:redeemed.height, hash:redeemed.hash,
      reference:challenge.reference, door:run.door};
  }

  function drawEvidence() {
    const code = record.reference.slice(-6).toUpperCase();
    el("staff-code").textContent = el("holder-code").textContent = code;
    el("board-seat").textContent = record.venue + " · Board " + record.board + " / Seat " + record.seat;
    el("workshop").textContent = record.workshop;
    const replayLink = new URL("handoff.html", location.href);
    replayLink.searchParams.set("view", "attendee");
    replayLink.searchParams.set("ref", record.reference);
    const qr = qrcode(0, "M");
    qr.addData(replayLink.href, "Byte"); qr.make();
    el("qr").width = el("qr").height = (qr.getModuleCount() + 8) * 3;
    el("qr").src = qr.createDataURL(6, 24);
    const fields = [
      ["Local chain", record.chain], ["Holder", record.cy],
      ["Recorded call", "RedeemAt(" + record.board + ', ' + record.seat + ', "' + record.reference + '")'],
      ["Confirmed in", "Block " + record.height], ["Transaction hash (base64)", record.hash],
      ["Independent door", record.door + " · VerifyCheckIn returned true for this code and false for the control code."]
    ];
    for (const [label, value] of fields) {
      const term = document.createElement("dt"), detail = document.createElement("dd");
      term.textContent = label; detail.textContent = value;
      el("receipt").append(term, detail);
    }
  }

  function show(next, moveFocus = true) {
    step = next;
    el("devices").dataset.step = String(step);
    const active = Math.min(step, 2);
    ["issue-step", "open-step", "admit-step"].forEach((id, index) => {
      if (index === active) el(id).setAttribute("aria-current", "step");
      else el(id).removeAttribute("aria-current");
    });
    const titles = ["Ready for Cy", "Code issued", "Awaiting Cy", "Admit one"];
    const stationText = [
      "Staff opens a check-in code for the person who holds this seat.",
      "The station shows a code for Cy to open on the device holding the ticket.",
      "The station waits while Cy compares the code and approves the check-in.",
      "The independent door matched Cy’s signed check-in to this station’s code at block " + record.height + ". This ticket is spent."
    ];
    const holderText = [
      "Cy became the holder at block " + record.ready + ". The door reported this seat ready for check-in.",
      "Cy opens the station’s invitation on the device holding this workshop pass.",
      "Cy matches the six characters on both screens. Play the recorded approval to see what the door received.",
      "Cy’s signed transaction was confirmed at block " + record.height + ". Staff can admit Cy once."
    ];
    el("station-title").textContent = titles[step];
    el("station-message").textContent = stationText[step];
    el("holder-message").textContent = holderText[step];
    el("station-action").hidden = step >= 2;
    el("station-action").textContent = step === 0 ? "Show the staff code" : "Open as Cy →";
    el("holder-action").hidden = step !== 2;
    el("code-block").hidden = step !== 1 && step !== 2;
    el("wallet-code-block").hidden = step !== 2;
    el("public-board").hidden = step !== 3;
    el("restart").hidden = step === 0;
    if (moveFocus) {
      el(step < 2 ? "station-action" : step === 2 ? "holder-action" : "station-title").focus();
      el("announcement").textContent = step === 2 ? holderText[2] : titles[step] + ". " + stationText[step];
    }
  }

  async function start() {
    try {
      const response = await fetch(source);
      if (!response.ok) throw new Error("Unavailable handoff record");
      record = readHandoff(await response.json());
      drawEvidence();
      const query = new URL(location.href).searchParams;
      const attendee = query.get("view") === "attendee" && query.get("ref") === record.reference;
      el("loading").hidden = true;
      el("devices").hidden = el("controls").hidden = false;
      show(attendee ? 2 : 0, false);
    } catch {
      el("loading").textContent = "The recorded handoff could not be loaded. Reload to try again.";
    }
  }
  el("station-action").addEventListener("click", () => show(step + 1));
  el("holder-action").addEventListener("click", () => show(3));
  el("restart").addEventListener("click", () => show(0));
  start();
})();
