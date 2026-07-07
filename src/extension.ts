import * as vscode from 'vscode';
import * as https from 'https';
import * as fs from 'fs';
import { getWebviewHtml } from './webviewHtml';
import { NativeRecorder, findFfmpeg } from './nativeRecorder';
import { isHallucination } from './hallucinations';

const COOLDOWN_MS = 300;
let cooldownUntil = 0;

type Provider = 'native' | 'web' | 'groq';
type Target = 'auto' | 'terminal' | 'editor';
type ResolvedTarget = 'terminal' | 'editor';

interface EditorAnchor {
  editor: vscode.TextEditor;
  startLine: number;
  startCharacter: number;
  lastLength: number;
}

let panel: vscode.WebviewPanel | undefined;
let status: vscode.StatusBarItem;
let out: vscode.OutputChannel;
let listening = false;
let anchor: EditorAnchor | undefined;
let currentTarget: ResolvedTarget = 'terminal';
let capturedEditor: vscode.TextEditor | undefined;
let capturedTerminal: vscode.Terminal | undefined;
let activeProvider: Provider = 'native';
let nativeRec: NativeRecorder | undefined;
let ffmpegPath: string | undefined;

export function activate(context: vscode.ExtensionContext) {
  out = vscode.window.createOutputChannel('VoxTerm');
  context.subscriptions.push(out);
  ffmpegPath = findFfmpeg();
  migrateLegacyKey();
  log(`activated v${context.extension.packageJSON.version} app=${vscode.env.appName} vscode=${vscode.version} ffmpeg=${ffmpegPath ?? 'missing'}`);

  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 1000);
  status.command = 'voxterm.toggle';
  setStatus('idle');
  status.show();
  context.subscriptions.push(status);

  context.subscriptions.push(
    vscode.commands.registerCommand('voxterm.toggle', () => toggle(context)),
    vscode.commands.registerCommand('voxterm.start', () => start(context)),
    vscode.commands.registerCommand('voxterm.stop', () => stop()),
    vscode.commands.registerCommand('voxterm.showLogs', () => out.show(true)),
    vscode.commands.registerCommand('voxterm.diagnose', () => diagnose()),
    vscode.commands.registerCommand('voxterm.setGroqKey', () => promptForGroqKey(true)),
    vscode.commands.registerCommand('voxterm.setTarget', () => pickSetting(
      'target', ['auto', 'terminal', 'editor'], 'Where should transcribed text go?'
    )),
    vscode.commands.registerCommand('voxterm.setProvider', () => pickSetting(
      'provider', ['native', 'web', 'groq'], 'Which speech provider?'
    ))
  );

  const firstRunKey = 'voxterm.shownFirstRun';
  if (!context.globalState.get(firstRunKey)) {
    context.globalState.update(firstRunKey, true);
    vscode.window.showInformationMessage(
      `VoxTerm is ready (provider=native, ffmpeg=${ffmpegPath ? 'ok' : 'MISSING'}). Click the mic in the status bar or press ⌘⇧; to dictate.`,
      'Set Groq Key', 'Show Logs'
    ).then(choice => {
      if (choice === 'Set Groq Key') { vscode.commands.executeCommand('voxterm.setGroqKey'); }
      else if (choice === 'Show Logs') { out.show(true); }
    });
  }
}

export function deactivate() {
  if (panel) { panel.dispose(); panel = undefined; }
  if (nativeRec?.isRecording()) { nativeRec.stopAndGetAudio(); }
}

function migrateLegacyKey() {
  try {
    const cfg = vscode.workspace.getConfiguration();
    const current = (cfg.get<string>('voxterm.groqApiKey') || '').trim();
    const legacy = (cfg.get<string>('claudeSpeak.groqApiKey') || '').trim();
    if (!current && legacy) {
      cfg.update('voxterm.groqApiKey', legacy, vscode.ConfigurationTarget.Global);
    }
  } catch { /* ignore */ }
}

function log(...parts: any[]) {
  if (!out) { return; }
  const stamp = new Date().toISOString().slice(11, 23);
  out.appendLine(`[${stamp}] ${parts.map(p => typeof p === 'string' ? p : JSON.stringify(p)).join(' ')}`);
}

async function pickSetting(key: string, choices: string[], prompt: string) {
  const pick = await vscode.window.showQuickPick(choices, { placeHolder: prompt });
  if (!pick) { return; }
  await vscode.workspace.getConfiguration('voxterm').update(key, pick, vscode.ConfigurationTarget.Global);
  vscode.window.showInformationMessage(`VoxTerm: ${key} → ${pick}`);
}

async function promptForGroqKey(force = false): Promise<string | undefined> {
  const cfg = vscode.workspace.getConfiguration('voxterm');
  const existing = (cfg.get<string>('groqApiKey') || '').trim();
  if (existing && !force) { return existing; }
  const key = await vscode.window.showInputBox({
    title: 'VoxTerm: Groq API key',
    prompt: 'Paste your Groq key (get one at https://console.groq.com/keys). Stored in user settings.',
    placeHolder: 'gsk_...',
    ignoreFocusOut: true,
    password: true,
    value: existing,
  });
  if (!key) { return undefined; }
  await cfg.update('groqApiKey', key.trim(), vscode.ConfigurationTarget.Global);
  vscode.window.showInformationMessage('VoxTerm: Groq key saved.');
  return key.trim();
}

async function toggle(context: vscode.ExtensionContext) {
  const remaining = cooldownUntil - Date.now();
  if (remaining > 0) {
    log(`toggle ignored (cooldown ${remaining}ms)`);
    return;
  }
  log(`toggle; listening=${listening}`);
  if (listening) { await stop(); } else { await start(context); }
}

async function diagnose() {
  out.show(true);
  log('--- diagnose ---');
  log(`appName=${vscode.env.appName} vscode=${vscode.version} uiKind=${vscode.env.uiKind}`);
  log(`activeEditor=${!!vscode.window.activeTextEditor} activeTerminal=${vscode.window.activeTerminal?.name ?? 'none'}`);
  const cfg = vscode.workspace.getConfiguration('voxterm');
  log(`provider=${cfg.get('provider')} target=${cfg.get('target')} hasGroqKey=${(cfg.get<string>('groqApiKey') || '').length > 0} ffmpeg=${ffmpegPath ?? 'missing'}`);
  if (ffmpegPath) {
    try {
      const stat = fs.statSync(ffmpegPath);
      log(`ffmpeg stat: size=${stat.size} mode=${stat.mode.toString(8)}`);
    } catch (e) { log(`ffmpeg stat error: ${(e as Error).message}`); }
  }
}

async function start(context: vscode.ExtensionContext) {
  const cfg = vscode.workspace.getConfiguration('voxterm');
  const provider = cfg.get<Provider>('provider', 'native');
  const target = cfg.get<Target>('target', 'auto');
  currentTarget = resolveTarget(target);
  captureTargetHandles(currentTarget);
  activeProvider = provider;
  log(`start provider=${provider} target=${currentTarget}`);

  if (currentTarget === 'terminal' && !capturedTerminal) {
    capturedTerminal = vscode.window.createTerminal('VoxTerm');
    capturedTerminal.show(true);
  }
  if (currentTarget === 'editor' && !capturedEditor) {
    currentTarget = 'terminal';
    capturedTerminal = vscode.window.activeTerminal ?? vscode.window.createTerminal('VoxTerm');
    capturedTerminal.show(true);
  }

  if (currentTarget === 'editor' && capturedEditor) {
    const sel = capturedEditor.selection.active;
    anchor = { editor: capturedEditor, startLine: sel.line, startCharacter: sel.character, lastLength: 0 };
  } else {
    anchor = undefined;
  }

  if (provider === 'native') {
    await startNative();
    return;
  }

  if (provider === 'groq' || provider === 'web') {
    ensurePanel(context, true);
    panel!.webview.postMessage({
      type: 'start', provider,
      language: cfg.get<string>('language', 'en-US'),
      streamInterim: cfg.get<boolean>('streamInterim', true) && currentTarget === 'editor',
      groqModel: cfg.get<string>('groqModel', 'whisper-large-v3-turbo'),
    });
    listening = true; setStatus('listening');
  }
}

async function startNative() {
  if (!ffmpegPath) {
    const pick = await vscode.window.showErrorMessage(
      'VoxTerm: ffmpeg not found. Install with `brew install ffmpeg`, or switch to web/groq provider.',
      'Install Command', 'Choose Provider'
    );
    if (pick === 'Install Command') {
      const term = vscode.window.createTerminal('Install ffmpeg');
      term.show(true);
      term.sendText('brew install ffmpeg', false);
    } else if (pick === 'Choose Provider') {
      vscode.commands.executeCommand('voxterm.setProvider');
    }
    return;
  }
  const key = await promptForGroqKey(false);
  if (!key) {
    vscode.window.showWarningMessage('VoxTerm: Groq key is required for the native provider.');
    return;
  }
  nativeRec = new NativeRecorder(ffmpegPath, (s) => log(s));
  await nativeRec.start();
  listening = true; setStatus('listening');
  vscode.window.setStatusBarMessage('$(record) VoxTerm is listening — ⌘⇧; again to stop', 4000);
}

async function stop() {
  log(`stop provider=${activeProvider}`);
  if (activeProvider === 'native') {
    const rec = nativeRec;
    nativeRec = undefined;
    listening = false;
    setStatus('transcribing');
    if (!rec) { setStatus('idle'); return; }
    const blob = await rec.stopAndGetAudio();
    if (!blob) {
      vscode.window.showWarningMessage('VoxTerm: nothing recorded. If this is the first run, macOS should have prompted for mic access — check System Settings → Privacy → Microphone → Visual Studio Code.');
      setStatus('idle');
      return;
    }
    try {
      const text = await transcribeGroq(blob.bytes, 'audio/wav');
      rec.cleanup(blob.path);
      if (!text) {
        log('empty transcript');
      } else if (isHallucination(text)) {
        log(`dropped hallucination: "${text}"`);
      } else {
        await writeFinal(text);
        cooldownUntil = Date.now() + COOLDOWN_MS;
      }
    } catch (e) {
      vscode.window.showErrorMessage(`VoxTerm: ${(e as Error).message}`);
    } finally {
      setStatus('idle');
    }
    return;
  }
  if (panel) { panel.webview.postMessage({ type: 'stop' }); }
  listening = false; setStatus('idle'); anchor = undefined;
}

function captureTargetHandles(t: ResolvedTarget) {
  if (t === 'editor') { capturedEditor = vscode.window.activeTextEditor ?? capturedEditor; }
  else { capturedTerminal = vscode.window.activeTerminal ?? capturedTerminal; }
}

function resolveTarget(t: Target): ResolvedTarget {
  if (t === 'terminal' || t === 'editor') { return t; }
  if (vscode.window.activeTerminal && !vscode.window.activeTextEditor) { return 'terminal'; }
  if (vscode.window.activeTerminal) { return 'terminal'; }
  if (vscode.window.activeTextEditor) { return 'editor'; }
  return 'terminal';
}

function ensurePanel(context: vscode.ExtensionContext, reveal: boolean) {
  if (panel) { if (reveal) { panel.reveal(vscode.ViewColumn.Beside, true); } return; }
  try {
    panel = vscode.window.createWebviewPanel(
      'voxterm', 'VoxTerm',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: !reveal },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [context.extensionUri] }
    );
  } catch (e) {
    vscode.window.showErrorMessage(`VoxTerm: createWebviewPanel — ${(e as Error).message}`); return;
  }
  panel.webview.html = getWebviewHtml(panel.webview, context.extensionUri);
  panel.onDidDispose(() => { panel = undefined; if (activeProvider !== 'native') { listening = false; setStatus('idle'); } });
  panel.webview.onDidReceiveMessage(async (msg) => {
    try { await handleMessage(msg); }
    catch (e) { vscode.window.showErrorMessage(`VoxTerm: ${(e as Error).message}`); }
  });
}

async function handleMessage(msg: any) {
  switch (msg.type) {
    case 'ready': log('webview ready'); return;
    case 'interim': if (currentTarget === 'editor') { writeInterim(msg.text ?? ''); } return;
    case 'final': await writeFinal(msg.text ?? ''); return;
    case 'audio': {
      const bytes = Buffer.from(msg.base64, 'base64');
      const text = await transcribeGroq(bytes, msg.mime ?? 'audio/webm', msg.model);
      if (text) { await writeFinal(text); }
      setStatus(listening ? 'listening' : 'idle');
      return;
    }
    case 'transcribing': setStatus('transcribing'); return;
    case 'error':
      vscode.window.showWarningMessage(`VoxTerm: ${msg.message}`, 'Show Logs')
        .then(c => { if (c === 'Show Logs') { out.show(true); } });
      listening = false; setStatus('idle'); return;
    case 'log': log(`[wv] ${msg.message}`); return;
  }
}

function writeInterim(text: string) {
  if (!anchor) { return; }
  const editor = anchor.editor;
  const start = new vscode.Position(anchor.startLine, anchor.startCharacter);
  const endPos = offsetPosition(editor.document, start, anchor.lastLength);
  editor.edit(eb => eb.replace(new vscode.Range(start, endPos), text), { undoStopBefore: false, undoStopAfter: false })
    .then(() => {
      anchor!.lastLength = text.length;
      const cursor = offsetPosition(editor.document, start, text.length);
      editor.selection = new vscode.Selection(cursor, cursor);
    }, () => { /* ignore */ });
}

async function writeFinal(text: string) {
  const cfg = vscode.workspace.getConfiguration('voxterm');
  const trailing = cfg.get<boolean>('trailingSpace', true) ? ' ' : '';
  const autoSubmit = cfg.get<boolean>('autoSubmit', false);
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) { return; }

  if (currentTarget === 'terminal') {
    const term = vscode.window.activeTerminal ?? capturedTerminal;
    if (!term) { return; }
    term.show(true);
    term.sendText(clean + trailing, false);
    if (autoSubmit) { term.sendText('', true); }
    return;
  }

  if (!anchor || anchor.editor.document.isClosed) {
    const editor = vscode.window.activeTextEditor ?? capturedEditor;
    if (!editor) { return; }
    await editor.edit(eb => eb.insert(editor.selection.active, clean + trailing));
    return;
  }

  const editor = anchor.editor;
  const start = new vscode.Position(anchor.startLine, anchor.startCharacter);
  const endPos = offsetPosition(editor.document, start, anchor.lastLength);
  const finalText = clean + trailing;
  await editor.edit(eb => eb.replace(new vscode.Range(start, endPos), finalText), { undoStopBefore: false, undoStopAfter: true });
  const committedEnd = offsetPosition(editor.document, start, finalText.length);
  anchor = { editor, startLine: committedEnd.line, startCharacter: committedEnd.character, lastLength: 0 };
  editor.selection = new vscode.Selection(committedEnd, committedEnd);
}

function offsetPosition(doc: vscode.TextDocument, from: vscode.Position, offset: number): vscode.Position {
  const startOffset = doc.offsetAt(from);
  return doc.positionAt(startOffset + offset);
}

async function transcribeGroq(audio: Buffer, mime: string, model?: string): Promise<string | undefined> {
  const cfg = vscode.workspace.getConfiguration('voxterm');
  const key = (cfg.get<string>('groqApiKey') || '').trim();
  const chosenModel = model || cfg.get<string>('groqModel', 'whisper-large-v3-turbo');
  if (!key) {
    const entered = await promptForGroqKey(true);
    if (!entered) { return; }
  }
  const finalKey = (vscode.workspace.getConfiguration('voxterm').get<string>('groqApiKey') || '').trim();
  if (!finalKey) { return; }
  setStatus('transcribing');
  log(`groq: uploading ${audio.length}B as ${mime} model=${chosenModel}`);
  const boundary = '----ClaudeSpeak' + Math.random().toString(16).slice(2);
  const ext = mime.includes('wav') ? 'wav' : mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm';
  const parts: Buffer[] = [];
  const push = (s: string) => parts.push(Buffer.from(s, 'utf8'));
  push(`--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${chosenModel}\r\n`);
  push(`--${boundary}\r\nContent-Disposition: form-data; name="response_format"\r\n\r\njson\r\n`);
  push(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.${ext}"\r\nContent-Type: ${mime}\r\n\r\n`);
  parts.push(audio);
  push(`\r\n--${boundary}--\r\n`);
  const body = Buffer.concat(parts);

  const json = await new Promise<any>((resolve, reject) => {
    const req = https.request({
      method: 'POST', host: 'api.groq.com', path: '/openai/v1/audio/transcriptions',
      headers: {
        'Authorization': `Bearer ${finalKey}`,
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': body.length,
      },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode && res.statusCode >= 400) {
          reject(new Error(`Groq ${res.statusCode}: ${raw.slice(0, 400)}`));
          return;
        }
        try { resolve(JSON.parse(raw)); } catch { reject(new Error('Groq: non-JSON response')); }
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
  const text = (json?.text ?? '').trim();
  log(`groq → ${text.slice(0, 120)}`);
  return text;
}

function setStatus(state: 'idle' | 'listening' | 'transcribing') {
  if (!status) { return; }
  if (state === 'listening') {
    status.text = '$(record) Speak';
    status.tooltip = 'VoxTerm: listening — click to stop';
    status.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
  } else if (state === 'transcribing') {
    status.text = '$(sync~spin) Speak';
    status.tooltip = 'VoxTerm: transcribing…';
    status.backgroundColor = undefined;
  } else {
    status.text = '$(mic) Speak';
    status.tooltip = 'VoxTerm: click or ⌘⇧; to dictate';
    status.backgroundColor = undefined;
  }
}
