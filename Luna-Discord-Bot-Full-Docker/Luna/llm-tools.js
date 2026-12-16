// ─── Tools for the LLM ────────────────────────────────────────────────────────
//
// Things the LLM can make Luna do: play, skip, pause, resume and stop music through smakbot,
// stream internet radio stations (and list them),
// look up the most played songs, leave the voice channel, and (from text chat) say something in it. The
// fixed commands in commands.js ("play …", "skip", "stop", "leave") handle the
// plain requests instantly, before the LLM; these tools cover everything else ("put on something chill", "we're
// done for tonight, you can head out").
//
// Served to LM Studio by mcp-server.js. A tool's run() only answers the LLM
// (that server cannot tell whose question a call belongs to). Luna acts when
// she sees the call in the asker's own answer stream (read in answer-llm.js,
// acted on in voice-answer.js and text-chat.js): the smakbot command via
// smakbotCommandFor(), or leaving once her goodbye has played.
//
// smakbot: !play queues after the current song when music is playing, so
// there is no separate "add to queue" tool.

// What the model is told after stream_radio: the stream isn't confirmed yet
// (Luna checks smakbot's queue afterwards and says so if it didn't start).
const STREAM_STARTING = 'It takes a few seconds to start, so say you are starting it (or adding it to the queue ' +
  'if music is playing), not that it is already playing; if it does not start, they will be told.';

const MUSIC_TOOLS = [
  {
    name: 'play_music',
    description: 'Play music in the voice channel through the music bot: a song, artist, album, ' +
      'soundtrack or style. If music is already playing, it is queued after the current song. ' +
      'Use it whenever someone asks for music to be played, queued or cued up. One call queues ONE ' +
      'song: for several songs (an artist\'s top three hits, five chill songs) call it once for each ' +
      'song, choosing the songs yourself, with the title and artist in each query. The music is only ' +
      'queued if you call this tool. Only when someone asks for music to be played: a question about ' +
      'songs ("what are Toto\'s top three songs?", "what are Ray Charles\'s biggest hits?", "who sang this?") is ' +
      'answered in words, nothing played. This is the default for music, moods included ("put on something ' +
      'chill" is songs from here); only when they say stream, radio or station, or name a radio station, is it stream_radio.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to search for and play: one song, e.g. "Hit the Road Jack Ray Charles", or a style, e.g. "lo-fi study beats"' },
      },
      required: ['query'],
    },
    run: ({ query }) => `Queued "${query}" with the music bot. It plays after any song already playing.`,
  },
  {
    name: 'play_top_songs',
    description: "Play THIS SERVER's most played songs: the ones people here have played most with the " +
      'music bot. Only for "our" top songs, the most played here, the usual, our favourites. Never for an ' +
      'artist\'s or band\'s hits ("Ray Charles\'s top three", "Toto\'s best songs"): for those, call ' +
      'play_music once for each song. To only say which songs are played most here, use list_top_songs.',
    inputSchema: {
      type: 'object',
      properties: {
        count: { type: 'integer', description: 'How many songs (default 10, at most 50)', minimum: 1, maximum: 50 },
      },
    },
    run: ({ count }) => `Queued the ${count || 10} most played songs with the music bot.`,
  },
  {
    name: 'skip_song',
    description: 'Skip the song the music bot is playing now and go to the next one in its queue.',
    inputSchema: { type: 'object', properties: {} },
    run: () => 'Skipped to the next song.',
  },
  {
    name: 'pause_music',
    description: 'Pause the music bot, keeping its place in the song and queue (resume_music carries on).',
    inputSchema: { type: 'object', properties: {} },
    run: () => 'Paused the music.',
  },
  {
    name: 'resume_music',
    description: 'Carry on playing music the music bot has paused.',
    inputSchema: { type: 'object', properties: {} },
    run: () => 'Resumed the music.',
  },
  {
    name: 'stop_music',
    description: 'Stop the music bot: stops the music and clears its queue. Only for the music — ' +
      'not for when someone wants you to stop talking.',
    inputSchema: { type: 'object', properties: {} },
    run: () => 'Stopped the music.',
  },
  {
    // Not a fixed smakbot command: positions shift as songs finish, so Luna
    // finds the song in the queue again just before removing it (actions.js).
    name: 'remove_from_queue',
    description: 'Remove one song from the music bot\'s queue (not the song playing now: skip_song does ' +
      'that). Call get_music_queue first to see the numbered queue, then call this once for each song ' +
      'to remove, with its number and title as the queue listed them. Use it when someone asks to ' +
      'remove, take out, drop or delete songs from the queue: "remove number 3", "take the Nickelback ' +
      'songs out", "drop everything kenbeans added", "remove the duplicates", "get rid of the two longest ' +
      'ones". You choose which songs match what they asked for.',
    inputSchema: {
      type: 'object',
      properties: {
        position: { type: 'integer', minimum: 1, description: 'The song\'s number in the queue, as get_music_queue listed it' },
        title: { type: 'string', description: 'The song\'s title, as get_music_queue listed it' },
      },
      required: ['position', 'title'],
    },
    run: () => 'The music queue is not available right now, so nothing was removed. Say so.',
  },  {
    // An internet radio station (any provider smakbot knows: SomaFM's
    // channels, Jazz24, …), queued as a live stream with smakbot's !stream.
    name: 'stream_radio',
    description: 'Stream an internet radio station through the music bot (queued after the current song ' +
      'if music is playing, and it plays until skipped). Use it when someone asks to stream something or for ' +
      'a radio station or channel: "stream groove salad", "put on Jazz24", "put on Secret Agent", "put on ' +
      'internet radio". The station is named as list_streams lists it (e.g. "Groove Salad", "Jazz24", ' +
      '"Secret Agent", "Drone Zone"). For a mood or style ("jazz radio", "spy music radio", "chill radio") ' +
      'call list_streams first, with a genre if one fits, and pick the station that fits. With no station ' +
      'named, use "Groove Salad". Only when they say stream, radio or station, or name a station ("stream ' +
      'something chill", "put on chill radio"): a mood alone ("put on something chill") and songs, artists ' +
      'and albums are play_music. If the answer says there is no such station, pick a listed one that clearly ' +
      'fits, or ask which they want.',
    inputSchema: {
      type: 'object',
      properties: {
        station: { type: 'string', description: 'The station\'s name, as list_streams lists it, e.g. "Groove Salad" or "Jazz24"' },
      },
    },
    run: ({ station }) => `Asked the music bot to start ${stationAsked(station)}. ${STREAM_STARTING}`,
  },
];

// Read-only: which radio stations there are ("what streams are available?",
// "what jazz radio is there?"). tools-server.js replaces run() with one that
// asks smakbot (its /stations: every provider's stations alike).
const STREAMS_TOOL = {
  name: 'list_streams',
  description: 'Look up the internet radio stations the music bot can stream, from all its providers (such ' +
    'as SomaFM\'s channels and Jazz24), each with its genre and a description. Use it when someone asks what ' +
    'streams, radio stations or channels are available, or before stream_radio when they ask for a mood or ' +
    'style of radio rather than a station by name: then pass the genre ("jazz", "ambient", "lounge").',
  inputSchema: {
    type: 'object',
    properties: {
      genre: { type: 'string', description: 'Only stations whose genre, name or description mentions this, e.g. "jazz"' },
      count: { type: 'integer', description: 'How many stations (default 10, at most 60)', minimum: 1, maximum: 60 },
    },
  },
  run: () => 'The list of radio stations is not available right now.',
};

// Read-only: which radio channels are streamed most HERE ("what are our most
// streamed channels?"), from smakbot's own count; streams aren't song plays.
// tools-server.js replaces run() with one that asks smakbot.
const TOP_STREAMS_TOOL = {
  name: 'list_top_streams',
  description: "Look up THIS SERVER's most streamed radio stations: which stations people here " +
    'listened to most, how many times and for how long, and who asked for them most. Streams are counted ' +
    'apart from songs, so use this, not list_top_songs, for "our most streamed channels", "which radio do we ' +
    'play most", "what stream do we listen to most". For which stations there are, use list_streams.',
  inputSchema: {
    type: 'object',
    properties: {
      count: { type: 'integer', description: 'How many stations (default 5, at most 50)', minimum: 1, maximum: 50 },
    },
  },
  run: () => 'The most streamed channels are not available right now.',
};

// Read-only: which songs are played most, without playing anything ("is
// Tom Sawyer in our top ten?", "what do we listen to most?"). index.js
// replaces run() with one that asks smakbot (now-playing.js).
const TOP_TOOL = {
  name: 'list_top_songs',
  description: "Look up the most played songs in this server and their play counts, without playing " +
    'anything. Use it when someone asks which songs are played most here, what our favourites are, or ' +
    'whether a song is among them. Not for an artist\'s or band\'s popular songs ("Toto\'s top three ' +
    'songs") — answer those from what you know or search the web. With a user, it looks up the songs that one person requested most ' +
    'instead, whether or not they are here right now ("what are kenbeans\' top songs?", "what do I ' +
    'request most?").',
  inputSchema: {
    type: 'object',
    properties: {
      count: { type: 'integer', description: 'How many (default 10, at most 50)', minimum: 1, maximum: 50 },
      user: { type: 'string', description: "Only for one person's requests: their name as said, or the " +
        "asker's own name for \"my\" or \"I\". Leave it out for the whole server's most played." },
    },
  },
  run: () => 'The most played songs are not available right now.',
};

// What smakbot is playing and what's queued after it ("what's next?", "how
// many songs are left?", "when does the music end?", "when is my song?").
// tools-server.js replaces run() with one that asks smakbot's /queue.
const QUEUE_TOOL = {
  name: 'get_music_queue',
  description: 'Look up what the music bot is playing and what is queued after it, without changing ' +
    'anything: the current song and how much of it is left, how many songs are queued and how long ' +
    'they last in total, each one\'s length, who asked for it and when it starts, and how long until ' +
    'the music runs out. Use it when someone asks what\'s next, what\'s in the queue, how many songs ' +
    'are left, how long the music will keep going, or when their song comes on.',
  inputSchema: { type: 'object', properties: {} },
  run: () => 'The music queue is not available right now.',
};

// Who asks smakbot for the most songs ("who requests the most songs?", "top 4
// requesters"). index.js replaces run() with one that asks smakbot.
const REQUESTERS_TOOL = {
  name: 'list_top_requesters',
  description: 'Rank the people in this server by how many songs they have requested from the music ' +
    'bot, most first, with each person\'s count and their most requested song. Use it when someone ' +
    'asks who requests the most songs, who the top requesters are, or how someone ranks.',
  inputSchema: {
    type: 'object',
    properties: {
      count: { type: 'integer', description: 'How many people (default 5, at most 50)', minimum: 1, maximum: 50 },
    },
  },
  run: () => 'The song requesters are not available right now.',
};

// A picture from the web, posted in the text chat ("show me a capybara").
// index.js replaces run() with one that finds it (image-search.js); the
// answer's onTool handler posts it where the question came from.
const IMAGE_TOOL = {
  name: 'post_image',
  description: 'Find a picture on the web and post it in the text chat, where everyone can see it. ' +
    'Use it whenever someone asks you to show, send or post a picture, photo or image of something, ' +
    'or asks what something looks like. You cannot see the picture, so do not describe it in detail.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'What to search for, in a few words ("baby capybara", "Eiffel Tower at night")' },
    },
    required: ['query'],
  },
  run: () => 'Pictures are not available right now.',
};

const LEAVE_TOOL = {
  name: 'leave_channel',
  description: 'Actually leave the voice channel. Saying goodbye does not make you leave: you must ' +
    'call this whenever someone tells you to leave, go, head out, log off or go away, or says they are ' +
    'done with you for now ("that will be all", "catch you later"). Then say a short goodbye. Not for ' +
    'questions about leaving something else.',
  inputSchema: { type: 'object', properties: {} },
  run: () => 'You will leave the voice channel right after your reply has been spoken.',
};

// From text chat: say something out loud in the voice channel ("say hello in
// Chinese in the voice channel"). index.js replaces run() with one that knows
// whether Luna is in a voice channel, and speaks the line.
const SAY_TOOL = {
  name: 'say_in_voice',
  description: 'Say something out loud in the voice channel you are in, in your voice. Use it when ' +
    'someone typing asks you to say something in the voice channel. Pass exactly the words to speak, ' +
    'in the language asked for (e.g. "你好!" for hello in Chinese), at most a few sentences. Then ' +
    'confirm in your text reply what you said.',
  inputSchema: {
    type: 'object',
    properties: { text: { type: 'string', description: 'Exactly what to say out loud' } },
    required: ['text'],
  },
  run: () => 'Said in the voice channel.',
};

const LLM_TOOLS = [...MUSIC_TOOLS, QUEUE_TOOL, STREAMS_TOOL, TOP_STREAMS_TOOL, TOP_TOOL, REQUESTERS_TOOL, IMAGE_TOOL, LEAVE_TOOL, SAY_TOOL];
const LLM_TOOL_NAMES = new Set(LLM_TOOLS.map(t => t.name));
// Which are offered where: leaving makes sense only by voice, saying
// something in voice only from text.
const VOICE_TOOL_NAMES = new Set([...MUSIC_TOOLS.map(t => t.name), QUEUE_TOOL.name, STREAMS_TOOL.name, TOP_STREAMS_TOOL.name, TOP_TOOL.name, REQUESTERS_TOOL.name, IMAGE_TOOL.name, LEAVE_TOOL.name]);
const TEXT_TOOL_NAMES = new Set([...MUSIC_TOOLS.map(t => t.name), QUEUE_TOOL.name, STREAMS_TOOL.name, TOP_STREAMS_TOOL.name, TOP_TOOL.name, REQUESTERS_TOOL.name, IMAGE_TOOL.name, SAY_TOOL.name]);
const MUSIC_TOOL_NAMES = new Set(MUSIC_TOOLS.map(t => t.name));

// The station the model asked stream_radio for: "the Groove Salad station" →
// "Groove Salad"; nothing left → the default, Groove Salad. smakbot matches
// the name itself (/stations?name=), so only quoting and filler go.
const DEFAULT_STATION = 'Groove Salad';
function stationAsked(said) {
  const name = String(said || '')
    .replace(/["“”`]/g, '')
    .replace(/\b(?:the|internet)\b/gi, ' ')
    .replace(/[\s,.!?]+/g, ' ').trim();
  return name || DEFAULT_STATION;
}

// The smakbot command for a tool call: { text, summon }, or null.
function smakbotCommandFor(tool, args = {}) {
  if (tool === 'play_music') {
    const query = String(args.query || '').trim();
    return query ? { text: `!play ${query}`, summon: true } : null;
  }
  if (tool === 'play_top_songs') {
    const n = Math.min(50, Math.max(1, Math.round(Number(args.count)) || 10));
    return { text: `!playtop ${n}`, summon: true };
  }
  // The station's URL from smakbot is filled in by actions.js (streamRadio) before it's sent.
  if (tool === 'stream_radio') return { text: '!stream', summon: true, station: stationAsked(args.station) };
  if (tool === 'skip_song') return { text: '!skip', summon: false };
  if (tool === 'stop_music') return { text: '!stop', summon: false };
  if (tool === 'pause_music') return { text: '!pause', summon: false };
  if (tool === 'resume_music') return { text: '!resume', summon: false };
  return null;
}

// ─── Saying it without doing it ───────────────────────────────────────────────
//
// The model sometimes says music is queued without calling a music tool
// ("Let's get Hit the Road Jack … queued up for you", nothing queued — three
// times one evening in November 2026). claimsMusic() spots such a claim in a
// finished answer that made no music call; Luna then sends MUSIC_FOLLOWUP in
// the same conversation, so the model can make the calls it meant to (or say
// "no"). Loose on purpose: a false alarm costs one quick, silent request, and
// the model decides.
const MUSIC_CLAIMS = [
  /\b(queued|queueing|queuing|cued|lined up)\b/i,
  /\bqueue (it|them|those|these|that|this|up)\b/i,
  /\b(spinning|coming right up|now playing)\b/i,
  /\b(i'?ll|i will|i'?m|i am|let'?s|gonna|going to|getting)\b(?![^.!?]*\blet me know\b)[^.!?]{0,50}\b(play|queue|cue|spin|put (it|them|those|that|some\w*) on|put on|line up|add)/i,
];
function claimsMusic(text) {
  return MUSIC_CLAIMS.some(re => re.test(String(text || '')));
}
const MUSIC_FOLLOWUP = '(A note from the system, not from the person: your reply above said music was queued ' +
  'or playing, but you called no music tool, so nothing was queued and nothing will play. If the person asked ' +
  'for music to be played or queued, call play_music now, once for each song you named, and write nothing ' +
  'else. Only if they did not ask for any music, reply with just: no.)';

module.exports = { STREAM_STARTING, LLM_TOOLS, LLM_TOOL_NAMES, VOICE_TOOL_NAMES, TEXT_TOOL_NAMES, MUSIC_TOOL_NAMES, smakbotCommandFor, stationAsked, DEFAULT_STATION,
                   claimsMusic, MUSIC_FOLLOWUP };
