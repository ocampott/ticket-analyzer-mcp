import type { Analyzer, NormalizedTicket, Severity, TicketLink } from "../types.js";
import { isDone } from "../normalize.js";

type Finding = { severity: Severity; message: string };

const JIRA_BLOCKED_BY = /is blocked by|depends on|bloqueado por|depende de/i;
const JIRA_DUPLICATE = /^(duplicates|duplica( a)?)$/i;
const MAX_LISTED = 5;
const MAX_QUESTION = 200;

// Azure ids print as #12; Jira keys already read as KEY-1.
const ref = (t: NormalizedTicket, id: string | number): string => (t.source === "azure" ? `#${id}` : String(id));

function list(refs: string[]): string {
  const head = refs.slice(0, MAX_LISTED).join(", ");
  return refs.length > MAX_LISTED ? `${head} y ${refs.length - MAX_LISTED} más` : head;
}

function day(iso: string): string {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? iso.slice(0, 10) : new Date(time).toISOString().slice(0, 10);
}

function rootDone(t: NormalizedTicket): boolean {
  return typeof t.metadata.done === "boolean" ? t.metadata.done : isDone(t.status ?? "");
}

// A child that could not be read (truncated tree, inaccessible item) comes back with an
// empty status: its state is unknown, and reporting it as open would be a false finding.
const isOpen = (c: { done: boolean; status: string }): boolean => c.done === false && c.status !== "";

/** Children as {ref, done} for both providers; `done` undefined means unknown. */
function childStates(t: NormalizedTicket): { ref: string; done?: boolean }[] {
  return [
    ...(t.metadata.children ?? []).map((c) => ({ ref: ref(t, c.id), done: c.status === "" ? undefined : c.done })),
    ...(t.metadata.subtasks ?? []).map((s) => ({ ref: s.key, done: s.done })),
  ];
}

// An inline ticket is not validated: odd entries are skipped instead of failing the analysis.
function validLinks(links: unknown): TicketLink[] {
  return Array.isArray(links)
    ? links.filter((l): l is TicketLink => !!l && typeof l === "object" && typeof l.relation === "string")
    : [];
}

const titled = (t: NormalizedTicket, l: TicketLink): string => `${ref(t, l.id)}${l.title ? ` «${l.title}»` : ""}`;

function blocks(t: NormalizedTicket, link: TicketLink): boolean {
  return link.relation === "predecessor" || (t.source === "jira" && JIRA_BLOCKED_BY.test(link.relation));
}

// A predecessor inside the same tree is the planned order of the work, not a blocker.
function blockedBy(t: NormalizedTicket, links: unknown, tree: Set<string>): string[] {
  return validLinks(links)
    .filter((l) => blocks(t, l) && l.done === false && !tree.has(String(l.id)))
    .map((l) => `${titled(t, l)}${l.status ? ` (${l.status})` : ""}`);
}

function openChildrenFinding(t: NormalizedTicket): Finding[] {
  const open = childStates(t).filter((c) => c.done === false);
  if (!rootDone(t) || open.length === 0) return [];
  return [{ severity: "high", message: `El ticket está cerrado pero tiene ${open.length} hijo(s) abierto(s): ${list(open.map((c) => c.ref))}` }];
}

function allChildrenDoneFinding(t: NormalizedTicket): Finding[] {
  const children = childStates(t);
  if (rootDone(t) || children.length === 0 || !children.every((c) => c.done === true)) return [];
  return [{ severity: "low", message: "Todos los hijos están cerrados y el ticket sigue abierto." }];
}

function unassignedFinding(t: NormalizedTicket): Finding[] {
  const open = (t.metadata.children ?? []).filter((c) => isOpen(c) && c.assignee !== undefined && !c.assignee);
  if (open.length === 0) return [];
  return [{ severity: "low", message: `${open.length} hijo(s) abierto(s) sin asignar: ${list(open.map((c) => ref(t, c.id)))}` }];
}

function blockedFindings(t: NormalizedTicket): Finding[] {
  if (rootDone(t)) return [];
  const tree = new Set([String(t.id), ...(t.metadata.children ?? []).map((c) => String(c.id))]);
  return [
    ...blockedBy(t, t.metadata.links, tree).map((b) => ({ severity: "high" as const, message: `Bloqueado por ${b}.` })),
    ...(t.metadata.children ?? []).filter(isOpen).flatMap((c) =>
      blockedBy(t, c.links, tree).map((b) => ({ severity: "high" as const, message: `El hijo ${ref(t, c.id)} está bloqueado por ${b}.` }))),
  ];
}

function duplicateFindings(t: NormalizedTicket): Finding[] {
  return validLinks(t.metadata.links)
    .filter((l) => l.relation === "duplicate_of" || (t.source === "jira" && JIRA_DUPLICATE.test(l.relation)))
    .map((l) => ({ severity: "medium" as const, message: `Marcado como duplicado de ${titled(t, l)}.` }));
}

const localDay = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function overdue(due: unknown, now: Date): string | null {
  if (typeof due !== "string" || Number.isNaN(Date.parse(due))) return null;
  // Compared by calendar day in the local time zone: something due today is not overdue yet.
  // A date-only value already names its day; a timestamp is read as the local day it falls on.
  const dueDay = /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : localDay(new Date(due));
  return dueDay < localDay(now) ? dueDay : null;
}

function overdueFindings(t: NormalizedTicket, now: Date): Finding[] {
  const out: Finding[] = [];
  const rootDue = rootDone(t) ? null : overdue(t.metadata.dates?.due, now);
  if (rootDue) out.push({ severity: "medium", message: `Vencido desde ${rootDue}.` });
  for (const c of t.metadata.children ?? []) {
    const due = isOpen(c) ? overdue(c.due, now) : null;
    if (due) out.push({ severity: "medium", message: `El hijo ${ref(t, c.id)} está vencido desde ${due}.` });
  }
  return out;
}

type Comment = { author: string; date: string; text: string };

function unansweredQuestion(all: Comment[] | undefined): string | null {
  const comments = Array.isArray(all) ? all.filter((c) => c && typeof c.text === "string") : [];
  if (!comments.length) return null;
  const times = comments.map((c) => Date.parse(String(c.date)));
  let last = comments.length - 1;
  if (times.every((n) => !Number.isNaN(n))) {
    last = times.reduce((best, n, i) => (n >= times[best] ? i : best), 0);
  }
  const { author, date, text } = comments[last];
  // A "?" glued to what follows is a URL query string, not a question.
  const q = text.search(/\?(?![\w=&%\/#-])/);
  if (q === -1) return null;
  const start = Math.max(text.lastIndexOf(".", q), text.lastIndexOf("!", q), text.lastIndexOf("\n", q)) + 1;
  const sentence = text.slice(start, q + 1).trim().slice(0, MAX_QUESTION);
  return `Pregunta sin responder de ${author} (${day(String(date ?? ""))}): ${sentence}`;
}

function questions(t: NormalizedTicket): string[] {
  if (rootDone(t)) return [];
  const out = [unansweredQuestion(t.comments)];
  for (const c of t.metadata.children ?? []) {
    if (!isOpen(c)) continue;
    const q = unansweredQuestion(c.comments);
    out.push(q && `Hijo ${ref(t, c.id)} — ${q}`);
  }
  return out.filter((q): q is string => q !== null);
}

export function createConsistencyAnalyzer(now: () => Date = () => new Date()): Analyzer {
  return {
    name: "consistency", version: "1.0.0",
    analyze({ ticket }) {
      return {
        inconsistencies: [
          ...openChildrenFinding(ticket), ...allChildrenDoneFinding(ticket), ...unassignedFinding(ticket),
          ...blockedFindings(ticket), ...duplicateFindings(ticket), ...overdueFindings(ticket, now()),
        ],
        openQuestions: questions(ticket),
      };
    },
  };
}

export const consistencyAnalyzer = createConsistencyAnalyzer();
