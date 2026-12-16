// ─── SomaFM: the radio streams smakbot can play ───────────────────────────────
//
// "stream groove salad" queues a SomaFM channel through smakbot's !somafm
// (commands.js, and the LLM's stream_radio tool). This answers "what streams
// are available?" (the LLM's list_streams tool): SomaFM's channels, the most
// listened to right now first, from its public channel list. smakbot picks
// the channel and the stream quality itself; Luna only reads the list.
//
// It also checks a channel before anything is sent to smakbot: "stream
// groove salad" plays at once, but "stream groove salat" or "stream some chill
// music" match no channel, so the request goes to the LLM instead, which
// picks a channel from the closest ones (or asks which they meant). find()
// matches the way smakbot's somafm.py does, and the channel's exact title is
// what's sent, so the two always agree.
//
// createSomaFm({ fetch, now }) → { channels(), top(n), cached(), resolve(name), lookup(name) }

const CHANNELS_URL = 'https://api.somafm.com/channels.json';
const TTL_MS       = 10 * 60 * 1000;   // listener counts move; the list itself rarely does
const TIMEOUT_MS   = 5000;
// SomaFM refuses Node's default user agent (403); a plain name is fine.
const USER_AGENT   = 'Luna-Discord-Bot/1.0';
const DEFAULT_CHANNEL = 'groove salad';

function createSomaFm({ fetch = globalThis.fetch, now = Date.now } = {}) {
  let cache = { at: 0, list: [] };

  // SomaFM's channels as { id, title, genre, description, listeners }, or the
  // last list when it can't be reached (empty if it never could).
  async function channels() {
    if (cache.list.length && now() - cache.at < TTL_MS) return cache.list;
    try {
      const res = await fetch(CHANNELS_URL, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'User-Agent': USER_AGENT } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = ((await res.json()).channels || [])
        .filter(c => c && c.id && c.title)
        .map(c => ({
          id: String(c.id), title: String(c.title),
          genre: String(c.genre || '').split('|').filter(Boolean).join(', '),
          description: String(c.description || '').trim(),
          listeners: Number(c.listeners) || 0,
        }));
      if (list.length) cache = { at: now(), list };
    } catch (err) {
      if (!cache.list.length) throw err;
    }
    return cache.list;
  }

  // The n most listened to right now.
  async function top(n) {
    return [...await channels()].sort((a, b) => b.listeners - a.listeners).slice(0, n);
  }

  // The list already loaded, or null (not loaded yet, or SomaFM unreachable):
  // for the fixed "stream …" command, which can't wait for it.
  function cached() {
    return cache.list.length ? cache.list : null;
  }

  // { channel, near }: the channel meant, or null with the closest ones;
  // undefined when there's no list to check against (smakbot decides).
  async function resolve(name) {
    const list = await channels();
    if (!list.length) return { channel: undefined, near: [] };
    const channel = find(list, name);
    return { channel, near: channel ? [] : nearest(list, name, 5) };
  }

  // Without waiting: the channel meant, null if the loaded list has none by
  // that name, or undefined if no list is loaded (then smakbot decides).
  function lookup(name) {
    return cache.list.length ? find(cache.list, name) : undefined;
  }

  return { channels, top, cached, resolve, lookup };
}

const squash = text => String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const asked = text => squash(String(text || '').replace(/\b(?:soma\s*fm|soma|radio|station|channel|stream)\b/gi, ' '));

// How alike two squashed names are, 0..1 (edit distance against the longer).
function similarity(a, b) {
  if (!a || !b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length);
}

// The channel meant by `name`, as smakbot's find_channel picks it: its id or
// title exactly, then the one that starts with it, then contains it (shortest
// title first: "groove salad" is Groove Salad, not Groove Salad Classic), then
// a close spelling ("grove salad"). null if nothing is close.
function find(list, name) {
  const want = asked(name);
  if (!want) return null;
  const keyed = (list || []).map(c => ({ c, id: squash(c.id), title: squash(c.title) }));
  for (const test of [k => k.id === want || k.title === want,
                      k => k.id.startsWith(want) || k.title.startsWith(want),
                      k => k.id.includes(want) || k.title.includes(want)]) {
    const hits = keyed.filter(test);
    if (hits.length) return hits.sort((a, b) => a.title.length - b.title.length)[0].c;
  }
  const best = keyed.map(k => ({ c: k.c, score: Math.max(similarity(want, k.id), similarity(want, k.title)) }))
    .sort((a, b) => b.score - a.score)[0];
  return best && best.score >= 0.75 ? best.c : null;
}

// The n channels whose names are most like `name` (for "did you mean …").
function nearest(list, name, n) {
  const want = asked(name);
  return (list || []).map(c => ({ c, score: Math.max(similarity(want, squash(c.id)), similarity(want, squash(c.title))) }))
    .sort((a, b) => b.score - a.score).slice(0, n).map(x => x.c);
}

// What the list_streams tool tells the model.
function listForModel(top, total) {
  if (!top?.length) return 'The SomaFM channel list could not be loaded right now, so no streams can be listed. Say so.';
  const lines = top.map((c, i) => `${i + 1}. ${c.title} (${c.genre || 'radio'}): ${c.description}` +
    ` ${c.listeners} listening now.`);
  return `Streams come from SomaFM, listener-supported internet radio with ${total || top.length} channels. ` +
    `The ${top.length} most listened to right now:\n${lines.join('\n')}\n` +
    'To play one, call stream_radio with its name (people can also say "stream <channel>"). ' +
    'All the channels are listed in the text chat with !somafm.';
}

// What the stream_radio tool tells the model when the channel isn't one.
function notFoundForModel(name, near, total) {
  const names = (near || []).map(c => `${c.title} (${c.genre || 'radio'})`).join(', ');
  return `SomaFM has no channel called "${name}", so nothing was played. ` +
    (names ? `The closest names: ${names}. ` : '') +
    `There are ${total || 'about 50'} channels; list_streams lists them with their genres. If one of them clearly ` +
    'fits what they asked for, call stream_radio again with its name. If not, or you are unsure, ask them which channel they want.';
}

module.exports = { createSomaFm, listForModel, notFoundForModel, find, DEFAULT_CHANNEL };
