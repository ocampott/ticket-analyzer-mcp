import { consistencyAnalyzer, createConsistencyAnalyzer } from "./consistency.js";
import { deriveSignals } from "../signals.js";
import { isDone } from "../normalize.js";
import { analyzeTicket } from "../index.js";
import { renderMarkdown } from "../render.js";
import type { NormalizedTicket, TicketLink } from "../types.js";

const ticket = (over: Partial<NormalizedTicket> = {}): NormalizedTicket => ({
  source: "azure", id: "1", title: "T", description: "", type: null, status: "Active", labels: [],
  comments: [], checklistItems: [], metadata: {}, ...over,
});
type Child = NonNullable<NormalizedTicket["metadata"]["children"]>[number];
const child = (id: number, over: Partial<Child> = {}): Child => ({
  id, title: `C${id}`, type: "Task", status: "Active", done: false, description: "", acceptanceCriteria: "",
  comments: [], attachments: [], assignee: "Ana", ...over,
});
const link = (over: Partial<TicketLink> = {}): TicketLink => ({
  relation: "predecessor", id: "40", title: "Dep", status: "Active", done: false, ...over,
});
const NOW = new Date("2026-06-15T12:00:00Z");
const run = (t: NormalizedTicket) => createConsistencyAnalyzer(() => NOW).analyze({ ticket: t, signals: deriveSignals(t), partial: {} });
const messages = (t: NormalizedTicket) => (run(t).inconsistencies ?? []).map((i) => i.message);

describe("open children under a closed ticket", () => {
  test("fires high, listing at most 5 ids", () => {
    const children = [12, 13, 14, 15, 16, 17, 18].map((id) => child(id));
    const out = run(ticket({ status: "Closed", metadata: { done: true, children } }));
    expect(out.inconsistencies).toContainEqual({
      severity: "high", message: "El ticket está cerrado pero tiene 7 hijo(s) abierto(s): #12, #13, #14, #15, #16 y 2 más",
    });
  });
  test("uses the status regex when done is missing, and covers Jira subtasks", () => {
    const t = ticket({ source: "jira", status: "Done", metadata: { subtasks: [{ key: "P-2", summary: "s", status: "To Do", done: false }] } });
    expect(messages(t)).toEqual(["El ticket está cerrado pero tiene 1 hijo(s) abierto(s): P-2"]);
  });
  test("does not fire with closed children or an open root", () => {
    expect(messages(ticket({ metadata: { done: true, children: [child(2, { done: true })] } }))).toEqual([]);
    expect(messages(ticket({ metadata: { done: false, children: [child(2)] } }))).toEqual([]);
  });
});

describe("all children closed under an open ticket", () => {
  test("fires low", () => {
    expect(run(ticket({ metadata: { done: false, children: [child(2, { done: true })] } })).inconsistencies)
      .toEqual([{ severity: "low", message: "Todos los hijos están cerrados y el ticket sigue abierto." }]);
  });
  test("does not fire without children, with an open child, or when the root is done", () => {
    expect(messages(ticket())).toEqual([]);
    expect(messages(ticket({ metadata: { children: [child(2, { done: true }), child(3)] } }))).not.toContain("Todos los hijos están cerrados y el ticket sigue abierto.");
    expect(messages(ticket({ metadata: { done: true, children: [child(2, { done: true })] } }))).toEqual([]);
  });
});

describe("unassigned open children", () => {
  test("fires low for null or empty assignee only", () => {
    const children = [child(12, { assignee: null }), child(13, { assignee: "" }), child(14), child(15, { assignee: null, done: true })];
    expect(messages(ticket({ metadata: { children } }))).toEqual(["2 hijo(s) abierto(s) sin asignar: #12, #13"]);
  });
  test("skips children whose assignee is undefined", () => {
    expect(messages(ticket({ metadata: { children: [child(12, { assignee: undefined })] } }))).toEqual([]);
  });
});

describe("blocking links", () => {
  test("root blocked by a known open target fires high", () => {
    expect(run(ticket({ metadata: { links: [link()] } })).inconsistencies)
      .toEqual([{ severity: "high", message: "Bloqueado por #40 «Dep» (Active)." }]);
  });
  test("an open child blocked fires with the child id", () => {
    expect(messages(ticket({ metadata: { children: [child(12, { links: [link()] })] } })))
      .toEqual(["El hijo #12 está bloqueado por #40 «Dep» (Active)."]);
  });
  test("does not fire on done null, done true, a done root, a closed child or a non-blocking relation", () => {
    expect(messages(ticket({ metadata: { links: [link({ done: null, status: null })] } }))).toEqual([]);
    expect(messages(ticket({ metadata: { links: [link({ done: true })] } }))).toEqual([]);
    expect(messages(ticket({ metadata: { done: true, links: [link()] } }))).toEqual([]);
    expect(messages(ticket({ metadata: { children: [child(12, { done: true, links: [link()] })] } }))).not.toContain("El hijo #12 está bloqueado por #40 «Dep» (Active).");
    expect(messages(ticket({ metadata: { links: [link({ relation: "successor" })] } }))).toEqual([]);
  });
  test("Jira relation names count only for Jira", () => {
    const links = [link({ relation: "is blocked by", id: "P-40" })];
    expect(messages(ticket({ source: "jira", metadata: { links } }))).toEqual(["Bloqueado por P-40 «Dep» (Active)."]);
    expect(messages(ticket({ source: "azure", metadata: { links } }))).toEqual([]);
  });
});

describe("duplicates", () => {
  test("duplicate_of fires medium", () => {
    expect(run(ticket({ metadata: { links: [link({ relation: "duplicate_of" })] } })).inconsistencies)
      .toEqual([{ severity: "medium", message: "Marcado como duplicado de #40 «Dep»." }]);
  });
  test("Jira 'duplicates' fires, 'is duplicated by' and Azure 'duplicate' do not", () => {
    expect(messages(ticket({ source: "jira", metadata: { links: [link({ relation: "duplicates", id: "P-1" })] } }))).toEqual(["Marcado como duplicado de P-1 «Dep»."]);
    expect(messages(ticket({ source: "jira", metadata: { links: [link({ relation: "is duplicated by" })] } }))).toEqual([]);
    expect(messages(ticket({ metadata: { links: [link({ relation: "duplicate" })] } }))).toEqual([]);
  });
});

describe("overdue", () => {
  test("root and open children fire medium using the injected clock", () => {
    const t = ticket({ metadata: { dates: { due: "2026-06-01T12:00:00Z" }, children: [child(12, { due: "2026-05-30T12:00:00Z" })] } });
    expect(messages(t)).toEqual(["Vencido desde 2026-06-01.", "El hijo #12 está vencido desde 2026-05-30."]);
    expect(createConsistencyAnalyzer(() => new Date("2026-05-01T00:00:00Z")).analyze({ ticket: t, signals: deriveSignals(t), partial: {} }).inconsistencies).toEqual([]);
  });
  test("does not fire for future, unparseable, done root or done child", () => {
    expect(messages(ticket({ metadata: { dates: { due: "2026-07-01" } } }))).toEqual([]);
    expect(messages(ticket({ metadata: { dates: { due: "not a date" }, children: [child(12, { due: "nope" })] } }))).toEqual([]);
    expect(messages(ticket({ metadata: { done: true, dates: { due: "2026-06-01" } } }))).toEqual([]);
    expect(messages(ticket({ metadata: { children: [child(12, { done: true, due: "2026-06-01" })] } })).join()).not.toContain("vencido");
  });
  test("the default instance uses the real clock", () => {
    const t = ticket({ metadata: { dates: { due: "2000-01-01" } } });
    expect(consistencyAnalyzer.analyze({ ticket: t, signals: deriveSignals(t), partial: {} }).inconsistencies?.[0].message).toBe("Vencido desde 2000-01-01.");
  });
});

describe("unanswered questions", () => {
  const c = (author: string, date: string, text: string) => ({ author, date, text });
  test("most recent comment with a question goes to openQuestions", () => {
    const t = ticket({ comments: [
      c("Bob", "2026-06-02T00:00:00Z", "¿Se puede cerrar? Gracias."),
      c("Ana", "2026-06-01T00:00:00Z", "Listo."),
    ] });
    expect(run(t).openQuestions).toEqual(["Pregunta sin responder de Bob (2026-06-02): ¿Se puede cerrar?"]);
    expect(run(t).inconsistencies).toEqual([]);
  });
  test("does not fire when the latest comment has no question", () => {
    expect(run(ticket({ comments: [c("Bob", "2026-06-01", "¿Y esto?"), c("Ana", "2026-06-02", "Resuelto.")] })).openQuestions).toEqual([]);
  });
  test("falls back to array order when dates do not parse, and truncates to 200 chars", () => {
    const t = ticket({ comments: [c("Ana", "?", "ok"), c("Bob", "sin fecha", `${"x".repeat(300)}?`)] });
    const [q] = run(t).openQuestions ?? [];
    expect(q.startsWith("Pregunta sin responder de Bob (sin fecha): ")).toBe(true);
    expect(q.length).toBe("Pregunta sin responder de Bob (sin fecha): ".length + 200);
  });
  test("open children get a prefixed question; done children and done roots do not", () => {
    const comments = [c("Eva", "2026-06-01T00:00:00Z", "Falta el diseño. ¿Quién lo hace? Avisen.")];
    const t = ticket({ metadata: { children: [child(12, { comments }), child(13, { done: true, comments })] } });
    expect(run(t).openQuestions).toEqual(["Hijo #12 — Pregunta sin responder de Eva (2026-06-01): ¿Quién lo hace?"]);
    expect(run(ticket({ metadata: { done: true, children: [child(12, { comments })] }, comments })).openQuestions).toEqual([]);
  });
});

test("an inline ticket without any of the new fields yields nothing and does not throw", () => {
  const bare = { source: "jira", id: "X", title: "t", description: "", type: null, status: null, labels: [], comments: [], checklistItems: [], metadata: {} } as NormalizedTicket;
  expect(run(bare)).toEqual({ inconsistencies: [], openQuestions: [] });
});

test("pipeline: high findings reach blockingIssues and render under Inconsistencias before Preguntas abiertas", () => {
  const t = ticket({
    status: "Closed", comments: [{ author: "Bob", date: "2026-06-01", text: "¿Falta algo?" }],
    metadata: { done: true, children: [child(12)] },
  });
  const pkg = analyzeTicket(t);
  expect(pkg.blockingIssues).toContain("Inconsistencia: El ticket está cerrado pero tiene 1 hijo(s) abierto(s): #12");
  const md = renderMarkdown(pkg);
  expect(md).toContain("## Inconsistencias\n- [high] El ticket está cerrado pero tiene 1 hijo(s) abierto(s): #12");
  const bare = renderMarkdown(analyzeTicket(ticket()));
  expect(bare).not.toContain("## Inconsistencias");
});

describe("unknown and borderline data", () => {
  test("a child with an empty status is unknown, never open", () => {
    const stub = child(12, { status: "", assignee: null, due: "2026-06-01", links: [link()], comments: [{ author: "Eva", date: "2026-06-01", text: "¿Y esto?" }] });
    expect(messages(ticket({ metadata: { done: true, children: [stub] } }))).toEqual([]);
    expect(run(ticket({ metadata: { children: [stub] } }))).toEqual({ inconsistencies: [], openQuestions: [] });
  });
  test("something due today is not overdue yet", () => {
    expect(messages(ticket({ metadata: { dates: { due: "2026-06-15" } } }))).toEqual([]);
    expect(messages(ticket({ metadata: { dates: { due: "2026-06-15T12:00:00Z" } } }))).toEqual([]);
    expect(messages(ticket({ metadata: { dates: { due: "2026-06-14" } } }))).toEqual(["Vencido desde 2026-06-14."]);
  });
  test("a question mark inside a URL is not a question", () => {
    const only = (text: string) => run(ticket({ comments: [{ author: "Bob", date: "2026-06-01", text }] })).openQuestions;
    expect(only("Ver https://example.com/items?id=12&tab=2 para el detalle.")).toEqual([]);
    expect(only("Ver https://example.com/items?id=12. ¿Alcanza con eso?")).toEqual(["Pregunta sin responder de Bob (2026-06-01): ¿Alcanza con eso?"]);
  });
});

describe("review findings", () => {
  test("a predecessor inside the same tree is planned order, not a blocker", () => {
    const sibling = link({ id: "13" });
    const t = ticket({ metadata: { children: [child(12, { links: [sibling] }), child(13)] } });
    expect(messages(t)).toEqual([]);
    expect(messages(ticket({ metadata: { children: [child(12, { links: [link({ id: "40" })] })] } })))
      .toEqual(["El hijo #12 está bloqueado por #40 «Dep» (Active)."]);
  });
  test("malformed inline data is skipped instead of throwing", () => {
    const odd = ticket({
      comments: [{ author: "a", date: "2026-06-01" }, { author: "b", text: "¿Sigue?" }] as never,
      metadata: { links: [null, { relation: "predecessor", id: "40", done: false }] as never, dates: { due: 12345 as never } },
    });
    expect(run(odd)).toEqual({
      inconsistencies: [{ severity: "high", message: "Bloqueado por #40." }],
      openQuestions: ["Pregunta sin responder de b (): ¿Sigue?"],
    });
  });
  test("Spanish state names count as closed", () => {
    expect(messages(ticket({ status: "Cerrado", metadata: { children: [child(12)] } })))
      .toEqual(["El ticket está cerrado pero tiene 1 hijo(s) abierto(s): #12"]);
    expect(isDone("Finalizada")).toBe(true);
    expect(isDone("En curso")).toBe(false);
  });
  test("a custom Jira label that merely starts like 'duplicates' does not fire", () => {
    expect(messages(ticket({ source: "jira", metadata: { links: [link({ relation: "duplicated by" })] } }))).toEqual([]);
  });
});
