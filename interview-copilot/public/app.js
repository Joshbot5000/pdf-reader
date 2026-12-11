// Interview Copilot - browser side.
const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------- tabs
document.querySelectorAll(".tab").forEach((btn) =>
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b === btn));
    document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("active", p.id === btn.dataset.tab));
  })
);

// Read a newline-delimited JSON stream from the server.
async function readNdjson(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) onEvent(JSON.parse(line));
    }
  }
}

// ---------------------------------------------------------------- prep
async function loadBriefing() {
  const r = await fetch("/api/briefing");
  const { briefing, profile } = await r.json();
  $("briefing").value = briefing || "";
  if (profile?.firm) {
    $("firm").value = profile.firm;
    $("role").value = profile.role || "";
    $("profileLabel").textContent = `Prepared for: ${profile.role || ""} @ ${profile.firm}`;
  }
}
loadBriefing();

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(",")[1]);
    fr.onerror = reject;
    fr.readAsDataURL(file);
  });
}

$("prepBtn").addEventListener("click", async () => {
  const firm = $("firm").value.trim();
  if (!firm) return alert("Enter the firm name first.");
  const payload = {
    firm,
    role: $("role").value.trim(),
    jobDescription: $("jd").value.trim(),
    notes: $("notes").value.trim(),
    cvText: $("cvText").value.trim(),
  };
  const file = $("cvFile").files[0];
  if (file) {
    if (file.name.toLowerCase().endsWith(".pdf")) payload.cvPdfBase64 = await fileToBase64(file);
    else payload.cvText = (await file.text()) + "\n" + payload.cvText;
  }

  $("prepBtn").disabled = true;
  $("prepStatus").textContent = "Starting research…";
  $("briefing").value = "";
  const started = Date.now();
  try {
    const r = await fetch("/api/prep", { method: "POST", body: JSON.stringify(payload) });
    await readNdjson(r, (ev) => {
      const secs = Math.round((Date.now() - started) / 1000);
      if (ev.type === "status") $("prepStatus").textContent = `${ev.text} (${secs}s)`;
      if (ev.type === "text") {
        $("briefing").value += ev.text;
        $("briefing").scrollTop = $("briefing").scrollHeight;
        $("prepStatus").textContent = `Writing briefing… (${secs}s)`;
      }
      if (ev.type === "done") {
        $("briefing").value = ev.briefing;
        $("prepStatus").textContent = `Done in ${secs}s - saved. Review it, then go to Live.`;
        $("profileLabel").textContent = `Prepared for: ${payload.role} @ ${firm}`;
      }
      if (ev.type === "error") $("prepStatus").textContent = "Error: " + ev.error;
    });
  } catch (e) {
    $("prepStatus").textContent = "Error: " + e.message;
  }
  $("prepBtn").disabled = false;
});

// ---------------------------------------------------------------- keys
async function refreshKeys(state) {
  state = state || (await (await fetch("/api/config")).json());
  $("claudeKeyState").textContent = state.claude ? "✓ saved" : "(not set: or use `ant auth login`)";
  $("geminiKeyState").textContent = state.gemini ? "✓ saved" : "(not set)";
}
refreshKeys();
$("saveKeys").addEventListener("click", async () => {
  const body = {};
  if ($("anthropicKey").value.trim()) body.anthropicKey = $("anthropicKey").value;
  if ($("geminiKey").value.trim()) body.geminiKey = $("geminiKey").value;
  const r = await fetch("/api/config", { method: "PUT", body: JSON.stringify(body) });
  refreshKeys(await r.json());
  $("anthropicKey").value = $("geminiKey").value = "";
  $("keyStatus").textContent = "Saved.";
});
$("testGemini").addEventListener("click", async () => {
  $("keyStatus").textContent = "Testing…";
  const r = await (await fetch("/api/test-gemini", { method: "POST" })).json();
  $("keyStatus").textContent = (r.ok ? "✓ " : "✗ ") + r.message;
});

$("saveBriefing").addEventListener("click", async () => {
  await fetch("/api/briefing", { method: "PUT", body: JSON.stringify({ briefing: $("briefing").value }) });
  $("saveBriefing").textContent = "Saved ✓";
  setTimeout(() => ($("saveBriefing").textContent = "Save edits"), 1500);
});

// ---------------------------------------------------------------- live
const SILENCE_MS = 700; // pause after the interviewer's speech that counts as "finished asking"
const MIN_NEW_WORDS = 4; // ignore tiny fragments ("okay", "right")
const MAX_CARDS = 3;

// Transcript as turns: {who: "interviewer" | "me" | null, text}. null = mixed mic (Chrome mode).
let turns = [];
const interim = { interviewer: "", me: "", null: "" };
let wordsAtLastTrigger = 0;
let silenceTimer = null;
let listening = false;
let lastRequestTime = 0;
let warmTimer = null;
const inflight = new Set();

const LABEL = { interviewer: "Interviewer", me: "Me" };

function addText(who, text) {
  text = text.trim();
  if (!text) return;
  const last = turns[turns.length - 1];
  if (last && last.who === who) last.text += " " + text;
  else turns.push({ who, text });
  if (turns.length > 60) turns = turns.slice(-40);
}

function currentTranscript() {
  const lines = turns.map((t) => (t.who ? `${LABEL[t.who]}: ${t.text}` : t.text));
  for (const who of ["interviewer", "me", "null"]) {
    if (interim[who]) lines.push(who === "null" ? interim[who] : `${LABEL[who]}: ${interim[who]}`);
  }
  return lines.join("\n");
}

// Words spoken by the interviewer (or anyone, in mic mode) - used to decide when to trigger.
function questionWordCount() {
  let n = 0;
  for (const t of turns) if (t.who !== "me") n += t.text.split(/\s+/).length;
  return n + (interim.interviewer + " " + interim.null).trim().split(/\s+/).filter(Boolean).length;
}

function renderTranscript() {
  const box = $("transcript");
  box.innerHTML = "";
  const show = (who, text, isInterim) => {
    const div = document.createElement("div");
    div.className = "line";
    if (who) {
      const w = document.createElement("span");
      w.className = "who-" + who;
      w.textContent = LABEL[who] + ": ";
      div.append(w);
    }
    const t = document.createElement("span");
    if (isInterim) t.id = "interim";
    t.textContent = text;
    div.append(t);
    box.append(div);
  };
  for (const t of turns.slice(-12)) show(t.who, t.text, false);
  for (const who of ["interviewer", "me", "null"]) if (interim[who]) show(who === "null" ? null : who, interim[who], true);
  box.scrollTop = box.scrollHeight;
}

function armSilenceTimer() {
  clearTimeout(silenceTimer);
  silenceTimer = setTimeout(onSilence, SILENCE_MS);
}

function onSilence() {
  if (!$("auto").checked) return;
  const words = questionWordCount();
  if (words - wordsAtLastTrigger < MIN_NEW_WORDS) return;
  wordsAtLastTrigger = words;
  requestSuggestion({});
}

// ---- Mode 1: call audio + mic via Gemini Live (speaker-separated)
let audioCtx = null;
let audioSocket = null;
let streams = [];

async function startCallMode() {
  // 1) The call: share the Zoom/Teams/Meet tab (tick "Share tab audio"), or your whole screen with system audio.
  let display;
  try {
    display = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      systemAudio: "include",
      selfBrowserSurface: "exclude",
    });
  } catch {
    throw new Error("Screen/tab sharing was cancelled - it's needed to hear the call.");
  }
  if (!display.getAudioTracks().length) {
    display.getTracks().forEach((t) => t.stop());
    throw new Error('No call audio. Share again and tick "Share tab audio" (or "Share system audio").');
  }
  // 2) Your voice.
  const mic = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  streams = [display, mic];
  display.getAudioTracks()[0].addEventListener("ended", () => stopListening());

  audioSocket = new WebSocket(`ws://${location.host}/audio`);
  audioSocket.binaryType = "arraybuffer";
  audioSocket.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === "status") $("micState").textContent = m.text;
    if (m.type !== "transcript") return;
    if (m.kind === "interim") {
      interim[m.ch] = m.text;
    } else {
      interim[m.ch] = "";
      addText(m.ch, m.text);
    }
    renderTranscript();
    if (m.ch === "interviewer") {
      armSilenceTimer();
      if (m.finished) {
        clearTimeout(silenceTimer);
        onSilence(); // Gemini says the interviewer finished speaking - go now
      }
    }
  };
  await new Promise((resolve, reject) => {
    audioSocket.onopen = resolve;
    audioSocket.onerror = () => reject(new Error("Could not connect to the local server's audio relay."));
  });

  audioCtx = new AudioContext({ sampleRate: 16000 });
  await audioCtx.audioWorklet.addModule("pcm-worklet.js");
  const sink = audioCtx.createGain();
  sink.gain.value = 0; // keep the graph running without playing anything back
  sink.connect(audioCtx.destination);
  [display, mic].forEach((stream, ch) => {
    const src = audioCtx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
    const node = new AudioWorkletNode(audioCtx, "pcm-capture");
    node.port.onmessage = (e) => {
      if (audioSocket?.readyState !== WebSocket.OPEN) return;
      const out = new Uint8Array(e.data.byteLength + 1);
      out[0] = ch; // 0 = interviewer (call), 1 = me (mic)
      out.set(new Uint8Array(e.data), 1);
      audioSocket.send(out);
    };
    src.connect(node).connect(sink);
  });
  $("micState").textContent = "connecting to Gemini…";
}

function stopCallMode() {
  audioSocket?.close();
  audioSocket = null;
  audioCtx?.close();
  audioCtx = null;
  streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
  streams = [];
}

// ---- Mode 2: microphone only, Chrome's built-in recognition (free)
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;

function startMicMode() {
  if (!SR) throw new Error("Mic-only mode needs Google Chrome (or Edge).");
  if (!recognition) {
    recognition = new SR();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-GB";
    recognition.onresult = (e) => {
      interim.null = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) addText(null, res[0].transcript);
        else interim.null += res[0].transcript;
      }
      renderTranscript();
      armSilenceTimer();
    };
    recognition.onerror = (e) => {
      $("micState").textContent = "mic error: " + e.error;
      if (e.error === "not-allowed") stopListening();
    };
    recognition.onend = () => {
      if (listening && $("source").value === "mic") try { recognition.start(); } catch {}
    };
  }
  recognition.start();
  $("micState").textContent = "listening (mic)…";
}

// ---- start / stop
let activeSource = null;

async function startListening() {
  activeSource = $("source").value;
  listening = true;
  $("listenBtn").textContent = "■ Stop listening";
  $("listenBtn").classList.add("listening");
  try {
    if (activeSource === "call") await startCallMode();
    else startMicMode();
  } catch (e) {
    alert(e.message);
    stopListening();
    return;
  }
  warm();
  clearInterval(warmTimer);
  // Keep the prompt cache warm during quiet stretches (it expires after 5 min).
  warmTimer = setInterval(() => {
    if (Date.now() - lastRequestTime > 4 * 60 * 1000) warm();
  }, 60 * 1000);
}

function stopListening() {
  listening = false;
  if (activeSource === "call") stopCallMode();
  else recognition?.stop();
  clearInterval(warmTimer);
  $("listenBtn").textContent = "● Start listening";
  $("listenBtn").classList.remove("listening");
  $("micState").textContent = "off";
}

$("listenBtn").addEventListener("click", () => (listening ? stopListening() : startListening()));
$("model").addEventListener("change", () => warm());

async function warm() {
  lastRequestTime = Date.now();
  try {
    await fetch("/api/warm", { method: "POST", body: JSON.stringify({ model: $("model").value }) });
  } catch {}
}

// ---------------------------------------------------------------- suggestions
function addCard() {
  const box = $("suggestions");
  box.querySelector(".placeholder")?.remove();
  const el = document.createElement("div");
  el.className = "sugg";
  el.innerHTML = `<div class="type"></div><div class="body"></div><div class="research" hidden><div class="rhead"></div><div class="rbody"></div><div class="rsrc"></div></div><div class="meta"></div>`;
  box.prepend(el);
  while (box.querySelectorAll(".sugg").length > MAX_CARDS) box.lastElementChild.remove();
  return el;
}

function paint(el, text) {
  const nl = text.indexOf("\n");
  const head = nl >= 0 ? text.slice(0, nl) : text;
  const rest = nl >= 0 ? text.slice(nl + 1) : "";
  el.querySelector(".type").textContent = head.trim();
  el.querySelector(".body").textContent = rest.replace(/^\s*\n/, "");
}

async function requestSuggestion({ question = "", manual = false }) {
  if (manual) {
    // A manual request beats anything still running.
    for (const c of inflight) c.abort();
    inflight.clear();
  }
  const ctrl = new AbortController();
  inflight.add(ctrl);
  lastRequestTime = Date.now();
  const t0 = performance.now();
  let text = "";
  let card = null;
  let rtext = "";
  const research = () => {
    card = card || addCard();
    const r = card.querySelector(".research");
    r.hidden = false;
    return r;
  };
  try {
    const r = await fetch("/api/suggest", {
      method: "POST",
      signal: ctrl.signal,
      body: JSON.stringify({
        transcript: currentTranscript(),
        question,
        model: $("model").value,
        research: $("research").checked,
      }),
    });
    await readNdjson(r, (ev) => {
      if (ev.type === "text") {
        text += ev.text;
        const trimmed = text.trim();
        // "—" means "no question here" - never replace a useful card with nothing.
        if (!card && trimmed && !/^[—–-]+$/.test(trimmed)) {
          card = addCard();
          $("latency").textContent = `first words ${Math.round(performance.now() - t0)} ms`;
        }
        if (card) paint(card, text);
      }
      if (ev.type === "done" && card) {
        card.querySelector(".meta").textContent =
          `${(ev.ms / 1000).toFixed(1)}s · ${ev.model}${ev.cacheRead ? " · cached" : ""}`;
      }
      if (ev.type === "research_start") research().querySelector(".rhead").textContent = `🔎 ${ev.query}`;
      if (ev.type === "research_status") research().querySelector(".rhead").textContent += ` (${ev.text})`;
      if (ev.type === "research_reset") rtext = "";
      if (ev.type === "research_text") {
        rtext += ev.text;
        research().querySelector(".rbody").textContent = rtext.trim();
      }
      if (ev.type === "research_done") {
        const r = research();
        r.querySelector(".rhead").textContent = r.querySelector(".rhead").textContent.replace(/ \(searching the web…\)/g, "");
        if (ev.sources?.length) r.querySelector(".rsrc").textContent = "Sources: " + ev.sources.join(", ");
      }
      if (ev.type === "research_error") research().querySelector(".rbody").textContent = "⚠ " + ev.error;
      if (ev.type === "error") {
        card = card || addCard();
        paint(card, "⚠ " + ev.error);
      }
    });
  } catch (e) {
    if (e.name !== "AbortError") {
      card = card || addCard();
      paint(card, "⚠ " + e.message);
    }
  } finally {
    inflight.delete(ctrl);
  }
}

$("askForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = $("askInput").value.trim();
  if (!q) return;
  addText("interviewer", q);
  wordsAtLastTrigger = questionWordCount();
  renderTranscript();
  $("askInput").value = "";
  requestSuggestion({ question: q, manual: true });
});

document.addEventListener("keydown", (e) => {
  const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
  if (typing || !$("live").classList.contains("active")) return;
  if (e.code === "Space") {
    e.preventDefault();
    wordsAtLastTrigger = questionWordCount();
    requestSuggestion({ manual: true });
  }
  if (e.code === "Escape") {
    $("suggestions").innerHTML = `<div class="placeholder">Cleared.</div>`;
  }
});
