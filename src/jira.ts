import { PublicError, publicError } from "./security.js";
import { HttpError, providerRequest } from "./retry.js";
import { assertFiniteInteger } from "./validation.js";
import { getJiraCustomFields } from "./fields.js";
import { attachmentBudget, type AttachmentBudget, downloadBytes, mapWithConcurrency } from "./download.js";

export interface JiraImage {
  name: string;
  mimeType: string;
  base64: string;
  url?: string;
}

export interface JiraComment {
  author: string;
  date: string;
  text: string;
}

export interface JiraIssueResult {
  key: string;
  summary: string;
  issueType: string;
  status: string;
  priority: string | null;
  assignee: string | null;
  labels: string[];
  components: string[];
  description: string;
  comments: JiraComment[];
  commentPagination: { complete: boolean; nextCursor: string | null; fetched: number; budget: number };
  attachments: { name: string; mimeType: string; url: string }[];
  subtasks: { key: string; summary: string; status: string; done: boolean }[];
  parent: { key: string; summary: string } | null;
  sprint: string | null;
  epic: string | null;
  done: boolean;
  created: string | null;
  updated: string | null;
  dueDate: string | null;
  resolved: string | null;
  links: { relation: string; key: string; summary: string; status: string; done: boolean }[];
}

export interface JiraIssueData {
  issue: JiraIssueResult;
  images: JiraImage[];
  textAttachments: TextAttachment[];
}

const TEXT_MIME_EXACT = new Set(["application/json", "application/sql", "application/xml"]);
const TEXT_EXTENSIONS = new Set([".html", ".htm", ".sql", ".txt", ".md", ".json", ".csv", ".xml", ".yaml", ".yml"]);
const MAX_TEXT_BYTES = 200_000;

function stripHtmlNoise(content: string): string {
  return content
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
}

export interface TextAttachment {
  name: string;
  mimeType: string;
  content: string;
  truncated: boolean;
}

export function isTextAttachment(name: string, mimeType: string): boolean {
  if (mimeType.startsWith("text/")) return true;
  if (TEXT_MIME_EXACT.has(mimeType)) return true;
  const dot = name.lastIndexOf(".");
  if (dot === -1) return false;
  return TEXT_EXTENSIONS.has(name.slice(dot).toLowerCase());
}

export async function downloadJiraText(
  url: string,
  authHeader: string,
  allowedOrigins = [configuredJiraOrigin()],
  budget?: AttachmentBudget,
): Promise<{ content: string; truncated: boolean } | null> {
  const bytes = await downloadBytes(url, {
    budget,
    maxBytes: MAX_TEXT_BYTES,
    allowTruncated: true,
    headers: { Authorization: authHeader },
    credentialOrigins: allowedOrigins,
    allowedOrigins,
  });
  if (!bytes) return null;
  let text = new TextDecoder().decode(bytes);
  const ext = url.split("?")[0].split(".").pop()?.toLowerCase() ?? "";
  if (ext === "html" || ext === "htm") text = stripHtmlNoise(text);
  const truncated = bytes.byteLength >= MAX_TEXT_BYTES;
  return { content: truncated ? text + "\n[truncado: archivo excede 200 000 caracteres]" : text, truncated };
}

function getCredentials(): { host: string; authHeader: string } {
  const host = process.env.JIRA_HOST;
  const email = process.env.JIRA_EMAIL;
  const token = process.env.JIRA_API_TOKEN;

  if (!host || !email || !token) {
    throw new PublicError(
      "Jira credentials not configured. Run /ticket-analyzer:setup to set up your host, email, and API token."
    );
  }

  const cleanHost = host.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const authHeader = `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}`;
  return { host: cleanHost, authHeader };
}

async function fetchJira<T>(url: string, authHeader: string): Promise<T> {
  const response = await providerRequest(url, {
    headers: {
      Authorization: authHeader,
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    if (response.status === 404) throw new PublicError("issue no encontrado");
    if (response.status === 401) throw new PublicError("revisar credenciales de Jira");
    throw new HttpError(response.status, `Jira API error: HTTP ${response.status}`);
  }

  return response.json() as Promise<T>;
}

// Converts Atlassian Document Format (ADF) JSON to plain text.
// Unknown node types fall through to child recursion so the function never throws.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function adfToText(node: any): string {
  if (!node) return "";

  if (node.type === "text") {
    let text: string = node.text ?? "";
    for (const mark of node.marks ?? []) {
      if (mark.type === "link" && mark.attrs?.href) {
        text = `${text} (${mark.attrs.href})`;
      }
    }
    return text;
  }

  const children: string = (node.content ?? []).map(adfToText).join("");

  switch (node.type) {
    case "doc":
    case "blockquote":
    case "panel":
      return children;
    case "paragraph":
      return children + "\n";
    case "hardBreak":
      return "\n";
    case "heading":
      return `${"#".repeat(node.attrs?.level ?? 1)} ${children}\n`;
    case "bulletList":
    case "orderedList":
      return children;
    case "listItem":
      return `- ${children.trim()}\n`;
    case "codeBlock":
      return `\`\`\`\n${children}\`\`\`\n`;
    case "table":
      return children + "\n";
    case "tableRow":
      return `| ${children.trim()} |\n`;
    case "tableCell":
    case "tableHeader":
      return ` ${children.trim()} |`;
    case "mention":
      return node.attrs?.text ?? node.attrs?.displayName ?? "@usuario";
    case "emoji":
      return node.attrs?.text ?? "";
    case "inlineCard":
      return node.attrs?.url ?? "";
    case "mediaSingle":
    case "media":
      // Images are handled via the attachment list, not inline ADF nodes
      return "";
    default:
      return children;
  }
}

function extractSprint(raw: unknown): string | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const active = (raw as { name?: string; state?: string }[]).find(
    (s) => s.state === "active"
  );
  const sprint = active ?? (raw as { name?: string }[])[raw.length - 1];
  return typeof sprint?.name === "string" ? sprint.name : null;
}

function extractEpic(raw: unknown): string | null {
  if (typeof raw === "string") return raw || null;
  if (raw && typeof raw === "object" && "name" in raw) {
    return String((raw as { name: string }).name) || null;
  }
  return null;
}

interface RawComment {
  author: { displayName: string };
  created: string;
  body: unknown;
}

interface RawCommentsPage {
  comments: RawComment[];
  total: number;
  maxResults: number;
  startAt: number;
}

interface RawStatus {
  name: string;
  statusCategory?: { key?: string };
}

interface RawLinkedIssue {
  key: string;
  fields?: { summary?: string; status?: RawStatus };
}

interface RawIssueLink {
  type?: { name?: string; inward?: string; outward?: string };
  inwardIssue?: RawLinkedIssue;
  outwardIssue?: RawLinkedIssue;
}

const isDoneStatus = (status?: RawStatus): boolean => status?.statusCategory?.key === "done";

function linksOf(raw: RawIssueLink[] | undefined): JiraIssueResult["links"] {
  return (raw ?? []).flatMap((l) => {
    const outward = l.outwardIssue;
    const target = outward ?? l.inwardIssue;
    if (!target) return [];
    const relation = (outward ? l.type?.outward : l.type?.inward) ?? l.type?.name ?? "";
    return [{
      relation, key: target.key, summary: target.fields?.summary ?? "",
      status: target.fields?.status?.name ?? "", done: isDoneStatus(target.fields?.status),
    }];
  });
}

interface JiraIssueRaw {
  key: string;
  fields: {
    summary: string;
    issuetype?: { name: string };
    status?: RawStatus;
    priority?: { name: string } | null;
    assignee?: { displayName: string } | null;
    labels?: string[];
    components?: { name: string }[];
    description?: unknown;
    comment?: Omit<RawCommentsPage, "startAt">;
    attachment?: { id: string; filename: string; mimeType: string; content: string }[];
    subtasks?: { key: string; fields: { summary: string; status: RawStatus } }[];
    issuelinks?: RawIssueLink[];
    created?: string | null;
    updated?: string | null;
    duedate?: string | null;
    resolutiondate?: string | null;
    parent?: { key: string; fields: { summary: string } } | null;
    [key: string]: unknown;
  };
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_COMMENT_BUDGET = 200;
const MAX_SEARCH_RESULTS = 100;

function configuredJiraOrigin(): string {
  const { host } = getCredentials();
  return `https://${host}`;
}

export async function downloadJiraImage(
  url: string,
  authHeader: string,
  allowedOrigins = [configuredJiraOrigin()],
  budget?: AttachmentBudget,
): Promise<string | null> {
  const bytes = await downloadBytes(url, {
    budget,
    maxBytes: MAX_IMAGE_BYTES,
    headers: { Authorization: authHeader },
    credentialOrigins: allowedOrigins,
    allowedOrigins,
  });
  return bytes ? Buffer.from(bytes).toString("base64") : null;
}

async function fetchAllComments(
  issueKey: string,
  baseUrl: string,
  authHeader: string,
  initial: Omit<RawCommentsPage, "startAt">,
  maxComments?: number
): Promise<{ comments: RawComment[]; complete: boolean; nextCursor: string | null; budget: number }> {
  const budget = maxComments ?? MAX_COMMENT_BUDGET;
  // The embedded page starts at zero; fetch only the missing tail of the newest window.
  const first = Math.max(0, initial.total - budget);
  const comments = initial.comments.slice(first, initial.total);
  let startAt = first + comments.length;
  while (startAt < initial.total && comments.length < budget) {
    const limit = Math.min(100, budget - comments.length, initial.total - startAt);
    const page = await fetchJira<RawCommentsPage>(
      `${baseUrl}/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment?startAt=${startAt}&maxResults=${limit}`,
      authHeader
    );
    if (page.startAt !== startAt || !page.comments.length) break;
    comments.push(...page.comments.slice(0, limit));
    startAt = first + comments.length;
  }
  const complete = comments.length === initial.total;
  const nextCursor = complete ? null : String(startAt < initial.total ? startAt : first);
  return { comments, complete, nextCursor, budget };
}

export async function getJiraIssue(
  issueKey: string,
  includeImages = false,
  maxComments?: number,
  includeTextAttachments = false
): Promise<JiraIssueData> {
  if (maxComments !== undefined) assertFiniteInteger(maxComments, "max_comments", { min: 0, max: MAX_COMMENT_BUDGET });

  const { host, authHeader } = getCredentials();
  const baseUrl = `https://${host}`;
  const attachmentOrigins = [baseUrl];
  const { sprintField, epicField } = await getJiraCustomFields();

  const staticFields = [
    "summary", "description", "status", "assignee",
    "labels", "priority", "comment", "attachment",
    "issuetype", "components", "subtasks", "parent",
    "issuelinks", "created", "updated", "duedate", "resolutiondate",
  ];
  const dynamicFields = [sprintField, epicField].filter(
    (f): f is string => f !== null
  );
  const fields = [...staticFields, ...dynamicFields].join(",");

  const raw = await fetchJira<JiraIssueRaw>(
    `${baseUrl}/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=${fields}`,
    authHeader
  );

  const f = raw.fields;

  const initialComments = f.comment ?? { comments: [], total: 0, maxResults: 0 };
  const commentResult = await fetchAllComments(
    issueKey,
    baseUrl,
    authHeader,
    initialComments,
    maxComments
  );

  const comments: JiraComment[] = commentResult.comments.map((c) => ({
    author: c.author.displayName,
    date: c.created,
    text: adfToText(c.body).trim(),
  }));

  const rawAttachments = f.attachment ?? [];
  const imageAttachments = rawAttachments.filter((a) =>
    a.mimeType?.startsWith("image/")
  );
  const nonImageAttachments = rawAttachments.filter(
    (a) => !a.mimeType?.startsWith("image/")
  );

  const downloads = attachmentBudget();
  let images: JiraImage[] = [];
  if (includeImages) {
    const downloadedImages = await mapWithConcurrency(
      imageAttachments,
      3,
      async (a): Promise<JiraImage | null> => {
        const base64 = await downloadJiraImage(a.content, authHeader, attachmentOrigins, downloads);
        if (!base64) return null;
        return { name: a.filename, mimeType: a.mimeType, base64, url: a.content };
      }
    );
    images = downloadedImages.filter((img): img is JiraImage => img !== null);
  }

  let textAttachments: TextAttachment[] = [];
  if (includeTextAttachments) {
    const textCandidates = nonImageAttachments.filter((a) =>
      isTextAttachment(a.filename, a.mimeType ?? "")
    );
    const downloaded = await mapWithConcurrency(
      textCandidates,
      3,
      async (a): Promise<TextAttachment | null> => {
        const result = await downloadJiraText(a.content, authHeader, attachmentOrigins, downloads);
        if (!result) return null;
        return { name: a.filename, mimeType: a.mimeType, content: result.content, truncated: result.truncated };
      }
    );
    textAttachments = downloaded.filter((t): t is TextAttachment => t !== null);
  }

  const issue: JiraIssueResult = {
    key: raw.key,
    summary: f.summary,
    issueType: f.issuetype?.name ?? "Issue",
    status: f.status?.name ?? "",
    priority: f.priority?.name ?? null,
    assignee: f.assignee?.displayName ?? null,
    labels: f.labels ?? [],
    components: (f.components ?? []).map((c) => c.name),
    description: f.description ? adfToText(f.description).trim() : "",
    comments,
    commentPagination: {
      complete: commentResult.complete,
      nextCursor: commentResult.nextCursor,
      fetched: commentResult.comments.length,
      budget: commentResult.budget,
    },
    attachments: rawAttachments.map((a) => ({
      name: a.filename,
      mimeType: a.mimeType,
      url: a.content,
    })),
    subtasks: (f.subtasks ?? []).map((s) => ({
      key: s.key,
      summary: s.fields.summary,
      status: s.fields.status.name,
      done: isDoneStatus(s.fields.status),
    })),
    parent: f.parent
      ? { key: f.parent.key, summary: f.parent.fields.summary }
      : null,
    sprint: sprintField ? extractSprint(f[sprintField]) : null,
    epic: epicField ? extractEpic(f[epicField]) : null,
    done: isDoneStatus(f.status),
    created: f.created ?? null,
    updated: f.updated ?? null,
    dueDate: f.duedate ?? null,
    resolved: f.resolutiondate ?? null,
    links: linksOf(f.issuelinks),
  };

  return { issue, images, textAttachments };
}

export interface JiraSearchResult {
  issues: {
    key: string;
    summary: string;
    status: string;
    assignee: string | null;
    priority: string | null;
  }[];
  total: number;
}

export async function searchJiraIssues(
  jql: string,
  maxResults = 20
): Promise<JiraSearchResult> {
  assertFiniteInteger(maxResults, "max_results", { min: 1, max: MAX_SEARCH_RESULTS });

  const { host, authHeader } = getCredentials();
  const baseUrl = `https://${host}`;

  interface RawSearchResponse {
    total: number;
    issues: {
      key: string;
      fields: {
        summary: string;
        status?: { name: string };
        assignee?: { displayName: string } | null;
        priority?: { name: string } | null;
      };
    }[];
  }

  const raw = await fetchJira<RawSearchResponse>(
    `${baseUrl}/rest/api/3/search?jql=${encodeURIComponent(jql)}&maxResults=${maxResults}&fields=summary,status,assignee,priority`,
    authHeader
  );

  return {
    total: raw.total,
    issues: raw.issues.map((i) => ({
      key: i.key,
      summary: i.fields.summary,
      status: i.fields.status?.name ?? "",
      assignee: i.fields.assignee?.displayName ?? null,
      priority: i.fields.priority?.name ?? null,
    })),
  };
}

export interface JiraStatusResult {
  configured: boolean;
  connected: boolean;
  accountId?: string;
  displayName?: string;
  email?: string;
  host?: string;
  error?: string;
}

export async function getJiraStatus(): Promise<JiraStatusResult> {
  const host = process.env.JIRA_HOST;
  const email = process.env.JIRA_EMAIL;
  const token = process.env.JIRA_API_TOKEN;

  if (!host || !email || !token) {
    return { configured: false, connected: false };
  }

  const cleanHost = host.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const authHeader = `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}`;

  try {
    const response = await providerRequest(`https://${cleanHost}/rest/api/3/myself`, {
      headers: { Authorization: authHeader, Accept: "application/json" },
    });

    if (!response.ok) {
      const msg = response.status === 401 ? "credenciales inválidas" : `HTTP ${response.status}`;
      return { configured: true, connected: false, host: cleanHost, error: msg };
    }

    const data = await response.json() as { accountId: string; displayName: string; emailAddress: string };
    return {
      configured: true,
      connected: true,
      host: cleanHost,
      accountId: data.accountId,
      displayName: data.displayName,
      email: data.emailAddress,
    };
  } catch (err) {
    return { configured: true, connected: false, host: cleanHost, error: publicError(err) };
  }
}

export async function addJiraComment(
  issueKey: string,
  text: string
): Promise<void> {
  const { host, authHeader } = getCredentials();
  const baseUrl = `https://${host}`;

  const body = {
    body: {
      type: "doc",
      version: 1,
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text }],
        },
      ],
    },
  };

  const response = await providerRequest(
    `${baseUrl}/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`,
    {
      method: "POST",
      headers: {
        Authorization: authHeader,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    }
  );

  if (!response.ok) {
    throw new PublicError(
      `Jira comment failed: HTTP ${response.status}`
    );
  }
}
