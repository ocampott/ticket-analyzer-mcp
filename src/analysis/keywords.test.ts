import {
  TICKET_TYPE_KEYWORDS, RISK_CATEGORY_KEYWORDS, RISK_BASE_SEVERITY,
  DEPENDENCY_INFERENCE, QUALITY_CHECKS,
} from "./keywords.js";

test("every ticket type has bilingual keywords", () => {
  for (const type of ["feature", "bug", "refactor", "technical_debt", "spike", "infrastructure", "security", "performance"] as const) {
    expect(TICKET_TYPE_KEYWORDS[type].length).toBeGreaterThan(2);
  }
});

test("every risk category has keywords and a base severity", () => {
  for (const category of ["auth", "payments", "security", "database", "infrastructure", "data-loss", "external-provider"] as const) {
    expect(RISK_CATEGORY_KEYWORDS[category].length).toBeGreaterThan(2);
    expect(["low", "medium", "high"]).toContain(RISK_BASE_SEVERITY[category]);
  }
});

test("login google inference rule exists", () => {
  const rule = DEPENDENCY_INFERENCE.find((rule) => rule.match.some((match) => match.includes("google")));
  expect(rule?.implies).toContain("OAuth");
});

test("quality checks cover the seven required fields", () => {
  const fields = QUALITY_CHECKS.map((qualityCheck) => qualityCheck.field);
  for (const field of ["acceptance_criteria", "rollback_plan", "dependencies", "edge_cases", "constraints", "testing_requirements", "success_metrics"]) {
    expect(fields).toContain(field);
  }
});

import { countHits, deriveSignals } from "./signals.js";
import type { NormalizedTicket } from "./types.js";

const withText = (description: string): NormalizedTicket => ({
  source: "jira", id: "X-1", title: "", description, type: null, status: null,
  labels: [], comments: [], checklistItems: [], metadata: {},
});
const hits = (text: string, terms: string[]) => countHits(deriveSignals(withText(text)), terms);

test("single words match whole tokens, not substrings", () => {
  expect(hits("the latest build", ["test"])).toEqual([]);
  expect(hits("update the address", ["add"])).toEqual([]);
});

test("single words still match themselves, their plurals and listed inflections", () => {
  expect(hits("run the tests", ["test"])).toEqual(["test"]);
  expect(hits("hay errores", ["error"])).toEqual(["error"]);
  expect(hits("testing the flow", QUALITY_CHECKS.find((c) => c.field === "testing_requirements")!.present)).toEqual(["testing"]);
  expect(hits("se crasheo al guardar", TICKET_TYPE_KEYWORDS.bug)).toEqual(["crasheo"]);
});

test("phrases and punctuated terms keep substring matching", () => {
  expect(hits("hay un null pointer", ["null pointer"])).toEqual(["null pointer"]);
  expect(hits("el pipeline de ci/cd falla", ["ci/cd"])).toEqual(["ci/cd"]);
});

test("keeps the word forms the substring rule used to catch", () => {
  const hits = (text: string, terms: string[]) => countHits(deriveSignals({
    id: "1", source: "jira", title: text, description: "", labels: [], comments: [], checklistItems: [], metadata: {},
  } as never), terms);
  expect(hits("Terminar la implementación del export", TICKET_TYPE_KEYWORDS.feature)).toContain("implementación");
  expect(hits("Soportar oauth2 en el login", RISK_CATEGORY_KEYWORDS.auth)).toEqual(expect.arrayContaining(["oauth2", "login"]));
  expect(hits("Falta testear el flujo", QUALITY_CHECKS.find((c) => c.field === "testing_requirements")!.present)).toContain("testear");
  expect(hits("The dropdown renders a testable author field", RISK_CATEGORY_KEYWORDS.database)).toEqual([]);
});
