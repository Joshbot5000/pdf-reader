# Interview Copilot

Listens to interview questions and shows **concise, tailored bullet points** (from your CV and live research on the firm) within about 1–2 seconds.

## How it works

| Stage | When | What happens | Speed |
|---|---|---|---|
| **1 · Prep** | Before the interview | Claude searches the web for the firm (news, deals, values, rankings) and turns your CV into a STAR story bank and likely-question prompts. Saved to `data/briefing.md`. You can edit it. | 1–3 min, once |
| **2 · Live** | During | Gemini Live transcribes the **call audio** and **your mic** as two separate streams, so it always knows who is speaking. When the interviewer finishes a question, Claude streams 3–5 short bullets from your briefing. | ~1–2 s to first bullet |
| **Live research** | During, only when needed | If a question needs facts the briefing lacks (a deal, case, news story the interviewer mentions), a web search runs **at the same time** and adds a 🔎 section with sources under the bullets. | +5–10 s, never delays the bullets |

What keeps it fast: the bullets never wait for the web, your briefing is prompt-cached (and pre-warmed when you press Start), the transcription engine signals the instant the interviewer stops talking, and output is short and streamed.

## Quick start on a Mac

1. Install **Node.js** (LTS) from https://nodejs.org, plus Google Chrome.
2. Double-click **`Start Interview Copilot.command`** in this folder. The first time, macOS may block it: right-click the file, choose **Open**, then **Open**. The app installs what it needs and opens in Chrome.
3. Keep the Terminal window open while you use it. Close the window to stop the app.

## Setup by hand (once)

You need [Node.js 18+](https://nodejs.org) and Google Chrome.

```bash
cd interview-copilot
npm install
```

Then add two keys in the app (**Prep → Settings**). They are saved only on your computer, in `data/config.json`:
- **Claude API key** from console.anthropic.com. Alternatively, run `ant auth login` and leave this field blank.
- **Google Gemini API key** from aistudio.google.com. The same key your other apps use works. Press **Test Gemini** to check it and see which Live model it will use.

(Environment variables `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` work too and take priority.)

## Run

```bash
npm start
```

Open **http://localhost:3939** in **Chrome** and allow microphone access.

## Using it

- **Prep tab:** enter the firm, role and job advert, upload your CV (PDF works) and add notes about yourself. Then press *Research firm & build briefing*. Read the result and fix anything wrong. The live prompts are only as good as this text.
- **Live tab:** press *Start listening*.
  - **Auto-detect:** suggestions appear after each pause. If the speech wasn't a question (e.g. you talking), nothing changes.
  - **Space:** "answer the latest question now". **Esc:** clear.
  - **Type a question** in the box to practise without a microphone.
- **Models:** Opus 5.5 (default, best tailoring), Opus 5.5 fast mode (quicker output, 2× price), Haiku 5.5 (fastest and cheapest).

## Hearing the call (works with headphones)

Choose **Audio: Call audio + my mic** and press *Start listening*. Chrome asks what to share:
- **Browser call (Google Meet, Teams or Zoom on the web):** pick that **tab** and switch on **"Also share tab audio"**.
- **Desktop Zoom/Teams app:** pick **Entire screen** and switch on **"Also share system audio"** (Windows, and recent macOS versions). If your Mac doesn't offer system audio, join the call in a browser tab instead.

The video is never used or saved; Chrome only needs a screen share to give access to the audio. You still hear the call normally.

**Mic only (Chrome, free)** is still available as a fallback. It doesn't need a Gemini key, but it can't hear a call on headphones and can't tell voices apart.

## Cost (rough)

The prep run costs a few tens of pence (web searches plus a long briefing). Each live suggestion mostly reads from the cache, at about a penny or less on Opus 5.5 and a fraction of that on Haiku. A live research lookup adds a web search (a few pence). Gemini Live transcription is billed by Google per minute of audio. Check your AI Studio plan; it may fall under the free tier.

## Privacy

Runs on your machine (`localhost` only). Your CV, briefing and transcript go to the Claude API, and call/mic audio goes to Google (Gemini) for transcription. The local server refuses requests from other websites. Nothing is recorded to disk except `data/briefing.md`.
