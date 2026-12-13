/**
 * Voice-state persistence adapter.
 *
 * The voice store (call log + voice-appended ledger entries) needs to
 * survive serverless instance recycling, or a payment promise made on
 * one call can vanish before the next. This adapter gives that state a
 * durable home without a database or a paid service:
 *
 *   - If GITHUB_TOKEN and GITHUB_STATE_REPO ("owner/repo") are set,
 *     state is persisted as one JSON file in that repo through the
 *     GitHub Contents API. Use a PRIVATE repo and a fine-grained token
 *     scoped to that repo only, Contents read/write. (See README.)
 *   - Otherwise, state stays in memory exactly as before.
 *
 * The interface is deliberately tiny — load() / save(state) — so the
 * production database (Java/Spring Boot + PostgreSQL) can replace this
 * adapter without touching the call flow.
 *
 * Never hardcode a token. Env vars only.
 */

const DEFAULT_STATE_PATH = "owebook-voice-state.json";

/**
 * Pick an adapter from the environment.
 * Returns { kind: "memory" } or { kind: "github", load, save }.
 * `fetchImpl` is injectable for tests.
 */
export function createVoiceStateAdapter(env = process.env, fetchImpl = fetch) {
  const token = env.GITHUB_TOKEN || "";
  const repo = env.GITHUB_STATE_REPO || "";
  const path = env.GITHUB_STATE_PATH || DEFAULT_STATE_PATH;

  if (!token || !/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    return { kind: "memory", load: async () => null, save: async () => false };
  }

  const apiUrl = `https://api.github.com/repos/${repo}/contents/${path
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
  };
  let lastSha = null;

  return {
    kind: "github",
    repo,
    path,

    /** Persisted state object, or null if none exists yet. Throws on API errors. */
    async load() {
      const res = await fetchImpl(apiUrl, { headers });
      if (res.status === 404) {
        lastSha = null;
        return null;
      }
      if (!res.ok) throw new Error(`GitHub state load failed: HTTP ${res.status}`);
      const body = await res.json();
      lastSha = body.sha || null;
      const text = Buffer.from(String(body.content || "").replace(/\n/g, ""), "base64")
        .toString("utf8");
      return text ? JSON.parse(text) : null;
    },

    /** Write state JSON, creating or updating the file. Returns true. */
    async save(state) {
      const payload = {
        message: "OweBook voice state update",
        content: Buffer.from(JSON.stringify(state, null, 2), "utf8").toString("base64"),
        ...(lastSha ? { sha: lastSha } : {}),
      };
      const res = await fetchImpl(apiUrl, {
        method: "PUT",
        headers,
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`GitHub state save failed: HTTP ${res.status}`);
      const body = await res.json().catch(() => null);
      lastSha = body?.content?.sha || lastSha;
      return true;
    },
  };
}
