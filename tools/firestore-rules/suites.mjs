const nhis = "^NHIS Emulator:";
const cpr = "^real local Admin SDK: 100 synthetic staff";

export const suites = {
  nhis: [{ name: "nhis", selector: `--test-name-pattern=${nhis}`, expected: 1 }],
  isolated: [
    { name: "nhis", selector: `--test-name-pattern=${nhis}`, expected: 1 },
    { name: "legacy", selector: `--test-skip-pattern=${nhis}`, expected: 223 },
  ],
  coexist: [{ name: "coexist", selector: `--test-name-pattern=${nhis}|${cpr}`, expected: 2 }],
  matrix: [{ name: "matrix", expected: 224 }],
};

export function verifySuiteSummary(summary, expected, exitCode) {
  return exitCode === 0 && summary.tests === expected && summary.pass === expected &&
    ["fail", "cancelled", "skipped", "todo"].every((field) => summary[field] === 0);
}
