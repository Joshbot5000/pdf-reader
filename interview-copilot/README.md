# Interview Copilot

A private app that runs on your own computer. It listens to your interviewer and, within about a second, shows short bullet-point talking points. They are tailored to the firm you are interviewing with and to your own CV.

It runs on **Google Gemini's free tier**, so all you need is one free API key.

## Start it on a Mac

1. Download the zip of this branch and unzip it:
   https://github.com/joshbot5000/pdf-reader/archive/refs/heads/claude/blissful-bardeen-b2suv1.zip
2. Open the `interview-copilot` folder.
3. Double-click **`Start Interview Copilot.command`**.
   - The first time, macOS may block it. Right-click it, choose **Open**, then **Open** again.
   - If Node.js isn't installed, the nodejs.org download page opens. Install the "LTS" version, then double-click again.
4. Chrome opens at http://localhost:3939 and a short setup walks you through the rest.

To stop the app, close the Terminal window it opened.

## Get a free Google AI key

1. Go to https://aistudio.google.com/apikey and sign in.
2. Click **Create API key**.
3. Paste the key into the app. The app tests both live listening and research before saving it.

**Using your Google Cloud project (e.g. your podcast app's):** AI Studio lets you pick an existing Cloud project for the key.
- If that project has **billing turned on**, Gemini usage is charged.
- To stay completely free, create the key in a project **without billing**. AI Studio can create a fresh one for you.
- On the free tier, Google may use your prompts to improve its products.

## How it works

- **My profile**: add your CV (PDF) and details once. They are remembered for every interview. "Build story bank" turns your CV into ready-made STAR examples.
- **Interviews**: add one per firm (firm, role, stage, date, any notes).
  - The app then researches the firm online: news, deals, practice areas, culture, "why this firm" angles, likely questions, and questions to ask.
  - This happens *before* the interview, so live prompts are instant.
  - You can edit or refresh the research at any time.
- **Live session**:
  - Choose **Video call** to share the call's browser tab or window, which captures the interviewer's audio even with headphones. Your mic is captured separately, so the app knows who is speaking. Choose **In the room** to use the mic only.
  - When the interviewer asks a question, a prompt card appears. If the question needs fresh facts, such as a recent deal, a quick web search runs alongside and adds sourced facts.
  - Press `Space` to prompt now; press `Esc` to clear.
  - You can type a question to practise.
  - Each session is saved under the interview.

All data (key, profile, interviews) is stored only in the `data/` folder on your computer.

## Notes

- Works best in Google Chrome.
- If live transcription isn't available on your key, the app falls back to Chrome's built-in speech recognition. If web search isn't available, research falls back to Gemini's own knowledge and says so.
- Using live prompts secretly in a real interview may be treated as dishonest, and SRA character and suitability rules apply to future solicitors. It's a strong practice tool. Check each firm's rules before using it live.
