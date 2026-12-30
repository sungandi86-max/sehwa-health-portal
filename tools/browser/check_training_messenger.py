"""PC and mobile checks with the isolated training UI fixtures."""
import os

from playwright.sync_api import expect, sync_playwright

base = f"http://127.0.0.1:{os.getenv('BROWSER_FIXTURE_PORT', '4183')}"
with sync_playwright() as pw, pw.chromium.launch(channel="chrome", headless=True) as browser:
    for width in (1440, 390):
        context = browser.new_context(viewport={"width": width, "height": 900},
                                      permissions=["clipboard-read", "clipboard-write"])
        page = context.new_page()
        page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base + "/") else route.abort())
        page.goto(base + "/fixture/training-messenger-admin?inactive")
        expect(page.get_by_role("button", name="단일 QR 생성")).to_be_disabled()
        expect(page.get_by_role("button", name="링크 발급")).to_be_disabled()
        expect(page.get_by_text("미사용 교육입니다.", exact=False)).to_be_visible()
        page.goto(base + "/fixture/training-messenger-admin")
        page.get_by_role("button", name="링크 발급").click()
        expect(page.get_by_text("유효기간:", exact=False)).to_be_visible()
        page.get_by_role("button", name="링크 복사").click()
        expect(page.get_by_text("링크를 복사했습니다.")).to_be_visible()
        link = page.evaluate("navigator.clipboard.readText()")
        assert link == base + "/fixture/training-messenger-attendance?challenge=msg_fixture"
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        attendee = context.new_page()
        attendee.goto(link)
        expect(attendee.get_by_text("서명 가능", exact=True)).to_be_visible()
        expect(attendee.get_by_label("전자서명 입력 영역")).to_be_visible()
        assert attendee.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.once("dialog", lambda dialog: dialog.accept())
        page.get_by_role("button", name="링크 폐기").click()
        expect(page.get_by_text("링크를 폐기했습니다.")).to_be_visible()
        expect(page.get_by_role("button", name="링크 복사")).to_have_count(0)
        context.close()
        print(f"{width}px PASS", flush=True)
