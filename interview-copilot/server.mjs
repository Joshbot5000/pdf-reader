// Interview Copilot - local server (runs only on this computer).
//   Double-click "Start Interview Copilot.command", or: npm install && npm start
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import * as store from "./store.mjs";
import { gemini, MODELS, PROMPTS, streamText, generateText, friendlyError } from "./gemini.mjs";
import { LiveTranscriber, findWorkingTranscriber } from "./transcriber.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(here, "public");
const PORT = Number(process.env.PORT || 3939);
const ALLOWED_ORIGINS = new Set([`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`]);

async function ai() {
  const { geminiKey } = await store.getSettings();
  const key = process.env.GEMINI_API_KEY || geminiKey;
  return key ? gemini(key) : null;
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

function json(res, status, obj) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(obj));
}

function ndjson(res) {
  res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-cache" });
  return (obj) => {
    if (!res.writableEnded) res.write(JSON.stringify(obj) + "\n");
  };
}

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

async function serveStatic(req, res, pathname) {
  const rel = pathname === "/" ? "index.html" : pathname.slice(1);
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) return json(res, 403, { error: "forbidden" });
  try {
    const body = await fs.readFile(file);
    res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream", "cache-control": "no-cache" });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end("Not found");
  }
}

function summary(iv) {
  return {
    id: iv.id,
    firm: iv.firm,
    role: iv.role,
    stage: iv.stage,
    date: iv.date,
    createdAt: iv.createdAt,
    researchStatus: iv.research ? "ready" : "none",
    sessions: (iv.sessions || []).length,
  };
}

function keyHint(key) {
  return key ? `••••${key.slice(-4)}` : "";
}

// Abort the work when the browser goes away.
function abortOnClose(req, res) {
  const ctrl = new AbortController();
  req.on("close", () => {
    if (!res.writableFinished) ctrl.abort();
  });
  return ctrl.signal;
}

// ---------------------------------------------------------------------------
// Settings & key
// ---------------------------------------------------------------------------
async function getState(_req, res) {
  const settings = await store.getSettings();
  const key = process.env.GEMINI_API_KEY || settings.geminiKey;
  json(res, 200, {
    hasKey: !!key,
    keyHint: keyHint(key),
    keyFromEnv: !!process.env.GEMINI_API_KEY,
    settings: { speed: settings.speed, liveResearch: settings.liveResearch, language: settings.language, transcribeModel: settings.transcribeModel || null },
    profile: await store.getProfile(),
    interviews: (await store.listInterviews()).map(summary),
  });
}

async function putSettings(req, res) {
  const { speed, liveResearch, language } = await readJson(req);
  const patch = {};
  if (["fast", "sharp"].includes(speed)) patch.speed = speed;
  if (typeof liveResearch === "boolean") patch.liveResearch = liveResearch;
  if (["en-GB", "en-US", "en-IE", "en-AU"].includes(language)) patch.language = language;
  await store.saveSettings(patch);
  json(res, 200, { ok: true });
}

// Check a key really works (text + live transcription) before saving it.
async function testKey(key) {
  const client = gemini(key);
  try {
    await generateText({ ai: client, models: MODELS.fast, contents: "Reply with the single word: ready", thinking: "minimal" });
  } catch (err) {
    return { ok: false, error: friendlyError(err) };
  }
  const t = await findWorkingTranscriber(client, {});
  return { ok: true, transcription: t };
}

async function postKey(req, res) {
  const body = await readJson(req);
  const settings = await store.getSettings();
  const key = (body.key || "").trim() || process.env.GEMINI_API_KEY || settings.geminiKey;
  if (!key) return json(res, 200, { ok: false, error: "Paste your API key first." });
  if (!/^[\w-]{20,}$/.test(key)) return json(res, 200, { ok: false, error: "That doesn't look like a Google API key (they usually start with “AIza”)." });
  const result = await testKey(key);
  if (result.ok) {
    await store.saveSettings({
      ...(body.key ? { geminiKey: key } : {}),
      transcribeModel: result.transcription.ok ? result.transcription.model : null,
    });
  }
  json(res, 200, { ...result, keyHint: keyHint(key) });
}

// ---------------------------------------------------------------------------
// Profile (the app's memory of you)
// ---------------------------------------------------------------------------
async function putProfile(req, res) {
  const { name, target, about, cvText } = await readJson(req);
  const patch = {};
  for (const [k, v] of Object.entries({ name, target, about, cvText })) if (typeof v === "string") patch[k] = v;
  json(res, 200, await store.saveProfile(patch));
}

async function postCv(req, res) {
  const { fileName = "", pdfBase64, text } = await readJson(req);
  let cvText = text;
  if (pdfBase64) {
    const client = await ai();
    if (!client) return json(res, 400, { error: "Connect your Google AI key first (Settings)." });
    try {
      const r = await generateText({
        ai: client,
        models: MODELS.research,
        thinking: "low",
        contents: [{ role: "user", parts: [{ inlineData: { mimeType: "application/pdf", data: pdfBase64 } }, { text: PROMPTS.extractCv }] }],
      });
      cvText = r.text.trim();
    } catch (err) {
      return json(res, 502, { error: friendlyError(err) });
    }
  }
  if (!cvText) return json(res, 400, { error: "Couldn't read any text from that file." });
  json(res, 200, await store.saveProfile({ cvText, cvFileName: fileName }));
}

async function postStoryBank(req, res) {
  const emit = ndjson(res);
  const signal = abortOnClose(req, res);
  const client = await ai();
  if (!client) return emit({ type: "error", error: "Connect your Google AI key first (Settings)." }), res.end();
  const profile = await store.getProfile();
  if (!profile.cvText && !profile.about) return emit({ type: "error", error: "Add your CV or some notes about yourself first." }), res.end();
  try {
    let text = "";
    for await (const part of streamText({ ai: client, models: MODELS.research, contents: PROMPTS.storyBank(profile), thinking: "medium", signal })) {
      if (part.text) {
        text += part.text;
        emit({ type: "text", text: part.text });
      }
    }
    const start = text.indexOf("## ");
    const saved = await store.saveProfile({ storyBank: (start >= 0 ? text.slice(start) : text).trim() });
    emit({ type: "done", profile: saved });
  } catch (err) {
    if (!signal.aborted) emit({ type: "error", error: friendlyError(err) });
  }
  res.end();
}

// ---------------------------------------------------------------------------
// Interviews
// ---------------------------------------------------------------------------
const IV_FIELDS = ["firm", "role", "stage", "date", "jobAd", "notes", "research"];

async function postInterview(req, res) {
  const body = await readJson(req);
  if (!body.firm?.trim()) return json(res, 400, { error: "Add the firm's name." });
  const iv = { sessions: [] };
  for (const f of IV_FIELDS) if (typeof body[f] === "string") iv[f] = body[f].trim();
  json(res, 200, await store.saveInterview(iv));
}

async function putInterview(req, res, id) {
  const iv = await store.getInterview(id);
  if (!iv) return json(res, 404, { error: "Not found" });
  const body = await readJson(req);
  for (const f of IV_FIELDS) if (typeof body[f] === "string") iv[f] = body[f];
  json(res, 200, await store.saveInterview(iv));
}

async function postSession(req, res, id) {
  const iv = await store.getInterview(id);
  if (!iv) return json(res, 404, { error: "Not found" });
  const { transcript = "", prompts = [], startedAt, endedAt } = await readJson(req);
  if (!transcript.trim() && !prompts.length) return json(res, 200, iv);
  iv.sessions = [{ startedAt, endedAt, transcript, prompts }, ...(iv.sessions || [])].slice(0, 10);
  json(res, 200, await store.saveInterview(iv));
}

// Firm research: Google Search grounding first, then simpler fallbacks.
async function postResearch(req, res, id) {
  const emit = ndjson(res);
  const signal = abortOnClose(req, res);
  const client = await ai();
  const iv = await store.getInterview(id);
  if (!client || !iv) {
    emit({ type: "error", error: !client ? "Connect your Google AI key first (Settings)." : "Interview not found." });
    return res.end();
  }
  const profile = await store.getProfile();
  const attempts = [
    { tools: [{ googleSearch: {} }, { urlContext: {} }], label: "Searching the web" },
    { tools: [{ googleSearch: {} }], label: "Searching the web" },
    { tools: undefined, label: "Web search unavailable on this key: writing from Gemini's own knowledge", offline: true },
  ];
  let lastErr;
  for (const attempt of attempts) {
    let text = "";
    try {
      emit({ type: "status", text: `${attempt.label}…` });
      let sources = [];
      for await (const part of streamText({
        ai: client,
        models: MODELS.research,
        contents: PROMPTS.research(iv, profile),
        tools: attempt.tools,
        thinking: "medium",
        signal,
      })) {
        if (part.text) {
          if (!text) emit({ type: "status", text: "Writing your research…" });
          text += part.text;
          emit({ type: "text", text: part.text });
        } else if (part.done) sources = part.sources;
      }
      const start = text.indexOf("## ");
      let research = (start >= 0 ? text.slice(start) : text).trim();
      if (attempt.offline) research = `> Written without live web search, so recent news may be missing or out of date.\n\n${research}`;
      if (sources.length) research += `\n\n## Sources\n${sources.slice(0, 15).map((s) => `- [${s.title}](${s.uri})`).join("\n")}`;
      iv.research = research;
      iv.researchedAt = new Date().toISOString();
      await store.saveInterview(iv);
      emit({ type: "done", interview: iv });
      return res.end();
    } catch (err) {
      if (signal.aborted) return res.end();
      lastErr = err;
      if (text) break; // failed mid-way: don't silently start over
      if (attempt.tools && /tool|search|grounding|url_context|not supported|billing|paid|400|403|429/i.test(String(err?.message) + err?.status)) continue;
      break;
    }
  }
  emit({ type: "error", error: friendlyError(lastErr) });
  res.end();
}

// ---------------------------------------------------------------------------
// Live prompts
// ---------------------------------------------------------------------------
async function postSuggest(req, res) {
  const { interviewId, transcript = "", question = "" } = await readJson(req);
  const emit = ndjson(res);
  const signal = abortOnClose(req, res);
  const client = await ai();
  if (!client) return emit({ type: "error", error: "Connect your Google AI key first (Settings)." }), res.end();
  const [settings, profile, iv] = await Promise.all([store.getSettings(), store.getProfile(), interviewId ? store.getInterview(interviewId) : null]);
  const system = PROMPTS.live(profile, iv);
  let user = `<transcript>\n${transcript.slice(-2500) || "(empty)"}\n</transcript>\n`;
  user += question ? `Answer this interviewer question: "${question}"` : "Give prompts for the interviewer's latest question (or — if there isn't one).";

  const t0 = Date.now();
  let first = true;
  const forward = (text) => {
    if (!text) return;
    if (first) emit({ type: "first", ms: Date.now() - t0 }), (first = false);
    emit({ type: "text", text });
  };

  // The first line is "SEARCH: <query|none>". Hold text back until it's complete.
  let head = "";
  let headDone = false;
  let researchJob = null;
  const isHeaderPrefix = (s) => {
    const u = s.trimStart().toUpperCase();
    return "SEARCH:".startsWith(u.slice(0, 7)) || u.startsWith("SEARCH:");
  };
  const onText = (t) => {
    if (headDone) return forward(t);
    head += t;
    if (!isHeaderPrefix(head)) return (headDone = true), forward(head);
    const nl = head.indexOf("\n");
    if (nl < 0) return;
    headDone = true;
    const query = head.slice(0, nl).replace(/^\s*SEARCH:\s*/i, "").trim();
    if (settings.liveResearch && query && !/^none\.?$/i.test(query)) {
      researchJob = liveResearch({ client, query, question, emit, signal });
    }
    forward(head.slice(nl + 1).replace(/^\s*\n/, ""));
  };

  try {
    let model;
    for await (const part of streamText({
      ai: client,
      models: settings.speed === "sharp" ? MODELS.sharp : MODELS.fast,
      system,
      contents: user,
      thinking: "minimal",
      maxOutputTokens: 400,
      signal,
    })) {
      if (part.text) onText(part.text);
      else model = part.model;
    }
    emit({ type: "done", ms: Date.now() - t0, model });
    if (researchJob) await researchJob;
  } catch (err) {
    if (!signal.aborted) emit({ type: "error", error: friendlyError(err) });
  }
  res.end();
}

async function liveResearch({ client, query, question, emit, signal }) {
  emit({ type: "research_start", query });
  try {
    let sources = [];
    for await (const part of streamText({
      ai: client,
      models: MODELS.fast,
      contents: PROMPTS.liveResearch(query, question),
      tools: [{ googleSearch: {} }],
      thinking: "minimal",
      signal,
    })) {
      if (part.text) emit({ type: "research_text", text: part.text });
      else if (part.done) sources = part.sources;
    }
    emit({ type: "research_done", sources: sources.slice(0, 3).map((s) => s.title) });
  } catch (err) {
    if (!signal.aborted) emit({ type: "research_error", error: friendlyError(err) });
  }
}

// ---------------------------------------------------------------------------
// Audio relay: browser -> WebSocket -> Gemini Live -> transcript back.
// Binary frames: first byte = channel (0 interviewer/call, 1 me/mic, 2 room mic), rest = 16 kHz PCM16.
// ---------------------------------------------------------------------------
const CHANNELS = ["interviewer", "me", "speaker"];

function vocabularyFrom(...texts) {
  const words = new Set();
  for (const t of texts) {
    for (const m of (t || "").matchAll(/\b[A-Z][\w&'.-]{2,}(?:\s+[A-Z][\w&'.-]{2,}){0,3}\b/g)) {
      words.add(m[0]);
      if (words.size >= 300) return [...words];
    }
  }
  return [...words];
}

async function onAudioSocket(ws, req) {
  const send = (obj) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(obj));
  const client = await ai();
  if (!client) {
    send({ type: "status", level: "error", text: "Connect your Google AI key first (Settings)." });
    return ws.close();
  }
  const params = new URL(req.url, "http://x").searchParams;
  const [settings, profile, iv] = await Promise.all([store.getSettings(), store.getProfile(), store.getInterview(params.get("interview") || "")]);
  const vocabulary = vocabularyFrom(iv?.firm, iv?.role, iv?.research, profile.cvText);

  let modelPromise = settings.transcribeModel
    ? Promise.resolve(settings.transcribeModel)
    : findWorkingTranscriber(client, { language: settings.language, vocabulary }).then(async (r) => {
        if (!r.ok) throw new Error(r.errors.join(" · "));
        await store.saveSettings({ transcribeModel: r.model });
        return r.model;
      });
  modelPromise = modelPromise.catch((err) => {
    send({ type: "status", level: "error", text: `Live transcription isn't available on this key: ${friendlyError(err)}` });
    return null;
  });

  const transcribers = new Map();
  const transcriberFor = (ch) => {
    if (!transcribers.has(ch)) {
      transcribers.set(
        ch,
        (async () => {
          const model = await modelPromise;
          if (!model) return null;
          const t = new LiveTranscriber({
            ai: client,
            model,
            language: settings.language,
            vocabulary,
            onText: (e) => send({ type: "transcript", ch: CHANNELS[ch], ...e }),
            onStatus: (text, level = "info") => send({ type: "status", level, text }),
          });
          await t.start();
          send({ type: "status", level: "ok", text: "Listening" });
          return t;
        })()
      );
    }
    return transcribers.get(ch);
  };

  ws.on("message", async (data, isBinary) => {
    if (!isBinary) return;
    const buf = Buffer.from(data);
    if (buf[0] > 2) return;
    (await transcriberFor(buf[0]))?.send(buf.subarray(1));
  });
  ws.on("close", async () => {
    for (const p of transcribers.values()) (await p)?.close();
  });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, "http://x");
    // Refuse requests from other websites (they could otherwise use your key).
    if (req.method !== "GET" && req.headers.origin && !ALLOWED_ORIGINS.has(req.headers.origin)) return json(res, 403, { error: "forbidden" });
    const m = pathname.match(/^\/api\/interviews\/([a-z0-9-]+)(\/research|\/sessions)?$/);
    const route = `${req.method} ${m ? `/api/interviews/:id${m[2] || ""}` : pathname}`;
    switch (route) {
      case "GET /api/state": return await getState(req, res);
      case "PUT /api/settings": return await putSettings(req, res);
      case "POST /api/key": return await postKey(req, res);
      case "PUT /api/profile": return await putProfile(req, res);
      case "POST /api/profile/cv": return await postCv(req, res);
      case "POST /api/profile/story-bank": return await postStoryBank(req, res);
      case "POST /api/interviews": return await postInterview(req, res);
      case "GET /api/interviews/:id": {
        const iv = await store.getInterview(m[1]);
        return iv ? json(res, 200, iv) : json(res, 404, { error: "Not found" });
      }
      case "PUT /api/interviews/:id": return await putInterview(req, res, m[1]);
      case "DELETE /api/interviews/:id": await store.deleteInterview(m[1]); return json(res, 200, { ok: true });
      case "POST /api/interviews/:id/research": return await postResearch(req, res, m[1]);
      case "POST /api/interviews/:id/sessions": return await postSession(req, res, m[1]);
      case "POST /api/suggest": return await postSuggest(req, res);
      case "DELETE /api/data": await store.deleteEverything(); return json(res, 200, { ok: true });
    }
    if (req.method === "GET" && !pathname.startsWith("/api/")) return await serveStatic(req, res, pathname);
    json(res, 404, { error: "not found" });
  } catch (err) {
    console.error(err);
    if (!res.headersSent) json(res, 500, { error: friendlyError(err) });
    else res.end();
  }
});

new WebSocketServer({ server, path: "/audio", verifyClient: ({ origin }) => ALLOWED_ORIGINS.has(origin) }).on("connection", onAudioSocket);

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Interview Copilot is running at http://localhost:${PORT}`);
});
