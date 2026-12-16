// ─── Radio stations: what the LLM is told about them ──────────────────────────
//
// smakbot owns the stations (its radio.py): every provider alike — SomaFM's
// channels, Jazz24 and whatever is added to its config/radio_stations.json —
// matched by name the way smakbot matches them. Luna reads them from its
// status API (now-playing.js: stations(genre), findStation(name)) and only
// words the answers for the model here. There is no "stream <name>" shortcut:
// the LLM picks the station (stream_radio), and Luna sends smakbot's own URL
// for it with !stream (actions.js).

const { streamLabel } = require('./now-playing');

const genres = s => String(s.genre || '').split('|').filter(Boolean).join(', ');
// "Groove Salad (SomaFM; ambient, electronic)", "Jazz24 (jazz)".
const described = s => {
  const what = [s.provider && s.provider !== s.title ? s.provider : '', genres(s)].filter(Boolean);
  return what.length ? `${s.title} (${what.join('; ')})` : s.title;
};

// Which stations to list: the best known of each provider first (so every
// provider shows up, however few listeners it reports), then by listeners.
function pick(stations, count) {
  const byListeners = [...stations].sort((a, b) => (b.listeners ?? -1) - (a.listeners ?? -1));
  const firsts = [...new Set(byListeners.map(s => s.provider))].map(p => byListeners.find(s => s.provider === p));
  return [...firsts, ...byListeners.filter(s => !firsts.includes(s))].slice(0, count);
}

const unreachable = down => down?.length ? ` (${down.join(', ')} could not be reached, so ${down.length === 1 ? 'its stations are' : 'their stations are'} missing.)` : '';

// What the list_streams tool tells the model. result: smakbot's /stations, or null.
function listForModel(result, { count = 10, genre = '' } = {}) {
  if (!result) return 'The music bot could not be reached, so no radio stations can be listed. Say so.';
  const all = result.stations || [];
  if (!all.length) {
    return (genre ? `No radio station mentions "${genre}".` : 'The music bot has no radio stations right now.') +
      unreachable(result.unavailable) + (genre ? ' Call list_streams without a genre to see them all.' : ' Say so.');
  }
  const providers = [...new Set(all.map(s => s.provider))].map(p => `${p} ${all.filter(s => s.provider === p).length}`).join(', ');
  const shown = pick(all, count);
  const lines = shown.map((s, i) => `${i + 1}. ${described(s)}: ${String(s.description || '').trim()}` +
    (s.listeners != null ? ` ${s.listeners} listening now.` : ''));
  return `Internet radio stations the music bot can stream${genre ? ` that mention "${genre}"` : ''}: ` +
    `${all.length} in all (${providers})${shown.length < all.length ? `, ${shown.length} listed` : ''}.` +
    unreachable(result.unavailable) + `\n${lines.join('\n')}\n` +
    'To play one, call stream_radio with its name.';
}

// What the stream_radio tool tells the model when there's no such station.
function notFoundForModel(name, result) {
  const names = (result?.closest || []).map(described).join(', ');
  return `There is no radio station called "${name}", so nothing was played.` + unreachable(result?.unavailable) + ' ' +
    (names ? `The closest names: ${names}. ` : '') +
    'list_streams lists the stations with their genres (and takes a genre). If one of them clearly fits what they ' +
    'asked for, call stream_radio again with its name. If not, or you are unsure, ask them which station they want.';
}

// What she calls a station: "SomaFM Groove Salad", "Jazz24".
const spoken = station => streamLabel(station.name || station.title);

module.exports = { listForModel, notFoundForModel, described, spoken };
