# Sheets AI Side Panel

A Chrome extension that adds an AI agent side panel to Google Sheets. It's modeled on the Claude in Chrome side panel, and you bring your own API key: Claude, Gemini, OpenAI, Grok, OpenRouter, Groq, Perplexity, or any OpenAI-compatible endpoint such as Ollama. Type or speak a request ("bold the header and freeze it", "add a totals row", "highlight duplicates in column C", "make a chart of this"), and the agent makes the change directly in the sheet.

## Features

- **Edits the sheet directly** through the Google Sheets API: values, formulas, formatting, conditional formatting, sorting, filters, charts, pivot tables, inserting and deleting rows and columns, adding sheets, data validation, and find and replace.
- **Knows what you're looking at.** Each request includes the active sheet and the selected range, so "this column" and "the selection" work.
- **Voice input** through Chrome's speech recognition. It can send automatically when you stop speaking (Ctrl+Shift+Space), and it can read replies aloud.
- **Ask before edits, or edit automatically.** In ask mode, every change shows an Allow / Allow all in this chat / Deny card.
- **Undo.** Changes to values (write, append, clear) have an Undo button, and `/undo` reverts the last one.
- **Usage meter.** It counts requests and tokens per provider per day. It shows the rate-limit headers that Anthropic, OpenAI, xAI and Groq send, OpenRouter's credit and free-tier status, and a meter against the daily limits you enter for free plans such as Gemini's.
- **Compaction.** `/compact`, or the context ring next to the input, summarizes the conversation to free up context. It can also run automatically at 80%.
- **Slash commands and shortcuts:** `/compact /clear /undo /usage /model /settings /help`, plus your own `name: prompt` shortcuts such as `/dupes` and `/clean`.
- **Chat history,** stopping a run with Esc, per-provider model lists ("Load list"), and a "Test connection" button.

## Setup (one time, about 10 minutes)

### 1. Load the extension

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the `extension/` folder.
3. The extension ID should be **`gdmheobgknkmamhjofahafihfkplbccp`**. The `key` in `manifest.json` keeps it fixed.

### 2. Let the extension edit your sheets (Google OAuth client)

The panel calls the Google Sheets API as you, so Chrome needs an OAuth client ID. This is a one-time developer step. After it, the only thing you set in the panel is your AI API key.

1. Go to [Google Cloud Console](https://console.cloud.google.com/), create a project, and enable the **Google Sheets API** (APIs & Services → Library).
2. Go to **APIs & Services → OAuth consent screen** (Google Auth Platform). Choose **External**, fill in the app name and your email, add the scope `.../auth/spreadsheets`, and add your own Google account under **Test users**.
3. Go to **Credentials → Create credentials → OAuth client ID** and pick the application type **Chrome Extension**. Set **Item ID** to the extension ID from step 1.
4. Copy the client ID into `extension/manifest.json` at `oauth2.client_id`, then click reload on the extension in `chrome://extensions`.

The first time the panel edits a sheet, Chrome asks you to approve access. This uses `chrome.identity`, which works in Google Chrome but not in Brave or Edge.

### 3. Add your AI key

Open any Google Sheet and click the toolbar icon (or press **Alt+Shift+A**). Settings opens on first run. Pick a provider, paste your API key, and click **Save**. Click **Test connection** to check it works.

Where to get keys: [Anthropic](https://platform.claude.com/settings/keys) · [Gemini (free tier)](https://aistudio.google.com/apikey) · [OpenAI](https://platform.openai.com/api-keys) · [xAI](https://console.x.ai) · [OpenRouter (has free models)](https://openrouter.ai/keys) · [Groq](https://console.groq.com/keys) · [Perplexity](https://www.perplexity.ai/settings/api)

### 4. Voice

Click the mic. The first time, a tab opens to grant microphone access. Chrome won't show the permission prompt inside a side panel, so it has to happen in a tab. After that, voice works in the panel.

## Google Sheets edition (works in Safari and any browser)

The same panel also runs inside Google Sheets as an Apps Script sidebar, the way Gemini's panel does. It works in Safari, Chrome, Edge and Firefox, and needs no Google Cloud setup and no extension. It shares its UI, agent, tools, usage meter and compaction code with the Chrome extension.

### Install (about 2 minutes, once per spreadsheet)

1. Build it: `npm run build:apps-script`. This writes three files to `apps-script/dist/`.
2. Open your spreadsheet and go to **Extensions → Apps Script**.
3. Replace the contents of `Code.gs` with `apps-script/dist/Code.gs`.
4. Click **+ → HTML**, name the file `Sidebar`, and paste in `apps-script/dist/Sidebar.html`.
5. Go to **Project Settings (gear) → Show "appsscript.json" manifest file in editor**. Open `appsscript.json` and paste in `apps-script/dist/appsscript.json`.
6. Save, then reload the spreadsheet. A **Sheets AI** menu appears. Choose **Sheets AI → Open side panel**.
7. The first time, Google asks you to authorize the script. Because it's your own unpublished script, Google shows an "unverified app" screen. Click **Advanced → Go to (project name)**. Then add your AI key in the panel's settings.

You can also push with clasp instead of copying and pasting. Run `npx @google/clasp login`, copy `apps-script/clasp.example.json` to `apps-script/dist/.clasp.json`, fill in your script ID, then run `npm run push:apps-script`.

**Using it in every spreadsheet:** a script attached to a spreadsheet only works in that file. The easiest approach is to keep one set-up spreadsheet as a template, because **File → Make a copy** copies the script too. Publishing it as a private Google Workspace add-on removes that limitation, but it needs a Google Cloud project.

**Permissions the script asks for:** edit your spreadsheets, show the side panel, contact the AI provider, and see the *names* of your spreadsheet files in Drive. That last one lets it find another spreadsheet when you mention it by name. It can't read Docs or other files.

**Full Sheets access through scripts:** in this edition the AI writes short Google Apps Script programs for formatting, charts, pivots, filters, dashboards and anything else Sheets can do. You see the script in the Allow card (View code) before it runs in Ask mode. Scripts can only use SpreadsheetApp, the Sheets service and Utilities; network, Drive, email and script settings are blocked. That's a safety rail, not an airtight sandbox, so keep Ask mode on for sheets containing text from people you don't trust. Any change can be rolled back with File → Version history.

**Panel width:** Google fixes add-on sidebars at about 300 px. The expand icon in the panel's header reopens it as a larger window you can move around, and the same icon docks it back to the side. Your chat carries over.

### How it differs from the Chrome extension

| | Chrome extension | Google Sheets edition |
|---|---|---|
| Browsers | Chrome | Any, including Safari |
| Google setup | OAuth client in Cloud Console | None: the script runs as you |
| Voice | Mic button in the panel | Mic button opens a small voice pop-up (allow pop-ups), because Google blocks the mic inside sidebars. Your computer's dictation also works in the message box (Mac: press Fn twice). |
| Custom endpoint | Any URL, including localhost or Ollama | Public `https` only, because requests go through Google's servers |
| Settings, keys, chats | `chrome.storage.local` on this device | Your Apps Script user properties: private to your Google account and synced across devices. Chat history is capped at about 300 KB. |
| Limits | Your provider's limits only | Apps Script also has daily URL-fetch quotas (about 20,000 calls a day on consumer accounts). Each request makes a few calls. A very slow, very long reply can hit Apps Script's per-request time limit. |

## How "usage left" works

Most providers have no API that reports how much free quota is left, so the panel combines three sources:

| Source | Providers |
|---|---|
| Rate-limit headers on every reply (requests and tokens remaining, reset time) | Anthropic, OpenAI, xAI, Groq |
| Account endpoint (credits used, limit, free-tier flag) | OpenRouter |
| Local count of requests and tokens per day, compared with the daily limits you type in Settings → Usage limits | All providers, and the only option for Gemini |

Quota errors (HTTP 429) are explained in the chat, along with the retry delay and a shortcut to switch model or provider.

## Privacy and security

- API keys are stored in `chrome.storage.local` on this device only, and are never synced or sent anywhere except to the provider you chose.
- The extension has access only to Google Sheets tabs, the Sheets API, and the listed AI providers. A custom base URL asks for permission for that one origin.
- Assistant replies are rendered through a small markdown renderer that escapes HTML, with a test for that. The extension pages run under a strict CSP.

## Development

```bash
npm install
npm run lint           # ESLint
npm run typecheck      # tsc --checkJs over extension/
npm test               # unit tests (vitest)
npm run test:integration   # agent + LLM client + tools + Sheets client against fakes
npm run test:e2e       # Playwright: the unpacked extension in Chromium + the built Apps Script sidebar
npm run build:apps-script  # build the Google Sheets edition into apps-script/dist
npm run coverage
```

There's no build step: `extension/` is loaded as is. The logic lives in `extension/lib/` and is unit tested. `sidepanel.js` wires that logic to the DOM and the Chrome APIs.

| File | Role |
|---|---|
| `lib/providers.js` | Provider catalog, request building and response parsing for Anthropic Messages and OpenAI-compatible chat |
| `lib/llmClient.js` | fetch wrapper with errors, retries, model listing, and OpenRouter usage |
| `lib/agent.js` | Tool-use loop with permission prompts, stop, and a step limit |
| `lib/tools.js` | Sheets tools and their executor, with undo snapshots |
| `lib/sheetsClient.js` | Google Sheets API v4 client |
| `lib/usage.js`, `lib/compact.js` | Usage tracking and conversation compaction |
| `ui/app.js` | The panel UI, shared by both editions through a small `platform` object |
| `../apps-script/src/` | Google Sheets edition: `server.js` (becomes Code.gs: fetch proxy, storage, sheet context), `bridge.js`, `client.js` |

## Known limitations

- `batch_update` changes (formatting, charts, structure) can't be undone from the panel. Use Sheets' own Undo (Ctrl+Z) or version history for those.
- Replies arrive whole, not streamed. Tool steps appear live as they run.
- Perplexity has no tool calling here, so it can only chat.
- The selected range is read from the Sheets name box. If Google changes that element, the selection context stops working, but everything else keeps working.
