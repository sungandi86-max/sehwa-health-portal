# PORTAL-NHIS-EDI-IMPORT-01

Production gate baseline: `b47c976082123176c6dacad3ba707cbe37f00358`.
The approved UI outside the EDI workflow and the release gates are unchanged.

## Local demo

Start `node tools/browser/serve.mjs` with `BROWSER_FIXTURE_PORT=4183`,
then open `http://127.0.0.1:4183/fixture/nhis?role=clerk&phase=autumn`.
Use the synthetic PDF download in the demo toolbar, then load it in the
EDI tab. Select year 2026. The autumn demo uses 2026-12-21 (KST), and the
sample was received on 2026-12-16 and printed on 2026-12-21. It has three
pages with 39 entirely fictional
staff. No real PDF or extracted personal values are stored in this repo.

## Operating contract

- Only text-based EDI reports matching the verified column layout are
  supported. The browser parses the PDF using a bundled worker, with no
  PDF upload, external service, OCR, or persistent browser storage.
- Candidate matching uses name and department. Same-name, missing, duplicate
  and conflicting rows are not automatically confirmed. A reviewer chooses
  targets and explicitly confirms them before applying.
- Requests contain only the canonical staff ID, state, dates and revision
  metadata. Source dates and EDI changes go to the existing NHIS history.
  Older reports and unconfirmed same-date corrections are refused. Identical
  retries do not write. The batch is per-record and can be retried after
  reviewing the individual failures; unlisted staff are not changed.
- EDI writes are available to the health teacher and delegated EDI clerks.
  Read-only preview, deferral processing and Excel export retain their
  separate restrictions. New EDI events record the server-verified actor
  role; a dual-role actor is recorded as a health teacher.
- Reference-date comparison reads existing per-staff EDI rounds. A missing
  round is shown as unconfirmed, never interpreted as completed.

Actual Firebase sign-in and real data writes were not exercised. Before
release, approve the integrated candidate and perform the limited rollout
checks in `PORTAL-NHIS-PRODUCTION-CANDIDATE.md`. Do not activate evidence
auto-recognition as part of the EDI import.
