// smakbot's replies to Luna's commands (smakbot-replies.js): what she tells the asker.
// Run: npm test   (see docs/DEVELOPMENT.md)
const { describe, it } = require('node:test');
const assert = require('assert');
const { createSmakbotReplies, asked, replyText, reason, spokenTitle } = require('../smakbot-replies');

function rig({ timeoutMs = 1000, acceptedMs, now } = {}) {
  const said = [], resent = [], logs = [];
  let n = 0;
  const replies = createSmakbotReplies({
    console: { log: m => logs.push(m), warn: m => logs.push(m) },
    isSmakbot: author => !!author?.bot && /smakbot/i.test(author.username || ''),
    resend: async (channel, text) => { resent.push(text); return { id: 'r' + (++n), content: text }; },
    timeoutMs, acceptedMs, now,
  });
  const track = (id, text) => replies.track({ id, content: text }, { channel: 'c', command: { text }, report: t => said.push(t) });
  // smakbot's error reply: an embed titled "Error", the text in a code block.
  const error = (to, msg) => replies.onMessage({ author: { bot: true, username: 'smakbot' }, reference: { messageId: to },
    content: '', embeds: [{ title: 'Error', description: '```text\n' + msg + '\n```' }] });
  return { replies, said, resent, logs, track, error };
}

describe('smakbot replies', () => {
  const smakbotSays = (R, embed, to) => R.replies.onMessage({ author: { bot: true, username: 'smakbot' }, reference: to ? { messageId: to } : undefined, content: '', embeds: [embed] });
  const FAILED = { title: 'Error', description: 'Playback failed for song `Seal - Crazy` due to an error:\n```\nERROR: [youtube] x: HTTP Error 403: Forbidden\n```' };
  it('accepted, then "Playback failed" later (a new message, not a reply) → "smakbot couldn\'t play <title>: <why>"', () => {
    const R = rig();
    R.track('m1', '!play crazy seal --for=<@1>');
    smakbotSays(R, { title: 'Enqueued', description: 'Enqueued `Seal - Crazy` to be played.\nPosition in queue: 3' }, 'm1');
    assert.deepStrictEqual(R.said, []); assert.strictEqual(R.replies.accepted, 1);
    assert.strictEqual(smakbotSays(R, FAILED), true);
    assert.deepStrictEqual(R.said, ["Sorry, smakbot couldn't play Seal - Crazy: YouTube wouldn't let it download."]);
    assert.strictEqual(R.replies.accepted, 0, 'reported once');
    assert.strictEqual(smakbotSays(R, FAILED), false, 'a second one is not Luna\'s to report');
  });
  it('"Playback failed" for a song Luna didn\'t queue, or accepted too long ago → not hers, nothing said', () => {
    let t = 0; const R = rig({ acceptedMs: 1000, now: () => t });
    assert.strictEqual(smakbotSays(R, FAILED), false);
    R.track('m1', '!play crazy seal');
    smakbotSays(R, { title: 'Enqueued', description: 'Enqueued `Seal - Crazy` to be played.' }, 'm1');
    t = 5000;
    assert.strictEqual(smakbotSays(R, FAILED), false); assert.deepStrictEqual(R.said, []);
  });
  it('a station smakbot started ("Now streaming `SomaFM: Groove Salad`") is remembered too', () => {
    const R = rig();
    R.track('m1', '!stream https://somafm.com/groovesalad/');
    smakbotSays(R, { title: 'Now', description: 'Now streaming `SomaFM: Groove Salad` (ambient): chill.' }, 'm1');
    smakbotSays(R, { title: 'Error', description: 'Playback failed for song `SomaFM: Groove Salad` due to an error:\n```\nboom\n```' });
    assert.deepStrictEqual(R.said, ["Sorry, smakbot couldn't play SomaFM Groove Salad."]);
  });
  it('errors are paraphrased, never read out (December 2026: yt-dlp\'s whole "Requested format is not available. Use --list-formats …")', () => {
    const R = rig();
    for (const [title, raw] of [
      ['Vince Guaraldi Trio - Linus And Lucy', 'Error in yt-dlp while downloading media data: ERROR: [youtube] x6zypc_LhnM: Requested format is not available. Use --list-formats for a list of available formats'],
      ['Charlie Brown Christmas  - (1 Hour)  Full Album #charliebrownchristmas #relax #holidays Enjoy!', 'Error in yt-dlp while downloading media data: ERROR: [youtube] PZtrgRejwG0: Requested format is not available.'],
    ]) {
      R.track('m-' + title, '!play x');
      smakbotSays(R, { title: 'Enqueued', description: `Enqueued \`${title}\` to be played.` }, 'm-' + title);
      smakbotSays(R, { title: 'Error', description: `Playback failed for song \`${title}\` due to an error:\n\`\`\`\n${raw}\n\`\`\`` });
    }
    assert.deepStrictEqual(R.said, ["Sorry, smakbot couldn't play Vince Guaraldi Trio - Linus And Lucy: YouTube wouldn't let it download.",
                                    "Sorry, smakbot couldn't play Charlie Brown Christmas: YouTube wouldn't let it download."]);
    assert.ok(R.logs.some(l => l.includes('Requested format is not available. Use --list-formats')), 'the full error is still logged');
    assert.strictEqual(reason('ERROR: [youtube] x: Sign in to confirm you\u2019re not a bot'), 'YouTube blocked it as a bot');
    assert.strictEqual(reason('ERROR: [youtube] x: Sign in to confirm your age'), 'YouTube has it age-restricted');
    assert.strictEqual(reason('ERROR: [youtube] x: Video unavailable'), "that video isn't available");
    assert.strictEqual(reason("Couldn't get the stream for Jazz24."), "the station's stream couldn't be reached");
    assert.strictEqual(reason('something odd'), null);
    assert.strictEqual(spokenTitle('The Buggles - Video Killed the Radio Star'), 'The Buggles - Video Killed the Radio Star');
    assert.strictEqual(spokenTitle('Seal - Crazy (Official Music Video)'), 'Seal - Crazy');
  });
  it('skip with nothing playing → "smakbot couldn\'t skip: …"', () => {
    const R = rig();
    R.track('m1', '!skip');
    R.error('m1', "Can't skip! The player is not playing!");
    assert.deepStrictEqual(R.said, ["Sorry, smakbot couldn't skip: nothing is playing."]);
  });
  it('not found → "Sorry, smakbot couldn\'t find <song>." to the asker (the --for credit left out)', () => {
    const R = rig();
    R.track('m1', '!play Hydination Theme --for=<@189231634736873473>');
    assert.strictEqual(R.error('m1', 'Search returned no results with youtube:search for:  ytsearch:Hydination Theme'), true);
    assert.deepStrictEqual(R.said, ["Sorry, smakbot couldn't find Hydination Theme."]);
    assert.strictEqual(R.replies.pending, 0);
  });
  it('a reply that isn\'t an error ("Enqueued …") → it worked: nothing said, forgotten', () => {
    const R = rig();
    R.track('m1', '!play Crazy by Seal');
    const handled = R.replies.onMessage({ author: { bot: true, username: 'smakbot' }, reference: { messageId: 'm1' },
      content: '', embeds: [{ title: 'Enqueued', description: 'Enqueued `Seal - Crazy` to be played.\nPosition in queue: Playing next!' }] });
    assert.strictEqual(handled, true); assert.deepStrictEqual(R.said, []); assert.strictEqual(R.replies.pending, 0);
  });
  it('smakbot not in the voice channel → summoned and the command sent again, silently, once', async () => {
    const R = rig();
    R.track('m1', '!play Haida Gwaii National Anthem --for=<@1>');
    R.error('m1', 'The bot is not in a voice channel.\nUse the summon command to bring the bot to your voice channel.');
    await new Promise(r => setTimeout(r, 10));
    assert.deepStrictEqual(R.resent, ['!summon', '!play Haida Gwaii National Anthem --for=<@1>']);
    assert.deepStrictEqual(R.said, [], 'nothing said for the retry');
    // The retried command fails the same way: now it is reported.
    R.error('r2', 'The bot is not in a voice channel.');
    assert.deepStrictEqual(R.said, ["smakbot isn't in the voice channel, and I couldn't bring it in."]);
    assert.strictEqual(R.resent.length, 2, 'only one retry');
  });
  it('no play counts (!playtop) and any other error, in its own words', () => {
    const R = rig();
    R.track('m1', '!playtop 10');
    R.error('m1', 'No songs have play counts yet. A song counts after 30 seconds of playback.');
    R.track('m2', '!play some 4 hour mix');
    R.error('m2', 'Song cannot be played due to length. (14400s > 1800s)');
    assert.deepStrictEqual(R.said, ["smakbot doesn't have any most-played songs yet.",
      "Sorry, smakbot couldn't play that: it's longer than smakbot's 30-minute limit."]);
  });
  it('a !remove that fails (no permission) → "smakbot couldn\'t remove that: …"', () => {
    const R = rig();
    R.track('m1', '!remove 3');
    R.error('m1', 'You do not have the permission to remove that entry from the queue.');
    assert.deepStrictEqual(R.said, ["Sorry, smakbot couldn't remove that: I'm not allowed to."]);
  });
  it('replies to other messages, from other bots or people, are not ours', () => {
    const R = rig();
    R.track('m1', '!play x');
    assert.strictEqual(R.error('other', 'Search returned no results'), false);
    assert.strictEqual(R.replies.onMessage({ author: { bot: false, username: 'smakus' }, reference: { messageId: 'm1' }, content: 'Error: nope' }), false);
    assert.strictEqual(R.replies.onMessage({ author: { bot: true, username: 'otherbot' }, reference: { messageId: 'm1' }, content: 'Error' }), false);
    assert.strictEqual(R.replies.pending, 1);
  });
  it('no reply within the timeout → assumed fine, forgotten', async () => {
    const R = rig({ timeoutMs: 20 });
    R.track('m1', '!play x');
    await new Promise(r => setTimeout(r, 40));
    assert.strictEqual(R.replies.pending, 0);
    assert.strictEqual(R.error('m1', 'Search returned no results'), false, 'too late: not ours any more');
  });
  it('helpers: what was asked for; the words of an embed or plain-text reply', () => {
    assert.strictEqual(asked('!play Hire Nation Anthem --for=<@7533>'), 'Hire Nation Anthem');
    assert.strictEqual(asked('!playtop 5'), '');
    assert.strictEqual(asked('!stream https://www.jazz24.org/ --for=<@7533>'), 'https://www.jazz24.org/');
    assert.strictEqual(replyText({ content: 'Error: x', embeds: [] }), 'Error: x');
    assert.strictEqual(replyText({ content: '', embeds: [{ title: 'Error', description: '```text\nboom\n```' }] }), 'Error\nboom');
  });
});
