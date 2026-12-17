import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, mkdir, symlink, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { createBuddyService, protectedPaths } from '../src/service.js';
import { createServer } from '../src/server.js';
import { validateAction, executeFileAction } from '../src/files.js';
import { access } from 'node:fs/promises';
import { createPlanner } from '../src/planner.js';
import { createLocalOllama } from '../src/ollama.js';
import { desktopCommand } from '../src/desktop.js';
import { createOnline } from '../src/online.js';
import { planSchemaFor } from '../src/planner.js';

test('installed programs: Start menu names resolve; paths, shells, uninstallers and web links are refused', async () => {
  const { resolveStartApp } = await import('../src/desktop.js');
  const apps = [
    { Name: 'Word', AppID: 'Microsoft.Office.WINWORD.EXE.15' }, { Name: 'Calculator', AppID: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App' },
    { Name: 'Python 3.13', AppID: 'a' }, { Name: 'Python 3.14 (64-bit)', AppID: 'b' }, { Name: 'Microsoft Teams', AppID: 'c' },
    { Name: 'Uninstall Node.js', AppID: 'd' }, { Name: 'Steam Support Center', AppID: 'http://support.steampowered.com/' },
    { Name: 'Windows PowerShell', AppID: 'e' }
  ];
  assert.equal(resolveStartApp('word', apps).Name, 'Word');
  assert.equal(resolveStartApp('Kalkulator', apps).Name, 'Calculator');
  assert.equal(resolveStartApp('teams', apps).Name, 'Microsoft Teams');
  await assert.rejects(async () => resolveStartApp('Python', apps), { status: 409 });
  await assert.rejects(async () => resolveStartApp('Node.js', apps), { status: 404 });
  await assert.rejects(async () => resolveStartApp('Steam Support', apps), { status: 404 });
  await assert.rejects(async () => resolveStartApp('Windows PowerShell', apps), { status: 404 });
  for (const app of ['C:\\Users\\x\\Downloads\\virus.exe', 'cmd', 'PowerShell', 'Uninstall Steam', 'word /evil', '']) {
    assert.throws(() => validateAction({ type: 'open_app', app }), { status: 400 }, app);
  }
  assert.deepEqual(validateAction({ type: 'open_app', app: ' Discord ' }), { type: 'open_app', app: 'Discord' });
});

test('edit_file appends and removes text with a backup; scripts and missing text are refused', async t => {
  const { dir, service, root } = await fixture(t);
  await writeFile(path.join(root, 'seznam.txt'), '- [ ] kruh\r\n- [ ] mleko\r\n');
  assert.equal((await service.action({ type: 'edit_file', path: 'seznam.txt', append: 'x' })).status, 'planned');
  assert.equal(await readFile(path.join(root, 'seznam.txt'), 'utf8'), '- [ ] kruh\r\n- [ ] mleko\r\n');
  const edited = await service.action({ type: 'edit_file', path: 'seznam.txt', append: '- [ ] jajca', remove: '- [ ] mleko', confirm: true });
  assert.equal(await readFile(path.join(root, 'seznam.txt'), 'utf8'), '- [ ] kruh\r\n- [ ] jajca\r\n');
  assert.equal(await readFile(edited.backup, 'utf8'), '- [ ] kruh\r\n- [ ] mleko\r\n');
  assert.ok(edited.backup.startsWith(path.join(dir, 'data', 'backups')));
  await assert.rejects(service.action({ type: 'edit_file', path: 'seznam.txt', remove: 'ni tega', confirm: true }), { status: 404 });
  // A word removes its whole line; a word on several lines asks which one.
  await writeFile(path.join(root, 'nakup.txt'), '- [ ] kruh\n- [ ] mleko\n- [ ] sir\n');
  await service.action({ type: 'edit_file', path: 'nakup.txt', remove: 'mleko', confirm: true });
  assert.equal(await readFile(path.join(root, 'nakup.txt'), 'utf8'), '- [ ] kruh\n- [ ] sir\n');
  await assert.rejects(service.action({ type: 'edit_file', path: 'nakup.txt', remove: '- [ ]', confirm: true }), { status: 409 });
  await writeFile(path.join(root, 'zagon.bat'), 'echo hi');
  await assert.rejects(service.action({ type: 'edit_file', path: 'zagon.bat', append: 'del *', confirm: true }), { status: 403 });
  assert.throws(() => validateAction({ type: 'edit_file', path: 'a.txt' }), { status: 400 });
  // A delete question waits for "da"; any other message cancels it.
  const chatty = await createBuddyService({ workspace: root, dataDir: path.join(dir, 'data'), blocked: [], planner: async message => ({ reply: 'Ok', action: message.startsWith('Izbriši') ? { type: 'delete', path: 'seznam.txt' } : null }) });
  assert.match((await chatty.chat('Izbriši seznam.txt')).reply, /Napiši »da«/u);
  await chatty.chat('Kako si?');
  assert.equal((await chatty.chat('da')).action, null);
  await access(path.join(root, 'seznam.txt'));
  // The No button cancels without asking the model; a later "da" then deletes nothing.
  await chatty.chat('Izbriši seznam.txt');
  assert.equal(chatty.cancelPending('default').status, 'cancelled');
  assert.equal((await chatty.chat('da')).action, null);
  await access(path.join(root, 'seznam.txt'));
  // Even a file Buddy made itself is only planned until confirmed.
  await chatty.action({ type: 'create_file', path: 'svoja.txt', content: 'x' });
  const own = await chatty.action({ type: 'delete', path: 'svoja.txt' });
  assert.equal(own.status, 'planned');
  assert.equal(own.own, true);
  await access(path.join(root, 'svoja.txt'));
});

test('security: only a bare yes confirms, scripts are never created, own files edit freely, backups are capped, targets are logged', async t => {
  const { dir, service, root } = await fixture(t, { planner: async message => ({ reply: '', action: message.startsWith('Izbriši') ? { type: 'delete', path: 'x.txt' } : null }) });
  await writeFile(path.join(root, 'x.txt'), 'x');
  await service.chat('Izbriši x.txt');
  assert.equal((await service.chat('Ja, ampak ne briši')).action, null);
  await service.chat('Izbriši x.txt');
  assert.equal((await service.chat('Daš mi minuto?')).action, null);
  await access(path.join(root, 'x.txt'));
  for (const name of ['zagon.bat', 'skripta.ps1', 'a/b/virus.exe', 'povezava.lnk']) {
    await assert.rejects(service.action({ type: 'create_file', path: name, content: 'x' }), { status: 403 }, name);
  }
  await assert.rejects(access(path.join(root, 'a')), { code: 'ENOENT' });
  await service.action({ type: 'create_file', path: 'moje.txt', content: 'a' });
  assert.equal((await service.action({ type: 'edit_file', path: 'moje.txt', append: 'b' })).status, 'completed');
  const log = await readFile(path.join(dir, 'data', 'audit.jsonl'), 'utf8');
  assert.ok(log.includes(JSON.stringify(path.join(root, 'moje.txt')).slice(1, -1)));
  const backups = path.join(dir, 'backups');
  for (let i = 0; i < 53; i++) await executeFileAction(root, { type: 'edit_file', path: 'moje.txt', append: String(i) }, { backupDir: backups });
  const { readdir } = await import('node:fs/promises');
  assert.equal((await readdir(backups)).length, 50);
});

test('one message can run several steps in order; a failure stops the rest and is reported', async t => {
  const steps = [
    { type: 'create_directory', path: 'Šola' },
    { type: 'create_file', path: 'Šola/urnik.txt', content: 'pon' },
    { type: 'create_file', path: 'Šola/urnik.txt', content: 'znova' },
    { type: 'create_file', path: 'Šola/ne.txt', content: 'x' }
  ];
  const { service, root } = await fixture(t, { planner: async () => ({ reply: 'Ok', actions: steps }) });
  const result = await service.chat('Naredi mapo Šola in v njej urnik.txt');
  assert.deepEqual(result.actions.map(action => action.type), ['create_directory', 'create_file']);
  assert.equal(await readFile(path.join(root, 'Šola', 'urnik.txt'), 'utf8'), 'pon');
  assert.match(result.reply, /Naslednje opravilo ni uspelo: Datoteka ze obstaja/u);
  await assert.rejects(access(path.join(root, 'Šola', 'ne.txt')), { code: 'ENOENT' });
  const { validatePlan } = await import('../src/planner.js');
  assert.throws(() => validatePlan({ reply: '', actions: Array(6).fill({ type: 'open_app', app: 'Word' }) }), { status: 502 });
  assert.equal(validatePlan({ reply: '', actions: [{ type: 'open_app', app: 'Calculator' }, { type: 'open_app', app: 'Calculator' }] }).actions.length, 1);
});

test('delete: always asks first, refuses non-empty folders, sends files to the Recycle Bin', async t => {
  const { service, root } = await fixture(t);
  await mkdir(path.join(root, 'obstojece'));
  await writeFile(path.join(root, 'obstojece', 'moje.txt'), 'uporabnikovo');
  // Not created by Buddy: only a question, nothing moves until "da".
  const asked = await service.action({ type: 'delete', path: 'obstojece/moje.txt' });
  assert.equal(asked.status, 'planned');
  assert.equal(await readFile(path.join(root, 'obstojece', 'moje.txt'), 'utf8'), 'uporabnikovo');
  // Buddy creates a file inside a folder that already existed: only the file becomes Buddy's.
  const made = await service.action({ type: 'create_file', path: 'obstojece/nova/buddy.txt', content: 'x' });
  assert.deepEqual(made.createdNow.map(item => path.relative(root, item)), [path.join('obstojece', 'nova'), path.join('obstojece', 'nova', 'buddy.txt')]);
  await assert.rejects(service.action({ type: 'delete', path: 'obstojece/nova', confirm: true }), { status: 409 });
  // Real removal goes to the Recycle Bin; exercised directly with a stand-in to keep the test machine's bin clean.
  const recycled = [];
  const result = await executeFileAction(root, { type: 'delete', path: 'obstojece/nova/buddy.txt' }, { recycle: async target => { recycled.push(target); await rm(target); } });
  assert.equal(result.status, 'recycled');
  assert.equal(recycled.length, 1);
  await assert.rejects(executeFileAction(root, { type: 'delete', path: '.' }), { status: 400 });
  assert.equal(await readFile(path.join(root, 'obstojece', 'moje.txt'), 'utf8'), 'uporabnikovo');
});

test('hardware profile adapts model, memory and GPU use to the computer', async () => {
  const { chooseProfile } = await import('../src/hardware.js');
  assert.deepEqual(chooseProfile({ ramGB: 31.5, gpus: ['Intel(R) Arc(TM) 140T GPU (16GB)'] }), { model: 'qwen3:8b', numCtx: 8192, keepAlive: '2h', vulkan: true, gpu: 'vulkan' });
  assert.deepEqual(chooseProfile({ ramGB: 16, gpus: ['NVIDIA GeForce RTX 4060', 'Intel(R) UHD Graphics'] }), { model: 'qwen3:8b', numCtx: 4096, keepAlive: '2h', vulkan: false, gpu: 'nvidia' });
  assert.deepEqual(chooseProfile({ ramGB: 12, gpus: ['AMD Radeon(TM) Graphics'] }), { model: 'qwen3:4b', numCtx: 4096, keepAlive: '30m', vulkan: true, gpu: 'vulkan' });
  assert.deepEqual(chooseProfile({ ramGB: 8, gpus: ['Intel(R) UHD Graphics 620'] }), { model: 'qwen3:1.7b', numCtx: 4096, keepAlive: '10m', vulkan: false, gpu: 'cpu' });
  assert.equal(chooseProfile({ ramGB: 32 }).gpu, 'cpu');
});

function fakeWeb(handler) {
  const calls = [];
  return { calls, client: createOnline({ fetchImpl: async (url, options) => { calls.push(String(url)); assert.match(options.headers['User-Agent'], /^HELPY-DesktopBuddy/u); return handler(new URL(url)); } }) };
}

test('online off: web actions are refused and nothing is sent', async t => {
  const web = fakeWeb(() => { throw new Error('must not be called'); });
  const { service } = await fixture(t, { online: false, onlineClient: web.client });
  await assert.rejects(service.action({ type: 'weather', place: 'Maribor' }), { status: 403 });
  await assert.rejects(service.action({ type: 'wiki', topic: 'Triglav' }), { status: 403 });
  assert.equal(web.calls.length, 0);
  assert.ok(!JSON.stringify(planSchemaFor(false)).includes('weather'));
  assert.ok(JSON.stringify(planSchemaFor(true)).includes('weather'));
  assert.equal(service.capabilities().online, false);
});

test('online on: weather and Wikipedia come only from fixed hosts with bounded answers', async t => {
  const web = fakeWeb(url => {
    if (url.hostname === 'geocoding-api.open-meteo.com') return Response.json({ results: [{ name: 'Maribor', country: 'Slovenija', latitude: 46.55, longitude: 15.64 }] });
    if (url.hostname === 'api.open-meteo.com') return Response.json({ current: { temperature_2m: 4.25, apparent_temperature: 1.1, relative_humidity_2m: 80, wind_speed_10m: 12, weather_code: 3 }, daily: { temperature_2m_max: [7.5], temperature_2m_min: [-1] } });
    if (url.searchParams.has('titles')) return Response.json({ query: { pages: [{ title: url.searchParams.get('titles'), missing: true }] } });
    if (url.searchParams.get('gsrsearch') === 'Francet Prešern') return Response.json({ batchcomplete: true });
    if (url.searchParams.get('gsrsearch') === 'Francet~ Prešern~') return Response.json({ query: { pages: [{ title: 'France Prešeren', extract: 'France Prešeren, slovenski pesnik.', fullurl: 'https://sl.wikipedia.org/wiki/France_Pre%C5%A1eren' }] } });
    return Response.json({ query: { pages: [{ title: 'Triglav', extract: 'Triglav je najvišja gora v Sloveniji.', fullurl: 'https://sl.wikipedia.org/wiki/Triglav' }] } });
  });
  const { service } = await fixture(t, { online: true, onlineClient: web.client, planner: async () => ({ reply: '', action: { type: 'weather', place: 'Maribor' } }) });
  const chat = await service.chat('Koliko je stopinj v Mariboru?');
  assert.match(chat.reply, /^Maribor, Slovenija: zdaj 4,3 °C.*oblačno.*od -1 do 7,5 °C/su);
  const wiki = await service.action({ type: 'wiki', topic: 'Triglavu' });
  assert.equal(wiki.title, 'Triglav');
  assert.equal((await service.action({ type: 'wiki', topic: 'Francet Prešern' })).title, 'France Prešeren');
  assert.ok(web.calls.every(call => /^https:\/\/(geocoding-api\.open-meteo\.com|api\.open-meteo\.com|sl\.wikipedia\.org)\//u.test(call)));
  // Redirect off the allowed hosts and oversized answers are refused.
  const redirected = createOnline({ fetchImpl: async () => Object.defineProperty(Response.json({}), 'url', { value: 'https://evil.example/x' }) });
  await assert.rejects(redirected.wiki('Triglav'), { status: 502 });
  const huge = createOnline({ fetchImpl: async () => new Response('x'.repeat(600 * 1024)) });
  await assert.rejects(huge.weather('Maribor'), { status: 502 });
  await assert.rejects(service.action({ type: 'weather', place: 'Kraj', extra: 1 }), { status: 400 });
});

test('locked folders reject every action before anything is created, siblings stay usable', async t => {
  const { dir, service, root } = await fixture(t, { blocked: [] });
  await mkdir(path.join(root, 'zaklenjeno'));
  await mkdir(path.join(root, 'zaklenjeno2'));
  const locked = await createBuddyService({ workspace: root, dataDir: path.join(dir, 'data'), blocked: [path.join(root, 'zaklenjeno')] });
  await assert.rejects(locked.action({ type: 'create_directory', path: 'zaklenjeno/a/b' }), { status: 403 });
  await assert.rejects(access(path.join(root, 'zaklenjeno', 'a')), { code: 'ENOENT' });
  await assert.rejects(locked.action({ type: 'create_file', path: 'ZAKLENJENO/x.txt', content: 'x' }), { status: 403 });
  await assert.rejects(locked.action({ type: 'list_directory', path: 'zaklenjeno' }), { status: 403 });
  const sibling = await locked.action({ type: 'create_file', path: 'zaklenjeno2/ok.txt', content: 'ok' });
  assert.equal(sibling.location.toLowerCase(), path.join(root, 'zaklenjeno2', 'ok.txt').toLowerCase());
  await assert.rejects(createBuddyService({ workspace: path.join(root, 'zaklenjeno', 'ws'), dataDir: path.join(dir, 'data'), blocked: [path.join(root, 'zaklenjeno')] }), { status: 400 });
  // find skips locked folders and reports absolute locations.
  await writeFile(path.join(root, 'zaklenjeno', 'skrivnost-sola.txt'), 'x');
  await mkdir(path.join(root, 'projekti', 'Šola'), { recursive: true });
  const found = await locked.action({ type: 'find', path: '.', name: 'šola' });
  assert.deepEqual(found.matches.map(match => match.location.toLowerCase()), [path.join(root, 'projekti', 'Šola').toLowerCase()]);
  assert.match((await service.chat('/seznam "."')).reply, /zaklenjeno/u);
});

test('real system folders are locked on Windows', { skip: process.platform !== 'win32' }, async () => {
  const blocked = await protectedPaths(path.join(os.tmpdir(), 'buddy-data'));
  const drive = path.parse(os.homedir()).root;
  for (const target of ['Windows/System32', 'Program Files', 'ProgramData']) {
    await assert.rejects(executeFileAction(drive, { type: 'list_directory', path: target }, { blocked }), { status: 403 });
  }
  const appData = path.relative(drive, path.join(os.homedir(), 'AppData', 'Roaming')).replaceAll('\\', '/');
  await assert.rejects(executeFileAction(drive, { type: 'create_file', path: `${appData}/buddy-test.txt`, content: 'x' }, { blocked }), { status: 403 });
  assert.equal((await executeFileAction(drive, { type: 'list_directory', path: 'Users' }, { blocked })).location.toLowerCase(), path.join(drive, 'Users').toLowerCase());
  // Auto-run files: home dot-files, PowerShell profiles, Git hooks.
  const home = path.relative(drive, os.homedir()).replaceAll('\\', '/');
  for (const target of [`${home}/.bashrc`, `${home}/.config/x.txt`, `${home}/Documents/WindowsPowerShell/profile.ps1`, `${home}/Documents/PowerShell/profile.ps1`, `${home}/projekt/.git/hooks/pre-commit`]) {
    await assert.rejects(executeFileAction(drive, { type: 'create_file', path: target, content: 'x' }, { blocked }), { status: 403 }, target);
  }
  await assert.rejects(access(path.join(os.homedir(), 'buddy-lock-test')), { code: 'ENOENT' });
  await assert.rejects(executeFileAction(drive, { type: 'create_file', path: `${home}/buddy-lock-test/.git/hooks/x`, content: 'x' }, { blocked }), { status: 403 });
  await assert.rejects(access(path.join(os.homedir(), 'buddy-lock-test')), { code: 'ENOENT' });
});

test('organize shows a plan first, moves only after "da", never overwrites, keeps shortcuts', async t => {
  const { readdir } = await import('node:fs/promises');
  const { service, root } = await fixture(t, { planner: async message => ({ reply: 'Ok', action: message.startsWith('Pospravi') ? { type: 'organize', path: '.', confirm: true } : null }) });
  for (const name of ['slika.jpg', 'naloga.pdf', 'pesem.mp3', 'neznano.xyz', 'bliznjica.lnk', 'prenos.crdownload', '.skrito']) await writeFile(path.join(root, name), name);
  await mkdir(path.join(root, 'Slike'));
  await writeFile(path.join(root, 'Slike', 'slika.jpg'), 'starejša');
  const plan = await service.chat('Pospravi delovno mapo');
  assert.equal(plan.action.status, 'planned');
  assert.match(plan.reply, /Napiši »da«/u);
  assert.ok((await readdir(root)).includes('naloga.pdf'), 'plan alone must not move anything');
  const done = await service.chat('da');
  assert.equal(done.action.skipped, 1);
  assert.equal(await readFile(path.join(root, 'Slike', 'slika.jpg'), 'utf8'), 'starejša');
  assert.equal(await readFile(path.join(root, 'slika.jpg'), 'utf8'), 'slika.jpg');
  assert.equal(await readFile(path.join(root, 'Dokumenti', 'naloga.pdf'), 'utf8'), 'naloga.pdf');
  assert.equal(await readFile(path.join(root, 'Glasba', 'pesem.mp3'), 'utf8'), 'pesem.mp3');
  assert.equal(await readFile(path.join(root, 'Ostalo', 'neznano.xyz'), 'utf8'), 'neznano.xyz');
  for (const kept of ['bliznjica.lnk', 'prenos.crdownload', '.skrito']) assert.ok((await readdir(root)).includes(kept), kept);
  // A plan is not carried over past an unrelated message.
  await writeFile(path.join(root, 'nova.png'), 'x');
  await service.chat('Pospravi delovno mapo');
  await service.chat('Kako si?');
  await service.chat('da');
  assert.ok((await readdir(root)).includes('nova.png'));
});

test('organize refuses the drive root and home folder; create_directories validates everything first', async t => {
  const drive = path.parse(os.homedir()).root;
  await assert.rejects(executeFileAction(drive, { type: 'organize', path: '.' }), { status: 400 });
  await assert.rejects(executeFileAction(os.homedir(), { type: 'organize', path: '.' }), { status: 400 });
  const { service, root } = await fixture(t);
  const made = await service.action({ type: 'create_directories', path: 'Šola', paths: ['Matematika', 'Fizika/Vaje'] });
  assert.equal(made.created.length, 2);
  await access(path.join(root, 'Šola', 'Fizika', 'Vaje'));
  await assert.rejects(service.action({ type: 'create_directories', path: '.', paths: ['Dobro', '../ven'] }), { status: 400 });
  await assert.rejects(access(path.join(root, 'Dobro')), { code: 'ENOENT' });
});

test('lock patterns: dot-files only directly in the folder, names anywhere, no false prefix matches', async () => {
  const { isInside } = await import('../src/files.js');
  const rules = ['C:\\Users\\Ana\\.*', '*\\.git', 'C:\\Windows'];
  assert.ok(isInside('C:\\Users\\Ana\\.bashrc', rules));
  assert.ok(isInside('C:\\Users\\Ana\\.ssh\\id', rules));
  assert.ok(isInside('D:\\koda\\app\\.git\\hooks\\x', rules));
  assert.ok(!isInside('C:\\Users\\Ana', rules));
  assert.ok(!isInside('C:\\Users\\Ana\\Slike\\.skrito.txt', rules));
  assert.ok(!isInside('C:\\WindowsApps\\x', rules));
  assert.ok(!isInside('C:\\koda\\.github\\x', rules));
});

test('planner maps folder names and absolute Windows paths onto allowed folders', async () => {
  const folderPaths = { workspace: 'C:\\Buddy\\workspace', disk: 'C:\\', dokumenti: 'C:\\Users\\Ana\\Documents' };
  const folders = Object.keys(folderPaths);
  const mock = createPlanner();
  assert.deepEqual((await mock('Pokaži vsebino mape C:\\Users\\Ana\\Documents\\Šola', { folders, folderPaths })).action, { type: 'list_directory', folder: 'dokumenti', path: 'Šola' });
  assert.deepEqual((await mock('Kaj je v mapi C:\\Users', { folders, folderPaths })).action, { type: 'list_directory', folder: 'disk', path: 'Users' });
  const reply = action => createPlanner({ provider: 'ollama', model: 'test', fetchImpl: async url => url.pathname === '/api/show'
    ? Response.json({ details: { format: 'gguf' }, model_info: { architecture: 'qwen3' } })
    : Response.json({ message: { content: JSON.stringify({ reply: 'Ok', action }) } }) });
  assert.deepEqual((await reply({ type: 'open_directory', path: 'dokumenti' })('x', { folders, folderPaths })).action, { type: 'open_directory', folder: 'dokumenti', path: '.' });
  // The model dropped the place; it comes from the user's words.
  const file = { type: 'create_file', path: 'seznam.txt', content: 'kruh' };
  assert.deepEqual((await reply(file)('Ustvari datoteko C:\\Users\\Ana\\Documents\\seznam.txt z vsebino kruh.', { folders, folderPaths })).action, { ...file, folder: 'dokumenti', path: 'seznam.txt' });
  assert.deepEqual((await reply(file)('Ustvari seznam.txt v C:\\Users\\Ana\\Documents\\Šola.', { folders, folderPaths })).action, { ...file, folder: 'dokumenti', path: 'Šola/seznam.txt' });
  assert.deepEqual((await reply(file)('V mojih dokumentih ustvari seznam.txt.', { folders, folderPaths })).action, { ...file, folder: 'dokumenti' });
  assert.deepEqual((await reply({ ...file, path: 'Dokumenti/Šola/seznam.txt' })('Ustvari datoteko', { folders, folderPaths })).action, { ...file, folder: 'dokumenti', path: 'Šola/seznam.txt' });
  assert.deepEqual((await reply(file)('Ustvari dokument seznam.txt.', { folders, folderPaths })).action, file);
  assert.deepEqual((await reply({ type: 'find', path: 'C:\\Users\\Ana', name: 'RPS' })('x', { folders, folderPaths })).action, { type: 'find', folder: 'disk', path: 'Users/Ana', name: 'RPS' });
});

async function fixture(t, options = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'buddy-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const service = await createBuddyService({ workspace: path.join(dir, 'workspace'), dataDir: path.join(dir, 'data'), blocked: [], ...options });
  return { dir, service, root: path.join(dir, 'workspace') };
}

test('CMD worker creates UTF-8 file, nested directories and never overwrites', async t => {
  const { service, dir, root } = await fixture(t);
  const content = 'Živjo čšž & echo BAD > escape.txt\n%PATH% !name! $(whoami)';
  const result = await service.chat(`/ustvari "zapiski/ideja.txt" ${JSON.stringify(content)}`);
  assert.equal(result.action.status, 'completed');
  assert.equal(await readFile(path.join(root, 'zapiski/ideja.txt'), 'utf8'), content);
  await assert.rejects(service.action({ type: 'create_file', path: 'zapiski/ideja.txt', content: 'novo' }), { status: 409 });
  assert.equal(await readFile(path.join(root, 'zapiski/ideja.txt'), 'utf8'), content);
  const log = await readFile(path.join(dir, 'data/audit.jsonl'), 'utf8');
  assert.ok(!log.includes(content));
  assert.deepEqual(log.trim().split('\n').map(line => JSON.parse(line).status), ['started', 'completed', 'started', 'failed']);
  await assert.rejects(readFile(path.join(root, 'escape.txt')), { code: 'ENOENT' });
});

test('directory command and hover state work without AI', async t => {
  const { service } = await fixture(t);
  assert.equal(service.state().state, 'peeking');
  assert.equal(service.event('hover').state, 'visible');
  assert.equal(service.event('leave').state, 'peeking');
  const result = await service.chat('/mapa "projekti/nov"');
  assert.equal(result.action.type, 'create_directory');
  assert.equal((await service.chat('Kaj znaš?')).action, null);
  assert.throws(() => service.event('execute'), { status: 400 });
});

test('path traversal, Windows special paths, unknown tools and excessive contents rejected', () => {
  for (const value of ['../outside.txt', 'C:/temp/x', 'C:\\temp\\x', '/tmp/x', '//server/x', 'a/../x', 'a//b', 'CON.txt', 'a/NUL', 'a/b. ', 'a:stream', 'a\u0000b', '.', 'COM1.txt', 'LPT¹', 'CONOUT$', 'CONIN$']) {
    assert.throws(() => validateAction({ type: 'create_file', path: value, content: '' }), { status: 400 }, value);
  }
  assert.throws(() => validateAction({ type: 'exec', path: 'ok' }), { status: 400 });
  assert.throws(() => validateAction({ type: 'create_file', path: 'ok', content: '', command: 'dir' }), { status: 400 });
  assert.throws(() => validateAction({ type: 'create_file', path: 'ok', content: 'x'.repeat(32769) }), { status: 400 });
});

test('pre-existing symlink or junction cannot escape workspace', async t => {
  const { root, dir } = await fixture(t);
  const outside = path.join(dir, 'outside');
  await mkdir(outside);
  await symlink(outside, path.join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(executeFileAction(root, { type: 'create_file', path: 'link/escape.txt', content: 'bad' }), { status: 400 });
  await assert.rejects(readFile(path.join(outside, 'escape.txt')), { code: 'ENOENT' });
});

test('model actions are validated before execution and busy state rejects concurrent tasks', async t => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const { service } = await fixture(t, { planner: async () => { await pending; return { reply: 'ok', action: { type: 'exec', path: 'bad' } }; } });
  const task = service.chat('Začni');
  assert.equal(service.state().state, 'thinking');
  await assert.rejects(service.action({ type: 'create_directory', path: 'a' }), { status: 409 });
  release();
  await assert.rejects(task, { status: 502 });
  assert.equal(service.state().lastOutcome, 'error');
  assert.equal(service.state().busy, false);
});

test('valid AI plan executes the worker and reports actual completion', async t => {
  const { service, root } = await fixture(t, { planner: async () => ({ reply: 'Pozdrav je kratko sporočilo.', action: { type: 'create_file', path: 'ai/pozdrav.txt', content: 'Živjo iz modela' } }) });
  const result = await service.chat('Ustvari pozdrav in mi razloži, kaj je pozdrav');
  assert.equal(result.action.status, 'completed');
  // The step's result comes first, then the model's own explanation.
  assert.equal(result.reply.toLowerCase(), `Ustvarjeno: ${path.join(root, 'ai', 'pozdrav.txt')}\n\nPozdrav je kratko sporočilo.`.toLowerCase());
  assert.equal(await readFile(path.join(root, 'ai/pozdrav.txt'), 'utf8'), 'Živjo iz modela');
});

test('Ollama integration sends structured schema and handles malformed replies and outages', async () => {
  const planner = createPlanner({ provider: 'ollama', model: 'test-model', fetchImpl: async (url, options) => {
    assert.equal(options.redirect, 'error');
    if (url.pathname === '/api/show') return Response.json({ details: { format: 'gguf' }, model_info: { architecture: 'qwen3' } });
    assert.equal(url.href, 'http://127.0.0.1:11434/api/chat');
    const request = JSON.parse(options.body);
    assert.equal(request.stream, false);
    assert.equal(request.format.type, 'object');
    assert.equal(request.messages.at(-1).content, 'Vprašanje');
    assert.equal(request.format.properties.actions.maxItems, 5);
    return new Response(JSON.stringify({ message: { content: JSON.stringify({ reply: 'Odgovor', actions: [] }) } }));
  } });
  assert.deepEqual(await planner('Vprašanje'), { reply: 'Odgovor', actions: [], action: null });
  for (const fetchImpl of [async () => new Response('broken'), async () => { throw new Error('offline'); }]) {
    const broken = createPlanner({ provider: 'ollama', model: 'test', fetchImpl });
    await assert.rejects(broken('Vprašanje'), { status: 502 });
  }
});

test('conversation remembers previous turns, isolates sessions and can reset memory', async t => {
  const contexts = [];
  const { service } = await fixture(t, { planner: async (message, context) => {
    contexts.push(context);
    return { reply: message === 'Ime mi je Nejc' ? 'Živjo, Nejc!' : 'Spomnim se.', action: null };
  } });
  await service.chat('Ime mi je Nejc', { conversationId: 'nejc' });
  await service.chat('Kako mi je ime?', { conversationId: 'nejc' });
  assert.equal(contexts[1].history[0].content, 'Ime mi je Nejc');
  assert.equal(contexts[1].history[1].content, 'Živjo, Nejc!');
  await service.chat('Drug uporabnik', { conversationId: 'other' });
  assert.deepEqual(contexts[2].history, []);
  service.resetChat('nejc');
  await service.chat('Nov začetek', { conversationId: 'nejc' });
  assert.deepEqual(contexts[3].history, []);
  assert.throws(() => service.chat('Živjo', { conversationId: '../bad' }), { status: 400 });
});

test('memory: model context and keep_alive are bounded and the model can be unloaded', async () => {
  const bodies = {};
  const fetchImpl = async (url, options) => {
    bodies[url.pathname] = JSON.parse(options.body);
    if (url.pathname === '/api/show') return Response.json({ details: { format: 'gguf' }, model_info: { architecture: 'qwen3' } });
    if (url.pathname === '/api/generate') return Response.json({ done: true, done_reason: 'unload' });
    return Response.json({ message: { content: JSON.stringify({ reply: 'Ok', action: null }) } });
  };
  const planner = createPlanner({ provider: 'ollama', model: 'test', fetchImpl });
  await planner('Živjo');
  assert.equal(bodies['/api/chat'].options.num_ctx, 4096);
  assert.equal(bodies['/api/chat'].keep_alive, '30m');
  // Warm-up sends the very same instructions, so Ollama can reuse them for the first real message.
  const chatSystem = bodies['/api/chat'].messages[0].content;
  await planner.warm();
  assert.equal(bodies['/api/chat'].messages[0].content, chatSystem);
  assert.equal(bodies['/api/chat'].options.num_predict, 1);
  assert.equal(planner.historyChars, (4096 - 2048) * 3);
  await planner.unload();
  assert.deepEqual(bodies['/api/generate'], { model: 'test', keep_alive: 0 });
  assert.throws(() => createLocalOllama({ numCtx: 999999 }), { status: 400 });
  assert.throws(() => createLocalOllama({ keepAlive: '5 minutes; rm' }), { status: 400 });
});

test('memory: history stays within budget and idle conversations are dropped', async t => {
  let clock = 0;
  const contexts = [];
  const { service } = await fixture(t, { historyChars: 100, conversationTtlMs: 1000, now: () => clock, planner: async (message, context) => {
    contexts.push(context);
    return { reply: 'x'.repeat(40), action: null };
  } });
  for (let i = 0; i < 5; i++) await service.chat(`sporočilo ${i}`, { conversationId: 'a' });
  const history = contexts.at(-1).history;
  assert.ok(history.reduce((sum, turn) => sum + turn.content.length, 0) <= 100);
  assert.equal(history.at(-2).content, 'sporočilo 3');
  clock = 5000;
  await service.chat('po premoru', { conversationId: 'a' });
  assert.deepEqual(contexts.at(-1).history, []);
});

test('read/list commands and named folders operate locally with bounded text results', async t => {
  const { dir, root } = await fixture(t);
  const documents = path.join(dir, 'documents');
  await mkdir(documents);
  const service = await createBuddyService({ workspace: root, dataDir: path.join(dir, 'data'), folders: { dokumenti: documents }, blocked: [] });
  await service.chat('/ustvari "dokumenti/ideja.txt" "Čšž ideja"');
  const read = await service.chat('/preberi "dokumenti/ideja.txt"');
  assert.equal(read.action.content, 'Čšž ideja');
  const listed = await service.chat('/seznam "dokumenti"');
  assert.deepEqual(listed.action.entries, [{ name: 'ideja.txt', type: 'file' }]);
  assert.ok(service.capabilities().folders.includes('dokumenti'));
  await assert.rejects(service.action({ type: 'list_directory', path: '.', folder: 'unknown' }), { status: 400 });
  await writeFile(path.join(root, 'binary'), Buffer.from([0, 1, 2]));
  await assert.rejects(service.action({ type: 'read_file', path: 'binary' }), { status: 400 });
  await writeFile(path.join(root, 'large'), 'x'.repeat(32769));
  await assert.rejects(service.action({ type: 'read_file', path: 'large' }), { status: 400 });
  await assert.rejects(service.action({ type: 'read_file', path: 'missing' }), { status: 404 });
});

test('desktop actions launch only fixed applications and validated existing folders', async t => {
  const { root } = await fixture(t);
  const calls = [];
  const launch = async (...args) => calls.push(args);
  const opened = await executeFileAction(root, { type: 'open_directory', path: '.' }, { launch });
  assert.equal(opened.status, 'launched');
  assert.equal(calls[0][1], root);
  const app = await executeFileAction(root, { type: 'open_app', app: 'calculator' }, { launch });
  assert.equal(app.status, 'launched');
  await assert.rejects(executeFileAction(root, { type: 'open_directory', path: 'missing' }, { launch }), { code: 'ENOENT' });
  assert.throws(() => validateAction({ type: 'open_app', app: 'cmd' }), { status: 400 });
  assert.throws(() => validateAction({ type: 'open_app', app: 'notepad', args: ['evil'] }), { status: 400 });
  const command = desktopCommand({ type: 'open_directory' }, 'C:\\Users\\Nejc\\Mapa & naziv', { platform: 'win32', systemRoot: 'C:\\Windows' });
  assert.equal(command.executable, 'C:\\Windows\\explorer.exe');
  assert.deepEqual(command.args, ['C:\\Users\\Nejc\\Mapa & naziv']);
  assert.throws(() => desktopCommand({ type: 'open_app', app: 'cmd' }, null, { platform: 'win32' }), { status: 400 });
});

test('local-only policy rejects cloud tags, remote metadata and redirects before sending a prompt', async () => {
  assert.throws(() => createLocalOllama({ model: 'qwen3:cloud' }), { status: 400 });
  assert.throws(() => createLocalOllama({ ollamaUrl: 'https://api.example.com' }), { status: 400 });
  const calls = [];
  const local = createLocalOllama({ fetchImpl: async url => {
    calls.push(url.pathname);
    return Response.json({ remote_host: 'https://ollama.com', remote_model: 'other', details: { format: 'gguf' }, model_info: { architecture: 'qwen' } });
  } });
  await assert.rejects(local.chat({ messages: [{ role: 'user', content: 'private' }] }), { status: 502 });
  assert.deepEqual(calls, ['/api/show']);
});

test('clear natural file instructions run without a model decision', async () => {
  const planner = createPlanner({ provider: 'ollama', fetchImpl: async () => { throw new Error('This command must not call AI'); } });
  assert.deepEqual((await planner('Preberi datoteko test.txt.')).action, { type: 'read_file', path: 'test.txt' });
  assert.deepEqual((await planner('Odpri dokumente.', { folders: ['workspace', 'dokumenti'] })).action, { type: 'open_directory', folder: 'dokumenti', path: '.' });
  assert.deepEqual((await planner('Kaj je v mapi prenosi?', { folders: ['workspace', 'prenosi'] })).action, { type: 'list_directory', folder: 'prenosi', path: '.' });
  assert.deepEqual((await planner('Preberi datoteko "ime s presledkom.txt".')).action, { type: 'read_file', path: 'ime s presledkom.txt' });
  await assert.rejects(planner('Preberi datoteko ../outside.txt.'), { status: 400 });
});

test('HTTP requires local host, bearer token and rejects browser origins, bad JSON and large bodies', async t => {
  const { service, root } = await fixture(t);
  const token = 't'.repeat(64);
  const server = createServer({ service, token });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  assert.equal((await fetch(`${base}/health`)).status, 401);
  assert.equal((await fetch(`${base}/health`, { headers })).status, 200);
  assert.equal((await fetch(`${base}/health`, { headers: { ...headers, Origin: 'https://evil.example' } })).status, 403);
  const badHostStatus = await new Promise((resolve, reject) => {
    http.get(`${base}/health`, { headers: { ...headers, Host: 'evil.example' } }, response => {
      response.resume(); resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(badHostStatus, 403);
  assert.equal((await fetch(`${base}/chat`, { method: 'POST', headers, body: '{' })).status, 400);
  assert.equal((await fetch(`${base}/chat`, { method: 'POST', headers, body: 'null' })).status, 400);
  assert.equal((await fetch(`${base}/chat`, { method: 'POST', headers, body: 'x'.repeat(70000) })).status, 413);
  const response = await fetch(`${base}/actions`, { method: 'POST', headers, body: JSON.stringify({ type: 'create_file', path: 'api.txt', content: 'Iz API' }) });
  assert.equal(response.status, 200, await response.text());
  assert.equal(await readFile(path.join(root, 'api.txt'), 'utf8'), 'Iz API');
  assert.equal((await fetch(`${base}/unknown`, { headers })).status, 404);
});
