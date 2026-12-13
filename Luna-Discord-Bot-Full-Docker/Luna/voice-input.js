// ─── Voice input pipeline ─────────────────────────────────────────────────────
//
// How one speaker's audio becomes a question for Luna. Each stage is a small
// piece with one job, wired together per speaker by continuousCapture() in
// voice-listen.js:
//
//   Opus packets ──► packet decoder ──► PCM (20 ms frames, 48 kHz mono)
//                                         │
//                    ┌────────────────────┴───────────────────┐
//                    ▼                                        ▼
//          wake feeder ──► wake-word model          segmenter (energy gate,
//          (fills silent gaps so the model's        lead-in, silence timer)
//          timeline matches the clock)                        │
//                    │ detection time, peak score             ▼ utterance
//                    └──────────────────────► decideWake: detected / candidate / discard
//                                                             │
//                                                             ▲ end of utterance:
//                                          decideUtteranceEnd (wait for the question
//                                          after a bare "hey Luna"?)
//                                                             ▼ (transcribed)
//                                                 confirmWake: the question, or nothing
//
// Plus the decision for a speaker Discord says is talking but whose audio
// never reaches Luna (decideSilentSpeaker).
//
// Everything here is plain logic: no Discord, no network, no environment
// variables. Settings are passed in, and the Opus decoder is handed over by
// the caller, so each stage can be tested on its own.

// ── Wake phrase in a transcript ──────────────────────────────────────────────

// The phrase at the START of a transcript, tolerating Whisper's spellings.
// The trailing \b is load-bearing: without it "lunar eclipse" matches and gets
// mangled into "eclipse". So is the (?!['’]) after it: "Luna's favorite food?"
// is a question about her, not the wake word followed by "'s favorite food?".
// "Eluna"/"Aluna" is "hey Luna" run together into one word, as Whisper has
// written it ("Eluna, are the…"); not a word of its own, so it counts as the
// whole phrase. "Lyn"/"Lynna"/"Linda" are how Whisper keeps mishearing it
// ("Hey Linda" 3×, "Hey Lyn" 2× by Dec 2026); real names, so they count only
// after a greeting, never alone.
const WAKE_RE = /^\s*(?:(?:hey|hay|hi)?[\s,.]*(?:luna|loona|runa|roona|eluna|aluna)|(?:hey|hay|hi)[\s,.]+(?:lynna|lyn|linda))\b(?!['’])[\s,.]*/i;
// The same phrase anywhere in a transcript ("so anyway, hey Luna, what's…").
const WAKE_ANYWHERE_RE = /(?:(?:\b(?:hey|hay|hi)[\s,.]*)?\b(?:luna|loona|runa|roona|eluna|aluna)|\b(?:hey|hay|hi)[\s,.]+(?:lynna|lyn|linda))\b(?!['’])[\s,.!?]*/i;
// Mid-sentence, only the full "hey Luna" (or "okay Luna", or "Eluna"): "Luna"
// alone there is more likely part of the question ("what does luna mean in
// Spanish").
const WAKE_PHRASE_RE = /\b(?:(?:hey|hay|hi|okay|ok)[\s,.]*(?:luna|loona|runa|roona)|(?:hey|hay|hi|okay|ok)[\s,.]+(?:lynna|lyn|linda)|eluna|aluna)\b(?!['’])[\s,.!?]*/i;

// Close to the wake phrase but not it: "hey Lena", "hi Luma" — a greeting and
// then a word within two letters of "luna". What Whisper writes when it
// mishears "hey Luna"; logged, so the regular ones can be added to the
// patterns above. Returns those two words, or null.
const NEAR_WAKE_RE = /\b(hey|hay|hi|okay|ok)[\s,.]+([a-z']{3,6})\b/gi;
function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length];
}
function nearWakePhrase(text) {
  for (const m of String(text || '').matchAll(NEAR_WAKE_RE)) {
    const word = m[2].toLowerCase().replace(/'s$/, '');
    if (editDistance(word, 'luna') <= 2) return `${m[1]} ${m[2]}`;
  }
  return null;
}

// Removes a leading wake phrase; a no-op when there is none.
const stripWakeWord = text => text.replace(WAKE_RE, '').trim();

// Nothing but the wake phrase: "Hey Luna.", "Luna?"
const isBareWake = text => WAKE_RE.test(text) && !/[\p{L}\p{N}]/u.test(stripWakeWord(text));

// ── Packet decoder ───────────────────────────────────────────────────────────
//
// Decodes packet by packet and drops only the packets that cannot be decoded.
// (A piped decoder stream is destroyed by its first bad packet, which used to
// deafen Luna to that speaker for good. Bad packets are routine right after
// Luna joins or reconnects, while the encryption session is being set up.)
// onUndecodable(count) reports drops at most every reportEveryMs.
function createPacketDecoder(decoder, { onPcm, onUndecodable = () => {}, reportEveryMs = 10000, now = Date.now }) {
  let undecodable = 0;
  let reportedAt = 0;
  return packet => {
    let pcm;
    try {
      pcm = decoder.decode(packet);
    } catch (_) {
      undecodable++;
      if (now() - reportedAt >= reportEveryMs) {
        onUndecodable(undecodable);
        undecodable = 0;
        reportedAt = now();
      }
      return;
    }
    onPcm(pcm);
  };
}

// ── Wake feeder ──────────────────────────────────────────────────────────────
//
// Discord sends nothing during silence, so without help a pause inside the
// wake phrase would be spliced out of the model's view and the phrase become
// unrecognisable. Before each frame, the gap since the last one (beyond a
// frame's length, capped at maxFillMs) is written as silence.
// feed(frame) resolves to the model's score for that frame (or null).
function createWakeFeeder(wakeStream, { frameMs = 20, maxFillMs = 2000, sampleRate = 48000, now = Date.now }) {
  let lastFrameAt = 0;
  return frame => {
    const at = now();
    if (lastFrameAt) {
      const gapMs = at - lastFrameAt - frameMs;
      if (gapMs > frameMs) {
        const samples = Math.floor((Math.min(gapMs, maxFillMs) / 1000) * sampleRate);
        if (samples > 0) wakeStream.write(Buffer.alloc(samples * 2)).catch(() => {});
      }
    }
    lastFrameAt = at;
    return wakeStream.write(frame);
  };
}

// ── Segmenter ────────────────────────────────────────────────────────────────
//
// Cuts one speaker's frames into utterances with an energy gate:
//   - a frame above energyThreshold starts (or continues) speech and restarts
//     the silence timer; quiet frames while speaking are kept;
//   - quiet frames before speech fill a short lead-in ring (prerollFrames),
//     prepended when speech starts so word onsets aren't clipped;
//   - silenceMs after the last loud frame, onSilence() is called — the owner
//     decides whether to take() the utterance now;
//   - at most maxFrames are kept (the oldest are dropped).
// speechStartedAt marks the energy onset, not the start of the lead-in: the
// wake-word window is calibrated against it.
function createSegmenter({ energyThreshold, prerollFrames, frameMs = 20, maxFrames, silenceMs, onSilence,
                           now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let frames = [];
  let preroll = [];
  let prerollMs = 0;          // how much of the current utterance is lead-in
  let speaking = false;
  let speechStartedAt = 0;
  let lastSpeechAt = 0;
  let silenceTimer = null;

  const loud = frame => {
    let sum = 0;
    for (let i = 0; i < frame.length - 1; i += 2) sum += Math.abs(frame.readInt16LE(i));
    return (sum / (frame.length / 2)) > energyThreshold;
  };
  const stopTimer = () => { if (silenceTimer) clearTimer(silenceTimer); silenceTimer = null; };

  return {
    get speaking() { return speaking; },
    get speechStartedAt() { return speechStartedAt; },
    get lastSpeechAt() { return lastSpeechAt; },
    get buffered() { return frames.length; },

    push(frame) {
      if (loud(frame)) {
        if (!speaking) {
          speechStartedAt = now();
          if (preroll.length) {
            prerollMs = preroll.length * frameMs;
            frames.push(...preroll);
            preroll = [];
          }
        }
        speaking = true;
        lastSpeechAt = now();
        frames.push(frame);
        stopTimer();
        silenceTimer = setTimer(() => { silenceTimer = null; onSilence(); }, silenceMs);
      } else if (speaking) {
        frames.push(frame);
      } else if (prerollFrames > 0) {
        preroll.push(frame);
        if (preroll.length > prerollFrames) preroll.shift();
      }
      while (frames.length > maxFrames) frames.shift();
    },

    // The utterance so far, and start a new one. speechMs excludes the lead-in.
    take() {
      const pcm = Buffer.concat(frames);
      frames = [];
      speaking = false;
      const durationMs = (pcm.length / 2 / 48000) * 1000;
      const speechMs = durationMs - prerollMs;
      prerollMs = 0;
      return { pcm, durationMs, speechMs, speechStartedAt };
    },

    // Keep only the last `count` frames (barge-in: the new question, without
    // what was said while waiting).
    keepLast(count) {
      if (frames.length > count) {
        frames = frames.slice(-count);
        prerollMs = 0;
      }
    },

    // Throw away the current utterance (it could not be taken).
    abandon() {
      speaking = false;
      frames = [];
      preroll = [];
      prerollMs = 0;
    },

    stopSilenceTimer: stopTimer,
    close: stopTimer,
  };
}

// ── Wake decision for an utterance ───────────────────────────────────────────
//
//   detected   the model fired inside this utterance: a two-sided window —
//              no earlier than graceMs before speech began (the model fires
//              as the phrase ends, which can precede the energy gate), and
//              not stale relative to the audio being sent. Discord stops
//              sending during silence, so buffered duration can lag the clock;
//              staleness is measured against whichever is longer.
//   candidate  no detection, but the model's peak score reached
//              candidateThreshold: probably "hey Luna" run into the question.
//              Whisper decides (confirmWake).
//   discard    neither.
function decideWake({ wakeAt, speechStartedAt, now, durationMs, peak, graceMs, candidateThreshold }) {
  const span = Math.max(durationMs, now - speechStartedAt);
  const detected = wakeAt > 0 && wakeAt >= speechStartedAt - graceMs && now - wakeAt <= span + graceMs;
  if (detected) return { verdict: 'detected', span };
  if (candidateThreshold > 0 && peak >= candidateThreshold) return { verdict: 'candidate', span };
  return { verdict: 'discard', span };
}

// ── End of an utterance ──────────────────────────────────────────────────────
//
// An utterance normally ends after silenceMs of quiet. "hey Luna … (pause) …
// what's the weather" was then split in two: a bare "hey Luna", answered as a
// greeting, and a question without the wake word, thrown away. So when the
// wake phrase was the last thing said, Luna keeps listening for the question.
//   listen  quiet after nothing but the wake phrase, for less than listenMs
//   end     the utterance is complete
// Called once the speaker has been quiet for silenceMs (quietMs).
// The model fires as "Luna" ends; speech more than QUERY_MIN_MS after that
// is the question already under way (even "skip" is longer).
const QUERY_MIN_MS = 300;

function decideUtteranceEnd({ quietMs, lastSpeechAt, wakeAt, listenMs }) {
  const onlyWakePhrase = wakeAt > 0 && lastSpeechAt - wakeAt < QUERY_MIN_MS;
  return listenMs > 0 && onlyWakePhrase && quietMs < listenMs ? 'listen' : 'end';
}

// ── Wake phrase in the transcript → the question ─────────────────────────────
//
//   detected   the model already heard the wake word: the transcript is not
//              re-checked (Whisper often mangles or drops a leading "hey
//              Luna"). The question is what follows the wake phrase — at the
//              start, or "hey Luna" mid-sentence ("Gemma, Gemma. Hey Luna,
//              what…"); with neither found, the whole transcript.
//   candidate  "Luna" must appear somewhere; the question is what follows it.
//   neither    (no wake-word model) the transcript must start with it.
// A bare "hey Luna" stays as the question, so it is answered as a greeting.
function confirmWake(transcript, { detected = false, candidate = false } = {}) {
  if (candidate && !detected) {
    const match = WAKE_ANYWHERE_RE.exec(transcript);
    if (!match) return { accepted: false, reason: 'no "Luna" in the transcript' };
    return { accepted: true, query: transcript.slice(match.index + match[0].length).trim() || transcript };
  }
  if (!detected && !WAKE_RE.test(transcript)) return { accepted: false, reason: 'no wake word' };
  if (detected && !WAKE_RE.test(transcript)) {
    const match = WAKE_PHRASE_RE.exec(transcript);
    if (match) return { accepted: true, query: transcript.slice(match.index + match[0].length).trim() || transcript };
  }
  return { accepted: true, query: stripWakeWord(transcript) || transcript };
}

// ── A speaker who seems to be talking but is never heard ─────────────────────
//
// Discord reports them speaking, yet no audio has reached Luna for a while.
// verdict is their encryption state (cryptoVerdict in voice-session.js) or null.
//   restart-capture  their audio is decrypting, so encryption is fine and it
//                    is being lost after that: restart just their capture
//   wait             Luna reconnected recently (at most once per gapMs)
//   reconnect        reconnect the voice session for fresh encryption keys
function decideSilentSpeaker({ verdict, now, lastReconnectAt, gapMs }) {
  if (verdict && !verdict.problem && verdict.ok > 0) return 'restart-capture';
  if (now - lastReconnectAt < gapMs) return 'wait';
  return 'reconnect';
}

// ── Noise, not words ─────────────────────────────────────────────────────────
//
// What Whisper makes of a cough, a laugh or a click: "[BLANK_AUDIO]",
// "(laughs)", "*coughs*", ".", "Um.", "Mm-hmm." Such a transcript is not a
// question, and never goes to the LLM.
const FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'hmm', 'hm', 'mm', 'mmm', 'mhm', 'mmhmm', 'uhhuh', 'ah', 'ahh',
  'oh', 'ha', 'haha', 'hahaha', 'heh', 'hehe', 'lol', 'huh', 'eh', 'ooh', 'aw', 'ow', 'whoa']);
function isJunkTranscript(text) {
  const words = String(text || '').replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ').toLowerCase()
    .match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) || [];
  return !words.some(w => !FILLERS.has(w.replace(/['-]/g, '')));
}

module.exports = {
  WAKE_RE, WAKE_ANYWHERE_RE, WAKE_PHRASE_RE, nearWakePhrase, stripWakeWord, isBareWake, isJunkTranscript,
  createPacketDecoder, createWakeFeeder, createSegmenter,
  decideWake, decideUtteranceEnd, confirmWake, decideSilentSpeaker,
};
