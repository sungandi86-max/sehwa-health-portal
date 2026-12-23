# PORTAL-NHIS-02

Baseline: `96f1730c1aff37d35040f929e2c0f5e85cf07f33`.
No UI, live grants, Rules deployment, or Production activation is included.

## Boundary

`/api/firebase/staff-directory?resource=nhis-checkups` requires the existing
current-term Firebase assignment and a canonical staff ID. It rejects all
environments except isolated QA with `NHIS_CHECKUP_QA_ENABLED=true`. The
Firestore project is independently validated. No deployment setting was added.
New collections remain behind the existing catch-all client Rules denial.

## Contract

GET takes `calendarYear` and `scope` (default `self`, or `management`,
`rounds`, or `evidence`). Management uses the isolated canonical roster and
joins a page of up to 100 active staff by staff ID without creating records.
Unregistered rows have revision 0 and explicit unknown/unanswered states.
Pass `next` as `after` for management and rounds if present. Rounds and
evidence need a staff ID. Evidence returns only a status; management list
intentionally defers live revalidation to the detail request.

POST takes `action`, `values`, `requestId`, `expectedRevision`, and where
applicable `calendarYear`, `staffId`, `targetUid`. Commands:

| Command | Authority | Effect |
| --- | --- | --- |
| survey / yearEnd | Active staff, self only | Separate responses in configured KST windows; year-end requires known non-examination |
| settings | Health teacher | Independent, ordered calendar-year survey windows |
| grant / revoke | Health teacher, explicit confirmation | QA designation scoped to UID, staff ID and current assignment; grant validates target assignment |
| edi | Health teacher or designated clerk | Explicit per-person determination, one record per EDI reference date; no inference from omissions |
| ediCorrect | Health teacher or designated clerk | Correct the currently effective reference date using the same asOf/state payload; prior rounds are not reopened |
| deferral | Designated clerk | Requested -> processing -> EDI processed or closed without processing |
| evidence | Health teacher | Read-only reference binding after matching exact document type, person, calendar year, checkup date, current review and confirmation audit |

`nhis_records_qa/{year}_{staffId}` stores survey, EDI, year-end response,
deferral and evidence independently. `nhis_settings_qa/{year}` and
`nhis_grants_qa/{uid}` store survey windows and designations. The transaction
updates the current document, appends history, and creates an actor-scoped
request receipt. EDI also appends a date-keyed round with before/after
comparison. A correction preserves the original round and appends a
revision-keyed correction with the prior state, actor and timestamp.
Revision mismatch and conflicting request ID reuse return 409.
Existing source documents and attachments are never written.

## Next gate

The evidence label is deliberately exact and fail-closed. The actual receipt
type, calendar-year date format and usable approval provenance must be confirmed
before enabling any real workflow. Self and evidence detail revalidate the
link against the current approval and return `verified`, `invalid`,
`recheck_required` (including read failure), or `unlinked`. None changes
EDI completion. Neither staff nor clerks receive submission IDs, file IDs,
URLs, or student data.
The existing QA TB UI does not create a real confirmation history; the current
contract uses synthetic fixtures for approvals. Before rollout verify the
real document contract and correction policy for older rounds, and build
the filter and survey UI. The server remains unconditionally closed in
Production. For isolated integration run `npm run test:rules` using a
checksum-verified Firestore Emulator 1.19.8 JAR and a Java 21 runtime.

## 02A verification and NHIS-03 handoff

Status: PARTIAL. The real loopback NHIS test passes. The full Rules/Emulator
matrix returned 223/224 twice; the existing offline CPR concurrent-recovery
test failed. No assertion was waived and the CPR path was not edited.
This is not a Production enablement gate pass.

Use management paging for the active roster; distinguish unanswered survey,
undecided plan, and unknown EDI. For a selected row use the evidence detail
scope rather than deriving verification from the list row. Display a
correction as `latestCorrection` over its original round and submit the
current roster revision. On 409 reload the row rather than force retrying
a conflicting operation. The response never includes attachment references.

## 02D test execution contract

- `npm run test:rules`: fresh loopback Emulator, NHIS integration in one
  Node process (1 test), then legacy matrix in another (223 tests).
  The legacy process excludes only the NHIS case already executed in the first
  process; the existing CPR concurrent-recovery assertions run unchanged.
  A nonzero exit, timeout, missing evidence, missing tests, skips, cancellation
  or any failure prevents the aggregate gate from passing. Both groups run
  once; failure is not retried or converted into success.
- `npm run test:rules -- --suite=coexist`: one Node process runs the entire
  NHIS integration case followed by the entire legacy CPR concurrency case,
  including the synthetic rollback and simultaneous retries.
- `npm run test:rules -- --suite=matrix`: diagnostic single-process execution
  of all 224; this is not an alias for the isolated gate.

Each invocation validates the pinned JAR, binds an ephemeral loopback port,
uses the fixed demo project and strips credential variables. Groups run
serially with separate process and working directory. The NHIS Admin Firestore
client is terminated before cleanup; the global test hook clears the demo
Firestore, awaits Rules SDK cleanup and records evidence before the next
process starts. CPR uses its own named Admin app and existing termination.
The runner stops the Emulator and removes its temporary working directory.
The suite result JSON records test counts and exit status per process, separate
from the accumulated scenario evidence.

02C reproduced `INVALID_ARGUMENT: Transaction is invalid or closed.` with
CPR executing before NHIS. Process isolation is a distinct verification
contract, not a fix for that intermittent monolithic-matrix failure. Neither
CPR nor NHIS runtime code is changed by this contract.

02D verification on Node 22.23.3, Java 21.0.13.1 and Firestore Emulator
1.19.8: isolated mode passed 224/224 on three consecutive new Emulator
instances, each with 1/1 NHIS and 223/223 legacy. The ordered legacy names
matched the original baseline for all three runs. Coexistence passed 2/2.
These results do not establish stability of the unfiltered single-process
matrix. NHIS-03 implementation and all live changes still require approval.
