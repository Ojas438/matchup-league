// Gets real questions and prices from Polymarket's public API. Read-only: no money, no account.
const API = 'https://gamma-api.polymarket.com';
const TOPICS = [['Esports', 'esports', 12, 2], ['Sports', 'sports', 30, 4], ['Culture', 'pop-culture', 15, 2], ['Tech', 'tech', 10, 1], ['Crypto', 'crypto', 8, 1], ['Stocks', 'stocks', 8, 1], ['Weather', 'weather', 10, 1]];
const SKIP_TAGS = ['politics', 'geopolitics', 'elections', 'us-election', 'world', 'middle-east', 'ukraine', 'trump'];
const SKIP_WORDS = /up or down|president|election|senate|congress|\bwar\b|strike|ceasefire|killed|death|\bdie|arrest|nuclear|invade|military|affairs?\b|scandal|divorce|break ?up|pregnan|\bdating\b|\bsex|nude|epstein|assault|overdose|jail|prison/i;

const get = async path => {
  const r = await fetch(API + path, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('Polymarket answered ' + r.status);
  return r.json();
};
const list = v => { try { return Array.isArray(v) ? v : JSON.parse(v || '[]'); } catch { return []; } };
const cents = n => Math.round(n * 1000) / 10;

const tidy = (m, topic) => {
  const o = list(m.outcomes), p = list(m.outcomePrices).map(Number), e = m.events?.[0];
  if (o.length !== 2 || p.length !== 2 || p.some(Number.isNaN)) return null;
  const bid = m.bestBid ?? Math.max(.001, p[0] - .01), ask = m.bestAsk ?? Math.min(.999, p[0] + .01);
  return { id: String(m.id), t: topic, q: m.question, ev: String(e?.id ?? m.id), o, p: p.map(cents), bid: cents(bid), ask: cents(ask),
    chg: cents(m.oneDayPriceChange ?? 0), end: Date.parse(m.gameStartTime ? m.gameStartTime.replace(' ', 'T').replace(/\+00$/, 'Z') : m.endDate), game: !!m.gameStartTime, closed: !!m.closed };
};

const topic = async ([label, slug, max, pages]) => {
  const tag = await get('/tags/slug/' + slug), now = Date.now();
  const q = new URLSearchParams({ tag_id: tag.id, closed: 'false', order: 'volume24hr', ascending: 'false', limit: '100', include_tag: 'true',
    end_date_min: new Date(now + 18e5).toISOString(), end_date_max: new Date(now + 7 * 864e5).toISOString() });
  const best = new Map();
  const got = await Promise.allSettled([...Array(pages)].map((_, i) => get('/markets?' + q + '&offset=' + i * 100)));
  if (got[0].status === 'rejected') throw got[0].reason;
  for (const raw of got.flatMap(g => g.value || [])) {
    const title = raw.events?.[0]?.title || '';
    if (SKIP_WORDS.test(raw.question + ' ' + title) || (raw.tags || []).some(t => SKIP_TAGS.includes(t.slug))) continue;
    const m = tidy(raw, label);
    if (!m || !(m.end > now) || m.p[0] < 4 || m.p[0] > 96 || m.ask - m.bid > 5 || m.ask <= m.bid) continue;
    // One question per event, and for games that's the main "who wins" one.
    if (!best.has(m.ev) || (raw.question === title && best.get(m.ev).q !== title)) best.set(m.ev, m);
  }
  return [...best.values()].slice(0, max);
};

export default async function handler(req, res) {
  try {
    const ids = [...new Set(String(req.query.ids || '').split(',').filter(x => /^\d{1,12}$/.test(x)))].slice(0, 120);
    if (ids.length) {
      const found = new Map(), jobs = [];
      for (let i = 0; i < ids.length; i += 40) for (const closed of ['false', 'true'])
        jobs.push(get('/markets?' + ids.slice(i, i + 40).map(x => 'id=' + x).join('&') + `&closed=${closed}&limit=40`));
      for (const r of await Promise.allSettled(jobs)) if (r.status === 'fulfilled') for (const raw of r.value) { const m = tidy(raw); if (m) found.set(m.id, m); }
      const gone = ids.filter(x => !found.has(x));
      for (const r of await Promise.allSettled(gone.map(x => get('/markets/' + x)))) if (r.status === 'fulfilled') { const m = tidy(r.value); if (m) found.set(m.id, m); }
      res.setHeader('Cache-Control', 's-maxage=30');
      return res.status(200).json([...found.values()]);
    }
    const r = await Promise.allSettled(TOPICS.map(topic)), ok = r.filter(x => x.status === 'fulfilled');
    if (!ok.length) throw r[0].reason;
    const seen = new Set(), all = ok.flatMap(x => x.value).filter(m => !seen.has(m.ev) && seen.add(m.ev));
    res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=120');
    res.status(200).json(all);
  } catch (e) {
    res.status(502).json({ error: String(e.message || e) });
  }
}
