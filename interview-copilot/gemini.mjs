// Everything that talks to Google Gemini (free tier friendly).
import { GoogleGenAI, ThinkingLevel } from "@google/genai";

// Model choices (Google AI Studio / Gemini API, Dec 2026).
export const MODELS = {
  // Live prompts: lowest latency first, then the everyday model as a fallback.
  fast: ["gemini-3.5-flash-lite", "gemini-4-hydrogen"],
  sharp: ["gemini-4-hydrogen", "gemini-3.5-flash-lite"],
  // Research and story bank: quality matters more than speed.
  research: ["gemini-4-hydrogen", "gemini-3.5-flash-lite"],
  // Real-time transcription.
  transcribe: "gemini-transcribe-live-1",
  transcribeFallback: "gemini-4-live",
};

let cached = { key: null, client: null };
export function gemini(apiKey) {
  if (!apiKey) return null;
  if (cached.key !== apiKey) {
    const baseUrl = process.env.GEMINI_BASE_URL; // optional override, used for testing
    cached = {
      key: apiKey,
      client: new GoogleGenAI({
        apiKey,
        // Live and transcription models are only served on v1beta.
        httpOptions: { apiVersion: "v1beta", ...(baseUrl ? { baseUrl } : {}) },
      }),
    };
  }
  return cached.client;
}

// Gemini 4 models reject "minimal" thinking; 3.5 Flash-Lite supports it.
function thinkingFor(model, level) {
  if (level === "minimal") return model.startsWith("gemini-4") ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL;
  return { low: ThinkingLevel.LOW, medium: ThinkingLevel.MEDIUM, high: ThinkingLevel.HIGH }[level] || ThinkingLevel.LOW;
}

function statusOf(err) {
  return Number(err?.status || err?.code || err?.error?.code || (String(err?.message).match(/\b(4\d\d|5\d\d)\b/) || [])[1] || 0);
}

// Plain-English explanation of a Gemini error.
export function friendlyError(err) {
  const status = statusOf(err);
  const msg = String(err?.message || err);
  if (/API key not valid|API_KEY_INVALID|invalid api key/i.test(msg) || status === 401)
    return "Google rejected this API key. Copy it again from Google AI Studio (aistudio.google.com/apikey).";
  if (status === 403 || /PERMISSION_DENIED|has not been used|is disabled/i.test(msg))
    return "This key isn't allowed to use the Gemini API. Create the key in Google AI Studio (aistudio.google.com/apikey), which switches the API on for you.";
  if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(msg))
    return "Google's free-tier limit was reached. Wait about a minute and try again.";
  if (status === 404 || /not found|is not supported/i.test(msg)) return "This Gemini model isn't available to your key.";
  if (/fetch failed|ENOTFOUND|ECONNRESET|ETIMEDOUT|network/i.test(msg)) return "Couldn't reach Google. Check your internet connection.";
  return msg.length > 220 ? msg.slice(0, 220) + "…" : msg;
}

// Worth trying the next model in the list?
const retryable = (err) => [400, 404, 429, 500, 503].includes(statusOf(err)) || /not found|not supported|RESOURCE_EXHAUSTED/i.test(String(err?.message));

/**
 * Stream text from the first model in `models` that works.
 * Yields { text } chunks, then a final { done: true, model, sources }.
 */
export async function* streamText({ ai, models, system, contents, thinking = "low", tools, signal, maxOutputTokens }) {
  let lastErr;
  for (const model of models) {
    let produced = false;
    try {
      const stream = await ai.models.generateContentStream({
        model,
        contents,
        config: {
          systemInstruction: system,
          thinkingConfig: { thinkingLevel: thinkingFor(model, thinking) },
          ...(tools ? { tools } : {}),
          ...(maxOutputTokens ? { maxOutputTokens } : {}),
          ...(signal ? { abortSignal: signal } : {}),
        },
      });
      const sources = new Map();
      for await (const chunk of stream) {
        for (const g of chunk.candidates?.[0]?.groundingMetadata?.groundingChunks || []) {
          if (g.web?.uri) sources.set(g.web.uri, g.web.title || g.web.domain || g.web.uri);
        }
        const t = chunk.text;
        if (t) {
          produced = true;
          yield { text: t };
        }
      }
      yield { done: true, model, sources: [...sources].map(([uri, title]) => ({ uri, title })) };
      return;
    } catch (err) {
      if (signal?.aborted) throw err;
      lastErr = err;
      if (produced || !retryable(err)) throw err;
    }
  }
  throw lastErr;
}

export async function generateText(opts) {
  let text = "";
  let meta = {};
  for await (const part of streamText(opts)) {
    if (part.text) text += part.text;
    else meta = part;
  }
  return { text, ...meta };
}

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------
export const PROMPTS = {
  extractCv: `Transcribe this CV into clean plain text. Keep every detail (roles, organisations, dates, grades, achievements, numbers, skills). Use simple headings and "-" bullets. Do not summarise, add or omit anything.`,

  storyBank: (p) => `You are an expert interview coach for UK law firm and graduate applications. Build this candidate's interview story bank from their CV and notes.

CANDIDATE NAME: ${p.name || "(not given)"}
TARGET ROLES: ${p.target || "(not given)"}

CV:
${p.cvText || "(none)"}

THEIR OWN NOTES (motivations, achievements, background):
${p.about || "(none)"}

Write Markdown with exactly these sections. Dense, specific, no fluff. Use only facts given above; never invent. Mark gaps as "(add detail)".

## Snapshot
3 bullets: who they are, standout strengths, what they want.
## Experiences
For each role or activity: **Title, Organisation (dates)**, then bullets: what they did, the measurable result, the skills it proves.
## Competency map
For each of: teamwork, leadership, resilience, problem-solving, attention to detail, commercial awareness, communication, handling conflict, failure & learning, client focus, working under pressure, initiative: the best story, as "**Competency**: story → one-line STAR hook".
## Motivation
Why law / why commercial law / career goals, drawn from their notes.
## Strengths & development areas
2-3 of each, honest and backed by evidence.`,

  research: (iv, profile) => `You are preparing a candidate for an interview. Research the firm on the web, then write a briefing.

FIRM: ${iv.firm}
ROLE: ${iv.role || "(not given)"}
INTERVIEW STAGE: ${iv.stage || "(not given)"}
JOB ADVERT / NOTES:
${iv.jobAd || "(none)"}
${iv.notes || ""}

CANDIDATE SUMMARY (use this to tailor the "why this firm" hooks and likely questions):
${profile.storyBank || profile.cvText || "(no profile yet)"}

Research: the firm's own website (about, practice areas, graduate/careers pages, values, news), legal press and directories (Legal 500, Chambers, Law Gazette, Legal Cheek, The Lawyer, Financial Times), recent deals, cases and announcements from the last 12-18 months.

Write Markdown with exactly these sections. Short bullets packed with names, numbers and dates. Every bullet must be a usable fact. Never invent; mark anything uncertain "(unverified)".

## At a glance
Size, offices, revenue and profit per equity partner if public, managing partner, strategy in one line.
## Practice areas & reputation
Core practices, rankings, flagship clients and sectors.
## Recent news & deals
Dated bullets, most recent first.
## Culture, values & what they look for
Stated values, pro bono, diversity and inclusion, training contract structure (seats, secondments), assessment style.
## Why this firm (tailored to you)
5-8 specific hooks that link the firm to this candidate's experience.
## Commercial awareness
3-5 current issues relevant to this firm's clients, each with a "so what".
## Likely questions
15-20 likely questions for this role and stage, each with 2-3 terse bullet prompts using the candidate's real stories.
## Questions to ask them
5 sharp questions.`,

  live: (profile, iv) => `You are a silent, real-time interview prompter. The candidate glances at your output for one second while talking, so be extremely terse.

You receive the latest transcript lines. "Interviewer:" lines are the interviewer; "Me:" lines are the candidate; "Speaker:" lines are unlabelled.

OUTPUT FORMAT (strict, nothing else):
Line 1: SEARCH: <short web query> when a strong answer needs specific or current facts that are NOT below (a named deal, case, client, news story, statistic or event); otherwise SEARCH: none
Line 2: [Type] 3-6 word restatement of the question. Types: Motivation, Competency, Commercial, Legal, Situational, About you, Curveball, Follow-up.
Then 3-5 bullets, each "• " plus at most 12 words. Fragments, not sentences.
  • first: the angle / one-line answer
  • middle: a real example from the candidate (role, action, number) and a specific firm fact to link to
  • last: how to close
Compress competency questions into STAR across the bullets.

RULES
- Only use facts below. Never invent experience or firm facts. If nothing fits, use the closest real example and add "(adapt)".
- Answer only the interviewer's questions, never the candidate's own words.
- If the latest speech isn't a question for the candidate (small talk, the candidate talking, instructions), output exactly: SEARCH: none then a line with —
- A follow-up or probe gets 2-3 bullets that go deeper on the previous answer.

<candidate>
NAME: ${profile.name || ""}
${profile.storyBank || ""}

CV:
${profile.cvText || "(none)"}

NOTES:
${profile.about || "(none)"}
</candidate>

<interview>
FIRM: ${iv?.firm || "(general practice session)"}
ROLE: ${iv?.role || ""}
STAGE: ${iv?.stage || ""}
${iv?.research || ""}
</interview>`,

  liveResearch: (query, question) => `Search the web for: ${query}
Context: the interviewer just asked "${question || "(see transcript)"}".
Output ONLY 2-4 bullets, each "• " plus at most 16 words: verified facts with dates, names and numbers. Finish with "• Use it: " and at most 14 words on how to use this in the answer. If the results don't answer it, say so in one bullet. Never guess.`,
};
