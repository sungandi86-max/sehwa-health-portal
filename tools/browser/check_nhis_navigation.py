"""Check the existing portal and management entry points with synthetic roles."""

import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

base = f"http://127.0.0.1:{int(os.environ.get('BROWSER_FIXTURE_PORT', '4183'))}"
out = Path(os.environ["NHIS_BROWSER_OUTPUT"])
with sync_playwright() as tools, tools.chromium.launch(channel="chrome", headless=True) as browser:
    for width in (1440, 390):
        context = browser.new_context(viewport={"width": width, "height": 900})
        page = context.new_page()
        page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base + "/") else route.abort())
        page.goto(f"{base}/fixture/nhis?role=clerk&phase=autumn&links=1")
        expect(page.get_by_role("link", name="행정실 EDI 업무")).to_have_attribute("href", "/firebase-checkups/nhis?view=edi")
        page.goto(f"{base}/fixture/nhis?role=staff&phase=autumn&links=1")
        expect(page.get_by_role("link", name="신청 바로가기")).to_have_attribute("href", "/firebase-checkups/nhis#nhis-deferral")
        expect(page.get_by_role("link", name="행정실 EDI 업무")).to_have_count(0)
        expect(page.get_by_text("미수검", exact=True)).to_have_count(0)
        expect(page.get_by_role("region", name="학생 검진·별도검사")).to_have_count(0)
        for label in ["1학년 건강검진 안내", "2·3학년 결핵검진 안내", "2·3학년 소변검사 안내"]:
            expect(page.get_by_text(label, exact=True)).to_have_count(0)
        expect(page.get_by_role("link", name="결핵검진 자료 보기")).not_to_be_visible()
        page.locator("summary").get_by_text("교직원 결핵검진 안내", exact=True).click()
        expect(page.get_by_role("link", name="결핵검진 자료 보기")).to_be_visible()
        page.screenshot(path=str(out / f"nhis-checkups-entry-{width}.png"))
        for option in ["live", "published"]:
            page.goto(f"{base}/fixture/nhis?role=staff&phase=autumn&links=1&{option}=1")
            expect(page.get_by_role("region", name="학생 검진·별도검사")).to_be_visible()
            expect(page.get_by_role("link", name="일정·진행 현황 보기")).to_have_attribute("href", "/firebase-checkups/live")
            expect(page.get_by_text("1학년 건강검진 안내", exact=True)).to_have_count(0)
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.goto(f"{base}/fixture/nhis?role=staff&phase=spring&links=1")
        expect(page.get_by_role("link", name="신청 바로가기")).to_have_count(0)
        page.goto(f"{base}/fixture/nhis?role=staff&phase=autumn&status=1")
        expect(page.get_by_text("미수검", exact=True)).to_be_visible()
        expect(page.get_by_role("link", name="검진 계획 입력")).to_have_count(0)
        expect(page.get_by_role("link", name="상세 현황 보기")).to_have_attribute("href", "/firebase-checkups/nhis")

        def status_case(day, *, period=True, answered=True, open_now=False):
            page.route("**/fixture-api/nhis?*", lambda route: route.fulfill(json={
                "today": day, "window": {"survey": {"start": "2027-02-01", "end": "2027-03-31"} if period else None},
                "capabilities": {"survey": open_now},
                "item": {"ediState": "not_examined", "survey": {"plan": "nhis", "month": 5} if answered else None},
            }))
            page.goto(f"{base}/fixture/nhis?role=staff&phase=next&status=1")
            expect(page.get_by_text("미수검", exact=True)).to_be_visible()
            page.unroute("**/fixture-api/nhis?*")

        status_case("2027-02-10", answered=False, open_now=True)
        expect(page.get_by_role("link", name="검진 계획 입력")).to_have_attribute("href", "/firebase-checkups/nhis#nhis-survey")
        status_case("2027-03-31", open_now=True)
        expect(page.get_by_role("link", name="검진 계획 수정")).to_be_visible()
        page.screenshot(path=str(out / f"nhis-status-card-{width}.png"))
        status_case("2027-04-01")
        expect(page.get_by_text("공단 일반건강검진 · 예정 5월", exact=True)).to_be_visible()
        expect(page.get_by_role("link", name="검진 계획 수정")).to_have_count(0)
        for day, period in [("2027-01-31", True), ("2027-02-10", False)]:
            status_case(day, period=period)
            expect(page.get_by_text("검진 계획 제출 완료")).to_have_count(0)
            expect(page.get_by_role("link", name="검진 계획 수정")).to_have_count(0)

        page.goto(f"{base}/firebase-checkups/nhis?view=admin&role=staff&phase=autumn")
        expect(page.get_by_role("heading", name="나의 공단검진 현황")).to_be_visible()
        expect(page.get_by_role("complementary", name="관리자 업무 메뉴")).to_have_count(0)

        page.goto(f"{base}/firebase-checkups/nhis?view=admin&role=health&phase=autumn")
        expect(page.get_by_role("heading", name="공단 건강검진 관리")).to_be_visible()
        expect(page.get_by_role("heading", name="보건교사 검진 관리")).to_be_visible()
        if width == 390:
            page.locator(".workspace-menu-toggle").click()
        menu = page.get_by_role("navigation", name="관리자 업무 관리")
        for label in ["결핵검진 유형·경로 확인", "결핵검진 완료 현황", "검진 확인자료 접수", "공단 건강검진 관리", "별도검사 운영 도우미"]:
            expect(menu.get_by_role("link", name=label)).to_be_visible()
        expect(menu.get_by_role("link", name="공단 건강검진 관리")).to_have_attribute("aria-current", "page")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.screenshot(path=str(out / f"nhis-nav-health-{width}.png"))

        page.goto(f"{base}/firebase-checkups/nhis?view=edi&role=clerk&phase=autumn")
        expect(page.get_by_role("heading", name="행정실 EDI 업무")).to_be_visible()
        expect(page.get_by_label("EDI PDF 불러오기")).to_be_visible()
        expect(page.get_by_role("complementary", name="관리자 업무 메뉴")).to_have_count(0)
        expect(page.get_by_text("행정실 권한 관리", exact=True)).to_have_count(0)
        page.get_by_role("button", name="유예 신청 관리").click()
        expect(page.get_by_role("button", name="엑셀 다운로드")).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.screenshot(path=str(out / f"nhis-nav-clerk-{width}.png"))
        context.close()
        print(f"{width}px role navigation PASS", flush=True)
