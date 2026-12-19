// ─── Announcements ────────────────────────────────────────────────────────────
//
// What Luna says on her own in the voice channel: her intro when she joins,
// a greeting when someone joins (their custom one from greetings.js, if they
// have one) and a farewell when someone leaves. Bots (smakbot) and
// IGNORED_USER_IDS get a short line instead: "smakbot has joined." / "… has left."
//
// createAnnouncer(deps) → announcer.
//   session, playback   voice-session.js, voice-playback.js
//   fetchTTS, fetchTTSInVoice, checkVoice   tts.js (custom greetings use their own voices)
//   isIgnored(id)       IGNORED_USER_IDS
//   wakeLabel           the wake phrase as said in the intro ("hey Luna")

const fs = require('fs');
const path = require('path');
const { fillPhrase, speakableName } = require('./phrases');
const { loadCustomGreetings } = require('./greetings');

// "smakus", "smakus and joel", "smakus, joel, and kenbeans".
const NAME_LIST = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });

// More people than this and a list of names gets long: "everyone" instead.
const INTRO_MAX_NAMES = 6;

const INTRO_QUEUE_ID = 'luna:intro';

function createAnnouncer({ config, console, session, playback, fetchTTS, fetchTTSInVoice, checkVoice, isIgnored, wakeLabel }) {
  // ─── Settings ───────────────────────────────────────────────────────────────
  //
  // When someone joins the voice channel Luna is in, she announces them by
  // name and says hello. The cooldown is per user, so a flaky connection that
  // drops and rejoins every few seconds is greeted once, not on every
  // reconnect. A joining client takes a moment to connect its audio, and
  // someone who joins and immediately leaves (or passes through on the way to
  // another channel) should not be greeted at all: the greeting is spoken only
  // if they are still in the channel after GREET_DELAY_MS.
  //
  // Leave announcements: the same idea in reverse. The delay is longer than
  // the join one because a dropped connection typically takes a few seconds to
  // come back, and someone who is back by then did not really leave.
  //
  // Custom wording for both: phrases separated by "|", with {name} where the
  // person's name goes, e.g.
  //   FAREWELL_PHRASES={name} just left. Bye, {name}!|And {name} is gone.
  // One is picked at random each time. Unset or empty keeps the built-in lines.
  //
  // INTRO_PHRASES works the same, with {wake} for the wake phrase and {names}
  // for the people in the channel ("smakus, joel, and kenbeans") instead of
  // {name}. Phrases with {names} greet everyone by name; the others are for an
  // empty channel or a crowd.
  const GREETINGS = config.GREET_PHRASES.length ? config.GREET_PHRASES : [
    '{name} just joined. Hey {name}!',
    "Look who's here, it's {name}. Hi there!",
    '{name} has joined the channel. Hello, {name}!',
    'Heads up, {name} is here. Welcome in, {name}!',
  ];
  const FAREWELLS = config.FAREWELL_PHRASES.length ? config.FAREWELL_PHRASES : [
    '{name} just left. See you later, {name}!',
    '{name} has left the channel.',
    '{name} headed out. Bye, {name}!',
    'And {name} is gone. Catch you next time!',
  ];
  // Bots and ignored users: a short line each way (BOT_JOIN_PHRASES,
  // BOT_LEAVE_PHRASES), under the same switches, delays and cooldowns.
  const BOT_JOINS  = config.BOT_JOIN_PHRASES.length ? config.BOT_JOIN_PHRASES : ['{name} has joined.'];
  const BOT_LEAVES = config.BOT_LEAVE_PHRASES.length ? config.BOT_LEAVE_PHRASES : ['{name} has left.'];
  const INTROS = config.INTRO_PHRASES.length ? config.INTRO_PHRASES : [
    "Hey {names}! Luna here. Just say {wake} whenever you need me.",
    "Hi {names}! It's Luna. Say {wake} if you want anything.",
    "Hello {names}, Luna has arrived! Say {wake} to get my attention.",
    "Hi everyone, Luna here! Just say {wake} whenever you need me.",
    "Hey all, it's Luna. Say {wake} if you want anything.",
    "Luna has arrived! Say {wake} to get my attention.",
  ];

  // The ElevenLabs model join greetings render with (greetings.json can set one
  // per person or line); null = ELEVENLABS_MODEL, like everything else.
  const greetingModel = config.GREETING_ELEVENLABS_MODEL || null;
  const lastGreetedAt  = new Map(); // userId -> ms timestamp of their last greeting
  const lastFarewellAt = new Map(); // userId -> ms timestamp of their last farewell

  // Per-person greetings (greetings.js): their own phrases, in their own
  // voice if they have one (an ElevenLabs voice ID, or "chatterbox:<name>" for
  // a Chatterbox clone) — or a voice of the phrase's own. Same cooldown and switches as the normal greeting; on
  // any problem with the custom voice, the normal greeting plays.
  // GREET_ON_JOIN=regular: everyone gets the regular greeting; the file stays.
  // The file is re-read whenever it changes (its modification time or size
  // differs from the last read), checked each time a greeting is about to be
  // said: an edited line or voice ID takes effect at once, no restart, and is
  // rendered afresh (tts-cache.js slots replace its old audio).
  const GREETINGS_PATH = path.resolve(__dirname, config.GREETINGS_FILE);
  let customGreetings = new Map(), greetingsStamp = null;
  function readGreetings() {
    if (config.GREET_ON_JOIN !== 'custom') return customGreetings;
    const st = (() => { try { return fs.statSync(GREETINGS_PATH); } catch { return null; } })();
    const stamp = st ? `${st.mtimeMs}:${st.size}` : 'missing';
    if (stamp === greetingsStamp) return customGreetings;
    const first = greetingsStamp === null;
    greetingsStamp = stamp;
    customGreetings = loadCustomGreetings(GREETINGS_PATH, { warn: message => console.warn(message) });
    if (!first) { console.log(`[greet] ${config.GREETINGS_FILE} changed — re-read it`); describeCustomGreetings(); }
    return customGreetings;
  }

  // At startup (and after the file changes): who has one, and whether their
  // voices exist (no credits used).
  function describeCustomGreetings() {
    const all = readGreetings();
    if (!all.size) return;
    console.log(`[greet] custom greetings for ${[...all].map(([id, g]) => g.name || id).join(', ')}`);
    for (const [id, g] of all) {
      for (const p of g.phrases.filter(p => p.audio)) {
        if (!fs.existsSync(path.resolve(__dirname, p.audio))) console.warn(`[greet] ${g.name || id}: recording ${p.audio} not found — the line will be said instead`);
      }
      for (const voice of new Set(g.phrases.map(p => p.voice).filter(Boolean))) {
        checkVoice(voice).then(({ name, reason }) => {
          if (!name) console.warn(`[greet] ${g.name || id}: voice ${voice} unavailable (${reason}) — they'll get the normal greeting when it's picked`);
        });
      }
    }
  }

  // ─── Saying it ──────────────────────────────────────────────────────────────

  // Queued under the member's own id: if they say the wake word before the
  // announcement plays, their query supersedes it (barge-in), and an
  // announcement never cuts off an answer someone else is already hearing.
  // Skipped if Luna has left (or rejoined) in the meantime.
  function announce(member, connection, text, render) {
    playback.say(text, { connection, userId: member.id, wanted: () => session.connection === connection, render });
  }

  // ─── Intro ──────────────────────────────────────────────────────────────────

  // The speakable names of the people in the channel (not bots, not ignored
  // users), or [] when there are none or too many to list.
  function introNames(channel) {
    const names = [...(channel?.members?.values() ?? [])]
      .filter(m => !m.user.bot && !isIgnored(m.id))
      .map(m => speakableName(m.displayName))
      .filter(Boolean);
    return names.length <= INTRO_MAX_NAMES ? names : [];
  }

  // Spoken once when Luna joins, so the channel knows she is listening. Queued
  // under its own id, so nobody's query can be superseded by it or supersede it
  // by accident; whoever speaks first after it is simply answered next.
  function introduce(connection) {
    if (!config.ANNOUNCE_SELF) return;
    const names = introNames(session.channel);
    const fitting = INTROS.filter(p => p.includes('{names}') === names.length > 0);
    const text = fillPhrase(fitting.length ? fitting : INTROS, { wake: wakeLabel, names: NAME_LIST.format(names) || 'everyone' });
    console.log(`[intro] "${text}"`);
    playback.say(text, { connection, userId: INTRO_QUEUE_ID, wanted: () => session.connection === connection });
  }

  // ─── Greetings ──────────────────────────────────────────────────────────────

  // A bot or an ignored user: not greeted or bid farewell like a person.
  const isBotLike = member => member.user.bot || isIgnored(member.id);

  // The short line for a bot or ignored user arriving or leaving.
  function botLine(member, phrases, fallback) {
    const name = speakableName(member.displayName);
    return name ? fillPhrase(phrases, { name }) : fallback;
  }

  function greet(member, connection) {
    const now = Date.now();
    if (now - (lastGreetedAt.get(member.id) || 0) < config.GREET_COOLDOWN_MS) return;
    lastGreetedAt.set(member.id, now);
    sayGreeting(member, connection, 'joined');
  }

  // Their greeting, said now: one of their custom lines (number: that one,
  // 0-based; else one at random) in its voice, with its ElevenLabs settings
  // and seed, else the normal greeting. reroll: a fresh take with a random
  // seed instead of the line's own — kept in the cache under that seed, not
  // its slot, so pinning the seed in the file then plays this very take.
  // → { text, number, count, seed } (number/count 1-based, for their custom lines; 0 for none)
  function sayGreeting(member, connection, why, number = null, { reroll = false } = {}) {
    if (isBotLike(member)) {
      const text = botLine(member, BOT_JOINS, 'A bot has joined.');
      console.log(`[greet] ${member.user.tag} (bot) ${why} — "${text}"`);
      announce(member, connection, text);
      return { text, number: 0, count: 0 };
    }

    const name = speakableName(member.displayName);
    const text = name
      ? fillPhrase(GREETINGS, { name })
      : 'Someone just joined. Hey there, welcome in!';
    const custom = readGreetings().get(member.id);
    if (custom) {
      // One of their lines, in that line's voice (its own, else theirs).
      const index = number ?? Math.floor(Math.random() * custom.phrases.length);
      const pick = custom.phrases[index];
      const own = fillPhrase([pick.text], { name: name || 'friend', user: name || 'friend' });
      const seed = reroll ? Math.floor(Math.random() * 4294967296) : pick.seed;
      const result = { text: own, number: index + 1, count: custom.phrases.length, seed };
      const tuned = [(pick.model || greetingModel) && `model ${pick.model || greetingModel}`, pick.settings && `settings ${JSON.stringify(pick.settings)}`,
        seed != null && `${reroll ? 'new ' : ''}seed ${seed}`].filter(Boolean).join(', ');
      console.log(`[greet] ${member.user.tag} ${why} — custom greeting ${index + 1}/${custom.phrases.length}` +
        (pick.audio && !reroll ? ` from recording ${pick.audio}` : `${pick.voice ? ` in voice ${pick.voice}` : ''}${tuned ? ` (${tuned})` : ''}`) + `: "${own}"`);
      // Cached under a slot per person and line: an edited line, or a new
      // voice ID, settings or seed for it, is rendered afresh and replaces the
      // old audio. A re-roll is cached under its seed only (see above).
      const opts = { cache: true, slot: reroll ? null : `greeting:${member.id}:${index + 1}`, settings: pick.settings, seed, model: pick.model || greetingModel };
      // The line rendered: in its voice if it has one; if that voice can't be
      // had, the normal greeting in the normal voice.
      const render = !pick.voice ? line => fetchTTS(line, opts) : async line => {
        const pt = await fetchTTSInVoice(line, pick.voice, opts);
        if (pt) return pt;
        console.warn(`[greet] custom voice unavailable for ${member.user.tag} — normal greeting instead`);
        return fetchTTS(text, { cache: true, model: greetingModel });
      };
      // A recording plays as is; if it can't be read, the line is rendered.
      if (pick.audio) {
        announce(member, connection, own, async line => (await openRecording(pick.audio, member)) || render(line));
        return result;
      }
      announce(member, connection, own, render);
      return result;
    }
    console.log(`[greet] ${member.user.tag} ${why} — "${text}"`);
    announce(member, connection, text, greetingModel ? line => fetchTTS(line, { cache: true, model: greetingModel }) : undefined);
    return { text, number: 0, count: 0 };
  }

  // A greeting's recording (a file under Luna/), as a stream; null when it
  // can't be read (reported), so the line is rendered instead.
  async function openRecording(file, member) {
    const full = path.resolve(__dirname, file);
    try {
      await fs.promises.access(full, fs.constants.R_OK);
    } catch (err) {
      console.warn(`[greet] recording ${file} for ${member.user.tag} can't be read (${err.code || err.message}) — saying the line instead`);
      return null;
    }
    const stream = fs.createReadStream(full);
    stream.on('error', err => console.warn(`[greet] recording ${file}: ${err.message}`));
    return stream;
  }

  // ─── On request ("!luna greet") ─────────────────────────────────────────────

  // Their custom greeting lines, as written ({user} not filled in), or [].
  const customLines = userId => (readGreetings().get(userId)?.phrases || []).map(p => p.audio ? `${p.text} (recording)` : p.text);

  // Their greeting now, in Luna's channel, whatever the cooldown (and it
  // restarts it, so joining right after isn't greeted twice). number: 1-based,
  // one of their custom lines. reroll: a fresh take with a random seed (an
  // ElevenLabs line only). → the sayGreeting() result, or { error:
  // 'not-in-voice' | 'no-custom' | 'out-of-range' | 'not-elevenlabs' | 'recording', count }.
  function greetNow(member, { number = null, reroll = false } = {}) {
    const connection = session.connection;
    if (!connection || !session.channel) return { error: 'not-in-voice' };
    const lines = readGreetings().get(member.id)?.phrases || [];
    const count = lines.length;
    if ((number != null || reroll) && !count) return { error: 'no-custom', count };
    if (number != null && (number < 1 || number > count)) return { error: 'out-of-range', count };
    const index = number == null ? (reroll ? Math.floor(Math.random() * count) : null) : number - 1;
    if (reroll && lines[index].audio) return { error: 'recording', count, number: index + 1 };
    if (reroll && lines[index].voice.startsWith('chatterbox:')) return { error: 'not-elevenlabs', count, number: index + 1 };
    lastGreetedAt.set(member.id, Date.now());
    return sayGreeting(member, connection, reroll ? 'new take on request' : 'greeted on request', index, { reroll });
  }

  // ─── Farewells ──────────────────────────────────────────────────────────────

  function farewell(member, connection) {
    const now = Date.now();
    if (now - (lastFarewellAt.get(member.id) || 0) < config.LEAVE_COOLDOWN_MS) return;
    lastFarewellAt.set(member.id, now);

    if (isBotLike(member)) {
      const text = botLine(member, BOT_LEAVES, 'A bot has left.');
      console.log(`[farewell] ${member.user.tag} (bot) left — "${text}"`);
      return announce(member, connection, text);
    }

    const name = speakableName(member.displayName);
    const text = name
      ? fillPhrase(FAREWELLS, { name })
      : 'Someone just left the channel.';
    console.log(`[farewell] ${member.user.tag} left — "${text}"`);

    // Also supersedes anything still queued for the leaver — an unplayed
    // greeting, or the rest of an answer nobody is there to hear.
    announce(member, connection, text);
  }

  // ─── Joins and leaves ───────────────────────────────────────────────────────
  //
  // Called on every VoiceStateUpdate about someone else.

  // Someone arrived in Luna's channel — from outside voice, or moved in from
  // another channel. Mute/deafen/stream toggles also emit VoiceStateUpdate but
  // keep the same channelId, so they never match.
  function onJoin(oldState, newState) {
    if (config.GREET_ON_JOIN === 'off' || !session.channel || !session.connection) return;
    if (newState.channelId !== session.channel.id) return;
    if (oldState.channelId === newState.channelId) return;

    const member = newState.member;
    if (!member) return;

    const connection = session.connection;
    setTimeout(() => {
      if (session.connection !== connection) return;
      if (member.voice.channelId !== session.channel?.id) return; // left again
      greet(member, connection);
    }, config.GREET_DELAY_MS);
  }

  // Someone left Luna's channel — disconnected from voice, or moved to another
  // channel. If they were the last real user, Luna leaves too, and the
  // session.connection check skips this.
  function onLeave(oldState, newState) {
    if (!config.ANNOUNCE_LEAVE || !session.channel || !session.connection) return;
    if (oldState.channelId !== session.channel.id) return;
    if (oldState.channelId === newState.channelId) return;

    const member = oldState.member;
    if (!member) return;

    const connection = session.connection;
    setTimeout(() => {
      if (session.connection !== connection) return;
      if (member.voice.channelId === session.channel?.id) return; // came back
      farewell(member, connection);
    }, config.LEAVE_DELAY_MS);
  }

  return { describeCustomGreetings, introduce, onJoin, onLeave, greetNow, customLines };
}

module.exports = { createAnnouncer };
