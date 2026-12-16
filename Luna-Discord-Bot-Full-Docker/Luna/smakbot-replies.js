// ─── What smakbot said back ───────────────────────────────────────────────────
//
// Luna says "Okay, playing …" as soon as she sends smakbot a command, without
// waiting for it. When the command then fails, smakbot replies to her command
// message with an error ("Search returned no results …"), which nobody heard.
// This reads those replies and corrects her:
//   - not found          → "Sorry, smakbot couldn't find <song>."
//   - not in a voice channel (Discord dropped it a moment before; seen live)
//                        → summon it and send the command again, silently,
//                          once; only if that fails too is it reported
//   - no play counts yet (!playtop) → "smakbot doesn't have any most-played
//                          songs yet."
//   - anything else      → "Sorry, smakbot couldn't play that: <why>."
//                          ("remove that" for a !remove: no permission, say)
// <why> is a few plain words, never smakbot's own error text (yt-dlp's
// "ERROR: [youtube] x6zypc_LhnM: Requested format is not available. Use
// --list-formats …" was read out in full): reason() below; an error it doesn't
// know is just "Sorry, smakbot couldn't play that." The full text is logged.
// A reply that isn't an error means it worked. No reply within timeoutMs:
// assumed fine, forgotten. Each failure is reported on its own.
//
// Later failures: smakbot can accept a song ("Enqueued `<title>` …") and fail
// when it comes to download or play it, minutes later. It then posts
// "Playback failed for song `<title>` …" as a new message, not a reply. So
// the titles it accepted for Luna are remembered (for acceptedMs), and such a
// message for one of them is reported the same way: "Sorry, smakbot couldn't
// play Linus And Lucy by Vince Guaraldi Trio: YouTube wouldn't let it download."
//
// skip/pause/resume/stop are tracked too: "Can't skip! The player is not
// playing!" → "Sorry, smakbot couldn't skip: nothing is playing."
//
// The report goes back the way the request came (the caller's report(text)):
// said in the voice channel, or as a reply in the text chat.
//
// createSmakbotReplies({ console, isSmakbot(author), resend(channel, text) → Message|null, timeoutMs, acceptedMs })
//   → { track(sent, { channel, command, report }), onMessage(message) → true when it was such a reply }

const NOT_FOUND    = /search returned no results|no results found|could not find|couldn't find/i;
const NOT_IN_VOICE = /not in a voice channel|use the summon command/i;
const NO_TOP       = /no songs have play counts yet/i;
const ACCEPTED     = /(?:enqueued|now streaming(?: track)?)\s+`([^`]+)`/i;
const PLAYBACK_FAILED = /playback failed for song\s+`([^`]+)`[^\n]*\n?([\s\S]*)/i;
// Why it failed, in a few words Luna can say, from smakbot's error text; null
// when it's none of these (then she says no reason).
const REASONS = [
  [/sign in to confirm you.?re not a bot|not a bot/i,                   () => 'YouTube blocked it as a bot'],
  [/age.?restrict|confirm your age|inappropriate for some users/i,      () => "YouTube has it age-restricted"],
  [/private video|video unavailable|has been removed|no longer available|not available in your country|blocked it in your country|copyright/i,
                                                                        () => "that video isn't available"],
  [/live event will begin|premieres? in|this live event/i,              () => "it hasn't started yet"],
  [/requested format is not available|http error 403|forbidden|unable to download video data/i,
                                                                        () => "YouTube wouldn't let it download"],
  [/due to length.*?>\s*(\d+)s/i,                                       m => `it's longer than smakbot's ${Math.round(Number(m[1]) / 60)}-minute limit`],
  [/due to length|too long/i,                                           () => "it's too long"],
  [/couldn't get the stream for/i,                                      () => "the station's stream couldn't be reached"],
  [/player is not playing|nothing is playing|not playing anything/i,    () => 'nothing is playing'],
  [/already paused/i,                                                   () => "it's already paused"],
  [/not paused|already playing/i,                                       () => "it's already playing"],
  [/enqueued song limit/i,                                              () => 'the queue limit was reached'],
  [/karaoke mode/i,                                                     () => 'karaoke mode is on'],
  [/permission/i,                                                       () => "I'm not allowed to"],
  [/timed? ?out|connection (?:reset|refused|error)|network/i,           () => 'the connection failed'],
];
function reason(text) {
  for (const [re, say] of REASONS) { const m = re.exec(String(text || '')); if (m) return say(m); }
  return null;
}

// A title as she'd say it, in its own order (YouTube titles are "Artist -
// Song" or "Song - Artist" as the uploader liked): "(Official Video)", "(1
// Hour)", "Full Album", "HD" and the like dropped, as is everything from the
// first hashtag or " | " on; "SomaFM: Groove Salad" → "SomaFM Groove Salad".
// "Charlie Brown Christmas  - (1 Hour)  Full Album #charliebrownchristmas
// #relax Enjoy!" → "Charlie Brown Christmas".
const CLUTTER = '(?:official|music|video|audio|lyrics?|visuali[sz]er|hd|hq|4k|remaster(?:ed)?|explicit|full\\s+album|\\d+\\s*hours?)';
function spokenTitle(title) {
  const t = String(title || '').split(/\s+\|\s+|\s*#\w/)[0]
    .replace(new RegExp(`\\s*[([](?:[^)\\]]*\\b${CLUTTER}\\b[^)\\]]*)[)\\]]`, 'gi'), '')
    .replace(/\s+(?:official\s+(?:music\s+)?(?:video|audio)|full\s+album|hd|hq|4k)\b/gi, '')
    .replace(/^([^:/]{1,40}):\s+/, '$1 ')
    .replace(/\s+/g, ' ').replace(/[\s\-–—|,:]+$/, '').trim();
  return t.length > 80 ? t.slice(0, 80).replace(/\s+\S*$/, '') : t;
}

// What Luna says smakbot couldn't do, by command.
const VERBS = { remove: 'remove that', skip: 'skip', pause: 'pause', resume: 'resume', stop: 'stop', stream: 'start that stream' };
const verbFor = text => VERBS[(/^!(\w+)/.exec(String(text || '')) || [])[1]?.toLowerCase()] || 'play that';

// The words of an error reply: smakbot sends an embed (title "Error", the text
// in a code block), or plain text when its UseEmbeds is off.
function replyText(message) {
  const parts = [message.content || ''];
  for (const e of message.embeds || []) parts.push(e.title || '', e.description || '');
  return parts.join('\n').replace(/```[a-z]*\n?/gi, '').replace(/```/g, '').trim();
}

function isError(message) {
  return (message.embeds || []).some(e => /^error/i.test(e.title || '')) || /^\**error\b/i.test(message.content || '') ||
    NOT_FOUND.test(replyText(message)) || NOT_IN_VOICE.test(replyText(message));
}

// What was asked for, from the command: "!play Hydination Theme --for=<@…>" → "Hydination Theme"
function asked(text) {
  const m = /^!(?:play|stream)\s+([\s\S]*?)(?:\s+--for=\S+)?\s*$/i.exec(String(text || ''));
  return m ? m[1].trim() : '';
}

function createSmakbotReplies({ console, isSmakbot, resend, timeoutMs = 30000, acceptedMs = 6 * 3600 * 1000, now = Date.now }) {
  const pending = new Map();   // command message id → { channel, command, report, retried, timer }
  const accepted = new Map();  // title smakbot accepted for Luna → { report, at }

  // A "Playback failed for song `…`" smakbot posted (not a reply) for a song it accepted for Luna.
  function playbackFailed(message) {
    const m = PLAYBACK_FAILED.exec(replyText(message));
    if (!m) return false;
    for (const [title, a] of accepted) if (now() - a.at > acceptedMs) accepted.delete(title);
    const title = m[1].trim();
    const entry = accepted.get(title);
    if (!entry) return false;
    accepted.delete(title);
    const raw = m[2].replace(/\s+/g, ' ').trim();
    console.warn(`[music] smakbot couldn't play "${title}" after accepting it: ${raw.slice(0, 300)}`);
    const why = reason(raw);
    entry.report(`Sorry, smakbot couldn't play ${spokenTitle(title)}${why ? `: ${why}` : ''}.`);
    return true;
  }

  function track(sent, { channel, command, report, retried = false }) {
    if (!sent?.id || typeof report !== 'function') return;
    const timer = setTimeout(() => pending.delete(sent.id), timeoutMs);
    timer.unref?.();
    pending.set(sent.id, { channel, command, report, retried, timer });
  }

  function onMessage(message) {
    if (!isSmakbot(message.author)) return false;
    const id = message.reference?.messageId;
    if (!id || !pending.has(id)) return playbackFailed(message);
    const entry = pending.get(id);
    pending.delete(id);
    clearTimeout(entry.timer);
    if (!isError(message)) {   // "Enqueued `<title>` …": it worked; remembered in case playing it fails later
      const title = ACCEPTED.exec(replyText(message))?.[1]?.trim();
      if (title) accepted.set(title, { report: entry.report, at: now() });
      return true;
    }

    const text = replyText(message);
    const what = asked(entry.command.text);
    console.warn(`[music] smakbot couldn't do ${entry.command.text}: ${text.replace(/\s+/g, ' ').slice(0, 160)}`);

    if (NOT_IN_VOICE.test(text) && !entry.retried) {
      console.log('[music] smakbot had left the voice channel — summoning it and sending the command again');
      (async () => {
        await resend(entry.channel, '!summon');
        const again = await resend(entry.channel, entry.command.text);
        track(again, { ...entry, retried: true });
      })().catch(err => console.warn(`[music] retry failed: ${err.message}`));
      return true;
    }
    let say;
    if (NOT_FOUND.test(text)) say = what ? `Sorry, smakbot couldn't find ${what}.` : "Sorry, smakbot couldn't find that.";
    else if (NO_TOP.test(text)) say = "smakbot doesn't have any most-played songs yet.";
    else if (NOT_IN_VOICE.test(text)) say = "smakbot isn't in the voice channel, and I couldn't bring it in.";
    else {
      const why = reason(text);
      console.warn(`[music] smakbot couldn't do ${entry.command.text}: ${text.replace(/\s+/g, ' ').slice(0, 300)}`);
      say = `Sorry, smakbot couldn't ${verbFor(entry.command.text)}${why ? `: ${why}` : ''}.`;
    }
    entry.report(say);
    return true;
  }

  return { track, onMessage, get pending() { return pending.size; }, get accepted() { return accepted.size; } };
}

module.exports = { createSmakbotReplies, replyText, asked, reason, spokenTitle };
