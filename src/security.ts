import { HttpError, isTimeout } from "./retry.js";

/** Only local, fixed messages are safe to report. Never pass remote errors through. */
export class PublicError extends Error {}

export function publicError(error: unknown): string {
  if (error instanceof PublicError) return error.message;
  if (error instanceof HttpError) return `HTTP ${error.status}`;
  if (isTimeout(error)) return "Tiempo de espera agotado";
  return "No se pudo completar la operación. Verifique la configuración y la conexión.";
}

const MASK = "[redacted]";

export function redactText(text: string): string {
  const { TRELLO_TOKEN, TRELLO_API_KEY, JIRA_API_TOKEN, JIRA_EMAIL, AZURE_DEVOPS_PAT } = process.env;
  const secrets = [
    TRELLO_TOKEN, TRELLO_API_KEY, JIRA_API_TOKEN, AZURE_DEVOPS_PAT,
    JIRA_API_TOKEN && JIRA_EMAIL && Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString("base64"),
    AZURE_DEVOPS_PAT && Buffer.from(`:${AZURE_DEVOPS_PAT}`).toString("base64"),
  ].filter((s): s is string => Boolean(s)).sort((a, b) => b.length - a.length);
  for (const secret of secrets) {
    text = text.replaceAll(secret, MASK).replaceAll(encodeURIComponent(secret), MASK);
  }
  return text
    .replace(/\b(Bearer|Authorization["']?[ \t]*[:=][ \t]*["']?Basic)[ \t]+[\w+/.=~-]+/gi, "$1 " + MASK)
    .replace(/\bBasic[ \t]+([A-Za-z0-9+/]+={0,2})/gi, (match, encoded: string) =>
      Buffer.from(encoded, "base64").includes(":") ? "Basic " + MASK : match)
    .replace(/([?&](?:key|token|access_token|api_key|sig|signature|x-amz-signature|x-goog-signature)=)[^&\s#)"']+/gi, "$1" + MASK)
    .replace(/(\b(?:[\w-]+[_-])?(?:token|secret|password|api[_-]?key|pat|oauth_consumer_key)["']?[ \t]*[:=][ \t]*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;&}\]]+)/gi, "$1" + MASK);
}

export function redactStructured<T>(value: T): T {
  if (typeof value === "string") return redactText(value) as T;
  if (Array.isArray(value)) return value.map(redactStructured) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactStructured(item)])) as T;
  }
  return value;
}
