// smakbot's replies to Luna's commands (smakbot-replies.js): what she tells the asker.
// Run: npm test   (see docs/DEVELOPMENT.md)
const { describe, it } = require('node:test');
const assert = require('assert');
const { createSmakbotReplies, asked, replyText } = require('../smakbot-replies');

function rig({ timeoutMs = 1000 } = {}) {
  const said = [], resent = [], logs = [];
  let n = 0;
  const replies = createSmakbotReplies({
    console: { log: m => logs.push(m), warn: m => logs.push(m) },
    isSmakbot: author => !!author?.bot && /smakbot/i.test(author.username || ''),
    resend: async (channel, text) => { resent.push(text); return { id: 'r' + (++n), content: text }; },
    timeoutMs,
  });
  const track = (id, text) => replies.track({ id, content: text }, { channel: 'c', command: { text }, report: t => said.push(t) });
  // smakbot's error reply: an embed titled "Error", the text in a code block.
  const error = (to, msg) => replies.onMessage({ author: { bot: true, username: 'smakbot' }, reference: { messageId: to },
    content: '', embeds: [{ title: 'Error', description: '```text\n' + msg + '\n```' }] });
  return { replies, said, resent, logs, track, error };
}

describe('smakbot replies', () => {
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
      "smakbot couldn't play that: Song cannot be played due to length. (14400s > 1800s)"]);
  });
  it('a !remove that fails (no permission) → "smakbot couldn\'t remove that: …"', () => {
    const R = rig();
    R.track('m1', '!remove 3');
    R.error('m1', 'You do not have the permission to remove that entry from the queue.');
    assert.deepStrictEqual(R.said, ["smakbot couldn't remove that: You do not have the permission to remove that entry from the queue."]);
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
    assert.strictEqual(asked('!somafm groove salad --for=<@7533>'), 'groove salad');
    assert.strictEqual(replyText({ content: 'Error: x', embeds: [] }), 'Error: x');
    assert.strictEqual(replyText({ content: '', embeds: [{ title: 'Error', description: '```text\nboom\n```' }] }), 'Error\nboom');
  });
});
