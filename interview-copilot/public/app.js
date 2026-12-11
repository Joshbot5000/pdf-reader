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

$("saveBriefing").addEventListener("click", async () => {
  await fetch("/api/briefing", { method: "PUT", body: JSON.stringify({ briefing: $("briefing").value }) });
  $("saveBriefing").textContent = "Saved ✓";
  setTimeout(() => ($("saveBriefing").textContent = "Save edits"), 1500);
});

// ---------------------------------------------------------------- live
const SILENCE_MS = 900; // pause length that counts as "they've finished asking"
const MIN_NEW_WORDS = 4; // ignore tiny fragments ("okay", "right")
const MAX_CARDS = 3;

let finalTranscript = "";
let interimText = "";
let lastTriggeredAt = 0; // length of finalTranscript at last auto-trigger
let silenceTimer = null;
let listening = false;
let recognition = null;
let lastRequestTime = 0;
let warmTimer = null;
const inflight = new Set();

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

function renderTranscript() {
  $("finalText").textContent = finalTranscript.slice(-3000);
  $("interim").textContent = interimText ? " " + interimText : "";
  $("transcript").scrollTop = $("transcript").scrollHeight;
}

function currentTranscript() {
  return (finalTranscript + " " + interimText).trim();
}

function setupRecognition() {
  const r = new SR();
  r.continuous = true;
  r.interimResults = true;
  r.lang = "en-GB";
  r.onresult = (e) => {
    interimText = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i];
      if (res.isFinal) finalTranscript += " " + res[0].transcript.trim();
      else interimText += res[0].transcript;
    }
    if (finalTranscript.length > 8000) {
      const cut = finalTranscript.length - 6000;
      finalTranscript = finalTranscript.slice(cut);
      lastTriggeredAt = Math.max(0, lastTriggeredAt - cut);
    }
    renderTranscript();
    clearTimeout(silenceTimer);
    silenceTimer = setTimeout(onSilence, SILENCE_MS);
  };
  r.onerror = (e) => {
    $("micState").textContent = "mic error: " + e.error;
    if (e.error === "not-allowed") stopListening();
  };
  r.onend = () => {
    // Chrome ends recognition periodically - restart it while we're listening.
    if (listening) {
      try { r.start(); } catch {}
    }
  };
  return r;
}

function onSilence() {
  if (!$("auto").checked) return;
  // Treat the interim text as final once they've paused.
  const text = currentTranscript();
  const fresh = text.slice(lastTriggeredAt).trim();
  if (fresh.split(/\s+/).filter(Boolean).length < MIN_NEW_WORDS) return;
  lastTriggeredAt = text.length;
  requestSuggestion({});
}

function startListening() {
  if (!SR) {
    alert("Live speech recognition needs Google Chrome (or Edge). You can still type questions below.");
    return;
  }
  recognition = recognition || setupRecognition();
  listening = true;
  try { recognition.start(); } catch {}
  $("listenBtn").textContent = "■ Stop listening";
  $("listenBtn").classList.add("listening");
  $("micState").textContent = "listening…";
  warm();
  clearInterval(warmTimer);
  // Keep the prompt cache warm during quiet stretches (it expires after 5 min).
  warmTimer = setInterval(() => {
    if (Date.now() - lastRequestTime > 4 * 60 * 1000) warm();
  }, 60 * 1000);
}

function stopListening() {
  listening = false;
  if (recognition) recognition.stop();
  clearInterval(warmTimer);
  $("listenBtn").textContent = "● Start listening";
  $("listenBtn").classList.remove("listening");
  $("micState").textContent = "mic off";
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
  el.innerHTML = `<div class="type"></div><div class="body"></div><div class="meta"></div>`;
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
  try {
    const r = await fetch("/api/suggest", {
      method: "POST",
      signal: ctrl.signal,
      body: JSON.stringify({ transcript: currentTranscript(), question, model: $("model").value }),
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
  finalTranscript += ` [Interviewer]: ${q}`;
  lastTriggeredAt = currentTranscript().length;
  renderTranscript();
  $("askInput").value = "";
  requestSuggestion({ question: q, manual: true });
});

document.addEventListener("keydown", (e) => {
  const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
  if (typing || !$("live").classList.contains("active")) return;
  if (e.code === "Space") {
    e.preventDefault();
    lastTriggeredAt = currentTranscript().length;
    requestSuggestion({ manual: true });
  }
  if (e.code === "Escape") {
    $("suggestions").innerHTML = `<div class="placeholder">Cleared.</div>`;
  }
});
