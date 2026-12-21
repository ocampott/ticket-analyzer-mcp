export class HttpError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = "HttpError";
  }
}

export function isTimeout(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error && error.name === "TimeoutError";
}

export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  { maxAttempts = 3, delayMs = 1000 }: { maxAttempts?: number; delayMs?: number } = {}
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
      const retryable =
        error instanceof TypeError ||
        isTimeout(error) ||
        (error instanceof HttpError && transientStatus(error.status));
      if (!retryable || attempt === maxAttempts) throw error;
      await new Promise((r) => setTimeout(r, delayMs * attempt));
    }
  }
  throw lastError;
}

const transientStatus = (status: number) => [408, 429, 500, 502, 503, 504].includes(status);

export async function readWithRetry(send: () => Promise<Response>): Promise<Response> {
  const maxAttempts = 3;
  return withRetry(async (attempt) => {
    const response = await send();
    if (attempt < maxAttempts && transientStatus(response.status)) {
      await response.body?.cancel();
      throw new HttpError(response.status, `HTTP ${response.status}`);
    }
    return response;
  }, { maxAttempts, delayMs: 250 });
}

/** Never retry writes. WIQL is a read despite using POST. */
export function providerRequest(url: string, init: RequestInit, readOnly = !init.method || init.method === "GET"): Promise<Response> {
  const send = () => fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) });
  return readOnly ? readWithRetry(send) : send();
}
