# AI Viral Shorts Generator

A full-stack AI-powered web application that converts long videos (via YouTube URL or direct MP4/MOV/WEBM upload) into vertical `9:16` YouTube Shorts, Instagram Reels, and TikTok-ready clips with synchronized captions, emojis, multi-language translation, and smart subject reframing.

## Architecture

- **Frontend (`client/`)**: React 19, TypeScript, Tailwind CSS v3, Lucide Icons, Vite.
- **Backend (`server/`)**: Node.js, Express 5, TypeScript, FFmpeg/FFprobe, `yt-dlp`, Google Gemini API (`@google/genai`), Groq Whisper API, Server-Sent Events (SSE), and `archiver` for ZIP exports.

## Features

- **Dual Input**: Paste a YouTube URL (with validation & `yt-dlp` acquisition) or upload MP4/MOV/WEBM with live upload progress.
- **Speech Recognition & Auto Language Detection**: Groq Whisper (`whisper-large-v3-turbo`) with word-level timestamps and automatic audio chunking for long videos (plus optional local Whisper CLI or Gemini audio fallback).
- **AI Highlight Selection**: Google Gemini analyzes the full transcript to select non-overlapping 30–45 second high-retention moments with titles, hooks, and viral scores.
- **Multi-Language Captions & Emojis**: Supports English, Telugu, Hindi, Tamil, Kannada, Malayalam, and more — translating captions while preserving meaning and adding tasteful emojis.
- **5 Caption Modes**: Viral Shorts Style (word-by-word active highlight), Clean Professional, Bold Captions, Minimal Captions, and No Captions.
- **Smart 4:5-in-9:16 Framing & Honest Quality**: Frames landscape sources into a `4:5` centerpiece inside a blurred `9:16` vertical canvas centered on the AI-detected subject (`focalX`), and never artificially upscales.
- **Authentication & Passcode Reset**: Sign In, Create Account, and Forgot Password with 6-digit passcode delivery via SMTP email.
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

## Deploying From GitHub (Render / Railway / Docker)

This repository includes a production `Dockerfile`, `.dockerignore`, and `render.yaml` Blueprint (installing Node 22, FFmpeg, `yt-dlp`, and caption/emoji fonts).

1. **Push to GitHub** (`.gitignore` excludes `.env`, `node_modules/`, `server/data/`, and `server/storage/`):
   ```bash
   git init
   git add .
   git commit -m "Initial commit: AI Viral Shorts Generator"
   git branch -M main
   git remote add origin https://github.com/<your-username>/<your-repo>.git
   git push -u origin main
   ```

2. **Deploy on Render or Railway**:
   - **Render**: New → **Blueprint** (or **Web Service** with **Docker** runtime) → select your GitHub repo. Set environment variables (`GEMINI_API_KEY`, `GROQ_API_KEY`, `CLIENT_ORIGIN=https://<your-app>.onrender.com`, and `SMTP_*` for password reset emails).
   - **Railway**: New Project → **Deploy from GitHub repo** (auto-detects `Dockerfile`). Add a Volume mounted at `/app/server/data` for user persistence and set the same environment variables (`PORT=3001`, `GEMINI_API_KEY`, `GROQ_API_KEY`, `AUTH_SECRET`, `CLIENT_ORIGIN`, `SMTP_*`).
