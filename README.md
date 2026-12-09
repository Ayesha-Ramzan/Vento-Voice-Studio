# 🎙️ Vento — Voice Studio

**Vento** is a voice studio that runs in the browser. Turn text into real male and female voices with moods, turn recordings into text, scan text from photos, read prescriptions, identify sounds and pictures, talk to a voice assistant, and record and edit audio on a multi-track timeline.

---

## Features

| Feature | Description |
| --- | --- |
| **Text to Speech** | Real male and female voices (Google Gemini), 14 languages, speed control, 16 moods (happy, laughing, crying, whisper, news anchor and more) and your own custom style, plus laugh, sigh and pause sound effects |
| **Download** | Save the voice as MP3, WAV, OGG, M4A or MP4 (audio shown as an animated waveform) |
| **Scan Text** | Take a photo, paste a screenshot (Ctrl+V) or upload an image and get the text back (OCR), then edit, copy or read it aloud |
| **Prescription Reader** | On the Scan Text page: photograph a handwritten prescription, get a draft list of medicines, check and confirm each one, then download calendar reminders. A reading aid, not medical advice |
| **Speech to Text** | Transcribe audio or video in Urdu, English or mixed Urdu-English (and other languages), with speaker labels and timestamps. Summary with key points and chapters, translation, and export as TXT, PDF or SRT subtitles |
| **Identify** | **Sound:** tells a man, woman, boy, girl, baby or elderly person apart, names the animal that is calling, and lists other sounds. **Picture:** says whether a photo shows a human, an animal or something non-living |
| **Voice Assistant** | Chat by voice or typing; your words and the replies appear as text and are spoken. Conversation mode keeps listening and lets you interrupt by talking |
| **Recording Studio** | Record with pause/resume, microphone choice, live waveform and level meter. Multi-track editor: trim, cut, copy, paste, split, merge, fades, volume, speed (keeps pitch), pitch shift, background music, undo and mix export. Auto-saved in your browser |
| **My Recordings** | Save, rename, play, download and delete generated audio |
| **Dark Mode** | Light and dark themes |

---

## Project Structure

```
vento/
├── public/
│   └── index.html       # Single-page React app (CDN-based, no build step)
├── server.js            # Express backend (REST API)
├── package.json         # Node.js dependencies
├── .env.example         # Copy to .env and add your key
├── vercel.json          # Vercel configuration
├── start.bat            # Windows one-click launcher
└── README.md
```

---

## ⚙️ Tech Stack

**Frontend**

- React 18 (via CDN, no build step)
- Babel Standalone (JSX in the browser)
- Tailwind CSS (via CDN)
- Web Audio API, MediaRecorder and IndexedDB (recording studio and editor)
- Web Speech API (voice input for the assistant)
- Tesseract.js (OCR)

**Backend**

- Node.js + Express
- Google Gemini API (voices, transcription, chat, translation, summaries, identification)
- ffmpeg via `ffmpeg-static` (format conversion and waveform video)

---

## Installation & Setup

### Prerequisites

- [Node.js](https://nodejs.org/) **v20.12 or newer**
- A free Google AI key (see step 2)

### 1. Install dependencies

```bash
npm install
```

### 2. Add your free Google key

1. Create a key at https://aistudio.google.com/apikey
2. Copy `.env.example` to `.env` and paste the key after `GEMINI_API_KEY=`

The `.env` file is ignored by git, so your key is never committed.

> **Free tier limits:** Google limits free voice generation to a small number of requests per day for each voice model (about 10). Vento falls back through several voice models automatically and shows "Voice quota reached" when all are used up. Transcription, chat, translation and identification have much higher limits. For heavy use, upgrade your Google AI plan.

### 3. Start the server

**Windows one-click:** double-click `start.bat`

**npm:**

```bash
npm start
```

**Development (auto-reload):**

```bash
npm run dev
```

### 4. Open the app

Go to **http://localhost:3001**

Use Chrome or Edge for the best results. Microphone and camera features need your permission, and they work on `localhost` or HTTPS only.

---

## Configuration

| Variable | Required | Description |
| --- | --- | --- |
| `GEMINI_API_KEY` | Yes | Your Google AI key. Without it the voice, speech to text and identify features show a clear error |
| `GEMINI_TTS_MODEL` | No | Force one voice model instead of the automatic fallback list |
| `GEMINI_CHAT_MODEL` | No | Model for chat, transcription, translation and identification (default `gemini-3.5-flash-lite`) |
| `GEMINI_RX_MODEL` | No | Model for reading prescriptions (default `gemini-3.8-flash`) |
| `OPENAI_API_KEY` | No | Used for assistant answers only when no Gemini key is set |
| `PORT` | No | Server port (default `3001`) |

---

## API Endpoints

### Voice

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/api/tts/synthesize` | Generate speech (WAV). Body: `text`, `voice`, `speed`, `style`, `customStyle` |
| `POST` | `/api/convert?format=` | Convert a WAV body to `mp3`, `ogg`, `m4a`, `wav` or `mp4` |
| `POST` | `/api/tts/generate` | Save a text-to-speech entry to recordings |
| `GET` | `/api/voices/:language` | List the available voices |
| `GET` | `/api/styles` | List the mood presets |

### Text and audio understanding

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/api/stt/transcribe?lang=&speakers=` | Transcribe an audio or video body into timestamped segments with speaker labels |
| `POST` | `/api/text/translate` | Translate text into another language |
| `POST` | `/api/text/summarize` | Summary, key points, action items and chapters |
| `POST` | `/api/identify/audio` | Identify the sound sources in a recording |
| `POST` | `/api/identify/image` | Say whether a picture shows a human, an animal or non-living things |
| `POST` | `/api/prescription/read` | Read a prescription photo into a draft medicine list |
| `POST` | `/api/llm/chat` | Assistant reply. Body: `question` and optional `messages` history |

### Recordings and metadata

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/recordings` | List recordings (supports `?search=` and `?filter=`) |
| `GET` | `/api/recordings/:id` | Get one recording |
| `PUT` | `/api/recordings/:id` | Rename a recording |
| `DELETE` | `/api/recordings/:id` | Delete a recording |
| `GET` | `/api/languages` | Supported languages |
| `GET` | `/api/health` | Health check |

---

## How to Use

### Text to Speech

1. Type or paste text (up to 5,000 characters)
2. Pick a language and a **male or female voice**
3. Open **Emotions** to choose a mood, write your own style, or add laugh, sigh and pause effects at the cursor
4. Click **Generate & Save**. The voice is created and shown in the player; nothing downloads automatically
5. Click **Download** and choose MP3, WAV, OGG, M4A or MP4

### Scan Text

Open the camera and take a photo, or paste a screenshot with Ctrl+V, or drop or upload an image. The text appears for you to edit, copy or read aloud.

### Prescription Reader

On **Scan Text**, open the **Prescription** tab and take, upload or paste a photo. Compare each medicine with the paper, correct it and tick it. Once all are ticked you get the daily schedule and can download the reminders (`.ics`) for your phone calendar. It needs `GEMINI_API_KEY`, the photo is sent to Google, and it is not medical advice.

### Speech to Text

Upload an audio or video file, or record from the microphone. Choose the spoken language (or leave it on automatic), then **Convert to text**. Rename speakers, get a summary, translate, or export as TXT, PDF (use "Save as PDF" in the print window) or SRT.

### Identify

Record up to 30 seconds or upload a clip to find out who or what is making a sound. On the Picture tab, take or upload a photo to find out what it shows. Voice age and gender are estimates, and people in pictures are only described in general terms.

### Voice Assistant

Tap the mic and talk, or type. Turn on **Conversation mode** to keep talking back and forth; talk over the assistant to interrupt it. Headphones work best.

### Recording Studio

Record tracks, import audio or add background music. Click a waveform to select a track and drag to select a range, then use the editing buttons. Export the mix, or save it to My Recordings.

---

## Deploying

Vento needs a Node.js host with a writable temp folder, large request bodies and ffmpeg (`ffmpeg-static` is included). It runs well on a VPS, Render, Railway or Fly.io.

On Vercel the app loads and the voice features work, but serverless functions limit request bodies to about 4.5 MB and run for a short time, so uploading long audio or video for speech to text or conversion can fail. Add `GEMINI_API_KEY` in the Vercel project's environment variables.

---

## Troubleshooting

| Problem | Solution |
| --- | --- |
| "Server has no GEMINI_API_KEY set" | Create `.env` from `.env.example` and add your key, then restart the server |
| "Voice quota reached" | The free daily voice limit is used up. Wait, or upgrade your Google AI plan |
| Microphone or camera does not start | Allow permission in the browser. Use `localhost` or HTTPS |
| Speaking to the assistant does nothing | Use Chrome or Edge; Firefox does not support voice input |
| Backend Offline badge | Make sure the server is running on port 3001 |

---

## License

MIT License — free to use, modify, and distribute.
