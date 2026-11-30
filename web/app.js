(() => {
  "use strict";

  const workshops = [
    { title: "Letterpress", art: "letterpress", theme: "print" },
    { title: "Field Recording", art: "field-recording", theme: "sound" },
    { title: "Bookbinding", art: "bookbinding", theme: "book" }
  ];
  const attendees = ["Ada", "Bo", "Cy"];
  const desiredSeat = [1, 2, 0];
  const $ = id => document.getElementById(id);
  const two = number => String(number).padStart(2, "0");
  let model;
  let activityNumber = 0;

  function element(tag, text, className) {
    const result = document.createElement(tag);
    if (text !== undefined) result.textContent = text;
    if (className) result.className = className;
    return result;
  }

  function log(message) {
    activityNumber++;
    $("activity").prepend(element("li", message));
    $("history-count").textContent = "(" + activityNumber + ")";
    $("announcement").textContent = message;
  }

  function buildTickets() {
    workshops.forEach((workshop, i) => {
      const card = element("article", undefined, "ticket " + workshop.theme);
      card.id = "ticket-" + (i + 1);
      card.setAttribute("aria-labelledby", "workshop-" + i);
      // Constant markup for the perforated ticket stock. All variable content is text.
      card.innerHTML = '<div class="ticket-stock"><div class="ticket-topline"><span></span><i class="barcode" aria-hidden="true"></i></div><img class="workshop-art" alt=""><h3></h3></div><div class="stub"><dl><div><dt>Holder</dt><dd></dd></div><div><dt>Wants</dt><dd></dd></div></dl><button type="button" class="consent"><span class="sign" aria-hidden="true"></span><span></span></button><div class="ticket-result" hidden></div></div>';
      card.querySelector(".ticket-topline span").textContent = "Seat " + two(i + 1);
      card.querySelector("img").src = "assets/" + workshop.art + ".png";
      const heading = card.querySelector("h3");
      heading.id = "workshop-" + i;
      heading.textContent = workshop.title;
      const consent = card.querySelector(".consent");
      consent.id = "consent-" + (i + 1);
      consent.addEventListener("click", () => toggleConsent(i));
      $("tickets").append(card);
      const option = element("option", two(i + 1) + " · " + workshop.title);
      option.value = String(i);
      $("door-seat").append(option);
    });
    for (const name of attendees) {
      $("door-holder").append(new Option(name, name));
    }
  }

  function paintTickets() {
    workshops.forEach((_, i) => {
      const card = $("ticket-" + (i + 1));
      const owner = model.holders[i];
      const labels = card.querySelectorAll("dt");
      const values = card.querySelectorAll("dd");
      labels[1].textContent = model.settled ? "Before" : "Wants";
      values[0].textContent = owner;
      values[1].textContent = model.settled ? attendees[i] : workshops[desiredSeat[i]].title;
      values[1].classList.toggle("former", model.settled);
      const consent = $("consent-" + (i + 1));
      consent.hidden = model.settled;
      consent.setAttribute("aria-pressed", String(model.consent[i]));
      consent.setAttribute("aria-label", "Consent for " + owner + " to take " + workshops[desiredSeat[i]].title);
      consent.children[0].textContent = model.consent[i] ? "✓" : "+";
      consent.children[1].textContent = model.consent[i] ? "Opted in · Withdraw" : "Opt in as " + owner;
      const stamp = card.querySelector(".ticket-result");
      stamp.hidden = !model.settled;
      stamp.classList.toggle("used", model.used[i]);
      stamp.textContent = model.used[i] ? "✓  Checked in" : "↔  Seat exchanged";
    });
  }

  function paintStatus(hint) {
    const total = model.consent.filter(Boolean).length;
    $("progress-count").replaceChildren(String(model.settled ? 3 : total), element("span", "/3"));
    $("progress-label").textContent = model.settled ? "seats exchanged" : "holders opted in";
    Array.from($("progress-rail").children).forEach((segment, index) => segment.classList.toggle("on", model.settled || model.consent[index]));
    $("settle-label").textContent = model.settled ? "Exchange complete" : total === 3 ? "Exchange all three seats" : "Try exchange";
    $("settle").disabled = model.settled;
    $("tickets-hint").textContent = model.settled ? "Each ticket now shows its new holder." : "Manage each holder’s permission to trade.";
    const missing = attendees.filter((name, i) => !model.consent[i]);
    $("dispatch-hint").textContent = hint || (model.settled ? "All three transfers share a single receipt." :
      total === 3 ? "Every holder has approved their destination." :
      "Awaiting consent from " + missing.join(", ") + ".");
  }

  function toggleConsent(index) {
    if (model.settled) return;
    model.consent[index] = !model.consent[index];
    model.revision++;
    const action = model.consent[index] ? " opted in for " : " withdrew consent for ";
    log(attendees[index] + action + workshops[desiredSeat[index]].title + ".");
    paintTickets();
    paintStatus();
  }

  function showReceipt() {
    const table = element("table", undefined, "receipt-table");
    table.setAttribute("aria-label", "Approved seat ownership changes, revision " + model.revision);
    const head = table.createTHead().insertRow();
    ["Workshop", "Before", "After"].forEach(label => {
      const cell = element("th", label);
      cell.scope = "col";
      head.append(cell);
    });
    const body = table.createTBody();
    workshops.forEach((workshop, i) => {
      const row = body.insertRow();
      [workshop.title, attendees[i], model.holders[i]].forEach(value => row.insertCell().textContent = value);
    });
    $("receipt").replaceChildren(table);
    $("receipt").hidden = false;
    $("empty-receipt").hidden = true;
  }

  function settle() {
    if (model.settled) return;
    if (!model.consent.every(Boolean)) {
      const missing = attendees.filter((name, i) => !model.consent[i]);
      const message = "Exchange blocked. Missing consent from " + missing.join(", ") + ". Everyone keeps their seat.";
      log(message);
      paintStatus(message);
      return;
    }
    const nextHolders = model.holders.slice();
    desiredSeat.forEach((destination, i) => { nextHolders[destination] = model.holders[i]; });
    model.holders = nextHolders;
    model.settled = true;
    model.revision++;
    paintTickets();
    paintStatus();
    document.querySelectorAll(".ticket").forEach(card => card.classList.add("changed"));
    showReceipt();
    $("door-hint").textContent = "Choose a seat and presenter. Only its current holder can enter, once.";
    ["door-seat", "door-holder", "check-in"].forEach(id => { $(id).disabled = false; });
    $("door-seat").value = "0";
    $("door-holder").value = model.holders[0];
    log("Exchange complete. Cy holds Letterpress, Ada holds Field Recording, and Bo holds Bookbinding.");
  }

  function checkIn(event) {
    event.preventDefault();
    if (!model.settled) return;
    const index = Number($("door-seat").value);
    const presenter = $("door-holder").value;
    const seatName = workshops[index].title;
    const owner = model.holders[index];
    const denied = model.used[index] || presenter !== owner;
    let message;
    if (model.used[index]) {
      message = "Entry denied. The " + seatName + " ticket has already been used.";
    } else if (presenter !== owner) {
      message = "Entry denied. " + owner + " holds " + seatName + ".";
    } else {
      model.used[index] = true;
      message = "Admitted. " + presenter + " checked in to " + seatName + ".";
      paintTickets();
    }
    $("door-result").textContent = message;
    $("door-result").className = "door-feedback " + (denied ? "denied" : "admitted");
    log(message);
  }

  function reset(announce) {
    model = { holders: attendees.slice(), consent: [true, true, false], used: [false, false, false], settled: false, revision: 2 };
    $("activity").replaceChildren();
    activityNumber = 0;
    $("receipt").replaceChildren();
    $("receipt").hidden = true;
    $("empty-receipt").hidden = false;
    $("history").open = false;
    $("door-hint").textContent = "After the exchange, present a holder’s pass at the workshop door.";
    $("door-seat").value = "0";
    $("door-holder").value = attendees[0];
    ["door-seat", "door-holder", "check-in"].forEach(id => { $(id).disabled = true; });
    $("door-result").textContent = "";
    document.querySelectorAll(".ticket").forEach(card => card.classList.remove("changed"));
    paintTickets();
    paintStatus();
    log("Rehearsal opened. Ada requested Field Recording and Bo requested Bookbinding.");
    if (announce) $("announcement").textContent = "Rehearsal reset. Two holders have opted in.";
  }

  function linkNetwork() {
    const network = window.THIRD_SEAT_NETWORK;
    if (!network) return;
    for (const [field, label] of [["realmUrl", "Exchange realm ↗"], ["doorUrl", "Door realm ↗"]]) {
      if (typeof network[field] !== "string" || !network[field]) continue;
      let url;
      try { url = new URL(network[field]); } catch { continue; }
      if (!["https:", "http:"].includes(url.protocol)) continue;
      const link = element("a", label);
      link.href = url.href;
      $("direct-links").append(link);
    }
    if ($("direct-links").childElementCount) {
      $("realm-description").textContent = "For a signed action, open the configured realm in gnoweb and use its Actions menu.";
    }
  }

  buildTickets();
  reset(false);
  linkNetwork();
  $("settle").addEventListener("click", settle);
  $("reset").addEventListener("click", () => reset(true));
  $("door-form").addEventListener("submit", checkIn);
  $("door-seat").addEventListener("change", () => {
    $("door-holder").value = model.holders[Number($("door-seat").value)];
    $("door-result").textContent = "";
  });
  $("door-holder").addEventListener("change", () => { $("door-result").textContent = ""; });
})();
