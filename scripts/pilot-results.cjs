// Read only. Compare this output with the facilitator's observations.
"use strict";
const { verifyNetwork, evaluate, parseSnapshot } = require("../web/live.js");
const { network, registry, door, actors } = require("../web/evidence/onyx.json");

async function main() {
  const input = process.argv[2];
  const id = Number(input);
  if (!/^[1-9]\d*$/.test(input || "") || !Number.isSafeInteger(id) || id <= 2)
    throw new Error("Use node scripts/pilot-results.cjs BOARD_NUMBER with the new event board. Boards 1 and 2 are demos.");
  await verifyNetwork(network);
  const board = parseSnapshot(await evaluate(network, registry, `Snapshot(${id})`), id);
  const holders = board.seats.map((s) => s.owner);
  if (holders.length !== 3 || new Set([board.organizer, ...holders]).size !== 4)
    throw new Error("This board does not have one distinct organizer and three distinct attendee wallets.");
  const demoWallets = new Set([registry.split("/")[2], ...Object.values(actors)]);
  if ([board.organizer, ...holders].some((address) => demoWallets.has(address)))
    throw new Error("A project demonstration wallet is part of this roster. Use the participants’ own wallets.");
  const seats = await Promise.all(board.seats.map(async (seat) => ({
    seat: seat.id, workshop: seat.label, currentHolder: seat.owner,
    admission: await evaluate(network, door, `Admission(${id},${seat.id},address("${seat.owner}"))`),
  })));
  console.log(JSON.stringify({
    checkedAt: new Date().toISOString(), chain: network.chainId, board: id, title: board.title,
    status: board.status, organizer: board.organizer, settlements: board.settlements,
    lastRoute: board.lastRoute, checkedIn: seats.filter((s) => s.admission === "CHECKED IN").length, seats,
  }, null, 2));
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
