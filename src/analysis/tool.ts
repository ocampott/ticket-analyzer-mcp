import { publicError, redactStructured } from "../security.js";
import { getAzureWorkItem } from "../azure.js";
import { getJiraIssue } from "../jira.js";
import { getTrelloCard } from "../trello.js";
import { recentReads } from "../recent.js";
import { analyzeTicket } from "./index.js";
import { normalizeAzure, normalizeJira, normalizeTrello } from "./normalize.js";
import { renderMarkdown } from "./render.js";
import type { ContextPackage, NormalizedTicket } from "./types.js";

const JIRA_KEY_RE = /^[A-Z][A-Z0-9]+-\d+$/;
const AZURE_ID_RE = /^\d+$/;

type AnalyzeTicketArgs = {
  id?: string;
  ticket?: NormalizedTicket;
  source?: "jira" | "trello" | "azure" | "auto";
  format?: "both" | "json" | "markdown";
};

/** JSON Schema supported by the SDK 1.29 tool output contract. */
export const ANALYZE_TICKET_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    objective: { type: "string" },
    ticketType: {
      type: "object",
      properties: {
        type: { type: "string" },
        confidence: { type: "number" },
        evidence: { type: "array", items: { type: "string" } },
      },
      required: ["type", "confidence", "evidence"],
    },
    complexity: {
      type: "object",
      properties: {
        level: { type: "string" },
        confidence: { type: "number" },
        factors: { type: "array", items: { type: "string" } },
      },
      required: ["level", "confidence", "factors"],
    },
    businessContext: { type: "string" },
    technicalContext: { type: "string" },
    stakeholders: { type: "array", items: { type: "object" } },
    dependencies: { type: "array", items: { type: "object" } },
    risks: { type: "array", items: { type: "object" } },
    missingInformation: { type: "array", items: { type: "object" } },
    qualityScore: { type: "object" },
    inconsistencies: {
      type: "array",
      items: { type: "object", properties: { severity: { type: "string" }, message: { type: "string" } } },
    },
    openQuestions: { type: "array", items: { type: "string" } },
    constraints: { type: "array", items: { type: "string" } },
    recommendations: { type: "array", items: { type: "string" } },
    overallRisk: { type: "string" },
    blockingIssues: { type: "array", items: { type: "string" } },
    executiveSummary: { type: "string" },
    engineerSummary: { type: "string" },
  },
  required: [
    "objective", "ticketType", "complexity", "businessContext", "technicalContext",
    "stakeholders", "dependencies", "risks", "missingInformation", "qualityScore",
    "openQuestions", "constraints", "recommendations", "overallRisk", "blockingIssues",
    "executiveSummary", "engineerSummary",
  ],
};

type PartialRead = { truncated?: boolean; commentPagination?: { complete: boolean }; children?: PartialRead[] };

function hasIncompleteComments(node: PartialRead): boolean {
  return node.commentPagination?.complete === false || (node.children ?? []).some(hasIncompleteComments);
}

// The analysis only sees what was read, so a partial read must not pass for the whole ticket.
function incompleteNote(read: PartialRead): string | undefined {
  const missing = [
    read.truncated && "el árbol está truncado (subir max_depth o max_nodes)",
    hasIncompleteComments(read) && "faltan comentarios (subir max_comments)",
  ].filter(Boolean);
  if (missing.length === 0) return undefined;
  return `_Lectura incompleta: ${missing.join("; ")}. El análisis no cubre lo que falta: volver a leer el ticket antes de planificar._`;
}

export async function handleAnalyzeTicket(args: AnalyzeTicketArgs): Promise<{
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}> {
  const id = args.id;
  const format = args.format ?? "markdown";

  if (!args.ticket && (!id || typeof id !== "string")) {
    return { content: [{ type: "text", text: "Error: se requiere el parámetro id o ticket" }], isError: true };
  }


  try {
    let pkg: ContextPackage;
    let reusedAgeSeconds: number | undefined;
    let incomplete: string | undefined;
    if (args.ticket) {
      pkg = analyzeTicket(args.ticket);
    } else {
      const source = args.source && args.source !== "auto"
        ? args.source
        : JIRA_KEY_RE.test(id!) ? "jira" : AZURE_ID_RE.test(id!) ? "azure" : "trello";

      // The analysis runs on what the agent last read: a read made in the last two minutes is
      // reused whatever options it used; otherwise fetch and remember it for the next call.
      if (source === "jira") {
        const hit = recentReads.get("jira", id!);
        let issue = hit?.data;
        if (hit) reusedAgeSeconds = hit.ageSeconds;
        else {
          issue = (await getJiraIssue(id!, false)).issue;
          recentReads.record("jira", id!, issue);
        }
        incomplete = incompleteNote(issue!);
        pkg = analyzeTicket(normalizeJira(issue!));
      } else if (source === "azure") {
        const workItemId = Number(id);
        if (!Number.isSafeInteger(workItemId) || workItemId <= 0) {
          return { content: [{ type: "text", text: "Error: id de Azure debe ser un entero positivo" }], isError: true };
        }
        const hit = recentReads.get("azure", workItemId);
        let workItem = hit?.data;
        if (hit) reusedAgeSeconds = hit.ageSeconds;
        else {
          workItem = (await getAzureWorkItem(workItemId, false)).workItem;
          recentReads.record("azure", workItemId, workItem);
        }
        incomplete = incompleteNote(workItem!);
        pkg = analyzeTicket(normalizeAzure(workItem!));
      } else {
        const hit = recentReads.get("trello", id!);
        let card = hit?.data;
        if (hit) reusedAgeSeconds = hit.ageSeconds;
        else {
          card = (await getTrelloCard(id!, false)).card;
          recentReads.record("trello", id!, card);
        }
        incomplete = incompleteNote(card!);
        pkg = analyzeTicket(normalizeTrello(card!, id!));
      }
    }

    pkg = redactStructured(pkg);
    const parts: string[] = [];
    // Neither note goes into json: a caller that asked for it parses the text as one JSON block.
    if (reusedAgeSeconds !== undefined && format !== "json") {
      parts.push(`_Análisis sobre la lectura de este ticket hecha hace ${reusedAgeSeconds} s; no se volvió a consultar._`);
    }
    if (incomplete && format !== "json") parts.push(incomplete);
    if (format !== "json") parts.push(renderMarkdown(pkg));
    if (format !== "markdown") parts.push("```json\n" + JSON.stringify(pkg, null, 2) + "\n```");
    return { content: [{ type: "text", text: parts.join("\n\n") }], structuredContent: { ...pkg } };
  } catch (error) {
    const message = publicError(error);
    return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
  }
}
