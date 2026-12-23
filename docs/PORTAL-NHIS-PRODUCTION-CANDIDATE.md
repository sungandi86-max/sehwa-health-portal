# NHIS Production Candidate

Approved UI baseline: `04dc33187eae63cb31b3745d71a7552031008507`.
No operating data, roles, Rules, Git remote, or deployment were changed.

## Release gate

Only after the operator records final approval for this exact candidate and
an activation window, set both variables in the Vercel Production scope:

- `NHIS_CHECKUP_PRODUCTION_ENABLED=true`
- `NHIS_CHECKUP_PRODUCTION_APPROVAL=release-v1`

The approval value is a release contract identifier, not a secret or a
substitute for operator approval. Both values must match, Vercel must report
`VERCEL_ENV=production`, and the existing Firebase policy must resolve
Production. The browser embeds only the build-time Boolean; the runtime API
independently gates every request before authentication. Preview variables,
QA flags and a client flag alone cannot open Production. Leave the existing
Firebase credentials and QA configuration unchanged.

Production accepts only the configured Production Firebase project, verified
UID, active current-term assignment and a unique active match in the canonical
staff directory. That directory is read-only and deduplicated per request.
The data stays in `nhis_records_production`, `nhis_settings_production` and
`nhis_grants_production`; QA remains on the existing suffix and project.
The app makes no schema bootstrap writes and does not use the TB ledger for
Production NHIS evidence. Production evidence linking is explicitly blocked
until the certificate contract is separately verified and approved.

## First use and stop conditions

1. Recheck remote main, the live deployment, current-term assignments and
   the retained rollback target. Recheck authenticated QA with a dedicated
   Firebase project, roster and three synthetic accounts if available.
   Loopback Firestore with a synthetic token verifier is not live sign-in.
2. After final approval only, set the two Production variables before the
   approved build. Use one deploy path so Git automation does not duplicate
   a manual build. Confirm deployed SHA, no unexpected environment changes,
   12 API functions, existing login/menus/TB read-only smoke, and NHIS gates.
3. Keep survey windows unset initially. Confirm a staff account can read
   only its own record, a health teacher can manage EDI but not record
   deferrals or export without a separately approved clerk grant, and a
   nondelegated clerk cannot manage or export. Only after separate approval grant the named
   clerk and open the agreed survey window. Do not create fictitious
   production health, EDI or deferral records. No bulk grant or backfill.
4. If authentication, isolation or access checks fail, restore the previous
   READY deployment (release-prep baseline: `dpl_5CpEvM5koBQKaBPQMFVsQ56LYWdD`,
   Git `96f1730c1aff37d35040f929e2c0f5e85cf07f33`; recheck before launch).
   Remove the activation values before the next build, verify the live domain,
   and use a revert commit if needed. Do not delete NHIS documents or change
   existing data or Rules during rollback.

Focused verification: `npm run test:rules -- --suite=nhis` uses the existing
checksummed loopback runner and excludes CPR. The existing intermittent
CPR suite issue remains separate.
