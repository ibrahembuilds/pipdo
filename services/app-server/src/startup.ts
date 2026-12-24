import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Windows starts everything listed here when you sign in. It is your own list; no admin rights are involved. */
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
/** Where Windows notes what you switched off under Settings → Apps → Startup. */
const APPROVED_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';
const NAME = 'Pipdo';

const reg = (args: string[]): Promise<{ ok: boolean; out: string }> =>
  new Promise((resolve) => {
    execFile(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe'), args, { windowsHide: true, timeout: 10_000 }, (e, out) => resolve({ ok: !e, out: String(out) }));
  });

/** Opens Pipdo, minimized, when you sign in to Windows. Off until you switch it on. */
export class Startup {
  private exe: () => string;
  private key: string;
  private approved: string;
  constructor(exe: () => string, key = RUN_KEY, approved = APPROVED_KEY) {
    this.exe = exe;
    this.key = key;
    this.approved = approved;
  }

  private async listed(): Promise<boolean> {
    const r = await reg(['query', this.key, '/v', NAME]);
    return r.ok && /REG_SZ\s+\S/.test(r.out);
  }

  /** You switched it off in Windows itself: an odd first byte. */
  private async switchedOff(): Promise<boolean> {
    const r = await reg(['query', this.approved, '/v', NAME]);
    const first = /REG_BINARY\s+([0-9a-f]{2})/i.exec(r.out)?.[1];
    return r.ok && !!first && parseInt(first, 16) % 2 === 1;
  }

  async on(): Promise<boolean> {
    return (await this.listed()) && !(await this.switchedOff());
  }

  async set(on: boolean): Promise<boolean> {
    if (on) {
      if (!existsSync(this.exe())) throw new Error('This works in the installed Pipdo. Get it from pipdo.site.');
      const r = await reg(['add', this.key, '/v', NAME, '/t', 'REG_SZ', '/d', `"${this.exe()}" --quiet`, '/f']);
      if (!r.ok) throw new Error('Windows did not accept the change. Try again, or add Pipdo under Settings → Apps → Startup.');
      // Windows keeps your choice there, and Pipdo does not overrule it.
      if (await this.switchedOff()) throw new Error('Pipdo is switched off in Windows. Switch it on under Settings → Apps → Startup.');
    } else if (await this.listed()) {
      const r = await reg(['delete', this.key, '/v', NAME, '/f']);
      if (!r.ok) throw new Error('Windows did not accept the change. Turn Pipdo off under Settings → Apps → Startup.');
    }
    return this.on();
  }
}
