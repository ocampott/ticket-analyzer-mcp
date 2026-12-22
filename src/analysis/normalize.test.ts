import { normalizeAzure, normalizeJira, normalizeTrello } from "./normalize.js";
import { analyzeTicket } from "./index.js";
import type { AzureWorkItemResult } from "../azure.js";
import type { JiraIssueResult } from "../jira.js";
import type { TrelloCardResult } from "../trello.js";

const jiraIssue: JiraIssueResult = {
  key: "PROJ-1", summary: "Agregar login con Google", issueType: "Story",
  status: "To Do", priority: "High", assignee: "Ana", labels: ["auth"],
  components: ["web"], description: "Permitir login con Google.",
  comments: [{ author: "Bob", date: "2026-06-01T00:00:00Z", text: "ok" }],
  attachments: [], subtasks: [{ key: "PROJ-2", summary: "UI", status: "To Do" }],
  parent: null, sprint: "Sprint 1", epic: "Auth",
};

const trelloCard: TrelloCardResult = {
  name: "Fix crash al guardar", description: "La app crashea.", list: "Doing",
  labels: ["red: Blocker"], due: null, members: ["Ana"],
  comments: [{ author: "Bob", date: "2026-06-01T00:00:00Z", text: "repro" }],
  checklists: [{ name: "QA", items: [{ text: "probar", done: false }] }],
  attachments: [],
};

test("normalizeJira maps key/summary/type and metadata", () => {
  const ticket = normalizeJira(jiraIssue);
  expect(ticket.source).toBe("jira");
  expect(ticket.id).toBe("PROJ-1");
  expect(ticket.title).toBe("Agregar login con Google");
  expect(ticket.type).toBe("Story");
  expect(ticket.metadata.sprint).toBe("Sprint 1");
  expect(ticket.metadata.subtasks?.[0].key).toBe("PROJ-2");
  expect(ticket.comments[0].author).toBe("Bob");
});

test("normalizeTrello flattens checklists and sets source", () => {
  const ticket = normalizeTrello(trelloCard, "card123");
  expect(ticket.source).toBe("trello");
  expect(ticket.id).toBe("card123");
  expect(ticket.title).toBe("Fix crash al guardar");
  expect(ticket.type).toBeNull();
  expect(ticket.checklistItems).toEqual([{ text: "probar", done: false }]);
  expect(ticket.labels).toEqual(["red: Blocker"]);
});

test("normalizeAzure preserves child repro steps as analysis evidence", () => {
  const workItem: AzureWorkItemResult = {
    id: 1596, title: "Parent", workItemType: "User Story", state: "Active", reason: null,
    priority: null, assignee: null, createdBy: null, storyPoints: null, remainingWork: null,
    tags: [], iterationPath: null, areaPath: null, description: "", acceptanceCriteria: "",
    reproSteps: "", comments: [], attachments: [], url: "https://example.test/1596",
    children: [{
      id: 1660, title: "Child bug", workItemType: "Bug", state: "Active", reason: null,
      priority: null, assignee: null, createdBy: null, storyPoints: null, remainingWork: null,
      tags: [], iterationPath: null, areaPath: null, description: "", acceptanceCriteria: "",
      reproSteps: "Al abrir el perfil, la aplicación crashea.", comments: [], attachments: [],
      children: [], url: "https://example.test/1660",
    }],
    parent: null, related: [], truncated: false, nodeCount: 2,
  };

  const ticket = normalizeAzure(workItem);
  expect(ticket.metadata.children?.[0]).toMatchObject({
    reproSteps: "Al abrir el perfil, la aplicación crashea.",
  });
  const analysis = analyzeTicket(ticket);
  expect(analysis.ticketType.type).toBe("bug");
  expect(analysis.ticketType.evidence).toContain("crashea");
});

describe("Azure acceptance criteria", () => {
  const azureItem = (rootCriteria: string, childCriteria = ""): AzureWorkItemResult => ({
    id: 10, title: "Story", workItemType: "User Story", state: "Active", reason: null,
    priority: null, assignee: null, createdBy: null, storyPoints: null, remainingWork: null,
    tags: [], iterationPath: null, areaPath: null, description: "Importar asignaciones.",
    acceptanceCriteria: rootCriteria, reproSteps: "", comments: [], attachments: [],
    url: "https://example.test/10",
    children: [{
      id: 11, title: "Task", workItemType: "Task", state: "New", reason: null,
      priority: null, assignee: null, createdBy: null, storyPoints: null, remainingWork: null,
      tags: [], iterationPath: null, areaPath: null, description: "", acceptanceCriteria: childCriteria,
      reproSteps: "", comments: [], attachments: [], children: [], url: "https://example.test/11",
    }],
    parent: null, related: [], truncated: false, nodeCount: 2,
  });
  const flagged = (item: AzureWorkItemResult) =>
    analyzeTicket(normalizeAzure(item)).missingInformation.some((m) => m.field === "acceptance_criteria");

  test("a filled field is not reported missing even when the text never names it", () => {
    expect(flagged(azureItem("El proyecto queda creado con las asignaciones."))).toBe(false);
    expect(flagged(azureItem("", "La task valida el archivo."))).toBe(false);
  });

  test("an empty field everywhere is still reported", () => {
    expect(flagged(azureItem(""))).toBe(true);
  });

  test("labels each non-empty part of the description", () => {
    const ticket = normalizeAzure(azureItem("Criterio uno."));
    expect(ticket.description).toBe("Importar asignaciones.\n\nCriterios de aceptación:\nCriterio uno.");
    expect(ticket.description).not.toContain("Pasos de reproducción");
  });
});

describe("links, dates and done metadata", () => {
  const azureNode = (over: Record<string, unknown>) => ({
    id: 1, title: "T", workItemType: "Task", state: "Active", reason: null, priority: null, assignee: null,
    createdBy: null, storyPoints: null, remainingWork: null, tags: [], iterationPath: null, areaPath: null,
    description: "", acceptanceCriteria: "", reproSteps: "", comments: [], attachments: [], children: [],
    createdDate: null, changedDate: null, closedDate: null, dueDate: null, links: [], artifacts: [],
    url: "https://example.test/1", ...over,
  });

  test("normalizeAzure carries dates, links, artifacts, done and child assignee/links/due", () => {
    const item = {
      ...azureNode({
        state: "Closed", createdDate: "2026-01-01T00:00:00Z", changedDate: "2026-01-02T00:00:00Z",
        closedDate: "2026-01-03T00:00:00Z", dueDate: "2026-01-04T00:00:00Z",
        links: [
          { relation: "predecessor", id: 40, title: "Dep", type: "Task", state: "Active" },
          { relation: "successor", id: 41, title: "(work item 41 inaccesible)", type: "", state: "" },
        ],
        artifacts: [{ kind: "Pull Request", ref: "123" }],
        children: [azureNode({
          id: 2, assignee: "Ana", dueDate: "2026-02-01T00:00:00Z",
          links: [{ relation: "predecessor", id: 40, title: "Dep", type: "Task", state: "Resolved" }],
        })],
      }),
      parent: null, related: [], truncated: false, nodeCount: 2, missingChildren: [], missingLinks: [],
    } as unknown as AzureWorkItemResult;

    const { metadata } = normalizeAzure(item);
    expect(metadata.done).toBe(true);
    expect(metadata.dates).toEqual({
      created: "2026-01-01T00:00:00Z", updated: "2026-01-02T00:00:00Z", due: "2026-01-04T00:00:00Z", closed: "2026-01-03T00:00:00Z",
    });
    expect(metadata.links).toEqual([
      { relation: "predecessor", id: "40", title: "Dep", status: "Active", done: false },
      { relation: "successor", id: "41", title: "(work item 41 inaccesible)", status: null, done: null },
    ]);
    expect(metadata.artifacts).toEqual([{ kind: "Pull Request", ref: "123" }]);
    expect(metadata.children?.[0]).toMatchObject({
      assignee: "Ana", due: "2026-02-01T00:00:00Z",
      links: [{ relation: "predecessor", id: "40", title: "Dep", status: "Resolved", done: true }],
    });
  });

  test("normalizeJira carries dates, links, done and subtask done", () => {
    const ticket = normalizeJira({
      ...jiraIssue, done: false, created: "2026-01-01", updated: "2026-01-02", dueDate: "2026-01-05", resolved: null,
      subtasks: [{ key: "PROJ-2", summary: "UI", status: "Done", done: true }],
      links: [{ relation: "is blocked by", key: "PROJ-40", summary: "Dep", status: "To Do", done: false }],
    });
    expect(ticket.metadata.done).toBe(false);
    expect(ticket.metadata.dates).toEqual({ created: "2026-01-01", updated: "2026-01-02", due: "2026-01-05", closed: null });
    expect(ticket.metadata.links).toEqual([{ relation: "is blocked by", id: "PROJ-40", title: "Dep", status: "To Do", done: false }]);
    expect(ticket.metadata.subtasks?.[0].done).toBe(true);
  });
});
