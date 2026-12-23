"""Focused NHIS browser checks against the loopback-only fixture."""

import os
from pathlib import Path
from zipfile import ZipFile
from xml.etree import ElementTree

from playwright.sync_api import expect, sync_playwright


BASE = f"http://127.0.0.1:{int(os.environ.get('BROWSER_FIXTURE_PORT', '4179'))}"
OUT = Path(os.environ.get("NHIS_BROWSER_OUTPUT", "."))


def visit(page, role, phase):
    page.goto(f"{BASE}/fixture/nhis?role={role}&phase={phase}")


def check_download(page, width, scope, count):
    page.get_by_label("엑셀 다운로드 범위").select_option(scope)
    with page.expect_download() as result:
        page.get_by_role("button", name="엑셀 다운로드").click()
    download = result.value
    assert download.suggested_filename == "2026년_공단건강검진_유예신청현황.xlsx"
    path = OUT / f"ui02-{scope}-{width}.xlsx"
    download.save_as(path)
    ns = {"x": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with ZipFile(path) as book:
        sheet = ElementTree.fromstring(book.read("xl/worksheets/sheet1.xml"))
        strings = ElementTree.fromstring(book.read("xl/sharedStrings.xml"))
        assert len(sheet.findall(".//x:row", ns)) == count + 1
        assert not sheet.findall(".//x:f", ns)
        headers = ["".join(item.itertext()) for item in strings.findall("./x:si", ns)][:7]
        assert headers == ["연번", "성명", "부서", "검진 연도", "신청일", "처리 상태", "처리일"]


def check(browser, width):
    context = browser.new_context(viewport={"width": width, "height": 900})
    page = context.new_page()
    errors = []
    external = []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def route_request(route):
        if route.request.url.startswith(BASE + "/"):
            route.continue_()
        else:
            external.append(route.request.url)
            route.abort()

    page.route("**/*", route_request)
    visit(page, "health", "next")
    page.get_by_text("조사 기간 설정", exact=True).click()
    page.get_by_label("연초 조사 시작").fill("2027-01-01")
    page.get_by_label("연초 조사 마감").fill("2027-03-31")
    page.get_by_role("button", name="연초 조사 기간 저장").click()
    expect(page.get_by_text("저장했습니다.", exact=True)).to_be_visible()
    visit(page, "staff", "next")
    expect(page.get_by_role("button", name="보건교사 관리")).to_have_count(0)
    page.get_by_role("radio", name="비대상자", exact=True).check()
    expect(page.get_by_role("radio", name="공단 일반건강검진", exact=True)).to_have_count(0)
    page.get_by_role("radio", name="대상자", exact=True).check()
    page.get_by_role("radio", name="개인 종합건강검진과 공단검진 병행").check()
    page.get_by_label("검진 예정 월 (선택)").select_option("3")
    page.get_by_label("검진 예정일 (선택)").fill("2027-03-02")
    page.get_by_role("button", name="계획 저장").click()
    expect(page.get_by_text("예정: 2027-03-02", exact=False)).to_be_visible()
    page.screenshot(path=str(OUT / f"ui02-staff-{width}.png"), full_page=True)
    visit(page, "staff", "autumn")
    page.get_by_role("radio", name="올해 안에 건강검진을 받을 예정입니다.").check()
    expect(page.get_by_label("검진 예정일", exact=True)).to_be_visible()
    page.get_by_role("radio", name="올해 검진이 어려워 유예 신청을 희망합니다.", exact=True).check()
    expect(page.get_by_label("검진 예정일", exact=True)).to_have_count(0)
    page.get_by_role("button", name="제출하기", exact=True).click()
    expect(page.get_by_text("저장했습니다.", exact=True)).to_be_visible()

    visit(page, "health", "autumn")
    expect(page.get_by_text("전체 80명 · 검색 결과 80명 · 현재 표시 20명")).to_be_visible()
    page.get_by_role("button", name="미수검 40명", exact=True).click()
    expect(page.get_by_text("전체 80명 · 검색 결과 40명 · 현재 표시 20명")).to_be_visible()
    page.get_by_label("현황 필터").select_option("all")
    page.get_by_role("textbox", name="교직원 검색").fill("합성 교직원 80")
    expect(page.get_by_text("전체 80명 · 검색 결과 1명 · 현재 표시 1명")).to_be_visible()
    expect(page.get_by_role("button", name="EDI 현황 관리")).to_have_count(0)
    page.get_by_role("button", name="행정실 화면 미리보기").click()
    expect(page.get_by_text("읽기 전용 미리보기", exact=True)).to_be_visible()
    page.get_by_role("button", name="유예 신청 관리").click()
    expect(page.get_by_role("button", name="엑셀 다운로드")).to_have_count(0)
    expect(page.get_by_role("button", name="검색 결과 전체 선택")).to_have_count(0)
    page.get_by_role("button", name="보건교사 관리").click()
    page.get_by_text("행정실 권한 관리", exact=True).click()
    page.get_by_role("button", name="담당자 명단 불러오기").click()
    page.get_by_label("이름·부서·직위 검색").fill("합성 교직원 4")
    page.get_by_role("button", name="합성 교직원 4 · 연구부 · 교사", exact=True).click()
    page.get_by_label("공단검진 전용 권한 부여 확인").check()
    page.get_by_role("button", name="권한 부여").click()
    expect(page.get_by_text("저장했습니다.", exact=True)).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.screenshot(path=str(OUT / f"ui02-health-{width}.png"), full_page=True)

    visit(page, "clerk", "autumn")
    expect(page.get_by_text("행정실 권한 관리", exact=True)).to_have_count(0)
    page.get_by_role("button", name="EDI 현황 관리").click()
    page.get_by_role("textbox", name="교직원 검색").fill("합성 교직원 80")
    page.get_by_role("button", name="상세 보기").click()
    page.get_by_label("현재 기준일 기록 정정").check()
    page.get_by_label("공식 확인 결과").select_option("not_examined")
    page.get_by_role("button", name="정정 검토에 추가").click()
    expect(page.get_by_text("EDI 반영 전 확인 · 1명")).to_be_visible()
    page.get_by_label("변경 대상과 결과를 확인했습니다.").check()
    page.get_by_role("button", name="EDI 변경 반영").click()
    expect(page.get_by_text("저장 1건", exact=False)).to_be_visible()
    page.get_by_role("button", name="유예 신청 관리").click()
    page.get_by_role("textbox", name="교직원 검색").fill("합성 교직원 6")
    page.get_by_role("checkbox", name="합성 교직원 6 유예 처리 선택", exact=True).check()
    page.get_by_label("선택한 대상과 처리 결과 확인").check()
    page.get_by_role("button", name="처리 결과 기록").click()
    expect(page.get_by_text("저장 1건", exact=False)).to_be_visible()
    check_download(page, width, "all", 21)
    check_download(page, width, "pending", 11)
    check_download(page, width, "completed", 10)
    page.get_by_label("유예 처리 필터").select_option("completed")
    expect(page.get_by_text("전체 80명 · 검색 결과 10명 · 현재 표시 10명")).to_be_visible()
    page.get_by_role("checkbox", name="합성 교직원 7 유예 처리 선택", exact=True).check()
    check_download(page, width, "selected", 1)
    page.screenshot(path=str(OUT / f"ui02-clerk-{width}.png"), full_page=True)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

    visit(page, "health", "autumn")
    page.get_by_text("행정실 권한 관리", exact=True).click()
    page.get_by_role("button", name="담당자 명단 불러오기").click()
    page.get_by_role("button", name="합성 교직원 3 · 권한 관리", exact=True).click()
    page.get_by_label("공단검진 전용 권한 회수 확인").check()
    page.get_by_role("button", name="권한 회수").click()
    expect(page.get_by_text("저장했습니다.", exact=True)).to_be_visible()
    visit(page, "clerk", "autumn")
    expect(page.get_by_role("heading", name="나의 공단검진 현황")).to_be_visible()
    expect(page.get_by_role("button", name="행정실 EDI", exact=True)).to_have_count(0)
    assert not external, external
    assert not errors, errors
    context.close()
    print(f"{width}px PASS", flush=True)


with sync_playwright() as playwright:
    with playwright.chromium.launch(channel="chrome", headless=True) as chrome:
        for viewport in (1440, 390):
            check(chrome, viewport)
