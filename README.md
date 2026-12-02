# Third Seat

Three workshops are full. Ada has Letterpress and wants Field Recording. Bo has Field Recording and wants Bookbinding. Cy has Bookbinding and wants Letterpress. No two attendees can help each other, and a waitlist has no vacancy to offer. The three together can all get the workshop they want.

Third Seat lets attendees name the **exact seat** they would accept. When those choices form a ring, anyone can submit it. One Gno transaction gives every participant their requested seat. The venue's separate check-in realm reads the resulting roster directly.

[Try the exchange](https://l-kh.github.io/third-seat/) · [Watch the film](https://l-kh.github.io/third-seat/watch.html) · [Inspect the public receipt](https://l-kh.github.io/third-seat/live.html?board=1)

**Live on Onyx.** Three independently signed offers settled together at block **1,526,227**. At block **1,526,228**, Cy signed for Letterpress at the venue's station. The separate admission realm confirms the matching station reference and rejects Ada's former credential. The sample attendees are project-controlled test wallets. [Native board](https://onyx.testnets.gno.land/r/g1v8fvz5nxrej2mdrxqleaw0dcrm5sl2qje8ns79/thirdseat:1) · [Venue record](https://onyx.testnets.gno.land/r/g1v8fvz5nxrej2mdrxqleaw0dcrm5sl2qje8ns79/seatdoor:1/1/g1ujdtjm7y677vv5tddwcwn5eg3eul2t92jllfzs)

[![Three workshop tickets in Third Seat, with two of three holders opted in](evidence/preview.png)](https://l-kh.github.io/third-seat/)

## Try the exchange

For a four-person session, share [Join the pilot](https://l-kh.github.io/third-seat/pilot.html) with one organizer and three attendees. Each attendee connects their own wallet and sends the organizer a public address. The organizer can fund all three with 1 Onyx test GNOT each in the same transaction that opens the roster. Funding is optional and off by default. The empty-draft guard prevents a second successful payment for that roster. The [facilitator worksheet](web/pilot-notes.md) records setup time, interventions, approvals and door outcomes.

After the session, run `node scripts/pilot-results.cjs BOARD_NUMBER` to read the live roster, settlement count and independent door results. Compare them with what the participants actually did and wanted.

Open [the interactive rehearsal](https://l-kh.github.io/third-seat/). Approve Cy's request and settle the ring. Compare the before and after owners, then try Ada's original pass at Letterpress. Reset, change Bo's requested seat to Letterpress, approve the new choice and try the resulting two-person swap. Cy keeps Bookbinding. For an offline rehearsal, open `web/index.html` from your downloaded checkout.

The [live desk](https://l-kh.github.io/third-seat/live.html?board=2) reads Onyx and asks for a wallet signature for each write. Board 2 was seeded with a complete ring anyone with a funded Onyx wallet can relay once. Its current state is visible to everyone. The [recorded walkthrough](https://l-kh.github.io/third-seat/live.html?mode=recorded&board=1&stage=withdrawn) separately shows six stages of a private-node run, including the withdrawn offer. It never requests a wallet.

## Use it for an event

KotlinConf handles workshop switches by email. Craftcation alerts waitlisted participants when a spot opens. A first Third Seat pilot would suit an event where wallet-holding attendees can exchange equal-access seats in the same time slot. Its measure of success is the number of people who get the workshop they requested even when nobody cancels. [KotlinConf FAQ](https://kotlinconf.com/faq/) · [Craftcation workshop registration](https://www.craftcationconference.com/account/workshops/)

1. In [Organizer tools](https://l-kh.github.io/third-seat/live.html?view=organizer), create a board for one time slot. Paste workshop names and public wallet addresses from a spreadsheet, review the allocations and publish the roster. Creating the draft and opening an entire roster take two signatures. The final transaction checks the draft is still empty, adds all seats and opens the board atomically. Each wallet holds at most one seat per board. Opening seals the initial roster.
2. A holder chooses an exact destination seat. They can change or withdraw this offer while the board is open.
3. A relayer supplies the ring in order, together with each seat's current revision. For the example above, the route is `1,2,3`. The last holder wants seat 1. The realm checks every edge before it moves any holder.
4. At the [admission station](https://l-kh.github.io/third-seat/gate.html), staff select a board and seat and generate a fresh QR code. The holder scans it or opens the link on their wallet device and signs `RedeemAt`. The station verifies its own 128-bit reference through the independent `seatdoor` realm before showing **Admit one**. Staff need no wallet. A previously spent seat or another station's reference cannot grant a new entry. The holder needs Adena in a supported browser or the supplied `gnokey` command.

An address identifies a wallet. The venue handles physical admission and identity checks. Board titles, seat labels, wallet addresses and preferences are public. Use workshop names as labels and keep attendee personal details off-chain.

The [recorded check-in replay](https://l-kh.github.io/third-seat/handoff.html) follows one signed local transaction from the venue’s code to the holder’s wallet and back to the venue. You can inspect both screens without installing a wallet.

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

Run `node --test` from the repository root. The suite checks the roster import, wallet and network guards, confirmation handling, admission reference and ring discovery. One test compares the live desk with an independent enumeration of all 4,096 four-seat preference graphs and redemption masks.

The [CI workflow](.github/workflows/test.yml) also exercises the wallet-free rehearsal in Chromium at four screen widths and the staff-to-holder handoff with two separate browser contexts. This catches regressions where a holder could spend a pass before receiving the venue’s code. To run those checks locally, install Python Playwright and its Chromium browser, then run `python tests/rehearsal_browser.py` and `python tests/attendee_checkin_browser.py`.

The [public receipt](https://l-kh.github.io/third-seat/live.html?board=1#public-proof) links Ada’s, Bo’s and Cy’s individual approvals, the settlement and Cy’s check-in. Each approval shows the workshop the holder gave up and the one they requested.

To verify the demonstration directly from an RPC node, run `node scripts/verify-onyx.cjs` with Node 22 or newer and an internet connection. It compares the signed transaction bytes with the transactions included in all nine Onyx blocks, checks the execution results and final owners, and queries the separate venue realm. The expected hashes are in the [public receipt index](web/evidence/onyx.json).

| Public module | Import path |
| --- | --- |
| Exchange | `gno.land/r/g1v8fvz5nxrej2mdrxqleaw0dcrm5sl2qje8ns79/thirdseat` |
| Admission | `gno.land/r/g1v8fvz5nxrej2mdrxqleaw0dcrm5sl2qje8ns79/seatdoor` |
| Ring validator | `gno.land/p/g1v8fvz5nxrej2mdrxqleaw0dcrm5sl2qje8ns79/seatcycle` |

On Linux x86-64, the installer verifies the release and writes its tools and sources into a new directory. From the repository root, run

```sh
bash scripts/install-gno-linux.sh /tmp/third-seat-tools
```

Use the environment exports printed by the installer. With the matching sources set as `GNOROOT` and `gno`, `gnokey`, and `gnodev` on your path, run the Gno suite and a signed integration scenario with

```sh
bash scripts/test-local.sh
```

The script creates three temporary wallets, starts a disposable node bound to loopback, signs the offers, exercises both rejection paths, and verifies the rotated holders through the independent door realm. It also checks first and repeated redemption. Bash, Python 3 and curl are required.

In the [recorded local run](evidence/local-chain.txt), the valid exchange landed in block 27. The independent door read recognized Cy for Letterpress and rejected Ada, its original holder. Cy redeemed the seat in block 29. The next redemption failed. The [six-stage replay fixture](web/evidence/local-run.json) includes the board and nine admission reads at each stage. A [capacity run](evidence/roster-capacity.txt) publishes 32 seats with distinct owners in one guarded transaction.

To reproduce an address-owned set of sources without broadcasting, run the following with a new output directory. The default address belongs to the Third Seat project wallet.

```sh
bash scripts/deploy.sh stage /tmp/third-seat-staged
```

## Credits

Built for the Gnome Tavern Hackathon on Gno.land. Runtime, node, CLI and gnoweb are from [Gno.land](https://github.com/gnolang/gno). Wallet integration uses the [Adena browser wallet API](https://docs.adena.app/). The app bundles [DM Serif Text](web/assets/dm-serif-text-LICENSE.txt) and Kazuhiko Arase’s [QR Code Generator](web/vendor/qrcode-LICENSE.txt).

ChatGPT, Qwen, DeepSeek and Gemini contributed concept reviews. The 69-second demo combines recorded product footage, native Onyx evidence and narration generated locally with [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M). The [84-second cinematic cut](https://l-kh.github.io/third-seat/notebook.html) edits Google NotebookLM’s miniature workshop scenes and narration together with the actual product and verified receipt data. All three attendees in the example are fictional.
