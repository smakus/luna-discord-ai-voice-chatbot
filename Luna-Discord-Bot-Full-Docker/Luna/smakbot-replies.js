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
//   - no such SomaFM channel (!somafm) → "SomaFM doesn't have a channel called …"
//   - no play counts yet (!playtop) → "smakbot doesn't have any most-played
//                          songs yet."
//   - anything else      → "smakbot couldn't play that: <its message>."
//                          ("remove that" for a !remove: no permission, say)
// A reply that isn't an error means it worked. No reply within timeoutMs:
// assumed fine, forgotten. Each failure is reported on its own.
//
// Later failures: smakbot can accept a song ("Enqueued `<title>` …") and fail
// when it comes to download or play it, minutes later. It then posts
// "Playback failed for song `<title>` …" as a new message, not a reply. So
// the titles it accepted for Luna are remembered (for acceptedMs), and such a
// message for one of them is reported the same way: "smakbot couldn't play
// <title>: <why>."
//
// skip/pause/resume/stop are tracked too: "Can't skip! The player is not
// playing!" → "smakbot couldn't skip: Can't skip! The player is not playing!"
//
// The report goes back the way the request came (the caller's report(text)):
// said in the voice channel, or as a reply in the text chat.
//
// createSmakbotReplies({ console, isSmakbot(author), resend(channel, text) → Message|null, timeoutMs, acceptedMs })
//   → { track(sent, { channel, command, report }), onMessage(message) → true when it was such a reply }

const NOT_FOUND    = /search returned no results|no results found|could not find|couldn't find/i;
const NOT_IN_VOICE = /not in a voice channel|use the summon command/i;
const NO_TOP       = /no songs have play counts yet/i;
const NO_CHANNEL   = /no somafm channel called/i;
const ACCEPTED     = /(?:enqueued|now streaming(?: track)?)\s+`([^`]+)`/i;
const PLAYBACK_FAILED = /playback failed for song\s+`([^`]+)`[^\n]*\n?([\s\S]*)/i;
// What Luna says smakbot couldn't do, by command.
const VERBS = { remove: 'remove that', skip: 'skip', pause: 'pause', resume: 'resume', stop: 'stop', somafm: 'start that stream', stream: 'start that stream' };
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
// (also "!somafm groove salad" → "groove salad").
function asked(text) {
  const m = /^!(?:play|somafm|stream)\s+([\s\S]*?)(?:\s+--for=\S+)?\s*$/i.exec(String(text || ''));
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
    const why = m[2].replace(/\s+/g, ' ').trim().slice(0, 200);
    console.warn(`[music] smakbot couldn't play "${title}" after accepting it: ${why}`);
    entry.report(`smakbot couldn't play ${title}${why ? `: ${why}` : '.'}`);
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
    else if (NO_CHANNEL.test(text)) say = what ? `SomaFM doesn't have a channel called ${what}.` : "SomaFM doesn't have that channel.";
    else if (NO_TOP.test(text)) say = "smakbot doesn't have any most-played songs yet.";
    else if (NOT_IN_VOICE.test(text)) say = "smakbot isn't in the voice channel, and I couldn't bring it in.";
    else say = `smakbot couldn't ${verbFor(entry.command.text)}: ${text.replace(/^error\s*/i, '').replace(/\s+/g, ' ').slice(0, 200)}`;
    entry.report(say);
    return true;
  }

  return { track, onMessage, get pending() { return pending.size; }, get accepted() { return accepted.size; } };
}

module.exports = { createSmakbotReplies, replyText, asked };
