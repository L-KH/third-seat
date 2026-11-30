"""Offline browser smoke test. Run with Python and Playwright Chromium installed."""

from itertools import product
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


REHEARSAL = (Path(__file__).resolve().parents[1] / "web" / "index.html").as_uri()
ORIGINAL = ["Ada", "Bo", "Cy"]
EXCHANGED = ["Cy", "Ada", "Bo"]


def displayed_holders(page):
    return page.locator(".ticket .holder").all_text_contents()


def check_rehearsal(browser, width, height):
    context = browser.new_context(
        viewport={"width": width, "height": height},
        reduced_motion="reduce",
        offline=True,
    )
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        page.goto(REHEARSAL)
        expect(page.locator("#progress-count")).to_have_text("2/3 approved")
        expect(page.locator("#public-entry")).to_be_visible()
        expect(page.locator("#public-entry")).to_have_attribute("href", "live.html?board=1#public-proof")
        expect(page.locator("#public-jump")).to_be_hidden()
        assert displayed_holders(page) == ORIGINAL
        assert page.locator(".workshop-art").evaluate_all(
            "images => images.every(image => image.complete && image.naturalWidth > 0)"
        )
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.keyboard.press("Tab")
        expect(page.locator(".skip-link")).to_be_focused()
        page.keyboard.press("Enter")
        page.keyboard.press("Tab")
        expect(page.locator("#guide")).to_be_focused()
        expect(page.locator("#guide")).to_have_text("Approve as Cy")
        page.keyboard.press("Enter")
        expect(page.locator("#settle")).to_be_focused()

        for approvals in product((False, True), repeat=3):
            page.locator("#reset").click()
            for seat, approved in enumerate(approvals, start=1):
                consent = page.locator(f"#consent-{seat}")
                if (consent.get_attribute("aria-pressed") == "true") != approved:
                    consent.click()
            page.locator("#settle").focus()
            page.keyboard.press("Enter")
            if not all(approvals):
                expect(page.locator("#dispatch-hint")).to_contain_text("blocked")
                assert displayed_holders(page) == ORIGINAL
                expect(page.locator("#receipt")).to_be_hidden()
                expect(page.locator("#check-in")).to_be_disabled()

        assert displayed_holders(page) == EXCHANGED
        expect(page.locator("#settle")).to_be_hidden()
        expect(page.locator("#door-jump")).to_be_focused()
        expect(page.locator("#public-jump")).to_be_visible()
        expect(page.locator("#public-jump")).to_have_attribute("href", "live.html?board=1#public-proof")
        expect(page.locator("#public-entry")).to_be_hidden()
        page.locator("#map-before").click()
        assert page.locator(".map-name").all_text_contents() == ORIGINAL
        page.locator("#map-after").click()
        assert page.locator(".map-name").all_text_contents() == EXCHANGED
        proof = urlsplit(page.locator("#proof-jump").get_attribute("href"))
        assert proof.path == "live.html"
        assert parse_qs(proof.query) == {"mode": ["recorded"], "board": ["1"], "stage": ["settled"]}
        for index, holder in enumerate(EXCHANGED):
            row = page.locator("#receipt tbody tr").nth(index)
            expect(row.locator("td").last).to_have_text(holder)
            page.locator("#door-seat").select_option(str(index))
            page.locator("#door-holder").select_option(ORIGINAL[index])
            page.locator("#check-in").click()
            expect(page.locator("#door-result")).to_contain_text("Entry denied")
            page.locator("#door-holder").select_option(holder)
            page.locator("#check-in").click()
            expect(page.locator("#door-result")).to_contain_text("Admitted")
            page.locator("#check-in").click()
            expect(page.locator("#door-result")).to_contain_text("already been used")

        page.locator("#reset").click()
        assert displayed_holders(page) == ORIGINAL
        expect(page.locator("#door-result")).to_have_text("")
        page.locator("#destination-2").select_option("0")
        expect(page.locator("#consent-2")).to_have_attribute("aria-pressed", "false")
        page.locator("#settle").click()
        expect(page.locator("#receipt")).to_be_hidden()
        page.locator("#consent-2").click()
        page.locator("#settle").click()
        assert displayed_holders(page) == ["Bo", "Ada", "Cy"]
        expect(page.locator("#ticket-3 .ticket-result")).to_have_text("Seat retained")

        page.locator("#reset").click()
        for seat in (1, 2, 3):
            page.locator(f"#destination-{seat}").select_option("-1")
        expect(page.locator("#progress-count")).to_have_text("No closed loop")
        expect(page.locator("#settle")).to_be_hidden()
        assert displayed_holders(page) == ORIGINAL
        assert not errors, errors
    finally:
        context.close()


if __name__ == "__main__":
    with sync_playwright() as playwright:
        with playwright.chromium.launch() as browser:
            for width, height in [(1440, 900), (768, 1024), (390, 844), (320, 760)]:
                check_rehearsal(browser, width, height)
                print(f"Passed offline rehearsal at {width} x {height}")
