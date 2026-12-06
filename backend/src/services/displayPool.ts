import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import net from 'net';
import { EventEmitter } from 'events';
import { MAX_CONCURRENT_BROWSERS, DISPLAY_BASE, VNC_PORT_BASE, DISPLAY_RESOLUTION, VNC_HOST } from './automationConfig';
import { accountDataDir, accountsRootDir } from './dataPaths';

export interface DisplaySlot {
  accountId: string;
  slotIndex: number; // 0..MAX_CONCURRENT_BROWSERS-1
  display: string; // e.g. ':102'
  vncPort: number; // e.g. 5903
  vncHost: string; // reachable hostname for the proxy (docker-compose service name, or 'localhost')
  xvfbPid: number;
  x11vncPid: number;
  createdAt: string;
}

export const displayPoolEvents = new EventEmitter(); // emits 'crash', { accountId, reason }

// Worker-process-local bookkeeping only — NEVER read cross-process. The cross-process-safe
// read path for any other process (e.g. the Express server's VNC proxy) is readVncSidecar().
const accountToSlot = new Map<string, DisplaySlot>();

// Slot indexes currently mid-acquisition (Xvfb/x11vnc spawned but not yet confirmed up and
// durably recorded in accountToSlot/the sidecar file). scanLiveSlots() alone can't prevent two
// concurrent acquireDisplay() calls for two DIFFERENT accounts from picking the SAME slotIndex:
// it only reflects sidecar files already written to disk, and this account's sidecar isn't
// written until Xvfb/x11vnc are both confirmed up, several seconds into acquireDisplay(). Without
// this, e.g. the campaign runner's tick launching a browser for account A and the queue worker's
// job loop launching one for account B around the same moment (interleaved via the event loop,
// each under its own per-account lock so neither blocks the other) could both see the slot as
// free and spawn a second Xvfb on the same :display / x11vnc on the same port.
const pendingSlots = new Set<number>();

function accountDir(accountId: string): string {
  return accountDataDir(accountId);
}
function sidecarPath(accountId: string): string {
  return path.join(accountDir(accountId), 'vnc_info.json');
}

/** Pure disk read, no liveness assumptions — safe to call from ANY process/container,
 *  exactly like automation.ts's existing browser_ws.txt read in resolveExistingBrowser. */
export function readVncSidecar(accountId: string): DisplaySlot | null {
  try {
    const p = sidecarPath(accountId);
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

// PID-liveness is ONLY meaningful within the same PID namespace/container that spawned the
// process — i.e. only ever call this from the worker (the same process that calls
// acquireDisplay). Never call from the Express server's process/container.
function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Worker-local self-healing sweep: reconciles disk state against real, currently-alive
 *  child PIDs (mirrors resolveExistingBrowser's "stale wsEndpoint -> delete it" pattern),
 *  returns the set of slotIndexes genuinely still in use. */
function scanLiveSlots(): Set<number> {
  const taken = new Set<number>();
  const accountsRoot = accountsRootDir();
  if (!fs.existsSync(accountsRoot)) return taken;
  for (const accountId of fs.readdirSync(accountsRoot)) {
    const slot = readVncSidecar(accountId);
    if (!slot) continue;
    if (isPidAlive(slot.xvfbPid) && isPidAlive(slot.x11vncPid)) {
      taken.add(slot.slotIndex);
    } else {
      try {
        fs.unlinkSync(sidecarPath(accountId));
      } catch {}
    }
  }
  return taken;
}

/** Boot-time sweep for the worker process: after a container restart, every previously
 *  spawned Xvfb/x11vnc is gone, but their sidecar files survive on the shared volume — and
 *  the backend container reads any surviving sidecar as "session RUNNING", presenting users
 *  a phantom ACTIVE browser with a dead live view. Same PID-namespace caveat as
 *  scanLiveSlots: only ever call this from the worker. */
export function cleanStaleSidecars(): void {
  const live = scanLiveSlots(); // deletes dead-PID sidecars as a side effect
  console.log(`[DisplayPool] Boot sweep: ${live.size} live display slot(s) adopted, stale sidecars removed.`);
}

function waitForFile(filePath: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (fs.existsSync(filePath)) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error(`Timed out waiting for ${filePath}`));
      setTimeout(tick, 100);
    };
    tick();
  });
}

function waitForPort(host: string, port: number, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tryConnect = () => {
      const sock = net.connect({ host, port }, () => {
        sock.end();
        resolve();
      });
      sock.on('error', () => {
        sock.destroy();
        if (Date.now() - start > timeoutMs) return reject(new Error(`Timed out waiting for ${host}:${port}`));
        setTimeout(tryConnect, 150);
      });
    };
    tryConnect();
  });
}

export async function acquireDisplay(accountId: string): Promise<DisplaySlot> {
  const inMemory = accountToSlot.get(accountId);
  if (inMemory) return inMemory;

  // Reconnect case: this worker process restarted but Xvfb/x11vnc (detached children)
  // survived — adopt rather than double-allocate.
  const existingOnDisk = readVncSidecar(accountId);
  if (existingOnDisk && isPidAlive(existingOnDisk.xvfbPid) && isPidAlive(existingOnDisk.x11vncPid)) {
    accountToSlot.set(accountId, existingOnDisk);
    return existingOnDisk;
  }

  const taken = scanLiveSlots();
  let slotIndex = -1;
  for (let i = 0; i < MAX_CONCURRENT_BROWSERS; i++) {
    if (!taken.has(i) && !pendingSlots.has(i)) {
      slotIndex = i;
      break;
    }
  }
  if (slotIndex === -1) {
    throw new Error(
      `No free virtual display slots available (${MAX_CONCURRENT_BROWSERS} in use). This should be unreachable — browserMap's own cap is checked first in launchBrowser.`
    );
  }

  // Reserve synchronously (no `await` since the line above) so a concurrent acquireDisplay()
  // call for a different account can't also pick this slotIndex before it's durably recorded
  // below — see the comment on pendingSlots' declaration.
  pendingSlots.add(slotIndex);

  try {
    const display = `:${DISPLAY_BASE + slotIndex}`;
    const vncPort = VNC_PORT_BASE + slotIndex;

    // stdio was fully 'ignore'd on both processes below, and the exit handler further down
    // discarded the exit code/signal Node hands it — so a real crash produced nothing but
    // "exited unexpectedly", no way to tell SIGSEGV from SIGKILL from a clean non-zero exit,
    // let alone whatever Xvfb/x11vnc printed to stderr right before dying. Piping stderr and
    // capturing the last ~4KB of it (crash diagnostics only, not routine — these are chatty
    // processes and most of that output is noise) turns the next occurrence into actual
    // evidence instead of another guess.
    const xvfb = spawn('Xvfb', [display, '-screen', '0', DISPLAY_RESOLUTION, '-nolisten', 'tcp'], {
      detached: true,
      stdio: ['ignore', 'ignore', 'pipe']
    });
    xvfb.unref();
    let xvfbStderr = '';
    xvfb.stderr?.on('data', (d) => { xvfbStderr = (xvfbStderr + d.toString()).slice(-4000); });
    try {
      await waitForFile(`/tmp/.X11-unix/X${DISPLAY_BASE + slotIndex}`, 5000);
    } catch (err) {
      // Xvfb spawned but never came up in time — kill it rather than leaving it running
      // orphaned. No sidecar was written yet, so scanLiveSlots() has no way to ever discover
      // this PID again; left alone, it would sit bound to this slot's display forever, and a
      // later acquireDisplay() call (finding nothing on disk) could pick the same slotIndex
      // and spawn a second Xvfb that collides with it.
      try { process.kill(xvfb.pid!, 'SIGKILL'); } catch {}
      throw err;
    }

    const x11vnc = spawn(
      'x11vnc',
      ['-display', display, '-rfbport', String(vncPort), '-forever', '-shared', '-nopw', '-noxdamage', '-noxfixes', '-noxrecord', '-quiet'],
      { detached: true, stdio: ['ignore', 'ignore', 'pipe'] }
    );
    x11vnc.unref();
    let x11vncStderr = '';
    x11vnc.stderr?.on('data', (d) => { x11vncStderr = (x11vncStderr + d.toString()).slice(-4000); });
    try {
      await waitForPort('127.0.0.1', vncPort, 5000);
    } catch (err) {
      // Same reasoning as the Xvfb timeout above — plus Xvfb itself is now orphaned too.
      try { process.kill(xvfb.pid!, 'SIGKILL'); } catch {}
      try { process.kill(x11vnc.pid!, 'SIGKILL'); } catch {}
      throw err;
    }

    const slot: DisplaySlot = {
      accountId,
      slotIndex,
      display,
      vncPort,
      vncHost: VNC_HOST,
      xvfbPid: xvfb.pid!,
      x11vncPid: x11vnc.pid!,
      createdAt: new Date().toISOString()
    };

    fs.mkdirSync(accountDir(accountId), { recursive: true });
    fs.writeFileSync(sidecarPath(accountId), JSON.stringify(slot, null, 2), 'utf8');
    accountToSlot.set(accountId, slot);

    const onCrash = (proc: 'xvfb' | 'x11vnc', code: number | null, signal: string | null) => {
      // Only a crash of the CURRENT slot for this account matters. A deliberately released
      // slot (listeners are removed first, see releaseDisplay) or one already replaced by a
      // relaunch must not emit — that used to force-close the freshly relaunched browser.
      if (accountToSlot.get(accountId) !== slot) return;
      const stderr = proc === 'xvfb' ? xvfbStderr : x11vncStderr;
      console.error(
        `[DisplayPool] ${proc} exited unexpectedly for account ${accountId} (slot ${slotIndex}). ` +
        `code=${code} signal=${signal}${stderr ? ` stderr=${JSON.stringify(stderr)}` : ' (no stderr output captured)'}`
      );
      displayPoolEvents.emit('crash', { accountId, reason: `${proc}_exited`, code, signal, stderr, xvfbPid: slot.xvfbPid });
    };
    xvfb.on('exit', (code, signal) => onCrash('xvfb', code, signal));
    x11vnc.on('exit', (code, signal) => onCrash('x11vnc', code, signal));
    slotChildren.set(accountId, { xvfb, x11vnc });

    return slot;
  } finally {
    pendingSlots.delete(slotIndex);
  }
}

// Live child-process handles per account (same process only), so releaseDisplay can detach
// their exit listeners before a deliberate kill.
const slotChildren = new Map<string, { xvfb: import('child_process').ChildProcess; x11vnc: import('child_process').ChildProcess }>();

/** The slot currently owned by `accountId` in this process, if any. */
export function getCurrentDisplaySlot(accountId: string): DisplaySlot | undefined {
  return accountToSlot.get(accountId);
}

export async function releaseDisplay(accountId: string): Promise<void> {
  // NOTE: must only ever be called from the same process/container that ran acquireDisplay
  // (today: always the worker, since routes/automation.ts routes both LAUNCH_BROWSER and
  // CLOSE_BROWSER through the queue). PID kills below are meaningless from a different
  // container's PID namespace.
  const slot = accountToSlot.get(accountId) ?? readVncSidecar(accountId);
  // Deliberate shutdown: detach the crash handlers BEFORE killing, so this release is never
  // reported as a crash.
  const children = slotChildren.get(accountId);
  if (children) {
    children.xvfb.removeAllListeners('exit');
    children.x11vnc.removeAllListeners('exit');
    slotChildren.delete(accountId);
  }
  accountToSlot.delete(accountId);
  if (slot) {
    for (const pid of [slot.xvfbPid, slot.x11vncPid]) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {}
    }
    setTimeout(() => {
      for (const pid of [slot.xvfbPid, slot.x11vncPid]) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {}
      }
    }, 2000).unref();
  }
  try {
    fs.unlinkSync(sidecarPath(accountId));
  } catch {}
  accountToSlot.delete(accountId);
}
