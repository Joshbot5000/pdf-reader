# Interview Copilot

Listens to interview questions and shows **concise, tailored bullet points** (from your CV and live research on the firm) within about 1–2 seconds.

## How it works

| Stage | When | What happens | Speed |
|---|---|---|---|
| **1 · Prep** | Before the interview | Claude searches the web for the firm (news, deals, values, rankings) and turns your CV into a STAR story bank and likely-question prompts. Saved to `data/briefing.md`. You can edit it. | 1–3 min, once |
| **2 · Live** | During | Chrome's speech recognition transcribes. After a ~0.9 s pause the last part of the transcript goes to Claude, which picks out the question and streams 3–5 short bullets using only your briefing. | ~1–2 s to first bullet |

What keeps it fast: no web searching during the live stage, the briefing is prompt-cached (and pre-warmed when you press Start), and the output is capped at about 400 tokens and streamed.

## Setup (once)

You need [Node.js 18+](https://nodejs.org) and Google Chrome.

```bash
cd interview-copilot
npm install
```

Sign in to the Claude API with `ant auth login` (Anthropic CLI; opens a browser), **or** create an API key at console.anthropic.com and run `export ANTHROPIC_API_KEY=sk-ant-...`.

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

## Getting the interviewer's audio

Chrome's speech recognition listens to your **microphone**:
- **In person, or a call on speakers:** works as is.
- **Call on headphones:** the mic can't hear the interviewer. Either use speakers, or route system audio into a virtual input (Mac: [BlackHole](https://existential.audio/blackhole/) + a Multi-Output Device; Windows: VB-Cable) and pick it as Chrome's mic.

## Cost (rough)

The prep run costs a few tens of pence (web searches plus a long briefing). Each live suggestion mostly reads from the cache, at about a penny or less on Opus 5.5 and a fraction of that on Haiku.

## Privacy

Runs on your machine (`localhost` only). Your CV, briefing and transcript go to the Claude API, and Chrome's speech recognition sends audio to Google. Nothing is recorded to disk except `data/briefing.md`.
