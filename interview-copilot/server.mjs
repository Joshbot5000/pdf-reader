// Interview Copilot - local server.
// Serves the web UI, relays call audio to Gemini for transcription, and talks to Claude
// for suggestions and live web research. Your keys never reach the browser.
//   npm install && npm start   ->   open http://localhost:3939 in Chrome
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import { WebSocketServer } from "ws";
import { LiveTranscriber, pickLiveModel } from "./transcriber.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(here, "public");
const DATA_DIR = path.join(here, "data");
const BRIEFING_FILE = path.join(DATA_DIR, "briefing.md");
const PROFILE_FILE = path.join(DATA_DIR, "profile.json");
const CONFIG_FILE = path.join(DATA_DIR, "config.json");
const PORT = Number(process.env.PORT || 3939);
const ALLOWED_ORIGINS = new Set([`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`]);

// ---------------------------------------------------------------------------
// Keys: environment variables win; otherwise whatever was saved in the app.
// ---------------------------------------------------------------------------
let config = {};
try {
  config = JSON.parse(await fs.readFile(CONFIG_FILE, "utf8"));
} catch {}

let claudeClient = null;
let claudeKeyUsed;
function claude() {
  const key = process.env.ANTHROPIC_API_KEY || config.anthropicKey || undefined;
  if (!claudeClient || key !== claudeKeyUsed) {
    claudeClient = new Anthropic(key ? { apiKey: key } : {}); // no key: falls back to an `ant auth login` profile
    claudeKeyUsed = key;
  }
  return claudeClient;
}

let geminiClient = null;
let geminiKeyUsed;
function gemini() {
  const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || config.geminiKey;
  if (!key) return null;
  if (!geminiClient || key !== geminiKeyUsed) {
    const baseUrl = process.env.GEMINI_BASE_URL; // optional override (testing / proxies)
    geminiClient = new GoogleGenAI({ apiKey: key, ...(baseUrl ? { httpOptions: { baseUrl } } : {}) });
    geminiKeyUsed = key;
  }
  return geminiClient;
}

// ---------------------------------------------------------------------------
// Live answer models. Latency matters more than anything else here.
// ---------------------------------------------------------------------------
const LIVE_MODELS = {
  // Default: Opus 5.5 at low effort. Strong tailoring, ~1-2s to first bullet.
  opus: { model: "claude-opus-5-5", effort: "low", fallbacks: true },
  // Same model, ~2.5x faster output, 2x the price.
  "opus-fast": { model: "claude-opus-5-5", effort: "low", fallbacks: true, speed: "fast" },
  // Fastest and cheapest; a little less sharp at tailoring.
  haiku: { model: "claude-haiku-5-5", effort: "low", thinkingOff: true },
};

const LIVE_INSTRUCTIONS = `You are a silent interview prompter. The candidate is in a live interview and glances at your output for a second or two while talking. You see a rolling speech-to-text transcript (it may contain recognition errors). Lines starting "Interviewer:" and "Me:" are labelled by audio source; unlabelled text is both voices mixed.

Your job: find the interviewer's most recent question and give the candidate talking points to answer it, tailored to THEIR real experience and THIS firm.

OUTPUT FORMAT (strict):
Line 1: SEARCH: <short web search query> if a strong answer needs current or specific facts that are NOT in the briefing (e.g. the interviewer names a deal, case, client, competitor, news story, statistic, regulation or market event you lack details on); otherwise SEARCH: none
Line 2: the question type in square brackets, then a 3-6 word restatement of the question. Types: [Motivation] [Competency] [Commercial] [Legal/Technical] [Situational] [About you] [Curveball] [Follow-up]
Then 3-5 bullets, each starting with "• ", each at most 12 words. Fragments, not sentences. No filler.
  • first bullet = the angle / one-line answer
  • middle bullets = a specific example from the candidate's background (name the job/role, the action, the number/result) and a specific firm fact to link to (a deal, client, value, practice area, news item)
  • last bullet = how to close or tie back to the role
Use STAR for competency questions (Situation/Task -> Action -> Result) compressed into the bullets.
Even when you request a search, still give the best bullets you can right away from what you know.

RULES:
- Only use facts from the candidate profile and briefing below. Never invent experience, numbers or firm facts. If nothing fits, suggest the closest real example and say "(adapt)".
- Only answer questions asked by the interviewer, never the candidate's own words.
- If the latest speech is the candidate talking, small talk, or not a question, output exactly two lines: SEARCH: none, then —
- If it is a follow-up/probe on the previous answer, give 2-3 bullets that go deeper.
- No preamble, no headings beyond line 2, no markdown other than the bullets.`;

const RESEARCH_INSTRUCTIONS = (query, question) => `RESEARCH MODE: ignore the live output format above.
The interviewer's question: "${question || "(see transcript)"}"
Search the web for: ${query}
Use at most 2 searches. Write nothing before searching. Then output ONLY:
2-4 bullets starting "• ", each at most 16 words: verified facts with dates, names and numbers.
A final bullet "• Use it: ..." saying in at most 14 words how to weave this into the answer for this firm.
If the results don't answer it, output one bullet saying so. Never guess.`;

let briefingCache = null;
async function loadBriefing() {
  if (briefingCache !== null) return briefingCache;
  try {
    briefingCache = await fs.readFile(BRIEFING_FILE, "utf8");
  } catch {
    briefingCache = "";
  }
  return briefingCache;
}

function liveSystem(briefing) {
  // Stable prefix: identical bytes every call, so it stays in the prompt cache.
  return [
    {
      type: "text",
      text: `${LIVE_INSTRUCTIONS}\n\n<briefing>\n${briefing || "(No briefing saved yet - answer generically but still concisely.)"}\n</briefing>`,
      cache_control: { type: "ephemeral" },
    },
  ];
}

function liveParams(modelKey, briefing) {
  const cfg = LIVE_MODELS[modelKey] || LIVE_MODELS.opus;
  const params = {
    model: cfg.model,
    max_tokens: 400,
    system: liveSystem(briefing),
    output_config: { effort: cfg.effort },
  };
  if (cfg.thinkingOff) params.thinking = { type: "disabled" };
  if (cfg.speed) params.speed = cfg.speed;
  if (cfg.fallbacks) {
    // If the model declines, the API reruns the request on a suitable fallback model.
    params.betas = ["server-side-fallback-2026-07-01"];
    params.fallbacks = "default";
  }
  return params;
}

function buildLiveUser({ transcript, question }) {
  const recent = (transcript || "").slice(-2500);
  let text = `<recent_transcript>\n${recent || "(empty)"}\n</recent_transcript>`;
  if (question) text += `\n\nThe candidate flagged this as the question to answer: "${question}"`;
  else text += `\n\nGive talking points for the interviewer's latest question (or output — if there isn't one).`;
  return text;
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------
async function readJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res, status, obj) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
}

function startNdjson(res) {
  res.writeHead(200, {
    "content-type": "application/x-ndjson",
    "cache-control": "no-cache",
    "x-accel-buffering": "no",
  });
  return (obj) => {
    if (!res.writableEnded) res.write(JSON.stringify(obj) + "\n");
  };
}

function describeError(err) {
  if (err instanceof Anthropic.AuthenticationError || /authentication method/i.test(err?.message || ""))
    return "No working Claude API key. Add one under Prep → Settings, or run `ant auth login`, then retry.";
  if (err instanceof Anthropic.RateLimitError) return "Rate limited by the API - wait a moment and retry.";
  if (err instanceof Anthropic.APIError) return `API error ${err.status}: ${err.message}`;
  return err?.message || String(err);
}

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

async function serveStatic(req, res) {
  const url = new URL(req.url, "http://x");
  const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) return sendJson(res, 403, { error: "forbidden" });
  try {
    const body = await fs.readFile(file);
    res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end("Not found");
  }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

// Build the pre-interview briefing: firm research (web search) + CV story bank.
async function handlePrep(req, res) {
  const body = await readJson(req);
  const { firm = "", role = "", jobDescription = "", notes = "", cvText = "", cvPdfBase64 = "" } = body;
  const emit = startNdjson(res);

  const content = [];
  if (cvPdfBase64) {
    content.push({
      type: "document",
      source: { type: "base64", media_type: "application/pdf", data: cvPdfBase64 },
      title: "Candidate CV",
    });
  }
  content.push({
    type: "text",
    text: `Build an interview briefing pack.

FIRM: ${firm}
ROLE: ${role}
JOB DESCRIPTION / ADVERT:
${jobDescription || "(not provided)"}

CANDIDATE CV (text, if provided):
${cvText || (cvPdfBase64 ? "(see attached PDF)" : "(not provided)")}

CANDIDATE'S OWN NOTES (motivations, achievements, anything else):
${notes || "(none)"}

Research the firm on the web first: its own website (about, practice areas, careers/graduate pages, values, recent news), legal press and directories (e.g. Legal 500, Chambers, Law Gazette, Legal Cheek, The Lawyer), recent deals, cases and announcements from the last 12-18 months, and its recruitment process if relevant. Prefer primary and reputable sources.

Then write the briefing in Markdown with exactly these sections. Be dense and factual: short bullets, numbers, names, dates. This will be fed to a live prompter, so every bullet should be a usable fact.

## 1. Firm snapshot
(size, offices, revenue/PEP if public, core practice areas & rankings, key clients/sectors, managing partner, strategy)
## 2. Recent news, deals & cases (with dates)
## 3. Culture, values & what they look for
(stated values, CSR/pro bono, D&I, training contract / role structure, seats, secondments, assessment style)
## 4. "Why this firm" hooks
(5-8 specific, differentiating reasons that connect to the candidate)
## 5. Candidate profile & story bank
(every role/experience from the CV and notes, each as: what, when, key actions, measurable results, skills it proves; then a list mapping competencies -> best story: teamwork, leadership, resilience, problem-solving, attention to detail, commercial awareness, communication, handling conflict, failure/learning, client focus, working under pressure)
## 6. Likely questions with talking points
(15-25 likely questions across motivation, competency, commercial, situational and role-specific; for each, 2-4 terse bullets drawing on sections 1-5)
## 7. Commercial awareness talking points
(3-5 current market/legal-sector issues relevant to this firm, each with a one-line "so what for the firm/clients")
## 8. Smart questions to ask them

Do not invent anything. If something could not be verified, leave it out or mark it "(unverified)". End with a "Sources" list of URLs.`,
  });

  const params = {
    model: "claude-opus-5-5",
    max_tokens: 32000,
    output_config: { effort: "high" },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    tools: [
      { type: "web_search_20260318", name: "web_search", max_uses: 15 },
      { type: "web_fetch_20260318", name: "web_fetch", max_uses: 10 },
    ],
  };
  const messages = [{ role: "user", content }];

  try {
    let finalText = "";
    let container;
    for (let i = 0; i < 6; i++) {
      const stream = claude().beta.messages.stream({ ...params, messages, ...(container ? { container } : {}) });
      for await (const event of stream) {
        if (event.type === "content_block_start") {
          const b = event.content_block;
          if (b.type === "server_tool_use") {
            const what = b.name === "web_search" ? "Searching" : "Reading";
            emit({ type: "status", text: `${what}…` });
          }
        } else if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          emit({ type: "text", text: event.delta.text });
        }
      }
      const msg = await stream.finalMessage();
      if (msg.container?.id) container = msg.container.id;
      for (const b of msg.content) if (b.type === "text") finalText += b.text;
      if (msg.stop_reason === "refusal") throw new Error("The model declined this request.");
      if (msg.stop_reason !== "pause_turn") break;
      messages.push({ role: "assistant", content: msg.content }); // resume the server-side search loop
    }

    // Keep only the briefing itself (drop any chatter before the first heading).
    const start = finalText.indexOf("## 1.");
    const briefing = (start >= 0 ? finalText.slice(start) : finalText).trim();
    const header = `# Interview briefing: ${role || "role"} at ${firm || "firm"}\n\n`;
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(BRIEFING_FILE, header + briefing);
    await fs.writeFile(PROFILE_FILE, JSON.stringify({ firm, role, updated: new Date().toISOString() }, null, 2));
    briefingCache = header + briefing;
    emit({ type: "done", briefing: briefingCache });
  } catch (err) {
    emit({ type: "error", error: describeError(err) });
  }
  res.end();
}

async function handleGetBriefing(_req, res) {
  let profile = {};
  try {
    profile = JSON.parse(await fs.readFile(PROFILE_FILE, "utf8"));
  } catch {}
  sendJson(res, 200, { briefing: await loadBriefing(), profile });
}

async function handleSaveBriefing(req, res) {
  const { briefing = "" } = await readJson(req);
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(BRIEFING_FILE, briefing);
  briefingCache = briefing;
  sendJson(res, 200, { ok: true });
}

// Which keys are set (never returns the keys themselves).
function keyStatus() {
  return {
    claude: !!(process.env.ANTHROPIC_API_KEY || config.anthropicKey),
    gemini: !!(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || config.geminiKey),
  };
}

async function handleGetConfig(_req, res) {
  sendJson(res, 200, keyStatus());
}

async function handleSaveConfig(req, res) {
  const { anthropicKey, geminiKey } = await readJson(req);
  if (typeof anthropicKey === "string") config.anthropicKey = anthropicKey.trim() || undefined;
  if (typeof geminiKey === "string") config.geminiKey = geminiKey.trim() || undefined;
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(CONFIG_FILE, JSON.stringify(config, null, 2), { mode: 0o600 });
  sendJson(res, 200, keyStatus());
}

// Check the Gemini key works and which Live model it will use.
async function handleTestGemini(_req, res) {
  const ai = gemini();
  if (!ai) return sendJson(res, 200, { ok: false, message: "No Gemini key saved." });
  try {
    const model = await pickLiveModel(ai);
    sendJson(res, 200, { ok: true, model, message: `Works. Transcribing with ${model}.` });
  } catch (err) {
    sendJson(res, 200, { ok: false, message: err?.message || String(err) });
  }
}

// Pre-warm the prompt cache so the first live question is as fast as later ones.
async function handleWarm(req, res) {
  const { model = "opus" } = await readJson(req);
  const briefing = await loadBriefing();
  try {
    const params = liveParams(model, briefing);
    const r = await claude().beta.messages.create({
      ...params,
      max_tokens: 0,
      messages: [{ role: "user", content: buildLiveUser({ transcript: "" }) }],
    });
    sendJson(res, 200, { ok: true, cached: r.usage?.cache_creation_input_tokens || r.usage?.cache_read_input_tokens || 0 });
  } catch (err) {
    sendJson(res, 200, { ok: false, error: describeError(err) }); // warming is best-effort
  }
}

// Live web research for a question that needs facts the briefing doesn't have.
async function runResearch({ query, question, transcript, model, briefing, emit, signal }) {
  emit({ type: "research_start", query });
  const params = {
    ...liveParams(model, briefing),
    max_tokens: 1200,
    tools: [{ type: "web_search_20260318", name: "web_search", max_uses: 2 }],
  };
  const messages = [
    {
      role: "user",
      content: `${buildLiveUser({ transcript, question })}\n\n${RESEARCH_INSTRUCTIONS(query, question)}`,
    },
  ];
  try {
    const sources = [];
    for (let i = 0; i < 2; i++) {
      const stream = claude().beta.messages.stream({ ...params, messages }, { signal });
      for await (const event of stream) {
        if (event.type === "content_block_start" && event.content_block.type === "server_tool_use") {
          emit({ type: "research_reset" }); // drop any text written before the search
          emit({ type: "research_status", text: "searching the web…" });
        } else if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          emit({ type: "research_text", text: event.delta.text });
        }
      }
      const msg = await stream.finalMessage();
      for (const b of msg.content) {
        if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
          for (const r of b.content) if (r.url) sources.push(r.url);
        }
      }
      if (msg.stop_reason !== "pause_turn") break;
      messages.push({ role: "assistant", content: msg.content });
    }
    const domains = [...new Set(sources.map((u) => new URL(u).hostname.replace(/^www\./, "")))].slice(0, 3);
    emit({ type: "research_done", sources: domains });
  } catch (err) {
    if (!signal.aborted) emit({ type: "research_error", error: describeError(err) });
  }
}

// Live suggestion: stream bullets back as fast as possible; research in parallel if needed.
async function handleSuggest(req, res) {
  const { transcript = "", question = "", model = "opus", research = true } = await readJson(req);
  const emit = startNdjson(res);
  const briefing = await loadBriefing();
  const t0 = Date.now();
  const abort = new AbortController();
  req.on("close", () => {
    if (!res.writableFinished) abort.abort();
  });

  let first = true;
  const forward = (text) => {
    if (!text) return;
    if (first) {
      emit({ type: "first", ms: Date.now() - t0 });
      first = false;
    }
    emit({ type: "text", text });
  };

  // The model's first line is "SEARCH: <query|none>". Hold text back until we've seen it.
  let head = "";
  let headDone = false;
  let researchJob = null;
  const isHeaderPrefix = (s) => {
    const u = s.toUpperCase();
    return "SEARCH:".startsWith(u.slice(0, 7)) || u.startsWith("SEARCH:");
  };
  const onText = (t) => {
    if (headDone) return forward(t);
    head += t;
    if (!isHeaderPrefix(head)) {
      headDone = true;
      return forward(head);
    }
    const nl = head.indexOf("\n");
    if (nl < 0) return;
    headDone = true;
    const query = head.slice(0, nl).replace(/^SEARCH:\s*/i, "").trim();
    if (research && query && !/^none\.?$/i.test(query)) {
      researchJob = runResearch({ query, question, transcript, model, briefing, emit, signal: abort.signal });
    }
    forward(head.slice(nl + 1).replace(/^\s*\n/, ""));
  };

  try {
    const stream = claude().beta.messages.stream(
      { ...liveParams(model, briefing), messages: [{ role: "user", content: buildLiveUser({ transcript, question }) }] },
      { signal: abort.signal }
    );
    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") onText(event.delta.text);
    }
    const msg = await stream.finalMessage();
    emit({
      type: "done",
      ms: Date.now() - t0,
      model: msg.model,
      cacheRead: msg.usage?.cache_read_input_tokens || 0,
      refused: msg.stop_reason === "refusal",
    });
    if (researchJob) await researchJob;
  } catch (err) {
    if (!abort.signal.aborted) emit({ type: "error", error: describeError(err) });
  }
  res.end();
}

// ---------------------------------------------------------------------------
// Audio relay: browser -> (WebSocket) -> here -> Gemini Live -> transcript back.
// Binary frames: first byte is the channel (0 = interviewer / call audio, 1 = me / mic),
// the rest is 16 kHz mono 16-bit PCM.
// ---------------------------------------------------------------------------
const CHANNELS = ["interviewer", "me"];

function handleAudioSocket(ws) {
  const send = (obj) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(obj));
  const ai = gemini();
  if (!ai) {
    send({ type: "status", text: "No Gemini key: add one under Prep → Settings." });
    return ws.close();
  }
  const transcribers = new Map();
  let modelPromise = pickLiveModel(ai).then(
    (m) => (send({ type: "status", text: `transcribing with ${m}` }), m),
    (err) => (send({ type: "status", text: `Gemini error: ${err.message}` }), null)
  );

  async function transcriberFor(ch) {
    if (transcribers.has(ch)) return transcribers.get(ch);
    const p = (async () => {
      const model = await modelPromise;
      if (!model) return null;
      const t = new LiveTranscriber({
        ai,
        model,
        onText: (e) => send({ type: "transcript", ch: CHANNELS[ch], ...e }),
        onStatus: (s) => send({ type: "status", text: `${CHANNELS[ch]}: ${s}` }),
      });
      await t.start();
      return t;
    })();
    transcribers.set(ch, p);
    return p;
  }

  ws.on("message", async (data, isBinary) => {
    if (!isBinary) return;
    const buf = Buffer.from(data);
    const ch = buf[0];
    if (ch > 1) return;
    const t = await transcriberFor(ch);
    t?.send(buf.subarray(1));
  });
  ws.on("close", async () => {
    for (const p of transcribers.values()) (await p)?.close();
  });
}

// ---------------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, "http://x");
    // Block other websites from using this local server (and your API credit).
    if (req.method !== "GET" && req.headers.origin && !ALLOWED_ORIGINS.has(req.headers.origin))
      return sendJson(res, 403, { error: "forbidden origin" });
    if (req.method === "POST" && pathname === "/api/prep") return await handlePrep(req, res);
    if (req.method === "POST" && pathname === "/api/suggest") return await handleSuggest(req, res);
    if (req.method === "POST" && pathname === "/api/warm") return await handleWarm(req, res);
    if (req.method === "GET" && pathname === "/api/briefing") return await handleGetBriefing(req, res);
    if (req.method === "PUT" && pathname === "/api/briefing") return await handleSaveBriefing(req, res);
    if (req.method === "GET" && pathname === "/api/config") return await handleGetConfig(req, res);
    if (req.method === "PUT" && pathname === "/api/config") return await handleSaveConfig(req, res);
    if (req.method === "POST" && pathname === "/api/test-gemini") return await handleTestGemini(req, res);
    if (req.method === "GET") return await serveStatic(req, res);
    sendJson(res, 404, { error: "not found" });
  } catch (err) {
    if (!res.headersSent) sendJson(res, 500, { error: describeError(err) });
    else res.end();
  }
});

const wss = new WebSocketServer({
  server,
  path: "/audio",
  verifyClient: ({ origin }) => ALLOWED_ORIGINS.has(origin),
});
wss.on("connection", handleAudioSocket);

// Listen on localhost only: this is a personal tool.
server.listen(PORT, "127.0.0.1", () => {
  console.log(`Interview Copilot running at http://localhost:${PORT}  (open it in Chrome)`);
});
