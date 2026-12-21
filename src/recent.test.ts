import { RecentReads, RECENT_TTL_MS, RECENT_MAX_ENTRIES } from "./recent.js";

const issue = (key: string) => ({ key }) as never;

function setup() {
  let t = 1_000_000;
  const store = new RecentReads(() => t);
  return { store, advance: (ms: number) => { t += ms; } };
}

test("returns a fresh read with its age in seconds", () => {
  const { store, advance } = setup();
  store.record("jira", "PROJ-1", issue("PROJ-1"));
  advance(12_400);
  expect(store.get("jira", "PROJ-1")?.ageSeconds).toBe(12);
});

test("expires after the time-to-live", () => {
  const { store, advance } = setup();
  store.record("azure", 5, { id: 5 } as never);
  advance(RECENT_TTL_MS - 1);
  expect(store.get("azure", 5)).toBeDefined();
  advance(1);
  expect(store.get("azure", 5)).toBeUndefined();
});

test("jira keys are case-insensitive, other providers are not", () => {
  const { store } = setup();
  store.record("jira", "proj-1", issue("PROJ-1"));
  expect(store.get("jira", "PROJ-1")).toBeDefined();
  store.record("trello", "abc", {} as never);
  expect(store.get("trello", "ABC")).toBeUndefined();
});

test("keeps providers apart even with the same id", () => {
  const { store } = setup();
  store.record("azure", 12, {} as never);
  expect(store.get("trello", "12")).toBeUndefined();
});

test("evicts the oldest entry beyond the cap", () => {
  const { store } = setup();
  for (let i = 0; i <= RECENT_MAX_ENTRIES; i++) store.record("azure", i, {} as never);
  expect(store.get("azure", 0)).toBeUndefined();
  expect(store.get("azure", 1)).toBeDefined();
  expect(store.get("azure", RECENT_MAX_ENTRIES)).toBeDefined();
});

test("forget removes the entry", () => {
  const { store } = setup();
  store.record("jira", "PROJ-1", issue("PROJ-1"));
  store.forget("jira", "proj-1");
  expect(store.get("jira", "PROJ-1")).toBeUndefined();
});

test("a Trello comment drops every Trello read, whichever id form it used", () => {
  const { store } = setup();
  store.record("trello", "AbC12xyz", { name: "short link" } as never);
  store.record("trello", "5f1e2d3c4b5a69788796a5b4", { name: "full id" } as never);
  store.record("jira", "PROJ-1", issue("PROJ-1"));

  store.forget("trello", "5f1e2d3c4b5a69788796a5b4");

  expect(store.get("trello", "AbC12xyz")).toBeUndefined();
  expect(store.get("trello", "5f1e2d3c4b5a69788796a5b4")).toBeUndefined();
  expect(store.get("jira", "PROJ-1")).toBeDefined();
});
