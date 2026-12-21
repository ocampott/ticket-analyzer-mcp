import { jest } from "@jest/globals";
import { featureAmbiguous } from "./__fixtures__/tickets.js";

const sampleIssue = {
  key: "PROJ-16",
  fields: {
    summary: "Agregar login con Google", issuetype: { name: "Story" },
    status: { name: "To Do" }, priority: { name: "High" }, assignee: { displayName: "Ana" },
    labels: ["auth"], components: [{ name: "web" }],
    description: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "Permitir login con Google (OAuth)." }] }] },
    comment: { comments: [], total: 0, maxResults: 0 }, attachment: [], subtasks: [], parent: null,
  },
};

describe("analyze_ticket handler", () => {
  beforeEach(() => {
    process.env.JIRA_HOST = "example.atlassian.net";
    process.env.JIRA_EMAIL = "e@example.com";
    process.env.JIRA_API_TOKEN = "tok";
    global.fetch = jest.fn(async (url: string) => {
      if (url.includes("/rest/api/3/field")) return { ok: true, json: async () => [] } as Response;
      if (url.includes("/rest/api/3/issue/")) return { ok: true, json: async () => sampleIssue } as Response;
      return { ok: false, status: 404, statusText: "Not Found" } as Response;
    }) as unknown as typeof fetch;
  });

  test("auto-detects Jira and returns markdown + JSON block with format both", async () => {
    const { handleAnalyzeTicket } = await import("./tool.js");
    const result = await handleAnalyzeTicket({ id: "PROJ-16", format: "both" });
    const text = result.content.map((content) => content.text).join("\n");
    expect(text).toContain("# Análisis del ticket");
    expect(text).toContain("```json");
    const json = JSON.parse(text.split("```json")[1].split("```")[0]);
    expect(json.ticketType).toBeDefined();
  });

  test("analyzes a normalized ticket without fetching a provider", async () => {
    const { handleAnalyzeTicket } = await import("./tool.js");
    const result = await handleAnalyzeTicket({ ticket: featureAmbiguous, format: "json" });
    expect(result.isError).toBeUndefined();
    const text = result.content[0].text;
    expect(text.startsWith("```json\n")).toBe(true);
    expect(JSON.parse(text.split("```json")[1].split("```")[0]).objective).toBe("Mejorar la búsqueda");
    expect(result).toHaveProperty("structuredContent");
    expect((result as { structuredContent?: { objective?: string } }).structuredContent?.objective).toBe("Mejorar la búsqueda");
  });

  test("keeps structured output available when text format is markdown", async () => {
    const { handleAnalyzeTicket } = await import("./tool.js");
    const result = await handleAnalyzeTicket({ ticket: featureAmbiguous, format: "markdown" });
    expect(result.content[0].text).toContain("# Análisis del ticket");
    expect(result.content[0].text).not.toContain("```json");
    expect(result.structuredContent).toMatchObject({ objective: "Mejorar la búsqueda" });
  });

  test("publishes the supported object output schema", async () => {
    const { ANALYZE_TICKET_OUTPUT_SCHEMA } = await import("./tool.js");
    expect(ANALYZE_TICKET_OUTPUT_SCHEMA.type).toBe("object");
    expect(ANALYZE_TICKET_OUTPUT_SCHEMA.required).toContain("executiveSummary");
    expect(ANALYZE_TICKET_OUTPUT_SCHEMA.properties.ticketType).toMatchObject({ type: "object" });
  });

  test("rejects a request without a provider id or normalized ticket", async () => {
    const { handleAnalyzeTicket } = await import("./tool.js");
    const result = await handleAnalyzeTicket({});
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("id o ticket");
  });
});

describe("analyze_ticket reuse of recent reads", () => {
  beforeEach(() => {
    process.env.JIRA_HOST = "example.atlassian.net";
    process.env.JIRA_EMAIL = "e@example.com";
    process.env.JIRA_API_TOKEN = "tok";
  });

  test("defaults to markdown, and reuses a stored read instead of fetching", async () => {
    const { handleAnalyzeTicket } = await import("./tool.js");
    const { recentReads } = await import("../recent.js");
    global.fetch = jest.fn(async () => { throw new Error("must not fetch"); }) as unknown as typeof fetch;
    recentReads.record("jira", "PROJ-77", {
      key: "PROJ-77", summary: "Agregar login", issueType: "Story", status: "To Do", priority: "High",
      assignee: "Ana", labels: [], components: [], description: "Permitir login.", comments: [],
      attachments: [], subtasks: [], parent: null, sprint: null, epic: null,
    } as never);

    const result = await handleAnalyzeTicket({ id: "PROJ-77" });
    const text = result.content[0].text;
    expect(global.fetch).not.toHaveBeenCalled();
    expect(text).toMatch(/hecha hace \d+ s; no se volvió a consultar/);
    expect(text).toContain("# Análisis del ticket");
    expect(text).not.toContain("```json");
    expect(result.structuredContent).toBeDefined();
  });

  test("says what a partial read left out, and stays quiet for a complete one", async () => {
    const { handleAnalyzeTicket } = await import("./tool.js");
    const { recentReads } = await import("../recent.js");
    global.fetch = jest.fn(async () => { throw new Error("must not fetch"); }) as unknown as typeof fetch;
    const node = {
      id: 2, title: "Hija", workItemType: "Task", state: "Active", reason: null, priority: null, assignee: null,
      createdBy: null, storyPoints: null, remainingWork: null, tags: [], iterationPath: null, areaPath: null,
      description: "", acceptanceCriteria: "", reproSteps: "", comments: [], attachments: [], children: [], url: "https://example.test/2",
    };
    const root = { ...node, id: 501, title: "Historia", parent: null, related: [], nodeCount: 2, missingChildren: [], missingLinks: [] };

    recentReads.record("azure", 501, { ...root, truncated: true, children: [node] } as never);
    recentReads.record("azure", 502, { ...root, id: 502, truncated: false,
      children: [{ ...node, commentPagination: { complete: false, nextCursor: "x", fetched: 5, budget: 5 } }] } as never);
    recentReads.record("azure", 503, { ...root, id: 503, truncated: false, children: [node] } as never);

    expect((await handleAnalyzeTicket({ id: "501" })).content[0].text).toMatch(/Lectura incompleta: el árbol está truncado/);
    expect((await handleAnalyzeTicket({ id: "502" })).content[0].text).toMatch(/Lectura incompleta: faltan comentarios/);
    expect((await handleAnalyzeTicket({ id: "503" })).content[0].text).not.toContain("Lectura incompleta");
    expect((await handleAnalyzeTicket({ id: "501", format: "json" })).content[0].text.startsWith("```json")).toBe(true);
  });

  test("keeps json output a bare JSON block when it reuses a read", async () => {
    const { handleAnalyzeTicket } = await import("./tool.js");
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => sampleIssue }) as Response) as unknown as typeof fetch;

    await handleAnalyzeTicket({ id: "PROJ-99" });
    const calls = (global.fetch as jest.Mock).mock.calls.length;
    const reused = await handleAnalyzeTicket({ id: "PROJ-99", format: "json" });
    expect((global.fetch as jest.Mock).mock.calls.length).toBe(calls);
    expect(reused.content[0].text.startsWith("```json")).toBe(true);
    expect(reused.content[0].text).not.toContain("no se volvió a consultar");
  });

  test("fetches once, records the read, and does not mention reuse the first time", async () => {
    const { handleAnalyzeTicket } = await import("./tool.js");
    const fetchMock = jest.fn(async (url: string) => {
      if (url.includes("/rest/api/3/field")) return { ok: true, json: async () => [] } as Response;
      return { ok: true, json: async () => sampleIssue } as Response;
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const first = await handleAnalyzeTicket({ id: "PROJ-88" });
    expect(first.content[0].text).not.toContain("no se volvió a consultar");
    const calls = fetchMock.mock.calls.length;
    const second = await handleAnalyzeTicket({ id: "PROJ-88" });
    expect(fetchMock.mock.calls.length).toBe(calls);
    expect(second.content[0].text).toContain("no se volvió a consultar");
  });
});
