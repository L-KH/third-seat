// The three packages are live in the project wallet's Onyx namespace.
(() => {
  const owner = "g1v8fvz5nxrej2mdrxqleaw0dcrm5sl2qje8ns79";
  const realm = "/r/" + owner + "/thirdseat";
  const door = "/r/" + owner + "/seatdoor";
  const explorer = "https://onyx.testnets.gno.land";
  window.THIRD_SEAT_NETWORK = Object.freeze({
    chainId: "onyx-1",
    featuredBoard: 2,
    rpcUrl: "https://rpc.onyx.testnets.gno.land",
    realmPath: "gno.land" + realm,
    doorPath: "gno.land" + door,
    realmUrl: explorer + realm,
    doorUrl: explorer + door,
  });
})();
