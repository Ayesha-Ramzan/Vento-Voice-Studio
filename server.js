try { process.loadEnvFile(); } catch (e) { /* no .env file, use real environment */ }

const express = require('express');
const { spawn } = require('child_process');
const ffmpegPath = require('ffmpeg-static');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { v4: uuidv4 } = require('uuid');

// Try to load OpenAI if available, otherwise use fallback
let openai = null;
try {
  const OpenAI = require('openai');
  openai = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY || 'demo-key'
  });
} catch (e) {
  console.log('OpenAI not available, using fallback responses');
}

const app = express();
const PORT = process.env.PORT || 3001;

// Middleware
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Ensure uploads directory exists
// Serverless platforms (e.g. Vercel) have a read-only project directory,
// so use the OS temp dir there.
const dataRoot = process.env.VERCEL ? path.join(os.tmpdir(), 'vozlens') : path.join(__dirname, 'tmp');
const uploadsDir = path.join(dataRoot, 'uploads');
const recordingsDir = path.join(dataRoot, 'recordings');
for (const dir of [uploadsDir, recordingsDir]) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    console.warn(`Could not create ${dir}: ${e.message}`);
  }
}

// Serve static files
app.use('/uploads', express.static(uploadsDir));
app.use('/recordings', express.static(recordingsDir));
app.use(express.static(path.join(__dirname, 'public')));

const MAX_TEXT_LENGTH = 5000;

// In-memory storage (replace with database in production)
let recordings = [];

// Multer config for file uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const uniqueName = `${uuidv4()}-${file.originalname}`;
    cb(null, uniqueName);
  }
});
const upload = multer({ 
  storage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB
  fileFilter: (req, file, cb) => {
    const allowed = ['.pdf', '.docx', '.txt', '.wav', '.mp3', '.mp4'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) cb(null, true);
    else cb(new Error('Invalid file type'));
  }
});

// ============================================
// TEXT TO SPEECH - Uses Web Speech API on frontend
// Backend stores the generated audio
// ============================================
app.post('/api/tts/generate', (req, res) => {
  const { text, language, voice, voiceName } = req.body;

  if (typeof text !== 'string' || !text.trim()) {
    return res.status(400).json({ error: 'Text is required' });
  }
  if (text.length > MAX_TEXT_LENGTH) {
    return res.status(400).json({ error: `Text must be ${MAX_TEXT_LENGTH} characters or fewer` });
  }

  const id = uuidv4();
  const timestamp = new Date().toISOString();
  const duration = Math.max(1, Math.ceil(text.length / 20)); // Estimate ~20 chars/sec

  const recording = {
    id,
    title: text.slice(0, 50) + (text.length > 50 ? '...' : ''),
    text,
    date: timestamp,
    feature: 'Text to Speech',
    language: language || 'en',
    voice: voiceName || 'Default',
    duration: `${Math.floor(duration / 60)}:${(duration % 60).toString().padStart(2, '0')}`,
    audioUrl: null, // synthesis happens in the browser via the Web Speech API
    thumbnail: 'wave',
    createdAt: Date.now()
  };

  recordings.unshift(recording);

  res.json({
    success: true,
    recording,
    message: 'TTS generation queued. Use Web Speech API on frontend for actual synthesis.'
  });
});

// ============================================
// RECORDINGS CRUD
// ============================================
app.get('/api/recordings', (req, res) => {
  const { search, filter } = req.query;
  let result = [...recordings];

  if (search) {
    const q = search.toLowerCase();
    result = result.filter(r => 
      r.title.toLowerCase().includes(q) || 
      r.language.toLowerCase().includes(q)
    );
  }

  if (filter && filter !== 'all') {
    result = result.filter(r => r.feature === filter);
  }

  res.json({ recordings: result, total: result.length });
});

app.get('/api/recordings/:id', (req, res) => {
  const recording = recordings.find(r => r.id === req.params.id);
  if (!recording) return res.status(404).json({ error: 'Recording not found' });
  res.json(recording);
});

app.put('/api/recordings/:id', (req, res) => {
  const { title } = req.body;
  if (title !== undefined && (typeof title !== 'string' || title.length > 200)) {
    return res.status(400).json({ error: 'Title must be a string up to 200 characters' });
  }
  const idx = recordings.findIndex(r => r.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Recording not found' });

  recordings[idx] = { ...recordings[idx], title: (title && title.trim()) || recordings[idx].title };
  res.json({ success: true, recording: recordings[idx] });
});

app.delete('/api/recordings/:id', (req, res) => {
  const idx = recordings.findIndex(r => r.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Recording not found' });

  recordings.splice(idx, 1);
  res.json({ success: true, message: 'Recording deleted' });
});

// ============================================
// REAL TTS (Google Gemini) + FORMAT CONVERSION
// ============================================
// Gemini prebuilt voices. Google does not document genders, so these are the
// commonly reported ones; each language gets two male and two female options.
const GEMINI_VOICES = [
  { id: 'Kore', name: 'Kore', gender: 'Female' },
  { id: 'Aoede', name: 'Aoede', gender: 'Female' },
  { id: 'Charon', name: 'Charon', gender: 'Male' },
  { id: 'Puck', name: 'Puck', gender: 'Male' },
];

// Each model has its own free daily quota, so fall through to the next one when a model is exhausted.
const GEMINI_TTS_MODELS = (process.env.GEMINI_TTS_MODEL
  ? [process.env.GEMINI_TTS_MODEL]
  : ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts', 'gemini-3.1-flash-tts-preview', 'gemini-2.5-flash-preview-tts']);
const ttsCooldown = new Map(); // model -> time (ms) before which we skip it after a quota error
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const VOICE_IDS = new Set(GEMINI_VOICES.map(v => v.id));
const SPEED_STYLE = { slow: 'speaking slowly', normal: '', fast: 'speaking rapidly' };

// Emotion / style presets. Each is a plain-English acting direction for the model.
const VOICE_STYLES = {
  normal: '',
  happy: 'cheerful, bright and smiling',
  excited: 'very excited, energetic and thrilled',
  sad: 'sad, low and heavy-hearted',
  crying: 'crying and sobbing, voice trembling and breaking with tears, sniffling between words',
  laughing: 'laughing while speaking, giggling and chuckling between words, clearly amused',
  angry: 'angry and frustrated, sharp and forceful',
  whisper: 'whispering softly and secretively',
  scared: 'scared and nervous, shaky and breathless',
  sleepy: 'sleepy, yawning and slow',
  funny: 'playful, silly and comedic with exaggerated expression',
  dramatic: 'dramatic, theatrical and intense, like a movie trailer',
  news: 'professional news anchor, clear and authoritative',
  story: 'warm storyteller, gentle and captivating, like reading a bedtime story',
  romantic: 'soft, warm and romantic',
  robot: 'flat robotic monotone with a mechanical feel'
};

function buildStyle(speed, style, custom) {
  const parts = [];
  if (typeof custom === 'string' && custom.trim()) parts.push(custom.trim().slice(0, 120));
  else if (VOICE_STYLES[style]) parts.push(VOICE_STYLES[style]);
  if (SPEED_STYLE[speed]) parts.push(SPEED_STYLE[speed]);
  return parts.join(', ');
}

// Wrap raw 16-bit mono PCM in a WAV container.
function pcmToWav(pcm, sampleRate = 24000) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function geminiFetch(url, body, timeoutMs = 30000) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(data?.error?.message || `Gemini request failed (${r.status})`);
    err.status = r.status;
    throw err;
  }
  return data;
}

// Finds the first base64 audio payload anywhere in a response object.
function findAudio(node) {
  if (!node || typeof node !== 'object') return null;
  if (typeof node.data === 'string' && node.data.length > 100 &&
      (node.type === 'audio' || /audio|l16|pcm|wav/i.test(node.mime_type || node.mimeType || ''))) {
    return { data: node.data, mime: node.mime_type || node.mimeType || '' };
  }
  for (const v of Object.values(node)) {
    const found = findAudio(v);
    if (found) return found;
  }
  return null;
}

async function synthesizeOnce(model, text, voice, style) {
  let data;
  try {
    // Current Interactions API
    data = await geminiFetch(`${GEMINI_BASE}/interactions`, {
      model,
      input: [{ type: 'user_input', content: [{
        type: 'text', text,
        ...(style && { annotations: [{ type: 'speech_metadata', style }] })
      }] }],
      response_format: { type: 'audio' },
      generation_config: { speech_config: [{ voice }] }
    });
  } catch (e) {
    if (e.status !== 404 && e.status !== 400) throw e;
    // Older generateContent shape
    data = await geminiFetch(`${GEMINI_BASE}/models/${model}:generateContent`, {
      contents: [{ parts: [{ text: style ? `Say ${style}: ${text}` : text }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } }
      }
    });
  }
  const audio = findAudio(data);
  if (!audio) throw new Error('Gemini returned no audio');
  const bytes = Buffer.from(audio.data, 'base64');
  // Already a WAV, or raw PCM that still needs a header.
  return bytes.subarray(0, 4).toString() === 'RIFF' ? bytes : pcmToWav(bytes);
}

async function synthesizeWithGemini(text, voice, style) {
  let lastError;
  for (const model of GEMINI_TTS_MODELS) {
    if ((ttsCooldown.get(model) || 0) > Date.now()) continue;
    try {
      return await synthesizeOnce(model, text, voice, style);
    } catch (e) {
      lastError = e;
      if (e.status === 429) ttsCooldown.set(model, Date.now() + 10 * 60 * 1000);
      else if (e.status !== 404) throw e;
    }
  }
  throw lastError || Object.assign(new Error('All voice models are busy'), { status: 429 });
}

app.post('/api/tts/synthesize', async (req, res) => {
  const { text, voice, speed, style, customStyle } = req.body;

  if (typeof text !== 'string' || !text.trim()) {
    return res.status(400).json({ error: 'Text is required' });
  }
  if (text.length > MAX_TEXT_LENGTH) {
    return res.status(400).json({ error: `Text must be ${MAX_TEXT_LENGTH} characters or fewer` });
  }
  if (!process.env.GEMINI_API_KEY) {
    return res.status(503).json({ error: 'GEMINI_API_KEY is not set on the server', code: 'NO_API_KEY' });
  }
  const voiceId = VOICE_IDS.has(voice) ? voice : 'Kore';

  try {
    const wav = await synthesizeWithGemini(text, voiceId, buildStyle(speed, style, customStyle));
    res.setHeader('Content-Type', 'audio/wav');
    res.send(wav);
  } catch (error) {
    console.error('TTS error:', error.message);
    const status = error.status === 429 ? 429 : 502;
    res.status(status).json({
      error: status === 429 ? 'Voice quota reached, try again in a minute' : 'Voice generation failed'
    });
  }
});

// Convert a WAV upload into mp3 / ogg / m4a / wav / mp4.
const FORMATS = {
  mp3: { args: ['-codec:a', 'libmp3lame', '-q:a', '2', '-f', 'mp3'], type: 'audio/mpeg' },
  ogg: { args: ['-codec:a', 'libvorbis', '-q:a', '5', '-f', 'ogg'], type: 'audio/ogg' },
  m4a: { args: ['-codec:a', 'aac', '-b:a', '192k', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4'], type: 'audio/mp4' },
  wav: { args: ['-f', 'wav'], type: 'audio/wav' },
  mp4: {
    // The audio drawn as an animated waveform, so the video is more than a black screen.
    waveform: true,
    args: ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-c:a', 'aac', '-b:a', '192k',
      '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4'],
    type: 'video/mp4'
  }
};

app.post('/api/convert', express.raw({ type: ['audio/*', 'application/octet-stream'], limit: '50mb' }), (req, res) => {
  const fmt = FORMATS[req.query.format];
  if (!fmt) return res.status(400).json({ error: 'Unsupported format' });
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Audio body is required' });
  if (!ffmpegPath) return res.status(501).json({ error: 'ffmpeg is not available on this server' });

  const args = ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0'];
  if (fmt.waveform) {
    args.push('-f', 'lavfi', '-i', 'color=c=0x1F2937:s=1280x720:r=25',
      '-filter_complex', "[0:a]showwaves=s=1280x720:mode=cline:colors=0x8E9196:rate=25:scale=sqrt,lutrgb=r='clip(val*5,0,255)':g='clip(val*5,0,255)':b='clip(val*5,0,255)',format=rgba[w];[1:v][w]overlay=format=auto,format=yuv420p[v]",
      '-map', '[v]', '-map', '0:a', '-shortest');
  }
  args.push(...fmt.args, 'pipe:1');

  const ff = spawn(ffmpegPath, args);
  const chunks = [];
  let failed = false;
  ff.stdout.on('data', c => chunks.push(c));
  ff.stderr.on('data', d => console.error('ffmpeg:', d.toString().trim()));
  ff.stdin.on('error', () => {});
  ff.on('error', () => { failed = true; res.status(500).json({ error: 'Conversion failed' }); });
  ff.on('close', code => {
    if (failed || res.headersSent) return;
    if (code !== 0) return res.status(500).json({ error: 'Conversion failed' });
    res.setHeader('Content-Type', fmt.type);
    res.send(Buffer.concat(chunks));
  });
  ff.stdin.end(req.body);
});

// ============================================
// SPEECH TO TEXT, TRANSLATION AND SUMMARIES (Gemini)
// ============================================
const LANG_NAMES = {
  en: 'English', ur: 'Urdu', ar: 'Arabic', hi: 'Hindi', es: 'Spanish', fr: 'French', de: 'German',
  zh: 'Chinese', ja: 'Japanese', ko: 'Korean', pt: 'Portuguese', ru: 'Russian', it: 'Italian', tr: 'Turkish'
};

async function geminiJSON(parts, schema, timeoutMs = 30000, model = GEMINI_CHAT_MODEL) {
  const data = await geminiFetch(`${GEMINI_BASE}/models/${model}:generateContent`, {
    contents: [{ role: 'user', parts }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0.2 }
  }, timeoutMs);
  const text = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
  try { return JSON.parse(text); } catch (e) { throw new Error('The model returned an unreadable answer'); }
}

function requireGemini(req, res) {
  if (process.env.GEMINI_API_KEY) return true;
  res.status(503).json({ error: 'GEMINI_API_KEY is not set on the server', code: 'NO_API_KEY' });
  return false;
}

function geminiErrorStatus(error) {
  return error.status === 429 ? 429 : 502;
}

// Shrink any audio/video upload to small mono MP3 so long recordings fit in one request.
function toSpeechMp3(inputBuffer) {
  return new Promise((resolve, reject) => {
    const tmp = path.join(os.tmpdir(), `vozlens-stt-${uuidv4()}`);
    fs.writeFileSync(tmp, inputBuffer);
    const ff = spawn(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-i', tmp, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '32k', '-f', 'mp3', 'pipe:1']);
    const chunks = [];
    let err = '';
    ff.stdout.on('data', c => chunks.push(c));
    ff.stderr.on('data', d => { err += d; });
    ff.on('error', e => { fs.rmSync(tmp, { force: true }); reject(e); });
    ff.on('close', code => {
      fs.rmSync(tmp, { force: true });
      const out = Buffer.concat(chunks);
      if (code !== 0 || !out.length) return reject(new Error(err.trim() || 'Could not read this file'));
      resolve(out);
    });
  });
}

app.post('/api/stt/transcribe', express.raw({ type: () => true, limit: '80mb' }), async (req, res) => {
  if (!requireGemini(req, res)) return;
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Audio body is required' });
  if (!ffmpegPath) return res.status(501).json({ error: 'ffmpeg is not available on this server' });

  const lang = String(req.query.lang || 'auto');
  const speakers = req.query.speakers !== '0';
  const hint = lang === 'auto' ? 'The language is unknown; detect it.'
    : lang === 'mixed' ? 'The speaker mixes Urdu and English in the same sentences.'
    : `The main language is ${LANG_NAMES[lang] || 'unknown'}.`;

  try {
    let mp3;
    try { mp3 = await toSpeechMp3(req.body); }
    catch (e) { return res.status(400).json({ error: 'Could not read this audio or video file' }); }

    const prompt = [
      'Transcribe this audio faithfully, in order.',
      hint,
      'Spoken Urdu must be written in Urdu script (for example: السلام علیکم، آپ کیسے ہیں؟), never in Roman Urdu or Latin letters. Spoken English is written in Latin letters. When the speaker switches between Urdu and English, keep each word in the language it was spoken; never translate.',
      speakers ? 'Identify the different speakers and label them "Speaker 1", "Speaker 2" and so on, consistently.' : 'Use "Speaker 1" for every segment.',
      'Add correct punctuation and capitalisation, and fix obvious grammar slips only where the meaning stays exactly the same. Remove filler sounds like "um". Do not invent words.',
      'Split into segments of one sentence or one speaker turn each. Give each segment start and end times in seconds from the beginning of the audio.',
      'If there is no speech, return an empty segments list.'
    ].join(' ');

    const result = await geminiJSON(
      [{ inlineData: { mimeType: 'audio/mp3', data: mp3.toString('base64') } }, { text: prompt }],
      {
        type: 'OBJECT',
        properties: {
          language: { type: 'STRING' },
          segments: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
            speaker: { type: 'STRING' }, start: { type: 'NUMBER' }, end: { type: 'NUMBER' }, text: { type: 'STRING' }
          }, required: ['speaker', 'start', 'end', 'text'] } }
        },
        required: ['language', 'segments']
      },
      120000
    );
    res.json({ success: true, language: result.language || '', segments: Array.isArray(result.segments) ? result.segments : [] });
  } catch (error) {
    console.error('STT error:', error.message);
    res.status(geminiErrorStatus(error)).json({ error: error.status === 429 ? 'Transcription quota reached, try again in a minute' : 'Transcription failed' });
  }
});

app.post('/api/text/translate', async (req, res) => {
  if (!requireGemini(req, res)) return;
  const { text, target, source } = req.body;
  if (typeof text !== 'string' || !text.trim()) return res.status(400).json({ error: 'Text is required' });
  if (text.length > 20000) return res.status(400).json({ error: 'Text is too long' });
  if (!LANG_NAMES[target]) return res.status(400).json({ error: 'Unsupported target language' });
  try {
    const result = await geminiJSON(
      [{ text: `Translate the text below into ${LANG_NAMES[target]}${LANG_NAMES[source] ? ` (it is written in ${LANG_NAMES[source]})` : ''}. Keep the meaning, tone and line breaks. Return only the translation.\n\n${text}` }],
      { type: 'OBJECT', properties: { translation: { type: 'STRING' } }, required: ['translation'] }
    );
    res.json({ success: true, translation: result.translation });
  } catch (error) {
    console.error('Translate error:', error.message);
    res.status(geminiErrorStatus(error)).json({ error: 'Translation failed' });
  }
});

app.post('/api/text/summarize', async (req, res) => {
  if (!requireGemini(req, res)) return;
  const { text, language } = req.body;
  if (typeof text !== 'string' || text.trim().length < 20) return res.status(400).json({ error: 'Not enough text to summarize' });
  if (text.length > 60000) return res.status(400).json({ error: 'Text is too long' });
  const writeIn = LANG_NAMES[language] || 'the same language as the text';
  try {
    const result = await geminiJSON(
      [{ text: `Summarize this transcript. Write in ${writeIn}. Give a short summary (2-4 sentences), up to 8 key points, any action items, and chapters. Each chapter has a time in seconds (use the [seconds] markers in the transcript when present, otherwise 0) and a short title.\n\n${text}` }],
      {
        type: 'OBJECT',
        properties: {
          summary: { type: 'STRING' },
          keyPoints: { type: 'ARRAY', items: { type: 'STRING' } },
          actionItems: { type: 'ARRAY', items: { type: 'STRING' } },
          chapters: { type: 'ARRAY', items: { type: 'OBJECT', properties: { time: { type: 'NUMBER' }, title: { type: 'STRING' } }, required: ['time', 'title'] } }
        },
        required: ['summary', 'keyPoints', 'actionItems', 'chapters']
      }
    );
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('Summarize error:', error.message);
    res.status(geminiErrorStatus(error)).json({ error: 'Summary failed' });
  }
});

// ============================================
// IDENTIFY: what is this sound / picture? (Gemini)
// ============================================
const SOUND_SCHEMA = {
  type: 'OBJECT',
  properties: {
    summary: { type: 'STRING' },
    speechOrSoundHeard: { type: 'BOOLEAN' },
    sounds: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
      category: { type: 'STRING' },     // human | animal | machine | nature | music | other
      label: { type: 'STRING' },        // e.g. "Elderly man", "Young girl", "Dog barking"
      details: { type: 'STRING' },
      gender: { type: 'STRING' },       // male | female | unknown | n/a
      ageGroup: { type: 'STRING' },     // baby | child | teenager | young adult | adult | middle-aged | elderly | n/a
      confidence: { type: 'NUMBER' }    // 0 to 1
    }, required: ['category', 'label', 'details', 'gender', 'ageGroup', 'confidence'] } }
  },
  required: ['summary', 'speechOrSoundHeard', 'sounds']
};

app.post('/api/identify/audio', express.raw({ type: () => true, limit: '40mb' }), async (req, res) => {
  if (!requireGemini(req, res)) return;
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Audio body is required' });
  if (!ffmpegPath) return res.status(501).json({ error: 'ffmpeg is not available on this server' });
  try {
    let mp3;
    try { mp3 = await toSpeechMp3(req.body); }
    catch (e) { return res.status(400).json({ error: 'Could not read this audio file' }); }
    const prompt = [
      'Listen carefully and identify every distinct sound source in this audio.',
      'For a human voice, say whether it sounds like a man, woman, boy, girl or baby, and the age group (baby, child, teenager, young adult, adult, middle-aged, elderly), for example "Elderly man" or "Young girl". Voice-based age and gender are estimates, so lower the confidence when unsure.',
      'For an animal, name the most likely species (for example dog, cat, cow, rooster, bird, lion) and what it is doing (barking, meowing, roaring).',
      'Also list other sounds (machines, vehicles, music, water, wind, and so on).',
      'Use category "human", "animal", "machine", "nature", "music" or "other". Use "n/a" for gender and ageGroup when the source is not a person.',
      'Do not name real people. If the audio is silent or unclear, say so and return an empty list. Never invent sounds that are not there.',
      'Write the summary in one or two plain sentences.'
    ].join(' ');
    const result = await geminiJSON([{ inlineData: { mimeType: 'audio/mp3', data: mp3.toString('base64') } }, { text: prompt }], SOUND_SCHEMA, 60000);
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('Identify audio error:', error.message);
    res.status(geminiErrorStatus(error)).json({ error: error.status === 429 ? 'Quota reached, try again in a minute' : 'Could not analyse this sound' });
  }
});

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
app.post('/api/identify/image', express.raw({ type: () => true, limit: '15mb' }), async (req, res) => {
  if (!requireGemini(req, res)) return;
  const mime = String(req.headers['content-type'] || '').split(';')[0].trim();
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Image body is required' });
  if (!IMAGE_TYPES.has(mime)) return res.status(400).json({ error: 'Please use a JPG, PNG, WebP or GIF image' });
  try {
    const prompt = [
      'Look at this picture and say what is in it.',
      'First decide the overall kind: "human" if people are the main subject, "animal", "non-living" for objects, food, vehicles, buildings or scenery, "plant", or "mixed" if several kinds matter.',
      'Then list the main things you can see. For a person, describe them generally (for example "adult man", "young girl", "elderly woman") and what they are doing. For an animal, give the most likely species or breed. For objects, name them.',
      'Never name or identify a real person from their face. Only describe them in general terms.',
      'Be honest about uncertainty and lower the confidence if the image is blurry or unclear. Write the summary in one or two plain sentences.'
    ].join(' ');
    const result = await geminiJSON(
      [{ inlineData: { mimeType: mime, data: req.body.toString('base64') } }, { text: prompt }],
      {
        type: 'OBJECT',
        properties: {
          kind: { type: 'STRING' },
          summary: { type: 'STRING' },
          items: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
            name: { type: 'STRING' }, kind: { type: 'STRING' }, details: { type: 'STRING' }, confidence: { type: 'NUMBER' }
          }, required: ['name', 'kind', 'details', 'confidence'] } }
        },
        required: ['kind', 'summary', 'items']
      },
      60000
    );
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('Identify image error:', error.message);
    res.status(geminiErrorStatus(error)).json({ error: error.status === 429 ? 'Quota reached, try again in a minute' : 'Could not analyse this picture' });
  }
});

// ============================================
// PRESCRIPTION READER (handwritten prescription photo -> medicine list)
// The result is a draft only: the user or a pharmacist confirms every medicine.
// ============================================
// Handwriting needs a stronger model than chat; fall back if it is unavailable.
const rxModels = () => [...new Set([process.env.GEMINI_RX_MODEL || 'gemini-3.8-flash', GEMINI_CHAT_MODEL])];
const RX_SCHEMA = {
  type: 'OBJECT',
  properties: {
    isPrescription: { type: 'BOOLEAN' },
    medicines: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
      written: { type: 'STRING' },   // the line exactly as written
      name: { type: 'STRING' },
      strength: { type: 'STRING' },
      dose: { type: 'STRING' },
      times: { type: 'ARRAY', items: { type: 'STRING', enum: ['morning', 'afternoon', 'evening', 'night'] } },
      food: { type: 'STRING', enum: ['before', 'after', 'any', 'unknown'] },
      days: { type: 'INTEGER' },     // 0 = not written
      everyDays: { type: 'INTEGER' },
      asNeeded: { type: 'BOOLEAN' },
      confidence: { type: 'NUMBER' },
      unclear: { type: 'STRING' }
    }, required: ['written', 'name', 'strength', 'dose', 'times', 'food', 'days', 'everyDays', 'asNeeded', 'confidence', 'unclear'] } }
  },
  required: ['isPrescription', 'medicines']
};

app.post('/api/prescription/read', express.raw({ type: () => true, limit: '15mb' }), async (req, res) => {
  if (!requireGemini(req, res)) return;
  const mime = String(req.headers['content-type'] || '').split(';')[0].trim();
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Image body is required' });
  if (!IMAGE_TYPES.has(mime)) return res.status(400).json({ error: 'Please use a JPG, PNG, WebP or GIF image' });

  const prompt = [
    "This is a photo of a doctor's prescription, often handwritten. Transcribe the medicines on it.",
    'Safety matters more than completeness: never guess and never fill in a usual dose from medical knowledge. Copy only what is written.',
    'If a word or number cannot be read, leave that field empty, lower the confidence and say in "unclear" what to check.',
    '"written" is the line as it appears. Expand shorthand: OD = once a day, BD = twice, TDS = three times, QID = four times, HS = at night, 1+0+1 = morning and night, AC = before food, PC = after food, SOS or PRN = as needed.',
    'Use empty "times" if no timing is written. "days" is the course length, 0 if not written. "everyDays" is 1 for daily, 2 for alternate days, 7 for weekly.',
    "Do not return the patient's or doctor's personal details. If the image is not a prescription, set isPrescription to false and return no medicines."
  ].join(' ');
  const parts = [{ inlineData: { mimeType: mime, data: req.body.toString('base64') } }, { text: prompt }];

  let lastError;
  for (const model of rxModels()) {
    try {
      const result = await geminiJSON(parts, RX_SCHEMA, 25000, model);
      return res.json({ success: true, isPrescription: !!result.isPrescription, medicines: Array.isArray(result.medicines) ? result.medicines : [] });
    } catch (error) {
      lastError = error;
      console.error(`Prescription error (${model}):`, error.message);
    }
  }
  res.status(geminiErrorStatus(lastError)).json({ error: lastError.status === 429 ? 'Quota reached, try again in a minute' : 'Could not read this prescription' });
});

// ============================================
// LANGUAGES & VOICES
// ============================================
app.get('/api/languages', (req, res) => {
  res.json({
    languages: [
      { code: 'en', name: 'English', flag: '🇺🇸' },
      { code: 'ur', name: 'Urdu', flag: '🇵🇰' },
      { code: 'ar', name: 'Arabic', flag: '🇸🇦' },
      { code: 'hi', name: 'Hindi', flag: '🇮🇳' },
      { code: 'es', name: 'Spanish', flag: '🇪🇸' },
      { code: 'fr', name: 'French', flag: '🇫🇷' },
      { code: 'de', name: 'German', flag: '🇩🇪' },
      { code: 'zh', name: 'Chinese', flag: '🇨🇳' },
      { code: 'ja', name: 'Japanese', flag: '🇯🇵' },
      { code: 'ko', name: 'Korean', flag: '🇰🇷' },
      { code: 'pt', name: 'Portuguese', flag: '🇵🇹' },
      { code: 'ru', name: 'Russian', flag: '🇷🇺' },
      { code: 'it', name: 'Italian', flag: '🇮🇹' },
      { code: 'tr', name: 'Turkish', flag: '🇹🇷' },
    ]
  });
});

app.get('/api/styles', (req, res) => {
  res.json({ styles: Object.keys(VOICE_STYLES) });
});

app.get('/api/voices/:language', (req, res) => {
  res.json({ voices: GEMINI_VOICES });
});

// ============================================
// LLM ENDPOINT
// ============================================
const ASSISTANT_PROMPT = 'You are Vozlens Assistant, a friendly voice assistant. Reply in the same language the user speaks. Keep answers short, natural and easy to listen to: no markdown, no bullet lists, no emojis.';
const GEMINI_CHAT_MODEL = process.env.GEMINI_CHAT_MODEL || 'gemini-3.5-flash-lite';

// Accepts either { question } or { messages: [{ role: 'user' | 'assistant', text }] }.
function normalizeChat(body) {
  const history = Array.isArray(body.messages) ? body.messages : [];
  const turns = history
    .filter(m => m && typeof m.text === 'string' && m.text.trim() && (m.role === 'user' || m.role === 'assistant'))
    .slice(-20)
    .map(m => ({ role: m.role, text: m.text.slice(0, 2000) }));
  if (typeof body.question === 'string' && body.question.trim()) {
    turns.push({ role: 'user', text: body.question.slice(0, 2000) });
  }
  return turns;
}

app.post('/api/llm/chat', async (req, res) => {
  const turns = normalizeChat(req.body);
  const last = turns[turns.length - 1];

  if (!last || last.role !== 'user') {
    return res.status(400).json({ error: 'Question is required' });
  }
  const question = last.text;

  try {
    if (process.env.GEMINI_API_KEY) {
      const data = await geminiFetch(`${GEMINI_BASE}/models/${GEMINI_CHAT_MODEL}:generateContent`, {
        systemInstruction: { parts: [{ text: ASSISTANT_PROMPT }] },
        contents: turns.map(t => ({ role: t.role === 'assistant' ? 'model' : 'user', parts: [{ text: t.text }] })),
        generationConfig: { maxOutputTokens: 600 }
      });
      const answer = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('').trim();
      if (answer) return res.json({ answer, success: true });
    }

    // If OpenAI is available and we have a real API key, use it
    if (openai && process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY !== 'demo-key') {
      const completion = await openai.chat.completions.create({
        model: 'gpt-3.5-turbo',
        messages: [
          { role: 'system', content: ASSISTANT_PROMPT },
          ...turns.map(t => ({ role: t.role, content: t.text }))
        ],
        max_tokens: 500
      });
      
      return res.json({ 
        answer: completion.choices[0].message.content,
        success: true
      });
    }

    // Fallback responses (when OpenAI is not available)
    const q = question.toLowerCase().trim();
    let answer;

    if (q.includes('how are you')) {
      answer = 'I am doing great, thank you for asking! How about you?';
    } else if (/\b(hello|hi|hey)\b/.test(q)) {
      answer = 'Hello! How can I help you today?';
    } else if (q.includes('what is your name') || q.includes('who are you')) {
      answer = 'My name is Vozlens Assistant, your personal voice assistant!';
    } else if (/\btime\b/.test(q)) {
      const now = new Date();
      answer = `The current time is ${now.toLocaleTimeString()}`;
    } else if (/\b(date|day)\b/.test(q)) {
      const now = new Date();
      answer = `Today is ${now.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}`;
    } else if (q.includes('vozlens') || q.includes('what can you do')) {
      answer = 'I can help you with text to speech, scanning text from images, and answering your questions!';
    } else {
      answer = "I can only answer a few simple questions right now. Add a GEMINI_API_KEY to the server to unlock full answers.";
    }

    res.json({
      answer,
      success: true,
      note: 'Using fallback responses - add GEMINI_API_KEY for better answers'
    });

  } catch (error) {
    console.error('LLM Error:', error);
    res.status(500).json({ error: 'Failed to get answer' });
  }
});

// ============================================
// HEALTH CHECK
// ============================================
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ============================================
// START SERVER
// ============================================
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Vozlens Backend running on http://localhost:${PORT}`);
  });
}

module.exports = app;