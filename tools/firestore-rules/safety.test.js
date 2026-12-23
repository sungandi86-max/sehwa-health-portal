import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PROJECT_ID, requireLocalTarget } from "./safety.mjs";
import { suites, verifySuiteSummary } from "./suites.mjs";
for (const [project, endpoint] of [["sehwa-health-portal-v2", "127.0.0.1:8080"], ["real-qa", "127.0.0.1:8080"],
  [PROJECT_ID, "firestore.googleapis.com:443"], [PROJECT_ID, "0.0.0.0:8080"], [PROJECT_ID, "localhost:8080"],
  [PROJECT_ID, "127.0.0.1:0"], [PROJECT_ID, "127.0.0.1:99999"]]) {
  test(`runner rejects nonlocal/ambiguous target ${project} ${endpoint}`, () => assert.throws(() => requireLocalTarget(project, endpoint), /LOCAL_EMULATOR_TARGET_REQUIRED/));
}
test("runner accepts only fixed demo project and explicit loopback port", () => {
  assert.deepEqual(requireLocalTarget(PROJECT_ID, "127.0.0.1:8080"), { host: "127.0.0.1", port: 8080 });
});
test("suite coverage gate rejects skipped, missing, failed or cancelled tests", () => {
  const complete = { tests: 223, pass: 223, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
  assert.equal(verifySuiteSummary(complete, 223, 0), true);
  for (const field of ["fail", "cancelled", "skipped", "todo"]) {
    assert.equal(verifySuiteSummary({ ...complete, [field]: 1 }, 223, 0), false);
  }
  assert.equal(verifySuiteSummary({ ...complete, tests: 222, pass: 222 }, 223, 0), false);
  assert.equal(verifySuiteSummary(complete, 223, 1), false);
  assert.deepEqual(suites.isolated.map((group) => group.expected), [1, 223]);
  assert.equal(suites.coexist[0].expected, 2);
});
test("missing jar fails before Java, fixture writes or any connection", () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("run.mjs", import.meta.url))], { env: { PATH: process.env.PATH }, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /EMULATOR_JAR_REQUIRED/);
  assert.equal(result.stdout, "");
});
