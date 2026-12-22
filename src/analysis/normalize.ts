import type { JiraIssueResult } from "../jira.js";
import type { TrelloCardResult } from "../trello.js";
import type { AzureWorkItemNode, AzureWorkItemResult } from "../azure.js";
import type { NormalizedTicket, TicketLink } from "./types.js";

export function normalizeJira(issue: JiraIssueResult): NormalizedTicket {
  return {
    source: "jira", id: issue.key, title: issue.summary, description: issue.description,
    type: issue.issueType ?? null, status: issue.status ?? null, labels: issue.labels,
    comments: issue.comments.map((c) => ({ author: c.author, date: c.date, text: c.text })),
    checklistItems: [],
    metadata: {
      priority: issue.priority, assignee: issue.assignee, components: issue.components,
      sprint: issue.sprint, epic: issue.epic, subtasks: issue.subtasks,
      dates: { created: issue.created, updated: issue.updated, due: issue.dueDate, closed: issue.resolved },
      links: (issue.links ?? []).map((l) => ({ relation: l.relation, id: l.key, title: l.summary, status: l.status || null, done: l.done })),
      done: issue.done,
      attachments: issue.attachments.map((a) => ({ name: a.name, mimeType: a.mimeType })),
    },
  };
}

export function normalizeTrello(card: TrelloCardResult, id: string): NormalizedTicket {
  return {
    source: "trello", id, title: card.name, description: card.description, type: null,
    status: card.list, labels: card.labels,
    comments: card.comments.map((c) => ({ author: c.author, date: c.date, text: c.text })),
    checklistItems: card.checklists.flatMap((cl) => cl.items.map((i) => ({ text: i.text, done: i.done }))),
    metadata: {
      members: card.members, due: card.due,
      attachments: card.attachments.map((a) => ({ name: a.name, mimeType: a.mimeType })),
    },
  };
}

export function isDone(state: string): boolean {
  // ponytail: a name list, since Azure only exposes the state name here. Custom state names
  // outside it read as open; the state category API would fix that at one request per type.
  return /^(closed|done|completed|resolved|removed|canceled|cancelled|cerrad[oa]|finalizad[oa]|completad[oa]|resuelt[oa]|terminad[oa]|hech[oa]|eliminad[oa]|cancelad[oa])$/i.test(state.trim());
}

function flattenChildren(node: AzureWorkItemNode): AzureWorkItemNode[] {
  return node.children.flatMap((child) => [child, ...flattenChildren(child)]);
}

export function normalizeAzure(workItem: AzureWorkItemResult): NormalizedTicket {
  const links = (node: AzureWorkItemNode): TicketLink[] => (node.links ?? []).map((l) => ({
    relation: l.relation, id: String(l.id), title: l.title, status: l.state || null,
    done: l.state ? isDone(l.state) : null,
  }));
  const children = flattenChildren(workItem).map((child) => ({
    id: child.id,
    title: child.title,
    type: child.workItemType,
    status: child.state,
    done: isDone(child.state),
    assignee: child.assignee,
    links: links(child),
    due: child.dueDate,
    description: child.description,
    acceptanceCriteria: child.acceptanceCriteria,
    reproSteps: child.reproSteps,
    comments: child.comments.map((c) => ({ author: c.author, date: c.date, text: c.text })),
    attachments: child.attachments.map((a) => ({ name: a.name, mimeType: a.mimeType })),
  }));

  const rootAttachments = workItem.attachments.map((a) => ({ name: a.name, mimeType: a.mimeType }));
  const checklistItems = children.map((child) => ({
    text: `${child.type || "Work item"} ${child.id}: ${child.title}`,
    done: child.done,
  }));

  return {
    source: "azure",
    id: String(workItem.id),
    title: workItem.title,
    // Headings keep the appended fields recognizable once they share one string with the
    // description, which stays bare so length checks measure its own text.
    description: [
      workItem.description,
      workItem.acceptanceCriteria && `Criterios de aceptación:\n${workItem.acceptanceCriteria}`,
      workItem.reproSteps && `Pasos de reproducción:\n${workItem.reproSteps}`,
    ].filter(Boolean).join("\n\n"),
    acceptanceCriteria: workItem.acceptanceCriteria,
    type: workItem.workItemType || null,
    status: workItem.state || null,
    labels: workItem.tags,
    comments: workItem.comments.map((c) => ({ author: c.author, date: c.date, text: c.text })),
    checklistItems,
    metadata: {
      priority: workItem.priority,
      assignee: workItem.assignee,
      components: workItem.areaPath ? [workItem.areaPath] : [],
      children,
      dates: { created: workItem.createdDate, updated: workItem.changedDate, due: workItem.dueDate, closed: workItem.closedDate },
      links: links(workItem),
      artifacts: workItem.artifacts,
      done: isDone(workItem.state),
      attachments: rootAttachments,
      parent: workItem.parent,
      related: workItem.related,
      truncated: workItem.truncated,
      nodeCount: workItem.nodeCount,
    },
  };
}
