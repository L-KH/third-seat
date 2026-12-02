"""Exercise pilot onboarding and the organizer's funding opt-in through the real UI."""
import base64
import json
import threading
from functools import partial
from http.server import ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright
from attendee_checkin_browser import QuietHandler, WEB


def check(browser, origin):
    proof = json.loads((WEB / "evidence/onyx.json").read_text())
    host = proof["registry"].split("/")[2]
    recipients = list(proof["actors"].values())
    network = {**proof["network"], "rpcUrl": "https://rpc.invalid", "realmPath": proof["registry"],
               "doorPath": proof["door"], "realmUrl": "#native", "doorUrl": "#door", "featuredBoard": 2}
    board = {"id": 3, "title": "Pilot", "organizer": host, "status": "draft",
             "seats": [], "settlements": 0, "lastRoute": ""}
    requests, reads = [], []
    txhash = base64.b64encode(bytes(range(32))).decode()

    def rpc(route):
        url = urlsplit(route.request.url)
        if url.path == "/status":
            result = {"node_info": {"network": "onyx-1"}}
        elif url.path == "/tx":
            result = {"height": "45", "hash": txhash, "tx_result": {"ResponseBase": {}}}
        else:
            query = parse_qs(url.query)
            path = json.loads(query["path"][0])
            if path == "bank/balances/" + host:
                value = '"6500000ugnot"'
            else:
                expression = base64.b64decode(json.loads(query["data"][0])).decode()
                reads.append(expression)
                if expression.endswith(".BoardCount()"):
                    value = "(3 uint64)"
                else:
                    assert expression.endswith(".Snapshot(3)"), expression
                    value = "(" + json.dumps(json.dumps(board)) + " string)"
            result = {"response": {"ResponseBase": {"Data": base64.b64encode(value.encode()).decode()}}}
        route.fulfill(json={"result": result}, headers={"Access-Control-Allow-Origin": "*"})

    def submit(tx):
        requests.append(tx["messages"])
        return {"status": "success", "data": {"hash": txhash}}

    context = browser.new_context(viewport={"width": 390, "height": 844},
                                  permissions=["clipboard-read", "clipboard-write"])
    context.route("**/network.js", lambda r: r.fulfill(content_type="text/javascript",
                  body="window.THIRD_SEAT_NETWORK=" + json.dumps(network)))
    context.route("https://rpc.invalid/**", rpc)
    try:
        page = context.new_page()
        page.goto(origin + "/pilot.html")
        expect(page.locator("#install")).to_be_visible()
        expect(page.locator("#attendee-guide")).to_be_visible()
        page.locator("#connect-pilot").click()
        expect(page.locator("#wallet-status")).to_contain_text("desktop Chrome")
        context.expose_function("pilotSubmit", submit)
        context.add_init_script("""
          window.adena = {
            AddEstablish: async()=>({status:"success"}),
            GetAccount: async()=>({status:"success",data:{chainId:"onyx-1",address:HOST,coins:"6500000ugnot"}}),
            DoContract: payload=>pilotSubmit(payload)
          };
        """.replace("HOST", json.dumps(host)))
        page.reload()
        page.locator("#connect-pilot").click()
        expect(page.locator("#balance-result")).to_contain_text("6.5 test GNOT")
        page.locator("#copy-address").click()
        assert page.evaluate("navigator.clipboard.readText()") == host
        page.get_by_role("radio", name="Organizer").check()
        expect(page.locator("#organizer-guide")).to_be_visible()
        page.locator("#invite").click()
        assert page.evaluate("navigator.clipboard.readText()").endswith(origin + "/pilot.html")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.get_by_role("link", name="Create a pilot board").click()
        expect(page.locator("#account")).to_have_attribute("title", host)
        expect(page.locator("#board")).to_be_hidden()
        assert not any(".Snapshot(" in e for e in reads)
        page.locator("#board-id").fill("3")
        page.locator("#lookup button").click()
        expect(page.locator("#board-title")).to_have_text("Pilot")
        roster = "\n".join(name + "," + addr for name, addr in zip(["Print","Sound","Books"], recipients))
        page.locator("#bulk-roster-text").fill(roster)
        sponsor = page.locator("#sponsor-pilot")
        expect(sponsor).not_to_be_checked()
        sponsor.check()
        page.locator("#bulk-roster-text").fill(roster.replace("Print","Art"))
        expect(sponsor).not_to_be_checked()
        sponsor.check()
        page.get_by_role("button", name="Open board and send 3 test GNOT").click()
        expect(page.locator("#notice")).to_contain_text("confirmed in block 45")
        assert len(requests) == 1 and [m["value"]["to_address"] for m in requests[0][5:]] == recipients
        assert all(m["value"]["amount"] == "1000000ugnot" for m in requests[0][5:])
    finally:
        context.close()


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(WEB)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as driver:
            browser = driver.chromium.launch()
            check(browser, f"http://127.0.0.1:{server.server_port}")
            browser.close()
            print("Pilot join, verified balance, role handoff, fresh board and optional sponsorship passed.")
    finally:
        server.shutdown()
        server.server_close()
