// Voice-channel announcements: Luna's intro, join greetings, leave farewells,
// and turning display names into something speakable.
// Run: node --test test/   (see README → Development)
const assert = require('assert'), boot = require('./harness');
const ok = m => console.log('  ✓ ' + m);
const keepAlive = setInterval(() => {}, 1000);

// Short delays and cooldowns so the tests run in milliseconds.
const FAST = { GREET_DELAY_MS: '20', GREET_COOLDOWN_MS: '400', LEAVE_DELAY_MS: '40', LEAVE_COOLDOWN_MS: '400' };

// Luna in channel A with u1, ready to announce.
async function inChannel(env = {}) {
  const H = boot({ ...FAST, ...env });
  await H.start(); H.put('u1', 'A'); await H.luna('u1');
  H.S.lastConnection.setStatus(H.Status.Ready); await H.wait(30);
  H.S.tts.length = 0;
  H.S.names = { u2: 'Sam' };
  H.said = () => H.S.tts.map(t => t.text);
  return H;
}

(async () => {
  console.log('speakableName');
  { const H = boot(FAST);
    const cases = { 'Sam': 'Sam', '𝓢𝓪𝓶 ✨': 'Sam', 'sam_1234': 'sam', 'Ｍｉｋｅ🔥': 'Mike', 'dark.knight': 'dark knight',
      "D'Angelo": "D'Angelo", '🎮🎮': '', '1234': '1234', ['x'.repeat(50)]: 'x'.repeat(32), 'Player2': 'Player', '': '' };
    for (const [raw, spoken] of Object.entries(cases)) assert.strictEqual(H.T.speakableName(raw), spoken, JSON.stringify(raw));
    assert.strictEqual(H.T.speakableName(null), '');
    ok(`${Object.keys(cases).length + 1} names: fancy fonts folded, emoji dropped, "_1234" tags removed, capped at 32 chars`); }

  console.log('intro');
  { const H = boot(FAST); await H.start(); H.S.names = { u1: 'smakus', u2: 'joel_42', u3: 'kenbeans', smakbot: 'smakbot' };
    H.S.bots = ['smakbot']; H.put('u1', 'A'); H.put('u2', 'A'); H.put('u3', 'A'); H.put('smakbot', 'A'); await H.luna('u1');
    H.S.lastConnection.setStatus(H.Status.Ready); await H.wait(30);
    const intro = H.S.tts.map(t => t.text)[0];
    assert.ok(/Luna/.test(intro) && /hey Luna/.test(intro) && intro.includes('smakus, joel, and kenbeans'), intro);
    ok(`Luna introduces herself on joining, greeting everyone by name: "${intro}"`); }
  { const H = boot(FAST); await H.start(); H.S.names = { u1: 'smakus' }; H.put('u1', 'A'); await H.luna('u1');
    H.S.lastConnection.setStatus(H.Status.Ready); await H.wait(30);
    assert.match(H.S.tts[0].text, /(Hey|Hi|Hello) smakus[!,]/); ok('one person → just their name'); }
  { const H = boot(FAST); await H.start(); const ids = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'];
    H.S.names = Object.fromEntries(ids.map(id => [id, 'Name' + id.toUpperCase().replace(/\d/, d => 'XYZWVUT'[d])])); ids.forEach(id => H.put(id, 'A')); await H.luna('a1');
    H.S.lastConnection.setStatus(H.Status.Ready); await H.wait(30);
    assert.ok(!/Name/.test(H.S.tts[0].text) && /everyone|all|arrived/.test(H.S.tts[0].text), H.S.tts[0].text); ok('more than 6 people → no list of names, "everyone"'); }
  { const H = boot({ ...FAST, ANNOUNCE_SELF: 'false' }); await H.start(); H.put('u1', 'A'); await H.luna('u1');
    H.S.lastConnection.setStatus(H.Status.Ready); await H.wait(30);
    assert.deepStrictEqual(H.S.tts.map(t => t.text), []); ok('ANNOUNCE_SELF=false → no intro'); }
  { const H = boot({ ...FAST, INTRO_PHRASES: 'Luna online. Say {wake}.' }); await H.start(); H.put('u1', 'A'); await H.luna('u1');
    H.S.lastConnection.setStatus(H.Status.Ready); await H.wait(30);
    assert.deepStrictEqual(H.S.tts.map(t => t.text), ['Luna online. Say hey Luna.']); ok('INTRO_PHRASES with {wake}'); }

  console.log('custom greetings');
  const fs = require('fs'), os = require('os'), pathm = require('path');
  const greetFile = obj => { const f = pathm.join(fs.mkdtempSync(pathm.join(os.tmpdir(), 'greet-')), 'g.json'); fs.writeFileSync(f, typeof obj === 'string' ? obj : JSON.stringify(obj)); return f; };
  const X = { '371034505349169152': { name: 'User X', voice: 'VOICE1', phrases: ['Oh my, look who is here, {user}. [excited] Welcome in {name}!'] } };
  { const H = await inChannel({ GREETINGS_FILE: greetFile(X) }); H.S.names = { '371034505349169152': 'User X', u2: 'Sam' };
    assert.ok(H.S.logs.some(l => /\[greet\] custom greetings for User X/.test(l)));
    H.move('371034505349169152', null, 'A'); await H.wait(80);
    assert.deepStrictEqual(H.S.voiceTts.map(v => [v.text, v.voice]), [['Oh my, look who is here, User X. [excited] Welcome in User X!', 'VOICE1']]);
    assert.deepStrictEqual(H.said(), ['[voice VOICE1] Oh my, look who is here, User X. [excited] Welcome in User X!']);
    H.move('u2', null, 'A'); await H.wait(80);
    assert.ok(/Sam/.test(H.said()[1]) && !/voice/.test(H.said()[1]));
    ok('a listed person joins → their own line in their own ElevenLabs voice ({user} = {name}); everyone else the normal greeting'); }
  { const H = await inChannel({ GREETINGS_FILE: greetFile(X) }); H.S.names = { '371034505349169152': 'User X' }; H.S.voiceDown = true;
    H.move('371034505349169152', null, 'A'); await H.wait(80);
    assert.strictEqual(H.said().length, 1); assert.ok(/User X/.test(H.said()[0]) && !/look who is here/.test(H.said()[0]), H.said()[0]);
    assert.ok(H.S.logs.some(l => /custom voice unavailable .* normal greeting instead/.test(l)));
    ok('their voice unavailable (ElevenLabs down, out of credits, bad voice) → the normal greeting in the normal voice'); }
  { const H = await inChannel({ GREETINGS_FILE: greetFile({ '371034505349169152': { phrases: ['Hi {user}, no special voice.'] } }) }); H.S.names = { '371034505349169152': 'User X' };
    H.move('371034505349169152', null, 'A'); await H.wait(80);
    assert.deepStrictEqual(H.said(), ['Hi User X, no special voice.']); assert.deepStrictEqual([H.S.tts[0].cache, H.S.tts[0].slot], [true, 'greeting:371034505349169152:1']); ok('no voice in the entry → their line in Luna\'s voice'); }
  { const G = { '371034505349169152': { voice: 'VOICE1', phrases: [{ text: 'Make it so, {user}.', voice: 'chatterbox:stewart' }] },
      '222222222222222222': { voice: 'VOICE1', phrases: [{ text: 'Hi {user}, my usual voice.' }, 42] }, '333333333333333333': { phrases: [{ text: 'Engage, {user}!', voice: 'chatterbox:stewart' }] } };
    const H = await inChannel({ GREETINGS_FILE: greetFile(G) }); H.S.names = { '371034505349169152': 'User X', '222222222222222222': 'Sam', '333333333333333333': 'Ken' };
    assert.ok(H.S.logs.some(l => /222222222222222222: a phrase should be text or \{ "text", "voice" \} — skipped/.test(l)));
    H.move('371034505349169152', null, 'A'); await H.wait(80); H.move('222222222222222222', null, 'A'); await H.wait(80); H.move('333333333333333333', null, 'A'); await H.wait(80);
    assert.deepStrictEqual(H.S.voiceTts.map(v => [v.text, v.voice]), [['Make it so, User X.', 'chatterbox:stewart'], ['Hi Sam, my usual voice.', 'VOICE1'], ['Engage, Ken!', 'chatterbox:stewart']]);
    assert.ok(H.S.logs.some(l => /custom greeting 1\/1 in voice chatterbox:stewart: "Make it so, User X\."/.test(l)));
    ok('a phrase with its own voice → said in that voice; { text } alone → the person\'s voice; a person without a voice can still have a voiced line; a bad phrase is reported'); }
  { const H = await inChannel({ GREETINGS_FILE: greetFile({ 'User X': { phrases: ['x'] }, '371034505349169152': { voice: 'V' } }) });
    assert.ok(H.S.logs.some(l => /"User X" is not a Discord user ID — skipped/.test(l)) && H.S.logs.some(l => /371034505349169152: no phrases — skipped/.test(l)));
    const H2 = await inChannel({ GREETINGS_FILE: greetFile('{ not json') }); assert.ok(H2.S.logs.some(l => /is not valid JSON .* no custom greetings/.test(l)));
    ok('bad entries and a broken file → reported at startup, skipped (normal greetings)'); }
  { const H = await inChannel({ GREETINGS_FILE: greetFile(X), GREET_ON_JOIN: 'regular' }); H.S.names = { '371034505349169152': 'User X' };
    H.move('371034505349169152', null, 'A'); await H.wait(80);
    assert.ok(!H.S.voiceTts && /User X/.test(H.said()[0]) && !/look who is here/.test(H.said()[0]) && !H.S.logs.some(l => /custom greetings for/.test(l)));
    ok('GREET_ON_JOIN=regular → the regular greeting for everyone, custom file ignored'); }
  { const H = boot({ ...FAST, GREETINGS_FILE: greetFile(X) }); H.S.badVoices = ['VOICE1']; await H.start(); await H.wait(20);
    assert.ok(H.S.logs.some(l => /User X: voice VOICE1 unavailable \(ElevenLabs says 404\)/.test(l))); ok('a voice ID ElevenLabs doesn\'t know → warned at startup'); }

  console.log('join greetings');
  { const H = await inChannel();
    H.move('u2', null, 'A'); await H.wait(80);
    assert.strictEqual(H.said().length, 1); assert.ok(/Sam/.test(H.said()[0]), H.said()[0]);
    ok(`someone joins → greeted by name: "${H.said()[0]}"`); }
  { const H = await inChannel();
    H.move('u2', null, 'A'); await H.wait(80); H.move('u2', 'A', null); await H.wait(5); H.move('u2', null, 'A'); await H.wait(120);
    assert.strictEqual(H.said().filter(t => /Sam/.test(t)).length, 1);
    ok('drops and rejoins within the leave delay → no farewell, and no second greeting (cooldown)'); }
  { const H = await inChannel();
    H.move('luna', null, 'A'); H.move('u1', 'A', 'A'); await H.wait(100);
    assert.deepStrictEqual(H.said(), []); ok('Luna herself and mute/deafen toggles (same channel) are not announced'); }

  console.log('bots and ignored users');
  { const H = await inChannel({ IGNORED_USER_IDS: 'u3' }); H.S.bots = ['smakbot']; H.S.names = { u3: 'Recorder', smakbot: 'smakbot' };
    H.move('smakbot', null, 'A'); H.move('u3', null, 'A'); await H.wait(80);
    assert.deepStrictEqual(H.said().sort(), ['Recorder has joined.', 'smakbot has joined.']);
    H.S.tts.length = 0;
    H.move('smakbot', 'A', null); H.move('u3', 'A', null); await H.wait(100);
    assert.deepStrictEqual(H.said().sort(), ['Recorder has left.', 'smakbot has left.']);
    ok('a bot and an ignored user → "smakbot has joined." / "smakbot has left." (no greeting or farewell)'); }
  { const H = await inChannel({ BOT_JOIN_PHRASES: 'Beep, {name} is here.', BOT_LEAVE_PHRASES: '{name} powered down.' }); H.S.bots = ['smakbot']; H.S.names = { smakbot: 'smakbot' };
    H.move('smakbot', null, 'A'); await H.wait(80); H.move('smakbot', 'A', null); await H.wait(100);
    assert.deepStrictEqual(H.said(), ['Beep, smakbot is here.', 'smakbot powered down.']); ok('BOT_JOIN_PHRASES / BOT_LEAVE_PHRASES'); }
  { const H = await inChannel({ GREET_ON_JOIN: 'off', ANNOUNCE_LEAVE: 'false' }); H.S.bots = ['smakbot'];
    H.move('smakbot', null, 'A'); await H.wait(80); H.move('smakbot', 'A', null); await H.wait(100);
    assert.deepStrictEqual(H.said(), []); ok('GREET_ON_JOIN=off / ANNOUNCE_LEAVE=false → silent for bots too'); }
  { const H = await inChannel({ GREET_PHRASES: 'GREETING {name}' });
    H.move('u2', null, 'A'); await H.wait(5); H.move('u2', 'A', 'B'); await H.wait(100);
    assert.ok(!H.said().some(t => /GREETING/.test(t)), H.said().join(' | '));
    ok('passes through (joins, leaves before the greet delay) → not greeted'); }
  { const H = await inChannel({ GREET_PHRASES: 'Welcome aboard, {name}!' }); H.S.names = { u2: '🎮🎮' };
    H.move('u2', null, 'A'); await H.wait(80);
    assert.deepStrictEqual(H.said(), ['Someone just joined. Hey there, welcome in!']);
    ok('a name with nothing pronounceable → generic greeting'); }
  { const H = await inChannel({ GREET_PHRASES: 'Welcome aboard, {name}!' });
    H.move('u2', null, 'A'); await H.wait(80);
    assert.deepStrictEqual(H.said(), ['Welcome aboard, Sam!']); ok('GREET_PHRASES with {name}'); }
  { const H = await inChannel({ GREET_ON_JOIN: 'false' });
    H.move('u2', null, 'A'); await H.wait(80);
    assert.deepStrictEqual(H.said(), []); ok('GREET_ON_JOIN=false → no greetings'); }

  console.log('!luna greet');
  { const G = { '371034505349169152': { voice: 'VOICE1', phrases: ['One for {user}.', 'Two for {user}.', { text: 'Three for {user}.', voice: 'chatterbox:stewart' }] } };
    const H = await inChannel({ GREETINGS_FILE: greetFile(G) }); H.S.names = { u1: 'smakus', '371034505349169152': 'kenbeans', u2: 'Sam' };
    H.put('u2', 'B');   // Sam is on the server, not in Luna's channel
    const replies = [], reacts = [];
    const mem = uid => ({ id: uid, displayName: H.S.names[uid] || uid, user: { bot: false, tag: uid, username: uid } });
    const server = new Map(['u1', '371034505349169152', 'u2'].map(id => [id, mem(id)]));
    const type = async (content, mentioned = null) => {
      replies.length = 0; reacts.length = 0; H.S.tts.length = 0; H.S.voiceTts = undefined;
      H.T.client.emit('messageCreate', { content, author: { id: 'u1', bot: false }, member: mem('u1'),
        mentions: { members: { first: () => mentioned && mem(mentioned) } }, guild: { id: 'g', members: { cache: server } },
        channel: H.text, reply: async r => { replies.push(typeof r === 'string' ? r : r.content); }, react: async e => { reacts.push(e); } });
      await H.wait(80);
    };
    await type('!luna greet <@371034505349169152> 2', '371034505349169152');
    assert.deepStrictEqual(H.S.voiceTts.map(v => [v.text, v.voice]), [['Two for kenbeans.', 'VOICE1']]);
    assert.deepStrictEqual(reacts, ['🔊']); assert.deepStrictEqual(replies, ['Greeting 2 of 3 for **kenbeans**.']);
    assert.strictEqual(H.S.voiceTts[0].slot, 'greeting:371034505349169152:2', 'cached under its own slot');
    ok('"!luna greet @kenbeans 2" → their 2nd custom line, in their voice, through the join-greeting path');
    await type('!luna greet kenbeans 3');
    assert.deepStrictEqual(H.S.voiceTts.map(v => [v.text, v.voice]), [['Three for kenbeans.', 'chatterbox:stewart']]);
    ok('by name, a line with its own voice → that voice');
    await type('!luna greet ken');
    assert.strictEqual(H.S.voiceTts.length, 1); assert.match(H.S.voiceTts[0].text, /^(One|Two|Three) for kenbeans\.$/);
    assert.match(replies[0], /^Greeting [123] of 3 for \*\*kenbeans\*\*\.$/);
    ok('no number → one at random, and the reply says which, for picking it again');
    await type('!luna greet ken 2'); assert.strictEqual(H.S.voiceTts.length, 1);
    ok('right after another → still said (no cooldown on request)');
    await type('!luna greet <@371034505349169152> list', '371034505349169152');
    assert.deepStrictEqual(replies, ["**kenbeans's greetings:**\n1. One for {user}.\n2. Two for {user}.\n3. Three for {user}."]);
    assert.strictEqual(H.S.voiceTts, undefined); assert.deepStrictEqual(H.said(), []);
    ok('"list" → their lines numbered, nothing said');
    await type('!luna greet kenbeans 4'); assert.deepStrictEqual(replies, ['**kenbeans** has 3 custom greetings: pick 1–3.']);
    await type('!luna greet kenbeans 0'); assert.deepStrictEqual(replies, ['**kenbeans** has 3 custom greetings: pick 1–3.']);
    assert.deepStrictEqual(H.said(), []); ok('a number out of range → says the range, nothing said');
    await type('!luna greet Sam');
    assert.strictEqual(H.said().length, 1); assert.ok(/Sam/.test(H.said()[0]) && !/for /.test(H.said()[0]), H.said()[0]);
    assert.deepStrictEqual(reacts, ['🔊']); assert.deepStrictEqual(replies, []);
    ok('someone without custom greetings (and not in the channel) → the regular greeting with their name');
    await type('!luna greet Sam 1'); assert.match(replies[0], /\*\*Sam\*\* has no custom greetings/); assert.deepStrictEqual(H.said(), []);
    await type('!luna greet Sam list'); assert.match(replies[0], /\*\*Sam\*\* has no custom greetings, so they get a regular one/);
    ok('a number or "list" for someone without custom greetings → says so');
    await type('!luna greet nobodyhere'); assert.match(replies[0], /can't find \*\*nobodyhere\*\*/);
    await type('!luna greet'); assert.match(replies[0], /!luna greet @person.*list/);
    ok('unknown name → "can\'t find", nothing after greet → how to use it');
    await type('!luna greet ken 1'); const before = H.said().length;
    H.move('371034505349169152', null, 'A'); await H.wait(80); assert.strictEqual(H.said().length, before);
    ok('joining right after an on-request greeting → not greeted twice (cooldown restarted)'); }
  { const file = greetFile({ '371034505349169152': { voice: 'VOICE1', phrases: ['Old line for {user}.'] } });
    const H = await inChannel({ GREETINGS_FILE: file }); H.S.names = { '371034505349169152': 'User X' };
    const greetX = async () => { H.S.voiceTts = undefined; H.T.client.emit('messageCreate', { content: '!luna greet <@371034505349169152> 1', author: { id: 'u1', bot: false },
      member: { id: 'u1', displayName: 'u1', user: { bot: false } }, mentions: { members: { first: () => ({ id: '371034505349169152', displayName: 'User X', user: { bot: false, tag: 'userx', username: 'userx' } }) } },
      guild: { id: 'g', members: { cache: new Map() } }, channel: H.text, reply: async () => {}, react: async () => {} }); await H.wait(80); };
    await greetX(); assert.deepStrictEqual(H.S.voiceTts.map(v => [v.text, v.voice]), [['Old line for User X.', 'VOICE1']]);
    fs.writeFileSync(file, JSON.stringify({ '371034505349169152': { voice: 'VOICE1', phrases: [{ text: 'New line for {user}!', voice: 'VOICE2' }] } }));
    await greetX(); assert.deepStrictEqual(H.S.voiceTts.map(v => [v.text, v.voice, v.slot]), [['New line for User X!', 'VOICE2', 'greeting:371034505349169152:1']]);
    assert.ok(H.S.logs.some(l => /\[greet\] .* changed — re-read it/.test(l)));
    ok('greetings.json edited while running (December 2026: a new voice ID was ignored until a restart) → the next greeting uses the new text and voice, same slot');
    H.move('371034505349169152', null, 'B'); await H.wait(20);
    fs.writeFileSync(file, JSON.stringify({ '371034505349169152': { phrases: ['Third for {user}.'] } }));
    await H.wait(450); H.move('371034505349169152', 'B', 'A'); await H.wait(80);
    assert.deepStrictEqual(H.said().slice(-1), ['Third for User X.']); ok('…and the same for a greeting on joining'); }
  console.log('voice settings and seeds');
  { const { loadCustomGreetings } = require('../greetings'); const warns = [];
    const g = loadCustomGreetings(greetFile({ '371034505349169152': { voice: 'V1', settings: { stability: 0.5, similarity_boost: 0.8 }, seed: 7, phrases: [
      'Plain {user}.',
      { text: 'Own {user}.', settings: { stability: 0.2 }, seed: 99 },
      { text: 'Bad {user}.', settings: { stability: 2, loudness: 1, speed: 1.1 }, seed: -1 },
      { text: 'Clone {user}.', voice: 'chatterbox:stewart' }] },
      '222222222222222222': { phrases: ['Untouched {user}.'] } }), { warn: m => warns.push(m) });
    const x = g.get('371034505349169152').phrases;
    assert.deepStrictEqual(x.map(p => [p.settings, p.seed]), [
      [{ stability: 0.5, similarity_boost: 0.8 }, 7], [{ stability: 0.2, similarity_boost: 0.8 }, 99], [{ stability: 0.5, similarity_boost: 0.8, speed: 1.1 }, null], [{ stability: 0.5, similarity_boost: 0.8 }, 7]]);
    assert.deepStrictEqual(g.get('222222222222222222').phrases.map(p => [p.settings, p.seed]), [[null, null]]);
    assert.ok(warns.some(w => /line 3: setting stability = 2 is out of range/.test(w)) && warns.some(w => /line 3: unknown setting "loudness"/.test(w)) && warns.some(w => /line 3: seed -1 should be a whole number/.test(w)), warns.join('\n'));
    ok('settings and seed: the person\'s for every line, a line\'s own win (merged name by name); none set → null (the voice\'s own); bad values reported and skipped'); }
  { const file = greetFile({ '371034505349169152': { voice: 'VOICE1', phrases: ['Plain {user}.', { text: 'Third for {user}.', voice: 'VOICE3', settings: { stability: 0.3 } }, { text: 'Clone {user}.', voice: 'chatterbox:stewart' }] } });
    const H = await inChannel({ GREETINGS_FILE: file }); H.S.names = { '371034505349169152': 'User X' }; const replies = [];
    const greetX = async args => { H.S.voiceTts = undefined; replies.length = 0; H.T.client.emit('messageCreate', { content: `!luna greet <@371034505349169152> ${args}`, author: { id: 'u1', bot: false },
      member: { id: 'u1', displayName: 'u1', user: { bot: false } }, mentions: { members: { first: () => ({ id: '371034505349169152', displayName: 'User X', user: { bot: false, tag: 'userx', username: 'userx' } }) } },
      guild: { id: 'g', members: { cache: new Map() } }, channel: H.text, reply: async r => { replies.push(r); }, react: async () => {} }); await H.wait(80); };
    await greetX('2');
    assert.deepStrictEqual(H.S.voiceTts.map(v => [v.text, v.voice, v.settings, v.seed, v.slot]), [['Third for User X.', 'VOICE3', { stability: 0.3 }, null, 'greeting:371034505349169152:2']]);
    ok('a line with settings → sent with them, under its slot');
    await greetX('2 new');
    const take = H.S.voiceTts[0];
    assert.ok(Number.isInteger(take.seed) && take.seed >= 0 && take.seed <= 4294967295, String(take.seed));
    assert.deepStrictEqual([take.text, take.voice, take.settings, take.slot], ['Third for User X.', 'VOICE3', { stability: 0.3 }, null]);
    assert.deepStrictEqual(replies, [`New take of greeting 2 of 3 for **User X**, seed **${take.seed}**. To keep it, add \`"seed": ${take.seed}\` to that line in greetings.json.`]);
    ok('"!luna greet @X 2 new" → a fresh take with a random seed and the line\'s settings, not under its slot; the reply gives the seed');
    await greetX('2 new'); assert.notStrictEqual(H.S.voiceTts[0].seed, take.seed); ok('…each "new" a different seed');
    fs.writeFileSync(file, JSON.stringify({ '371034505349169152': { voice: 'VOICE1', phrases: ['Plain {user}.', { text: 'Third for {user}.', voice: 'VOICE3', settings: { stability: 0.3 }, seed: take.seed }, { text: 'Clone {user}.', voice: 'chatterbox:stewart' }] } }));
    await greetX('2');
    assert.deepStrictEqual(H.S.voiceTts.map(v => [v.seed, v.slot]), [[take.seed, 'greeting:371034505349169152:2']]);
    assert.deepStrictEqual(replies, [`Greeting 2 of 3 for **User X** (seed ${take.seed}).`]);
    ok('the seed pinned in the file → the line is said with it, under its slot');
    await greetX('3 new'); assert.strictEqual(H.S.voiceTts, undefined);
    assert.deepStrictEqual(replies, ['Greeting 3 for **User X** is in a Chatterbox voice; seeds are for ElevenLabs voices only.']);
    await greetX('new'); assert.ok(H.S.voiceTts || /Chatterbox/.test(replies[0])); ok('"new" for a Chatterbox line → says seeds are ElevenLabs only; "new" alone picks a line'); }
  console.log('recordings and models');
  { const { loadCustomGreetings } = require('../greetings'); const warns = [];
    const g = loadCustomGreetings(greetFile({ '371034505349169152': { voice: 'V1', model: 'eleven_v4', phrases: [
      'Plain {user}.', { text: 'Rec.', audio: 'local/greetings/x.mp3' }, { audio: 'local/greetings/y.mp3' }, { text: 'Bad.', audio: '../secret.mp3', model: 'Not A Model!' }, { text: 'Own.', model: 'eleven_v4_turbo' }] } }), { warn: m => warns.push(m) });
    const x = g.get('371034505349169152').phrases;
    assert.deepStrictEqual(x.map(p => [p.text, p.audio, p.model]), [['Plain {user}.', null, 'eleven_v4'], ['Rec.', 'local/greetings/x.mp3', 'eleven_v4'], ['Bad.', null, null], ['Own.', null, 'eleven_v4_turbo']]);
    assert.ok(warns.some(w => /line 3: a recording needs a "text" too/.test(w)) && warns.some(w => /line 4: "audio" should be a file under Luna\//.test(w)) && warns.some(w => /line 4: model "Not A Model!"/.test(w)), warns.join('\n'));
    ok('recordings: a file under Luna/ with its text; models: the person\'s, a line\'s own wins; bad ones reported and skipped'); }
  { const dir = fs.mkdtempSync(pathm.join(pathm.resolve(__dirname, '..', 'local'), 'test-rec-'));
    const rel = pathm.relative(pathm.resolve(__dirname, '..'), pathm.join(dir, 'take.mp3')); fs.writeFileSync(pathm.join(dir, 'take.mp3'), 'ID3fake');
    try {
      const file = greetFile({ '371034505349169152': { voice: 'VOICE1', phrases: ['Plain {user}.', { text: 'Recorded for {user}.', audio: rel, voice: 'VOICE3' }, { text: 'Gone.', audio: 'local/greetings/missing.mp3', voice: 'VOICE3' }] } });
      const H = await inChannel({ GREETINGS_FILE: file, GREETING_ELEVENLABS_MODEL: 'eleven_v4' }); H.S.names = { '371034505349169152': 'User X', u2: 'Sam' };
      assert.ok(H.S.logs.some(l => /recording local\/greetings\/missing\.mp3 not found — the line will be said instead/.test(l)));
      const played = []; const origPlay = H.S.lastConnection.subscribe;
      const replies = [];
      const greetX = async args => { H.S.voiceTts = undefined; H.S.tts.length = 0; replies.length = 0; H.T.client.emit('messageCreate', { content: `!luna greet <@371034505349169152> ${args}`, author: { id: 'u1', bot: false },
        member: { id: 'u1', displayName: 'u1', user: { bot: false } }, mentions: { members: { first: () => ({ id: '371034505349169152', displayName: 'User X', user: { bot: false, tag: 'userx', username: 'userx' } }) } },
        guild: { id: 'g', members: { cache: new Map() } }, channel: H.text, reply: async r => { replies.push(r); }, react: async () => {} }); await H.wait(120); };
      await greetX('2');
      assert.strictEqual(H.S.voiceTts, undefined, 'nothing rendered'); assert.deepStrictEqual(H.S.tts, []);
      assert.ok(H.S.logs.some(l => new RegExp(`custom greeting 2/3 from recording ${rel.replace(/[.\\/]/g, '\\$&')}: "Recorded for User X\\."`).test(l)));
      ok('a recording → played from its file, nothing rendered');
      await greetX('3');
      assert.deepStrictEqual(H.S.voiceTts.map(v => [v.text, v.voice, v.model]), [['Gone.', 'VOICE3', 'eleven_v4']]);
      assert.ok(H.S.logs.some(l => /recording local\/greetings\/missing\.mp3 for userx can't be read .* saying the line instead/.test(l)));
      ok('its file missing → the line\'s text said in its voice, and logged');
      await greetX('2 new'); assert.deepStrictEqual(replies, ['Greeting 2 for **User X** is a recording, so there are no new takes of it. `!luna greet @User X 2` plays it.']);
      await greetX('list'); assert.match(replies[0].content ?? replies[0], /2\. Recorded for \{user\}\. \(recording\)/);
      ok('"new" on a recording → says it\'s a recording; "list" marks it');
      await greetX('1'); assert.deepStrictEqual(H.S.voiceTts.map(v => [v.voice, v.model, v.slot]), [['VOICE1', 'eleven_v4', 'greeting:371034505349169152:1']]);
      ok('GREETING_ELEVENLABS_MODEL → custom lines rendered with it');
      H.move('u2', null, 'A'); await H.wait(80);
      const regular = H.S.tts.find(t => /Sam/.test(t.text)); assert.strictEqual(regular.model, 'eleven_v4');
      ok('…and the regular greeting too');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); } }
  { const H = boot(FAST); await H.start(); const replies = [];
    H.T.client.emit('messageCreate', { content: '!luna greet u1', author: { id: 'u1', bot: false }, member: { id: 'u1', displayName: 'u1', user: { bot: false } },
      mentions: { members: { first: () => null } }, guild: { id: 'g', members: { cache: new Map([['u1', { id: 'u1', displayName: 'u1', user: { username: 'u1' } }]]) } },
      channel: H.text, reply: async r => { replies.push(r); }, react: async () => {} });
    await H.wait(30); assert.deepStrictEqual(replies, ["I'm not in a voice channel."]); ok('Luna not in voice → says so'); }

  console.log('leave farewells');
  { const H = await inChannel({ FAREWELL_PHRASES: '{name} left. Bye, {name}!' });
    H.move('u2', null, 'A'); await H.wait(80); H.S.tts.length = 0;
    H.move('u2', 'A', null); await H.wait(100);
    assert.deepStrictEqual(H.said(), ['Sam left. Bye, Sam!']); ok('someone leaves → farewell (FAREWELL_PHRASES with {name})'); }
  { const H = await inChannel({ FAREWELL_PHRASES: '{name} left.' });
    H.move('u2', null, 'A'); await H.wait(80); H.S.tts.length = 0;
    H.move('u2', 'A', 'B'); await H.wait(100);
    assert.deepStrictEqual(H.said(), ['Sam left.']); ok('moves to another channel → farewell'); }
  { const H = await inChannel({ ANNOUNCE_LEAVE: 'false' });
    H.move('u2', null, 'A'); await H.wait(80); H.S.tts.length = 0;
    H.move('u2', 'A', null); await H.wait(100);
    assert.deepStrictEqual(H.said(), []); ok('ANNOUNCE_LEAVE=false → no farewells'); }

  console.log('last real user leaves');
  { const H = await inChannel(); H.move('luna', null, 'A');
    H.move('u1', 'A', null); await H.wait(100);
    assert.ok(H.S.destroyed.includes('A'), 'Luna left the channel'); assert.strictEqual(H.T.activeConnection, null);
    ok('the last real user leaves (bots don\'t count) → Luna leaves too'); }

  console.log('ALL PASS'); clearInterval(keepAlive);
})().catch(e => { console.error('FAIL:', e.stack); process.exit(1); });
