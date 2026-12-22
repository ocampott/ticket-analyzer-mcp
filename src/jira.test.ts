import { jest } from "@jest/globals";

// Mock fetch globally before importing jira module
const mockFetch = jest.fn() as jest.MockedFunction<typeof fetch>;
global.fetch = mockFetch as typeof fetch;

import { adfToText, getJiraIssue, searchJiraIssues, addJiraComment, isTextAttachment, downloadJiraText } from "./jira.js";
import { resetFieldCache } from "./fields.js";

function makeResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : status === 404 ? "Not Found" : status === 401 ? "Unauthorized" : "Error",
    json: async () => body,
    headers: new Headers(),
    arrayBuffer: async () => new ArrayBuffer(0),
  } as unknown as Response;
}

function makeTextResponse(status: number, body: string): Response {
  const bytes = new TextEncoder().encode(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    text: async () => body,
    headers: new Headers(),
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
  } as unknown as Response;
}

interface MockJiraRaw {
  key: string;
  fields: {
    summary: string;
    issuetype?: { name: string };
    status?: { name: string };
    priority?: { name: string } | null;
    assignee?: { displayName: string } | null;
    reporter?: { displayName: string } | null;
    labels?: string[];
    components?: { name: string }[];
    description?: unknown;
    comment?: { comments: unknown[]; total: number; maxResults: number };
    attachment?: unknown[];
    subtasks?: { key: string; fields: { summary: string; status: { name: string } } }[];
    parent?: { key: string; fields: { summary: string } } | null;
    [key: string]: unknown;
  };
}

// ─── Part A: adfToText tests ─────────────────────────────────────────────────

describe("adfToText", () => {
  it("returns empty string for null input", () => {
    expect(adfToText(null)).toBe("");
  });

  it("returns empty string for undefined input", () => {
    expect(adfToText(undefined)).toBe("");
  });

  it("returns text for text node", () => {
    expect(adfToText({ type: "text", text: "hello" })).toBe("hello");
  });

  it("returns text with URL for text node with link mark", () => {
    const node = {
      type: "text",
      text: "click here",
      marks: [{ type: "link", attrs: { href: "https://example.com" } }],
    };
    expect(adfToText(node)).toBe("click here (https://example.com)");
  });

  it("returns paragraph text with trailing newline", () => {
    const node = {
      type: "paragraph",
      content: [{ type: "text", text: "hello" }],
    };
    expect(adfToText(node)).toBe("hello\n");
  });

  it("returns heading with ## prefix and trailing newline for level 2", () => {
    const node = {
      type: "heading",
      attrs: { level: 2 },
      content: [{ type: "text", text: "Section" }],
    };
    expect(adfToText(node)).toBe("## Section\n");
  });

  it("returns newline for hardBreak node", () => {
    expect(adfToText({ type: "hardBreak" })).toBe("\n");
  });

  it("returns bullet list items with - prefix", () => {
    const node = {
      type: "bulletList",
      content: [
        { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "item1" }] }] },
        { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "item2" }] }] },
      ],
    };
    const result = adfToText(node);
    expect(result).toContain("- item1");
    expect(result).toContain("- item2");
  });

  it("returns ordered list items with - prefix", () => {
    const node = {
      type: "orderedList",
      content: [
        { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "item1" }] }] },
        { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "item2" }] }] },
      ],
    };
    const result = adfToText(node);
    expect(result).toContain("- item1");
    expect(result).toContain("- item2");
  });

  it("returns code block with fenced markdown", () => {
    const node = {
      type: "codeBlock",
      content: [{ type: "text", text: "const x = 1;" }],
    };
    expect(adfToText(node)).toBe("```\nconst x = 1;```\n");
  });

  it("returns displayName for mention node", () => {
    const node = {
      type: "mention",
      attrs: { text: "@alice", displayName: "Alice" },
    };
    expect(adfToText(node)).toBe("@alice");
  });

  it("returns emoji text for emoji node", () => {
    const node = {
      type: "emoji",
      attrs: { text: "😀" },
    };
    expect(adfToText(node)).toBe("😀");
  });

  it("recurses to children for unknown node types", () => {
    const node = {
      type: "unknownNode",
      content: [{ type: "text", text: "child text" }],
    };
    expect(adfToText(node)).toBe("child text");
  });

  it("handles doc node with nested paragraphs", () => {
    const node = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "First" }] },
        { type: "paragraph", content: [{ type: "text", text: "Second" }] },
      ],
    };
    expect(adfToText(node)).toBe("First\nSecond\n");
  });
});

// ─── Part B: getJiraIssue tests ───────────────────────────────────────────────

describe("getJiraIssue", () => {
  const OLD_ENV = process.env;

  beforeEach(() => {
    process.env = {
      ...OLD_ENV,
      JIRA_HOST: "jira.example.com",
      JIRA_EMAIL: "user@example.com",
      JIRA_API_TOKEN: "test-token",
    };
    mockFetch.mockReset();
    resetFieldCache();
    // Default: no sprint/epic fields detected
    mockFetch.mockResolvedValueOnce(makeResponse(200, []));
  });

  afterAll(() => {
    process.env = OLD_ENV;
  });

  it("basic success: returns mapped issue with key, summary, type, status", async () => {
    const raw: MockJiraRaw = {
      key: "PROJ-123",
      fields: {
        summary: "Fix the bug",
        issuetype: { name: "Bug" },
        status: { name: "In Progress" },
        priority: { name: "High" },
        assignee: { displayName: "Alice" },
        reporter: { displayName: "Bob" },
        labels: ["backend"],
        components: [{ name: "API" }],
        description: null,
        comment: { comments: [], total: 0, maxResults: 50 },
        attachment: [],
      },
    };
    mockFetch.mockResolvedValueOnce(makeResponse(200, raw));

    const { issue, images } = await getJiraIssue("PROJ-123");
    expect(issue.key).toBe("PROJ-123");
    expect(issue.summary).toBe("Fix the bug");
    expect(issue.issueType).toBe("Bug");
    expect(issue.status).toBe("In Progress");
    expect(issue.priority).toBe("High");
    expect(issue.assignee).toBe("Alice");
    expect(issue.labels).toEqual(["backend"]);
    expect(issue.components).toEqual(["API"]);
    expect(images).toEqual([]);
  });

  it("maps description from ADF format", async () => {
    const raw: MockJiraRaw = {
      key: "PROJ-1",
      fields: {
        summary: "Task",
        description: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Hello world" }] },
          ],
        },
        comment: { comments: [], total: 0, maxResults: 50 },
        attachment: [],
      },
    };
    mockFetch.mockResolvedValueOnce(makeResponse(200, raw));

    const { issue } = await getJiraIssue("PROJ-1");
    expect(issue.description).toBe("Hello world");
  });

  it("maps comments correctly", async () => {
    const raw: MockJiraRaw = {
      key: "PROJ-2",
      fields: {
        summary: "Task",
        description: null,
        comment: {
          comments: [
            {
              author: { displayName: "Charlie" },
              created: "2024-03-01T10:00:00.000Z",
              body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "A comment" }] }] },
            },
          ],
          total: 1,
          maxResults: 50,
        },
        attachment: [],
      },
    };
    mockFetch.mockResolvedValueOnce(makeResponse(200, raw));

    const { issue } = await getJiraIssue("PROJ-2");
    expect(issue.comments).toHaveLength(1);
    expect(issue.comments[0].author).toBe("Charlie");
    expect(issue.comments[0].date).toBe("2024-03-01T10:00:00.000Z");
    expect(issue.comments[0].text).toBe("A comment");
  });

  it("returns empty subtasks when none", async () => {
    const raw: MockJiraRaw = {
      key: "PROJ-3",
      fields: {
        summary: "Task",
        description: null,
        comment: { comments: [], total: 0, maxResults: 50 },
        attachment: [],
        subtasks: [],
      },
    };
    mockFetch.mockResolvedValueOnce(makeResponse(200, raw));

    const { issue } = await getJiraIssue("PROJ-3");
    expect(issue.comments).toEqual([]);
  });

  it("throws on 404", async () => {
    mockFetch.mockResolvedValueOnce(makeResponse(404, {}));
    await expect(getJiraIssue("PROJ-999")).rejects.toThrow("issue no encontrado");
  });

  it("throws on 401", async () => {
    mockFetch.mockResolvedValueOnce(makeResponse(401, {}));
    await expect(getJiraIssue("PROJ-1")).rejects.toThrow("revisar credenciales de Jira");
  });

  it("skips image downloads when includeImages=false", async () => {
    const raw: MockJiraRaw = {
      key: "PROJ-4",
      fields: {
        summary: "Task with image",
        description: null,
        comment: { comments: [], total: 0, maxResults: 50 },
        attachment: [
          { id: "att1", filename: "screenshot.png", mimeType: "image/png", content: "https://jira.example.com/att1" },
        ],
      },
    };
    mockFetch.mockResolvedValueOnce(makeResponse(200, raw));

    const { issue, images } = await getJiraIssue("PROJ-4", false);
    expect(images).toEqual([]);
    expect(issue.attachments).toEqual([
      { name: "screenshot.png", mimeType: "image/png", url: "https://jira.example.com/att1" },
    ]);
    // 2 calls: fields endpoint + issue endpoint (no image download)
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("throws when credentials are missing", async () => {
    delete process.env.JIRA_HOST;
    await expect(getJiraIssue("PROJ-1")).rejects.toThrow("Jira credentials not configured");
  });

  it("maps subtasks from fields", async () => {
    const raw: MockJiraRaw = {
      key: "PROJ-10",
      fields: {
        summary: "Parent issue",
        description: null,
        comment: { comments: [], total: 0, maxResults: 50 },
        attachment: [],
        subtasks: [
          { key: "PROJ-11", fields: { summary: "Sub task 1", status: { name: "Done" } } },
          { key: "PROJ-12", fields: { summary: "Sub task 2", status: { name: "To Do" } } },
        ],
      },
    };
    mockFetch.mockResolvedValueOnce(makeResponse(200, raw));

    const { issue } = await getJiraIssue("PROJ-10", false);
    expect(issue.subtasks).toHaveLength(2);
    expect(issue.subtasks[0]).toEqual({ key: "PROJ-11", summary: "Sub task 1", status: "Done", done: false });
    expect(issue.subtasks[1]).toEqual({ key: "PROJ-12", summary: "Sub task 2", status: "To Do", done: false });
  });

  it("maps parent when present", async () => {
    const raw: MockJiraRaw = {
      key: "PROJ-11",
      fields: {
        summary: "Sub task 1",
        description: null,
        comment: { comments: [], total: 0, maxResults: 50 },
        attachment: [],
        parent: { key: "PROJ-10", fields: { summary: "Parent issue" } },
      },
    };
    mockFetch.mockResolvedValueOnce(makeResponse(200, raw));

    const { issue } = await getJiraIssue("PROJ-11", false);
    expect(issue.parent).toEqual({ key: "PROJ-10", summary: "Parent issue" });
  });

  it("returns null parent when absent", async () => {
    const raw: MockJiraRaw = {
      key: "PROJ-20",
      fields: {
        summary: "Task",
        description: null,
        comment: { comments: [], total: 0, maxResults: 50 },
        attachment: [],
      },
    };
    mockFetch.mockResolvedValueOnce(makeResponse(200, raw));

    const { issue } = await getJiraIssue("PROJ-20", false);
    expect(issue.parent).toBeNull();
  });

  it("maps sprint name when sprint field detected", async () => {
    // Override the fields mock set up in beforeEach — reset and re-mock
    mockFetch.mockReset();
    resetFieldCache();
    // Fields endpoint returns sprint field
    mockFetch.mockResolvedValueOnce(makeResponse(200, [
      { id: "customfield_10020", name: "Sprint" },
    ]));
    // Issue with sprint data
    mockFetch.mockResolvedValueOnce(makeResponse(200, {
      key: "PROJ-30",
      fields: {
        summary: "Sprinted issue",
        description: null,
        comment: { comments: [], total: 0, maxResults: 50 },
        attachment: [],
        customfield_10020: [{ id: 1, name: "Sprint 5", state: "active" }],
      },
    }));

    const { issue } = await getJiraIssue("PROJ-30", false);
    expect(issue.sprint).toBe("Sprint 5");
  });

  it("truncates comments to maxComments most recent", async () => {
    const comments = Array.from({ length: 5 }, (_, i) => ({
      author: { displayName: `User${i}` },
      created: `2024-01-0${i + 1}T00:00:00.000Z`,
      body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: `Comment ${i}` }] }] },
    }));
    const raw: MockJiraRaw = {
      key: "PROJ-40",
      fields: {
        summary: "Busy issue",
        description: null,
        comment: { comments, total: 5, maxResults: 50 },
        attachment: [],
      },
    };
    mockFetch.mockResolvedValueOnce(makeResponse(200, raw));

    const { issue } = await getJiraIssue("PROJ-40", false, 2);
    expect(issue.comments).toHaveLength(2);
    // Most recent = last 2: Comment 3, Comment 4
    expect(issue.comments[0].text).toBe("Comment 3");
    expect(issue.comments[1].text).toBe("Comment 4");
  });

  it("follows smaller-than-requested pages through the newest comments", async () => {
    const comments = Array.from({ length: 6 }, (_, i) => ({
      author: { displayName: String(i) }, created: "2024-01-01", body: { type: "doc", content: [] },
    }));
    const page = (startAt: number) => ({ comments: comments.slice(startAt, startAt + 2), startAt, maxResults: 2, total: 6 });
    mockFetch.mockResolvedValueOnce(makeResponse(200, { key: "PROJ-42", fields: { comment: page(0) } }))
      .mockResolvedValueOnce(makeResponse(200, page(2)))
      .mockResolvedValueOnce(makeResponse(200, page(4)));
    const { issue } = await getJiraIssue("PROJ-42", false, 4);
    expect(issue.comments.map(c => c.author)).toEqual(["2", "3", "4", "5"]);
    expect(issue.commentPagination.complete).toBe(false);
  });

  it("uses a bounded default comment budget and reports incomplete pagination", async () => {
     mockFetch.mockReset();
     resetFieldCache();
     const comment = (i: number) => ({
       author: { displayName: `User${i}` },
       created: `2024-01-01T00:00:${String(i).padStart(2, "0")}Z`,
       body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: `Comment ${i}` }] }] },
     });
     const initial = Array.from({ length: 100 }, (_, i) => comment(i));
     mockFetch.mockImplementation(async (input) => {
       const url = String(input);
       if (url.endsWith("/field")) return makeResponse(200, []);
       if (url.includes("/issue/PROJ-41?")) return makeResponse(200, {
         key: "PROJ-41",
         fields: {
           summary: "Busy issue",
           comment: { comments: initial, total: 250, maxResults: 100 },
           attachment: [],
         },
       });
       if (url.includes("/comment?startAt=200")) {
         return makeResponse(200, { comments: Array.from({ length: 50 }, (_, i) => comment(i + 200)), total: 250, maxResults: 50, startAt: 200 });
       }
       if (url.includes("/comment?startAt=100")) {
         return makeResponse(200, { comments: Array.from({ length: 100 }, (_, i) => comment(i + 100)), total: 250, maxResults: 100, startAt: 100 });
       }
       throw new Error(`unexpected fetch: ${url}`);
     });

     const { issue } = await getJiraIssue("PROJ-41", false);
     expect(issue.comments).toHaveLength(200);
     expect(issue.comments.at(-1)?.text).toBe("Comment 249");
     expect(issue.commentPagination).toEqual({ complete: false, nextCursor: "50", fetched: 200, budget: 200 });
   });

   it("returns empty textAttachments when includeTextAttachments is false (default)", async () => {
    const raw: MockJiraRaw = {
      key: "PROJ-50",
      fields: {
        summary: "Task",
        description: null,
        comment: { comments: [], total: 0, maxResults: 50 },
        attachment: [
          { id: "att1", filename: "schema.sql", mimeType: "application/sql", content: "https://jira.example.com/att1" },
        ],
      },
    };
    mockFetch.mockResolvedValueOnce(makeResponse(200, raw));

    const { textAttachments } = await getJiraIssue("PROJ-50", false);
    expect(textAttachments).toEqual([]);
    expect(mockFetch).toHaveBeenCalledTimes(2); // fields + issue, no text download
  });

  it("downloads and returns text attachments when includeTextAttachments is true", async () => {
    const raw: MockJiraRaw = {
      key: "PROJ-51",
      fields: {
        summary: "Task",
        description: null,
        comment: { comments: [], total: 0, maxResults: 50 },
        attachment: [
          { id: "att1", filename: "schema.sql", mimeType: "application/sql", content: "https://jira.example.com/att1" },
        ],
      },
    };
    mockFetch
      .mockResolvedValueOnce(makeResponse(200, raw))
      .mockResolvedValueOnce(makeTextResponse(200, "CREATE TABLE x (id INT);"));

    const { textAttachments } = await getJiraIssue("PROJ-51", false, undefined, true);
    expect(textAttachments).toHaveLength(1);
    expect(textAttachments[0].name).toBe("schema.sql");
    expect(textAttachments[0].mimeType).toBe("application/sql");
    expect(textAttachments[0].content).toBe("CREATE TABLE x (id INT);");
    expect(textAttachments[0].truncated).toBe(false);
    expect(mockFetch).toHaveBeenCalledTimes(3); // fields + issue + text download
  });

  it("text attachments still appear in issue.attachments regardless of includeTextAttachments", async () => {
    const raw: MockJiraRaw = {
      key: "PROJ-52",
      fields: {
        summary: "Task",
        description: null,
        comment: { comments: [], total: 0, maxResults: 50 },
        attachment: [
          { id: "att1", filename: "schema.sql", mimeType: "application/sql", content: "https://jira.example.com/att1" },
        ],
      },
    };
    mockFetch.mockResolvedValueOnce(makeResponse(200, raw));

    const { issue } = await getJiraIssue("PROJ-52", false);
    expect(issue.attachments).toHaveLength(1);
    expect(issue.attachments[0].name).toBe("schema.sql");
  });
});

describe("searchJiraIssues", () => {
  const OLD_ENV = process.env;

  beforeEach(() => {
    process.env = {
      ...OLD_ENV,
      JIRA_HOST: "mycompany.atlassian.net",
      JIRA_EMAIL: "user@example.com",
      JIRA_API_TOKEN: "test-token",
    };
    mockFetch.mockReset();
    resetFieldCache();
    mockFetch.mockResolvedValueOnce(makeResponse(200, [])); // fields pre-warm (not called by search, but cache needs reset)
  });

  afterAll(() => {
    process.env = OLD_ENV;
  });

  it("returns mapped issue list", async () => {
    mockFetch.mockReset(); // search doesn't call fields
    mockFetch.mockResolvedValueOnce(makeResponse(200, {
      total: 2,
      issues: [
        {
          key: "PROJ-1",
          fields: {
            summary: "Fix login bug",
            status: { name: "In Progress" },
            assignee: { displayName: "Alice" },
            priority: { name: "High" },
          },
        },
        {
          key: "PROJ-2",
          fields: {
            summary: "Add tests",
            status: { name: "To Do" },
            assignee: null,
            priority: null,
          },
        },
      ],
    }));

    const result = await searchJiraIssues("project = PROJ");
    expect(result.total).toBe(2);
    expect(result.issues).toHaveLength(2);
    expect(result.issues[0]).toEqual({
      key: "PROJ-1",
      summary: "Fix login bug",
      status: "In Progress",
      assignee: "Alice",
      priority: "High",
    });
    expect(result.issues[1].assignee).toBeNull();
    expect(result.issues[1].priority).toBeNull();
  });

  it("passes maxResults to API", async () => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValueOnce(makeResponse(200, { total: 0, issues: [] }));
    await searchJiraIssues("project = PROJ", 5);
    const url = (mockFetch.mock.calls[0][0] as string);
    expect(url).toContain("maxResults=5");
  });

  it("throws when credentials are missing", async () => {
    delete process.env.JIRA_HOST;
    await expect(searchJiraIssues("project = PROJ")).rejects.toThrow("Jira credentials not configured");
  });
});

describe("addJiraComment", () => {
  const OLD_ENV = process.env;

  beforeEach(() => {
    process.env = {
      ...OLD_ENV,
      JIRA_HOST: "mycompany.atlassian.net",
      JIRA_EMAIL: "user@example.com",
      JIRA_API_TOKEN: "test-token",
    };
    mockFetch.mockReset();
  });

  afterAll(() => {
    process.env = OLD_ENV;
  });

  it("POSTs comment in ADF format and resolves", async () => {
    mockFetch.mockResolvedValueOnce(makeResponse(201, { id: "123" }));
    await expect(addJiraComment("PROJ-1", "Hello world")).resolves.toBeUndefined();

    const [url, options] = mockFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/rest/api/3/issue/PROJ-1/comment");
    expect((options as RequestInit).method).toBe("POST");
    const body = JSON.parse((options as RequestInit).body as string);
    expect(body.body.type).toBe("doc");
    expect(body.body.content[0].content[0].text).toBe("Hello world");
  });

  it("throws on API error", async () => {
    mockFetch.mockResolvedValueOnce(makeResponse(400, {}));
    await expect(addJiraComment("PROJ-1", "text")).rejects.toThrow("Jira comment failed: HTTP 400");
  });
});

describe("isTextAttachment (jira)", () => {
  it("detects text/html mimeType", () => {
    expect(isTextAttachment("page.html", "text/html")).toBe(true);
  });
  it("detects application/sql mimeType", () => {
    expect(isTextAttachment("schema.sql", "application/sql")).toBe(true);
  });
  it("falls back to .sql extension", () => {
    expect(isTextAttachment("schema.sql", "application/octet-stream")).toBe(true);
  });
  it("returns false for .pdf", () => {
    expect(isTextAttachment("doc.pdf", "application/pdf")).toBe(false);
  });
  it("returns false for image/png", () => {
    expect(isTextAttachment("photo.png", "image/png")).toBe(false);
  });
});

describe("downloadJiraText", () => {
  const OLD_ENV = process.env;
  const authHeader = `Basic ${Buffer.from("user@example.com:test-token").toString("base64")}`;

  beforeEach(() => {
    process.env = {
      ...OLD_ENV,
      JIRA_HOST: "jira.example.com",
      JIRA_EMAIL: "user@example.com",
      JIRA_API_TOKEN: "test-token",
    };
    mockFetch.mockReset();
  });

  afterAll(() => {
    process.env = OLD_ENV;
  });

  it("returns text content when download succeeds (direct, no redirect)", async () => {
    mockFetch.mockResolvedValueOnce(makeTextResponse(200, "SELECT * FROM orders;"));
    const result = await downloadJiraText("https://jira.example.com/att1", authHeader);
    expect(result).not.toBeNull();
    expect(result!.content).toBe("SELECT * FROM orders;");
    expect(result!.truncated).toBe(false);
  });

  it("does not download an attachment from an untrusted origin", async () => {
        mockFetch.mockResolvedValueOnce(makeTextResponse(200, "secret"));
        await expect(downloadJiraText("https://evil.example/attachment.txt", authHeader)).resolves.toBeNull();
        expect(mockFetch).not.toHaveBeenCalled();
      });

      it("follows 302 redirect and downloads text (no auth forwarded to S3)", async () => {
    mockFetch
      .mockResolvedValueOnce({
        ok: false,
        status: 302,
        headers: new Headers({ location: "https://s3.example.com/file.sql" }),
        text: async () => "",
      } as unknown as Response)
      .mockResolvedValueOnce(makeTextResponse(200, "SELECT 1;"));

    const result = await downloadJiraText("https://jira.example.com/att1", authHeader);
    expect(result).not.toBeNull();
    expect(result!.content).toBe("SELECT 1;");
    // second fetch must NOT include Authorization header (plain S3 URL)
    const [s3Url, s3Options] = mockFetch.mock.calls[1] as [string, RequestInit | undefined];
    expect(s3Url).toBe("https://s3.example.com/file.sql");
    expect(s3Options?.headers).toBeUndefined();
  });

  it("strips <style> and <script> from HTML attachments", async () => {
    const html = "<style>body{color:red}</style><h1>Title</h1><script>alert(1)</script><p>Content</p>";
    mockFetch.mockResolvedValueOnce(makeTextResponse(200, html));
    const result = await downloadJiraText("https://jira.example.com/spec.html", authHeader);
    expect(result).not.toBeNull();
    expect(result!.content).not.toContain("<style>");
    expect(result!.content).not.toContain("<script>");
    expect(result!.content).toContain("<h1>Title</h1>");
    expect(result!.content).toContain("<p>Content</p>");
  });

  it("truncates content exceeding 200 000 characters", async () => {
    mockFetch.mockResolvedValueOnce(makeTextResponse(200, "c".repeat(210_000)));
    const result = await downloadJiraText("https://jira.example.com/att1", authHeader);
    expect(result!.truncated).toBe(true);
    expect(result!.content).toContain("[truncado: archivo excede 200 000 caracteres]");
    expect(result!.content.startsWith("c".repeat(200_000))).toBe(true);
  });

  it("returns null on HTTP error", async () => {
    mockFetch.mockResolvedValueOnce(makeTextResponse(403, "Forbidden"));
    const result = await downloadJiraText("https://jira.example.com/att1", authHeader);
    expect(result).toBeNull();
  });

  it("returns null on network error", async () => {
    mockFetch.mockRejectedValueOnce(new Error("Network error"));
    const result = await downloadJiraText("https://jira.example.com/att1", authHeader);
    expect(result).toBeNull();
  });
});

describe("getJiraIssue links and dates", () => {
  const OLD_ENV = process.env;
  const issueLink = (key: string, name: string, category?: string) => ({
    key,
    fields: { summary: `Summary ${key}`, status: { name, ...(category ? { statusCategory: { key: category } } : {}) } },
  });

  beforeEach(() => {
    process.env = { ...OLD_ENV, JIRA_HOST: "jira.example.com", JIRA_EMAIL: "user@example.com", JIRA_API_TOKEN: "test-token" };
    mockFetch.mockReset();
    resetFieldCache();
    mockFetch.mockResolvedValueOnce(makeResponse(200, []));
  });

  afterAll(() => {
    process.env = OLD_ENV;
  });

  it("maps issuelinks in both directions, dates and done from statusCategory", async () => {
    const raw = {
      key: "PROJ-1",
      fields: {
        summary: "Main",
        status: { name: "Closed", statusCategory: { key: "done" } },
        created: "2026-01-02T10:00:00.000+0000",
        updated: "2026-02-03T10:00:00.000+0000",
        duedate: "2026-03-04",
        resolutiondate: "2026-02-03T10:00:00.000+0000",
        comment: { comments: [], total: 0, maxResults: 50 },
        subtasks: [{ key: "PROJ-2", fields: { summary: "Sub", status: { name: "Done", statusCategory: { key: "done" } } } }],
        issuelinks: [
          { type: { name: "Blocks", inward: "is blocked by", outward: "blocks" }, inwardIssue: issueLink("PROJ-40", "In Progress", "indeterminate") },
          { type: { name: "Blocks", inward: "is blocked by", outward: "blocks" }, outwardIssue: issueLink("PROJ-41", "Done", "done") },
        ],
      },
    };
    mockFetch.mockResolvedValueOnce(makeResponse(200, raw));

    const { issue } = await getJiraIssue("PROJ-1");
    expect(issue.links).toEqual([
      { relation: "is blocked by", key: "PROJ-40", summary: "Summary PROJ-40", status: "In Progress", done: false },
      { relation: "blocks", key: "PROJ-41", summary: "Summary PROJ-41", status: "Done", done: true },
    ]);
    expect(issue).toMatchObject({
      created: "2026-01-02T10:00:00.000+0000", updated: "2026-02-03T10:00:00.000+0000",
      dueDate: "2026-03-04", resolved: "2026-02-03T10:00:00.000+0000", done: true,
    });
    expect(issue.subtasks[0].done).toBe(true);
    const issueCalls = mockFetch.mock.calls.filter(([url]) => String(url).includes("/rest/api/3/issue/PROJ-1?"));
    expect(issueCalls).toHaveLength(1);
    expect(String(issueCalls[0][0])).toMatch(/fields=.*issuelinks.*created.*updated.*duedate.*resolutiondate/);
  });

  it("tolerates missing parts", async () => {
    const raw = {
      key: "PROJ-3",
      fields: {
        summary: "Bare",
        comment: { comments: [], total: 0, maxResults: 50 },
        issuelinks: [{}, { type: { name: "Relates" }, outwardIssue: { key: "PROJ-9" } }],
      },
    };
    mockFetch.mockResolvedValueOnce(makeResponse(200, raw));

    const { issue } = await getJiraIssue("PROJ-3");
    expect(issue.links).toEqual([{ relation: "Relates", key: "PROJ-9", summary: "", status: "", done: false }]);
    expect(issue).toMatchObject({ created: null, updated: null, dueDate: null, resolved: null, done: false });
  });
});
