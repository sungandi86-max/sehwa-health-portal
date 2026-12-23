"""Exercise the employee year-end form against the loopback fixture."""

import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


base = f"http://127.0.0.1:{int(os.environ.get('BROWSER_FIXTURE_PORT', '4183'))}"
out = Path(os.environ["NHIS_BROWSER_OUTPUT"])
with sync_playwright() as pw, pw.chromium.launch(channel="chrome", headless=True) as browser:
    for width in (1440, 390):
        context = browser.new_context(viewport={"width": width, "height": 900})
        page = context.new_page()
        page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base + "/") else route.abort())
        page.goto(f"{base}/fixture/nhis?role=staff&phase=autumn")
        save = page.get_by_role("button", name="제출하기", exact=True)
        summary = page.get_by_role("heading", name="나의 공단검진 현황").locator("..")
        expect(summary.get_by_text("2026년 연초 조사 미실시")).to_be_visible()
        expect(summary.get_by_text("미수검", exact=True)).to_be_visible()
        expect(summary.get_by_text("조사 참여 여부", exact=True)).to_be_visible()
        expect(summary.get_by_text("미제출", exact=True)).to_be_visible()
        expect(page.get_by_role("heading", name="건강검진 현황 및 유예 희망 조사")).to_be_visible()
        expect(save).to_be_disabled()
        planned = page.get_by_label("검진 예정일", exact=True)
        expect(planned).to_have_count(0)
        page.locator("label").filter(has_text="올해 안에 건강검진을 받을 예정입니다.").click(position={"x": 150, "y": 20})
        expect(planned).to_be_visible()
        expect(save).to_be_enabled()
        defer = "올해 검진이 어려워 유예 신청을 희망합니다."
        page.locator("label").filter(has_text=defer).click(position={"x": 150, "y": 20})
        expect(planned).to_have_count(0)
        expect(page.get_by_text("유예 희망 응답은 공단 신청이 아닙니다.", exact=False)).to_be_visible()
        box = save.bounding_box()
        options = page.get_by_role("group", name="현재 검진 상황을 선택해 주세요.").bounding_box()
        assert 44 <= box["height"] <= 48 and box["y"] >= options["y"] + options["height"] - 1
        if width == 390:
            assert abs(box["width"] - options["width"]) < 2
        else:
            assert box["width"] < options["width"] and abs(box["x"] + box["width"] - options["x"] - options["width"]) < 2
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.screenshot(path=str(out / f"nhis-staff-polish-{width}.png"), full_page=True)
        save.click()
        expect(page.get_by_text("저장했습니다.", exact=True)).to_be_visible()
        expect(summary.get_by_text("제출 완료", exact=True)).to_be_visible()
        expect(summary.get_by_text(f"제출 내용: {defer}", exact=True)).to_be_visible()
        expect(page.get_by_role("radio", name=defer)).to_be_checked()
        expect(page.get_by_role("button", name="제출 내용 수정")).to_be_enabled()
        context.close()
        print(f"{width}px PASS", flush=True)
