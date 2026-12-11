// Real-time speech-to-text with Gemini (Live API).
// One LiveTranscriber per audio channel (interviewer / me), so voices never get mixed up.
import { Modality } from "@google/genai";
import { MODELS } from "./gemini.mjs";

const ROTATE_MS = 8 * 60 * 1000; // live connections last ~10 min: hand over to a fresh one before that
const MAX_QUEUE = 40; // ~2s of audio buffered while (re)connecting

// Session settings per model. The dedicated transcription model returns text only;
// the general live model must be told to stay quiet.
function configFor(model, { language, vocabulary }) {
  const transcription = {
    languageCodes: [language || "en-GB"],
    ...(vocabulary?.length ? { customVocabulary: vocabulary.slice(0, 500) } : {}),
  };
  if (model === MODELS.transcribe) {
    return { responseModalities: [Modality.TEXT], inputAudioTranscription: transcription };
  }
  return {
    responseModalities: [Modality.AUDIO],
    inputAudioTranscription: {},
    systemInstruction: "You are a silent transcription relay. Never speak or reply.",
  };
}

/** Try to open a session with each transcription model; resolve with the first that works. */
export async function findWorkingTranscriber(ai, opts = {}) {
  const errors = [];
  for (const model of [MODELS.transcribe, MODELS.transcribeFallback]) {
    try {
      await probe(ai, model, opts);
      return { ok: true, model };
    } catch (err) {
      errors.push(`${model}: ${err.message}`);
    }
  }
  return { ok: false, errors };
}

function probe(ai, model, opts) {
  return new Promise((resolve, reject) => {
    let session;
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { session?.close(); } catch {}
      err ? reject(err) : resolve();
    };
    // No refusal within a few seconds means the session is up.
    const timer = setTimeout(() => finish(), 4000);
    ai.live
      .connect({
        model,
        config: configFor(model, opts),
        callbacks: {
          onmessage: (m) => m.setupComplete && finish(),
          onerror: (e) => finish(new Error(e?.message || "connection error")),
          onclose: (e) => finish(new Error(e?.reason || `closed (${e?.code})`)),
        },
      })
      .then((s) => {
        session = s;
        if (settled) s.close();
      })
      .catch((err) => finish(err));
  });
}

export class LiveTranscriber {
  /**
   * @param {{ai, model:string, language?:string, vocabulary?:string[],
   *          onText:(t:{kind:'final'|'interim', text:string, finished:boolean})=>void,
   *          onStatus:(s:string, level?:'info'|'error')=>void}} opts
   */
  constructor(opts) {
    Object.assign(this, opts);
    this.session = null;
    this.queue = [];
    this.closed = false;
    this.failures = 0;
    this.lastCumulative = "";
  }

  start() {
    return this.#open();
  }

  async #open() {
    if (this.closed) return;
    let session;
    try {
      session = await this.ai.live.connect({
        model: this.model,
        config: configFor(this.model, this),
        callbacks: {
          onmessage: (m) => this.#onMessage(m),
          onerror: (e) => this.onStatus(`Transcription problem: ${e?.message || "unknown"}`, "error"),
          onclose: (e) => {
            if (session !== this.session || this.closed) return; // an old, rotated-out session
            this.session = null;
            if (++this.failures > 5) return this.onStatus(`Transcription stopped: ${e?.reason || "the connection kept closing"}`, "error");
            if (e?.reason) this.onStatus(`Reconnecting (${e.reason})`);
            setTimeout(() => this.#open(), 300);
          },
        },
      });
    } catch (err) {
      this.onStatus(`Couldn't connect to Gemini: ${err?.message || err}`, "error");
      if (++this.failures <= 5) setTimeout(() => this.#open(), 1000);
      return;
    }
    const old = this.session;
    this.session = session;
    this.lastCumulative = "";
    if (old) setTimeout(() => { try { old.close(); } catch {} }, 1500); // let it deliver its last words
    for (const chunk of this.queue.splice(0)) this.#sendNow(chunk);
    clearTimeout(this.rotateTimer);
    this.rotateTimer = setTimeout(() => this.#rotate(), ROTATE_MS);
    setTimeout(() => (this.failures = 0), 30_000);
  }

  #onMessage(m) {
    const sc = m.serverContent;
    if (!sc) {
      if (m.goAway) this.#rotate();
      return;
    }
    const fin = sc.inputTranscription;
    if (fin && (fin.text || fin.finished)) {
      // Some modes send the whole transcript so far; others send new words only. Handle both.
      const raw = fin.text || "";
      let text = raw;
      if (this.lastCumulative.length >= 8 && raw.startsWith(this.lastCumulative)) {
        text = raw.slice(this.lastCumulative.length); // cumulative update: keep only the new words
      }
      if (raw) this.lastCumulative = raw;
      this.onText({ kind: "final", text, finished: !!fin.finished });
    }
    if (sc.interimInputTranscription?.text) {
      this.onText({ kind: "interim", text: sc.interimInputTranscription.text, finished: false });
    }
    if (sc.turnComplete) this.onText({ kind: "final", text: "", finished: true });
    if (m.goAway) this.#rotate();
  }

  #rotating = false;
  async #rotate() {
    if (this.#rotating || this.closed) return;
    this.#rotating = true;
    await this.#open(); // opens the new connection first, then retires the old one
    this.#rotating = false;
  }

  /** @param {Buffer} pcm 16-bit little-endian mono PCM at 16 kHz */
  send(pcm) {
    if (this.closed) return;
    if (!this.session) {
      this.queue.push(pcm);
      if (this.queue.length > MAX_QUEUE) this.queue.shift();
      return;
    }
    this.#sendNow(pcm);
  }

  #sendNow(pcm) {
    try {
      this.session.sendRealtimeInput({ audio: { data: pcm.toString("base64"), mimeType: "audio/pcm;rate=16000" } });
    } catch {
      this.queue.push(pcm);
    }
  }

  close() {
    this.closed = true;
    clearTimeout(this.rotateTimer);
    try { this.session?.close(); } catch {}
    this.session = null;
  }
}
