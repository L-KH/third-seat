# Third Seat

Three people are booked into the wrong workshops. Ada has Letterpress and wants Field Recording. Bo has Field Recording and wants Bookbinding. Cy has Bookbinding and wants Letterpress. No pair can make a swap that helps them both. Together they can.

Third Seat lets attendees name the **exact seat** they would accept. When those choices form a ring, anyone can submit it. One Gno transaction gives every participant their requested seat. The venue's separate check-in realm reads the resulting roster directly.

[Try the browser rehearsal](https://l-kh.github.io/third-seat/) · [Watch the 89-second demo](https://l-kh.github.io/third-seat/watch.html) · [Open the live desk](https://l-kh.github.io/third-seat/live.html)

**Public Onyx deployment is awaiting the project's first faucet deposit.** The signed three-wallet exchange recorded below ran on a private node using the Onyx runtime. The live desk shows its deployment status until the public package addresses are verified.

[![Three workshop tickets in Third Seat, with two of three holders opted in](evidence/preview.png)](https://l-kh.github.io/third-seat/)

## Try the exchange

Open [the interactive rehearsal](web/index.html) in a browser. It also runs from a downloaded copy with no install. Complete Cy's consent, withdraw it, then check the roster. All three people still hold their original seats. Restore consent, settle the ring, and check who can use Letterpress. Cy now holds it.

The rehearsal runs on your device. [The live desk](web/live.html) reads network state and requests a wallet signature for each write. The Gno realms also expose native gnoweb pages and can be called directly with `gnokey`.

## Use it for an event

1. The organizer creates a board, adds the workshop allocations and opens the board. Every seat starts with one wallet, and each wallet holds at most one seat per board. Opening seals the initial roster.
2. A holder chooses an exact destination seat. They can change or withdraw this offer while the board is open.
3. A relayer supplies the ring in order, together with each seat's current revision. For the example above, the route is `1,2,3`. The last holder wants seat 1. The realm checks every edge before it moves any holder.
4. At the door, staff look up the attendee's address in the independent admission realm. For a `READY` seat, have the holder sign `Redeem` in front of staff and observe its first transition to `CHECKED IN`. A seat already marked `CHECKED IN` has been spent. Closing a board ends trading and preserves redemption.

An address identifies a wallet. The venue handles physical admission and identity checks. Board titles, seat labels, wallet addresses and preferences are public. Use workshop names as labels and keep attendee personal details off-chain.

## Gno architecture

| Component | Responsibility | Reuse |
| --- | --- | --- |
| [seatcycle](gno/seatcycle) | Validates a proposed ring of 2–32 distinct seats, current revisions, exact preferences and redemption status. | An independent project can import the pure package and supply its own allocations. |
| [thirdseat](gno/thirdseat) | Owns the board, authenticates callers, records approvals and rotates ownership in one transaction. | Organizers and relayers use the same public methods. |
| [seatdoor](gno/seatdoor) | Imports the exchange realm and answers admission queries using its current state. | A venue can verify the new roster without syncing a second database. |

Each owner can select one outgoing preference. The live desk follows those preferences to discover closed rings. The contract revalidates the submitted route even when the caller discovered it independently.

### Why the revision matters

Suppose all three seats have revision 1. The relayer prepares `Settle(board, "1,2,3", "1,1,1")`. Cy withdraws and later chooses Letterpress again. The route looks identical, but Cy's revision is now 3. The old settlement fails and leaves the roster intact. A fresh proposal can settle with revisions `1,1,3`. After settlement, the realm clears the consumed offers.

## Development

The source uses Gno language version 0.9. The target runtime is Onyx `v1.8.0-rc.1`. Development modules use `gno.land/p/demo` and `gno.land/r/demo`. The deployment script materializes the same packages under a publisher's address-owned namespace.

The browser app uses plain HTML, CSS and JavaScript. To serve the `web` directory locally, run

```sh
python -m http.server 8080 --bind 127.0.0.1 --directory web
```

Then open `http://127.0.0.1:8080/`.

Run `node --test` from the repository root to check the browser client's RPC decoding, wallet and network guards, settlement messages, confirmation handling and ring discovery. The ring-discovery test compares the live desk with an independent enumeration of every possible four-seat preference graph and redemption mask, covering 4,096 board states.

On Linux x86-64, the installer verifies the release and writes its tools and sources into a new directory. From the repository root, run

```sh
bash scripts/install-gno-linux.sh /tmp/third-seat-tools
```

Use the environment exports printed by the installer. With the matching sources set as `GNOROOT` and `gno`, `gnokey`, and `gnodev` on your path, run the Gno suite and a signed integration scenario with

```sh
bash scripts/test-local.sh
```

The script creates three temporary wallets, starts a disposable node bound to loopback, signs the offers, exercises both rejection paths, and verifies the rotated holders through the independent door realm. It also checks first and repeated redemption. Bash, Python 3 and curl are required.

In the [recorded local run](evidence/local-chain.txt), the valid exchange landed in block 27. The independent door read recognized Cy for Letterpress and rejected Ada, its original holder. Cy redeemed the seat in block 29. The next redemption failed.

To reproduce an address-owned set of sources without broadcasting, run the following with a new output directory. The default address belongs to the Third Seat project wallet.

```sh
bash scripts/deploy.sh stage /tmp/third-seat-staged
```

## Credits

Built for the Gnome Tavern Hackathon on Gno.land. Runtime, node, CLI and gnoweb are from [Gno.land](https://github.com/gnolang/gno). Wallet integration uses the [Adena browser wallet API](https://docs.adena.app/). ChatGPT, Qwen, DeepSeek and Gemini helped explore concepts and critique the demo. The workshop scenario uses fictional participants.
