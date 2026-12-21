import { jest } from "@jest/globals";
import { CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { featureAmbiguous } from "./analysis/__fixtures__/tickets.js";

type Tool = (req: { params: { name: string; arguments: unknown } }) =>
  Promise<{ content: { text?: string; data?: string }[]; isError?: boolean; structuredContent?: unknown }>;
let callTool: Tool;
const request = (name: string, args: unknown) => callTool({ params: { name, arguments: args } });
const fetchMock = jest.fn<typeof fetch>();
const log = jest.spyOn(console, "error").mockImplementation(() => {});
jest.unstable_mockModule("./env.js", () => ({}));
jest.unstable_mockModule("@modelcontextprotocol/sdk/server/index.js", () => ({
  Server: class {
    setRequestHandler(schema: unknown, fn: Tool) { if (schema === CallToolRequestSchema) callTool = fn; }
    async connect() {}
  },
}));

beforeAll(async () => {
  process.env = { TRELLO_API_KEY: "synthetic-key", TRELLO_TOKEN: "synthetic-token" };
  global.fetch = fetchMock;
  await import("./index.js");
  Object.assign(process.env, { JIRA_HOST: "example.test", JIRA_EMAIL: "test@example.test", JIRA_API_TOKEN: "fake-secret" });
});
beforeEach(() => { fetchMock.mockReset(); log.mockClear(); });
afterAll(() => log.mockRestore());

test("keeps provider errors and query strings out of diagnostics and tool results", async () => {
  fetchMock.mockResolvedValue(new Response(null, { status: 400, statusText: "unsafe-marker" }));
  const failed = await request("search_jira_issues", { jql: "private-query" });
  expect(failed.isError).toBe(true);
  expect(JSON.stringify([failed, log.mock.calls])).not.toMatch(/private-query|unsafe-marker/);
});

test("redacts attachment secrets, omits images by default and flags omitted comments", async () => {
  fetchMock.mockResolvedValueOnce(Response.json({
    key: "AA-1", fields: { summary: "safe", attachment: [
      { filename: "ticket.png", mimeType: "image/png", content: "https://example.test/a.png" },
      { filename: "data.txt", mimeType: "text/plain", content: "https://example.test/data.txt?sig=private-url" },
    ], comment: { total: 1, maxResults: 1, comments: [{}] } },
  })).mockResolvedValue(new Response("useful fake-secret password=unrelated-marker"));
  const result = await request("get_jira_issue", { issue_key: "AA-1", max_comments: 0, include_text_attachments: true });
  expect(result.content[0].text).toMatch(/comentarios incompletos/i);
  expect(result.content[0].text).toContain("useful");
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(JSON.stringify([result, log.mock.calls])).not.toMatch(/private-url|fake-secret|unrelated-marker/);
});

test("redacts both structured and rendered analysis results", async () => {
  const result = await request("analyze_ticket", { ticket: { ...featureAmbiguous, title: "safe synthetic-token" } });
  expect(result.structuredContent).toBeDefined();
  expect(JSON.stringify(result)).not.toContain("synthetic-token");
});

test("uses Trello header credentials and does not log details", async () => {
  fetchMock.mockResolvedValue(Response.json({ name: "sensitive-title", desc: "Authorization: Bearer unsafe-marker" }));
  const result = await request("get_trello_card", { card_id: "private-id" });
  const [url, init] = fetchMock.mock.calls[0];
  expect(String(url)).not.toMatch(/key=|token=/);
  expect(new Headers(init?.headers).get("authorization")).toContain("synthetic-token");
  expect(init?.redirect).toBe("error");
  expect(init?.signal).toBeDefined();
  expect(JSON.stringify(log.mock.calls)).not.toMatch(/private-id|sensitive-title/);
  expect(JSON.stringify(result)).not.toContain("unsafe-marker");
});

test("keeps image bytes intact while removing signed URL markers and encoded secrets", async () => {
  const bytes = new Uint8Array([0, 127, 255]);
  const auth = Buffer.from("test@example.test:fake-secret").toString("base64");
  fetchMock.mockResolvedValueOnce(Response.json({
    key: "AA-2", fields: {
      summary: "inspect https://example.test/path?sig=private-url " + auth,
      attachment: [{ filename: "ticket.png", mimeType: "image/png", content: "https://example.test/a.png" }],
    },
  })).mockResolvedValueOnce(new Response(bytes));
  const result = await request("get_jira_issue", { issue_key: "AA-2", include_images: true });
  expect(result.content.at(-1)?.data).toBe(Buffer.from(bytes).toString("base64"));
  expect(result.content[0].text).not.toContain(auth);
  expect(result.content[0].text).not.toContain("private-url");
});

test("preserves Basic validation prose while masking Basic credentials", async () => {
  const { redactText } = await import("./security.js");
  const credential = Buffer.from("someone:private-marker").toString("base64");
  expect(redactText("Basic validation is required.")).toBe("Basic validation is required.");
  expect(redactText("Basic " + credential)).not.toContain(credential);
  expect(redactText("Authorization: Basic opaque-marker")).not.toContain("opaque-marker");
});
