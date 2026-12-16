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

function createActions({ llm, nowPlaying = null, imageSearch = null, somafm = null, sendCommand, console }) {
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

  // ctx: { channel, guildId, userId, report }
  async function musicCommand(what, { channel, guildId = '', userId, report }) {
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
  async function streamRadio({ channel, userId, report }, command, args) {
    const name = somafmChannel(args?.channel);
    let found;
    try { found = somafm ? (await somafm.resolve(name)).channel : undefined; } catch (_) { found = undefined; }
    if (found === null) return console.log(`[music] stream_radio: no SomaFM channel "${name}" — nothing sent`);
    sendCommand(channel, found ? { ...command, text: `!somafm ${found.title}` } : command, userId, report);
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
        else if (t.tool === 'stream_radio' && t.command) streamRadio({ channel, userId, report }, t.command, t.args);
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
