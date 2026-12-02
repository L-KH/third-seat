"use strict";
(() => {
  const el = (id) => document.getElementById(id);
  const client = window.ThirdSeatClient, net = window.THIRD_SEAT_NETWORK;
  let address = "", pending = false;
  function role() {
    const host = document.querySelector("input[name=role]:checked").value === "organizer";
    el("organizer-guide").hidden = !host;
    el("attendee-guide").hidden = host;
  }
  if (location.hash === "#organizer") document.querySelector('input[value="organizer"]').checked = true;
  document.querySelectorAll("input[name=role]").forEach((radio) => radio.addEventListener("change", role));
  role();
  el("invite").addEventListener("click", async () => {
    const join = new URL("pilot.html", location.href);
    const invite = "Can you join a 25-minute workshop seat-swap test? Bring desktop Chrome and use your own fresh Adena wallet. I can cover the Onyx test tokens. Your wallet address and actions will be public. Choose Attendee here: " + join.href;
    try {
      await navigator.clipboard.writeText(invite);
      el("invite-status").textContent = "Invitation copied. Add your meeting time before sending.";
    } catch { el("invite-status").textContent = invite; }
  });
  el("install").hidden = !!window.adena;
  async function checkBalance() {
    const info = await client.walletAccount(window.adena, net);
    if (info.address !== address) throw new Error("Your active wallet changed. Connect again before sharing its address.");
    const amount = await client.onyxBalance(net, address);
    const whole = BigInt(amount) / 1000000n, fraction = (BigInt(amount) % 1000000n).toString().padStart(6, "0").replace(/0+$/, "");
    el("balance-result").textContent = "Onyx balance · " + whole + (fraction ? "." + fraction : "") + " test GNOT.";
  }
  async function run(task) {
    if (pending) return;
    pending = true;
    el("connect-pilot").disabled = el("balance").disabled = true;
    el("wallet-status").textContent = "";
    el("balance-result").textContent = "";
    try { await task(); }
    catch (error) { el("wallet-status").textContent = error.message || "Unable to reach the wallet. Try again."; }
    finally { pending = false; el("connect-pilot").disabled = el("balance").disabled = false; }
  }
  el("connect-pilot").addEventListener("click", () => run(async () => {
    address = "";
    el("wallet-card").hidden = true;
    el("install").hidden = !!window.adena;
    const info = await client.connectWallet(window.adena, net);
    address = info.address;
    try { sessionStorage.setItem("thirdseat.pilot." + net.chainId, address); } catch { /* Connecting from the desk still works. */ }
    el("pilot-address").textContent = address;
    el("wallet-card").hidden = false;
    el("connect-pilot").textContent = "Reconnect wallet";
    await checkBalance();
  }));
  el("balance").addEventListener("click", () => run(checkBalance));
  el("copy-address").addEventListener("click", async () => {
    try {
      const info = await client.walletAccount(window.adena, net);
      if (info.address !== address) throw new Error("Wallet changed. Connect again before copying.");
      await navigator.clipboard.writeText(address);
      el("wallet-status").textContent = "Public address copied. Send it to your organizer.";
    } catch (error) { el("wallet-status").textContent = error.message || "Select and copy the address above."; }
  });
})();
