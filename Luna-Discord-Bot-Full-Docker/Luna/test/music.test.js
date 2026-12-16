// Music with smakbot: the LLM's music tools, polite commands, "adding … to the queue", the music follow-up, now playing, top songs and requests.
// Run: npm test   (see docs/DEVELOPMENT.md)
const { assert, boot, ok, sse, BUILTIN, setup, TOOL, FILL, T, isFiller, fillersIn, reasoningDeltas, searchPhase, tavily, found, msg, searched, FAKE, wakeRig, bareRig, MUSIC_CALL, NP, QUEUE, textRig, TOP, MINE, IMG_CALL, PICS, SAY, inVoice, daveSetup, loudChunk, fakeDave, voicecheck } = require('./helpers');
const keepAlive = setInterval(() => {}, 1000);

(async () => {
  console.log('music tools (LLM → smakbot)');
  { const H = await setup({ LLM_TOOLS: 'true' });
    assert.ok(H.S.logs.some(l => /\[tools\] play_music, play_top_songs, skip_song, pause_music, resume_music, stop_music, remove_from_queue, stream_radio, get_music_queue, list_streams, list_top_streams, list_top_songs, list_top_requesters, post_image, leave_channel, say_in_voice offered to the LLM as mcp\/luna/.test(l)) && H.S.mcpPort === 8895);
    H.S.llmRequests.length = 0; H.S.llmScript = [...sse('Sure thing!'), ...MUSIC_CALL('play_music', { query: 'chill lo-fi' }), ...sse('Coming right up.')];
    await H.T.handleQuery('put on something chill', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(200);
    assert.deepStrictEqual(H.S.llmRequests[0].integrations.map(i => i.id || i.server_label), ['tavily', 'mcp/luna'], 'search and the music tools');
    assert.ok(H.S.llmRequests[0].integrations.some(i => i.id === 'mcp/luna' && i.allowed_tools.includes('play_music')));
    assert.ok(H.S.sends.includes('!summon') && H.S.sends.includes('!play chill lo-fi'), H.S.sends.join(' | '));
    assert.ok(H.S.sends.indexOf('!summon') < H.S.sends.indexOf('!play chill lo-fi'));
    const said = H.S.tts.map(t => t.text);
    assert.deepStrictEqual(said, ['Sure thing!', 'Coming right up.'], 'no search heads-up; what she said before the call is kept');
    assert.ok(!H.S.sends.some(m => /searching the web/.test(m)));
    assert.ok(H.S.logs.some(l => /\[u1\] \[music\] the LLM called play_music \{"query":"chill lo-fi"\}/.test(l)));
    ok('"put on something chill" → the LLM calls play_music → !summon, !play chill lo-fi; no search heads-up; her words around it spoken'); }
  { const H = await setup({ LLM_TOOLS: 'true' }); H.S.llmScript = [...MUSIC_CALL('skip_song', {}), ...sse('Skipping it.')];
    await H.T.handleQuery('next one please', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(150);
    assert.ok(H.S.sends.includes('!skip') && !H.S.sends.includes('!summon')); ok('skip_song → !skip, no summon'); }
  { const H = await setup({ LLM_TOOLS: 'true' }); H.S.llmScript = [[50, null], ...TOOL, [50, null], ...sse('It is sunny.')];
    await H.T.handleQuery("what's the weather", H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(150);
    assert.ok(BUILTIN.includes(H.S.tts[0].text) && H.S.sends.includes('edit:🔍 *Luna is searching the web...*') && !H.S.sends.some(m => m.startsWith('!')));
    ok('a web search next to the music tools is still announced as a search; no smakbot command'); }
  { const H = await setup({ LLM_TOOLS: 'true' }); H.S.lunaDown = true; H.S.llmRequests.length = 0; H.S.llmScript = sse('Hello.');
    await H.T.handleQuery('hi', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(150);
    assert.deepStrictEqual(H.S.tts.map(t => t.text), ['Hello.']);
    assert.ok(H.S.logs.some(l => /\[tools\] LM Studio can't use Luna's tools .* Is "luna" in LM Studio's mcp.json\?/.test(l)));
    assert.ok(H.S.llmRequests.at(-1).integrations?.every(i => i.id !== 'mcp/luna') ?? true, 'retried without them');
    H.S.llmRequests.length = 0; await H.T.handleQuery('hi again', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(150);
    assert.ok(H.S.llmRequests.every(r => !(r.integrations || []).some(i => i.id === 'mcp/luna')), 'left out while paused');
    ok('LM Studio can\'t reach the music tools → answered without them, warned once, left out for a while'); }
  { const H = await setup({ LLM_TOOLS: 'false' }); H.S.llmRequests.length = 0; H.S.llmScript = sse('Hi.');
    await H.T.handleQuery('hi', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(100);
    assert.ok(!(H.S.llmRequests[0].integrations || []).some(i => i.id === 'mcp/luna') && !H.S.logs.some(l => /\[tools\]|\[music\]/.test(l)));
    ok('LLM_TOOLS=false → not offered, no server'); }


  console.log('polite commands');
  { const H = await setup({});
    const cmd = q => { const c = H.T.extractSmakbotCommand(q); return c && c.build(c.arg); };
    assert.strictEqual(cmd("can you play Seal, we're never gonna survive."), "!play Seal, we're never gonna survive");
    assert.strictEqual(cmd('Could you please play some jazz for me?'), '!play some jazz');
    assert.strictEqual(cmd('Okay, would you play Bohemian Rhapsody please.'), '!play Bohemian Rhapsody');
    assert.strictEqual(cmd('play Right Now'), '!play Right Now');
    // Quotes go, apostrophes stay, and a period inside the quotes goes too.
    assert.strictEqual(cmd('play the song "Maneater" by Hollow Notes.'), '!play Maneater by Hollow Notes');
    assert.strictEqual(cmd('play "We\'re All Just Dust in the Wind."'), "!play We're All Just Dust in the Wind");
    assert.strictEqual(cmd('can you skip this song?'), '!skip');
    assert.strictEqual(cmd('please stop the music, thanks'), '!stop');
    assert.strictEqual(cmd('play the top 10'), '!playtop 10');
    assert.strictEqual(cmd('can you play the top twenty songs?'), '!playtop 20');
    assert.strictEqual(cmd('play our most played'), '!playtop 10');
    assert.strictEqual(cmd('play the 15 most played tracks'), '!playtop 15');
    assert.strictEqual(cmd('play my favorites'), '!playtop 10');
    assert.strictEqual(cmd('play the top 100'), '!playtop 50');
    assert.strictEqual(cmd('can you play our top three hits?'), '!playtop 3');
    assert.strictEqual(cmd('play our top jams'), '!playtop 10');
    assert.strictEqual(cmd('play my 5 most played jams'), '!playtop 5');
    // Not !playtop, and not a search either: they need picking, so the LLM (see the "need picking" tests).
    for (const q of ['play greatest hits', 'play the top 10 songs of 1985']) assert.strictEqual(cmd(q), null, q);
    for (const q of ['pause.', 'pause the music', 'can you pause the song for a sec?']) assert.strictEqual(cmd(q), '!pause', q);
    for (const q of ['resume', 'unpause', 'un-pause the music', 'keep playing']) assert.strictEqual(cmd(q), '!resume', q);
    for (const q of ['pause for effect when you tell the joke', 'resume where we left off in the story']) assert.strictEqual(cmd(q), null, q);
    for (const q of ['play top of the world', 'play favorites']) assert.strictEqual(cmd(q), '!play ' + q.slice(5), q);
    for (const q of ['do you play guitar?', "let's play a game", 'can you play?', 'can you stop talking']) assert.strictEqual(cmd(q), null, q);
    for (const q of ['can you leave?', 'could you please head out', 'you can go now, thanks']) assert.ok(H.T.LEAVE_RE.test(H.T.stripPoliteness(q)), q);
    assert.ok(!H.T.LEAVE_RE.test(H.T.stripPoliteness('can you leave a note?')));
    ok('"can you play …", "could you skip this song", "please stop the music, thanks", "can you leave", "play the top 10" are fixed commands; "play top of the world" is still a song'); }
  { const H = await setup({}); H.S.llmRequests.length = 0;
    await H.T.handleQuery('play the top 5', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.ok(H.S.sends.includes('!summon') && H.S.sends.includes('!playtop 5') && H.S.llmRequests.length === 0, H.S.sends.join(' | '));
    assert.strictEqual(H.S.tts[0].text, 'Okay, playing the top 5.');
    ok('"play the top 5" → !summon, !playtop 5, "Okay, playing the top 5." (no LLM)'); }
  console.log('"adding … to the queue" when music is already playing');
  { const H = await setup({}); H.S.nowPlaying = { playing: true, paused: false, title: 'Seal - Crazy' };
    await H.T.handleQuery('play Kiss From a Rose', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.strictEqual(H.S.tts[0].text, 'Adding Kiss From a Rose to the queue.'); assert.ok(H.S.sends.some(m => m.startsWith('!play Kiss From a Rose')));
    H.S.tts.length = 0; await H.wait(2100);
    await H.T.handleQuery('play the top 5', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.strictEqual(H.S.tts[0].text, 'Adding the top 5 to the queue.');
    ok('smakbot already playing → "Adding Kiss From a Rose to the queue." / "Adding the top 5 to the queue."'); }
  { const H = await setup({}); H.S.nowPlaying = { playing: true, paused: true, title: 'Seal - Crazy' };
    await H.T.handleQuery('play Kiss From a Rose', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.strictEqual(H.S.tts[0].text, 'Adding Kiss From a Rose to the queue.'); ok('paused on a song counts as playing → "adding … to the queue"'); }
  { const H = await setup({}); H.S.nowPlaying = { playing: false };
    await H.T.handleQuery('play Kiss From a Rose', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.strictEqual(H.S.tts[0].text, 'Okay, playing Kiss From a Rose.'); ok('nothing playing → "Okay, playing …", as before'); }
  { const H = await setup({}); H.S.musicDown = true;
    await H.T.handleQuery('play Kiss From a Rose', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.strictEqual(H.S.tts[0].text, 'Okay, playing Kiss From a Rose.'); ok('smakbot\'s status unreachable → "playing", as before'); }
  { const H = await setup({}); H.S.nowPlaying = { playing: true, title: 'Seal - Crazy' };
    await H.T.handleQuery('skip', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.strictEqual(H.S.tts[0].text, 'Skipping.'); assert.ok(!H.S.nowPlayingAsked, 'not asked for other commands');
    ok('"skip" etc. → unchanged, smakbot not asked'); }
  { const H = await setup({}); const id = '189231634736873473'; H.put(id, 'A'); await H.wait(10);
    await H.T.handleQuery('play some jazz', H.S.lastConnection, H.text, Date.now(), id); await H.until(() => H.S.sends.some(m => /^!play /.test(m?.content ?? m)));
    const credited = H.S.sends.find(m => m?.content === `!play some jazz --for=<@${id}>`);
    assert.ok(credited, JSON.stringify(H.S.sends)); assert.deepStrictEqual(credited.allowedMentions, { parse: [] }, 'shown as @name, nobody pinged');
    H.S.sends.length = 0; await H.T.handleQuery('skip', H.S.lastConnection, H.text, Date.now(), id); await H.wait(50);
    assert.ok(H.S.sends.includes('!skip'), 'only songs that are queued are credited');
    const { sendSmakbotCommand } = H.T; const sent = []; const chan = { send: async m => sent.push(m) }; const quiet = { log() {}, error() {} };
    await sendSmakbotCommand(chan, { text: '!playtop 10', summon: true }, { musicBotPresent: true, console: quiet, requesterId: id });
    await sendSmakbotCommand(chan, { text: '!play x', summon: true }, { musicBotPresent: true, console: quiet, requesterId: 'text' });
    assert.deepStrictEqual(sent.map(m => m.content ?? m), [`!playtop 10 --for=<@${id}>`, '!play x']);
    ok('a song asked for by voice → "!play … --for=<@their id>" (shown as @name, no ping), so smakbot credits them; !skip and non-Discord ids untouched'); }
  { const H = await setup({ LLM_TOOLS: 'true' }); H.S.llmScript = [[5, { type: 'tool_call.start' }], [5, { type: 'tool_call.name', tool_name: 'play_top_songs' }],
      [5, { type: 'tool_call.arguments', tool: 'play_top_songs', arguments: { count: 8 } }], [5, { type: 'tool_call.success', tool: 'play_top_songs', arguments: { count: 8 }, output: '[]' }], ...sse('Here come the favourites!')];
    await H.T.handleQuery('put on the usual stuff', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.sends.includes('!playtop 8'));
    ok('the LLM calls play_top_songs {count: 8} → !playtop 8'); }
  { const H = await setup({}); H.S.llmRequests.length = 0;
    await H.T.handleQuery('can you play some jazz?', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(100);
    assert.ok(H.S.sends.includes('!play some jazz') && H.S.llmRequests.length === 0, H.S.sends.join(' | '));
    ok('"can you play some jazz?" → smakbot, no LLM'); }
  { const H = await setup({ LLM_TOOLS: 'true' }); H.S.llmRequests.length = 0; H.S.llmScript = sse('Sure.');
    await H.T.handleQuery('put on something chill', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(100);
    assert.match(H.S.llmRequests[0].system, /You have tools to play, skip or stop music, leave the voice channel and post a picture in the text chat\./);
    ok('the system prompt names the tools offered'); }

  console.log('said music was queued without calling a tool → one follow-up');
  { const { claimsMusic } = require(require('path').join(__dirname, '..', 'llm-tools.js'));
    for (const t of ["Let's get \"Hit the Road Jack\" and \"What'd I Say\" queued up for you, smakus.", "I'll keep them spinning.",
      "Alright, I'll play some Ray Charles for you.", "Coming right up!", "I've cued up three classics.", "Let me queue up a few of his hits."])
      assert.ok(claimsMusic(t), t);
    for (const t of ['Toto\'s top three songs are "Africa", "Rosanna" and "Hold the Line".', 'It is sunny and 72 degrees.',
      'Let me know if you want me to play one.', 'Ray Charles played piano from the age of three.'])
      assert.ok(!claimsMusic(t), t);
    ok('claimsMusic: "queued up", "keep them spinning", "I\'ll play…", "coming right up" are claims; a song list, "let me know if…", "played piano" are not'); }
  { const H = await setup({ LLM_TOOLS: 'true' }); H.S.names = { u1: 'Sam' }; H.put('u1', 'A'); H.S.llmRequests.length = 0;
    H.S.llmScripts = [sse('Let\'s get "Hit the Road Jack" and "What\'d I Say" queued up for you.'),
      [...MUSIC_CALL('play_music', { query: 'Hit the Road Jack Ray Charles' }), ...MUSIC_CALL('play_music', { query: "What'd I Say Ray Charles" }), ...sse('Done.')]];
    await H.T.handleQuery('cue up two Ray Charles songs', H.S.lastConnection, H.text, Date.now(), 'u1');
    await H.until(() => H.S.sends.includes("!play What'd I Say Ray Charles"));
    assert.strictEqual(H.S.llmRequests.length, 2);
    assert.match(H.S.llmRequests[1].input, /your reply above said music was queued or playing, but you called no music tool/);
    assert.ok(H.S.llmRequests[1].prev, 'same conversation');
    assert.ok(H.S.sends.includes('!play Hit the Road Jack Ray Charles'));
    await H.wait(100); assert.ok(!H.S.tts.some(t => t.text === 'Done.'), 'the follow-up is not spoken');
    assert.ok(H.S.logs.some(l => /said music was queued but called no music tool/.test(l)) && H.S.logs.some(l => /music follow-up: 2 music call\(s\) made/.test(l)));
    ok('voice: "…queued up for you" with no tool call → one follow-up in the same conversation; its play_music calls reach smakbot, its words are not spoken'); }
  { const H = await setup({ LLM_TOOLS: 'true' }); H.S.names = { u1: 'Sam' }; H.put('u1', 'A'); H.S.llmRequests.length = 0;
    H.S.llmScripts = [sse("I'm going to play devil's advocate here."), sse('no')];
    await H.T.handleQuery('is pineapple on pizza good?', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(300);
    assert.strictEqual(H.S.llmRequests.length, 2); assert.ok(!H.S.sends.some(m => typeof m === 'string' && m.startsWith('!play')));
    assert.ok(!H.S.tts.some(t => t.text === 'no')); assert.ok(H.S.logs.some(l => /music follow-up: no calls \(no music meant\)/.test(l)));
    ok('a false alarm ("play devil\'s advocate") → the follow-up says no: nothing queued, nothing said'); }
  { const H = await setup({ LLM_TOOLS: 'true' }); H.S.names = { u1: 'Sam' }; H.put('u1', 'A'); H.S.llmRequests.length = 0;
    H.S.llmScript = [...sse('Sure thing!'), ...MUSIC_CALL('play_music', { query: 'chill lo-fi' }), ...sse('Queued up some lo-fi.')];
    await H.T.handleQuery('put on something chill', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(300);
    assert.strictEqual(H.S.llmRequests.length, 1, 'a real call → no follow-up');
    const H2 = await setup({ LLM_TOOLS: 'false' }); H2.S.names = { u1: 'Sam' }; H2.put('u1', 'A'); H2.S.llmRequests.length = 0; H2.S.llmScript = sse("I've queued it up.");
    await H2.T.handleQuery('what should we listen to?', H2.S.lastConnection, H2.text, Date.now(), 'u1'); await H2.wait(300);
    assert.strictEqual(H2.S.llmRequests.length, 1, 'tools off → no follow-up');
    ok('no follow-up when a music tool was called, or when the tools are off'); }

  console.log('music queue (smakbot /queue)');
  { const H = await setup({ LLM_TOOLS: 'true' }); H.S.queue = QUEUE;
    const { Readable } = require('stream');
    const call = async () => { const res = { status: 0, body: '', writeHead(s) { this.status = s; return this; }, end(b = '') { this.body = b; return this; } };
      const req = Readable.from([JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_music_queue', arguments: {} } })]);
      req.url = '/mcp'; req.method = 'POST'; await H.S.mcpHandler(req, res); return JSON.parse(res.body).result.content[0].text; };
    assert.strictEqual(await call(), 'Now playing: Seal - Crazy, requested by smakus (2:19 left of 3:32).\n' +
      '2 songs queued after it, 8:37 in total.\nThe music runs out in about 10:56.\nQueue, in order:\n' +
      '1. Kiss From a Rose (4:48, requested by Luna, starts in 2:19)\n2. Prayer for the Dying (3:49, requested by kenbeans, starts in 7:07)');
    H.S.queue = { ...QUEUE, paused: true, repeat: 'queue', queue: { ...QUEUE.queue, ends_in: null } };
    const looped = await call(); assert.match(looped, /^Paused on: Seal - Crazy/); assert.match(looped, /on repeat, so the music will not run out/);
    assert.ok(!/runs out in/.test(looped));
    const many = Array.from({ length: 20 }, (_, i) => ({ position: i + 1, title: `Song ${i + 1}`, requested_by: null, duration: 3700, starts_in: null }));
    H.S.queue = { ...QUEUE, queue: { count: 60, duration: 222000, ends_in: 222139, unknown_durations: 2, songs: many } };
    const long = await call(); assert.match(long, /60 songs queued after it, 61:40:00 in total \(not counting 2 of unknown length/);
    assert.match(long, /runs out in at least 61:42:19/); assert.match(long, /20\. Song 20 \(1:01:40\)\n…and 40 more\.$/);
    H.S.queue = undefined; assert.strictEqual(await call(), 'Nothing is playing right now.\nNothing is queued after it.');
    H.S.musicDown = true; assert.match(await call(), /could not be reached/);
    H.S.musicDown = false; H.S.llmRequests.length = 0; H.S.llmScript = sse('Two more songs, about eleven minutes.');
    await H.T.handleQuery('how long until the music ends?', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(100);
    assert.ok(H.S.llmRequests[0].integrations.some(i => i.id === 'mcp/luna' && i.allowed_tools.includes('get_music_queue')));
    ok('LLM tool get_music_queue: offered, answers with now playing, count, total, when the music ends and the queue in order; repeat, long queues, empty and unreachable said plainly'); }

  console.log('removing songs from the queue');
  { const H = await setup({ LLM_TOOLS: 'true' });
    const song = (position, title, by) => ({ position, title, requested_by: by, duration: 200, starts_in: null });
    const SONGS = [song(1, 'Kiss From a Rose (Official Video)', 'Luna'), song(2, 'Photograph - Nickelback', 'kenbeans'),
                   song(3, 'Prayer for the Dying', 'smakus'), song(4, 'How You Remind Me - Nickelback', 'kenbeans')];
    // smakbot's queue as it would be after the !remove commands sent so far.
    const queueNow = () => { const songs = SONGS.slice();
      for (const m of H.S.sends) { const n = /^!remove (\d+)$/.exec(m); if (n) songs.splice(Number(n[1]) - 1, 1); }
      const list = songs.map((s, i) => ({ ...s, position: i + 1 }));
      return { ...QUEUE, queue: { ...QUEUE.queue, count: list.length, songs: list } }; };
    Object.defineProperty(H.S, 'queue', { get: queueNow, configurable: true });
    const { Readable } = require('stream');
    const call = async args => { const res = { status: 0, body: '', writeHead(s) { this.status = s; return this; }, end(b = '') { this.body = b; return this; } };
      const req = Readable.from([JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'remove_from_queue', arguments: args } })]);
      req.url = '/mcp'; req.method = 'POST'; await H.S.mcpHandler(req, res); return JSON.parse(res.body).result.content[0].text; };
    assert.strictEqual(await call({ position: 2, title: 'Photograph - Nickelback' }), 'Removing "Photograph - Nickelback" (number 2 in the queue).');
    assert.strictEqual(await call({ position: 2, title: 'Prayer for the Dying' }), 'Removing "Prayer for the Dying" (number 3 in the queue).', 'moved: found by title');
    assert.match(await call({ position: 1, title: 'Bohemian Rhapsody' }), /^"Bohemian Rhapsody" is not in the queue \(any more\), so nothing was removed\. Say so\.$/);
    assert.deepStrictEqual(H.S.sends, [], 'the tool answer alone removes nothing');
    // "remove the Nickelback songs": two calls; the second song has moved up by the time it's removed.
    H.S.llmScript = [...MUSIC_CALL('get_music_queue', {}), ...MUSIC_CALL('remove_from_queue', { position: 2, title: 'Photograph - Nickelback' }),
      ...MUSIC_CALL('remove_from_queue', { position: 4, title: 'How You Remind Me - Nickelback' }), ...sse('Both Nickelback songs are gone.')];
    await H.T.handleQuery('remove the Nickelback songs from the queue', H.S.lastConnection, H.text, Date.now(), 'u1');
    await H.until(() => H.S.sends.filter(m => /^!remove/.test(m)).length === 2, 5000);
    assert.deepStrictEqual(H.S.sends.filter(m => m.startsWith('!')), ['!remove 2', '!remove 3']);
    assert.deepStrictEqual(queueNow().queue.songs.map(s => s.title), ['Kiss From a Rose (Official Video)', 'Prayer for the Dying']);
    assert.ok(H.S.logs.some(l => l.includes('[music] remove_from_queue: "How You Remind Me - Nickelback" #4 (now #3)')), 'logged');
    assert.ok(!H.S.sends.includes('!summon'), 'removing never summons');
    // Gone already → nothing sent.
    const sent = H.S.sends.length; H.S.llmScript = [...MUSIC_CALL('remove_from_queue', { position: 2, title: 'Photograph - Nickelback' }), ...sse('Done.')];
    await H.T.handleQuery('remove photograph', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(400);
    assert.ok(!H.S.sends.slice(sent).some(m => /^!remove/.test(m))); assert.ok(H.S.logs.some(l => /"Photograph - Nickelback" \(#2\) is not in the queue — nothing removed/.test(l)));
    ok('LLM tool remove_from_queue: tells the model what it found; "remove the Nickelback songs" → !remove 2, then !remove 3 (the second song moved up); a song already gone → nothing removed'); }

  console.log('now playing (smakbot)');
  { const H = await setup({}); H.S.nowPlaying = { ...NP, up_next: undefined }; H.S.queue = QUEUE; H.S.llmRequests.length = 0;
    await H.T.handleQuery("what song is this?", H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.strictEqual(H.S.tts[0].text, 'This is Crazy by Seal, requested by smakus. Up next: Kiss From a Rose.');
    assert.strictEqual(H.S.llmRequests.length, 0);
    assert.ok(H.S.queueAsked.length, 'up next comes from /queue');
    ok('"what song is this?" → "This is Crazy by Seal, requested by smakus. Up next: Kiss From a Rose." (no LLM, up next from /queue)'); }
  { const H = await setup({}); H.S.nowPlaying = NP;
    await H.T.handleQuery("what song is this?", H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.strictEqual(H.S.tts[0].text, 'This is Crazy by Seal, requested by smakus.');
    ok('empty queue → no "up next" (the old up_next field is no longer read)'); }
  { const H = await setup({}); H.S.nowPlaying = { playing: false };
    await H.T.handleQuery("what's playing", H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.strictEqual(H.S.tts[0].text, "Nothing's playing right now."); ok('nothing playing → says so'); }
  { const H = await setup({}); H.S.musicDown = true;
    await H.T.handleQuery("what song is this", H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.match(H.S.tts[0].text, /can't reach the music bot/); assert.ok(H.S.logs.some(l => /\[music\] can't reach smakbot/.test(l)));
    ok("smakbot unreachable → says it can't tell, warns in the log"); }
  { const H = await setup({ MUSIC_STATUS_URL: '' }); H.S.llmScript = sse('No idea!'); H.S.llmRequests.length = 0;
    await H.T.handleQuery("what song is this", H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(100);
    assert.strictEqual(H.S.llmRequests.length, 1); assert.ok(!H.S.nowPlayingAsked); ok('MUSIC_STATUS_URL unset → an ordinary question for the LLM'); }
  { const H = await setup({}); H.S.nowPlaying = NP; H.S.llmScript = sse('It is about love.'); H.S.llmRequests.length = 0;
    await H.T.handleQuery("what is this song about?", H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(100);
    assert.match(H.S.llmRequests[0].system, /Music playing in the voice channel now: "Seal - Crazy", artist: Seal, track: Crazy, requested by smakus \(1:13 of 3:32\)\. When someone asks about "this song"/);
    H.S.nowPlaying = { playing: false }; H.S.llmRequests.length = 0; await H.wait(2100);
    await H.T.handleQuery("tell me a joke", H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(100);
    assert.ok(!/Music playing/.test(H.S.llmRequests[0].system));
    ok('"what is this song about?" → the LLM, told what is playing; nothing playing → no music line'); }

  console.log('top songs, read out (smakbot)');
  { const H = await setup({}); const r = q => JSON.stringify(H.T.route(q, { voice: true }));
    for (const [q, want] of [['What are our top songs?', '{"type":"top-songs","count":5}'], ['what are the top 3 hits?', '{"type":"top-songs","count":3}'],
      ['list our top ten', '{"type":"top-songs","count":10}'], ['tell me the 2 most played songs', '{"type":"top-songs","count":2}'],
      ["what's our top song?", '{"type":"top-songs","count":1}'], ['which are our most played jams lately', '{"type":"top-songs","count":5}']])
      assert.strictEqual(r(q), want, q);
    for (const q of ["what's the top song by Queen?", "what's at the top of the charts?"]) assert.strictEqual(r(q), '{"type":"ask"}', q);
    assert.match(r('play our top five songs'), /"!playtop 5"/);
    ok('"what are our top songs?" (and "top 3 hits", "list our top ten", "our top song") → read out; "play our top five" still plays; "top song by Queen" → the LLM'); }
  { const H = await setup({}); H.S.topSongs = TOP; H.S.llmRequests.length = 0;
    await H.T.handleQuery('what are our top 3 songs?', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.strictEqual(H.S.tts[0].text, "Your top 3: One Chain to Rule Them All, 13 plays. Shock My Dog I Can't Stop, 9. Dire Straits - Money For Nothing, 4.");
    assert.ok(H.S.topSongsAsked[0].endsWith('/top-songs?count=3'), H.S.topSongsAsked[0]);
    assert.strictEqual(H.S.llmRequests.length, 0); assert.ok(!H.S.sends.some(m => m.startsWith('!')), 'nothing played'); assert.ok(!H.S.tts[0].cache);
    ok('"what are our top 3 songs?" → "Your top 3: One Chain to Rule Them All, 13 plays. …" from smakbot (no LLM, nothing played, not cached)'); }
  { const H = await setup({}); H.S.topSongs = TOP;
    await H.T.handleQuery("what's our top song?", H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.strictEqual(H.S.tts[0].text, 'Your most played song is One Chain to Rule Them All, 13 plays.'); ok('"what\'s our top song?" → just the one'); }
  { const H = await setup({}); H.S.topSongs = [];
    await H.T.handleQuery('what are our top songs', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.strictEqual(H.S.tts[0].text, 'Nothing has been played enough to count yet.'); ok('no play counts yet → says so'); }
  { const H = await setup({}); H.S.musicDown = true;
    await H.T.handleQuery('what are our top songs', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.match(H.S.tts[0].text, /can't reach the music bot/); ok("smakbot unreachable → says it can't check"); }
  { const H = await textRig(); H.S.topSongs = TOP;
    await H.say('Luna, what are our top 2 hits?'); await H.until(() => H.S.replies.length > 0);
    assert.strictEqual(H.S.replies[0].content, "Your top 2: One Chain to Rule Them All, 13 plays. Shock My Dog I Can't Stop, 9."); assert.strictEqual(H.S.llmRequests.length, 0);
    ok('"Luna, what are our top 2 hits?" in text → answered from smakbot, no LLM'); }
  { const H = await setup({ LLM_TOOLS: 'true' }); H.S.topSongs = TOP;
    const { Readable } = require('stream');
    const call = async body => { const res = { status: 0, body: '', writeHead(s) { this.status = s; return this; }, end(b = '') { this.body = b; return this; } };
      const req = Readable.from([JSON.stringify(body)]); req.url = '/mcp'; req.method = 'POST'; await H.S.mcpHandler(req, res); return JSON.parse(res.body); };
    const list = await call({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.ok(list.result.tools.some(t => t.name === 'list_top_songs'));
    const got = await call({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_top_songs', arguments: { count: 3 } } });
    assert.strictEqual(got.result.content[0].text, 'Most played songs in this server, most first:\n1. One Chain to Rule Them All (13 plays)\n' +
      "2. Shock My Dog I Can't Stop (9 plays)\n3. Dire Straits - Money For Nothing (4 plays)");
    assert.ok(!H.S.sends.some(m => m.startsWith('!')), 'nothing played');
    H.S.llmRequests.length = 0; H.S.llmScript = sse('Yes, Tom Sawyer is fourth.');
    await H.T.handleQuery('is Tom Sawyer in our top ten?', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(100);
    assert.ok(H.S.llmRequests[0].integrations.some(i => i.id === 'mcp/luna' && i.allowed_tools.includes('list_top_songs')));
    ok('LLM tool list_top_songs: offered, answers the model with the list from smakbot, plays nothing ("is Tom Sawyer in our top ten?")'); }
  console.log('"play" requests that need picking go to the LLM');
  { const H = await setup({}); const logs = []; const r = (q, o = {}) => H.T.route(q, { voice: true, log: l => logs.push(l), ...o });
    for (const q of ["play Depeche Mode's top 3 hits", "can you play Depeche Mode's top three hits?", 'play some Depeche Mode songs',
      'play a few songs by Toto', 'play songs by Toto', 'play songs like Radiohead', 'play something like this', "play Madonna's biggest hits",
      'play the best Queen songs', 'play a random song by the Beatles', 'play 5 chill songs', 'play anything by Prince', "play Queen's Greatest Hits",
      "can you play John Fogerty's number one hit?", "play Toto's biggest hit", "play Queen's #1 hit", 'play their most famous song'])
      assert.strictEqual(r(q).type, 'ask', q);
    // Titles that look a bit like requests stay plain searches; "play the top 10" stays !playtop.
    for (const title of ['Songs for the Deaf', 'Songs in the Key of Life', 'Songs from the Big Chair', 'Three Little Birds', '99 Luftballons',
      'Best of You', 'Top of the World', 'Best Song Ever', 'Some Nights', 'Something by the Beatles', 'Silly Love Songs by Wings',
      'Some Velvet Morning', 'More Human Than Human', 'Number One by Nelly', 'Greatest Day', 'One Hit Wonder'])
      assert.strictEqual(r(`play ${title}`).command?.text, `!play ${title}`, title);
    assert.strictEqual(r('play the top 10').command?.text, '!playtop 10');
    assert.strictEqual(r('play our top three hits').command?.text, '!playtop 3');
    assert.ok(logs.some(l => l.includes(`[play-route] LLM picks: "play Depeche Mode's top 3 hits" (matched "top 3 hits")`)), 'reroute logged');
    assert.ok(logs.some(l => l.includes('[play-route] shortcut: "Songs for the Deaf"')), 'shortcut logged');
    // Without the music tools the LLM couldn't play anything: a plain search, as before.
    assert.strictEqual(r("play Depeche Mode's top 3 hits", { tools: false }).command?.text, "!play Depeche Mode's top 3 hits");
    assert.ok(logs.some(l => /\[play-route\] shortcut: "Depeche Mode's top 3 hits" \(would have been the LLM, matched "top 3 hits", but LLM_TOOLS is off\)/.test(l)));
    ok('"play Depeche Mode\'s top 3 hits", "some … songs", "songs by/like …" → the LLM; "Songs for the Deaf", "Three Little Birds", "Best of You" … stay searches; both logged; LLM_TOOLS off → search'); }
  { const H = boot({ LLM_TOOLS: 'true' }); await H.start(); H.S.names = { u1: 'smakus' }; H.put('u1', 'A'); await H.luna('u1');
    H.S.lastConnection.setStatus(H.Status.Ready); await H.wait(150); H.S.sends.length = 0; H.S.llmRequests.length = 0;
    H.S.llmScript = [...MUSIC_CALL('play_music', { query: 'Depeche Mode Enjoy the Silence' }), ...MUSIC_CALL('play_music', { query: 'Depeche Mode Personal Jesus' }),
      ...MUSIC_CALL('play_music', { query: 'Depeche Mode Just Can\'t Get Enough' }), ...sse('Queued three Depeche Mode classics.')];
    await H.T.handleQuery("play Depeche Mode's top 3 hits", H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(300);
    assert.strictEqual(H.S.llmRequests.length, 1, 'asked the LLM');
    assert.ok(H.S.logs.some(l => l.includes(`[smakus] [play-route] LLM picks: "play Depeche Mode's top 3 hits"`)), H.S.logs.filter(l => /play-route/.test(l)).join(' | '));
    assert.ok(!H.S.sends.includes("!play Depeche Mode's top 3 hits"), 'not searched as words');
    for (const q of ['Enjoy the Silence', 'Personal Jesus', "Just Can't Get Enough"]) assert.ok(H.S.sends.includes(`!play Depeche Mode ${q}`), H.S.sends.join(' | '));
    ok('"play Depeche Mode\'s top 3 hits" by voice → the LLM picks → three !play commands, not a search for the words; logged under their name'); }
  console.log("one person's top songs (smakbot request history)");
  { const H = await setup({}); const r = q => JSON.stringify(H.T.route(q, { voice: true }));
    assert.strictEqual(r('what are my top songs?'), '{"type":"top-songs","count":5,"mine":true}');
    assert.strictEqual(r("what's my top song"), '{"type":"top-songs","count":1,"mine":true}');
    assert.strictEqual(r('list my top 3 tracks'), '{"type":"top-songs","count":3,"mine":true}');
    assert.strictEqual(r("what are kenbeans' top songs?"), '{"type":"ask"}');
    ok('"what are my top songs?" → the asker\'s own requests; "kenbeans\' top songs" → the LLM (and its tool)'); }
  { const H = await setup({}); H.S.userTop = { u1: MINE };
    await H.T.handleQuery('what are my top 2 songs?', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.strictEqual(H.S.tts[0].text, 'Your top 2 requests: Neil Young - Heart of Gold, 4 requests. Sledgehammer, 2.');
    assert.match(H.S.topSongsAsked[0], /\/top-songs\?user=u1&count=2$/); assert.strictEqual(H.S.llmRequests.length, 0);
    ok('"what are my top 2 songs?" → smakbot asked by the speaker\'s ID → "Your top 2 requests: …" (no LLM)'); }
  { const H = await setup({}); H.S.userTop = {};
    await H.T.handleQuery("what's my top song", H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.strictEqual(H.S.tts[0].text, "I don't have any song requests from you yet."); ok('no requests from the asker yet → says so'); }
  { const H = await textRig(); H.S.userTop = new Proxy({}, { get: () => MINE });  // whoever the author is
    await H.say('Luna, what are my top songs?'); await H.until(() => H.S.replies.length > 0);
    assert.strictEqual(H.S.replies[0].content, 'Your top 3 requests: Neil Young - Heart of Gold, 4 requests. Sledgehammer, 2. Biko, 1.');
    assert.strictEqual(H.S.llmRequests.length, 0); ok('"Luna, what are my top songs?" in text → the author\'s requests, no LLM'); }
  { const H = await setup({ LLM_TOOLS: 'true', NAME_PRONUNCIATIONS: 'smakus=smackus' }); H.S.userTop = { smakus: MINE }; H.S.userMatches = [];
    const { Readable } = require('stream');
    const call = async args => { const res = { status: 0, body: '', writeHead(s) { this.status = s; return this; }, end(b = '') { this.body = b; return this; } };
      const req = Readable.from([JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_top_songs', arguments: args } })]);
      req.url = '/mcp'; req.method = 'POST'; await H.S.mcpHandler(req, res); return JSON.parse(res.body).result.content[0].text; };
    assert.strictEqual(await call({ count: 2, user: 'Smackus' }), 'Songs smakus requested most, most first:\n1. Neil Young - Heart of Gold (4 requests)\n2. Sledgehammer (2 requests)');
    assert.match(H.S.topSongsAsked.at(-1), /user=smakus&count=2$/);
    assert.strictEqual(await call({ user: 'zork' }), 'Nobody called "zork" is known to the music bot. Say so.');
    H.S.userMatches = ['kenbeans', 'kendra']; assert.strictEqual(await call({ user: 'ken' }), '"ken" could be any of: kenbeans, kendra. Ask which one they mean.');
    H.S.userTop.appa = { user: 'appa', songs: [] }; assert.match(await call({ user: 'appa' }), /^appa hasn't requested any songs/);
    H.S.topSongs = TOP; assert.match(await call({ count: 1 }), /^Most played songs in this server/);
    H.S.musicDown = true; assert.match(await call({ user: 'smakus' }), /could not be reached/);
    assert.ok(!H.S.sends.some(m => m.startsWith('!')), 'nothing played');
    ok('list_top_songs with a user → that person\'s requests (speakable "Smackus" → smakus), unknown / ambiguous / none yet / unreachable said plainly'); }
  { const H = await setup({ LLM_TOOLS: 'true' });
    H.S.requesters = [{ user: 'smakus', requests: 248, songs: 192, top_song: 'One Chain to Rule Them All | Gandalf x Frodo (Lord of the Rings Rap Parody) - WeGoTunes Studio' },
      { user: 'kenbeans', requests: 116, songs: 102, top_song: 'gilette dr disrespect lyrics' }, { user: 'User X', requests: 1, songs: 1, top_song: null }];
    const { Readable } = require('stream');
    const call = async args => { const res = { status: 0, body: '', writeHead(s) { this.status = s; return this; }, end(b = '') { this.body = b; return this; } };
      const req = Readable.from([JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_top_requesters', arguments: args } })]);
      req.url = '/mcp'; req.method = 'POST'; await H.S.mcpHandler(req, res); return JSON.parse(res.body).result.content[0].text; };
    assert.strictEqual(await call({ count: 4 }), 'People who requested the most songs, most first:\n' +
      '1. smakus: 248 requests (192 different songs), most requested: One Chain to Rule Them All\n' +
      '2. kenbeans: 116 requests (102 different songs), most requested: gilette dr disrespect lyrics\n3. User X: 1 request (1 different song)');
    assert.match(H.S.topSongsAsked.at(-1), /\/top-requesters\?count=4$/);
    await call({}); assert.match(H.S.topSongsAsked.at(-1), /count=5$/);
    H.S.requesters = []; assert.match(await call({}), /^Nobody has requested any songs/);
    H.S.musicDown = true; assert.match(await call({}), /could not be reached/);
    H.S.llmRequests.length = 0; H.S.musicDown = false; H.S.llmScript = sse('smakus leads.');
    await H.T.handleQuery('who requests the most songs?', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(100);
    assert.ok(H.S.llmRequests[0].integrations.some(i => i.id === 'mcp/luna' && i.allowed_tools.includes('list_top_requesters')));
    assert.ok(!H.S.sends.some(m => m.startsWith('!')), 'nothing played');
    ok('LLM tool list_top_requesters: offered, ranks people by songs requested with counts and top song (default 5); none yet / unreachable said plainly'); }
  { const H = await textRig({ LLM_TOOLS: 'true' });
    H.S.llmScripts = [sse('Queued up "Africa" by Toto for you!'), [...MUSIC_CALL('play_music', { query: 'Africa Toto' }), ...sse('Done.')]];
    await H.say('Luna, queue up Africa by Toto'); await H.until(() => H.S.sends.includes('!play Africa Toto') && H.S.replies.length > 0);
    await H.wait(50); assert.strictEqual(H.S.replies.length, 1, 'the follow-up posts nothing'); assert.strictEqual(H.S.replies[0].content, 'Queued up "Africa" by Toto for you!');
    ok('text: the same follow-up; its calls reach smakbot, only the first answer is posted'); }
  console.log("smakbot couldn't play it → Luna says so");
  const smakbotError = (H, id, msg) => H.T.client.emit('messageCreate', { author: { bot: true, username: 'smakbot' }, reference: { messageId: id },
    content: '', embeds: [{ title: 'Error', description: '```text\n' + msg + '\n```' }], channel: H.text });
  const postedId = (H, text) => Object.keys(H.S.posted || {}).find(id => H.S.posted[id] === text);
  { const H = await setup(); H.S.tts.length = 0;
    await H.T.handleQuery('play Hydination Theme', H.S.lastConnection, H.text, Date.now(), 'u1');
    await H.until(() => postedId(H, '!play Hydination Theme'));
    await H.until(() => H.S.tts.some(t => /playing Hydination Theme/.test(t.text)));
    smakbotError(H, postedId(H, '!play Hydination Theme'), 'Search returned no results with youtube:search for:  ytsearch:Hydination Theme');
    await H.until(() => H.S.tts.some(t => t.text === "Sorry, smakbot couldn't find Hydination Theme."));
    assert.deepStrictEqual(H.S.tts.map(t => t.text), ['Okay, playing Hydination Theme.', "Sorry, smakbot couldn't find Hydination Theme."]);
    assert.strictEqual(H.S.llmRequests.length, 0);
    ok('voice: "Okay, playing …" at once, then "Sorry, smakbot couldn\'t find …" when smakbot replies that it found nothing'); }
  { const H = await setup(); H.S.tts.length = 0;
    await H.T.handleQuery('play Haida Gwaii National Anthem', H.S.lastConnection, H.text, Date.now(), 'u1');
    await H.until(() => postedId(H, '!play Haida Gwaii National Anthem'));
    const before = H.S.sends.length;
    smakbotError(H, postedId(H, '!play Haida Gwaii National Anthem'), 'The bot is not in a voice channel.\nUse the summon command to bring the bot to your voice channel.');
    await H.until(() => H.S.sends.length >= before + 2);
    assert.deepStrictEqual(H.S.sends.slice(before).map(m => m.content ?? m), ['!summon', '!play Haida Gwaii National Anthem']);
    await H.wait(100); assert.ok(!H.S.tts.some(t => /smakbot/.test(t.text)), 'the retry is silent');
    ok('smakbot dropped from the voice channel → summoned and the command sent again, silently'); }
  { const H = await textRig(); H.S.nowPlaying = { playing: false };
    await H.say('Luna, play Hydination Theme'); await H.until(() => postedId(H, '!play Hydination Theme') && H.S.replies.length > 0);
    smakbotError(H, postedId(H, '!play Hydination Theme'), 'Search returned no results with youtube:search for:  ytsearch:Hydination Theme');
    await H.until(() => H.S.replies.length > 1);
    assert.deepStrictEqual(H.S.replies.map(r => r.content ?? r), ['Okay, playing Hydination Theme.', "Sorry, smakbot couldn't find Hydination Theme."]);
    ok('text: the same, as a reply to their message'); }
  console.log('SomaFM streams');
  { const H = await setup({});
    const cmd = q => { const c = H.T.extractSmakbotCommand(q); return c && c.build(c.arg); };
    for (const [q, want] of [['stream groove salad', '!somafm groove salad'], ['Stream Secret Agent.', '!somafm Secret Agent'],
      ['can you stream drone zone on SomaFM please', '!somafm drone zone'], ['stream SomaFM lush', '!somafm lush'],
      ['stream', '!somafm groove salad'], ['stream some radio', '!somafm groove salad'],
      ['play groove salad on somafm', '!somafm groove salad'], ['play some SomaFM', '!somafm groove salad'], ['put on some soma fm', '!somafm groove salad'],
      ['stream https://radio.test/live.mp3', '!stream https://radio.test/live.mp3'],
      ['can you play groove salad on some fm?', '!somafm groove salad'], ['stream, groove salad.', '!somafm groove salad'], ['Stream: secret agent', '!somafm secret agent'],
      ['play groove salad', '!play groove salad']]) assert.strictEqual(cmd(q), want, q);
    for (const q of ['stream of consciousness meaning', 'stream, of course', 'what streams are available?']) assert.strictEqual(cmd(q), null, q);
    assert.strictEqual(cmd('play some Fleetwood Mac'), '!play some Fleetwood Mac');
    H.S.llmRequests.length = 0;
    await H.T.handleQuery('stream groove salad', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.ok(H.S.sends.includes('!summon') && H.S.sends.includes('!somafm groove salad') && H.S.llmRequests.length === 0, H.S.sends.join(' | '));
    assert.strictEqual(H.S.tts[0].text, 'Now streaming SomaFM Groove Salad.', 'said once smakbot shows it playing');
    ok('"stream groove salad" → !summon, !somafm groove salad, "Now streaming SomaFM Groove Salad." once smakbot shows it playing (no LLM); a bare "stream" is Groove Salad; "play … on SomaFM" too; typed URLs → !stream'); }
  { const H = await setup({}); H.S.nowPlaying = { playing: true, paused: false, title: 'Seal - Crazy' };
    await H.T.handleQuery('stream secret agent', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.strictEqual(H.S.tts[0].text, 'Added SomaFM Secret Agent to the queue.');
    ok('music already playing → "Added SomaFM Secret Agent to the queue." once it shows in the queue'); }
  { const H = await setup({ LLM_TOOLS: 'true' }); H.S.llmScript = [...MUSIC_CALL('stream_radio', { channel: "SomaFM's Secret Agent station" }), ...sse('Spy vibes, coming up.')];
    await H.T.handleQuery('put on some spy radio', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(200);
    assert.ok(H.S.sends.includes('!summon') && H.S.sends.includes('!somafm Secret Agent'), H.S.sends.join(' | '));
    H.S.llmScript = [...MUSIC_CALL('stream_radio', {}), ...sse('Okay.')];
    await H.T.handleQuery('put on internet radio', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.wait(200);
    assert.ok(H.S.sends.includes('!somafm Groove Salad'), 'no channel → Groove Salad');
    ok('LLM tool stream_radio → !somafm <channel> ("SomaFM\'s … station" trimmed); no channel → Groove Salad'); }
  { const H = await setup({ LLM_TOOLS: 'true' });
    const ch = (id, title, genre, listeners) => ({ id, title, genre, listeners: String(listeners), description: `${title} description.`, playlists: [] });
    H.S.somafm = [ch('lush', 'Lush', 'electronica|chill', 40), ch('groovesalad', 'Groove Salad', 'ambient|electronica', 900),
                  ch('secretagent', 'Secret Agent', 'lounge', 300), ch('dronezone', 'Drone Zone', 'ambient', 500)];
    const { Readable } = require('stream');
    const call = async args => { const res = { status: 0, body: '', writeHead(s) { this.status = s; return this; }, end(b = '') { this.body = b; return this; } };
      const req = Readable.from([JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_streams', arguments: args } })]);
      req.url = '/mcp'; req.method = 'POST'; await H.S.mcpHandler(req, res); return JSON.parse(res.body).result.content[0].text; };
    const asked0 = H.S.somafmAsked || 0;   // the startup load found no list (S.somafm set after boot)
    const two = await call({ count: 2 });
    assert.match(two, /^Streams come from SomaFM, listener-supported internet radio with 4 channels\. The 2 most listened to right now:\n1\. Groove Salad \(ambient, electronica\): Groove Salad description\. 900 listening now\.\n2\. Drone Zone \(ambient\)/);
    assert.ok(!/Secret Agent/.test(two) && /call stream_radio/.test(two));
    assert.strictEqual((await call({})).match(/^\d+\. /gm).length, 4, 'default 8, all 4 here');
    assert.strictEqual(H.S.somafmAsked - asked0, 1, 'cached');
    const H2 = await setup({ LLM_TOOLS: 'true' }); H2.S.somafmDown = true;
    const res = { body: '', writeHead() { return this; }, end(b = '') { this.body = b; return this; } };
    const req = Readable.from([JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_streams', arguments: {} } })]);
    req.url = '/mcp'; req.method = 'POST'; await H2.S.mcpHandler(req, res);
    assert.match(JSON.parse(res.body).result.content[0].text, /could not be loaded right now.*Say so\./);
    ok('LLM tool list_streams: SomaFM channels, most listened first, count as asked (default 8), cached; unreachable said plainly'); }
  { const H = await setup({ LLM_TOOLS: 'true' });
    const ch = (id, title, genre) => ({ id, title, genre, listeners: '10', description: `${title}.`, playlists: [] });
    H.S.somafm = [ch('groovesalad', 'Groove Salad', 'ambient|chill'), ch('gsclassic', 'Groove Salad Classic', 'ambient'),
                  ch('secretagent', 'Secret Agent', 'lounge'), ch('dronezone', 'Drone Zone', 'ambient')];
    const { Readable } = require('stream');
    const call = async (name, args) => { const res = { body: '', writeHead() { return this; }, end(b = '') { this.body = b; return this; } };
      const req = Readable.from([JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })]);
      req.url = '/mcp'; req.method = 'POST'; await H.S.mcpHandler(req, res); return JSON.parse(res.body).result.content[0].text; };
    // The tool's answer: a real channel by its title; a wrong one → the closest names, pick or ask.
    assert.strictEqual(await call('stream_radio', { channel: 'grove salad' }), 'Asked the music bot to start SomaFM Groove Salad (ambient, chill). It takes a few seconds to start, so say you are starting it (or adding it to the queue if music is playing), not that it is already playing; if it does not start, they will be told.');
    const miss = await call('stream_radio', { channel: 'spy jazz' });
    assert.match(miss, /^SomaFM has no channel called "spy jazz", so nothing was played\. The closest names: .*Secret Agent \(lounge\)/);
    assert.match(miss, /call stream_radio again with its name\. If not, or you are unsure, ask them which channel they want\.$/);
    // Fixed command, list loaded: a typo is corrected; a mood goes to the LLM.
    H.S.llmRequests.length = 0;
    await H.T.handleQuery('stream groove salat', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.ok(H.S.sends.includes('!somafm Groove Salad') && H.S.llmRequests.length === 0, H.S.sends.join(' | '));
    assert.strictEqual(H.S.tts.at(-1).text, 'Now streaming SomaFM Groove Salad.');
    // The LLM gets "stream some chill music": its first pick isn't a channel (nothing sent), its second is.
    const before = H.S.sends.length;
    H.S.llmScript = [...MUSIC_CALL('stream_radio', { channel: 'chill music' }), ...MUSIC_CALL('stream_radio', { channel: 'groove salad' }), ...sse('Groove Salad it is.')];
    await H.T.handleQuery('stream some chill music', H.S.lastConnection, H.text, Date.now(), 'u1');
    await H.until(() => H.S.sends.slice(before).includes('!somafm Groove Salad'), 5000);
    assert.ok(H.S.llmRequests.length > 0, 'went to the LLM');
    assert.deepStrictEqual(H.S.sends.slice(before).filter(m => /^!somafm/.test(m)), ['!somafm Groove Salad'], 'only the real channel was sent');
    assert.ok(H.S.logs.some(l => l.includes('[stream-route] no SomaFM channel "chill music" → LLM')));
    assert.ok(H.S.logs.some(l => l.includes('[music] stream_radio: no SomaFM channel "chill music" — nothing sent')));
    ok('channel checked before smakbot: "stream groove salat" → Groove Salad; "stream some chill music" → the LLM, whose non-channel pick is answered with the closest names and not sent'); }
  { const H = await setup({ LLM_TOOLS: 'true' });
    const STREAMING = { playing: true, paused: false, repeat: 'off',
      now_playing: { title: 'SomaFM: Groove Salad', artist: 'Zero Cult', track: 'The Sea and the Rain', requested_by: 'smakus', stream: true, elapsed: 30, duration: null, remaining: null },
      queue: { count: 0, duration: 0, ends_in: null, unknown_durations: 0, songs: [] } };
    H.S.queue = STREAMING;
    H.S.nowPlaying = { playing: true, paused: false, title: 'SomaFM: Groove Salad', artist: 'Zero Cult', track: 'The Sea and the Rain', requested_by: 'smakus', stream: true };
    const { Readable } = require('stream');
    const call = async (name, args) => { const res = { body: '', writeHead() { return this; }, end(b = '') { this.body = b; return this; } };
      const req = Readable.from([JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })]);
      req.url = '/mcp'; req.method = 'POST'; await H.S.mcpHandler(req, res); return JSON.parse(res.body).result.content[0].text; };
    assert.strictEqual(await call('play_music', { query: 'Crazy Seal' }), 'Queued "Crazy Seal" with the music bot. It plays after any song already playing. ' +
      "Note: it waits behind the SomaFM Groove Salad stream, which keeps playing until it's skipped. Tell them to skip the stream to hear it.");
    assert.match(await call('get_music_queue', {}), /^Now playing: The Sea and the Rain by Zero Cult, on the SomaFM Groove Salad stream \(a live stream: it plays until skipped/);
    await H.T.handleQuery('what song is this?', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 0);
    assert.strictEqual(H.S.tts.at(-1).text, 'This is The Sea and the Rain by Zero Cult, on the SomaFM Groove Salad stream, requested by smakus.');
    await H.T.handleQuery('play Kiss From a Rose', H.S.lastConnection, H.text, Date.now(), 'u1'); await H.until(() => H.S.tts.length > 1);
    assert.strictEqual(H.S.tts.at(-1).text, "Adding Kiss From a Rose to the queue. It's queued behind the SomaFM Groove Salad stream, which keeps playing until it's skipped, so skip the stream to hear it.");
    ok('a stream playing: "what song is this?" names the track on it; songs queued behind it (by "play …" or the LLM) come with "skip the stream to hear it"'); }
  { const H = await setup({ LLM_TOOLS: 'true' });
    H.S.topStreams = [{ channel: 'groovesalad', title: 'Groove Salad', plays: 4, minutes: 152, top_listener: 'smakus' },
                      { channel: 'secretagent', title: 'Secret Agent', plays: 1, minutes: 45, top_listener: null }];
    const { Readable } = require('stream');
    const call = async args => { const res = { body: '', writeHead() { return this; }, end(b = '') { this.body = b; return this; } };
      const req = Readable.from([JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_top_streams', arguments: args } })]);
      req.url = '/mcp'; req.method = 'POST'; await H.S.mcpHandler(req, res); return JSON.parse(res.body).result.content[0].text; };
    assert.strictEqual(await call({}), 'The radio channels listened to most here (SomaFM), most first. These are streams, counted apart from song plays:\n' +
      '1. Groove Salad: 4 times, 2:32:00 in all, mostly asked for by smakus\n2. Secret Agent: 1 time, 45:00 in all');
    assert.ok(H.S.topStreamsAsked.at(-1).endsWith('count=5'), 'default 5');
    H.S.topStreams = []; assert.match(await call({ count: 3 }), /^No radio streams have been listened to here yet/);
    H.S.musicDown = true; assert.match(await call({}), /could not be reached.*Say so\.$/);
    ok('LLM tool list_top_streams: this server\'s most streamed channels from smakbot\'s /top-streams (default 5); none yet / unreachable said plainly'); }
  { const H = await textRig(); H.S.nowPlaying = { playing: false };
    H.S.streamFails = true;   // smakbot plays nothing
    await H.say('Luna, stream groove salat'); await H.until(() => postedId(H, '!somafm groove salat'));
    smakbotError(H, postedId(H, '!somafm groove salat'), 'No SomaFM channel called `groove salat`. Use the somafm command alone to list them.');
    await H.until(() => H.S.replies.length > 0);
    assert.deepStrictEqual(H.S.replies.map(r => r.content ?? r), ["SomaFM doesn't have a channel called groove salat."], 'never "streaming"');
    ok('smakbot has no such channel → only "SomaFM doesn\'t have a channel called …", never "streaming"'); }
  console.log('ALL PASS'); clearInterval(keepAlive);
})().catch(e => { console.error('FAIL:', e.stack); process.exit(1); });
