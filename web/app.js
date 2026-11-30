(() => {
  "use strict";
  const workshops = [
    { title: "Letterpress", art: "letterpress", theme: "print", ink: "#e9c0a2" },
    { title: "Field Recording", art: "field-recording", theme: "sound", ink: "#c7d5b0" },
    { title: "Bookbinding", art: "bookbinding", theme: "book", ink: "#bcd5dd" }
  ];
  const attendees = ["Ada", "Bo", "Cy"];
  const $ = id => document.getElementById(id);
  const two = n => String(n).padStart(2, "0");
  const countWord = n => n === 3 ? "three" : "two";
  const people = names => new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(names);
  let model, frame = 0, activityNumber = 0;

  function element(tag, content, className) {
    const node = document.createElement(tag);
    if (content !== undefined) node.textContent = content;
    if (className) node.className = className;
    return node;
  }
  function vector(tag, attrs, content) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    Object.entries(attrs).forEach(([key, val]) => node.setAttribute(key, val));
    if (content !== undefined) node.textContent = content;
    return node;
  }
  function log(message) {
    activityNumber++;
    $("activity").prepend(element("li", message));
    $("history-count").textContent = "(" + activityNumber + ")";
    $("announcement").textContent = message;
  }

  // Each holder requests exactly one destination or keeps their own seat.
  // Following requests finds closed rings even when a third holder points into a pair.
  function findRing() {
    for (let start = 0; start < workshops.length; start++) {
      const path = [];
      let current = start;
      while (current !== -1 && !path.includes(current)) {
        path.push(current);
        current = model.wants[current];
      }
      if (current !== -1) {
        const ring = path.slice(path.indexOf(current));
        if (ring.length > 1) return ring;
      }
    }
    return [];
  }
  function nextEdit() {
    const from = model.wants.findIndex(to => to !== -1);
    if (from === -1) return { holder: 0, to: 1 };
    return { holder: model.wants[from], to: from };
  }

  function buildTickets() {
    workshops.forEach((workshop, i) => {
      const card = element("article", undefined, "ticket " + workshop.theme);
      card.id = "ticket-" + (i + 1);
      card.setAttribute("aria-labelledby", "workshop-" + i);
      card.innerHTML = '<div class="ticket-stock"><div class="ticket-topline"><span></span><i class="barcode" aria-hidden="true"></i></div><img class="workshop-art" alt=""><h3></h3></div><div class="stub"><dl><div><dt>Holder</dt><dd class="holder"></dd></div><div class="before-row" hidden><dt>Before</dt><dd class="former"></dd></div></dl><label class="request-field">Wants<select></select></label><button type="button" class="consent"><span aria-hidden="true"></span><span></span></button><div class="ticket-result" hidden></div></div>';
      card.querySelector(".ticket-topline span").textContent = "Seat " + two(i + 1);
      card.querySelector("img").src = "assets/" + workshop.art + ".png";
      const heading = card.querySelector("h3");
      heading.id = "workshop-" + i;
      heading.textContent = workshop.title;
      const select = card.querySelector(".request-field select");
      select.id = "destination-" + (i + 1);
      select.setAttribute("aria-label", "Requested destination for " + attendees[i]);
      select.add(new Option("Keep my seat", "-1"));
      workshops.forEach((target, index) => {
        if (i !== index) select.add(new Option(target.title, String(index)));
      });
      select.addEventListener("change", () => changeRequest(i, Number(select.value)));
      const button = card.querySelector(".consent");
      button.id = "consent-" + (i + 1);
      button.addEventListener("click", () => toggleConsent(i));
      $("tickets").append(card);
      $("door-seat").add(new Option(two(i + 1) + " · " + workshop.title, String(i)));
    });
    for (const name of attendees) $("door-holder").add(new Option(name, name));
  }
  function paintTickets() {
    workshops.forEach((_, i) => {
      const card = $("ticket-" + (i + 1));
      card.querySelector(".holder").textContent = model.holders[i];
      card.querySelector(".former").textContent = attendees[i];
      card.querySelector(".before-row").hidden = !model.settled;
      card.querySelector(".request-field").hidden = model.settled;
      $("destination-" + (i + 1)).value = String(model.wants[i]);
      const button = $("consent-" + (i + 1));
      button.hidden = model.settled;
      button.disabled = model.wants[i] === -1;
      button.setAttribute("aria-pressed", String(model.consent[i]));
      button.setAttribute("aria-label", model.wants[i] === -1 ? attendees[i] + " is keeping their seat" : "Consent for " + attendees[i] + " to take " + workshops[model.wants[i]].title);
      button.firstElementChild.textContent = model.consent[i] ? "✓" : "";
      button.lastElementChild.textContent = button.disabled ? "Keeping this seat" : model.consent[i] ? "Opted in · Withdraw" : "Opt in as " + attendees[i];
      const stamp = card.querySelector(".ticket-result");
      stamp.hidden = !model.settled;
      stamp.classList.toggle("used", model.used[i]);
      stamp.textContent = model.used[i] ? "Checked in" : model.holders[i] === attendees[i] ? "Seat retained" : "Seat exchanged";
    });
  }

  const mapX = [102, 300, 498];
  function drawMap(ring) {
    cancelAnimationFrame(frame);
    $("route-edges").replaceChildren();
    $("route-seats").replaceChildren();
    $("route-moving").replaceChildren();
    const paths = new Map();
    const glyphs = new Map();
    const after = model.settled && !model.before;
    const lines = [];
    model.wants.forEach((to, i) => {
      if (to === -1 || (model.settled && !ring.includes(i))) return;
      const upper = to > i;
      const startX = mapX[i] + (upper ? 14 : -14);
      const endX = mapX[to] + (upper ? -14 : 14);
      const edgeY = upper ? 58 : 123;
      const farY = upper ? (Math.abs(to-i) === 2 ? -14 : 10) : (Math.abs(to-i) === 2 ? 192 : 166);
      const signed = model.consent[i];
      const path = vector("path", {
        d: "M " + startX + " " + edgeY + " C " + startX + " " + farY + ", " + endX + " " + farY + ", " + endX + " " + edgeY,
        class: "map-edge " + (signed ? "signed" : "waiting") + (ring.includes(i) ? "" : " outside"),
        "marker-end": "url(#arrow-" + (signed ? "signed" : "waiting") + ")"
      });
      $("route-edges").append(path);
      paths.set(i, path);
      lines.push(attendees[i] + " requests " + workshops[to].title + (signed ? ", approved." : ", awaiting approval."));
    });
    workshops.forEach((workshop, i) => {
      const cx = mapX[i];
      const item = vector("g", { transform: "translate(" + cx + " 0)" });
      item.append(vector("path", { d: "M-85 59H85V78a6 6 0 0 0 0 12v31H-85V90a6 6 0 0 0 0-12Z", fill:workshop.ink }));
      item.append(vector("text", { x:0,y:78,class:"map-workshop" }, workshop.title));
      const name = vector("text", { x:0,y:106,class:"map-name" }, after ? model.holders[i] : attendees[i]);
      item.append(name);
      glyphs.set(i, name);
      $("route-seats").append(item);
    });
    const owners = after ? model.holders : attendees;
    $("route-desc").textContent = workshops.map((s,i) => owners[i] + " holds " + s.title + ".").join(" ") + " " + lines.join(" ");
    $("map-title").textContent = model.settled ? "Ownership map" : "Request map";
    $("map-key").hidden = model.settled;
    $("map-view").hidden = !model.settled;
    $("map-before").setAttribute("aria-pressed", String(model.before));
    $("map-after").setAttribute("aria-pressed", String(!model.before));
    $("map-status").textContent = model.settled ? model.before ? "Original holders" : "Current holders" : (ring.length ? countWord(ring.length) + "-seat loop" : "Open requests");
    return { paths, glyphs };
  }
  function animateTransfer(ring, drawing) {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const tokens = ring.map(i => {
      const token = vector("g", {});
      token.append(vector("circle", { r:13,fill:"#fff3da",stroke:"#142b3b","stroke-width":2 }));
      token.append(vector("text", { x:0,y:5,class:"map-initial" }, attendees[i][0]));
      $("route-moving").append(token);
      drawing.glyphs.get(i).setAttribute("opacity", ".25");
      return { token, path:drawing.paths.get(i), length:drawing.paths.get(i).getTotalLength() };
    });
    const opened = performance.now();
    function step(time) {
      const t = Math.min(1, (time-opened)/900);
      const eased = t*t*(3-2*t);
      tokens.forEach(({ token, path, length }) => {
        const p = path.getPointAtLength(length*eased);
        token.setAttribute("transform", "translate(" + p.x + " " + p.y + ")");
      });
      if (t < 1) frame = requestAnimationFrame(step);
      else {
        $("route-moving").replaceChildren();
        drawing.glyphs.forEach(name => name.removeAttribute("opacity"));
      }
    }
    frame = requestAnimationFrame(step);
  }
  function paintStatus(hint) {
    const ring = model.settled ? model.ring : findRing();
    const missing = ring.filter(i => !model.consent[i]);
    const ready = ring.length > 0 && !missing.length;
    const next = missing[0], edit = nextEdit();
    const word = ring.length ? countWord(ring.length) : "";
    const remaining = attendees.filter((_,i) => !ring.includes(i));
    const title = $("page-title");
    title.replaceChildren();
    if (model.settled) title.append("Seats ", element("em","exchanged."));
    else if (!ring.length) title.append("An open ", element("em","loop."));
    else title.append("The " + word + "-way ", element("em","swap."));
    const pairExplanation = $("pair-explanation");
    pairExplanation.hidden = model.settled || ring.length !== 3;
    if (pairExplanation.hidden) pairExplanation.open = false;
    else {
      const [first, second, third] = ring;
      $("pair-example").textContent = attendees[first] + " could take " + attendees[second] + "’s seat. " +
        "But " + attendees[second] + " wants " + workshops[third].title + ", held by " + attendees[third] +
        ". Only the third person can complete this trade.";
    }
    $("premise").textContent = model.settled
      ? ring.map(i => attendees[i] + " took " + workshops[model.wants[i]].title).join(". ") + "." + (remaining.length ? " " + remaining[0] + " kept their seat." : "")
      : ring.length === 3 ? "All three workshops are full. " + people(ring.map((i, n) => attendees[i] + " wants " + attendees[model.wants[i]] + "’s" + (n === 0 ? " seat" : ""))) + ". No pair can trade."
      : ring.length === 2 ? attendees[ring[0]] + " and " + attendees[ring[1]] + " want each other’s seat. " + remaining[0] + " can keep theirs."
      : "These requests do not lead back to a starting seat. A holder can change their request to make a match.";
    const suggestion = model.wants.every(v => v === -1) ? "Start with a request for " : "A return request for ";
    $("dispatch-hint").textContent = hint || (model.settled ? "Compare your local result with the signed example on Onyx, or try a pass at the rehearsal door." :
      !ring.length ? suggestion + workshops[edit.to].title + " from " + attendees[edit.holder] + (model.wants.every(v=>v===-1) ? "." : " would make a pair.") :
      ready ? "All " + word + " holders approved their exact destination." :
      attendees[next] + "’s request for " + workshops[model.wants[next]].title + " still needs approval.");
    $("guide").hidden = model.settled || ready;
    $("guide").textContent = ring.length ? "Approve as " + (attendees[next] || "") : "Change " + attendees[edit.holder] + "’s request";
    $("settle").hidden = model.settled || !ring.length;
    $("settle").disabled = model.settled;
    $("settle").className = ready ? "action-primary" : "action-secondary";
    $("settle").textContent = ready ? "Exchange " + word + " seats" : "Try without consent";
    $("door-jump").hidden = !model.settled;
    $("public-entry").hidden = model.settled;
    $("public-jump").hidden = !model.settled;
    $("progress-count").textContent = model.settled ? ring.length + " seats exchanged" : ring.length ? (ring.length-missing.length) + "/" + ring.length + " approved" : "No closed loop";
    $("tickets-hint").textContent = model.settled ? "Each ticket records its holder before and after the exchange." : "Changing a destination clears that holder’s approval.";
    return drawMap(ring);
  }
  function changeRequest(i, to) {
    if (model.settled || model.wants[i] === to) return;
    model.wants[i] = to;
    model.consent[i] = false;
    model.revision++;
    log(to === -1 ? attendees[i] + " chose to keep their seat." : attendees[i] + " requested " + workshops[to].title + ". This destination needs fresh approval.");
    paintTickets(); paintStatus();
  }
  function toggleConsent(i) {
    if (model.settled || model.wants[i] === -1) return;
    model.consent[i] = !model.consent[i];
    model.revision++;
    log(attendees[i] + (model.consent[i] ? " approved " : " withdrew approval for ") + workshops[model.wants[i]].title + ".");
    paintTickets(); paintStatus();
  }
  function guide() {
    if (model.settled) return;
    const ring = findRing();
    if (!ring.length) {
      const edit = nextEdit();
      changeRequest(edit.holder, edit.to);
    } else {
      const next = ring.find(i => !model.consent[i]);
      if (next !== undefined) toggleConsent(next);
    }
    if ($("guide").hidden) $("settle").focus({preventScroll:true});
  }
  function showReceipt() {
    const table = element("table", undefined, "receipt-table");
    table.setAttribute("aria-label", "Seat ownership after the exchange");
    table.createCaption().textContent = "Local revision " + two(model.revision) + " · " + model.ring.length + " seats exchanged";
    const heading = table.createTHead().insertRow();
    ["Workshop", "Before", "After"].forEach(label => {
      const cell = element("th", label); cell.scope = "col"; heading.append(cell);
    });
    const body = table.createTBody();
    workshops.forEach((seat,i) => {
      const row = body.insertRow();
      [seat.title, attendees[i], model.holders[i]].forEach(value => row.insertCell().textContent = value);
    });
    $("receipt").replaceChildren(table);
    $("receipt").hidden = false;
    $("empty-receipt").hidden = true;
  }
  function settle() {
    if (model.settled) return;
    const ring = findRing(), missing = ring.filter(i => !model.consent[i]);
    if (!ring.length || missing.length) {
      const reason = ring.length ? "Missing consent from " + people(missing.map(i => attendees[i])) : "No requests form a closed loop";
      const message = "Exchange blocked. " + reason + ". Everyone keeps their seat.";
      log(message); paintStatus(message); return;
    }
    const updated = model.holders.slice();
    ring.forEach(i => {updated[model.wants[i]] = model.holders[i];});
    model.holders = updated;
    model.ring = ring;
    model.settled = true;
    model.revision++;
    paintTickets();
    const drawing = paintStatus();
    animateTransfer(ring, drawing);
    showReceipt();
    $("door-hint").textContent = "Choose a seat and presenter. Only the current holder can enter, once.";
    ["door-seat", "door-holder", "check-in"].forEach(id => { $(id).disabled = false; });
    $("door-seat").value = String(ring[0]);
    $("door-holder").value = model.holders[ring[0]];
    log("Exchange complete. " + workshops.map((s,i) => model.holders[i] + " holds " + s.title).join(", ") + ".");
    $("door-jump").focus({preventScroll:true});
  }
  function checkIn(event) {
    event.preventDefault();
    if (!model.settled) return;
    const i = Number($("door-seat").value), presenter = $("door-holder").value;
    const seat = workshops[i].title, owner = model.holders[i];
    const denied = model.used[i] || presenter !== owner;
    let message;
    if (model.used[i]) message = "Entry denied. The " + seat + " ticket has already been used.";
    else if (presenter !== owner) message = "Entry denied. " + owner + " holds " + seat + ".";
    else {
      model.used[i] = true;
      message = "Admitted. " + presenter + " checked in to " + seat + ".";
      paintTickets();
    }
    $("door-result").textContent = message;
    $("door-result").className = "door-feedback " + (denied ? "denied" : "admitted");
    log(message);
  }
  function reset(announce) {
    model = { holders:attendees.slice(), wants:[1,2,0], consent:[true,true,false], used:[false,false,false], settled:false, before:false, ring:[], revision:2 };
    $("activity").replaceChildren(); activityNumber = 0;
    $("receipt").replaceChildren(); $("receipt").hidden = true;
    $("empty-receipt").hidden = false; $("history").open = false;
    $("door-hint").textContent = "After the exchange, present a holder’s pass at the workshop door.";
    $("door-seat").value = "0"; $("door-holder").value = attendees[0];
    ["door-seat", "door-holder", "check-in"].forEach(id => { $(id).disabled = true; });
    $("door-result").textContent = "";
    paintTickets(); paintStatus();
    log("Rehearsal opened. Ada approved Field Recording and Bo approved Bookbinding.");
    if (announce) $("announcement").textContent = "Rehearsal reset. Cy’s consent is needed.";
  }
  function linkNetwork() {
    const network = window.THIRD_SEAT_NETWORK;
    if (!network) return;
    for (const [field,label] of [["realmUrl","Exchange realm ↗"],["doorUrl","Door realm ↗"]]) {
      if (typeof network[field] !== "string" || !network[field]) continue;
      let url;
      try {url = new URL(network[field]);} catch {continue;}
      if (!["https:","http:"].includes(url.protocol)) continue;
      const link = element("a", label); link.href=url.href; $("direct-links").append(link);
    }
    $("realm-description").textContent = "Anyone can read the roster. Holders use their own funded testnet wallet to approve an exact seat. Once the ring closes, any funded wallet can submit it.";
  }
  buildTickets(); reset(false); linkNetwork();
  $("guide").addEventListener("click",guide); $("settle").addEventListener("click",settle);
  $("reset").addEventListener("click",() => reset(true));
  $("map-before").addEventListener("click",() => {model.before = true; drawMap(model.ring);});
  $("map-after").addEventListener("click",() => {model.before = false; drawMap(model.ring);});
  $("door-form").addEventListener("submit",checkIn);
  $("door-seat").addEventListener("change",() => {
    $("door-holder").value = model.holders[Number($("door-seat").value)]; $("door-result").textContent = "";
  });
  $("door-holder").addEventListener("change",() => {$("door-result").textContent = "";});
})();
