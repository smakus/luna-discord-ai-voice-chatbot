// ─── Now playing ──────────────────────────────────────────────────────────────
//
// What smakbot is playing, from its /now-playing endpoint (MUSIC_STATUS_URL;
// smakbot's StatusApiPort). Used two ways:
//   - "what song is this?" is answered from it directly (commands.js routes
//     it, voice-answer.js and text-chat.js say it);
//   - while a song plays, one line in the system prompt names it, so "what's
//     this song about?" or "when did it come out?" need no tool call.
//
// It also reads smakbot's most played list (/top-songs, next to /now-playing):
// "what are our top songs?" (topSongs, describeTop) and the LLM's
// list_top_songs tool (listForModel). And, from the same endpoint with
// ?user=, the songs one person asked for most, online or not: "what are my
// top songs?" (topRequests, describeRequests) and list_top_songs with a
// user (listRequestsForModel); and /top-requesters, who asks for the most
// songs (the LLM's list_top_requesters tool). And /queue, the player's whole
// state — the current song, everything queued after it, and when the music
// ends: the LLM's get_music_queue tool (queue, listQueueForModel), and the
// "up next" in "what song is this?".
//
// createNowPlaying({ config, fetch, console }) → { enabled, get(guildId), describe(np, q), promptLine(np),
//   topSongs(count), describeTop(songs, count), listForModel(songs),
//   topRequests(user, count), describeRequests(result, count), listRequestsForModel(result, said),
//   topRequesters(count), listRequestersForModel(requesters), queue(guildId), listQueueForModel(q),
//   findInQueue(q, position, title) }.
// get() resolves to smakbot's answer ({ playing, paused, title, artist, … })
// or null when there is no URL, smakbot is down or slow — never throws. It is
// asked on every question, so a short timeout and a moment's cache keep it
// off the answer's critical path.

const TIMEOUT_MS = 800;
const CACHE_MS   = 2000;

// "Seal - Crazy (Official Music Video) [HD]" → "Seal - Crazy": the decorations
// YouTube titles carry, which read badly aloud. Everything after a " | " goes
// too: "One Chain to Rule Them All | Gandalf x Frodo (…) - WeGoTunes Studio".
const DECORATION = /\s*[([](?:[^)\]]*\b(?:official|video|audio|lyrics?|visuali[sz]er|hd|hq|4k|remaster(?:ed)?|explicit|clean)\b[^)\]]*)[)\]]/gi;
const cleanTitle = title => String(title || '').split(/\s+\|\s+/)[0].replace(DECORATION, '').replace(/\s+/g, ' ').trim();

// "Crazy by Seal" when smakbot knows the track and artist, else the title.
function songName(np) {
  // A live stream (a radio station): the track on it now, from smakbot, and the station.
  if (np.stream) {
    const song = np.track ? (np.artist ? `${np.track} by ${np.artist}` : np.track) : null;
    return song ? `${song}, on the ${streamLabel(np.title)} stream` : `the ${streamLabel(np.title)} stream`;
  }
  if (np.track && np.artist) return `${np.track} by ${np.artist}`;
  return cleanTitle(np.title) || 'an unnamed song';
}

// smakbot's station names, said: "SomaFM: Groove Salad" → "SomaFM Groove Salad"; "Jazz24" as is.
const streamLabel = title => cleanTitle(String(title || '').replace(/^([^:/]{1,40}):\s+/, '$1 ')) || 'radio';

// The live stream songs queued now wait behind (playing now, or queued ahead
// of the end of the queue), by name, or null. A stream plays until skipped.
function streamAhead(q) {
  if (q?.now_playing?.stream) return streamLabel(q.now_playing.title);
  const queued = (q?.queue?.songs || []).find(s => s.stream);
  return queued ? streamLabel(queued.title) : null;
}

// What Luna adds when something was just queued behind a stream.
const behindStream = name => ` It's queued behind the ${name} stream, which keeps playing until it's skipped, so skip the stream to hear it.`;

// 73 → "1:13".
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
// 3930 → "1:05:30", 73 → "1:13".
const longClock = s => s >= 3600
  ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`
  : clock(s);
// How many songs of the queue get a line in get_music_queue's answer: all
// that smakbot's /queue lists (its QUEUE_LIST_MAX), so the LLM can pick songs
// to remove from anywhere in it.
const QUEUE_LINES = 50;

function createNowPlaying({ config, fetch, console }) {
  const STATUS_URL = config.MUSIC_STATUS_URL;
  // The LLM knows people by their speakable names (NAME_PRONUNCIATIONS:
  // smakus=smackus), so a name it passes is turned back into the real one.
  const squash = name => String(name || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const REAL_NAMES = new Map((config.NAME_PRONUNCIATIONS || []).flatMap(entry => {
    const eq = entry.indexOf('=');
    return eq > 0 ? [[squash(entry.slice(eq + 1)), entry.slice(0, eq).trim()]] : [];
  }));
  const realName = said => REAL_NAMES.get(squash(said)) || String(said).trim();
  let cached = null;   // { at, guildId, value }
  let warnedAt = 0;

  async function get(guildId = '') {
    if (!STATUS_URL) return null;
    if (cached && cached.guildId === guildId && Date.now() - cached.at < CACHE_MS) return cached.value;
    let value = null;
    try {
      const url = guildId ? `${STATUS_URL}${STATUS_URL.includes('?') ? '&' : '?'}guild=${encodeURIComponent(guildId)}` : STATUS_URL;
      const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.ok) value = await res.json();
    } catch (err) {
      // smakbot down or restarting: say so now and then, not on every question.
      if (Date.now() - warnedAt > 10 * 60000) {
        warnedAt = Date.now();
        console.warn(`[music] can't reach smakbot's now-playing (${err.message}) — answering without it`);
      }
    }
    cached = { at: Date.now(), guildId, value };
    return value;
  }

  // The spoken/typed answer to "what song is this?". q: /queue's answer, for
  // what's up next (null: none said).
  function describe(np, q = null) {
    if (!np) return "I can't tell what's playing right now — I can't reach the music bot.";
    if (!np.playing) return "Nothing's playing right now.";
    let text = `${np.paused ? "It's paused on" : 'This is'} ${songName(np)}`;
    if (np.requested_by) text += `, requested by ${np.requested_by}`;
    text += '.';
    const next = q?.queue?.songs?.[0]?.title;
    if (next) text += ` Up next: ${cleanTitle(next)}.`;
    return text;
  }

  // For the system prompt, while something plays ('' otherwise).
  function promptLine(np) {
    if (!np?.playing) return '';
    const parts = [`"${cleanTitle(np.title)}"`];
    if (np.artist) parts.push(`artist: ${np.artist}`);
    if (np.track) parts.push(`track: ${np.track}`);
    if (!np.artist && np.uploader) parts.push(`uploaded by ${np.uploader}`);
    if (np.stream) parts.push('a live radio stream, playing until skipped');
    let line = `Music ${np.paused ? 'paused' : 'playing'} in the voice channel now: ${parts.join(', ')}`;
    if (np.requested_by) line += `, requested by ${np.requested_by}`;
    if (np.duration) line += ` (${clock(np.elapsed || 0)} of ${clock(np.duration)})`;
    return line + '. When someone asks about "this song" or "the song", they mean this one.';
  }

  // smakbot's most played songs ([{ title, plays }], most first), or null
  // when there is no URL or smakbot can't be reached. Not cached: asked rarely.
  async function topSongs(count) {
    if (!STATUS_URL) return null;
    try {
      const url = new URL('top-songs', STATUS_URL);
      url.searchParams.set('count', String(count));
      const res = await fetch(url.href, { signal: AbortSignal.timeout(TIMEOUT_MS * 2) });
      if (!res.ok) return null;
      const { songs } = await res.json();
      return Array.isArray(songs) ? songs : null;
    } catch (err) {
      console.warn(`[music] can't reach smakbot's top songs (${err.message})`);
      return null;
    }
  }

  // The spoken/typed answer to "what are our top songs?".
  function describeTop(songs, count) {
    if (!songs) return "I can't check the top songs right now — I can't reach the music bot.";
    if (!songs.length) return "Nothing has been played enough to count yet.";
    const list = songs.slice(0, count).map((s, i) =>
      `${cleanTitle(s.title) || 'an unnamed song'}, ${s.plays}${i === 0 ? ` play${s.plays === 1 ? '' : 's'}` : ''}`);
    const head = list.length === 1 ? 'Your most played song is' : `Your top ${list.length}:`;
    return `${head} ${list.join('. ')}.`;
  }

  // What the LLM's list_top_songs tool answers it.
  function listForModel(songs) {
    if (!songs) return 'The music bot could not be reached, so the most played songs are unknown. Say so.';
    if (!songs.length) return 'No songs have been played enough to count yet.';
    return 'Most played songs in this server, most first:\n' +
      songs.map((s, i) => `${i + 1}. ${cleanTitle(s.title)} (${s.plays} plays)`).join('\n');
  }

  // The songs one person asked for most — user: a Discord user ID or a name,
  // loosely ("smak", "smackus"): smakbot's { user, songs: [{ title, requests }] },
  // { user: null, matches: [names] } when the name doesn't pick out one
  // person, or null when smakbot can't be reached.
  async function topRequests(user, count) {
    if (!STATUS_URL) return null;
    try {
      const url = new URL('top-songs', STATUS_URL);
      url.searchParams.set('user', /^\d{5,25}$/.test(String(user)) ? String(user) : realName(user));
      url.searchParams.set('count', String(count));
      const res = await fetch(url.href, { signal: AbortSignal.timeout(TIMEOUT_MS * 2) });
      if (!res.ok) return null;
      const result = await res.json();
      return result && (Array.isArray(result.songs) || Array.isArray(result.matches)) ? result : null;
    } catch (err) {
      console.warn(`[music] can't reach smakbot's top songs (${err.message})`);
      return null;
    }
  }

  // The spoken/typed answer to "what are my top songs?" (the asker's own).
  function describeRequests(result, count) {
    if (!result) return "I can't check your top songs right now — I can't reach the music bot.";
    if (!result.songs?.length) return "I don't have any song requests from you yet.";
    const list = result.songs.slice(0, count).map((s, i) =>
      `${cleanTitle(s.title) || 'an unnamed song'}, ${s.requests}${i === 0 ? ` request${s.requests === 1 ? '' : 's'}` : ''}`);
    const head = list.length === 1 ? 'Your most requested song is' : `Your top ${list.length} requests:`;
    return `${head} ${list.join('. ')}.`;
  }

  // What the LLM's list_top_songs tool answers it when asked about one person.
  function listRequestsForModel(result, said) {
    if (!result) return 'The music bot could not be reached, so that person\'s top songs are unknown. Say so.';
    if (!result.user) {
      return result.matches?.length
        ? `"${said}" could be any of: ${result.matches.join(', ')}. Ask which one they mean.`
        : `Nobody called "${said}" is known to the music bot. Say so.`;
    }
    if (!result.songs.length) return `${result.user} hasn't requested any songs since the music bot started counting requests.`;
    return `Songs ${result.user} requested most, most first:\n` +
      result.songs.map((s, i) => `${i + 1}. ${cleanTitle(s.title)} (${s.requests} request${s.requests === 1 ? '' : 's'})`).join('\n');
  }

  // Who asks for the most songs: smakbot's [{ user, requests, songs, top_song }]
  // (most first), or null when smakbot can't be reached.
  async function topRequesters(count) {
    if (!STATUS_URL) return null;
    try {
      const url = new URL('top-requesters', STATUS_URL);
      url.searchParams.set('count', String(count));
      const res = await fetch(url.href, { signal: AbortSignal.timeout(TIMEOUT_MS * 2) });
      if (!res.ok) return null;
      const { requesters } = await res.json();
      return Array.isArray(requesters) ? requesters : null;
    } catch (err) {
      console.warn(`[music] can't reach smakbot's top requesters (${err.message})`);
      return null;
    }
  }

  // What the LLM's list_top_requesters tool answers it.
  function listRequestersForModel(requesters) {
    if (!requesters) return 'The music bot could not be reached, so who requests the most songs is unknown. Say so.';
    if (!requesters.length) return 'Nobody has requested any songs since the music bot started counting requests.';
    return 'People who requested the most songs, most first:\n' + requesters.map((r, i) =>
      `${i + 1}. ${r.user}: ${r.requests} request${r.requests === 1 ? '' : 's'} (${r.songs} different song${r.songs === 1 ? '' : 's'})` +
      (r.top_song ? `, most requested: ${cleanTitle(r.top_song)}` : '')).join('\n');
  }

  // This server's most streamed radio channels, from smakbot's /top-streams
  // ([{ title, plays, minutes, top_listener }]), or null when it can't be reached.
  async function topStreams(count) {
    if (!STATUS_URL) return null;
    try {
      const url = new URL('top-streams', STATUS_URL);
      url.searchParams.set('count', String(count));
      const res = await fetch(url.href, { signal: AbortSignal.timeout(TIMEOUT_MS * 2) });
      if (!res.ok) return null;
      const { streams } = await res.json();
      return Array.isArray(streams) ? streams : null;
    } catch (err) {
      console.warn(`[music] can't reach smakbot's top streams (${err.message})`);
      return null;
    }
  }

  // The radio stations smakbot can stream, every provider alike, from its
  // /stations: { stations: [{ name, provider, genre, description, listeners,
  // url }], unavailable: [provider] }, or null when smakbot can't be reached.
  // genre: only those that mention it.
  async function stations(genre = '') {
    return statusJson('stations', genre ? { genre } : {});
  }

  // The station meant by `name`, matched by smakbot as it matches names:
  // { station, closest: [...], unavailable }, or null when it can't be reached.
  async function findStation(name) {
    return statusJson('stations', { name });
  }

  async function statusJson(path, params) {
    if (!STATUS_URL) return null;
    try {
      const url = new URL(path, STATUS_URL);
      for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
      const res = await fetch(url.href, { signal: AbortSignal.timeout(TIMEOUT_MS * 2) });
      if (!res.ok) return null;
      return await res.json();
    } catch (err) {
      console.warn(`[music] can't reach smakbot's /${path} (${err.message})`);
      return null;
    }
  }

  // What the LLM's list_top_streams tool answers it.
  function listTopStreamsForModel(streams) {
    if (!streams) return 'The music bot could not be reached, so the most streamed channels are unknown. Say so.';
    if (!streams.length) return 'No radio streams have been listened to here yet (they are counted after 30 seconds of listening).';
    return 'The radio stations listened to most here, most first. These are streams, counted apart from song plays:\n' +
      streams.map((r, i) => `${i + 1}. ${r.title}: ${r.plays} time${r.plays === 1 ? '' : 's'}, ${longClock(r.minutes * 60)} in all` +
        (r.top_listener ? `, mostly asked for by ${r.top_listener}` : '')).join('\n');
  }

  // The player's whole state, from smakbot's /queue: { playing, paused, repeat,
  // now_playing, queue: { count, duration, ends_in, unknown_durations, songs } },
  // or null when there is no URL or smakbot can't be reached.
  async function queue(guildId = '') {
    if (!STATUS_URL) return null;
    try {
      const url = new URL('queue', STATUS_URL);
      if (guildId) url.searchParams.set('guild', guildId);
      const res = await fetch(url.href, { signal: AbortSignal.timeout(TIMEOUT_MS * 2) });
      if (!res.ok) return null;
      const q = await res.json();
      return q && q.queue ? q : null;
    } catch (err) {
      console.warn(`[music] can't reach smakbot's queue (${err.message})`);
      return null;
    }
  }

  // The song the LLM meant by "number 4, Kiss From a Rose", in the queue as
  // it is now: the queue moves up one place each time a song ends, and each
  // removal moves up the songs after it. The title at that number if it's
  // still there, else the same title nearest to that number; null if it's
  // gone. → { position, title } (smakbot's numbering, from 1)
  function findInQueue(q, position, title) {
    const norm = t => cleanTitle(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const want = norm(title);
    if (!q || !want) return null;
    const same = t => { const n = norm(t); return n === want || (Math.min(n.length, want.length) >= 4 && (n.includes(want) || want.includes(n))); };
    const hits = q.queue.songs.filter(s => same(s.title));
    if (!hits.length) return null;
    const best = hits.reduce((a, b) => Math.abs(b.position - position) < Math.abs(a.position - position) ? b : a);
    return { position: best.position, title: cleanTitle(best.title) };
  }

  // What the LLM's get_music_queue tool answers it.
  function listQueueForModel(q) {
    if (!q) return 'The music bot could not be reached, so what is playing and queued is unknown. Say so.';
    const { now_playing: now, queue: list } = q;
    const lines = [];
    if (now) {
      let line = `${q.paused ? 'Paused on' : 'Now playing'}: ${now.stream ? songName(now) + ' (a live stream: it plays until skipped, so everything queued waits behind it)' : cleanTitle(now.title)}`;
      if (now.requested_by) line += `, requested by ${now.requested_by}`;
      if (now.remaining != null && now.duration) line += ` (${longClock(now.remaining)} left of ${longClock(now.duration)})`;
      lines.push(line + '.');
    } else {
      lines.push('Nothing is playing right now.');
    }
    if (!list.count) {
      lines.push('Nothing is queued after it.');
    } else {
      let line = `${list.count} song${list.count === 1 ? '' : 's'} queued after it, ${longClock(list.duration)} in total`;
      if (list.unknown_durations) line += ` (not counting ${list.unknown_durations} of unknown length, like live streams)`;
      lines.push(line + '.');
    }
    if (q.repeat === 'queue') lines.push('The queue is on repeat, so the music will not run out.');
    else if (q.repeat === 'song') lines.push('The current song is on repeat, so the music will not run out.');
    else if (list.ends_in != null && (now || list.count)) {
      lines.push(`The music runs out in ${list.unknown_durations ? 'at least ' : 'about '}${longClock(list.ends_in)}.`);
    }
    if (list.songs.length) {
      lines.push('Queue, in order:');
      const shown = list.songs.slice(0, QUEUE_LINES);
      for (const s of shown) {
        const bits = [];
        if (s.duration) bits.push(longClock(s.duration));
        if (s.requested_by) bits.push(`requested by ${s.requested_by}`);
        if (s.starts_in != null) bits.push(`starts in ${longClock(s.starts_in)}`);
        if (s.stream) bits.unshift('live stream, plays until skipped');
        lines.push(`${s.position}. ${cleanTitle(s.title)}${bits.length ? ` (${bits.join(', ')})` : ''}`);
      }
      if (list.count > shown.length) lines.push(`…and ${list.count - shown.length} more.`);
    }
    return lines.join('\n');
  }

  return { enabled: !!STATUS_URL, get, describe, promptLine, topSongs, describeTop, listForModel,
           topRequests, describeRequests, listRequestsForModel, topRequesters, listRequestersForModel,
           queue, listQueueForModel, findInQueue, streamAhead, topStreams, listTopStreamsForModel,
           stations, findStation };
}

module.exports = { createNowPlaying, streamAhead, behindStream, streamLabel };
