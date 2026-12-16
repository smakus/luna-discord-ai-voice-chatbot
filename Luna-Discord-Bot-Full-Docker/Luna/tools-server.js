// ─── Luna's tools, served to LM Studio ────────────────────────────────────────
//
// Besides the fixed commands, the LLM can play, skip and stop music, see
// what's playing and queued, look up the most played and requested songs, post a picture, leave the channel and
// say something in it (llm-tools.js). Luna serves the tools over MCP on
// LUNA_MCP_PORT; LM Studio knows them from its mcp.json as "luna", and every
// request offers them as mcp/luna. A tool's run() only answers the model: when
// a call succeeds, Luna acts on it in the asker's own answer (actions.js).
// Offering them, and leaving them out while LM Studio can't reach them, is
// answer-llm.js's job.
//
// startToolsServer({ config, console, http, session, nowPlaying, imageSearch })

const { createMcpServer } = require('./mcp-server');
const { LLM_TOOLS, LLM_TOOL_NAMES, STREAM_STARTING } = require('./llm-tools');
const { streamAhead } = require('./now-playing');
const { TOOLS_PLUGIN_ID } = require('./answer-llm');
const { listForModel: listStreamsForModel, notFoundForModel, described } = require('./stations');
const { stationAsked } = require('./llm-tools');

const between = (value, lo, hi, fallback) => Math.min(hi, Math.max(lo, Math.round(Number(value)) || fallback));

function startToolsServer({ config, console, http, session, nowPlaying, imageSearch }) {
  const PORT = config.LUNA_MCP_PORT;
  // The tools whose answer to the model depends on what's going on; the rest
  // answer with their fixed run() (llm-tools.js).
  const runs = {
    // Tells the model the truth about whether anything was said.
    say_in_voice: () => session.connection
      ? `Said in ${session.channel?.name || 'the voice channel'}.`
      : 'You are not in a voice channel, so nothing was said. Tell them that.',
    // Asks smakbot: the server's most played, or one person's requests.
    list_top_songs: async ({ count, user }) => {
      const n = between(count, 1, 50, 10);
      if (typeof user === 'string' && user.trim()) {
        return nowPlaying.listRequestsForModel(await nowPlaying.topRequests(user.trim(), n), user.trim());
      }
      return nowPlaying.listForModel(await nowPlaying.topSongs(n));
    },
    // Asks smakbot what's playing and queued, in the voice session's server.
    get_music_queue: async () => nowPlaying.listQueueForModel(
      await nowPlaying.queue(session.channel?.guild?.id || '')),
    // Tells the model whether that song is still in the queue; the answer's
    // onTool handler removes it (actions.js), finding it again the same way.
    remove_from_queue: async ({ position, title }) => {
      const q = await nowPlaying.queue(session.channel?.guild?.id || '');
      if (!q) return 'The music bot could not be reached, so nothing was removed. Say so.';
      const found = nowPlaying.findInQueue(q, Number(position), title);
      return found
        ? `Removing "${found.title}" (number ${found.position} in the queue).`
        : `"${title}" is not in the queue (any more), so nothing was removed. Say so.`;
    },
    // Asks smakbot whether there's such a station (any provider); the
    // answer's onTool handler streams it (actions.js), asking the same way.
    stream_radio: async ({ station }) => {
      const name = stationAsked(station);
      const found = await nowPlaying.findStation(name);
      if (!found) return 'The music bot could not be reached, so nothing was played. Say so.';
      if (!found.station) return notFoundForModel(name, found);
      return `Asked the music bot to start ${described(found.station)}. ${STREAM_STARTING}`;
    },
    // Every provider's stations, from smakbot.
    list_streams: async ({ count, genre }) => {
      const g = String(genre || '').trim();
      return listStreamsForModel(await nowPlaying.stations(g), { count: between(count, 1, 60, 10), genre: g });
    },
    // Asks smakbot which radio stations are streamed most here.
    list_top_streams: async ({ count }) => nowPlaying.listTopStreamsForModel(
      await nowPlaying.topStreams(between(count, 1, 50, 5))),
    // Asks smakbot who requests the most.
    list_top_requesters: async ({ count }) => nowPlaying.listRequestersForModel(
      await nowPlaying.topRequesters(between(count, 1, 50, 5))),
    // Finds the picture now, so the model is told whether there is one; the
    // answer's onTool handler posts it (the same search, cached).
    post_image: async ({ query }) => {
      const words = String(query || '').trim();
      if (!imageSearch.enabled) return 'Pictures are not set up (no TAVILY_API_KEY), so nothing was posted. Say so.';
      return (await imageSearch.find(words))
        ? `A picture for "${words}" is being posted in the text chat. Mention it briefly; you can't see it, so don't describe it.`
        : `No picture could be found for "${words}", so nothing was posted. Say so.`;
    },
  };
  // Anything queued now waits behind a live stream that's playing or queued
  // (it plays until skipped): the model is told, to tell them.
  const behind = async () => {
    const stream = streamAhead(await nowPlaying.queue(session.channel?.guild?.id || '').catch(() => null));
    return stream ? ` Note: it waits behind the ${stream} stream, which keeps playing until it's skipped. Tell them ` +
      'to skip the stream to hear it.' : '';
  };
  for (const name of ['play_music', 'play_top_songs', 'stream_radio']) {
    const base = runs[name] || LLM_TOOLS.find(t => t.name === name).run;
    runs[name] = async args => {
      const said = await base(args);
      // Not when nothing was queued (no such station, or smakbot unreachable).
      return name === 'stream_radio' && !/^Asked the music bot to start/.test(said) ? said : said + await behind();
    };
  }
  const tools = LLM_TOOLS.map(t => runs[t.name] ? { ...t, run: runs[t.name] } : t);
  const server = createMcpServer({ tools });
  http.createServer((req, res) => server.handle(req, res).catch(() => { try { res.writeHead(500).end(); } catch (_) {} }))
    .on('error', err => console.error(`[tools] tools server failed on port ${PORT}: ${err.message} — LLM tools off`))
    .listen(PORT, '0.0.0.0', () => console.log(
      `[tools] ${[...LLM_TOOL_NAMES].join(', ')} offered to the LLM as ${TOOLS_PLUGIN_ID} ` +
      `(LM Studio's mcp.json needs "luna": {"url": "http://127.0.0.1:${PORT}/mcp"})`));
}

module.exports = { startToolsServer };
