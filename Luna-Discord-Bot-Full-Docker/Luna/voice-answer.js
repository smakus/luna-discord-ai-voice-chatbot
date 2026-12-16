// ─── Voice answers ────────────────────────────────────────────────────────────
//
// From an utterance that passed the wake word to Luna's spoken answer:
//   onUtterance   transcribe it (whisper.js), confirm the wake word, and ask
//                 "did you mean to ask me something?" after a bare "hey Luna";
//   answer        route the question (commands.js): a music command or
//                 "leave" is done at once; anything else goes to the LLM
//                 (answer-llm.js), and its answer is spoken sentence by
//                 sentence as it is written, with the chime, the search
//                 heads-up, "still thinking" fillers, the thinking limit and
//                 its quick-answer retry, and barge-in.
//
// createVoiceAnswerer(deps) → { onUtterance, answer, release }.
//   llm, playback, session, whisper   the modules
//   fetchTTS                          tts.js
//   sendCommand(channel, command, requesterId)   post a smakbot command, credited to them
//   leave(userId)                     leave the voice channel at their request
//   expectQuestion(userId, ms, why)   voice-listen.js: their next words are the question
//   nowPlaying                        now-playing.js: "what song is this?"

const path = require('path');
const { route, LEAVE_PHRASES } = require('./commands');
const { condenseSearchResults } = require('./answer-llm');
const { createAnswerFilter } = require('./answer-filter');
const { createActions } = require('./actions');
const { nextPass } = require('./answer-retry');
const { QUICK_PROMPT } = require('./prompt');
const { parseWaits } = require('./config');
const { isBareWake, confirmWake, isJunkTranscript, nearWakePhrase } = require('./voice-input');
const { shuffle, fillPhrase, speakableName } = require('./phrases');

function createVoiceAnswerer({ config, console, llm, playback, session, whisper, fetchTTS, sendCommand, leave, expectQuestion, nowPlaying,
                               imageSearch = null, somafm = null, nameOf = id => id, wakeLog = { record() {} } }) {
  // What's the same as in text chat: music commands, smakbot's answers, tool calls (actions.js).
  const actions = createActions({ llm, nowPlaying, imageSearch, somafm, sendCommand, console });
  // ─── Settings ───────────────────────────────────────────────────────────────

  // A bare "hey Luna" (nothing followed, even after WAKE_LISTEN_MS): she asks
  // what they wanted (WAKE_REPROMPT_PHRASES) instead of answering a greeting,
  // then that speaker has WAKE_FOLLOWUP_MS after she finishes to start the
  // question, without the wake word. 0 answers the greeting, as before.
  const WAKE_FOLLOWUP_MS = config.WAKE_FOLLOWUP_MS;
  const REPROMPTS = config.WAKE_REPROMPT_PHRASES.length ? config.WAKE_REPROMPT_PHRASES : [
    "Hey {name}, I didn't catch that. Did you mean to ask me something?",
    "Sorry {name}, I missed that. What did you want to ask?",
    "Hey, I didn't catch that. Did you mean to ask me something?",
  ];

  // Spoken heads-up when a question is going to a web search — the slowest kind
  // of answer, where silence most reads as Luna not having heard. Audio tags are
  // performed by ElevenLabs v3/v4 and stripped for Kokoro.
  const ANNOUNCE_SEARCH = config.ANNOUNCE_SEARCH;
  const SEARCH_PHRASES  = (() => {
    const custom = config.SEARCH_PHRASES;
    return custom.length ? custom : [
      'Let me search for that.',
      '[curious] Hmm, let me take a look.',
      "One sec, I'll check the web.",
      '[thoughtful] Good question. Let me look that up.',
      'Hang on, let me find out.',
    ];
  })();

  // "Still thinking" fillers: while no answer has started, Luna says one after a
  // random wait, then more, backing off: THINKING_WAITS lists the wait window
  // (in seconds) for the 1st, 2nd, ... filler, and the last window repeats.
  // The default "15-22,22-30,30-40" means 15-22 s, then 22-30 s, then every
  // 30-40 s. Random within each window, because a varied gap sounds less
  // mechanical than a fixed beat; backing off, because the longer a wait gets,
  // the less a frequent reminder adds. THINKING_MAX > 0 caps the count. They stop the moment the answer's
  // first sentence is ready. Big models that reason (and search) before
  // answering can be silent for a minute or more, which otherwise sounds exactly
  // like being ignored.
  //
  // A phrase containing {name} is spoken with the asker's name, so mixing a few
  // of those into the list makes some fillers personal. They are skipped when
  // the name has nothing pronounceable in it.
  const ANNOUNCE_THINKING    = config.ANNOUNCE_THINKING;
  const THINKING_WAITS       = parseWaits(config.THINKING_WAITS);
  const THINKING_MAX         = config.THINKING_MAX; // 0 = no limit

  const THINKING_PHRASES     = (() => {
    const custom = config.THINKING_PHRASES;
    return custom.length ? custom : [
      'Still thinking.',
      '[thoughtful] Hmm, give me a moment.',
      'Almost there, bear with me.',
      "This one's taking a bit. Hang tight.",
      'Just a little longer.',
      "Hey {name}, I'm still working on that. I didn't forget about you.",
      'Still on it, {name}. Thanks for your patience.',
    ];
  })();

  // Resolved against this file, not the working directory, so running Luna
  // from elsewhere still finds it.
  const CHIME_PATH = path.join(__dirname, 'chime.mp3');

  // Thinking limit. The LLM's own timeouts (answer-llm.js) can't catch a model
  // that keeps reasoning: reasoning streams, so the request is never idle. One question spent over
  // seven minutes (3,210 reasoning tokens) before its first word. If, before the
  // answer starts, the model has spent LLM_THINK_LIMIT_MS actually *reasoning*,
  // the request is cancelled and asked again with reasoning off, which answers
  // in seconds. 0 disables.
  //
  // Only reasoning counts — LM Studio marks it with reasoning.start/.end events.
  // Searching and reading the results do not: a searched question can spend a
  // minute on those alone (results are read at ~90 tokens/s on this hardware),
  // and counting them cancelled healthy searches and redid them from scratch.
  const LLM_THINK_LIMIT_MS = config.LLM_THINK_LIMIT_MS;
  const QUICK_ANSWER_PHRASES = (() => {
    const custom = config.QUICK_ANSWER_PHRASES;
    return custom.length ? custom : [
      "Sorry, I was overthinking that one. Here's the quick answer.",
      'Okay, let me give you the short version.',
    ];
  })();

  // ─── From utterance to question ──────────────────────────────────────────────

  // Processing a speaker's utterance right now: a second one waits its turn.
  const processingUsers = new Set();

  async function processUtterance(pcm, userId, connection, channel, wakeDetected = false, wakeCandidate = false) {
    if (processingUsers.has(userId)) {
      console.warn(`[${nameOf(userId)}] utterance dropped — previous one still being processed`);
      return;
    }
    processingUsers.add(userId);

    const t0 = Date.now(); // timing: clock starts when the utterance is flushed

    try {
      const transcript = await whisper.transcribe(pcm);
      console.log(`[${nameOf(userId)}] [timing] Whisper done: ${Date.now() - t0}ms`);
      await handleTranscript(transcript, userId, connection, channel, t0, { wakeDetected, wakeCandidate });
    } catch (err) {
      console.error(`[${nameOf(userId)}] Error processing utterance:`, err);
    } finally {
      processingUsers.delete(userId);
    }
  }

  // A "hey Luna" the wake-word model missed, which Whisper heard in the
  // rejected utterance (wake-backup.js, WAKE_WHISPER_BACKUP). Answered as if
  // the model had detected it (the question is what follows "hey Luna") — unless the person has been answered again since (they said
  // it again and the model caught it this time), or is being answered now.
  const lastAskedAt = new Map();   // userId -> when their last question was accepted
  async function answerMissedWake(transcript, userId, connection, channel, heardAt) {
    if (processingUsers.has(userId) || (lastAskedAt.get(userId) || 0) > heardAt) {
      console.log(`[${nameOf(userId)}] [wake] a missed "hey Luna" was caught, but they've asked again since — not answering it twice`);
      return;
    }
    processingUsers.add(userId);
    try {
      await handleTranscript(transcript, userId, connection, channel, Date.now(), { wakeDetected: true });
    } catch (err) {
      console.error(`[${nameOf(userId)}] Error answering a missed wake word:`, err);
    } finally {
      processingUsers.delete(userId);
    }
  }

  // After transcription: noise, the wake word, a bare "hey Luna", or a question.
  async function handleTranscript(transcript, userId, connection, channel, t0, { wakeDetected = false, wakeCandidate = false } = {}) {
    if (!transcript) return;
    // Noise, not words ("[BLANK_AUDIO]", "(coughs)", "Um."): nothing to answer.
    if (isJunkTranscript(transcript)) {
      console.log(`[${nameOf(userId)}] heard no words (${JSON.stringify(transcript.slice(0, 40))}) — nothing to answer`);
      return;
    }

    // The question: the wake phrase removed, or nothing if a candidate turns
    // out to have no "Luna" in it (see confirmWake in voice-input.js).
    const confirmed = confirmWake(transcript, { detected: wakeDetected, candidate: wakeCandidate });
    if (!confirmed.accepted) {
      if (wakeCandidate) {
        // What Whisper heard where "hey Luna" should be, so a mishearing
        // ("hey Lina") shows up: the near-miss words if there are any, else
        // the first three words — never the rest of what they said.
        const near = nearWakePhrase(transcript);
        const words = transcript.trim().split(/\s+/);
        const heard = near || words.slice(0, 3).join(' ');
        console.log(`[${nameOf(userId)}] [oww] wake candidate rejected — ${confirmed.reason} ` +
          `(${words.length} words; ${near ? 'near miss' : 'began'} "${heard}")`);
        wakeLog.record('rejected', userId, { reason: confirmed.reason, heard, ...(near && { near: true }) });
        if (near) wakeLog.record('near-miss', userId, { heard: near });
      }
      return;
    }
    if (wakeCandidate) {
      console.log(`[${nameOf(userId)}] [oww] wake candidate confirmed by Whisper`);
      wakeLog.record('confirmed', userId);
    }
    const query = confirmed.query;

    // Only "hey Luna", even after waiting for more: ask what they wanted.
    if (WAKE_FOLLOWUP_MS > 0 && isBareWake(transcript)) {
      askForQuestion(userId, connection);
      return;
    }

    console.log(`[${nameOf(userId)}] Query:`, query);
    lastAskedAt.set(userId, Date.now());
    await handleQuery(query, connection, channel, t0, userId);
  }

  // "Hey smakus, I didn't catch that. Did you mean to ask me something?" — then
  // that speaker's next words, if they start within WAKE_FOLLOWUP_MS of her
  // finishing, are taken as the question without the wake word. (Until she has
  // finished, the window stays open, so an early answer still counts.)
  function askForQuestion(userId, connection) {
    const name = speakableName(session.channel?.members?.get(userId)?.displayName);
    const fitting = REPROMPTS.filter(p => p.includes('{name}') === Boolean(name));
    const text = fillPhrase(fitting.length ? fitting : REPROMPTS, { name });
    console.log(`[${nameOf(userId)}] only "hey Luna" — asking: "${text}"`);
    const expect = ms => expectQuestion(userId, ms, 'the question after "did you mean to ask me something?"');
    expect(60000);
    playback.say(text, { connection, userId, generation: playback.interrupt(userId), then: () => expect(WAKE_FOLLOWUP_MS) });
  }

  // ─── Answering ───────────────────────────────────────────────────────────────

  // ─── Answering a question ─────────────────────────────────────────────────
  //
  // handleQuery() answers one question out loud:
  //   answerFixed()        music commands, smakbot's answers and "leave",
  //                        without the LLM
  //   createAsides()       what she says and shows while the answer is coming:
  //                        the status message, the search heads-up, fillers
  //   createSpokenReply()  the answer's one place in the playback queue
  //   runPass()            one LLM request, filtered and spoken
  //   nextPass()           whether and how to ask again (answer-retry.js)
  // and after the answer: the music follow-up, or "Sorry, I lost my train of
  // thought."

  // Music commands, "what song is this?", top songs, "leave": answered at once,
  // before the LLM. Resolves to true when it answered.
  // If smakbot then can't play what was asked (smakbot-replies.js), she says so
  // to this speaker, after whatever of theirs is already queued.
  function reportTo(connection, userId) {
    return line => {
      console.log(`[${nameOf(userId)}] [music] ${line}`);
      playback.say(line, { connection, userId, generation: playback.generationOf(userId) ?? playback.nextGeneration(userId),
                           wanted: () => session.connection === connection, cache: false });
    };
  }

  async function answerFixed(what, { connection, channel, userId }) {
    const guildId = session.channel?.guild?.id || '';
    if (what.type === 'music') {
      // Supersede this speaker's own pending audio BEFORE the chime. A
      // VoiceConnection has exactly one subscription, and playback.playSound() creates its
      // own player and subscribes — so an unconditional chime detaches whatever
      // sentence is mid-playback, including another speaker's.
      const musicGeneration = playback.interrupt(userId);
      if (!playback.busy) {
        playback.playSound(CHIME_PATH, connection).catch(() => {});
      }
      const ack = await actions.musicCommand(what, { channel, guildId, userId, report: reportTo(connection, userId) });
      if (ack) playback.say(ack, { connection, userId, generation: musicGeneration, cache: !!what.command.fixedAck });
      return true;
    }

    // "What song is this?", "what are our / my top songs?": answered from
    // smakbot, like a command, not played. (Without a MUSIC_STATUS_URL they go
    // to the LLM like any question.)
    if ((what.type === 'now-playing' || what.type === 'top-songs') && nowPlaying?.enabled) {
      const generation = playback.interrupt(userId);
      if (!playback.busy) playback.playSound(CHIME_PATH, connection).catch(() => {});
      const text = await actions.fixedAnswer(what, { guildId, userId });
      console.log(`[${nameOf(userId)}] [music] ${what.type === 'now-playing' ? 'now playing' : 'top songs'} → "${text}"`);
      playback.say(text, { connection, userId, generation, cache: false });
      return true;
    }

    // "Leave", "go away", "bye": a goodbye, then out — before the LLM, like the
    // music commands. (Wordier requests reach the LLM's leave_channel tool.)
    if (what.type === 'leave') {
      playback.say(fillPhrase(LEAVE_PHRASES, {}), { connection, userId, generation: playback.interrupt(userId),
                                                    then: () => leave(userId) });
      return true;
    }
    return false;
  }

  // What she says and shows while an answer is coming. waiting() is true until
  // the answer's first sentence.
  //   sayAside(tag, phrase, wanted)  a one-off line tied to this question
  //   announceSearch()               the search heads-up, once
  //   startFillers() / stopFillers() "still thinking" fillers
  //   clearStatus()                  removes the "Luna is thinking…" message
  function createAsides({ connection, channel, userId, generation, askerName, waiting }) {
    // Not awaited: posting (and later deleting) this message are Discord round
    // trips of 100-300 ms each, and both used to sit directly in front of the
    // LLM request and the first sentence's TTS.
    const statusMsg = channel.send('🤔 *Luna is thinking...*').catch(() => null);
    let statusCleared = false;
    const clearStatus = () => {
      if (statusCleared) return;
      statusCleared = true;
      statusMsg.then(m => m && m.delete()).catch(() => {});
    };

    // A one-off line tied to this question — the search heads-up and the
    // "still thinking" fillers. Each is its own queue entry, ahead of the
    // answer's: making it the answer's first sentence would enqueue the answer
    // immediately, and that entry would then hold the shared queue for the whole
    // wait, blocking other speakers. Same generation as the answer, so a barge-in
    // skips it too, as does `wanted()` turning false while it waits.
    const sayAside = (tag, phrase, wanted = () => true) => {
      console.log(`[${nameOf(userId)}] [${tag}] "${phrase}"`);
      playback.queue(async () => {
        if (!wanted()) return;
        const pt = await fetchTTS(phrase, { cache: true });
        if (!pt) return;
        if (!wanted() || !playback.isCurrent(userId, generation)) { pt.destroy(); return; }
        await playback.play(pt, connection);
      }, userId, generation);
    };

    // Search heads-up, said when the model actually starts a web search (its
    // first tool call), once per question. Predicting it from keywords before
    // the request announced searches that never happened and missed ones that
    // did; this way it is heard if and only if Luna really is searching.
    let searchAnnounced = false;
    const announceSearch = () => {
      if (searchAnnounced) return;
      searchAnnounced = true;
      if (!statusCleared) {
        statusMsg.then(m => m && !statusCleared && m.edit('🔍 *Luna is searching the web...*')).catch(() => {});
      }
      // Skipped if the answer has already started: queued behind it, it would
      // only play once the answer had finished.
      if (ANNOUNCE_SEARCH) sayAside('search', fillPhrase(SEARCH_PHRASES, {}), waiting);
    };

    // "Still thinking" fillers while no answer has started. Each pass through
    // the phrases is freshly shuffled, so nothing repeats until every phrase
    // has been used, and never twice in a row across passes.
    let answerStarted = false;
    let fillerTimer   = null;
    let fillersSaid   = 0;
    const usable = THINKING_PHRASES.filter(p => askerName || !p.includes('{name}'));
    let deck = [];
    let lastFiller = null;
    const nextFiller = () => {
      if (!deck.length) {
        deck = shuffle(usable);
        if (deck.length > 1 && deck[0] === lastFiller) deck.push(deck.shift());
      }
      return (lastFiller = deck.shift());
    };
    const stopFillers = () => {
      answerStarted = true;
      clearTimeout(fillerTimer);
    };
    const startFillers = () => {
      if (!ANNOUNCE_THINKING || !usable.length) return;
      if (THINKING_MAX > 0 && fillersSaid >= THINKING_MAX) return;
      const [lo, hi] = THINKING_WAITS[Math.min(fillersSaid, THINKING_WAITS.length - 1)];
      const wait = lo + Math.random() * (hi - lo);
      fillerTimer = setTimeout(() => {
        if (answerStarted || !playback.isCurrent(userId, generation)) return;
        fillersSaid++;
        // The wait is in the log tag ("[thinking +17.3s]"), so the spacing can
        // be checked from the logs.
        sayAside(`thinking +${(wait / 1000).toFixed(1)}s`,
          nextFiller().replaceAll('{name}', askerName), () => !answerStarted);
        startFillers();
      }, wait);
    };

    return { sayAside, announceSearch, startFillers, stopFillers, clearStatus };
  }

  // The answer's place in the playback queue.
  //   add(sentence)  queue a sentence to be said
  //   size           sentences added so far
  //   finish()       no more sentences. MUST run on every path (see below)
  //
  // ONE entry goes on the global chain for the whole response, not one per
  // sentence. With per-sentence entries two speakers' answers braid together
  // — A1, B1, A2, B2 — which is worse than the bug this design replaced.
  //
  // TTS for each sentence is requested as soon as it is within TTS_LOOKAHEAD
  // of playback (see voice-playback.js), so synthesis still overlaps playback.
  // Only playback order is serialised.
  function createSpokenReply({ connection, userId, generation, t0 }) {
    const response = playback.startResponse(userId);
    let streamDone = false;
    let wake       = null;    // resolver signalling "more sentences available"
    const signal = () => { if (wake) { wake(); wake = null; } };

    // Enqueued LAZILY, on the first sentence — never at query time.
    //
    // The entry parks at the head of the shared chain while it waits for more
    // sentences. Enqueuing it up front would therefore hold that head for the
    // entire LLM generation (up to LM_TIMEOUT_MS) while producing no
    // audio at all, blocking every other speaker. Ordering is unaffected: the
    // chain still serialises whole responses, just from first audio rather than
    // from first keystroke.
    let queued = false;
    const ensureQueued = () => {
      if (queued) return;
      queued = true;

      playback.queue(async () => {
        let i = 0;
        let firstAudio = true;

        try {
          while (true) {
            if (i < response.size) {
              if (!playback.isCurrent(userId, generation)) return;

              const passThrough = await response.take(i++);

              // Re-check AFTER the await: a barge-in can land while TTS is still
              // rendering, and without this the superseded sentence plays anyway.
              if (!playback.isCurrent(userId, generation)) {
                passThrough?.destroy();
                return;
              }

              if (passThrough) {
                if (firstAudio) {
                  firstAudio = false;
                  console.log(`[${nameOf(userId)}] [timing] First audio start: ${Date.now() - t0}ms`);
                }
                await playback.play(passThrough, connection);
              }
            } else if (streamDone) {
              return;
            } else {
              await new Promise(r => { wake = r; });
            }
          }
        } finally {
          playback.finishResponse(userId, response);
        }
      }, userId, generation);
    };

    return {
      add(sentence) {
        ensureQueued();
        response.add(sentence);
        signal();
      },
      get size() { return response.size; },
      // The queue entry above parks on `wake`, and if it is never released it
      // blocks the global playback chain for every speaker, forever.
      finish() {
        streamDone = true;
        signal();
        // Never queued (no sentence, or superseded first): nothing will consume it.
        if (!queued) playback.finishResponse(userId, response);
      },
    };
  }

  async function handleQuery(query, connection, channel, t0 = Date.now(), userId = 'unknown') {
    const what = route(query, { voice: true, tools: config.LLM_TOOLS, streamChannel: name => somafm?.lookup(name), log: line => console.log(`[${nameOf(userId)}] ${line}`) });
    if (await answerFixed(what, { connection, channel, userId })) return;

    // Supersede only this speaker's own pending response. Anyone else's queued
    // sentences survive and play in turn.
    const myGeneration = playback.interrupt(userId);
    const superseded = () => !playback.isCurrent(userId, myGeneration);
    const askerName = speakableName(session.channel?.members?.get(userId)?.displayName);

    // Fire chime (don't await — let it play while we fetch the LLM response).
    //
    // Skipped while audio is already playing. playback.playSound() creates its own
    // AudioPlayer and calls connection.subscribe(), and a VoiceConnection has
    // exactly one subscription — so an unconditional chime silently detached
    // whichever sentence was mid-playback. With several people in a channel that
    // presented as Luna's answers being randomly truncated.
    if (!playback.busy) {
      playback.playSound(CHIME_PATH, connection).catch(() => {});
    }

    // State across the passes (see answer-retry.js).
    let firstSentence    = true;          // nothing said yet
    let reasoning        = llm.reasoning;
    // Whether the model is offered the web search tool. It decides itself
    // whether to use it; a question it tried to search without the tool is
    // asked again with it.
    let useSearch        = llm.offerSearch(query);
    let reasoningRetried = false;
    let freshRetried     = false;
    let brokeDown        = false;         // the last pass's answer broke down
    let context          = '';
    let leaveAfterAnswer = false;         // the LLM called leave_channel
    let musicCalled      = false;         // the LLM called a music tool
    let spoken           = '';            // what was said, for the music follow-up
    // Search results seen so far (tool_call.success), so a quick-answer retry
    // can answer from them instead of searching all over again.
    const searchCalls = [];
    // This pass: whether it searched, and how much was said after the search.
    let searchedThisPass = false;
    let saidAfterSearch  = 0;

    const asides = createAsides({ connection, channel, userId, generation: myGeneration, askerName,
                                  waiting: () => firstSentence });
    asides.startFillers();
    const reply = createSpokenReply({ connection, userId, generation: myGeneration, t0 });

    const speak = sentence => {
      console.log('Luna sentence:', sentence);
      spoken += ' ' + sentence;
      saidAfterSearch++;
      if (firstSentence) {
        firstSentence = false;
        console.log(`[timing] First LLM sentence: ${Date.now() - t0}ms`);
        asides.clearStatus();
        asides.stopFillers();
      }
      reply.add(sentence);
    };

    const fromSearchResults = () => 'Web search results already found for this question (answer from these; do not search again):\n' +
      condenseSearchResults(searchCalls);

    // One LLM request: its answer filtered and spoken. Resolves to what it did.
    const runPass = async () => {
      let fakeToolCall = false;
      searchedThisPass = false;
      saidAfterSearch  = 0;
      // Search may have been paused by an earlier pass of this question.
      if (useSearch && llm.searchPaused()) useSearch = false;
      const cancel = new AbortController();
      playback.trackRequest(userId, cancel);
      // Reasoning clock: runs only between reasoning.start and reasoning.end,
      // so time spent searching and reading results is not counted.
      let thinkLimitHit = false;
      let thinkTimer    = null;
      let reasonedMs    = 0;
      let reasoningAt   = 0;
      const limitActive = () => LLM_THINK_LIMIT_MS > 0 && reasoning !== 'off' && firstSentence;
      // What of the answer gets said is the answer filter's job (see
      // answer-filter.js). Reasoning-off passes that may search hold
      // everything until the end: without reasoning the model narrates its
      // way through searches. (Only those: holding every answer until it is
      // complete would delay all of them.)
      const filter = createAnswerFilter({
        reasoning: reasoning !== 'off',
        holdUntilEnd: reasoningRetried && useSearch,
        speak,
        drop: (kind, text) => console.log(`[${nameOf(userId)}] [LLM] dropped ${{
          narration: 'narration before a search',
          planning:  'its plan, written as the answer',
        }[kind] || 'reasoning that leaked into the answer'} (not spoken): ${text.slice(0, 160)}`),
        cleaned: raw => console.log(`[${nameOf(userId)}] [LLM] cleaned up for speech; as written: ${JSON.stringify(raw.slice(0, 200))}`),
      });
      const onEvent = e => {
        if (e.type === 'reasoning.start' && !reasoningAt) {
          reasoningAt = Date.now();
          if (limitActive()) {
            thinkTimer = setTimeout(() => {
              thinkLimitHit = true;
              cancel.abort(new DOMException(`no answer after ${LLM_THINK_LIMIT_MS / 1000}s of reasoning`, 'AbortError'));
            }, Math.max(0, LLM_THINK_LIMIT_MS - reasonedMs));
          }
        } else if (e.type === 'reasoning.end' && reasoningAt) {
          reasonedMs += Date.now() - reasoningAt;
          reasoningAt = 0;
          clearTimeout(thinkTimer);
        }
        filter.event(e);
      };
      // What the model's tool calls mean (read in answer-llm.js, acted on in
      // actions.js). A search is announced and handled as a search.
      const tools = actions.toolHandler({ channel, userId, report: reportTo(connection, userId),
        // Asked by voice: the picture goes in the text channel.
        onPicture: (picture, pictureQuery) => {
          if (!channel?.send) return;
          picture.then(p => p && channel.send({
            content: `📷 ${pictureQuery} (for ${askerName || nameOf(userId)})`,
            files: [{ attachment: p.buffer, name: p.name }], allowedMentions: { parse: [] },
          })).catch(err => console.warn(`[image] posting failed: ${err.message}`));
        },
        onLeave: () => {
          console.log(`[${nameOf(userId)}] [voice] the LLM called leave_channel — leaving after the reply`);
          leaveAfterAnswer = true;
        },
        onOther: t => {
          if (t.type === 'search') {
            searchedThisPass = true;
            saidAfterSearch  = 0;
            asides.announceSearch();
            filter.event({ type: 'tool_call.start' });
          } else if (t.type === 'search-result') {
            searchCalls.push({ query: t.query, output: t.output });
          }
        },
      });
      const onTool = t => {
        tools.onTool(t);
        if (tools.musicCalled()) musicCalled = true;
      };

      try {
        const extraSystem = reasoningRetried ? QUICK_PROMPT : '';
        for await (const sentence of llm.stream(query, { userId, useSearch, reasoning, signal: cancel.signal, onEvent, onTool,
                                                         context, extraSystem, speaker: config.LM_USE_NAMES ? askerName : '' })) {
          // Abort only if THIS speaker asked something newer mid-stream.
          if (superseded()) break;
          const verdict = filter.text(sentence);
          // A tool call written out as text — the model wanted to search but
          // had no search tool. Never spoken; stop this pass and ask again
          // with search on.
          if (verdict === 'tool-call-as-text') {
            fakeToolCall = true;
            console.warn(`[${nameOf(userId)}] [LLM] model wrote a tool call as text (not spoken): ${sentence.replace(/\s+/g, ' ').slice(0, 120)}`);
            break;
          }
          // The answer has started: the thinking limit no longer applies.
          if (verdict === 'ok') clearTimeout(thinkTimer);
        }
        // Whatever is still held was answer. (Not after a tool call written
        // as text: what came before it is narration.)
        if (!superseded() && !fakeToolCall) filter.end();
      } catch (err) {
        // The thinking limit is a planned cancel; anything else (including a
        // supersede) is handled by handleQuery.
        if (!thinkLimitHit || superseded()) throw err;
      } finally {
        clearTimeout(thinkTimer);
        playback.untrackRequest(userId, cancel);
      }
      return { fakeToolCall, thinkLimitHit };
    };

    // The answer said music was queued but no music tool was called: one
    // quiet follow-up (actions.js), cancelled like the answer by a barge-in.
    const musicFollowUp = async () => {
      const cancel = new AbortController();
      playback.trackRequest(userId, cancel);
      try {
        await actions.musicFollowUp({ answer: spoken, musicCalled, channel, userId, log: `[${nameOf(userId)}] [LLM]`, report: reportTo(connection, userId),
                                      stream: { reasoning: 'off', signal: cancel.signal }, stop: superseded });
      } finally {
        playback.untrackRequest(userId, cancel);
      }
    };

    try {
      for (;;) {
        const { fakeToolCall, thinkLimitHit } = await runPass();
        if (superseded()) break;
        const next = nextPass({ answered: !firstSentence, fakeToolCall, thinkLimitHit, searched: searchedThisPass,
                                saidAfterSearch, useSearch, canSearch: llm.canSearch(), reasoningOff: reasoning === 'off',
                                reasoningRetried, freshRetried });
        if (next.step === 'search') {
          console.warn(`[${nameOf(userId)}] [LLM] model tried to search without the search tool — asking again with web search`);
          useSearch = true;
          continue;
        }
        brokeDown = next.brokeDown;
        if (next.step === 'done') break;
        if (next.step === 'fresh') {
          freshRetried = true;
          llm.forgetConversation(userId);
          if (searchCalls.length) {
            context = fromSearchResults();
            useSearch = false;
          }
          console.warn(`[${nameOf(userId)}] [LLM] answer broke down (${fakeToolCall ? 'a tool call written as text' : 'no words'}) — ` +
            `asking again in a fresh conversation${searchCalls.length ? `, with the ${searchCalls.length} search result set(s) already found` : ''}`);
          continue;
        }
        // 'quick': reasoning off.
        if (thinkLimitHit) {
          console.warn(`[${nameOf(userId)}] [LLM] no answer after ${LLM_THINK_LIMIT_MS / 1000}s of reasoning — asking again with reasoning off`);
          asides.sayAside('quick', fillPhrase(QUICK_ANSWER_PHRASES, {}), () => firstSentence);
        } else {
          console.warn(`[${nameOf(userId)}] [LLM] answer had ${fakeToolCall ? 'only a tool call written as text' : 'no words'} — asking again with reasoning off`);
        }
        reasoning = 'off';
        reasoningRetried = true;
        if (searchCalls.length) {
          // Answer from what was already found: searching again redid minutes
          // of work, and a reasoning-off model narrates its way through searches.
          context = fromSearchResults();
          useSearch = false;
          console.log(`[${nameOf(userId)}] [LLM] quick answer reuses ${searchCalls.length} search result set(s); search not offered again`);
        }
      }

      if (!superseded() && !firstSentence && !brokeDown) await musicFollowUp();

      if ((firstSentence || brokeDown) && !superseded()) {
        asides.stopFillers();
        reply.add('Sorry, I lost my train of thought.');
      }
    } catch (err) {
      asides.stopFillers();
      if (superseded()) {
        // Barge-in or a newer question: the cancel is the point, not an error.
        console.log(`[${nameOf(userId)}] previous question cancelled`);
      } else {
        console.error('handleQuery error:', err.message);
        // Only when nothing has been said yet. After part of an answer has
        // played, a tacked-on "I had trouble processing that." makes a merely
        // truncated answer sound like a failure.
        if (reply.size === 0) {
          reply.add(err.name === 'TimeoutError'
            ? 'Sorry, that took too long to work out.'
            : 'I had trouble processing that.');
        }
      }
    } finally {
      asides.clearStatus();
      asides.stopFillers();
      // MUST run on every path (see createSpokenReply).
      reply.finish();
      // Queued behind the answer, so she leaves once her goodbye has played.
      if (leaveAfterAnswer && !superseded()) playback.queue(async () => leave(userId), userId, myGeneration);
    }
  }


  // A speaker's request never returned (voice-listen.js gave up on it): let
  // their next utterance through.
  const release = userId => processingUsers.delete(userId);

  return {
    onUtterance: processUtterance, answer: handleQuery, release, answerMissedWake,
    // The parsed settings, for the tests.
    settings: { thinking: { waits: THINKING_WAITS, cap: THINKING_MAX }, thinkLimit: LLM_THINK_LIMIT_MS },
  };
}

module.exports = { createVoiceAnswerer };
