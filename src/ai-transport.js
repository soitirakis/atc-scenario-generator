// The AI debrief's API transport in the browser: what runDebrief (src/debrief-core.js) calls as
// client.messages.create, sent with fetch straight to the Anthropic Messages API. DOM-free; fetch and
// the wait between retries are passed in, so tests/unit/ai-transport.test.js runs it with no network.
// The key goes in the x-api-key header of requests to API.url and nowhere else. Browser access needs
// the anthropic-dangerous-direct-browser-access header; the API version is the one the SDK sends for
// the command line (the unit test compares them), and like the SDK it retries a rate limit, an
// overload or a server error twice.
export const API = {
  url: 'https://api.anthropic.com/v1/messages',
  version: '2026-10-21',
  retries: 2,
  // ms before retry n (1, 2), unless the API says how long in retry-after (at most maxWaitMs)
  backoffMs: [1000, 4000],
  maxWaitMs: 30000
};

/** An error from the API, or from the network (status null). kind: key, permission, credit, rate, overloaded, server, request, network. */
export class ApiError extends Error {
  constructor(message, { status = null, kind, type = null } = {}) {
    super(message);
    this.name = 'ApiError'; this.status = status; this.kind = kind; this.type = type;
  }
}

function kindOf(status, type, message) {
  if (status === 401) return 'key';
  if (status === 403) return 'permission';
  if (status === 429) return 'rate';
  if (status === 529 || type === 'overloaded_error') return 'overloaded';
  if (status >= 500) return 'server';
  if (/credit balance|billing|purchase credits/i.test(message || '')) return 'credit';
  return 'request';
}
const retryable = kind => kind === 'rate' || kind === 'overloaded' || kind === 'server';

/**
 * A client for runDebrief: { messages: { create(params) } }, resolving to the API's message.
 * @param o { key, fetch (default the global), wait (ms => Promise; default setTimeout) }
 */
export function browserClient({ key, fetch: f = globalThis.fetch.bind(globalThis), wait = ms => new Promise(r => setTimeout(r, ms)) }) {
  if (!key) throw new Error('No API key: add one in AI settings.');
  const create = async params => {
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await f(API.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': API.version, 'anthropic-dangerous-direct-browser-access': 'true' },
          body: JSON.stringify(params)
        });
      } catch (e) {
        throw new ApiError(`Could not reach the Anthropic API (${(e && e.message) || 'network error'}).`, { kind: 'network' });
      }
      let body = null;
      try { body = await res.json(); } catch { body = null; }
      if (res.ok && body) return body;
      const err = (body && body.error) || {}, kind = res.ok ? 'server' : kindOf(res.status, err.type, err.message);
      const e = new ApiError(err.message || (res.ok ? 'The API answered with something that is not JSON.' : `HTTP ${res.status}`), { status: res.ok ? null : res.status, kind, type: err.type || null });
      if (!retryable(kind) || attempt >= API.retries) throw e;
      const after = Number(res.headers && res.headers.get && res.headers.get('retry-after'));
      await wait(Number.isFinite(after) && after > 0 ? Math.min(after * 1000, API.maxWaitMs) : API.backoffMs[attempt]);
    }
  };
  return { messages: { create } };
}

/** What the instructor reads when a request fails: what happened and what to do. */
export function apiErrorText(e, model) {
  const why = e && e.message ? ` (${e.message})` : '';
  switch (e && e.kind) {
    case 'key': return 'The API key was not accepted (401). Check it in AI settings, or paste a new one.';
    case 'permission': return `This key may not use ${model} (403). Try the other model, or a key from a workspace that has it.`;
    case 'credit': return `The Anthropic account has no credit left${why}. Add credit in the Claude Console, then draft again.`;
    case 'rate': return 'Rate limited by the API (429), still after 2 retries. Wait a minute and draft again.';
    case 'overloaded': return 'The API is overloaded at the moment (529), still after 2 retries. Try again in a few minutes.';
    case 'server': return `The API had an error${e.status ? ` (${e.status})` : ''}, still after 2 retries. Try again later.`;
    case 'network': return `${e.message} Check the connection; a browser extension or a network filter may block api.anthropic.com.`;
    default: return `The API refused the request${e && e.status ? ` (${e.status})` : ''}${why}.`;
  }
}
