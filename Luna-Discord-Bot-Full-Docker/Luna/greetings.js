// ─── Custom join greetings ────────────────────────────────────────────────────
//
// Per-person greetings, optionally in their own voice (ElevenLabs, or a
// Chatterbox clone), read from a JSON file (GREETINGS_FILE, default
// local/greetings.json — server-specific, so kept out of git and mounted into
// the container):
//
//   {
//     "371034505349169152": {
//       "name": "User X",                         // for you; not used
//       "voice": "OUBnvvuqEKdDWtapoJFn",          // ElevenLabs voice ID, or "chatterbox:<name>" (optional)
//       "phrases": ["Oh my, look who is here, {user}. …",    // one picked at random
//                   { "text": "Make it so, {user}.", "voice": "chatterbox:stewart" }]
//     }
//   }
//
// A phrase can be { "text", "voice" } to be said in a voice of its own; plain
// phrases use the person's voice (or Luna's normal one).
//
// ElevenLabs voice settings and seed, only where you want them (left out, the
// voice's own saved settings are used, as on the ElevenLabs site):
//
//   "settings": { "stability": 0.3, "similarity_boost": 0.8 },   // 0–1 each
//   "seed": 1234567                                              // 0–4294967295
//
// on the person (for all their lines) or on a phrase object (wins; settings
// are merged name by name). Also accepted: "style" (0–1), "speed" (0.7–1.2),
// "use_speaker_boost" (true/false) — though Eleven v4 uses only stability and
// similarity. A seed makes a re-render likely, not certain, to sound the same;
// "!luna greet @person <n> new" tries a new take and says its seed. Bad values
// are reported and skipped. Not used for Chatterbox voices.
//
// "model": the ElevenLabs model to render with ("eleven_v4", say), on the
// person or a phrase object (wins); left out, GREETING_ELEVENLABS_MODEL, else
// ELEVENLABS_MODEL.
//
// A recording instead of a render — a take you liked on the ElevenLabs site,
// downloaded — plays exactly as recorded, costing nothing:
//
//   { "audio": "local/greetings/userx-3.mp3", "text": "That's crazy dude! …",
//     "voice": "…" }
//
// "audio" is a file under Luna/ (local/ is the mounted folder): mp3, wav, ogg,
// opus or m4a. "text" is what it says, for !luna greet … list and the logs;
// if the file can't be read the text is said instead, in the line's voice.
//
// Keyed by Discord user ID, which survives renames. {user} and {name} are the
// person's speakable name. Any problem with an entry is reported and that
// entry is skipped; the person then gets the normal greeting.

const fs = require('fs');

// → Map(userId → { name, voice, phrases: [{ text, voice, settings, seed, model, audio }] }),
// each phrase's voice, settings (null = the voice's own) and seed (null =
// none) already resolved ('' voice = Luna's normal voice). A missing file is
// no greetings.

const SETTINGS = {
  stability:         v => typeof v === 'number' && v >= 0 && v <= 1,
  similarity_boost:  v => typeof v === 'number' && v >= 0 && v <= 1,
  style:             v => typeof v === 'number' && v >= 0 && v <= 1,
  speed:             v => typeof v === 'number' && v >= 0.7 && v <= 1.2,
  use_speaker_boost: v => typeof v === 'boolean',
};
const MAX_SEED = 4294967295;
const MODEL_ID = /^[a-z0-9_]{3,64}$/;
function readModel(raw, where, warn) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string' && MODEL_ID.test(raw.trim())) return raw.trim();
  warn(`[greet] ${where}: model ${JSON.stringify(raw)} should be an ElevenLabs model ID like "eleven_v4" — ignored`);
  return null;
}
const AUDIO_FILE = /^(?!\/)(?!.*\.\.)[\w ./-]+\.(?:mp3|wav|ogg|opus|m4a)$/i;

// The valid settings of `raw` (an object), each bad one reported. → {} when none.
function readSettings(raw, where, warn) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) { warn(`[greet] ${where}: "settings" should be an object — ignored`); return {}; }
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!SETTINGS[k]) warn(`[greet] ${where}: unknown setting "${k}" — ignored (known: ${Object.keys(SETTINGS).join(', ')})`);
    else if (!SETTINGS[k](v)) warn(`[greet] ${where}: setting ${k} = ${JSON.stringify(v)} is out of range — ignored`);
    else out[k] = v;
  }
  return out;
}

function readSeed(raw, where, warn) {
  if (raw === undefined || raw === null) return null;
  if (Number.isInteger(raw) && raw >= 0 && raw <= MAX_SEED) return raw;
  warn(`[greet] ${where}: seed ${JSON.stringify(raw)} should be a whole number from 0 to ${MAX_SEED} — ignored`);
  return null;
}
function loadCustomGreetings(file, { warn = () => {} } = {}) {
  const greetings = new Map();
  if (!fs.existsSync(file)) return greetings;
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    warn(`[greet] ${file} is not valid JSON (${err.message}) — no custom greetings`);
    return greetings;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    warn(`[greet] ${file} should be an object of Discord user IDs — no custom greetings`);
    return greetings;
  }
  for (const [id, entry] of Object.entries(data)) {
    const label = entry?.name ? `${entry.name} (${id})` : id;
    if (!/^\d{5,25}$/.test(id)) { warn(`[greet] "${id}" is not a Discord user ID — skipped`); continue; }
    const voice = typeof entry?.voice === 'string' && entry.voice.trim() ? entry.voice.trim() : '';
    const theirSettings = readSettings(entry?.settings, label, warn);
    const theirSeed = readSeed(entry?.seed, label, warn);
    const theirModel = readModel(entry?.model, label, warn);
    const resolved = (settings, seed) => ({ settings: Object.keys(settings).length ? settings : null, seed });
    const phrases = (Array.isArray(entry?.phrases) ? entry.phrases : [entry?.phrases]).flatMap((p, i) => {
      if (typeof p === 'string') return p.trim() ? [{ text: p.trim(), voice, ...resolved(theirSettings, theirSeed), model: theirModel, audio: null }] : [];
      const where = `${label} line ${i + 1}`;
      let audio = null;
      if (p && typeof p === 'object' && p.audio !== undefined) {
        if (typeof p.audio === 'string' && AUDIO_FILE.test(p.audio.trim())) audio = p.audio.trim();
        else warn(`[greet] ${where}: "audio" should be a file under Luna/ like "local/greetings/name.mp3" — ignored`);
      }
      if (audio && !(typeof p.text === 'string' && p.text.trim())) {
        warn(`[greet] ${where}: a recording needs a "text" too (what it says, said instead if the file can't be read) — skipped`);
        return [];
      }
      if (p && typeof p === 'object' && typeof p.text === 'string' && p.text.trim()) {
        const own = typeof p.voice === 'string' && p.voice.trim() ? p.voice.trim() : voice;
        const settings = { ...theirSettings, ...readSettings(p.settings, where, warn) };
        const seed = p.seed === undefined ? theirSeed : readSeed(p.seed, where, warn);
        const model = p.model === undefined ? theirModel : readModel(p.model, where, warn);
        return [{ text: p.text.trim(), voice: own, ...resolved(settings, seed), model, audio }];
      }
      if (p !== undefined && p !== null) warn(`[greet] ${label}: a phrase should be text or { "text", "voice" } — skipped`);
      return [];
    });
    if (!phrases.length) { warn(`[greet] ${label}: no phrases — skipped`); continue; }
    greetings.set(id, { name: entry.name || '', voice, phrases });
  }
  return greetings;
}

module.exports = { loadCustomGreetings };
