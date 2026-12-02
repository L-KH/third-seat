"use strict";
(() => {
  const maximumSeats = 32;
  const addressAlphabet = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
  const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  const trimSpace = (value) => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");

  // A Gno wallet is a 20-byte address encoded as Bech32 with the "g" prefix.
  function validAddress(value) {
    if (typeof value !== "string" || value.length !== 40 || !value.startsWith("g1")) return false;
    const words = [3, 0, 7]; // Bech32 HRP expansion of "g"
    for (const character of value.slice(2)) {
      const word = addressAlphabet.indexOf(character);
      if (word < 0) return false;
      words.push(word);
    }
    let checksum = 1;
    for (const word of words) {
      const top = checksum >>> 25;
      checksum = ((checksum & 0x1ffffff) << 5) ^ word;
      for (let bit = 0; bit < generators.length; bit++) {
        if (top & (1 << bit)) checksum ^= generators[bit];
      }
    }
    return checksum === 1;
  }

  function validName(value) {
    if (typeof value !== "string") return false;
    const name = trimSpace(value);
    return new TextEncoder().encode(name).length <= 80 && /^[\p{L}\p{Nd} '.,&()\-]+$/u.test(name);
  }

  function fieldsOnLine(line) {
    // Labels may contain commas. Spreadsheet paste uses tabs; CSV quotes protect commas.
    const separator = line.includes("\t") ? "\t" : ",";
    const escaped = separator === "\t" ? "\\t" : ",";
    const field = '(?:"((?:[^"]|"")*)"|([^"' + escaped + ']*))';
    const match = line.match(new RegExp("^ *" + field + " *" + escaped + " *" + field + " *$"));
    if (!match) return null;
    return [match[1] ?? match[2], match[3] ?? match[4]].map(s => trimSpace(s.replaceAll('""', '"')));
  }

  function parseRoster(text) {
    const rows = [], errors = [], firstAddressAt = new Map();
    if (typeof text !== "string" || text.length > 16384) {
      return {rows, errors: ["Paste up to 32 rows and 16,384 characters."]};
    }
    let first = true;
    for (const [index, raw] of text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/).entries()) {
      if (!trimSpace(raw)) continue;
      const line = index + 1;
      const parts = fieldsOnLine(raw);
      if (first && parts && /^(workshop|label)$/i.test(parts[0]) && /^(address|wallet)$/i.test(parts[1])) {
        first = false;
        continue;
      }
      first = false;
      if (!parts) {
        errors.push("Line " + line + " needs two columns. Use a tab or a comma, and quote names containing commas in CSV.");
        continue;
      }
      const [label, address] = parts;
      rows.push({line, label, address});
      if (!validName(label)) {
        errors.push("Line " + line + " needs a 1–80 byte workshop name. Use letters, decimal digits, spaces, or - ' . , & ( ).");
      }
      if (!validAddress(address)) {
        errors.push("Line " + line + " needs a complete lowercase g1 wallet address with a valid checksum.");
      } else if (firstAddressAt.has(address)) {
        errors.push("Line " + line + " repeats the wallet on line " + firstAddressAt.get(address) + ". Each attendee can hold one seat.");
      } else {
        firstAddressAt.set(address, line);
      }
    }
    if (rows.length < 2 || rows.length > maximumSeats) errors.push("A board needs between 2 and 32 seats.");
    return {rows, errors};
  }

  function draftBlocker(board, organizer) {
    if (!organizer) return "Connect the organizer wallet to publish.";
    if (!board) return "Create or load an empty draft board to publish.";
    if (organizer !== board.organizer) return "Connect the wallet that created this board.";
    if (board.status !== "draft" || !Array.isArray(board.seats) || board.seats.length) {
      return "Bulk publishing requires an empty draft. The current board already has seats or is sealed.";
    }
    return "";
  }

  function buildCalls(board, organizer, text) {
    const blocked = draftBlocker(board, organizer);
    if (blocked) throw new Error(blocked);
    if (!validAddress(organizer) || !Number.isSafeInteger(board.id) || board.id < 1) throw new Error("Invalid organizer or board number.");
    const {rows, errors} = parseRoster(text);
    if (errors.length) throw new Error(errors.join(" "));
    const boardId = String(board.id);
    return [
      {func: "AssertEmptyDraft", args: [boardId]},
      ...rows.map(({label, address}) => ({func: "AddSeat", args: [boardId, label, address]})),
      {func: "OpenBoard", args: [boardId]},
    ];
  }

  async function publish({text, boardId, organizer, loadBoard, sendCalls}) {
    const board = await loadBoard(boardId);
    if (!board || board.id !== boardId) throw new Error("The loaded board changed. Reload your empty draft.");
    return sendCalls(buildCalls(board, organizer, text));
  }

  function mount(element, {onPublish, allowSponsorship = false}) {
    const doc = element.ownerDocument;
    function node(tag, content) {
      const item = doc.createElement(tag);
      if (content) item.textContent = content;
      return item;
    }
    const section = node("section");
    section.className = "bulk-roster";
    const title = node("h3", "Import workshop seats");
    const label = node("label", "Workshop and public wallet");
    const input = node("textarea");
    label.htmlFor = input.id = "bulk-roster-text";
    input.rows = 5;
    input.maxLength = 16384;
    input.spellcheck = false;
    input.placeholder = "Workshop,Address";
    const help = node("p", 'Paste two spreadsheet columns or CSV, one attendee per row. Put quotes around workshop names containing commas. Seats are numbered in this order.');
    help.className = "minor";
    help.id = "bulk-roster-help";
    input.setAttribute("aria-describedby", help.id + " bulk-roster-errors");
    const example = node("button", "Use this recorded roster");
    example.type = "button";
    example.className = "quiet";
    example.hidden = true;
    const preview = node("div");
    preview.className = "roster-preview";
    const status = node("p");
    status.setAttribute("role", "status");
    const errors = node("ul");
    errors.id = "bulk-roster-errors";
    const publishButton = node("button", "Publish roster and open board");
    publishButton.type = "button";
    const eligibility = node("p");
    const funding = node("label");
    funding.className = "pilot-funding";
    const sponsor = node("input");
    sponsor.type = "checkbox";
    sponsor.id = "sponsor-pilot";
    funding.append(sponsor, doc.createTextNode("Fund these three attendees when opening the board. Each listed wallet receives 1 Onyx test GNOT. Total 3 test GNOT plus network costs."));
    eligibility.className = "minor";
    eligibility.id = "bulk-roster-eligibility";
    publishButton.setAttribute("aria-describedby", eligibility.id);
    section.append(title, label, help, example, input, status, errors, preview, funding, eligibility, publishButton);
    element.replaceChildren(section);
    let context = {}, pending = false, parsed;

    function updateEligibility() {
      const reason = context.recorded || !context.ready
        ? "Preview locally. Publishing requires a verified live network and an empty draft."
        : draftBlocker(context.board, context.account);
      const processing = pending || Boolean(context.busy);
      funding.hidden = !allowSponsorship || !context.board || context.recorded || context.board.status !== "draft" ||
        context.board.organizer !== context.account || context.board.seats.length !== 0 ||
        parsed.errors.length !== 0 || parsed.rows.length !== 3 || parsed.rows.some((r) => r.address === context.account);
      if (funding.hidden) sponsor.checked = false;
      sponsor.disabled = processing || Boolean(reason);
      publishButton.textContent = sponsor.checked ? "Open board and send 3 test GNOT" : "Publish roster and open board";
      input.disabled = processing;
      example.hidden = !context.recorded || !context.board?.seats?.length || Boolean(input.value);
      example.disabled = processing;
      publishButton.disabled = processing || Boolean(reason) || Boolean(parsed.errors.length);
      eligibility.textContent = reason || "One wallet request adds all seats and opens this draft. Opening seals the allocations.";
      if (context.board && !reason) eligibility.textContent += " Target: board " + context.board.id + ".";
    }

    function drawPreview() {
      parsed = parseRoster(input.value);
      const editing = Boolean(trimSpace(input.value));
      const issues = editing ? parsed.errors : [];
      input.setAttribute("aria-invalid", String(issues.length > 0));
      const visibleIssues = issues.slice(0, 8);
      if (issues.length > visibleIssues.length) visibleIssues.push("Fix these rows to see the remaining issues.");
      errors.replaceChildren(...visibleIssues.map(message => node("li", message)));
      status.textContent = !editing ? "" : issues.length
        ? "Review " + issues.length + (issues.length === 1 ? " issue." : " issues.")
        : parsed.rows.length + " seats ready. Check each wallet before opening.";
      preview.replaceChildren();
      if (parsed.rows.length) {
        const table = node("table");
        table.append(node("caption", "Allocation preview"));
        const head = table.createTHead().insertRow();
        for (const content of ["Seat", "Workshop", "Public wallet"]) {
          const th = node("th", content); th.scope = "col"; head.append(th);
        }
        const body = table.createTBody();
        parsed.rows.slice(0, maximumSeats).forEach(({label, address}, index) => {
          const row = body.insertRow();
          for (const value of [String(index + 1), label, address]) row.insertCell().textContent = value;
        });
        preview.append(table);
      }
      updateEligibility();
    }
    example.addEventListener("click", () => {
      if (example.hidden || example.disabled) return;
      input.value = context.board.seats.map(seat => seat.label + "\t" + seat.owner).join("\n");
      drawPreview();
      input.focus();
    });
    input.addEventListener("input", () => { sponsor.checked = false; drawPreview(); });
    sponsor.addEventListener("change", updateEligibility);
    publishButton.addEventListener("click", async () => {
      if (publishButton.disabled || pending) return;
      const request = {text: input.value, boardId: context.board.id, organizer: context.account, sponsorPilot: sponsor.checked};
      pending = true;
      updateEligibility();
      try { await onPublish(request); }
      catch (error) { status.textContent = error.message || String(error); }
      finally { pending = false; updateEligibility(); }
    });
    drawPreview();
    return {setContext(next) {
      if (next.board?.id !== context.board?.id || next.account !== context.account) sponsor.checked = false;
      context = next;
      updateEligibility();
    }};
  }

  const api = {validAddress, validName, parseRoster, buildCalls, publish, mount};
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.ThirdSeatRoster = api;
})();
