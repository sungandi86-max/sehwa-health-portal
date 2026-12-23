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
        save = page.get_by_role("button", name="유예 신청하기", exact=True)
        summary = page.get_by_role("heading", name="나의 공단검진 현황").locator("..")
        expect(page.get_by_text("2026년 연초 조사 미실시")).to_have_count(0)
        expect(summary.get_by_text("미수검", exact=True)).to_be_visible()
        expect(summary.get_by_text("대상자 (공단 확인)", exact=True)).to_be_visible()
        expect(page.get_by_role("heading", name="건강검진 유예 신청")).to_be_visible()
        expect(page.get_by_role("checkbox")).to_have_count(0)
        expect(save).to_be_enabled()
        box = save.bounding_box()
        actions = save.locator("..").bounding_box()
        header = page.locator("header").filter(has=page.get_by_role("heading", name="교직원 공단 건강검진", exact=True)).bounding_box()
        body = summary.bounding_box()
        assert 40 <= box["height"] <= 44 and box["width"] < actions["width"]
        assert abs(box["x"] + box["width"] - actions["x"] - actions["width"]) < 2
        assert abs(header["x"] - body["x"]) < 2 and abs(header["width"] - body["width"]) < 2
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.screenshot(path=str(out / f"nhis-deferral-final-{width}.png"), full_page=True)
        save.click()
        page.get_by_role("dialog", name="건강검진 유예 신청").get_by_role("button", name="취소", exact=True).click()
        expect(save).to_be_enabled()
        expect(page.get_by_text("저장했습니다.", exact=True)).to_have_count(0)
        save.click()
        page.get_by_role("dialog", name="건강검진 유예 신청").get_by_role("button", name="신청", exact=True).click()
        expect(page.get_by_text("저장했습니다.", exact=True)).to_be_visible()
        expect(page.get_by_text("신청 상태: 유예 희망 접수 완료", exact=True)).to_be_visible()
        expect(page.get_by_text("접수 기간 안에 취소할 수 있습니다.", exact=True)).to_be_visible()
        expect(save).to_have_count(0)
        page.get_by_role("button", name="유예 희망 취소").click()
        expect(save).to_be_enabled()
        page.goto(f"{base}/firebase-checkups/nhis?view=admin&role=health&phase=autumn")
        row = page.get_by_role("row").filter(has=page.get_by_text("합성 교직원 2", exact=True))
        row.get_by_role("button", name="상세 보기").click()
        expect(page.get_by_text("2026년 개별 확인 내용 등록", exact=True)).to_be_visible()
        page.get_by_label("본인 전달 내용").select_option("completed_reported")
        page.get_by_label("실제 검진일 (선택)").fill("2026-12-15")
        page.get_by_text("교직원 본인이 전달한 내용임을 확인했습니다.").click()
        page.get_by_role("button", name="개별 확인 저장").click()
        expect(row.get_by_text("검진 완료 전달 · 2026-12-15", exact=False)).to_be_visible()
        expect(row.get_by_text("미수검", exact=True)).to_be_visible()
        row.get_by_role("button", name="상세 보기").click()
        page.once("dialog", lambda dialog: dialog.accept())
        page.get_by_role("button", name="개별 확인 취소").click()
        expect(row.get_by_text("검진 완료 전달 · 2026-12-15", exact=False)).to_have_count(0)
        page.goto(f"{base}/firebase-checkups/nhis?view=edi&role=clerk&phase=autumn")
        row.get_by_role("button", name="상세 보기").click()
        expect(page.get_by_text("2026년 개별 확인 내용 등록", exact=True)).to_have_count(0)
        context.close()
        print(f"{width}px PASS", flush=True)
