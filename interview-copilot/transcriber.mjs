// Real-time speech-to-text with the Gemini Live API (Google AI Studio key).
// One LiveTranscriber per audio channel (interviewer / me), so speakers never get mixed up.
import { GoogleGenAI, Modality, StartSensitivity, EndSensitivity } from "@google/genai";

const ROTATE_MS = 8 * 60 * 1000; // Live connections are time-limited: hand over to a fresh one well before that.
const MAX_QUEUE = 40; // ~2s of 50ms chunks buffered while (re)connecting

let pickedModel = null;

// Find a Live-capable model this key can use (or GEMINI_LIVE_MODEL if set).
export async function pickLiveModel(ai) {
  if (process.env.GEMINI_LIVE_MODEL) return process.env.GEMINI_LIVE_MODEL;
  if (pickedModel) return pickedModel;
  const candidates = [];
  const pager = await ai.models.list({ config: { pageSize: 200 } });
  for await (const m of pager) {
    const name = (m.name || "").replace(/^models\//, "");
    if (!(m.supportedActions || []).includes("bidiGenerateContent")) continue;
    if (/tts|image|robotics|lyria/i.test(name)) continue;
    candidates.push(name);
  }
  if (!candidates.length) throw new Error("This Gemini key has no Live API models available.");
  const version = (n) => parseFloat((n.match(/(\d+(\.\d+)?)/) || [0, 0])[1]);
  const score = (n) =>
    version(n) * 10 + (/live|native-audio/.test(n) ? 5 : 0) - (/preview|exp/.test(n) ? 1 : 0);
  candidates.sort((a, b) => score(b) - score(a));
  pickedModel = candidates[0];
  return pickedModel;
}

const FULL_CONFIG = {
  responseModalities: [Modality.AUDIO],
  inputAudioTranscription: {},
  // We only want the transcript; ask the model to stay quiet and keep any reply tiny.
  systemInstruction: "You are a silent transcription relay. Never speak or reply. Output nothing.",
  maxOutputTokens: 16,
  realtimeInputConfig: {
    automaticActivityDetection: {
      startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_HIGH,
      endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
      prefixPaddingMs: 200,
      silenceDurationMs: 500,
    },
  },
  contextWindowCompression: { slidingWindow: {} },
};
// Used if a model rejects any of the optional settings above.
const MINIMAL_CONFIG = { responseModalities: [Modality.AUDIO], inputAudioTranscription: {} };

export class LiveTranscriber {
  /**
   * @param {{ai: GoogleGenAI, model: string, onText: (t:{kind:'final'|'interim', text:string, finished:boolean})=>void, onStatus: (s:string)=>void}} opts
   */
  constructor({ ai, model, onText, onStatus }) {
    this.ai = ai;
    this.model = model;
    this.onText = onText;
    this.onStatus = onStatus;
    this.session = null;
    this.queue = [];
    this.closed = false;
    this.minimal = false;
    this.rotateTimer = null;
    this.failures = 0;
  }

  async start() {
    await this.#open();
  }

  async #open() {
    if (this.closed) return;
    let setupDone = false;
    const config = this.minimal ? MINIMAL_CONFIG : FULL_CONFIG;
    let session;
    try {
      session = await this.ai.live.connect({
        model: this.model,
        config,
        callbacks: {
          onmessage: (m) => {
            if (m.setupComplete) setupDone = true;
            const sc = m.serverContent;
            if (sc?.inputTranscription?.text || sc?.inputTranscription?.finished) {
              this.onText({ kind: "final", text: sc.inputTranscription.text || "", finished: !!sc.inputTranscription.finished });
            }
            if (sc?.interimInputTranscription?.text) {
              this.onText({ kind: "interim", text: sc.interimInputTranscription.text, finished: false });
            }
            if (m.goAway) this.#rotate(); // server is about to close this connection
          },
          onerror: (e) => this.onStatus(`transcription error: ${e?.message || "unknown"}`),
          onclose: (e) => {
            if (session !== this.session || this.closed) return; // an old, rotated-out session
            this.session = null;
            if (!setupDone && !this.minimal) {
              this.minimal = true; // the model refused part of the config - retry with the basics
              this.onStatus(`retrying with basic settings (${e?.reason || "setup refused"})`);
            } else if (e?.reason) {
              this.onStatus(`reconnecting (${e.reason})`);
            }
            if (++this.failures > 5) return this.onStatus(`transcription stopped: ${e?.reason || "connection kept closing"}`);
            setTimeout(() => this.#open(), 300);
          },
        },
      });
    } catch (err) {
      this.onStatus(`could not connect to Gemini: ${err?.message || err}`);
      if (++this.failures <= 5) setTimeout(() => this.#open(), 1000);
      return;
    }
    const old = this.session;
    this.session = session;
    if (old) setTimeout(() => old.close(), 1500); // let the old one finish its last words
    for (const chunk of this.queue.splice(0)) this.#sendNow(chunk);
    clearTimeout(this.rotateTimer);
    this.rotateTimer = setTimeout(() => this.#rotate(), ROTATE_MS);
    setTimeout(() => (this.failures = 0), 30_000);
  }

  #rotating = false;
  async #rotate() {
    if (this.#rotating || this.closed) return;
    this.#rotating = true;
    await this.#open(); // opens the new one first, then retires the old one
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
