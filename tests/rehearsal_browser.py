"""Offline browser smoke test. Run with Python and Playwright Chromium installed."""

from itertools import product
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


REHEARSAL = (Path(__file__).resolve().parents[1] / "web" / "index.html").as_uri()
ORIGINAL = ["Ada", "Bo", "Cy"]
EXCHANGED = ["Cy", "Ada", "Bo"]


def displayed_holders(page):
    return page.locator(".ticket .stub dl > div:first-child dd").all_text_contents()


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
        expect(page.locator("#progress-count")).to_have_text("2/3")
        assert displayed_holders(page) == ORIGINAL
        assert page.locator(".workshop-art").evaluate_all(
            "images => images.every(image => image.complete && image.naturalWidth > 0)"
        )
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.keyboard.press("Tab")
        expect(page.locator(".skip-link")).to_be_focused()
        page.keyboard.press("Enter")
        page.keyboard.press("Tab")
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
        expect(page.locator("#settle")).to_be_disabled()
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
        assert not errors, errors
    finally:
        context.close()


if __name__ == "__main__":
    with sync_playwright() as playwright:
        with playwright.chromium.launch() as browser:
            for width, height in [(1440, 900), (768, 1024), (390, 844), (320, 760)]:
                check_rehearsal(browser, width, height)
                print(f"Passed offline rehearsal at {width} x {height}")
