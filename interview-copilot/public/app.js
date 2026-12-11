// Interview Copilot - browser app (no build step).
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const main = $("#main");

const ICON = {
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
  file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
  warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" width="14" height="14"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
  briefcase: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 13h18"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.6-6.4M21 4v5h-5"/></svg>',
};

// ---------------------------------------------------------------- data helpers
let S = null; // app state from the server

async function api(path, { method = "GET", body } = {}) {
  const r = await fetch(path, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try {
    data = await r.json();
  } catch {}
  if (!r.ok) throw new Error(data.error || `Something went wrong (${r.status}).`);
  return data;
}

async function stream(path, body, onEvent, signal) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}), signal });
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onEvent(JSON.parse(line));
    }
  }
}

async function refreshState() {
  S = await api("/api/state");
  $("#connDot").className = "dot " + (S.hasKey ? "ok" : "bad");
  $("#connText").textContent = S.hasKey ? "Google AI connected" : "Not connected";
  return S;
}

function toast(msg, type = "") {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = msg;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), type === "error" ? 7000 : 3500);
}

const fmtDate = (d) => (d ? new Date(d + (d.length === 10 ? "T12:00" : "")).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(",")[1]);
    fr.onerror = reject;
    fr.readAsDataURL(file);
  });
}

// Small Markdown renderer for research and story bank documents.
function md(src) {
  const inline = (s) =>
    esc(s)
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
  let html = "";
  let list = null;
  const close = () => list && ((html += `</${list}>`), (list = null));
  for (const raw of String(src || "").split("\n")) {
    const line = raw.trimEnd();
    let m;
    if (!line.trim()) close();
    else if ((m = line.match(/^(#{1,4})\s+(.*)/))) {
      close();
      const h = Math.max(2, Math.min(m[1].length, 4)); // "#"/"##" -> h2, "###" -> h3
      html += `<h${h}>${inline(m[2])}</h${h}>`;
    }
    else if ((m = line.match(/^\s*[-*•]\s+(.*)/))) list !== "ul" && (close(), (html += "<ul>"), (list = "ul")), (html += `<li>${inline(m[1])}</li>`);
    else if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) list !== "ol" && (close(), (html += "<ol>"), (list = "ol")), (html += `<li>${inline(m[1])}</li>`);
    else if ((m = line.match(/^>\s?(.*)/))) close(), (html += `<blockquote>${inline(m[1])}</blockquote>`);
    else close(), (html += `<p>${inline(line)}</p>`);
  }
  close();
  return html;
}

// ---------------------------------------------------------------- modal
const modal = $("#modal");
function openModal(html, onMount) {
  modal.innerHTML = html;
  modal.showModal();
  onMount?.(modal);
}
modal.addEventListener("click", (e) => {
  if (e.target === modal || e.target.closest("[data-close]")) modal.close();
});

function newInterviewModal() {
  openModal(
    `<form method="dialog" id="ivForm">
      <div class="modal-head"><h2>New interview</h2><p>We'll research the firm now so your live prompts are instant on the day.</p></div>
      <div class="modal-body">
        <div class="grid-2">
          <label class="field"><span>Firm</span><input class="input" name="firm" required placeholder="e.g. Clifford Chance" autofocus></label>
          <label class="field"><span>Role</span><input class="input" name="role" placeholder="e.g. Training Contract 2029"></label>
          <label class="field"><span>Interview stage</span><input class="input" name="stage" placeholder="e.g. Partner interview"></label>
          <label class="field"><span>Date</span><input class="input" type="date" name="date"></label>
        </div>
        <label class="field"><span>Job advert or notes</span><textarea class="textarea" name="jobAd" rows="4" placeholder="Paste the advert, the interview invitation, or anything you've been told about the format."></textarea><small>Optional, but it sharpens the research.</small></label>
      </div>
      <div class="modal-foot"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary">Create & research</button></div>
    </form>`,
    (m) =>
      $("#ivForm", m).addEventListener("submit", async (e) => {
        e.preventDefault();
        const data = Object.fromEntries(new FormData(e.target));
        try {
          const iv = await api("/api/interviews", { method: "POST", body: data });
          modal.close();
          startResearch(iv.id);
          location.hash = `#/interview/${iv.id}`;
        } catch (err) {
          toast(err.message, "error");
        }
      })
  );
}

// ---------------------------------------------------------------- background jobs
const researchJobs = new Map(); // interview id -> {status, text, error}

function startResearch(id) {
  if (researchJobs.get(id)?.running) return;
  const job = { running: true, status: "Starting research…", text: "" };
  researchJobs.set(id, job);
  const repaint = () => current.id === id && current.view === "interview" && renderResearchTab();
  stream(`/api/interviews/${id}/research`, {}, (ev) => {
    if (ev.type === "status") job.status = ev.text;
    if (ev.type === "text") job.text += ev.text;
    if (ev.type === "done") {
      job.running = false;
      toast(`Research ready for ${ev.interview.firm}`);
    }
    if (ev.type === "error") {
      job.running = false;
      job.error = ev.error;
      toast(ev.error, "error");
    }
    repaint();
  })
    .catch((err) => {
      job.running = false;
      job.error = err.message;
      repaint();
    })
    .finally(() => {
      if (!job.error) researchJobs.delete(id);
      // Reload from disk so the page shows exactly what was saved.
      if (current.view === "interview" && current.id === id) viewInterview(id);
      else if (current.view === "interviews") route();
    });
  repaint();
}

let storyJob = null;
function buildStoryBank(onChange) {
  if (storyJob?.running) return;
  storyJob = { running: true, text: "" };
  stream("/api/profile/story-bank", {}, (ev) => {
    if (ev.type === "text") storyJob.text += ev.text;
    if (ev.type === "done") (S.profile = ev.profile), (storyJob.running = false), toast("Story bank ready");
    if (ev.type === "error") (storyJob.running = false), toast(ev.error, "error");
    onChange?.();
  })
    .catch((err) => toast(err.message, "error"))
    .finally(() => {
      storyJob.running = false;
      onChange?.();
    });
}

// ---------------------------------------------------------------- router
const current = { view: null, id: null, interview: null };

async function route() {
  if (live.running && !location.hash.startsWith("#/live/")) await stopLive();
  await refreshState();
  let hash = location.hash || "#/interviews";
  if (!S.hasKey && !hash.startsWith("#/welcome")) hash = location.hash = "#/welcome/1";
  let m;
  const bare = hash.startsWith("#/welcome") || hash.startsWith("#/live/");
  $("#app").classList.toggle("bare", bare);
  $$(".nav a").forEach((a) => a.classList.toggle("active", hash.startsWith(`#/${a.dataset.nav}`) || (a.dataset.nav === "interviews" && hash.startsWith("#/interview/"))));
  main.scrollTop = 0;
  if ((m = hash.match(/^#\/welcome\/?(\d)?$/))) return viewWelcome(Number(m[1] || 1));
  if ((m = hash.match(/^#\/interview\/([\w-]+)$/))) return viewInterview(m[1]);
  if ((m = hash.match(/^#\/live\/([\w-]+)$/))) return viewLive(m[1]);
  if (hash === "#/profile") return viewProfile();
  if (hash === "#/settings") return viewSettings();
  return viewInterviews();
}
window.addEventListener("hashchange", route);

// ---------------------------------------------------------------- onboarding
function keyForm({ submitLabel = "Connect" } = {}) {
  return `
    <ol class="howto">
      <li>Open <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener"><b>Google AI Studio → API keys</b></a> and sign in with your Google account.</li>
      <li>Click <b>Create API key</b>. You can pick your existing Google Cloud project; see the note below about billing.</li>
      <li>Copy the key (it starts with <code>AIza</code>) and paste it here.</li>
    </ol>
    <form id="keyForm">
      <label class="field"><span>Google AI API key</span><input class="input" name="key" placeholder="AIza…" autocomplete="off" spellcheck="false"></label>
      <div class="row"><button class="btn primary">${submitLabel}</button><span class="small muted" id="keyMsg"></span></div>
      <div id="keyResult"></div>
    </form>
    <details class="more">
      <summary>Using your Google Cloud project (e.g. from your podcast app)?</summary>
      <p>That works: AI Studio keys live inside a Google Cloud project, and you can choose your existing one when creating the key. One thing to know: if that project has <b>billing turned on</b>, Google treats your usage as paid. To keep this app completely free, create the key in a project <b>without billing</b> (AI Studio can make a new one for you in one click).</p>
      <p>Free-tier note: Google may use free-tier requests to improve its products. Paid keys aren't used that way.</p>
    </details>`;
}

function bindKeyForm(root, onOk) {
  $("#keyForm", root).addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.submitter || $("button", e.target);
    const key = e.target.key.value.trim();
    btn.disabled = true;
    $("#keyMsg", root).innerHTML = '<span class="row"><span class="spinner"></span>Checking with Google…</span>';
    $("#keyResult", root).innerHTML = "";
    try {
      const r = await api("/api/key", { method: "POST", body: { key } });
      $("#keyMsg", root).textContent = "";
      if (!r.ok) {
        $("#keyResult", root).innerHTML = `<div class="callout danger" style="margin-top:14px">${ICON.warn}<div>${esc(r.error)}</div></div>`;
      } else {
        const t = r.transcription;
        $("#keyResult", root).innerHTML = t.ok
          ? `<div class="callout accent" style="margin-top:14px">${ICON.check}<div><b>Connected.</b> Prompts, research and live listening all work with this key.</div></div>`
          : `<div class="callout warn" style="margin-top:14px">${ICON.warn}<div><b>Connected, but live listening isn't available on this key yet.</b> Prompts and research work. You can still use the app in the room with your mic, or by typing questions.<div class="small" style="margin-top:6px">${esc(t.errors?.join(" · "))}</div></div></div>`;
        await refreshState();
        onOk?.(r);
      }
    } catch (err) {
      $("#keyMsg", root).textContent = "";
      toast(err.message, "error");
    }
    btn.disabled = false;
  });
}

function viewWelcome(step) {
  current.view = "welcome";
  const steps = `<div class="steps">${[1, 2, 3].map((n) => `<i class="${n <= step ? "on" : ""}"></i>`).join("")}</div>`;
  const brand = `<div class="brand-mark" style="width:40px;height:40px;border-radius:11px">${ICON.mic.replace("<svg", '<svg width="20" height="20"')}</div>`;
  if (step === 1) {
    main.innerHTML = `<div class="welcome"><div class="welcome-card card card-pad">${steps}${brand}
      <h1>Connect Google AI</h1>
      <p class="lead">Interview Copilot listens to your interviewer and shows tailored talking points in about a second. It runs on Google Gemini's free tier, so you only need one free key.</p>
      ${keyForm({ submitLabel: "Connect" })}
      <div id="next" hidden style="margin-top:18px"><a class="btn primary lg" href="#/welcome/2">Continue</a></div>
    </div></div>`;
    bindKeyForm(main, () => ($("#next").hidden = false));
    if (S.hasKey) $("#next").hidden = false;
  } else if (step === 2) {
    main.innerHTML = `<div class="welcome"><div class="welcome-card card card-pad">${steps}
      <h1>Tell it about you, once</h1>
      <p class="lead">Your CV and background are saved on this Mac and reused for every interview, so prompts always use your real experience.</p>
      ${profileFields()}
      <div class="row" style="margin-top:8px"><button class="btn primary lg" id="cont">Save & continue</button><a class="btn ghost" href="#/welcome/3">Skip for now</a></div>
    </div></div>`;
    bindProfileFields(main);
    $("#cont").addEventListener("click", async () => {
      await saveProfileNow(main);
      if (S.profile.cvText || S.profile.about) buildStoryBank();
      location.hash = "#/welcome/3";
    });
  } else {
    main.innerHTML = `<div class="welcome"><div class="welcome-card card card-pad">${steps}
      <h1>Add your next interview</h1>
      <p class="lead">Add the firm and we'll research it now (news, deals, values, likely questions), so prompts on the day are instant.</p>
      <div class="row"><button class="btn primary lg" id="add">${ICON.plus} Add an interview</button><a class="btn ghost" href="#/interviews">I'll do this later</a></div>
    </div></div>`;
    $("#add").addEventListener("click", newInterviewModal);
  }
}

// ---------------------------------------------------------------- interviews list
function viewInterviews() {
  current.view = "interviews";
  const ivs = S.interviews;
  const p = S.profile;
  const profileTip = !p.cvText
    ? `<div class="callout accent" style="margin-bottom:18px">${ICON.info}<div><b>Add your CV to My profile</b> so prompts use your real experience. <a href="#/profile">Open profile →</a></div></div>`
    : "";
  main.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Interviews</h1><p>Each interview keeps its own firm research and session history.</p></div>
      <button class="btn primary" id="new">${ICON.plus} New interview</button></div>
    ${profileTip}
    ${
      ivs.length
        ? `<div class="iv-list">${ivs
            .map(
              (iv) => `<div class="card iv-item" data-id="${esc(iv.id)}">
          <div class="avatar">${esc((iv.firm || "?").trim()[0].toUpperCase())}</div>
          <div><h3>${esc(iv.firm)}</h3><p>${esc([iv.role, iv.stage].filter(Boolean).join(" · ") || "No role added")}</p></div>
          <div class="row">${iv.date ? `<span class="badge">${esc(fmtDate(iv.date))}</span>` : ""}
            ${researchJobs.get(iv.id)?.running ? '<span class="badge accent"><span class="spinner" style="width:10px;height:10px"></span>Researching</span>' : iv.researchStatus === "ready" ? `<span class="badge ok">Research ready</span>` : `<span class="badge warn">No research</span>`}</div>
        </div>`
            )
            .join("")}</div>`
        : `<div class="card empty">${ICON.briefcase}<h3>No interviews yet</h3><p>Add a firm you're interviewing with. We'll research it so your prompts are tailored and instant.</p><button class="btn primary" id="new2">${ICON.plus} New interview</button></div>`
    }
  </div>`;
  $("#new").addEventListener("click", newInterviewModal);
  $("#new2")?.addEventListener("click", newInterviewModal);
  $$(".iv-item").forEach((el) => el.addEventListener("click", () => (location.hash = `#/interview/${el.dataset.id}`)));
}

// ---------------------------------------------------------------- interview detail
let ivTab = "research";

let viewToken = 0;
async function viewInterview(id) {
  current.view = "interview";
  current.id = id;
  const token = ++viewToken;
  let iv;
  try {
    iv = await api(`/api/interviews/${id}`);
  } catch {
    location.hash = "#/interviews";
    return;
  }
  if (token !== viewToken || current.view !== "interview") return; // a newer load won
  current.interview = iv;
  main.innerHTML = `<div class="page">
    <div class="crumbs"><a href="#/interviews">Interviews</a> / ${esc(iv.firm)}</div>
    <div class="page-head"><div><h1>${esc(iv.firm)}</h1><p>${esc([iv.role, iv.stage, fmtDate(iv.date)].filter(Boolean).join(" · ") || "Add the role and date under Details")}</p></div>
      <a class="btn primary lg" href="#/live/${esc(id)}">${ICON.mic} Start live session</a></div>
    <div class="tabs">
      <button data-tab="research">Firm research</button><button data-tab="details">Details</button><button data-tab="sessions">Past sessions${iv.sessions?.length ? ` (${iv.sessions.length})` : ""}</button>
    </div>
    <div id="tab"></div>
  </div>`;
  $$(".tabs button").forEach((b) =>
    b.addEventListener("click", () => {
      ivTab = b.dataset.tab;
      renderIvTab();
    })
  );
  renderIvTab();
}

function renderIvTab() {
  $$(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === ivTab));
  if (ivTab === "details") return renderDetailsTab();
  if (ivTab === "sessions") return renderSessionsTab();
  renderResearchTab();
}

function renderResearchTab() {
  const tab = $("#tab");
  if (!tab || ivTab !== "research") return;
  const iv = current.interview;
  const job = researchJobs.get(iv.id);
  if (job?.running) {
    tab.innerHTML = `<div class="card card-pad"><div class="progress-line"><span class="spinner"></span>${esc(job.status)}</div>
      ${job.text ? `<div class="doc">${md(job.text)}</div>` : '<div class="skeleton" style="width:60%"></div><div class="skeleton"></div><div class="skeleton" style="width:85%"></div><div class="skeleton" style="width:70%"></div>'}
      <p class="small muted" style="margin-top:16px">This takes 1–2 minutes. You can leave this page; it keeps going.</p></div>`;
    return;
  }
  if (!iv.research) {
    tab.innerHTML = `<div class="card empty">${ICON.search.replace('width="14" height="14"', 'width="40" height="40"')}<h3>Research ${esc(iv.firm)}</h3>
      <p>Gemini searches the web for the firm's news, deals, values and culture, then writes likely questions using your story bank. Live prompts draw on this, so they're instant on the day.</p>
      ${job?.error ? `<div class="callout danger" style="text-align:left;margin:0 auto 16px;max-width:480px">${ICON.warn}<div>${esc(job.error)}</div></div>` : ""}
      <button class="btn primary" id="run">${ICON.search} Research this firm</button></div>`;
    $("#run").addEventListener("click", () => startResearch(iv.id));
    return;
  }
  tab.innerHTML = `<div class="card card-pad">
    <div class="row" style="margin-bottom:14px"><span class="small muted">Researched ${esc(iv.researchedAt ? new Date(iv.researchedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "")}. Live prompts use exactly this text.</span><span class="spacer"></span>
      <button class="btn ghost" id="edit">Edit</button><button class="btn" id="rerun">${ICON.refresh} Refresh research</button></div>
    <div class="doc" id="doc">${md(iv.research)}</div></div>`;
  $("#rerun").addEventListener("click", () => startResearch(iv.id));
  $("#edit").addEventListener("click", () => {
    $("#doc").outerHTML = `<textarea class="textarea mono" id="docEdit" rows="28">${esc(iv.research)}</textarea><div class="row" style="margin-top:10px"><button class="btn primary" id="saveDoc">Save changes</button><button class="btn ghost" id="cancelDoc">Cancel</button></div>`;
    $("#edit").remove();
    $("#cancelDoc").addEventListener("click", renderResearchTab);
    $("#saveDoc").addEventListener("click", async () => {
      current.interview = await api(`/api/interviews/${iv.id}`, { method: "PUT", body: { research: $("#docEdit").value } });
      toast("Research saved");
      renderResearchTab();
    });
  });
}

function renderDetailsTab() {
  const iv = current.interview;
  $("#tab").innerHTML = `<div class="card card-pad"><form id="det">
    <div class="grid-2">
      <label class="field"><span>Firm</span><input class="input" name="firm" value="${esc(iv.firm)}" required></label>
      <label class="field"><span>Role</span><input class="input" name="role" value="${esc(iv.role)}"></label>
      <label class="field"><span>Interview stage</span><input class="input" name="stage" value="${esc(iv.stage)}"></label>
      <label class="field"><span>Date</span><input class="input" type="date" name="date" value="${esc(iv.date)}"></label>
    </div>
    <label class="field"><span>Job advert or notes</span><textarea class="textarea" name="jobAd" rows="6">${esc(iv.jobAd)}</textarea></label>
    <div class="row"><button class="btn primary">Save</button><span class="spacer"></span><button type="button" class="btn danger" id="del">Delete interview</button></div>
  </form></div>`;
  $("#det").addEventListener("submit", async (e) => {
    e.preventDefault();
    current.interview = await api(`/api/interviews/${iv.id}`, { method: "PUT", body: Object.fromEntries(new FormData(e.target)) });
    toast("Saved");
    viewInterview(iv.id);
  });
  $("#del").addEventListener("click", async () => {
    if (!confirm(`Delete ${iv.firm} and its research and sessions?`)) return;
    await api(`/api/interviews/${iv.id}`, { method: "DELETE" });
    location.hash = "#/interviews";
  });
}

function renderSessionsTab() {
  const ss = current.interview.sessions || [];
  $("#tab").innerHTML = ss.length
    ? `<div class="card card-pad">${ss
        .map(
          (s, i) => `<div class="session"><div class="row"><b>${esc(new Date(s.startedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }))}</b><span class="badge">${s.prompts.length} prompts</span><span class="spacer"></span><button class="btn ghost" data-s="${i}">Show transcript</button></div><pre hidden id="s${i}">${esc(s.transcript)}</pre></div>`
        )
        .join("")}</div>`
    : `<div class="card empty"><h3>No sessions yet</h3><p>Transcripts of your live sessions and practice runs are saved here, so you can review them afterwards.</p></div>`;
  $$("[data-s]").forEach((b) => b.addEventListener("click", () => ($(`#s${b.dataset.s}`).hidden = !$(`#s${b.dataset.s}`).hidden)));
}

// ---------------------------------------------------------------- profile
function profileFields() {
  const p = S.profile;
  return `
    <div class="grid-2">
      <label class="field"><span>Your name</span><input class="input" data-p="name" value="${esc(p.name)}" placeholder="Josh Smith"></label>
      <label class="field"><span>What you're applying for</span><input class="input" data-p="target" value="${esc(p.target)}" placeholder="Training contracts, vacation schemes"></label>
    </div>
    <div class="field"><span>CV</span>
      <div id="cvBox">${cvBox()}</div>
      <input type="file" id="cvFile" accept=".pdf,.txt,.md" hidden>
    </div>
    <label class="field"><span>About you</span>
      <textarea class="textarea" data-p="about" rows="6" placeholder="Why law? Why commercial law? Proudest achievements, anything not on your CV, things you want to get across in interviews…">${esc(p.about)}</textarea>
      <small>Write freely; bullet points are fine. This is never shown to anyone.</small></label>
    <span class="save-state" id="saveState"></span>`;
}

function cvBox() {
  const p = S.profile;
  if (p.cvText)
    return `<div class="file-chip">${ICON.file}<div style="flex:1"><b>${esc(p.cvFileName || "CV")}</b><div class="small muted">${p.cvText.split(/\s+/).length} words saved</div></div><button type="button" class="btn ghost" data-cv="view">Review text</button><button type="button" class="btn" data-cv="replace">Replace</button></div>
      <textarea class="textarea mono" data-p="cvText" rows="12" hidden style="margin-top:10px">${esc(p.cvText)}</textarea>`;
  return `<div class="dropzone" data-cv="replace"><b>Drop your CV here</b> or click to choose<div class="small">PDF works best (export Word CVs as PDF)</div></div>`;
}

let saveTimer;
async function saveProfileNow(root) {
  const patch = {};
  $$("[data-p]", root).forEach((el) => (patch[el.dataset.p] = el.value));
  S.profile = await api("/api/profile", { method: "PUT", body: patch });
  const st = $("#saveState", root);
  if (st) st.textContent = "Saved";
}

function bindProfileFields(root) {
  root.addEventListener("input", (e) => {
    if (!e.target.dataset.p) return;
    $("#saveState", root).textContent = "Saving…";
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveProfileNow(root), 600);
  });
  const upload = async (file) => {
    if (!file) return;
    $("#cvBox", root).innerHTML = `<div class="file-chip"><span class="spinner"></span><div>Reading ${esc(file.name)}…</div></div>`;
    try {
      const body = file.name.toLowerCase().endsWith(".pdf") ? { fileName: file.name, pdfBase64: await fileToBase64(file) } : { fileName: file.name, text: await file.text() };
      S.profile = await api("/api/profile/cv", { method: "POST", body });
      toast("CV saved");
    } catch (err) {
      toast(err.message, "error");
    }
    $("#cvBox", root).innerHTML = cvBox();
  };
  root.addEventListener("click", (e) => {
    const t = e.target.closest("[data-cv]");
    if (!t) return;
    if (t.dataset.cv === "replace") $("#cvFile", root).click();
    if (t.dataset.cv === "view") $('[data-p="cvText"]', root).hidden = !$('[data-p="cvText"]', root).hidden;
  });
  $("#cvFile", root).addEventListener("change", (e) => upload(e.target.files[0]));
  root.addEventListener("dragover", (e) => {
    if (!e.target.closest(".dropzone")) return;
    e.preventDefault();
    e.target.closest(".dropzone").classList.add("over");
  });
  root.addEventListener("drop", (e) => {
    if (!e.target.closest(".dropzone")) return;
    e.preventDefault();
    upload(e.dataTransfer.files[0]);
  });
}

function viewProfile() {
  current.view = "profile";
  const render = () => {
    if (current.view !== "profile") return;
    const sb = $("#sb");
    if (!sb) return;
    const running = storyJob?.running;
    const text = running ? storyJob.text : S.profile.storyBank;
    sb.innerHTML = `<div class="row" style="margin-bottom:6px"><h2 class="section-title">Story bank</h2><span class="spacer"></span>
        <button class="btn" id="build" ${running ? "disabled" : ""}>${running ? '<span class="spinner"></span>Building…' : `${ICON.refresh} ${S.profile.storyBank ? "Rebuild" : "Build"}`}</button></div>
      <p class="section-sub">Your experiences turned into ready-made STAR answers, mapped to the competencies firms test. Rebuild it after changing your CV or notes.</p>
      ${text ? `<div class="doc">${md(text)}</div>` : '<div class="callout">Add your CV, then build your story bank.</div>'}`;
    $("#build").addEventListener("click", async () => {
      await saveProfileNow(main);
      buildStoryBank(render);
      render();
    });
  };
  main.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>My profile</h1><p>Saved on this Mac and used for every interview. Set it up once.</p></div></div>
    <div class="profile-grid">
      <div class="card card-pad" id="pf"><h2 class="section-title">About you</h2><p class="section-sub">The basics prompts are built from.</p>${profileFields()}</div>
      <div class="card card-pad" id="sb"></div>
    </div></div>`;
  bindProfileFields($("#pf"));
  render();
}

// ---------------------------------------------------------------- settings
function viewSettings() {
  current.view = "settings";
  const st = S.settings;
  main.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Settings</h1></div></div>
    <div class="card card-pad" style="margin-bottom:16px">
      <h2 class="section-title">Google AI connection</h2>
      <p class="section-sub">${S.hasKey ? `<span class="row"><span class="dot ok"></span>Connected with key <code>${esc(S.keyHint)}</code>${st.transcribeModel ? ` · live listening via <code>${esc(st.transcribeModel)}</code>` : ""}</span>` : "Not connected."}</p>
      <div class="row"><button class="btn" id="test">Test connection</button><button class="btn ghost" id="replace">${S.hasKey ? "Replace key" : "Add key"}</button></div>
      <div id="testOut"></div>
      <div id="keyArea" hidden style="margin-top:18px">${keyForm({ submitLabel: "Save key" })}</div>
    </div>
    <div class="card card-pad" style="margin-bottom:16px">
      <h2 class="section-title">Live prompts</h2>
      <p class="section-sub">How prompts behave during an interview.</p>
      <div class="choices" style="margin-bottom:8px">
        <label class="choice ${st.speed === "fast" ? "on" : ""}"><input type="radio" name="speed" value="fast" ${st.speed === "fast" ? "checked" : ""}><div><b>Fastest</b><span>Gemini 3.5 Flash-Lite. Bullets in about a second. Recommended.</span></div></label>
        <label class="choice ${st.speed === "sharp" ? "on" : ""}"><input type="radio" name="speed" value="sharp" ${st.speed === "sharp" ? "checked" : ""}><div><b>Sharper</b><span>Gemini 4 Hydrogen. Slightly slower, more nuanced tailoring.</span></div></label>
      </div>
      <div class="switch"><div><b>Live web research</b><span>If the interviewer mentions something your research doesn't cover (a deal, a news story), look it up while you answer.</span></div><label class="toggle"><input type="checkbox" id="lr" ${st.liveResearch ? "checked" : ""}><i></i></label></div>
      <div class="switch"><div><b>Accent for transcription</b><span>Helps Gemini spell names and terms correctly.</span></div>
        <select class="select" id="lang" style="width:auto">${[["en-GB", "English (UK)"], ["en-US", "English (US)"], ["en-IE", "English (Ireland)"], ["en-AU", "English (Australia)"]].map(([v, l]) => `<option value="${v}" ${st.language === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
    </div>
    <div class="card card-pad">
      <h2 class="section-title">Your data</h2>
      <p class="section-sub">Your profile, interviews and transcripts are stored only on this Mac, in the app's <code>data</code> folder. Audio and text are sent to Google Gemini to transcribe and write prompts.</p>
      <button class="btn danger" id="wipe">Delete all my data</button>
    </div></div>`;
  const save = (patch) => api("/api/settings", { method: "PUT", body: patch }).then(() => toast("Saved"));
  $$('input[name="speed"]').forEach((r) =>
    r.addEventListener("change", () => {
      $$(".choice").forEach((c) => c.classList.toggle("on", $("input", c).checked));
      save({ speed: r.value });
    })
  );
  $("#lr").addEventListener("change", (e) => save({ liveResearch: e.target.checked }));
  $("#lang").addEventListener("change", (e) => save({ language: e.target.value }));
  $("#replace").addEventListener("click", () => ($("#keyArea").hidden = false));
  bindKeyForm($("#keyArea"), () => setTimeout(viewSettings, 1200));
  $("#test").addEventListener("click", async (e) => {
    e.target.disabled = true;
    $("#testOut").innerHTML = '<div class="progress-line" style="margin-top:14px"><span class="spinner"></span>Testing prompts and live listening…</div>';
    const r = await api("/api/key", { method: "POST", body: {} });
    $("#testOut").innerHTML = !r.ok
      ? `<div class="callout danger" style="margin-top:14px">${ICON.warn}<div>${esc(r.error)}</div></div>`
      : r.transcription.ok
      ? `<div class="callout accent" style="margin-top:14px">${ICON.check}<div>Everything works: prompts, research and live listening (<code>${esc(r.transcription.model)}</code>).</div></div>`
      : `<div class="callout warn" style="margin-top:14px">${ICON.warn}<div>Prompts and research work, but live listening isn't available on this key: ${esc(r.transcription.errors.join(" · "))}</div></div>`;
    e.target.disabled = false;
    refreshState();
  });
  $("#wipe").addEventListener("click", async () => {
    if (!confirm("Delete your key, profile, CV, interviews and transcripts from this Mac? This can't be undone.")) return;
    await api("/api/data", { method: "DELETE" });
    location.hash = "#/welcome/1";
  });
}

// ---------------------------------------------------------------- live session
const SILENCE_MS = 700;
const MIN_NEW_WORDS = 4;
const LABEL = { interviewer: "Interviewer", me: "You", speaker: "Speaker" };

const live = {
  running: false,
  mode: "call",
  turns: [],
  interim: {},
  wordsAtTrigger: 0,
  silenceTimer: null,
  socket: null,
  ctx: null,
  streams: [],
  recognition: null,
  inflight: new Set(),
  prompts: [],
  startedAt: null,
  clock: null,
};

function viewLive(id) {
  current.view = "live";
  current.id = id;
  api(`/api/interviews/${id}`)
    .then((iv) => {
      current.interview = iv;
      renderLiveShell(iv);
    })
    .catch(() => (location.hash = "#/interviews"));
}

function renderLiveShell(iv) {
  const canListen = !!S.settings.transcribeModel;
  main.innerHTML = `<div class="live">
    <div class="live-bar">
      <a class="btn ghost" href="#/interview/${esc(iv.id)}" title="Back">${ICON.back}</a>
      <div><h2>${esc(iv.firm)}</h2><div class="sub">${esc([iv.role, iv.stage].filter(Boolean).join(" · ") || "Live session")}</div></div>
      <span class="spacer"></span>
      <span class="chip" id="status"><span class="dot"></span><span>Ready</span></span>
      <span class="chip" id="mInterviewer" hidden>Interviewer <span class="meter">${"<i></i>".repeat(5)}</span></span>
      <span class="chip" id="mMe" hidden>You <span class="meter">${"<i></i>".repeat(5)}</span></span>
      <span class="timer" id="timer" hidden>00:00</span>
      <button class="btn" id="endBtn" hidden>End session</button>
    </div>
    <div class="live-body">
      <section class="stage" id="stage">
        <div class="setup" id="setup">
          ${!iv.research ? `<div class="callout warn" style="margin-bottom:16px">${ICON.warn}<div>This firm hasn't been researched yet, so prompts will lean on your profile only. <a href="#/interview/${esc(iv.id)}">Research it first →</a></div></div>` : ""}
          <div class="card card-pad">
            <h2 class="section-title">How is this interview happening?</h2>
            <p class="section-sub">Prompts appear here about a second after the interviewer finishes a question.</p>
            <div class="choices">
              <label class="choice on"><input type="radio" name="mode" value="call" checked ${canListen ? "" : "disabled"}><div><b>Video call</b><span>Teams, Zoom or Meet. Hears the call and your mic separately, so it works with headphones and knows who's speaking.</span></div></label>
              <label class="choice"><input type="radio" name="mode" value="room"><div><b>In the room or on speakerphone</b><span>Listens through your Mac's microphone.</span></div></label>
            </div>
            <div class="callout" id="callTip" style="margin-top:14px">${ICON.info}<div>When Chrome asks what to share, choose the <b>tab</b> with your call and switch on <b>Also share tab audio</b>. Using the Zoom or Teams app? Choose <b>Entire screen</b> and switch on <b>Share system audio</b>. Nothing is recorded.</div></div>
            ${canListen ? "" : `<div class="callout warn" style="margin-top:14px">${ICON.warn}<div>Live listening for calls isn't available on your Google key yet (see Settings → Test connection). Use the room option, or type questions on the right.</div></div>`}
            <div class="row" style="margin-top:18px"><button class="btn primary lg" id="startBtn">${ICON.mic} Start listening</button></div>
          </div>
        </div>
      </section>
      <aside class="rail">
        <div class="rail-head">Transcript <span class="small muted" id="latency"></span></div>
        <div class="transcript" id="transcript"><p class="small muted">The conversation will appear here.</p></div>
        <div class="ask">
          <form id="askForm"><input class="input" id="askInput" placeholder="Type a question to practise…" autocomplete="off"></form>
          <div class="keys"><span><kbd>Space</kbd> prompt now</span><span><kbd>Esc</kbd> clear</span></div>
        </div>
      </aside>
    </div></div>`;
  if (!canListen) {
    $('input[value="room"]').checked = true;
    syncModeChoice();
  }
  $$('input[name="mode"]').forEach((r) => r.addEventListener("change", syncModeChoice));
  $("#startBtn").addEventListener("click", startLive);
  $("#endBtn").addEventListener("click", async () => {
    await stopLive();
    location.hash = `#/interview/${current.id}`;
  });
  $("#askForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = $("#askInput").value.trim();
    if (!q) return;
    addText("interviewer", q);
    live.wordsAtTrigger = questionWords();
    renderTranscript();
    $("#askInput").value = "";
    requestPrompt({ question: q, manual: true });
  });
}

function syncModeChoice() {
  $$(".choice").forEach((c) => c.classList.toggle("on", $("input", c).checked));
  $("#callTip").hidden = $('input[name="mode"]:checked').value !== "call";
}

function setStatus(text, level = "info") {
  const el = $("#status");
  if (!el) return;
  el.innerHTML = `<span class="dot ${level === "ok" ? "ok" : level === "error" ? "bad" : ""}"></span><span>${esc(text)}</span>`;
  if (level === "error") toast(text, "error");
}

function setMeter(id, level) {
  const m = $(`#${id} .meter`);
  if (!m) return;
  const bars = $$("i", m);
  const n = Math.min(5, Math.round(level * 60));
  bars.forEach((b, i) => (b.style.height = `${i < n ? 30 + i * 17 : 30}%`));
  m.classList.toggle("on", n > 0);
}

// ---- transcript model
function addText(who, text) {
  text = (text || "").trim();
  if (!text) return;
  const last = live.turns[live.turns.length - 1];
  if (last && last.who === who) last.text += " " + text;
  else live.turns.push({ who, text });
  if (live.turns.length > 80) live.turns = live.turns.slice(-60);
}

function transcriptText() {
  const lines = live.turns.map((t) => `${t.who === "me" ? "Me" : t.who === "interviewer" ? "Interviewer" : "Speaker"}: ${t.text}`);
  for (const [who, text] of Object.entries(live.interim)) if (text) lines.push(`${who === "me" ? "Me" : who === "interviewer" ? "Interviewer" : "Speaker"}: ${text}`);
  return lines.join("\n");
}

function questionWords() {
  let n = 0;
  for (const t of live.turns) if (t.who !== "me") n += t.text.split(/\s+/).length;
  for (const [who, text] of Object.entries(live.interim)) if (who !== "me" && text) n += text.split(/\s+/).length;
  return n;
}

function renderTranscript() {
  const box = $("#transcript");
  if (!box) return;
  const turns = live.turns.slice(-16).map((t) => `<div class="turn ${t.who}"><div class="who">${LABEL[t.who]}</div>${esc(t.text)}</div>`);
  for (const [who, text] of Object.entries(live.interim)) if (text) turns.push(`<div class="turn ${who}"><div class="who">${LABEL[who]}</div><span class="interim">${esc(text)}</span></div>`);
  box.innerHTML = turns.join("") || '<p class="small muted">The conversation will appear here.</p>';
  box.scrollTop = box.scrollHeight;
}

function onSpeechFrom(who, finished) {
  if (who === "me") return; // never prompt off your own answers
  clearTimeout(live.silenceTimer);
  const fire = () => {
    const words = questionWords();
    if (words - live.wordsAtTrigger < MIN_NEW_WORDS) return;
    live.wordsAtTrigger = words;
    requestPrompt({});
  };
  if (finished) fire();
  else live.silenceTimer = setTimeout(fire, SILENCE_MS);
}

// ---- audio
async function startLive() {
  const mode = $('input[name="mode"]:checked').value;
  live.mode = mode;
  $("#startBtn").disabled = true;
  try {
    if (mode === "call") await startCallAudio();
    else if (S.settings.transcribeModel) await startRoomAudio();
    else startChromeSpeech();
  } catch (err) {
    $("#startBtn").disabled = false;
    toast(err.message, "error");
    stopAudio();
    return;
  }
  live.running = true;
  live.startedAt = new Date();
  live.prompts = [];
  $("#setup").remove();
  $("#stage").innerHTML = `<div class="stage-empty" id="waiting"><div class="listening-orb">${ICON.mic.replace("<svg", '<svg width="24" height="24"')}</div><h3>Listening for the first question</h3><p>Talking points will appear here as soon as the interviewer asks something. Press <kbd>Space</kbd> to prompt on demand.</p></div>`;
  $("#endBtn").hidden = false;
  $("#timer").hidden = false;
  $("#mInterviewer").hidden = mode !== "call";
  $("#mMe").hidden = false;
  live.clock = setInterval(() => {
    const s = Math.floor((Date.now() - live.startedAt) / 1000);
    $("#timer") && ($("#timer").textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`);
  }, 1000);
}

async function openSocket() {
  const ws = new WebSocket(`ws://${location.host}/audio?interview=${encodeURIComponent(current.id)}`);
  ws.binaryType = "arraybuffer";
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === "status") return setStatus(m.text, m.level);
    if (m.type !== "transcript") return;
    if (m.kind === "interim") live.interim[m.ch] = m.text;
    else {
      live.interim[m.ch] = "";
      addText(m.ch, m.text);
    }
    renderTranscript();
    onSpeechFrom(m.ch, m.finished);
  };
  ws.onclose = () => live.running && setStatus("Disconnected from the audio service", "error");
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error("Couldn't connect to the app's audio service. Is the Terminal window still open?"));
  });
  live.socket = ws;
  setStatus("Connecting to Gemini…");
}

async function pipeAudio(streams) {
  live.ctx = new AudioContext({ sampleRate: 16000 });
  await live.ctx.audioWorklet.addModule("pcm-worklet.js");
  const sink = live.ctx.createGain();
  sink.gain.value = 0; // keeps the graph running without playing anything back
  sink.connect(live.ctx.destination);
  for (const { stream, ch, meter } of streams) {
    const src = live.ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
    const node = new AudioWorkletNode(live.ctx, "pcm-capture");
    node.port.onmessage = ({ data }) => {
      setMeter(meter, data.level);
      if (live.socket?.readyState !== WebSocket.OPEN) return;
      const out = new Uint8Array(data.pcm.byteLength + 1);
      out[0] = ch;
      out.set(new Uint8Array(data.pcm), 1);
      live.socket.send(out);
    };
    src.connect(node).connect(sink);
  }
}

async function startCallAudio() {
  let display;
  try {
    display = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      systemAudio: "include",
      selfBrowserSurface: "exclude",
    });
  } catch {
    throw new Error("Sharing was cancelled. It's needed so the app can hear the call.");
  }
  if (!display.getAudioTracks().length) {
    display.getTracks().forEach((t) => t.stop());
    throw new Error('No call audio came through. Start again and switch on "Also share tab audio" (or "Share system audio").');
  }
  let mic;
  try {
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch {
    display.getTracks().forEach((t) => t.stop());
    throw new Error("Microphone access was blocked. Allow it in Chrome's address bar, then try again.");
  }
  live.streams = [display, mic];
  display.getAudioTracks()[0].addEventListener("ended", () => live.running && $("#endBtn")?.click());
  await openSocket();
  await pipeAudio([
    { stream: display, ch: 0, meter: "mInterviewer" },
    { stream: mic, ch: 1, meter: "mMe" },
  ]);
}

async function startRoomAudio() {
  let mic;
  try {
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch {
    throw new Error("Microphone access was blocked. Allow it in Chrome's address bar, then try again.");
  }
  live.streams = [mic];
  await openSocket();
  await pipeAudio([{ stream: mic, ch: 2, meter: "mMe" }]);
}

// Fallback when the key has no live transcription: Chrome's built-in recognition (mic only).
function startChromeSpeech() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) throw new Error("Use Google Chrome for live listening.");
  const r = new SR();
  r.continuous = true;
  r.interimResults = true;
  r.lang = S.settings.language || "en-GB";
  r.onresult = (e) => {
    live.interim.speaker = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i];
      if (res.isFinal) addText("speaker", res[0].transcript);
      else live.interim.speaker += res[0].transcript;
    }
    renderTranscript();
    onSpeechFrom("speaker", false);
  };
  r.onerror = (e) => e.error === "not-allowed" && setStatus("Microphone access was blocked", "error");
  r.onend = () => live.running && live.recognition === r && r.start();
  r.start();
  live.recognition = r;
  setStatus("Listening (Chrome)", "ok");
}

function stopAudio() {
  live.socket?.close();
  live.socket = null;
  live.ctx?.close();
  live.ctx = null;
  live.streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
  live.streams = [];
  const r = live.recognition;
  live.recognition = null;
  r?.stop();
}

async function stopLive() {
  const wasRunning = live.running;
  live.running = false;
  clearInterval(live.clock);
  clearTimeout(live.silenceTimer);
  stopAudio();
  for (const c of live.inflight) c.abort();
  if (wasRunning && current.id) {
    try {
      await api(`/api/interviews/${current.id}/sessions`, {
        method: "POST",
        body: { transcript: transcriptText(), prompts: live.prompts, startedAt: live.startedAt, endedAt: new Date() },
      });
      toast("Session saved to Past sessions");
    } catch {}
  }
  live.turns = [];
  live.interim = {};
  live.wordsAtTrigger = 0;
}

// ---- prompts
function parsePrompt(text) {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  let kind = "";
  let q = "";
  const bullets = [];
  for (const l of lines) {
    const m = l.match(/^\[([^\]]+)\]\s*(.*)$/);
    if (m && !kind) (kind = m[1]), (q = m[2]);
    else if (/^[•\-*]\s*/.test(l)) bullets.push(l.replace(/^[•\-*]\s*/, ""));
    else if (!kind && !bullets.length) q = l;
    else if (bullets.length) bullets[bullets.length - 1] += " " + l;
  }
  return { kind, q, bullets };
}

function paintPrompt(card, text) {
  const p = parsePrompt(text);
  $(".kind", card).textContent = p.kind || "Prompt";
  $(".q", card).textContent = p.q;
  $("ul", card).innerHTML = p.bullets.map((b) => `<li>${esc(b)}</li>`).join("");
}

function newPromptCard() {
  const stage = $("#stage");
  $("#waiting")?.remove();
  $$(".prompt", stage).forEach((c) => c.classList.add("old"));
  const card = document.createElement("div");
  card.className = "prompt";
  card.innerHTML = `<span class="kind"></span><div class="q"></div><ul></ul><div class="research" hidden><div class="rh">${ICON.search}<span class="rq"></span></div><ul class="rb"></ul><div class="src"></div></div><div class="meta"></div>`;
  stage.prepend(card);
  $$(".prompt", stage).slice(5).forEach((c) => c.remove());
  return card;
}

async function requestPrompt({ question = "", manual = false }) {
  if (manual) {
    for (const c of live.inflight) c.abort();
    live.inflight.clear();
  }
  const ctrl = new AbortController();
  live.inflight.add(ctrl);
  const t0 = performance.now();
  let text = "";
  let rtext = "";
  let card = null;
  const ensureCard = () => (card ||= newPromptCard());
  try {
    await stream(
      "/api/suggest",
      { interviewId: current.id, transcript: transcriptText(), question },
      (ev) => {
        if (ev.type === "text") {
          text += ev.text;
          const t = text.trim();
          // "—" means "that wasn't a question": never replace a useful prompt with nothing.
          if (!card && t && !/^[—–-]+$/.test(t) && t.length > 2) {
            ensureCard();
            $("#latency").textContent = `${Math.round(performance.now() - t0)} ms`;
          }
          if (card) paintPrompt(card, text);
        }
        if (ev.type === "done" && card) {
          $(".meta", card).textContent = `${(ev.ms / 1000).toFixed(1)}s · ${ev.model || ""}`;
          live.prompts.push(text.trim());
        }
        if (ev.type === "research_start") {
          const r = $(".research", ensureCard());
          r.hidden = false;
          $(".rq", r).textContent = `Looking up: ${ev.query}`;
        }
        if (ev.type === "research_text" && card) {
          rtext += ev.text;
          $(".rb", card).innerHTML = parsePrompt(rtext).bullets.map((b) => `<li>${esc(b)}</li>`).join("");
        }
        if (ev.type === "research_done" && card) {
          $(".rq", card).textContent = $(".rq", card).textContent.replace("Looking up: ", "");
          if (ev.sources?.length) $(".src", card).textContent = "Sources: " + ev.sources.join(", ");
        }
        if (ev.type === "research_error" && card) $(".rb", card).innerHTML = `<li>${esc(ev.error)}</li>`;
        if (ev.type === "error") toast(ev.error, "error");
      },
      ctrl.signal
    );
  } catch (err) {
    if (err.name !== "AbortError") toast(err.message, "error");
  } finally {
    live.inflight.delete(ctrl);
  }
}

document.addEventListener("keydown", (e) => {
  if (current.view !== "live" || !$("#stage")) return;
  if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
  if (e.code === "Space") {
    e.preventDefault();
    live.wordsAtTrigger = questionWords();
    requestPrompt({ manual: true });
  }
  if (e.code === "Escape") $$(".prompt").forEach((c) => c.remove());
});

window.addEventListener("beforeunload", (e) => {
  if (live.running) e.preventDefault();
});

route();
