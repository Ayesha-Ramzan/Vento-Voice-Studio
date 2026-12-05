const express = require('express');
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
const dataRoot = process.env.VERCEL ? path.join(os.tmpdir(), 'vento') : path.join(__dirname, 'tmp');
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

app.get('/api/voices/:language', (req, res) => {
  const voicesMap = {
    en: [{ id: 'en-m-1', name: 'James', gender: 'Male' }, { id: 'en-f-1', name: 'Sarah', gender: 'Female' }, { id: 'en-n-1', name: 'Alex', gender: 'Neutral' }],
    ur: [{ id: 'ur-m-1', name: 'Ahmed', gender: 'Male' }, { id: 'ur-f-1', name: 'Ayesha', gender: 'Female' }],
    ar: [{ id: 'ar-m-1', name: 'Omar', gender: 'Male' }, { id: 'ar-f-1', name: 'Layla', gender: 'Female' }],
    hi: [{ id: 'hi-m-1', name: 'Raj', gender: 'Male' }, { id: 'hi-f-1', name: 'Priya', gender: 'Female' }],
    es: [{ id: 'es-m-1', name: 'Carlos', gender: 'Male' }, { id: 'es-f-1', name: 'Maria', gender: 'Female' }],
    fr: [{ id: 'fr-m-1', name: 'Pierre', gender: 'Male' }, { id: 'fr-f-1', name: 'Sophie', gender: 'Female' }],
    de: [{ id: 'de-m-1', name: 'Hans', gender: 'Male' }, { id: 'de-f-1', name: 'Anna', gender: 'Female' }],
    zh: [{ id: 'zh-m-1', name: 'Li Wei', gender: 'Male' }, { id: 'zh-f-1', name: 'Mei', gender: 'Female' }],
    ja: [{ id: 'ja-m-1', name: 'Takeshi', gender: 'Male' }, { id: 'ja-f-1', name: 'Yuki', gender: 'Female' }],
    ko: [{ id: 'ko-m-1', name: 'Minho', gender: 'Male' }, { id: 'ko-f-1', name: 'Jiyeon', gender: 'Female' }],
    pt: [{ id: 'pt-m-1', name: 'João', gender: 'Male' }, { id: 'pt-f-1', name: 'Ana', gender: 'Female' }],
    ru: [{ id: 'ru-m-1', name: 'Dmitri', gender: 'Male' }, { id: 'ru-f-1', name: 'Natasha', gender: 'Female' }],
    it: [{ id: 'it-m-1', name: 'Marco', gender: 'Male' }, { id: 'it-f-1', name: 'Giulia', gender: 'Female' }],
    tr: [{ id: 'tr-m-1', name: 'Mehmet', gender: 'Male' }, { id: 'tr-f-1', name: 'Ayşe', gender: 'Female' }],
  };
  res.json({ voices: voicesMap[req.params.language] || [] });
});

// ============================================
// LLM ENDPOINT
// ============================================
app.post('/api/llm/chat', async (req, res) => {
  const { question } = req.body;

  if (typeof question !== 'string' || !question.trim()) {
    return res.status(400).json({ error: 'Question is required' });
  }

  try {
    // If OpenAI is available and we have a real API key, use it
    if (openai && process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY !== 'demo-key') {
      const completion = await openai.chat.completions.create({
        model: 'gpt-3.5-turbo',
        messages: [
          { role: 'system', content: 'You are Vento Assistant, a helpful and friendly voice assistant. Keep your answers concise and easy to understand, suitable for being read aloud.' },
          { role: 'user', content: question }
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
      answer = 'My name is Vento Assistant, your personal voice assistant!';
    } else if (/\btime\b/.test(q)) {
      const now = new Date();
      answer = `The current time is ${now.toLocaleTimeString()}`;
    } else if (/\b(date|day)\b/.test(q)) {
      const now = new Date();
      answer = `Today is ${now.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}`;
    } else if (q.includes('vento') || q.includes('what can you do')) {
      answer = 'I can help you with text to speech, scanning text from images, and answering your questions!';
    } else {
      answer = "I can only answer a few simple questions right now. Add an OpenAI API key to the server to unlock full answers.";
    }

    res.json({
      answer,
      success: true,
      note: 'Using fallback responses - add OpenAI API key for better answers'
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
    console.log(`Vento Backend running on http://localhost:${PORT}`);
  });
}

module.exports = app;