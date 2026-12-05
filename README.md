# AI Viral Shorts Generator

A full-stack AI-powered web application that converts long videos (via YouTube URL or direct MP4/MOV/WEBM upload) into vertical `9:16` YouTube Shorts, Instagram Reels, and TikTok-ready clips with synchronized captions, emojis, multi-language translation, and smart subject reframing.

## Architecture

- **Frontend (`client/`)**: React 19, TypeScript, Tailwind CSS v4, Lucide Icons, Vite.
- **Backend (`server/`)**: Node.js, Express 5, TypeScript, FFmpeg/FFprobe, `yt-dlp`, Google Gemini API (`@google/genai`), Groq Whisper API, Server-Sent Events (SSE), and `archiver` for ZIP exports.

## Features

- **Dual Input**: Paste a YouTube URL (with validation & `yt-dlp` acquisition) or upload MP4/MOV/WEBM with live upload progress.
- **Speech Recognition & Auto Language Detection**: Groq Whisper (`whisper-large-v3-turbo`) with word-level timestamps and automatic audio chunking for long videos (plus optional local Whisper CLI or Gemini audio fallback).
- **AI Highlight Selection**: Google Gemini analyzes the full transcript to select non-overlapping 30–45 second high-retention moments with titles, hooks, and viral scores.
- **Multi-Language Captions & Emojis**: Supports English, Telugu, Hindi, Tamil, Kannada, Malayalam, and more — translating captions while preserving meaning and adding tasteful emojis.
- **4 Caption Styles**: Viral Shorts Style (word-by-word active highlight), Clean Professional, Bold Captions, and Minimal Captions.
- **Smart 9:16 Reframing & Honest Quality**: Uses Gemini Vision keyframe focal-point detection to keep the main speaker/subject centered, and preserves maximum native resolution without artificially upscaling to fake 4K.
- **Real-Time Progress & Exports**: Live SSE stage updates, individual MP4 previews & downloads, and one-click `Download All (ZIP)`.

## Setup

1. **Install dependencies**:
   ```bash
   npm run install:all
   ```

2. **Configure environment variables**:
   Copy `.env.example` to `.env` in the project root:
   ```bash
   cp .env.example .env
   ```
   Fill in your API keys in `.env`:
   - `GEMINI_API_KEY`: Required for AI highlight selection, caption translation, emoji enrichment, and smart reframing.
   - `GROQ_API_KEY`: Recommended for fast Whisper speech transcription and word-level timestamps.

3. **Run in development**:
   ```bash
   npm run dev
   ```
   - Frontend: http://localhost:5173
   - Backend API: http://localhost:3001

4. **Build for production**:
   ```bash
   npm run build
   npm start
   ```
