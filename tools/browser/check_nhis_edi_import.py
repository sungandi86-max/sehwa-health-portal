"""Synthetic PDF upload exercise. All network traffic is loopback only."""

import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


base = f"http://127.0.0.1:{int(os.environ.get('BROWSER_FIXTURE_PORT', '4183'))}"
out = Path(os.environ["NHIS_BROWSER_OUTPUT"])
with sync_playwright() as pw, pw.chromium.launch(channel="chrome", headless=True) as chrome:
    for width in (1440, 390):
        context = chrome.new_context(viewport={"width": width, "height": 900})
        page = context.new_page()
        external = []
        sent = []

        def route_request(route):
            request = route.request
            if not request.url.startswith(base + "/"):
                external.append(request.url)
                return route.abort()
            if request.method == "POST":
                body = request.post_data_json
                assert body["action"] == "ediImport"
                assert set(body) == {"action", "calendarYear", "staffId", "expectedRevision", "requestId", "values"}
                assert set(body["values"]) == {"asOf", "state", "received", "printed", "confirmedCorrection"}
                sent.append(body)
                if len(sent) == 2:
                    return route.fulfill(status=503, json={"ok": False, "message": "합성 일시 오류"})
            return route.continue_()

        page.route("**/*", route_request)
        for role in ("staff", "health"):
            page.goto(f"{base}/fixture/nhis?role={role}&phase=autumn")
            if role == "health":
                page.get_by_role("button", name="행정실 화면 미리보기").click()
                page.get_by_role("button", name="EDI 현황 관리").click()
            expect(page.get_by_label("EDI PDF 불러오기")).to_have_count(0)
        sample = page.request.get(f"{base}/fixture-api/nhis-sample.pdf")
        assert sample.ok
        pdf = {
            "name": "nhis-edi-synthetic.pdf", "mimeType": "application/pdf", "buffer": sample.body()
        }
        if width == 1440:
            page.goto(f"{base}/fixture/nhis?role=clerk&phase=spring")
            page.get_by_role("button", name="EDI 현황 관리").click()
            expect(page.get_by_label("EDI PDF 불러오기")).to_be_enabled()
            page.get_by_label("EDI PDF 불러오기").set_input_files(pdf)
            expect(page.get_by_role("alert")).to_contain_text("오늘(2026-02-10)보다 늦습니다.")
        page.goto(f"{base}/fixture/nhis?role=clerk&phase=autumn")
        expect(page.get_by_text("합성 시연 · 2026-12-21")).to_be_visible()
        page.get_by_role("button", name="EDI 현황 관리").click()
        if width == 1440:
            page.get_by_label("검진 연도").select_option("2025")
            expect(page.get_by_label("EDI PDF 불러오기")).to_be_enabled()
            page.get_by_label("EDI PDF 불러오기").set_input_files(pdf)
            expect(page.get_by_role("alert")).to_contain_text("연도가 다릅니다.")
            page.get_by_label("검진 연도").select_option("2026")
        expect(page.get_by_label("EDI PDF 불러오기")).to_be_enabled()
        page.get_by_label("EDI PDF 불러오기").set_input_files(pdf)
        expect(page.get_by_label("자료 기준일")).to_have_value("2026-12-16")
        expect(page.get_by_text("추출 39명 · 수검 완료 22명 · 미수검 16명 · 비대상 1명")).to_be_visible(timeout=30000)
        expect(page.get_by_role("button", name="0건 일괄 반영")).to_be_disabled()
        assert not sent
        page.get_by_role("button", name="이름·부서 일치 후보 39명 선택").click()
        check = page.get_by_label("선택한 교직원과 기준일, 변경할 상태를 확인했습니다.")
        check.check()
        page.screenshot(path=str(out / f"edi01-preview-{width}.png"))
        page.get_by_role("button", name="39건 일괄 반영").click()
        expect(page.get_by_text("반영 38건 · 중복 건너뜀 0건 · 실패 1건 · 미실행 0건")).to_be_visible(timeout=30000)
        expect(page.get_by_role("button", name="1건 일괄 반영")).to_be_enabled()
        check.check()
        page.get_by_role("button", name="1건 일괄 반영").click()
        expect(page.get_by_text("반영 1건 · 중복 건너뜀 0건 · 실패 0건 · 미실행 0건")).to_be_visible()
        expect(page.get_by_role("button", name="0건 일괄 반영")).to_be_disabled()
        page.get_by_text("회차별 현황 비교", exact=True).click()
        page.get_by_label("비교 기준일").fill("2026-12-16")
        page.get_by_role("button", name="직전 기록과 비교").click()
        expect(page.get_by_text("이번 회차 미확인 41명", exact=False)).to_be_visible()
        assert len(sent) == 40
        page.goto(f"{base}/fixture/nhis?role=health&phase=autumn")
        page.get_by_role("button", name="EDI 현황 관리").click()
        expect(page.get_by_label("EDI PDF 불러오기")).to_be_enabled()
        page.get_by_label("EDI PDF 불러오기").set_input_files(pdf)
        page.get_by_label("자료 기준일").fill("2026-12-17")
        page.get_by_label("PDF 1번 대상 확인", exact=True).select_option("DEMO-021")
        check.check()
        page.get_by_role("button", name="1건 일괄 반영").click()
        expect(page.get_by_text("반영 1건 · 중복 건너뜀 0건 · 실패 0건 · 미실행 0건")).to_be_visible()
        page.get_by_role("button", name="유예 처리 현황").click()
        expect(page.get_by_role("button", name="엑셀 다운로드")).to_have_count(0)
        expect(page.get_by_role("button", name="처리 결과 기록")).to_have_count(0)
        assert not external
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        context.close()
        print(f"{width}px: 39 parsed, 38+1 applied, 41 not present, no external requests", flush=True)
