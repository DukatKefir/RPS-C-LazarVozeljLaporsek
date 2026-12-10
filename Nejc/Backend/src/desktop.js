import path from 'node:path';
import { spawn, execFile } from 'node:child_process';

export function desktopCommand(action, target, { platform = process.platform, systemRoot = process.env.SystemRoot || 'C:\\Windows' } = {}) {
  if (platform !== 'win32') throw Object.assign(new Error('Odpiranje map in aplikacij je podprto na Windows.'), { status: 501 });
  if (action.type === 'open_directory' && path.win32.isAbsolute(target) && !target.startsWith('\\\\')) {
    return { executable: path.win32.join(systemRoot, 'explorer.exe'), args: [target] };
  }
  const apps = { notepad: 'notepad.exe', calculator: 'calc.exe' };
  if (action.type === 'open_app' && Object.hasOwn(apps, action.app)) {
    return { executable: path.win32.join(systemRoot, 'System32', apps[action.app]), args: [] };
  }
  throw Object.assign(new Error('Nedovoljeno namizno opravilo.'), { status: 400 });
}

// Shells, admin tools and uninstallers are never started, even if installed.
export const blockedApp = /uninstall|odstran|deinstal|powershell|command prompt|\bcmd\b|terminal|registry|regedit|git bash|task scheduler/iu;

// Slovenian names for common programs (Windows lists them under English names).
const appAliases = {
  kalkulator: 'Calculator', racunalo: 'Calculator', beleznica: 'Notepad', nastavitve: 'Settings', raziskovalec: 'File Explorer',
  fotografije: 'Photos', slikar: 'Paint', koledar: 'Calendar', ura: 'Clock', kamera: 'Camera', posta: 'Outlook'
};
const plain = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

// Picks one Start menu entry for a spoken name: exact, then prefix, then contains.
export function resolveStartApp(name, apps) {
  const usable = apps.filter(app => typeof app.Name === 'string' && typeof app.AppID === 'string'
    && !blockedApp.test(app.Name) && !/^[a-z][a-z0-9+.-]*:\/\//iu.test(app.AppID) && !/["\r\n]/u.test(app.AppID));
  const wanted = plain(appAliases[plain(name)] ?? name);
  for (const test of [app => plain(app.Name) === wanted, app => plain(app.Name).startsWith(wanted), app => plain(app.Name).includes(wanted)]) {
    const found = usable.filter(test);
    if (found.length === 1) return found[0];
    if (found.length > 1) {
      throw Object.assign(new Error(`Več programov ustreza imenu »${name}«: ${found.slice(0, 6).map(app => app.Name).join(', ')}. Povej natančneje.`), { status: 409 });
    }
  }
  throw Object.assign(new Error(`Programa »${name}« ni med nameščenimi v meniju Start (ali pa je zaklenjen).`), { status: 404 });
}

function listStartApps(systemRoot = process.env.SystemRoot || 'C:\\Windows') {
  const powershell = path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => {
    execFile(powershell, ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; @(Get-StartApps | Select-Object Name, AppID) | ConvertTo-Json -Compress'],
      { encoding: 'utf8', windowsHide: true, timeout: 8000, maxBuffer: 2 * 1024 * 1024 }, (error, stdout) => {
        if (error) return reject(Object.assign(new Error('Seznama nameščenih programov ni bilo mogoče prebrati.'), { status: 500 }));
        try { resolve([].concat(JSON.parse(stdout.replace(/^\uFEFF/u, '')))); }
        catch { reject(Object.assign(new Error('Seznam nameščenih programov ni veljaven.'), { status: 500 })); }
      });
  });
}

function start(executable, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { shell: false, windowsHide: true, detached: true, stdio: 'ignore' });
    child.once('error', () => reject(Object.assign(new Error('Aplikacije ni bilo mogoce zagnati.'), { status: 500 })));
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

// Returns the launched program's name. Installed programs open like a Start menu click, without arguments.
export async function launchDesktop(action, target) {
  if (action.type === 'open_app' && !['notepad', 'calculator'].includes(action.app)) {
    if (process.platform !== 'win32') throw Object.assign(new Error('Odpiranje aplikacij je podprto na Windows.'), { status: 501 });
    const app = resolveStartApp(action.app, await listStartApps());
    await start(path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), [`shell:AppsFolder\\${app.AppID}`]);
    return app.Name;
  }
  const { executable, args } = desktopCommand(action, target);
  await start(executable, args);
  return action.app;
}
