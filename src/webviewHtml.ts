import * as vscode from 'vscode';

export function getWebviewHtml(webview: vscode.Webview, _extensionUri: vscode.Uri): string {
  const nonce = getNonce();
  const csp = [
    `default-src 'none'`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${nonce}'`,
    `img-src ${webview.cspSource} data:`,
    `media-src blob: mediastream: data:`,
    `connect-src https://api.groq.com`,
  ].join('; ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>VoxTerm</title>
<style>
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); padding: 16px; }
  h3 { margin: 0 0 8px; font-weight: 500; }
  .row { display: flex; align-items: center; gap: 10px; margin: 8px 0; }
  .dot { width: 12px; height: 12px; border-radius: 50%; background: #555; transition: background .15s; }
  .dot.live { background: #e53935; box-shadow: 0 0 10px #e53935; animation: pulse 1s infinite; }
  .dot.work { background: #fbc02d; }
  @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: .45; } }
  .pill { display: inline-block; padding: 2px 8px; border-radius: 10px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); font-size: 11px; }
  pre { white-space: pre-wrap; word-break: break-word; background: var(--vscode-textBlockQuote-background); padding: 8px 10px; border-radius: 6px; min-height: 48px; margin: 8px 0; }
  .muted { opacity: .7; font-size: 12px; }
  .err { color: var(--vscode-errorForeground); font-size: 12px; white-space: pre-wrap; }
  button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 6px 12px; border-radius: 4px; cursor: pointer; }
  button:hover { background: var(--vscode-button-hoverBackground); }
</style>
</head>
<body>
  <h3>VoxTerm</h3>
  <div class="row">
    <div id="dot" class="dot"></div>
    <div id="state">idle</div>
    <span class="pill" id="prov">web</span>
  </div>
  <pre id="live">Press ⌘⇧; (or the status-bar mic) to dictate.</pre>
  <div class="muted">This panel keeps mic permissions warm. You can hide or move it — dictation still works.</div>
  <div id="err" class="err"></div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();

    const dot = document.getElementById('dot');
    const stateEl = document.getElementById('state');
    const provEl = document.getElementById('prov');
    const liveEl = document.getElementById('live');
    const errEl = document.getElementById('err');

    let recognition = null;
    let mediaRecorder = null;
    let mediaStream = null;
    let chunks = [];
    let provider = 'web';
    let streamInterim = true;
    let groqModel = 'whisper-large-v3-turbo';
    let finalsInThisSession = [];

    function setState(s) {
      stateEl.textContent = s;
      dot.className = 'dot' + (s === 'listening' ? ' live' : s === 'transcribing' ? ' work' : '');
    }
    function logErr(msg) {
      errEl.textContent = msg || '';
      vscode.postMessage({ type: 'log', message: msg });
    }

    function startWeb(language) {
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) {
        vscode.postMessage({ type: 'error', message: 'Web Speech API not available in this VS Code build. Switch provider to "groq".' });
        return;
      }
      recognition = new SR();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = language || 'en-US';
      let committedIndex = 0;

      recognition.onresult = (event) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          const text = res[0].transcript;
          if (res.isFinal) {
            const clean = text.trim();
            if (clean) {
              finalsInThisSession.push(clean);
              vscode.postMessage({ type: 'final', text: clean });
            }
            committedIndex = i + 1;
          } else {
            interim += text;
          }
        }
        const previewParts = finalsInThisSession.slice(-3).concat(interim ? ['…' + interim] : []);
        liveEl.textContent = previewParts.join(' ') || '(listening)';
        if (streamInterim && interim.trim()) {
          vscode.postMessage({ type: 'interim', text: interim.trim() });
        }
      };
      recognition.onerror = (e) => {
        if (e.error === 'no-speech' || e.error === 'aborted') { return; }
        vscode.postMessage({ type: 'error', message: 'speech recognition: ' + e.error });
      };
      recognition.onend = () => {
        if (stateEl.textContent === 'listening') {
          try { recognition.start(); } catch (_) { /* ignore */ }
        }
      };
      try { recognition.start(); } catch (e) { logErr(String(e)); }
      setState('listening');
      provEl.textContent = 'web';
    }

    async function startGroq() {
      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (e) {
        vscode.postMessage({ type: 'error', message: 'microphone denied: ' + e.message });
        return;
      }
      const preferred = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
      let mime = '';
      for (const m of preferred) {
        if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) { mime = m; break; }
      }
      try {
        mediaRecorder = new MediaRecorder(mediaStream, mime ? { mimeType: mime } : undefined);
      } catch (e) {
        vscode.postMessage({ type: 'error', message: 'MediaRecorder init: ' + e.message });
        return;
      }
      chunks = [];
      mediaRecorder.ondataavailable = (e) => { if (e.data && e.data.size) { chunks.push(e.data); } };
      mediaRecorder.onstop = async () => {
        const blob = new Blob(chunks, { type: mediaRecorder.mimeType || 'audio/webm' });
        chunks = [];
        if (mediaStream) { mediaStream.getTracks().forEach(t => t.stop()); mediaStream = null; }
        if (blob.size < 400) {
          setState('idle');
          return;
        }
        vscode.postMessage({ type: 'transcribing' });
        setState('transcribing');
        const buf = await blob.arrayBuffer();
        const base64 = bufferToBase64(buf);
        vscode.postMessage({ type: 'audio', base64, mime: blob.type, model: groqModel });
        setState('idle');
      };
      mediaRecorder.start();
      setState('listening');
      provEl.textContent = 'groq';
      liveEl.textContent = '(recording — press ⌘⇧; again to stop & transcribe)';
    }

    function stopAll() {
      if (recognition) {
        try { recognition.onend = null; recognition.stop(); } catch (_) {}
        recognition = null;
      }
      if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        try { mediaRecorder.stop(); } catch (_) {}
      } else {
        setState('idle');
      }
    }

    function bufferToBase64(buf) {
      const bytes = new Uint8Array(buf);
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      return btoa(binary);
    }

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (!msg) { return; }
      if (msg.type === 'start') {
        provider = msg.provider || 'web';
        streamInterim = !!msg.streamInterim;
        groqModel = msg.groqModel || 'whisper-large-v3-turbo';
        finalsInThisSession = [];
        errEl.textContent = '';
        if (provider === 'groq') { startGroq(); }
        else { startWeb(msg.language); }
      } else if (msg.type === 'stop') {
        stopAll();
      }
    });

    vscode.postMessage({ type: 'log', message: 'voxterm webview ready' });
  </script>
</body>
</html>`;
}

function getNonce() {
  let text = '';
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) { text += chars.charAt(Math.floor(Math.random() * chars.length)); }
  return text;
}
