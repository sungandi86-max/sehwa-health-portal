"""Desktop/mobile Chromium smoke with loopback-only synthetic API responses."""

import os
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright


BASE = f"http://127.0.0.1:{int(os.environ.get('BROWSER_FIXTURE_PORT', '4179'))}"
DEMO_ROLE = os.environ.get("NHIS_DEMO_ROLE")
OUT = Path(os.environ["NHIS_BROWSER_OUTPUT"]) if not DEMO_ROLE else None
WINDOW = {
    "revision": 1,
    "survey": {"start": "2026-01-01", "end": "2026-03-31"},
    "yearEnd": {"start": "2026-11-01", "end": "2026-12-31"},
}


def run_case(browser, width: int, role: str) -> None:
    errors: list[str] = []
    external: list[str] = []
    writes: list[dict] = []
    self_item = {"revision": 0, "ediState": "unknown", "evidenceState": "unlinked"}
    roster = [
        {"staffId": "QA01", "name": "합성 교직원 가", "department": "연구부", "revision": 2,
         "surveyResponseState": "answered", "planState": "nhis", "eligibilityState": "eligible",
         "survey": {"eligibility": "eligible", "plan": "nhis"},
         "ediState": "not_examined", "evidenceState": "recheck_required",
         "edi": {"state": "not_examined", "asOf": "2026-11-10"},
         "yearEnd": {"choice": "defer_requested"}},
        {"staffId": "QA02", "name": "합성 교직원 나", "department": "교무부", "revision": 0,
         "surveyResponseState": "unanswered", "planState": "unanswered", "ediState": "unknown"},
    ]
    ctx = browser.new_context(viewport={"width": width, "height": 900},
                              permissions=["clipboard-read", "clipboard-write"])
    page = ctx.new_page()
    page.on("pageerror", lambda failure: errors.append(str(failure)))

    def route_request(route) -> None:
        url = route.request.url
        if not url.startswith(BASE + "/"):
            external.append(urlparse(url).netloc)
            route.abort()
            return
        if "/api/" not in url:
            route.continue_()
            return
        query = parse_qs(urlparse(url).query)
        if query.get("resource") != ["nhis-checkups"]:
            route.fulfill(json={"ok": True})
            return
        assert query.get("role") == [role]
        if route.request.method == "POST":
            command = route.request.post_data_json
            writes.append(command)
            action = command["action"]
            values = command["values"]
            allowed = {
                "staff": {"survey", "yearEnd"}, "health": {"edi", "ediCorrect", "settings", "evidence", "grant"},
                "clerk": {"edi", "ediCorrect", "deferral"},
            }
            assert action in allowed[role]
            if action in ("survey", "yearEnd"):
                assert "staffId" not in command
                assert command["expectedRevision"] == self_item["revision"]
                self_item[action] = values
                self_item["revision"] += 1
                if action == "survey":
                    self_item["ediState"] = "not_examined"
            elif action in ("edi", "ediCorrect", "deferral", "evidence"):
                item = next(entry for entry in roster if entry["staffId"] == command["staffId"])
                assert command["expectedRevision"] == item["revision"]
                item["revision"] += 1
                if action in ("edi", "ediCorrect"):
                    item["edi"] = values
                    item["ediState"] = values["state"]
                if action == "deferral":
                    item["deferral"] = values
            route.fulfill(json={"ok": True})
            return
        scope = query.get("scope", ["self"])[0]
        if scope == "management":
            assert role != "staff"
            if "after" in query:
                assert query["after"] == ["QA01"]
                route.fulfill(json={"ok": True, "items": roster[1:], "next": None})
            else:
                route.fulfill(json={"ok": True, "items": roster[:1], "next": "QA01"})
        elif scope == "rounds":
            route.fulfill(json={"ok": True, "items": [roster[0]["edi"]]})
        elif scope == "evidence":
            route.fulfill(json={"ok": True, "evidenceState": "verified"})
        elif scope == "grant":
            assert role == "health"
            assert query.get("targetUid") == ["qa-fixture-uid"]
            assert query.get("staffId") == ["QA01"]
            route.fulfill(json={"ok": True, "grant": {"revision": 0, "active": False, "canGrant": True}})
        else:
            route.fulfill(json={"ok": True, "item": self_item, "window": WINDOW,
                                "today": "2026-02-10" if role == "staff" and not self_item.get("survey") else "2026-11-25",
                                "capabilities": {"survey": role == "staff" and not self_item.get("survey"),
                                                 "yearEnd": role == "staff" and bool(self_item.get("survey")),
                                                 "management": role != "staff", "health": role == "health",
                                                 "clerk": role == "clerk"}})

    page.route("**/*", route_request)
    page.goto(f"{BASE}/fixture/nhis?role={role}")
    expect(page.get_by_role("heading", name="나의 공단검진 현황")).to_be_visible()
    if DEMO_ROLE:
        page.pause()
        ctx.close()
        return
    if role == "staff":
        expect(page.get_by_role("button", name="공동 관리")).to_have_count(0)
        page.get_by_label("올해 공단검진 대상 여부").select_option("eligible")
        page.get_by_label("검진 계획", exact=True).select_option("combined")
        page.get_by_label("검진 예정일 (선택)", exact=True).fill("2026-03-02")
        page.screenshot(path=str(OUT / f"staff-{width}.png"), full_page=True)
        page.get_by_role("button", name="계획 저장").click()
        page.get_by_label("연말 응답", exact=True).select_option("defer_requested")
        page.get_by_role("button", name="연말 응답 저장").click()
        expect(page.locator("dd", has_text="검진 유예 신청 희망")).to_be_visible()
        assert [entry["action"] for entry in writes] == ["survey", "yearEnd"]
        assert writes[0]["values"]["plannedDate"] == "2026-03-02"
    else:
        page.get_by_role("button", name="공동 관리").click()
        expect(page.get_by_text("합성 교직원 가", exact=False).first).to_be_visible()
        page.get_by_role("button", name="대상자 더 보기").click()
        page.get_by_label("현황 필터").select_option("unanswered")
        expect(page.get_by_text("합성 교직원 나", exact=False).first).to_be_visible()
        expect(page.get_by_text("합성 교직원 가", exact=False)).to_have_count(0)
        page.get_by_label("현황 필터").select_option("not_examined")
        if role == "health":
            page.get_by_role("button", name="안내문 복사").click()
            expect(page.get_by_text("개인정보가 없는 공통 안내문을 복사했습니다.")).to_be_visible()
            assert "합성 교직원" not in page.evaluate("navigator.clipboard.readText()")
            page.get_by_text("행정실 권한 관리", exact=True).click()
            page.get_by_label("담당자 Firebase UID").fill("qa-fixture-uid")
            page.get_by_label("담당자 교직원 ID").fill("QA01")
            page.get_by_role("button", name="연결 확인").click()
            page.get_by_label("공단검진 전용 권한 부여 확인").check()
            page.get_by_role("button", name="권한 부여").click()
            expect(page.get_by_role("button", name="상세")).to_be_visible()
            page.get_by_role("button", name="상세").click()
            page.get_by_role("button", name="증빙 상태 및 EDI 이력 확인").click()
            expect(page.get_by_text("승인 이력 확인", exact=True)).to_be_visible()
            page.get_by_label("현재 기준일 기록 정정").check()
            page.get_by_label("공식 확인 결과").select_option("examined")
            page.screenshot(path=str(OUT / f"health-{width}.png"), full_page=True)
            page.get_by_role("button", name="EDI 정정 저장").click()
            expect(page.get_by_text("저장했습니다.", exact=True)).to_be_visible()
            assert [entry["action"] for entry in writes] == ["grant", "ediCorrect"]
        else:
            expect(page.get_by_text("행정실 권한 관리", exact=True)).to_have_count(0)
            page.get_by_role("button", name="상세").click()
            expect(page.get_by_label("기존 확인서 접수 ID")).to_have_count(0)
            page.get_by_label("현황 필터").select_option("defer_requested")
            page.get_by_role("button", name="현재 표시된 유예 대상 선택").click()
            page.get_by_label("선택 1명 · 유예 일괄 처리").select_option("processing")
            page.get_by_label("선택한 대상과 처리 결과 확인").check()
            page.screenshot(path=str(OUT / f"clerk-{width}.png"), full_page=True)
            page.get_by_role("button", name="처리 결과 기록").click()
            expect(page.get_by_text("저장 1건", exact=False)).to_be_visible()
            page.get_by_role("button", name="현재 표시된 유예 대상 선택").click()
            page.get_by_label("선택 1명 · 유예 일괄 처리").select_option("edi_processed")
            page.get_by_label("실제 처리일 (완료 시 필수)").fill("2026-11-25")
            page.get_by_label("선택한 대상과 처리 결과 확인").check()
            page.get_by_role("button", name="처리 결과 기록").click()
            expect(page.get_by_text("저장 1건", exact=False)).to_be_visible()
            assert [entry["values"]["state"] for entry in writes] == ["processing", "edi_processed"]
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert not external, external
    assert not errors, errors
    ctx.close()
    print(f"{role} {width}px PASS")


with sync_playwright() as playwright:
    if DEMO_ROLE and DEMO_ROLE not in {"staff", "health", "clerk"}:
        raise ValueError("NHIS_DEMO_ROLE must be staff, health, or clerk")
    with playwright.chromium.launch(channel="chrome", headless=not DEMO_ROLE) as chrome:
        if DEMO_ROLE:
            run_case(chrome, int(os.environ.get("NHIS_DEMO_WIDTH", "1440")), DEMO_ROLE)
        else:
            for viewport in (1440, 390):
                for actor in ("staff", "health", "clerk"):
                    run_case(chrome, viewport, actor)
