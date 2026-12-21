import type { JiraIssueResult } from "./jira.js";
import type { TrelloCardResult } from "./trello.js";
import type { AzureWorkItemResult } from "./azure.js";

interface ReadMap {
  jira: JiraIssueResult;
  trello: TrelloCardResult;
  azure: AzureWorkItemResult;
}
type Provider = keyof ReadMap;

export const RECENT_TTL_MS = 120_000;
export const RECENT_MAX_ENTRIES = 10;

/**
 * Last successful read per ticket, so `analyze_ticket` can run on what the agent just read
 * instead of fetching it again. Only the ticket object is kept, never downloaded images.
 */
export class RecentReads {
  private entries = new Map<string, { at: number; data: unknown }>();

  constructor(private now: () => number = Date.now) {}

  private key(provider: Provider, id: string | number): string {
    const normalized = provider === "jira" ? String(id).toUpperCase() : String(id);
    return `${provider}:${normalized}`;
  }

  record<P extends Provider>(provider: P, id: string | number, data: ReadMap[P]): void {
    const key = this.key(provider, id);
    this.entries.delete(key); // re-insert so Map order stays oldest-first
    this.entries.set(key, { at: this.now(), data });
    while (this.entries.size > RECENT_MAX_ENTRIES) {
      this.entries.delete(this.entries.keys().next().value as string);
    }
  }

  get<P extends Provider>(provider: P, id: string | number): { data: ReadMap[P]; ageSeconds: number } | undefined {
    const key = this.key(provider, id);
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    const age = this.now() - entry.at;
    if (age >= RECENT_TTL_MS) {
      this.entries.delete(key);
      return undefined;
    }
    return { data: entry.data as ReadMap[P], ageSeconds: Math.round(age / 1000) };
  }

  forget(provider: Provider, id: string | number): void {
    // A Trello card answers to its short link and to its full id, so the id a comment used
    // may not be the one the read used: drop every Trello read rather than miss the stale one.
    if (provider === "trello") {
      for (const key of this.entries.keys()) if (key.startsWith("trello:")) this.entries.delete(key);
      return;
    }
    this.entries.delete(this.key(provider, id));
  }
}

export const recentReads = new RecentReads();
