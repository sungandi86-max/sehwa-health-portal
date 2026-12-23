# PORTAL-NHIS-03 to 05

Local implementation baseline: `36859032a426c2e8df373ffefd8b6a7c06cb2393`.
No remote Preview, Production deployment, live grant, or environment change is part of this work.

- Staff: independent calendar-year survey, planned month/date, separate EDI/evidence and late-year response and processing state.
- Health office: calendar-year roster, separate survey windows, explicit UID/staff-ID delegation lookup and confirmation, existing evidence reference, EDI entry/correction, filters, and a generic clipboard notice.
- Designated office clerk: EDI work, pending deferrals and actual processing results. Individual and batch controls use the same server transitions. A batch is not atomic: each row is revision-checked, each attempted result is reported, and 401/403 stops remaining requests.

The portal links are gated by the existing QA Firebase policy plus
`VITE_NHIS_CHECKUP_QA_ENABLED=true`. The API independently requires
`NHIS_CHECKUP_QA_ENABLED=true` and a QA project; it rejects Production.
Management requires a dedicated QA roster; an explicitly shared read-only
production roster is not accepted. No additional Vercel function or Rules
deployment is required for local synthetic validation.

For a future authorized Preview, configure both flags only for a verified
isolated QA project, a dedicated QA roster and QA assignments. Use synthetic
roles and records. Existing document type and approval provenance must be
verified before any real evidence is accepted. An authenticated hosted Preview
has not been provisioned here. All Production activation remains outside scope.

Browser verification uses `tools/browser/serve.mjs` on loopback and
`tools/browser/check_nhis.py` with Chrome, intercepted synthetic responses and
non-loopback requests denied. The browser harness does not test real Firebase
authentication. The server checks and isolated Firestore Emulator suite test
permissions and actual transaction behavior separately.

### Interactive local demo

At the repository root, run `node tools/browser/serve.mjs`. In another
PowerShell terminal with Python Playwright and Chrome available, run:

```powershell
$env:NHIS_DEMO_ROLE = "staff"  # staff, health, or clerk
$env:NHIS_DEMO_WIDTH = "1440"  # use 390 for mobile
python tools/browser/check_nhis.py
```

Use the Chrome window opened by Playwright so API calls are intercepted.
No login is required and mock changes reset when the session ends. Resume
in Playwright Inspector to close the demo; stop the server with Ctrl+C.

The historical single-process CPR issue is not addressed. In the final isolated
run here, NHIS passed (1/1), but the existing CPR concurrent-retry assertion
also failed in the legacy process (222/223; 223/224 combined). No retry or
assertion change was made, and the result is PARTIAL. Chrome synthetic PC and
mobile cases passed for all three roles (6/6); targeted regression passed
241/241, the Production build passed, and the API function count was 12.
