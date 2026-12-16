// ─── Commands ─────────────────────────────────────────────────────────────────
//
// What a question is, before any LLM sees it — the same for voice and text:
//
//   route(question, { voice }) →
//     { type: 'music', command }   play/stream/skip/stop, straight to smakbot
//     { type: 'leave' }            "leave", "bye" (by voice only)
//     { type: 'say' }              "say … in the voice channel" (typed only)
//     { type: 'now-playing' }      "what song is this?" (answered from smakbot)
//     { type: 'top-songs', count } "what are our top songs?" (read from smakbot, not played)
//     { type: 'ask' }              everything else: the LLM answers
//                                  (including "play X's top 3 hits", see SONG_PICKING_RE)
//
// A smakbot command, whether from a fixed command here or from the LLM's
// music tools (llm-tools.js), is { text, summon, ack }: the message to post,
// whether smakbot is summoned first, and what Luna says about it (or null).

const { stripWakeWord } = require('./voice-input');
const { smakbotCommandFor, somafmChannel } = require('./llm-tools');

// ─── Smakbot commands ─────────────────────────────────────────────────────────
//
// Spoken form → text command posted in the channel. Tried top-down, so
// argument-taking patterns must precede bare verbs.
//
// Every pattern is anchored at both ends against the wake-stripped transcript.
// The start anchor stops "I'll stop by later" being a command; the end anchor
// stops "skip the intro of that song you played" from silently becoming !skip
// instead of reaching the LLM.
//
// The trailing [\s,.!?]* is load-bearing: Whisper punctuates single-word
// utterances, so a spoken "skip" arrives as "Skip." and matches nothing
// without it.
// "the top 10", "ten": how many of the most played songs.
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const NUMBER = `\\d+|${NUMBER_WORDS.join('|')}`;
const TOP_DEFAULT = 10;
const TOP_MAX     = 50;
// A count as said (digits or a word), within 1..TOP_MAX; TOP_DEFAULT if none.
function topCount(said) {
  if (!said) return TOP_DEFAULT;
  const n = /^\d+$/.test(said) ? Number(said) : NUMBER_WORDS.indexOf(said.toLowerCase());
  return Math.min(TOP_MAX, Math.max(1, n || TOP_DEFAULT));
}

const SMAKBOT_COMMANDS = [
  {
    // smakbot's most played songs, from its cache (!playtop): "play the top
    // 10", "play the top songs", "play our top three hits", "play our top jams", "play our most played", "play the 20 most
    // played songs", "play my favorites". Before 'play', which would search
    // for the words instead. Anchored at the end, so "play top of the world"
    // is still a song.
    name:    'playtop',
    pattern: new RegExp(
      `^play\\s+(?:(?:the|our|my)\\s+)?(?:(?:top|most[\\s-]played)(?:\\s+(${NUMBER}))?|(${NUMBER})\\s+most[\\s-]played|(?<=(?:our|my)\\s+)favou?rites?)` +
      `(?:\\s+(?:songs?|tracks?|hits?|jams?))?[\\s,.!?]*$`, 'i'),
    build:   n => `!playtop ${topCount(n)}`,
    ack:     n => `Okay, playing the top ${topCount(n)}.`,
    queued:  n => `Adding the top ${topCount(n)} to the queue.`,
    summon:  true,
  },
  {
    // SomaFM radio through smakbot's !somafm ("some fm" is how Whisper wrote it,
    // and "stream, groove salad" its comma, both seen live): "stream groove salad", "stream
    // secret agent on SomaFM", "play groove salad on SomaFM", "play some
    // SomaFM", a bare "stream" (Groove Salad). Typed, "stream <URL>" is
    // smakbot's own !stream. Before 'play', so a SomaFM "play" isn't a search.
    name:    'stream',
    pattern: /^(?:stream(?![\s,]+of\b)(?:[\s,.:;!-]+(?:some|me|us))?(?:[\s,.:;!-]+(.+?))?|(?:play|put\s+on)\s+(?:some\s+)?(.*?\b(?:soma|some|summa)\s?fm\b.*?))[\s,.!?]*$/i,
    build:   arg => /^https?:\/\/\S+$/i.test(arg || '') ? `!stream ${arg}` : `!somafm ${somafmChannel(arg)}`,
    ack:     arg => `Okay, streaming ${streamName(arg)}.`,
    queued:  arg => `Adding ${streamName(arg)} to the queue.`,
    summon:  true,
  },
  {
    name:        'play',
    pattern:     /^play(?:\s+(?:the\s+)?(?:song|music|track))?[,.]?\s+(.+)$/i,
    requiresArg: true,
    build:       arg => `!play ${arg}`,
    ack:         arg => `Okay, playing ${arg}.`,
    // When something is already playing, smakbot queues it after that.
    queued:      arg => `Adding ${arg} to the queue.`,
    // Only play summons. !skip and !stop with no music bot in the channel are
    // no-ops, and dragging smakbot in to receive them would be surprising.
    summon:      true,
  },
  {
    name:    'skip',
    pattern: /^skip(?:\s+(?:this|that|the|it))?(?:\s+(?:song|track|one))?[\s,.!?]*$/i,
    build:   () => '!skip',
    ack:     () => 'Skipping.',
  },
  {
    name:    'stop',
    pattern: /^stop(?:\s+(?:the|this|that))?(?:\s+(?:song|music|track|playing))?[\s,.!?]*$/i,
    build:   () => '!stop',
    // Set to () => null if you'd rather "stop" produce silence — some people
    // say "hey Luna, stop" meaning "stop talking", and answering them with
    // speech reads as ignoring them.
    ack:     () => 'Okay, stopping.',
  },
  {
    // "pause", "pause the music"; smakbot keeps its place.
    name:    'pause',
    pattern: /^pause(?:\s+(?:the|this|that|it))?(?:\s+(?:song|music|track))?(?:\s+(?:for\s+)?a\s+(?:sec(?:ond)?|minute|moment))?[\s,.!?]*$/i,
    build:   () => '!pause',
    ack:     () => 'Pausing.',
  },
  {
    // "resume", "unpause", "keep playing", "resume the music".
    name:    'resume',
    pattern: /^(?:resume|un-?pause|keep playing)(?:\s+(?:the|this|that|it))?(?:\s+(?:song|music|track))?[\s,.!?]*$/i,
    build:   () => '!resume',
    ack:     () => 'Resuming.',
  },
];

// What Luna calls a stream: "SomaFM Groove Salad", "SomaFM Secret Agent", "that stream" (a URL).
function streamName(arg) {
  if (/^https?:\/\//i.test(arg || '')) return 'that';
  return `SomaFM ${somafmChannel(arg).replace(/\b\w/g, c => c.toUpperCase())}`;
}

// Polite wrapping around a command: "can you play …", "Luna, could you please
// skip this song", "stop the music for me please". Stripped before the
// patterns are tried, so these are fixed commands too, instead of reaching the
// LLM (where Qwen has answered "can you play …" with "Playing it now!" and no
// tool call). Only wrapping that can't change the meaning: "do you play
// guitar" and "let's play a game" are left alone.
const POLITE_PREFIX_RE = /^(?:(?:luna|ok(?:ay)?|alright|hey|so|um+|uh+)[\s,]+|(?:can|could|would|will) you(?:\s+please)?[\s,]+|please[\s,]+|go ahead and\s+|i(?:'d| would) like you to\s+|i want you to\s+)+/i;
// Song titles end in "now" or "thank you" too ("Right Now"), so those need a
// comma before them to count as politeness.
const POLITE_SUFFIX_RE = /(?:[\s,]+(?:please|for (?:me|us))|,\s*(?:now|thanks|thank you))+([\s,.!?]*)$/i;

function stripPoliteness(text) {
  return String(text).trim().replace(POLITE_PREFIX_RE, '').replace(POLITE_SUFFIX_RE, '$1').trim();
}

// The question as a command is matched: no wake phrase (normally already
// stripped upstream; a no-op safety net for the path where openWakeWord gated
// on audio and Whisper still transcribed the phrase), no polite wrapping.
const bare = question => stripPoliteness(stripWakeWord(question));

// Returns { build, ack, summon, arg } or null.
// picking: let "play X's top 3 hits" through as a plain search anyway.
function extractSmakbotCommand(question, { picking = false } = {}) {
  const after = bare(question);

  for (const cmd of SMAKBOT_COMMANDS) {
    const match = after.match(cmd.pattern);
    if (!match) continue;

    const said = match[1] ?? match[2];
    const arg = said
      ? said
          .trim()
          .replace(/[,.!?]+$/, '')
          .replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, '')  // strip surrounding quote characters, incl. curly quotes
          // and double quotes inside: 'the song "Maneater" by Hollow Notes' was
          // searched as 'Maneater" by Hollow Notes' (apostrophes stay: "We're")
          .replace(/["“”`]/g, '')
          .replace(/[,.!?]+$/, '')                   // 'play "Stairway to Heaven."': the period was inside the quotes
          .trim()
      : null;

    // A bare "play" with nothing after it is a conversational fragment, not a
    // command — fall through and let the LLM have it.
    if (cmd.requiresArg && !arg) continue;
    // "play Depeche Mode's top 3 hits": for the LLM, not a search (see SONG_PICKING_RE).
    if (cmd.name === 'play' && !picking && SONG_PICKING_RE.test(arg)) continue;

    return { ...cmd, arg };
  }
  return null;
}

// ─── "Play" requests that need picking ────────────────────────────────────────
//
// "play Depeche Mode's top 3 hits", "play some Queen songs", "play songs like
// Radiohead": not one thing to search for, so not the "play" shortcut
// (smakbot would search YouTube for those exact words). These go to the LLM,
// which picks the songs and calls play_music once for each.
//
// What marks a request rather than a title: a number, a quantity or a
// superlative in front of a plural music word ("3 hits", "some songs",
// "biggest hits"), or "songs by/like". Titles mostly use the word bare —
// "Songs for the Deaf", "Songs in the Key of Life", "Three Little Birds",
// "Best of You", "Top of the World", "Silly Love Songs" all stay shortcuts.
// When it's wrong the cost is usually small: a title sent to the LLM still
// gets played ("Queen's Greatest Hits" → the LLM plays the album or the
// hits), just about a second later. Every play is logged as [play-route]
// either way, to see how this does with real requests.
const MUSIC_WORDS = '(?:songs|hits|tracks|tunes|jams|bangers|singles)';
const PICK_LEAD = `(?:${NUMBER}|a\\s+few|a\\s+couple(?:\\s+of)?|some|several|more|top|best|greatest|biggest|most\\s+(?:popular|famous)|popular|famous)`;
const SONG_PICKING_RE = new RegExp(
  // "top 3 hits", "some Depeche Mode songs", "Madonna's biggest hits" (up to 4 words between)
  `\\b${PICK_LEAD}(?:\\s+[\\w'’.&-]+){0,4}?\\s+${MUSIC_WORDS}\\b` +
  // "Depeche Mode's top 3", "the best 5"
  `|\\b(?:top|best)\\s+(?:${NUMBER})\\b` +
  // "songs by Toto", "some music like Radiohead", "something like this" — at
  // the start or after a determiner, so "Love Songs by Kaskade" stays a title
  `|(?:^|\\b(?:some|any|more|other|good|the)\\s+)(?:${MUSIC_WORDS}|music|stuff)\\s+(?:by|like)\\b|^anything\\s+by\\b|\\bsomething\\s+like\\b` +
  // one song, picked: "John Fogerty's number one hit", "Toto's biggest hit",
  // "their most famous song" ("Best Song Ever" stays a title: no bare "best")
  `|(?:#\\s?1|\\b(?:number\\s+(?:one|1)|no\\.?\\s?1|biggest|greatest|most\\s+(?:popular|famous|played)|best[\\s-]known|best[\\s-]selling))\\s+(?:hit|song|track|single)\\b` +
  // "a song by Toto", "another track like this"
  `|\\b(?:a|any|another|one)\\s+(?:[\\w'’-]+\\s+){0,2}?(?:song|track|tune)\\s+(?:by|like)\\b`, 'i');

// The bit that needs picking, if this is a "play …" that does; else null.
// "play the top 10" is smakbot's own !playtop, not this.
function songPickingMatch(question) {
  const after = bare(question);
  if (SMAKBOT_COMMANDS.find(c => c.name === 'playtop').pattern.test(after)) return null;
  const m = after.match(SMAKBOT_COMMANDS.find(c => c.name === 'play').pattern);
  return m ? (m[1].match(SONG_PICKING_RE)?.[0] ?? null) : null;
}

// ─── Leaving ──────────────────────────────────────────────────────────────────

// Anchored at both ends, like the smakbot patterns: "leave" and "bye" are
// commands, "leave the light on" and "bye bye birdie lyrics" are questions.
const LEAVE_RE = /^(?:please\s+|ok(?:ay)?[\s,]+|alright[\s,]+)?(?:leave|go away|get out|disconnect|log off|head out|you can (?:go|leave)|bye(?: bye)?|goodbye)(?:\s+(?:the\s+)?(?:voice\s+)?(?:channel|call|now|please|for now))*[\s,.!?]*$/i;
const LEAVE_PHRASES = ['Okay, bye everyone!', "Alright, I'm heading out. Bye!", 'Okay, see you later!'];

// ─── Saying something in the voice channel (typed) ────────────────────────────
//
// "say hello in Chinese in the voice channel", "tell everyone in vc dinner is
// ready", "announce in voice that …". Handled without relying on the model to
// call a tool (some models answer "I said it!" without calling it).
const SAY_RE = /\b(?:say|tell|announce|speak|shout|whisper|read)\b[\s\S]*?\b(?:in|on|over|to|into)\s+(?:the\s+)?(?:voice(?:\s+(?:channel|chat|call))?|vc|audio(?:\s+channel)?|call)\b/i;
const isSayRequest = question => SAY_RE.test(String(question || ''));

// ─── What's playing ───────────────────────────────────────────────────────────
//
// "What song is this?", "what's playing?", "what are we listening to?",
// "what's the name of this song?" — the whole question, so "what song is
// this about?" or "who sings this?" still reach the LLM (which is told what
// is playing, see now-playing.js).
const NOW_PLAYING_RE = /^(?:what|which)(?:'s|\s+is)?\s+(?:(?:the\s+)?(?:song|track|music|tune)(?:\s+is)?(?:\s+(?:this|that|playing|on))?|this\s+(?:song|track|tune)(?:\s+called)?|playing|that\s+(?:song|track|tune)|the\s+name\s+of\s+(?:this|that|the)\s+(?:song|track|tune)|are\s+we\s+listening\s+to|(?:song|track)\s+are\s+we\s+listening\s+to)(?:\s+(?:right\s+)?now)?[\s,.!?]*$/i;
const isNowPlayingQuestion = question => NOW_PLAYING_RE.test(bare(question));

// ─── The most played songs, read out ──────────────────────────────────────────
//
// "What are our top songs?", "what are the top 5 hits?", "which are our most
// played tracks?", "list our top ten", "tell me the 3 most played songs",
// "what's our top song?" (just the one). "What are MY top songs?" is the
// asker's own most requested songs instead (mine):
// smakbot's most played list, said or typed but not played ("play the top 5"
// is the music command above). The whole question, like NOW_PLAYING_RE, so
// "what's the top song by Queen?" still reaches the LLM. How many: as said;
// else one for "song" said singular ("what's our top song?"), or TOP_LISTED.
const TOP_LISTED = 5;
const TOP_SONGS_RE = new RegExp(
  `^(?:(?:what|which)(?:'s|\\s+is|\\s+are|\\s+were)?|list|name|tell\\s+me|read(?:\\s+(?:me|out))?|give\\s+me)\\s+` +
  `(?:the\\s+|our\\s+|(my)\\s+)?(?:(?:top|most[\\s-]played)(?:\\s+(${NUMBER}))?|(${NUMBER})\\s+most[\\s-]played)` +
  `(?:\\s+(?:(songs|tracks|hits|jams)|song|track|hit|jam))?(?:\\s+(?:so\\s+far|lately|right\\s+now|on\\s+here))?[\\s,.!?]*$`, 'i');
function topSongsQuestion(question) {
  const m = TOP_SONGS_RE.exec(bare(question));
  if (!m) return null;
  const said = m[2] || m[3];
  const plural = m[4] || !/\b(?:song|track|hit|jam)\b/i.test(m[0]);
  return { count: said ? topCount(said) : plural ? TOP_LISTED : 1, mine: !!m[1] };
}

// ─── Routing ──────────────────────────────────────────────────────────────────

// tools: whether the LLM has the music tools (LLM_TOOLS). Without them it
// couldn't play anything, so "play X's top 3 hits" stays a plain search.
// log: where the [play-route] lines go (the caller's console).
// streamChannel(name): the SomaFM channel meant ({ title }), null if there is
// none by that name, undefined if that can't be told yet (somafm.js lookup).
// "stream groove salat" is no channel, so with the tools it goes to the LLM,
// which picks one or asks which they meant; without them, smakbot says so.
function route(question, { voice, tools = true, log = console.log, streamChannel = () => undefined }) {
  const picking = songPickingMatch(question);
  if (picking && tools) {
    log(`[play-route] LLM picks: "${bare(question)}" (matched "${picking}")`);
    return { type: 'ask' };
  }
  let cmd = picking ? extractSmakbotCommand(question, { picking: true }) : extractSmakbotCommand(question);
  if (cmd?.name === 'stream' && !/^https?:\/\//i.test(cmd.arg || '')) {
    const channel = streamChannel(somafmChannel(cmd.arg));
    if (channel === null && tools) {
      log(`[stream-route] no SomaFM channel "${somafmChannel(cmd.arg)}" → LLM`);
      return { type: 'ask' };
    }
    if (channel) cmd = { ...cmd, arg: channel.title };
  }
  if (cmd?.name === 'play') log(`[play-route] shortcut: "${cmd.arg}"${picking ? ` (would have been the LLM, matched "${picking}", but LLM_TOOLS is off)` : ''}`);
  // fixedAck: the ack doesn't name what was asked for ("Skipping."), so it's
  // worth keeping rendered; "Okay, playing <song>." isn't.
  // queuedAck: what she says instead when music is already playing
  // (musicAck), for the commands that add to smakbot's queue.
  if (cmd) return { type: 'music', command: { text: cmd.build(cmd.arg), summon: !!cmd.summon, ack: cmd.ack(cmd.arg),
                                              queuedAck: cmd.queued ? cmd.queued(cmd.arg) : null, fixedAck: cmd.ack.length === 0 } };
  if (voice && LEAVE_RE.test(bare(question))) return { type: 'leave' };
  if (!voice && isSayRequest(question)) return { type: 'say' };
  if (isNowPlayingQuestion(question)) return { type: 'now-playing' };
  const top = topSongsQuestion(question);
  // "my top songs": the asker's own most requested, not the server's.
  if (top) return top.mine ? { type: 'top-songs', count: top.count, mine: true } : { type: 'top-songs', count: top.count };
  return { type: 'ask' };
}

// What Luna says about a music command: "Adding … to the queue" instead of
// "Okay, playing …" when smakbot is already playing (or paused on) something,
// going by its now-playing answer `np` from just before the command.
function musicAck(command, np) {
  return command.queuedAck && np?.playing ? command.queuedAck : command.ack;
}

// The smakbot command for one of the LLM's music tool calls, in the same
// shape (ack: null — the model says its own words about it).
function toolCommand(tool, args) {
  const c = smakbotCommandFor(tool, args);
  return c ? { ...c, ack: null } : null;
}

// ─── Sending to smakbot ───────────────────────────────────────────────────────
//
// Posts a command in the text channel, summoning smakbot first when the
// command asks for it and smakbot isn't in the voice channel. A song queued
// for someone (requesterId: their Discord user id) ends in "--for=<@id>", so
// smakbot credits it to them rather than to Luna ("added by", now playing).
// It is a mention, which Discord shows as "@name", sent without pinging them.
async function sendSmakbotCommand(channel, command, { musicBotPresent = false, console, requesterId = null }) {
  const forSomeone = /^!(?:play\w*|somafm|stream)\b/.test(command.text) && /^\d{5,25}$/.test(String(requesterId || ''));
  command = forSomeone ? { ...command, text: `${command.text} --for=<@${requesterId}>` } : command;
  console.log(`Smakbot command: ${command.text}`);
  if (!musicBotPresent && command.summon) {
    console.log('smakbot not in channel — summoning first');
    await channel.send('!summon').catch(err =>
      console.error('Failed to send summon command:', err.message)
    );
  }
  const message = forSomeone ? { content: command.text, allowedMentions: { parse: [] } } : command.text;
  // The posted message, so smakbot's reply to it can be read (smakbot-replies.js); null if it failed.
  return channel.send(message).catch(err => {
    console.error(`Failed to send ${command.text}:`, err.message);
    return null;
  });
}

module.exports = {
  route, musicAck, toolCommand, songPickingMatch, sendSmakbotCommand, extractSmakbotCommand, stripPoliteness, isSayRequest,
  LEAVE_RE, LEAVE_PHRASES,
};
