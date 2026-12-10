import path from 'node:path';
import { lstat, realpath, mkdir, open, opendir, rename } from 'node:fs/promises';
import { launchDesktop } from './desktop.js';

export const actionTypes = ['create_file', 'create_directory', 'create_directories', 'read_file', 'list_directory', 'open_directory', 'open_app', 'find', 'organize', 'weather', 'wiki'];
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
    if (Object.keys(action).some(key => !['type', 'app'].includes(key)) || !['notepad', 'calculator'].includes(action.app)) throw new BuddyError('Dovoljeni aplikaciji sta notepad in calculator.');
    return { type: action.type, app: action.app };
  }
  if (onlineActionTypes.includes(action.type)) {
    const field = action.type === 'weather' ? 'place' : 'topic';
    const value = action[field];
    if (Object.keys(action).some(key => !['type', field].includes(key)) || typeof value !== 'string' || !value.trim() || value.length > 100 || /[\x00-\x1f]/u.test(value)) {
      throw new BuddyError(action.type === 'weather' ? 'Navedi kraj (do 100 znakov).' : 'Navedi temo (do 100 znakov).');
    }
    return { type: action.type, [field]: value.trim() };
  }
  const allowed = { create_file: ['type', 'path', 'content', 'folder'], find: ['type', 'path', 'folder', 'name'], organize: ['type', 'path', 'folder', 'confirm'], create_directories: ['type', 'path', 'folder', 'paths'] }[action.type] ?? ['type', 'path', 'folder'];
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
  if (action.type === 'create_file' && (typeof action.content !== 'string' || Buffer.byteLength(action.content) > 32768)) {
    throw new BuddyError('Vsebina mora biti besedilo do 32 KiB.');
  }
  if (action.folder !== undefined && (typeof action.folder !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/u.test(action.folder))) throw new BuddyError('Neveljavno ime dovoljene mape.');
  if (action.type === 'organize' && action.confirm !== undefined && typeof action.confirm !== 'boolean') throw new BuddyError('confirm mora biti true ali false.');
  if (action.type === 'create_directories') {
    if (!Array.isArray(action.paths) || !action.paths.length || action.paths.length > 30) throw new BuddyError('Navedi od 1 do 30 map.');
    // Validate every full path up front, so one bad name creates nothing.
    for (const sub of action.paths) validateAction({ type: 'create_directory', path: typeof sub === 'string' && value !== '.' ? `${value}/${sub}` : sub });
  }
  return {
    type: action.type, path: value, ...(action.folder === undefined ? {} : { folder: action.folder }),
    ...(action.type === 'create_file' ? { content: action.content } : {}), ...(action.type === 'find' ? { name: action.name.trim() } : {}),
    ...(action.type === 'organize' && action.confirm === true ? { confirm: true } : {}), ...(action.type === 'create_directories' ? { paths: [...action.paths] } : {})
  };
}

// Root is selected by the local user, never by the model or HTTP client.
export async function prepareRoot(root) {
  await mkdir(root, { recursive: true });
  return realpath(root);
}

export async function executeFileAction(root, rawAction, { launch = launchDesktop, blocked = [] } = {}) {
  const action = validateAction(rawAction);
  if (action.type === 'open_app') {
    await launch(action);
    return { type: action.type, app: action.app, status: 'launched' };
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
    for (const sub of action.paths) created.push((await executeFileAction(root, { type: 'create_directory', path: [...parts, sub].join('/') }, { launch, blocked })).location);
    return { type: action.type, path: action.path, ...(action.folder === undefined ? {} : { folder: action.folder }), location: path.join(canonicalRoot, ...parts), created, status: 'completed' };
  }
  const isFile = ['create_file', 'read_file'].includes(action.type);
  const directories = isFile ? parts.slice(0, -1) : parts;
  let current = canonicalRoot;
  for (const part of directories) {
    current = path.join(current, part);
    // Check before mkdir, so a blocked parent never gets new subfolders.
    guard(current);
    if (['create_file', 'create_directory'].includes(action.type)) {
      try { await mkdir(current); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    const stat = await lstat(current);
    if (stat.isSymbolicLink() || !stat.isDirectory() || (await realpath(current)).toLowerCase() !== current.toLowerCase()) {
      throw new BuddyError('Simbolicne povezave in preusmeritve map niso dovoljene.');
    }
  }
  const target = isFile ? path.join(current, parts.at(-1)) : current;
  guard(target);
  const result = { type: action.type, path: action.path, ...(action.folder === undefined ? {} : { folder: action.folder }), location: target, status: 'completed' };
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
  if (action.type === 'read_file') {
    const target = path.join(canonicalRoot, ...parts);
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
      return { ...result, content };
    } finally { await file.close(); }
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
  }
  return result;
}
