import { BuddyError } from './files.js';

// Online data only from these fixed, key-free sources; no general web browsing,
// so a web page can never plant instructions for a model that can touch files.
const hosts = ['geocoding-api.open-meteo.com', 'api.open-meteo.com', 'sl.wikipedia.org'];
// Wikimedia requires a descriptive User-Agent; it carries no user data.
const userAgent = 'HELPY-DesktopBuddy/0.1 (solski projekt)';

const weatherCodes = [
  [[0], 'jasno'], [[1], 'pretežno jasno'], [[2], 'delno oblačno'], [[3], 'oblačno'], [[45, 48], 'megla'],
  [[51, 53, 55, 56, 57], 'rosenje'], [[61, 63, 65, 66, 67], 'dež'], [[71, 73, 75, 77], 'sneženje'],
  [[80, 81, 82], 'plohe'], [[85, 86], 'snežne plohe'], [[95, 96, 99], 'nevihta']
];

export function describeWeather(code) {
  return weatherCodes.find(([codes]) => codes.includes(code))?.[1] ?? 'neznano vreme';
}

export function createOnline({ fetchImpl = fetch } = {}) {
  async function getJson(address) {
    const url = new URL(address);
    if (url.protocol !== 'https:' || !hosts.includes(url.hostname)) throw new BuddyError('Ta spletni vir ni dovoljen.', 403);
    let response;
    try { response = await fetchImpl(url, { headers: { 'User-Agent': userAgent, Accept: 'application/json' }, signal: AbortSignal.timeout(10000) }); }
    catch { throw new BuddyError('Spletni vir ni dosegljiv. Preveri internetno povezavo.', 502); }
    // A redirect may only stay on an allowed host.
    if (response.url && !hosts.includes(new URL(response.url).hostname)) throw new BuddyError('Spletni vir je preusmeril drugam; odgovor je zavrnjen.', 502);
    if (!response.ok) throw new BuddyError('Spletni vir je vrnil napako.', 502);
    let size = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > 512 * 1024) { await response.body.cancel().catch(() => {}); throw new BuddyError('Odgovor spletnega vira je prevelik.', 502); }
      chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new BuddyError('Spletni vir je vrnil neveljaven odgovor.', 502); }
  }

  return {
    async weather(place) {
      const found = await getJson(`https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({ name: place, count: '1', language: 'sl', format: 'json' })}`);
      const spot = found.results?.[0];
      if (!spot || typeof spot.latitude !== 'number' || typeof spot.longitude !== 'number') throw new BuddyError(`Kraja »${place}« ne najdem. Poskusi z imenom v imenovalniku, npr. Ljubljana.`, 404);
      const data = await getJson(`https://api.open-meteo.com/v1/forecast?${new URLSearchParams({
        latitude: String(spot.latitude), longitude: String(spot.longitude), timezone: 'auto', forecast_days: '1',
        current: 'temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code',
        daily: 'temperature_2m_max,temperature_2m_min'
      })}`);
      const now = data.current ?? {};
      return {
        place: [spot.name, spot.country].filter(Boolean).join(', '),
        temperature: now.temperature_2m, feelsLike: now.apparent_temperature, humidity: now.relative_humidity_2m,
        wind: now.wind_speed_10m, sky: describeWeather(now.weather_code),
        max: data.daily?.temperature_2m_max?.[0], min: data.daily?.temperature_2m_min?.[0]
      };
    },
    async wiki(topic) {
      const common = { action: 'query', format: 'json', formatversion: '2', prop: 'extracts|info', exintro: '1', explaintext: '1', exchars: '1000', inprop: 'url' };
      // Exact title first (handles redirects); full-text search only as a fallback.
      const exact = await getJson(`https://sl.wikipedia.org/w/api.php?${new URLSearchParams({ ...common, titles: topic, redirects: '1' })}`);
      let page = exact.query?.pages?.find(item => !item.missing && item.extract);
      // Then plain search, then fuzzy search ("Francet~ Prešern~"), because the model
      // sometimes inflects or misspells names.
      const fuzzy = topic.split(/\s+/u).map(word => word.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean).map(word => `${word}~`).join(' ');
      for (const query of [topic, fuzzy]) {
        if (page || !query) break;
        const search = await getJson(`https://sl.wikipedia.org/w/api.php?${new URLSearchParams({ ...common, generator: 'search', gsrsearch: query, gsrlimit: '1' })}`);
        page = search.query?.pages?.find(item => item.extract);
      }
      if (!page) throw new BuddyError(`Na Wikipediji ne najdem ničesar o »${topic}«.`, 404);
      return { title: String(page.title), extract: String(page.extract).slice(0, 1200), url: String(page.fullurl ?? `https://sl.wikipedia.org/wiki/${encodeURIComponent(page.title)}`) };
    }
  };
}
