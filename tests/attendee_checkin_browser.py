"""Exercise the attendee-to-staff handoff with an isolated wallet and RPC fixture."""
import base64
import json
import re
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

WEB = Path(__file__).resolve().parents[1] / "web"
NETWORK = {"chainId": "door-fixture", "rpcUrl": "https://rpc.invalid", "realmPath": "gno.land/r/demo/thirdseat",
           "doorPath": "gno.land/r/demo/seatdoor", "realmUrl": "#registry", "doorUrl": "#door"}
RECORDING = json.loads((WEB / "evidence/local-run.json").read_text(encoding="utf-8"))
SETTLED = next(s["board"] for s in RECORDING["stages"] if s["key"] == "settled")
HOLDER = SETTLED["seats"][0]["owner"]
HASH = base64.b64encode(bytes(range(32))).decode()


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def check(browser, origin, width):
    requests = []
    reference = None

    def submit(tx):
        nonlocal reference
        assert len(tx["messages"]) == 1
        call = tx["messages"][0]["value"]
        assert call["func"] == "RedeemAt" and call["caller"] == HOLDER and call["pkg_path"] == NETWORK["realmPath"]
        board, seat, ref = call["args"]
        assert (board, seat) == ("1", "1") and re.fullmatch("[a-f0-9]{32}", ref)
        assert reference is None
        requests.append(call)
        reference = ref
        return {"status": "success", "data": {"hash": HASH}}

    def rpc(route):
        url = urlsplit(route.request.url)
        if url.path == "/status":
            result = {"node_info": {"network": NETWORK["chainId"]}}
        elif url.path == "/tx":
            result = {"height": "31", "hash": HASH, "tx_result": {"ResponseBase": {"Data": None}}}
        else:
            expression = base64.b64decode(json.loads(parse_qs(url.query)["data"][0])).decode()
            if expression.endswith(".BoardCount()"):
                value = "(1 uint64)"
            elif expression.endswith(".Snapshot(1)"):
                board = json.loads(json.dumps(SETTLED))
                board["seats"][0]["redeemed"] = reference is not None
                value = "(" + json.dumps(json.dumps(board)) + " string)"
            elif expression.startswith(NETWORK["doorPath"] + ".Admission(1,1,"):
                value = '("CHECKED IN" string)' if reference else '("READY" string)'
            else:
                assert expression.startswith(NETWORK["doorPath"] + ".VerifyCheckIn(1,1,")
                challenge = re.search('"([a-f0-9]{32})"', expression)[1]
                value = "(" + str(reference == challenge).lower() + " bool)"
            data = base64.b64encode(value.encode()).decode()
            result = {"response": {"ResponseBase": {"Data": data}}}
        route.fulfill(json={"result": result}, headers={"Access-Control-Allow-Origin": "*"})

    def device():
        context = browser.new_context(viewport={"width": width, "height": 844},
                                      permissions=["clipboard-read", "clipboard-write"])
        context.route("**/network.js", lambda r: r.fulfill(content_type="text/javascript",
                      body="window.THIRD_SEAT_NETWORK=" + json.dumps(NETWORK)))
        context.route("https://rpc.invalid/**", rpc)
        context.expose_function("fixtureSubmit", submit)
        account = json.dumps({"status": "success", "data": {
            "chainId": NETWORK["chainId"], "address": HOLDER, "coins": "1000ugnot"}})
        context.add_init_script("window.adena={AddEstablish:async()=>({status:'success'}),"
                                "GetAccount:async()=>(" + account + "),DoContract:args=>fixtureSubmit(args)};")
        return context, context.new_page()

    attendee, person = device()
    staff, station = device()
    try:
        person.goto(origin + "/live.html?board=1")
        person.locator("#connect").click()
        person.get_by_role("link", name="Show my seat details").click()
        expect(person.locator("#my-seat")).to_have_text("Board 1 · Seat 1 · Letterpress")
        expect(person.locator("#holder-arrival")).to_contain_text("fresh QR code")
        expect(person.locator("#holder-panel").get_by_role("button", name=re.compile("redeem|check in", re.I))).to_have_count(0)
        expect(person.locator("#holder-panel a[href*='gate.html'], #redeem")).to_have_count(0)
        expect(person.locator("#staff-link")).to_be_hidden()
        assert requests == []

        station.goto(origin + "/live.html?board=1&seat=1&view=door&address=" + HOLDER)
        station.locator("#check-btn").click()
        expect(station.locator("#door-result")).to_contain_text("Admit one")
        station.locator("#gate-link").click()
        station.get_by_role("button", name="Create check-in code").click()
        expect(station.locator("#qr canvas")).to_be_visible()
        station.locator("#copy").click()
        attendee_link = station.evaluate("navigator.clipboard.readText()")
        person.goto(attendee_link)
        expect(person.locator("#action")).to_have_text("Sign check-in with Adena")
        assert requests == []
        person.locator("#action").click()
        expect(person.locator("#status")).to_contain_text("recorded for this station")
        station.locator("#refresh").click()
        expect(station.locator("#status")).to_contain_text("Admit one")
        assert len(requests) == 1 and requests[0]["args"][2] == parse_qs(urlsplit(attendee_link).query)["ref"][0]

        person.goto(origin + "/live.html?board=1")
        person.locator("#connect").click()
        expect(person.locator("#holder-arrival-title")).to_have_text("Already checked in")
        person.goto(origin + "/live.html?mode=recorded&board=1&seat=1&view=door&stage=settled")
        person.locator("#gate-link").click()
        expect(person.locator("#stage")).to_have_value("redeemed")
        assert urlsplit(person.url).path == "/live.html" and "mode=recorded" in person.url
        assert len(requests) == 1
    finally:
        attendee.close()
        staff.close()


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(WEB)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            for viewport in (1280, 390):
                check(browser, f"http://127.0.0.1:{server.server_port}", viewport)
                print(f"{viewport}px: seat details, no early redemption, station-bound signature, recorded handoff passed.")
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
