// ─── SomaFM: the radio streams smakbot can play ───────────────────────────────
//
// "stream groove salad" queues a SomaFM channel through smakbot's !somafm
// (commands.js, and the LLM's stream_radio tool). This answers "what streams
// are available?" (the LLM's list_streams tool): SomaFM's channels, the most
// listened to right now first, from its public channel list. smakbot picks
// the channel and the stream quality itself; Luna only reads the list.
//
// createSomaFm({ fetch, now }) → { channels(), top(n), listForModel(channels, total) }

const CHANNELS_URL = 'https://api.somafm.com/channels.json';
const TTL_MS       = 10 * 60 * 1000;   // listener counts move; the list itself rarely does
const TIMEOUT_MS   = 5000;
const DEFAULT_CHANNEL = 'groove salad';

function createSomaFm({ fetch = globalThis.fetch, now = Date.now } = {}) {
  let cache = { at: 0, list: [] };

  // SomaFM's channels as { id, title, genre, description, listeners }, or the
  // last list when it can't be reached (empty if it never could).
  async function channels() {
    if (cache.list.length && now() - cache.at < TTL_MS) return cache.list;
    try {
      const res = await fetch(CHANNELS_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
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

  return { channels, top };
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

module.exports = { createSomaFm, listForModel, DEFAULT_CHANNEL };
