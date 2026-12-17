import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { BuddyError, prepareRoot, validateAction, actionTypes, onlineActionTypes, isInside } from './files.js';
import { createPlanner, validatePlan } from './planner.js';
import { createOnline } from './online.js';

// Locked for every action: the OS, installed programs, per-user app data
// (Startup folder, browser profiles), SSH keys and Buddy's own token and log.
export async function protectedPaths(dataDir, env = process.env) {
  const drive = `${env.SystemDrive || 'C:'}\\`;
  const home = env.USERPROFILE;
  const candidates = [
    env.SystemRoot, env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432, env.ProgramData,
    ...['$Recycle.Bin', 'System Volume Information', 'Recovery', 'Boot', '$WINDOWS.~BT', '$Windows.~WS'].map(name => path.join(drive, name)),
    home && path.join(home, 'AppData'), home && path.join(home, '.ssh'),
    dataDir, fileURLToPath(new URL('../.env', import.meta.url))
  ];
  const result = [];
  for (const candidate of candidates.filter(Boolean)) {
    try { result.push(await realpath(candidate)); } catch { result.push(path.resolve(candidate)); }
  }
  // Files that run code automatically: home dot-files (.bashrc, .gitconfig),
  // PowerShell profiles and Git hooks.
  if (home) result.push(path.join(path.resolve(home), '.*'));
  result.push('*\\WindowsPowerShell', '*\\PowerShell', '*\\.git');
  return result;
}

export function runWorker(root, action, blocked = [], backupDir = null) {
  return new Promise((resolve, reject) => {
    const script = fileURLToPath(new URL('./worker.js', import.meta.url));
    // Windows CMD receives a fixed command only. Paths/content from the request
    // are JSON on stdin and never take part in the command string.
    const windows = process.platform === 'win32';
    if (windows && [process.execPath, script].some(value => /["%!^&|<>\r\n]/u.test(value))) {
      return reject(new BuddyError('Namestitvena pot vsebuje znake, ki niso podprti za CMD.', 500));
    }
    const executable = windows ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe') : process.execPath;
    // A short-lived worker needs only a tiny V8 heap; small limits lower its peak RSS.
    const heap = '--max-old-space-size=32 --max-semi-space-size=1';
    const args = windows ? ['/d', '/s', '/c', `""${process.execPath}" ${heap} "${script}""`] : [...heap.split(' '), script];
    const child = spawn(executable, args, {
      windowsVerbatimArguments: windows,
      shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 10000
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; if (output.length > 524288) child.kill(); });
    child.on('error', () => reject(new BuddyError('Zagon opravila ni uspel.', 500)));
    child.stdin.on('error', () => {});
    child.on('close', code => {
      try {
        const parsed = JSON.parse(output);
        if (code !== 0 || parsed.error || !parsed.result) return reject(new BuddyError(parsed.error ?? 'Opravilo ni uspelo.', parsed.status ?? 500));
        resolve(parsed.result);
      } catch { reject(new BuddyError('Opravilo se ni pravilno zakljucilo.', 500)); }
    });
    child.stdin.end(JSON.stringify({ root, action, blocked, backupDir }));
  });
}

export async function createBuddyService({ workspace, dataDir, planner, folders = {}, blocked, online = false, onlineClient, historyChars, conversationTtlMs = 30 * 60 * 1000, now = Date.now, ...aiOptions }) {
  const root = await prepareRoot(path.resolve(workspace));
  if (!folders || typeof folders !== 'object' || Array.isArray(folders) || Object.keys(folders).length > 20) throw new BuddyError('Dovoljene mape morajo biti objekt z najvec 20 vnosi.');
  const roots = new Map([['workspace', root]]);
  for (const [alias, directory] of Object.entries(folders)) {
    if (!/^[a-z][a-z0-9_-]{0,31}$/u.test(alias) || alias === 'workspace' || typeof directory !== 'string') throw new BuddyError('Neveljavna nastavitev dovoljene mape.');
    const canonical = await realpath(path.resolve(directory));
    if (!(await stat(canonical)).isDirectory() || canonical.startsWith('\\\\')) throw new BuddyError('Dovoljena mapa mora biti lokalna mapa.');
    roots.set(alias, canonical);
  }
  await mkdir(dataDir, { recursive: true });
  const locked = blocked ?? await protectedPaths(path.resolve(dataDir));
  for (const [alias, directory] of roots) {
    if (isInside(directory, locked)) throw new BuddyError(`Mapa ${alias} je znotraj zaklenjene sistemske ali zasebne mape.`);
  }
  // Paths Buddy itself created; only these may be deleted. Kept in the locked data folder.
  const createdFile = path.join(dataDir, 'created.json');
  let created = [];
  try { created = JSON.parse(await readFile(createdFile, 'utf8')); } catch { created = []; }
  if (!Array.isArray(created)) created = [];
  const sameAs = target => entry => typeof entry === 'string' && entry.toLowerCase() === target.toLowerCase();
  async function trackCreated(add, remove) {
    created = created.filter(entry => !remove.some(target => sameAs(target)(entry))).concat(add).slice(-5000);
    await writeFile(createdFile, JSON.stringify(created), { mode: 0o600 });
  }
  const planMessage = planner ?? createPlanner({ ...aiOptions, online });
  const web = online ? (onlineClient ?? createOnline()) : null;
  const maxHistoryChars = historyChars ?? planMessage.historyChars ?? 24000;
  // Map order = least recently used first: { turns, at } per conversation.
  const conversations = new Map();
  // Steps waiting for the user's "da" (tidy-up plans, deleting files Buddy did not create).
  const pendingConfirm = new Map();
  function conversationKey(value = 'default') {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/u.test(value)) throw new BuddyError('Neveljaven conversationId (1 do 64 crk, stevilk, _ ali -).');
    return value;
  }
  // Drops idle conversations (and the overflow above 50) from the oldest end.
  function evict() {
    for (const [key, entry] of conversations) {
      if (conversations.size <= 50 && now() - entry.at <= conversationTtlMs) break;
      conversations.delete(key);
    }
  }
  function remember(key, message, reply) {
    const turns = conversations.get(key)?.turns ?? [];
    turns.push({ role: 'user', content: message }, { role: 'assistant', content: reply.slice(0, 12000) });
    let size = turns.reduce((sum, turn) => sum + turn.content.length, 0);
    // Always keep the latest exchange; drop the oldest pairs until within budget.
    while (turns.length > 2 && (turns.length > 40 || size > maxHistoryChars)) {
      size -= turns[0].content.length + turns[1].content.length;
      turns.splice(0, 2);
    }
    conversations.delete(key);
    conversations.set(key, { turns, at: now() });
    evict();
  }
  function actionReply(action) {
    const location = action.location;
    if (action.type === 'open_app') return `Zaganjam program ${action.app === 'notepad' ? 'Beležnica' : action.app === 'calculator' ? 'Kalkulator' : action.app}.`;
    if (action.type === 'weather') {
      const number = value => typeof value === 'number' ? String(Math.round(value * 10) / 10).replace('.', ',') : '?';
      return `${action.place}: zdaj ${number(action.temperature)} °C (občutek ${number(action.feelsLike)} °C), ${action.sky}, veter ${number(action.wind)} km/h, vlaga ${number(action.humidity)} %. Danes od ${number(action.min)} do ${number(action.max)} °C.\nVir: Open-Meteo`;
    }
    if (action.type === 'wiki') return `${action.title} (Wikipedija):\n${action.extract}\nVir: ${action.url}`;
    if (action.type === 'find') return action.matches.length
      ? `Našel sem (iskal v ${location}):\n${action.matches.map(match => `${match.type === 'directory' ? '[mapa]' : '[datoteka]'} ${match.location}`).join('\n')}${action.truncated ? '\nIskanje je bilo omejeno; morda obstaja še več zadetkov.' : ''}`
      : `V ${location} nisem našel ničesar z imenom »${action.name}«.${action.truncated ? ' Iskanje je bilo omejeno; poskusi iskati v ožji mapi.' : ''}`;
    if (action.type === 'organize') {
      const groups = {};
      for (const move of action.moves) (groups[move.category] ??= []).push(move.name);
      const lines = Object.entries(groups).map(([category, names]) => `- ${category} (${names.length}): ${names.slice(0, 8).join(', ')}${names.length > 8 ? ', …' : ''}`).join('\n');
      if (action.status === 'planned') return action.moves.length
        ? `Načrt pospravljanja ${location} (${action.moves.length} datotek):\n${lines}\nNapiši »da« za premik. Ničesar ne izbrišem in ne prepišem; bližnjice in skrite datoteke ostanejo na mestu.`
        : `V ${location} ni datotek za pospravljanje.`;
      return `Pospravil sem ${location}: premaknjenih ${action.moves.length} datotek.\n${lines}${action.skipped ? `\nPreskočenih ${action.skipped} (ime že obstaja ali je datoteka v uporabi).` : ''}`;
    }
    if (action.type === 'delete' && action.status === 'planned') return `Ali res premaknem v Koš: ${location}?${action.own ? '' : ' Te datoteke nisem ustvaril jaz.'} Napiši »da«.`;
    if (action.type === 'delete') return `Premaknil sem v Koš: ${location} (obnoviš ga lahko iz Koša).`;
    if (action.type === 'edit_file' && action.status === 'planned') return `Datoteke ${location} nisem ustvaril jaz. Ali jo res spremenim (${action.append ? `dodam »${action.append.slice(0, 60)}«` : ''}${action.append && action.remove ? ', ' : ''}${action.remove ? `odstranim »${action.remove.slice(0, 60)}«` : ''})? Napiši »da«. Prejšnja različica se shrani.`;
    if (action.type === 'edit_file') return `Posodobil sem ${location}.${action.backup ? ` Prejšnja različica je shranjena v ${action.backup}.` : ''}`;
    if (action.type === 'create_directories') return `Ustvarjene mape v ${location}:\n${action.created.map(created => `- ${created}`).join('\n')}`;
    if (action.type === 'open_directory') return `Poslana je zahteva za odpiranje mape ${location} v Raziskovalcu.`;
    if (action.type === 'read_file') return `Vsebina ${location}:\n${action.content}`;
    if (action.type === 'list_directory') return `V mapi ${location}:\n${action.entries.map(entry => `${entry.type === 'directory' ? '[mapa]' : entry.type === 'link' ? '[povezava]' : '[datoteka]'} ${entry.name}`).join('\n') || '(mapa je prazna)'}${action.truncated ? '\nPrikazanih je prvih 200 vnosov.' : ''}`;
    return `Ustvarjeno: ${location}`;
  }
  let busy = false;
  let visible = false;
  let lastOutcome = null;
  const state = () => ({ state: busy ? 'thinking' : visible ? 'visible' : 'peeking', busy, lastOutcome });
  const audit = record => appendFile(path.join(dataDir, 'audit.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...record }) + '\n', { mode: 0o600 });
  async function execute(rawAction) {
    const action = validateAction(rawAction);
    const isOnline = onlineActionTypes.includes(action.type);
    if (isOnline && !web) throw new BuddyError('Spletni dostop je izklopljen. Vklopiš ga z DesktopBuddySetup.exe (Spremeni namestitev).', 403);
    const selectedRoot = roots.get(action.folder ?? 'workspace');
    if (!selectedRoot) throw new BuddyError('Ta mapa ni med dovoljenimi mapami.');
    const candidate = ['delete', 'edit_file'].includes(action.type) ? path.join(selectedRoot, ...action.path.split('/')) : null;
    // Every delete, and every edit of a file Buddy did not create, waits for the user's own
    // confirmation ("da" or the Yes button in Buddy.exe), so text from a file or a web page cannot do it alone.
    const own = candidate !== null && created.some(sameAs(candidate));
    if (candidate && !action.confirm && (action.type === 'delete' || !own)) {
      return { ...action, location: candidate, own, status: 'planned' };
    }
    const id = randomUUID();
    // Fail before mutation if the audit destination is unavailable. Deletes and edits also log their target.
    await audit({ id, type: action.type, status: 'started', ...(candidate ? { target: candidate } : {}) });
    let result;
    try {
      result = isOnline
        ? { type: action.type, ...(action.type === 'weather' ? await web.weather(action.place) : await web.wiki(action.topic)), status: 'completed' }
        : await runWorker(selectedRoot, action, locked, path.join(dataDir, 'backups'));
    }
    catch (error) {
      await audit({ id, type: action.type, status: 'failed' });
      throw error;
    }
    try {
      if (result.createdNow?.length) await trackCreated(result.createdNow, []);
      if (action.type === 'delete') await trackCreated([], [result.location]);
      await audit({ id, type: action.type, status: 'completed' });
    }
    catch { return { id, ...result, warning: 'Opravilo je uspelo, zapis v dnevnik pa ni uspel.' }; }
    return { id, ...result };
  }
  async function exclusive(task) {
    if (busy) throw new BuddyError('Buddy ze izvaja opravilo. Poskusi znova po zakljucku.', 409);
    busy = true;
    try { const result = await task(); lastOutcome = 'success'; return result; }
    catch (error) { lastOutcome = 'error'; throw error; }
    finally { busy = false; }
  }
  return {
    state,
    capabilities: () => ({ localOnly: !web, online: Boolean(web), folders: [...roots.keys()], actions: actionTypes, apps: 'start-menu', history: 'memory' }),
    aiStatus: async () => planMessage.status ? planMessage.status() : { ready: false, provider: 'custom', localOnly: true },
    resetChat(conversationId) {
      if (busy) throw new BuddyError('Pocakaj na zakljucek trenutnega opravila.', 409);
      const key = conversationKey(conversationId);
      conversations.delete(key);
      pendingConfirm.delete(key);
      return { conversationId: key, status: 'cleared' };
    },
    // Loads the model and the instructions ahead of the first message.
    warm: () => planMessage.warm ? planMessage.warm({ folders: [...roots.keys()], folderPaths: Object.fromEntries(roots) }) : Promise.resolve(),
    // Drops a waiting delete or tidy-up plan without asking the model (the No button).
    cancelPending(conversationId) {
      const key = conversationKey(conversationId);
      const had = pendingConfirm.delete(key);
      if (had) remember(key, 'ne', 'Preklicano. Ničesar nisem izbrisal ali premaknil.');
      return { conversationId: key, status: had ? 'cancelled' : 'nothing' };
    },
    event(event) {
      if (!['hover', 'leave'].includes(event)) throw new BuddyError('Dogodek mora biti hover ali leave.');
      visible = event === 'hover';
      return state();
    },
    action: action => exclusive(() => execute(action)),
    // Releases memory held outside this process (the loaded Ollama model).
    async close() {
      conversations.clear();
      await planMessage.unload?.();
    },
    chat(message, { conversationId } = {}) {
      if (typeof message !== 'string' || !message.trim() || message.length > 8000) throw new BuddyError('Sporocilo mora vsebovati od 1 do 8000 znakov.');
      const key = conversationKey(conversationId);
      return exclusive(async () => {
        try {
          evict();
          // Shown plans run only on an explicit yes as the very next message.
          const pending = pendingConfirm.get(key);
          pendingConfirm.delete(key);
          // Only a bare yes counts ("Ja, ampak ne briši" does not).
          if (pending && /^(da|ja|potrdi|potrjujem|izvedi|ok)[.!]?$/iu.test(message.trim())) {
            const confirmed = [];
            let stopped = null;
            for (const step of pending) {
              try { confirmed.push(await execute({ ...step, confirm: true })); } catch (error) { stopped = error; break; }
            }
            if (stopped && !confirmed.length) throw stopped;
            const reply = confirmed.map(actionReply).join('\n\n') + (stopped ? `\n\nNaslednje opravilo ni uspelo: ${stopped.status ? stopped.message : 'notranja napaka'}.` : '');
            remember(key, message, reply);
            return { reply, action: confirmed.at(-1), actions: confirmed, conversationId: key };
          }
          const history = (conversations.get(key)?.turns ?? []).map(turn => ({ ...turn }));
          const plan = validatePlan(await planMessage(message, { history, folders: [...roots.keys()], folderPaths: Object.fromEntries(roots) }));
          // Steps run in order; the first failure stops the rest and is reported after what already worked.
          const actions = [];
          let failure = null;
          for (const planned of plan.actions) {
            // The model can only ask for a plan; moving needs the user's own confirmation above.
            if (['organize', 'delete', 'edit_file'].includes(planned.type)) delete planned.confirm;
            try { actions.push(await execute(planned)); } catch (error) { failure = error; break; }
          }
          if (failure && !actions.length) throw failure;
          const waiting = actions.filter(action => action.status === 'planned' && (action.type !== 'organize' || action.moves?.length))
            .map(action => ({ type: action.type, path: action.path, ...(action.folder ? { folder: action.folder } : {}), ...(action.append !== undefined ? { append: action.append } : {}), ...(action.remove !== undefined ? { remove: action.remove } : {}) }));
          if (waiting.length) pendingConfirm.set(key, waiting);
          // Results of the steps first, then the model's own answer or explanation, so neither is lost.
          const reply = [
            ...actions.map(actionReply),
            failure ? `Naslednje opravilo ni uspelo: ${failure.status ? failure.message : 'notranja napaka'}. Ostala opravila niso bila izvedena.` : '',
            plan.reply.trim()
          ].filter(Boolean).join('\n\n');
          remember(key, message, reply);
          return { reply, action: actions.at(-1) ?? null, actions, conversationId: key };
        } catch (error) {
          remember(key, message, `Zahteva ni uspela: ${error.status ? error.message : 'notranja napaka'}. Opravilo ni potrjeno kot uspesno.`);
          throw error;
        }
      });
    }
  };
}
