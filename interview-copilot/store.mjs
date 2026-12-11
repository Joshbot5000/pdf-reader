// Local storage for the app's memory: settings, your profile, and one file per interview.
// Everything lives in ./data on this computer and nowhere else.
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.join(here, "data");
const INTERVIEWS_DIR = path.join(DATA_DIR, "interviews");

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  await fs.rename(tmp, file); // atomic: never leaves a half-written file
}

const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");
const PROFILE_FILE = path.join(DATA_DIR, "profile.json");

export const DEFAULT_SETTINGS = { geminiKey: "", speed: "fast", liveResearch: true, language: "en-GB" };

export async function getSettings() {
  return { ...DEFAULT_SETTINGS, ...(await readJson(SETTINGS_FILE, {})) };
}

export async function saveSettings(patch) {
  const next = { ...(await getSettings()), ...patch };
  await writeJson(SETTINGS_FILE, next);
  return next;
}

export const EMPTY_PROFILE = { name: "", target: "", cvText: "", cvFileName: "", about: "", storyBank: "", updatedAt: null };

export async function getProfile() {
  return { ...EMPTY_PROFILE, ...(await readJson(PROFILE_FILE, {})) };
}

export async function saveProfile(patch) {
  const next = { ...(await getProfile()), ...patch, updatedAt: new Date().toISOString() };
  await writeJson(PROFILE_FILE, next);
  return next;
}

const idOk = (id) => /^[a-z0-9-]{6,40}$/.test(id);

export async function listInterviews() {
  let files = [];
  try {
    files = await fs.readdir(INTERVIEWS_DIR);
  } catch {}
  const items = await Promise.all(
    files.filter((f) => f.endsWith(".json")).map((f) => readJson(path.join(INTERVIEWS_DIR, f), null))
  );
  return items.filter(Boolean).sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
}

export async function getInterview(id) {
  if (!idOk(id)) return null;
  return readJson(path.join(INTERVIEWS_DIR, `${id}.json`), null);
}

export async function saveInterview(interview) {
  if (!interview.id) {
    interview.id = crypto.randomUUID().slice(0, 13);
    interview.createdAt = new Date().toISOString();
  }
  interview.updatedAt = new Date().toISOString();
  await writeJson(path.join(INTERVIEWS_DIR, `${interview.id}.json`), interview);
  return interview;
}

export async function deleteInterview(id) {
  if (!idOk(id)) return;
  await fs.rm(path.join(INTERVIEWS_DIR, `${id}.json`), { force: true });
}

export async function deleteEverything() {
  await fs.rm(DATA_DIR, { recursive: true, force: true });
}
