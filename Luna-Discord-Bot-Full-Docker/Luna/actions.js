// ─── What Luna does, by voice or by text ──────────────────────────────────────
//
// The parts of answering that are the same whether the question was spoken
// (voice-answer.js) or typed (text-chat.js). Each of those only decides how
// the result is delivered: said out loud, or posted.
//
//   musicCommand(what, ctx)  a fixed music command ("play …", "skip"): sent to
//                            smakbot; resolves to what to say about it
//                            ("Adding … to the queue."), or '' for nothing
//   fixedAnswer(what, ctx)   "what song is this?", "what are our / my top
//                            songs?": the answer from smakbot, or null when the
//                            question should go to the LLM instead
//   toolHandler(ctx)         turns the LLM's tool calls (answer-llm.js) into
//                            actions: music to smakbot (a removal found in the
//                            queue again first), pictures found, a line
//                            said in voice, leaving. Returns { onTool, musicCalled() }
//   musicFollowUp(ctx)       after an answer that said music was queued but
//                            called no music tool: one quiet follow-up so the
//                            model can make the calls (see llm-tools.js)
//
// ctx: { channel, guildId, userId, ... } as each function lists. report(text):
// how to tell the asker if smakbot then fails (smakbot-replies.js) — said in
// the voice channel, or replied in text.
//
// createActions({ llm, nowPlaying, imageSearch, somafm, sendCommand, console })

const { musicAck } = require('./commands');
const { streamAhead, behindStream } = require('./now-playing');
const { claimsMusic, MUSIC_FOLLOWUP, somafmChannel } = require('./llm-tools');

// After a !remove, how long to wait for smakbot's queue to show it before
// the next removal is worked out (they're done one at a time, since each
// moves up the songs after it).
const REMOVE_SETTLE_MS = 3000;
const REMOVE_POLL_MS   = 250;
// After !somafm, how long smakbot gets to show the stream playing (or queued):
// summoning it and ffmpeg opening the stream take a few seconds.
const STREAM_CONFIRM_MS = 10000;
const STREAM_POLL_MS    = 500;

function createActions({ llm, nowPlaying = null, imageSearch = null, somafm = null, sendCommand, console, streamConfirmMs = STREAM_CONFIRM_MS }) {
  const music = () => !!nowPlaying?.enabled;

  // The LLM's remove_from_queue: find the song in the queue as it is now
  // (positions shift as songs end and as earlier removals land), then
  // "!remove <its number now>". One at a time, in the order called.
  let removals = Promise.resolve();
  function removeFromQueue({ channel, userId, report }, { position, title }) {
    const guildId = channel?.guild?.id || '';
    removals = removals.then(async () => {
      if (!music()) return console.warn(`[music] remove_from_queue "${title}": no MUSIC_STATUS_URL, can't see the queue`);
      const q = await nowPlaying.queue(guildId);
      const found = nowPlaying.findInQueue(q, Number(position), title);
      if (!found) return console.log(`[music] remove_from_queue: "${title}" (#${position}) is not in the queue — nothing removed`);
      console.log(`[music] remove_from_queue: "${found.title}" #${position}${found.position !== Number(position) ? ` (now #${found.position})` : ''}`);
      await sendCommand(channel, { text: `!remove ${found.position}`, summon: false, ack: null }, userId, report);
      // Wait for it to land, so the next removal sees the queue without it.
      const before = q.queue.count;
      for (let waited = 0; waited < REMOVE_SETTLE_MS; waited += REMOVE_POLL_MS) {
        await new Promise(r => setTimeout(r, REMOVE_POLL_MS));
        const now = await nowPlaying.queue(guildId);
        if (!now || now.queue.count < before) return;
      }
      console.warn(`[music] remove_from_queue: smakbot's queue still shows ${before} songs after !remove ${found.position}`);
    }).catch(err => console.error(`[music] remove_from_queue failed: ${err.message}`));
    return removals;
  }

  // ─── Streams: confirmed before Luna says they're on ─────────────────────────
  //
  // smakbot can accept !somafm and still play nothing (a crash after it
  // accepted it sends no error reply). So after sending one, Luna watches
  // smakbot's queue until the stream is playing — or, when music was already
  // playing, until it's in the queue — for up to STREAM_CONFIRM_MS.
  const somafmTitle = text => (/^!somafm\s+(.+?)(?:\s+--for=\S+)?$/i.exec(String(text || '')) || [])[1] || null;
  // "groove salad" → "Groove Salad", for what she says.
  const titled = t => String(t).replace(/\b\w/g, c => c.toUpperCase());
  const squash = t => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  // The items in smakbot's /queue that are this SomaFM channel: [now playing?, queued count].
  function streamSeen(q, title) {
    const is = t => squash(t) === squash(`SomaFM ${title}`) || squash(t) === squash(title);
    return { playing: !!(q?.playing && q?.now_playing?.stream && is(q.now_playing.title)),
             queued: (q?.queue?.songs || []).filter(s => is(s.title)).length };
  }
  // Resolves to true once smakbot shows it (playing, or one more of it queued), false if not in time.
  async function confirmStream(guildId, title, before) {
    const was = streamSeen(before, title);
    const deadline = Date.now() + streamConfirmMs;
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, STREAM_POLL_MS));
      const now = streamSeen(await nowPlaying.queue(guildId).catch(() => null), title);
      if ((now.playing && !was.playing) || now.queued > was.queued) return true;
    }
    return false;
  }
  // report(text) that remembers it was used: smakbot's own error reply
  // (smakbot-replies.js) already told them, so the timeout doesn't repeat it.
  function tracked(report) {
    const r = text => { r.used = true; report?.(text); };
    r.used = false;
    return r;
  }
  const couldntStart = title => `Sorry, smakbot couldn't start SomaFM ${title}.`;

  // A fixed "stream …": sent, then confirmed, and only then said.
  async function streamCommand(what, { channel, guildId, userId, report }, title) {
    const [np, before] = await Promise.all([nowPlaying.get(guildId), nowPlaying.queue(guildId)]);
    const rep = tracked(report);
    await sendCommand(channel, what.command, userId, rep);
    const ok = await confirmStream(guildId, title, before);
    console.log(`[music] stream ${ok ? 'confirmed' : 'NOT confirmed'}: SomaFM ${title}`);
    if (!ok) return rep.used ? '' : couldntStart(title);
    const queued = !!np?.playing;
    const ahead = streamAhead(before);
    return (queued ? `Added SomaFM ${title} to the queue.` : `Now streaming SomaFM ${title}.`) + (queued && ahead ? behindStream(ahead) : '');
  }

  // ctx: { channel, guildId, userId, report }
  async function musicCommand(what, { channel, guildId = '', userId, report }) {
    const somafmChannelAsked = music() && somafmTitle(what.command.text);
    if (somafmChannelAsked) return streamCommand(what, { channel, guildId, userId, report }, titled(somafmChannelAsked));
    // Whether something is already playing, asked before the command changes
    // it: "Adding … to the queue" rather than "playing" then.
    // And whether it will wait behind a live stream, which plays until skipped.
    const ask = what.command.queuedAck && music();
    const [np, q] = ask ? await Promise.all([nowPlaying.get(guildId), nowPlaying.queue(guildId)]) : [null, null];
    await sendCommand(channel, what.command, userId, report);
    const ack = musicAck(what.command, np) || '';
    const stream = streamAhead(q);
    return ack && stream ? ack + behindStream(stream) : ack;
  }

  // ctx: { guildId, userId }
  async function fixedAnswer(what, { guildId = '', userId }) {
    if (!music()) return null;
    if (what.type === 'now-playing') {
      const [np, q] = await Promise.all([nowPlaying.get(guildId), nowPlaying.queue(guildId)]);
      return nowPlaying.describe(np, q);
    }
    if (what.type === 'top-songs') {
      return what.mine
        ? nowPlaying.describeRequests(await nowPlaying.topRequests(userId, what.count), what.count)
        : nowPlaying.describeTop(await nowPlaying.topSongs(what.count), what.count);
    }
    return null;
  }

  // The LLM's stream_radio: only a real SomaFM channel is sent, by its exact
  // title (the tool's answer already told the model when it isn't one, so it
  // can pick another or ask). SomaFM unreachable: sent as asked, smakbot decides.
  // The model was told to say it's starting, not that it's on; if smakbot
  // doesn't show it in time (and hasn't said why itself), they're told.
  async function streamRadio({ channel, userId, report }, command, args) {
    const name = somafmChannel(args?.channel);
    let found;
    try { found = somafm ? (await somafm.resolve(name)).channel : undefined; } catch (_) { found = undefined; }
    if (found === null) return console.log(`[music] stream_radio: no SomaFM channel "${name}" — nothing sent`);
    const title = found ? found.title : titled(name);
    const guildId = channel?.guild?.id || '';
    const before = music() ? await nowPlaying.queue(guildId).catch(() => null) : null;
    const rep = tracked(report);
    await sendCommand(channel, { ...command, text: `!somafm ${title}` }, userId, rep);
    if (!music()) return;
    const ok = await confirmStream(guildId, title, before);
    console.log(`[music] stream_radio ${ok ? 'confirmed' : 'NOT confirmed'}: SomaFM ${title}`);
    if (!ok && !rep.used) report?.(couldntStart(title));
  }

  // ctx: { channel, userId,
  //        onPicture(promise, query)  a picture is being found (resolves to it, or null)
  //        onSay(text)                say this in the voice channel (text chat)
  //        onLeave()                  leave after the reply (voice)
  //        onOther(t)                 anything else: searches and their results }
  function toolHandler({ channel, userId, report, onPicture = () => {}, onSay = () => {}, onLeave = () => {}, onOther = () => {} }) {
    let musicCalled = false;
    const onTool = t => {
      if (t.type === 'music') {
        musicCalled = true;
        if (t.tool === 'remove_from_queue') removeFromQueue({ channel, userId, report }, t.args);
        else if (t.tool === 'stream_radio' && t.command) streamRadio({ channel, userId, report }, t.command, t.args)
          .catch(err => console.error(`[music] stream_radio failed: ${err.message}`));
        else if (t.command) sendCommand(channel, t.command, userId, report);
      } else if (t.type === 'image') {
        if (imageSearch && t.query) onPicture(imageSearch.find(t.query), t.query);
      } else if (t.type === 'say') {
        onSay(t.text);
      } else if (t.type === 'leave') {
        onLeave();
      } else {
        onOther(t);
      }
    };
    return { onTool, musicCalled: () => musicCalled };
  }

  // ctx: { answer, musicCalled, channel, userId, log (the log prefix),
  //        stream (llm.stream options for the follow-up), stop() → true to stop }
  // Resolves to the number of music calls made (0 also when it didn't run).
  async function musicFollowUp({ answer, musicCalled, channel, userId, log, stream, report, stop = () => false }) {
    if (musicCalled || !String(answer || '').trim() || !llm.canUseTools?.() || !claimsMusic(answer)) return 0;
    console.warn(`${log} said music was queued but called no music tool — asking it to make the calls`);
    let calls = 0;
    const onTool = t => {
      if (t.type !== 'music') return;
      calls++;
      if (t.command) sendCommand(channel, t.command, userId, report);
    };
    try {
      for await (const _ of llm.stream(MUSIC_FOLLOWUP, { ...stream, userId, useSearch: false, onTool })) {
        if (stop()) break;   // its words are never said or posted
      }
    } catch (err) {
      if (!stop()) console.warn(`${log} music follow-up failed: ${err.message}`);
    }
    console.log(`${log} music follow-up: ${calls ? `${calls} music call(s) made` : 'no calls (no music meant)'}`);
    return calls;
  }

  return { musicCommand, fixedAnswer, toolHandler, musicFollowUp };
}

module.exports = { createActions };
