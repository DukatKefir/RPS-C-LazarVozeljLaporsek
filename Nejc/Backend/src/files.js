import path from 'node:path';
import { lstat, realpath, mkdir, open, opendir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { launchDesktop, blockedApp } from './desktop.js';

export const actionTypes = ['create_file', 'create_directory', 'create_directories', 'read_file', 'list_directory', 'open_directory', 'open_app', 'find', 'organize', 'delete', 'edit_file', 'weather', 'wiki'];
// Answered from fixed web sources by the service, never by the file worker.
export const onlineActionTypes = ['weather', 'wiki'];

const categories = {
  Slike: ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'heic', 'svg', 'ico', 'tif', 'tiff'],
  Dokumenti: ['pdf', 'doc', 'docx', 'odt', 'rtf', 'txt', 'md', 'xls', 'xlsx', 'ods', 'csv', 'ppt', 'pptx', 'odp'],
  Video: ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'webm'],
  Glasba: ['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac'],
  Arhivi: ['zip', 'rar', '7z', 'tar', 'gz'],
  Programi: ['exe', 'msi']
};
// Shortcuts stay where they are; unfinished downloads and temp files are still in use.
const neverMove = ['lnk', 'url', 'crdownload', 'part', 'partial', 'download', 'tmp'];

export function categoryOf(name) {
  const extension = path.extname(name).slice(1).toLowerCase();
  if (name.startsWith('.') || name.toLowerCase() === 'desktop.ini' || neverMove.includes(extension)) return null;
  return Object.keys(categories).find(category => categories[category].includes(extension)) ?? 'Ostalo';
}

export class BuddyError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// Segment-aware: C:\Windows blocks C:\Windows\System32 but not C:\WindowsApps.
// Two extra entry forms: "<dir>\.*" locks names starting with "." directly in <dir>,
// "*\<name>" locks any folder or file called <name> anywhere.
export function isInside(target, directories) {
  const value = target.toLowerCase();
  const parts = value.split(/[\\/]+/u);
  return directories.some(entry => {
    const lower = entry.toLowerCase();
    if (lower.startsWith('*\\')) return parts.includes(lower.slice(2));
    const dotted = lower.endsWith('\\.*');
    const base = (dotted ? lower.slice(0, -3) : lower).replace(/[\\/]+$/u, '');
    const inside = value === base || value.startsWith(base + '\\') || value.startsWith(base + '/');
    return dotted ? inside && value[base.length + 1] === '.' : inside;
  });
}

export function validateAction(action) {
  if (!action || typeof action !== 'object' || Array.isArray(action)) throw new BuddyError('Opravilo mora biti objekt.');
  if (!actionTypes.includes(action.type)) throw new BuddyError('Nepodprto opravilo.');
  if (action.type === 'open_app') {
    // A program name from the Start menu, never a path or command line.
    if (Object.keys(action).some(key => !['type', 'app'].includes(key)) || typeof action.app !== 'string' || !action.app.trim() || action.app.length > 80 || /[\\/:*?"<>|\x00-\x1f]/u.test(action.app)) {
      throw new BuddyError('Navedi ime nameščenega programa, npr. Word ali Discord (brez poti).');
    }
    if (blockedApp.test(action.app)) throw new BuddyError('Lupin, sistemskih orodij in odstranjevalnikov ne zaganjam.');
    return { type: action.type, app: action.app.trim() };
  }
  if (onlineActionTypes.includes(action.type)) {
    const field = action.type === 'weather' ? 'place' : 'topic';
    const value = action[field];
    if (Object.keys(action).some(key => !['type', field].includes(key)) || typeof value !== 'string' || !value.trim() || value.length > 100 || /[\x00-\x1f]/u.test(value)) {
      throw new BuddyError(action.type === 'weather' ? 'Navedi kraj (do 100 znakov).' : 'Navedi temo (do 100 znakov).');
    }
    return { type: action.type, [field]: value.trim() };
  }
  const allowed = { create_file: ['type', 'path', 'content', 'folder'], find: ['type', 'path', 'folder', 'name'], organize: ['type', 'path', 'folder', 'confirm'], delete: ['type', 'path', 'folder', 'confirm'], edit_file: ['type', 'path', 'folder', 'append', 'remove', 'confirm'], create_directories: ['type', 'path', 'folder', 'paths'] }[action.type] ?? ['type', 'path', 'folder'];
  if (Object.keys(action).some(key => !allowed.includes(key))) throw new BuddyError('Neznano polje opravila.');
  const value = action.path;
  if (typeof value !== 'string' || !value || value.length > 220 || /[\\:\x00-\x1f<>"|?*]/u.test(value) || path.posix.isAbsolute(value)) {
    throw new BuddyError('Uporabi relativno pot z lomljenimi crticami, npr. zapiski/ideja.txt.');
  }
  if (action.type === 'find' && (typeof action.name !== 'string' || !action.name.trim() || action.name.length > 100 || /[\\/:\x00-\x1f<>"|?*]/u.test(action.name))) {
    throw new BuddyError('Za iskanje navedi ime ali del imena brez poti (do 100 znakov).');
  }
  const parts = value.split('/');
  const rootPath = value === '.' && ['list_directory', 'open_directory', 'find', 'organize', 'create_directories'].includes(action.type);
  if (!rootPath && parts.some(part => !part || part === '.' || part === '..' || /[. ]$/u.test(part) || /^(con|prn|aux|nul|conin\$|conout\$|clock\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu.test(part))) {
    throw new BuddyError('Pot vsebuje nedovoljeno ime ali prehod v nadrejeno mapo.');
  }
  // A new script next to the user's files could run whatever an injected text wrote into it; refuse before any folder is made.
  if (action.type === 'create_file' && scriptFile.test(value)) throw new BuddyError('Skript in programov (.bat, .ps1, .vbs, .exe …) ne ustvarjam.', 403);
  if (action.type === 'create_file' && (typeof action.content !== 'string' || Buffer.byteLength(action.content) > 32768)) {
    throw new BuddyError('Vsebina mora biti besedilo do 32 KiB.');
  }
  if (action.folder !== undefined && (typeof action.folder !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/u.test(action.folder))) throw new BuddyError('Neveljavno ime dovoljene mape.');
  if (['organize', 'delete', 'edit_file'].includes(action.type) && action.confirm !== undefined && typeof action.confirm !== 'boolean') throw new BuddyError('confirm mora biti true ali false.');
  if (action.type === 'edit_file') {
    const texts = ['append', 'remove'].filter(key => action[key] !== undefined);
    if (!texts.length || texts.some(key => typeof action[key] !== 'string' || !action[key] || action[key].length > 8000 || action[key].includes('\0'))) {
      throw new BuddyError('Za urejanje navedi besedilo za dodajanje (append) ali odstranitev (remove), do 8000 znakov.');
    }
  }
  if (action.type === 'create_directories') {
    if (!Array.isArray(action.paths) || !action.paths.length || action.paths.length > 30) throw new BuddyError('Navedi od 1 do 30 map.');
    // Validate every full path up front, so one bad name creates nothing.
    for (const sub of action.paths) validateAction({ type: 'create_directory', path: typeof sub === 'string' && value !== '.' ? `${value}/${sub}` : sub });
  }
  return {
    type: action.type, path: value, ...(action.folder === undefined ? {} : { folder: action.folder }),
    ...(action.type === 'create_file' ? { content: action.content } : {}), ...(action.type === 'find' ? { name: action.name.trim() } : {}),
    ...(['organize', 'delete', 'edit_file'].includes(action.type) && action.confirm === true ? { confirm: true } : {}),
    ...(action.type === 'edit_file' ? { ...(action.append !== undefined ? { append: action.append } : {}), ...(action.remove !== undefined ? { remove: action.remove } : {}) } : {}), ...(action.type === 'create_directories' ? { paths: [...action.paths] } : {})
  };
}

// Root is selected by the local user, never by the model or HTTP client.
export async function prepareRoot(root) {
  await mkdir(root, { recursive: true });
  return realpath(root);
}

// Sends a file or an empty folder to the Recycle Bin, so a deletion can be undone.
export function recycleToBin(target) {
  const powershell = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = "Add-Type -AssemblyName Microsoft.VisualBasic; $p=$env:BUDDY_RECYCLE; if (Test-Path -LiteralPath $p -PathType Container) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p,'OnlyErrorDialogs','SendToRecycleBin') } else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p,'OnlyErrorDialogs','SendToRecycleBin') }";
  return new Promise((resolve, reject) => {
    // The path travels in an environment variable, never inside the command text.
    execFile(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, BUDDY_RECYCLE: target }, windowsHide: true, timeout: 8000 },
      error => error ? reject(new BuddyError('Premik v Koš ni uspel.', 500)) : resolve());
  });
}

// Scripts and programs are never edited: a changed script runs whatever was written into it.
const scriptFile = /\.(bat|cmd|ps1|psm1|psd1|vbs|vbe|js|jse|wsf|wsh|hta|reg|lnk|url|exe|dll|msi|scr|com|cpl|inf)$/iu;

// Reads a regular UTF-8 text file of at most 32 KiB.
async function readText(target) {
  const stat = await lstat(target);
  if (stat.isSymbolicLink() || !stat.isFile() || (await realpath(target)).toLowerCase() !== target.toLowerCase()) throw new BuddyError('Preberem lahko samo navadno besedilno datoteko.');
  const file = await open(target, 'r');
  try {
    if ((await file.stat()).size > 32768) throw new BuddyError('Datoteka je prevelika za branje (najvec 32 KiB).');
    const buffer = Buffer.alloc(32769);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead > 32768) throw new BuddyError('Datoteka je prevelika za branje (najvec 32 KiB).');
    let content;
    try { content = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead)); }
    catch { throw new BuddyError('Datoteka ni besedilo UTF-8.'); }
    if (content.includes('\0')) throw new BuddyError('Binarnih datotek ne berem.');
    return content;
  } finally { await file.close(); }
}

export async function executeFileAction(root, rawAction, { launch = launchDesktop, blocked = [], recycle = recycleToBin, backupDir = null } = {}) {
  const action = validateAction(rawAction);
  if (action.type === 'open_app') {
    const name = await launch(action);
    return { type: action.type, app: typeof name === 'string' ? name : action.app, status: 'launched' };
  }
  const guard = target => {
    if (isInside(target, blocked)) throw new BuddyError('Ta mapa je zaklenjena: sistemskih in zasebnih map (Windows, Program Files, ProgramData, AppData) Buddy ne odpira in ne spreminja.', 403);
  };
  const canonicalRoot = await realpath(root);
  if (path.resolve(root).toLowerCase() !== canonicalRoot.toLowerCase()) throw new BuddyError('Delovna mapa se je spremenila.', 409);
  guard(canonicalRoot);
  const parts = action.path === '.' ? [] : action.path.split('/');
  // Whole target first: a locked name deeper in the path must not leave new parent folders behind.
  guard(path.join(canonicalRoot, ...parts));
  if (action.type === 'create_directories') {
    for (const sub of action.paths) guard(path.join(canonicalRoot, ...parts, ...sub.split('/')));
    const created = [];
    const createdNow = [];
    for (const sub of action.paths) {
      const made = await executeFileAction(root, { type: 'create_directory', path: [...parts, sub].join('/') }, { launch, blocked });
      created.push(made.location);
      createdNow.push(...made.createdNow);
    }
    return { type: action.type, path: action.path, ...(action.folder === undefined ? {} : { folder: action.folder }), location: path.join(canonicalRoot, ...parts), created, createdNow, status: 'completed' };
  }
  if (action.type === 'delete' && !parts.length) throw new BuddyError('Navedi datoteko ali mapo za brisanje.');
  const isFile = ['create_file', 'read_file', 'delete', 'edit_file'].includes(action.type);
  // Only folders this call really made count as created by Buddy, never ones that already existed.
  const createdNow = [];
  const directories = isFile ? parts.slice(0, -1) : parts;
  let current = canonicalRoot;
  for (const part of directories) {
    current = path.join(current, part);
    // Check before mkdir, so a blocked parent never gets new subfolders.
    guard(current);
    if (['create_file', 'create_directory'].includes(action.type)) {
      try { await mkdir(current); createdNow.push(current); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    const stat = await lstat(current);
    if (stat.isSymbolicLink() || !stat.isDirectory() || (await realpath(current)).toLowerCase() !== current.toLowerCase()) {
      throw new BuddyError('Simbolicne povezave in preusmeritve map niso dovoljene.');
    }
  }
  const target = isFile ? path.join(current, parts.at(-1)) : current;
  guard(target);
  const result = { type: action.type, path: action.path, ...(action.folder === undefined ? {} : { folder: action.folder }), location: target, status: 'completed' };
  if (action.type === 'create_directory') return { ...result, createdNow };
  if (action.type === 'delete') {
    const stat = await lstat(target);
    if (stat.isSymbolicLink() || (await realpath(target)).toLowerCase() !== target.toLowerCase()) throw new BuddyError('Povezav in preusmeritev ne brišem.');
    if (stat.isDirectory() && (await readdir(target)).length) throw new BuddyError('Mapa ni prazna. Najprej izbriši datoteke v njej.', 409);
    await recycle(target);
    return { ...result, status: 'recycled' };
  }
  if (action.type === 'find') {
    const needle = action.name.toLowerCase();
    const matches = [];
    const queue = [current];
    const deadline = Date.now() + 5000;
    let visited = 0;
    let truncated = false;
    // shortcut: breadth-first scan with fixed budgets (5000 folders, 5 s, 20 hits); an index would be needed for whole-disk instant search.
    while (queue.length && !truncated) {
      if (visited >= 5000 || Date.now() > deadline) { truncated = true; break; }
      const directory = queue.shift();
      visited++;
      let handle;
      try { handle = await opendir(directory); } catch { continue; }
      for await (const entry of handle) {
        const full = path.join(directory, entry.name);
        if (entry.isSymbolicLink() || isInside(full, blocked)) continue;
        if (entry.name.toLowerCase().includes(needle)) {
          matches.push({ name: entry.name, type: entry.isDirectory() ? 'directory' : 'file', location: full });
          if (matches.length === 20) { truncated = true; break; }
        }
        if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules' && queue.length < 20000) queue.push(full);
      }
    }
    return { ...result, matches, truncated };
  }
  if (action.type === 'organize') {
    const home = process.env.USERPROFILE;
    if (path.dirname(current) === current || (home && current.toLowerCase() === path.resolve(home).toLowerCase())) {
      throw new BuddyError('Korena diska in domače mape ne pospravljam. Izberi podmapo, npr. Prenosi.');
    }
    const moves = [];
    for await (const entry of await opendir(current)) {
      if (moves.length === 500) break;
      const category = entry.isFile() ? categoryOf(entry.name) : null;
      if (category) moves.push({ name: entry.name, category });
    }
    // Without confirm only the plan is returned; nothing on disk changes.
    if (!action.confirm) return { ...result, status: 'planned', moves };
    const done = [];
    let skipped = 0;
    for (const move of moves) {
      const directory = path.join(current, move.category);
      const destination = path.join(directory, move.name);
      guard(destination);
      try {
        try { await mkdir(directory); } catch (error) { if (error.code !== 'EEXIST') throw error; }
        if (!(await lstat(directory)).isDirectory()) { skipped++; continue; }
        // shortcut: check-then-rename can race with another program creating the same name; acceptable for a desktop helper.
        const exists = await lstat(destination).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
        if (exists) { skipped++; continue; }
        await rename(path.join(current, move.name), destination);
        done.push(move);
      } catch { skipped++; }
    }
    return { ...result, moves: done, skipped };
  }
  if (action.type === 'open_directory') {
    await launch(action, current);
    return { ...result, status: 'launched' };
  }
  if (action.type === 'list_directory') {
    const entries = [];
    let truncated = false;
    const dir = await opendir(current);
    for await (const entry of dir) {
      if (entries.length === 200) { truncated = true; break; }
      entries.push({ name: entry.name, type: entry.isSymbolicLink() ? 'link' : entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other' });
    }
    return { ...result, entries, truncated };
  }
  if (action.type === 'read_file') return { ...result, content: await readText(target) };
  if (action.type === 'edit_file') {
    if (scriptFile.test(target)) throw new BuddyError('Skript in programov ne urejam.', 403);
    const before = await readText(target);
    let after = before;
    if (action.remove !== undefined) {
      // The text names a line: remove the one whole line that contains it (with its line break).
      const lines = after.split(/(?<=\n)/u);
      const hits = lines.filter(line => line.includes(action.remove));
      if (hits.length > 1 && !action.remove.includes('\n')) throw new BuddyError(`Besedilo »${action.remove.slice(0, 80)}« je v več vrsticah (${hits.length}). Povej natančneje, katero naj odstranim.`, 409);
      if (hits.length === 1) after = lines.filter(line => line !== hits[0]).join('');
      else if (after.includes(action.remove)) after = after.replace(action.remove, '');
      else throw new BuddyError(`Besedila »${action.remove.slice(0, 80)}« ni v datoteki.`, 404);
    }
    if (action.append !== undefined) {
      const newline = after.includes('\r\n') ? '\r\n' : '\n';
      after += (after && !after.endsWith('\n') ? newline : '') + action.append + newline;
    }
    if (Buffer.byteLength(after) > 32768) throw new BuddyError('Datoteka bi bila prevelika (najvec 32 KiB).');
    let backup = null;
    if (backupDir) {
      await mkdir(backupDir, { recursive: true });
      backup = path.join(backupDir, `${new Date().toISOString().replace(/[:.]/gu, '-')}-${path.basename(target)}`);
      await writeFile(backup, before, 'utf8');
      // Backups hold copies of user files: keep only the newest 50.
      const old = (await readdir(backupDir)).sort().slice(0, -50);
      for (const name of old) await rm(path.join(backupDir, name), { force: true });
    }
    await writeFile(target, after, 'utf8');
    return { ...result, backup };
  }
  if (action.type === 'create_file') {
    const target = path.join(canonicalRoot, ...parts);
    let file;
    try {
      file = await open(target, 'wx');
      await file.writeFile(action.content, 'utf8');
    } catch (error) {
      if (error.code === 'EEXIST') throw new BuddyError('Datoteka ze obstaja. Prepisovanje ni dovoljeno.', 409);
      throw error;
    } finally { await file?.close(); }
    return { ...result, createdNow: [...createdNow, target] };
  }
  return result;
}
