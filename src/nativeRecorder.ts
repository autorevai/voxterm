import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const FFMPEG_CANDIDATES = [
  '/opt/homebrew/bin/ffmpeg',
  '/usr/local/bin/ffmpeg',
  '/usr/bin/ffmpeg',
  'ffmpeg',
];

export function findFfmpeg(): string | undefined {
  for (const c of FFMPEG_CANDIDATES) {
    try {
      if (c.includes('/')) {
        if (fs.existsSync(c) && fs.statSync(c).isFile()) { return c; }
      } else {
        return c;
      }
    } catch { /* ignore */ }
  }
  return undefined;
}

export class NativeRecorder {
  private proc: ChildProcessWithoutNullStreams | undefined;
  private outputPath: string | undefined;
  private ffmpeg: string;
  private startedAt = 0;
  private platform: NodeJS.Platform;
  private onLog: (s: string) => void;

  constructor(ffmpeg: string, onLog: (s: string) => void) {
    this.ffmpeg = ffmpeg;
    this.onLog = onLog;
    this.platform = os.platform();
  }

  isRecording() { return !!this.proc; }

  async start(): Promise<void> {
    if (this.proc) { return; }
    const ts = Date.now();
    this.outputPath = path.join(os.tmpdir(), `voxterm-${ts}.wav`);
    this.startedAt = ts;

    const args = this.buildArgs(this.outputPath);
    this.onLog(`ffmpeg ${args.join(' ')}`);
    const proc = spawn(this.ffmpeg, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc = proc;

    let stderr = '';
    proc.stderr.on('data', (chunk: Buffer) => {
      const s = chunk.toString('utf8');
      stderr += s;
      if (stderr.length > 4000) { stderr = stderr.slice(-4000); }
    });
    proc.on('exit', (code, signal) => {
      this.onLog(`ffmpeg exit code=${code} signal=${signal}`);
      if ((code && code !== 0 && code !== 255) && signal !== 'SIGTERM' && signal !== 'SIGINT') {
        this.onLog(`ffmpeg stderr tail: ${stderr.slice(-400)}`);
      }
    });
    proc.on('error', (err) => {
      this.onLog(`ffmpeg spawn error: ${err.message}`);
    });
  }

  async stopAndGetAudio(): Promise<{ path: string; bytes: Buffer } | undefined> {
    const proc = this.proc;
    const out = this.outputPath;
    if (!proc || !out) { return undefined; }
    this.proc = undefined;
    this.outputPath = undefined;
    const duration = Date.now() - this.startedAt;

    await new Promise<void>((resolve) => {
      const done = () => resolve();
      proc.once('exit', done);
      try { proc.stdin.end('q\n'); } catch { /* ignore */ }
      setTimeout(() => {
        try { proc.kill('SIGTERM'); } catch { /* ignore */ }
      }, 80);
      setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch { /* ignore */ }
        done();
      }, 2000);
    });

    if (duration < 800) {
      this.onLog(`recording too short (${duration}ms < 800ms) — discarding to avoid Whisper silence hallucinations`);
      this.safeUnlink(out);
      return undefined;
    }
    try {
      const bytes = fs.readFileSync(out);
      if (bytes.length < 6000) {
        this.onLog(`wav too small (${bytes.length}B) — probably silence or mic denied`);
        this.safeUnlink(out);
        return undefined;
      }
      this.onLog(`captured ${bytes.length}B over ${duration}ms → ${out}`);
      return { path: out, bytes };
    } catch (e) {
      this.onLog(`read wav failed: ${(e as Error).message}`);
      return undefined;
    }
  }

  cleanup(pth: string) { this.safeUnlink(pth); }

  private safeUnlink(p: string) {
    try { fs.unlinkSync(p); } catch { /* ignore */ }
  }

  private buildArgs(outPath: string): string[] {
    if (this.platform === 'darwin') {
      return [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
        '-f', 'avfoundation',
        '-i', ':0',
        '-ac', '1', '-ar', '16000', '-sample_fmt', 's16',
        outPath,
      ];
    }
    if (this.platform === 'linux') {
      return [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
        '-f', 'pulse', '-i', 'default',
        '-ac', '1', '-ar', '16000', '-sample_fmt', 's16',
        outPath,
      ];
    }
    if (this.platform === 'win32') {
      return [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
        '-f', 'dshow', '-i', 'audio=default',
        '-ac', '1', '-ar', '16000', '-sample_fmt', 's16',
        outPath,
      ];
    }
    return ['-hide_banner', '-nostdin', '-y', '-ac', '1', '-ar', '16000', outPath];
  }
}
