// Shows what rent-a-render is doing and what it has done. state.json holds the runs, every moment of them is worked out here, so the past can be played again.
import { Globe, FLIGHT, clamp, wrap } from './globe.js';
import { Timeline } from './timeline.js';

export const german = (document.documentElement.dataset.lang || navigator.language || 'en').toLowerCase().startsWith('de'), t = (en, de) => german ? de : en;   // data-lang on <html> fixes the language
const LOCALE = german ? 'de-DE' : 'en-US', DEMO = new URLSearchParams(location.search).has('demo'), calm = matchMedia('(prefers-reduced-motion: reduce)');
const PRICES = { 'RTX 5090': [7000, 7700], 'RTX 4090': [3300, 3000], 'RTX 5080': [1900, 1900] };                // USD and EUR, December 2026. New, only the RTX 4090 used
const WORDS = german ? ['keine', 'eine', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun', 'zehn', 'elf', 'zwölf'] : ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

export const $ = s => document.querySelector(s), sum = (l, f) => l.reduce((s, x) => s + f(x), 0), cap = s => s[0].toUpperCase() + s.slice(1);
export const number = (n, k = 0) => n.toLocaleString(LOCALE, { minimumFractionDigits: k, maximumFractionDigits: k }), word = n => WORDS[n] ?? number(n);
export const money = usd => { const v = usd * (raw.eur ?? 1); return raw.eur ? v > 0 && v < .995 ? `${Math.max(1, Math.round(v * 100))} Cent` : `${number(v, 2)} €` : german ? `${number(v, 2)} $` : `$${number(v, 2)}`; };
const big = n => raw.eur ? `${number(n)} €` : german ? `${number(n)} $` : `$${number(n)}`, price = card => PRICES[card]?.[raw.eur ? 1 : 0] ?? 0;
const today = s => new Date(s * 1000).toDateString() === new Date().toDateString();
const hours = (s, exact) => new Date(s * 1000).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit', ...(exact && { second: '2-digit' }) });
export const clock = (s, exact) => (today(s) ? '' : new Date(s * 1000).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' }) + ', ') + hours(s, exact);
export const span = s => s < 55 ? t(`${Math.max(1, Math.round(s))} seconds`, `${Math.max(1, Math.round(s))} Sekunden`) : s < 5400 ? (m => t(`${m} minute${m > 1 ? 's' : ''}`, `${m} Minute${m > 1 ? 'n' : ''}`))(Math.round(s / 60)) : t(`${number(s / 3600, 1)} hours`, `${number(s / 3600, 1)} Stunden`);
const frames = n => t(`${number(n)} frame${n === 1 ? '' : 's'}`, `${number(n)} Bild${n === 1 ? '' : 'er'}`);

export let raw, now;                            // the last answer, and the moment shown
let loaded = 0, lost = null, when = null, playing = false, speed = 60, extra = {}, globe, demo, cities = [], places = {}, home = null, homeName = '';
let days = [], day = -1, focus = null, over = null, picked = null, held = false, resting = null, tour = 0, spots = new Map(), cards = [], area = {}, text = new Map();

// ---------------------------------------------------------------- small helpers for the page
export const write = (e, s) => { if (e.textContent !== s) e.textContent = s; };
export const make = html => { const e = document.createElement('template'); e.innerHTML = html; return e.content.firstElementChild; };           // fixed building blocks only, texts always go through write()
export const el = (tag, s, cls) => { const e = document.createElement(tag); e.textContent = s ?? ''; if (cls) e.className = cls; return e; };
/** Keeps the elements that are already there, so that nothing flickers. */
export function sync(box, data, id, build, fill) {
  const old = new Map([...box.children].map(k => [k.dataset.id, k]));
  data.forEach((x, i) => { const n = String(id(x)), k = old.get(n) ?? build(x); old.delete(n); k.dataset.id = n; fill(k, x); if (box.children[i] !== k) box.insertBefore(k, box.children[i] ?? null); });
  old.forEach(k => k.remove());
}
/** A bar of 60 strokes from parts like ['full', 0, 24]. */
export function strokes(svg, parts) {
  parts.forEach(([name, a, b], n) => { let d = '', p = svg.children[n] ?? svg.appendChild(document.createElementNS(svg.namespaceURI, 'path')); for (let i = a; i < b; i++) d += `M${i * 5 + 1} 0v14`; if (p.getAttribute('d') !== d) p.setAttribute('d', d); if (p.getAttribute('class') !== name) p.setAttribute('class', name); });
}
export const part = (n, of, count = 60) => n > 0 ? clamp(Math.round(n / of * count), 1, count) : 0;
export const BAR = '<svg class="strokes" viewBox="0 0 300 14" preserveAspectRatio="none" role="img"></svg>';
export function sheet(...content) { const s = $('#sheet'); s.lastElementChild.replaceChildren(...content); if (!s.open) s.showModal(); s.scrollTop = 0; }
export const list = rows => { const l = document.createElement('ol'); for (const [time, s] of rows) { const r = make('<li><time></time><span></span></li>'); r.firstChild.textContent = clock(time); r.lastChild.textContent = s; l.append(r); } return l; };

// ---------------------------------------------------------------- where a machine stands and what it is
const flag = code => [...code].map(c => String.fromCodePoint(0x1F1A5 + c.charCodeAt(0))).join('');
export function where(m) {
  const key = m.place + (m.at?.city ?? ''); if (text.has(key)) return text.get(key);
  const parts = (m.place || '').split(',').map(s => s.trim()).filter(Boolean), last = parts.at(-1) ?? '', code = last.length === 2 ? last.toUpperCase() : Object.keys(places).find(c => places[c].en === last), land = places[code];
  let w = { name: last || t('unknown place', 'Ort unbekannt'), in: t('somewhere', 'irgendwo'), flag: '', lat: null, lon: null };
  if (land) {
    const region = parts.length > 1 ? land.regions?.[parts[0]] : null, country = t(land.en, land.de), name = region ? t(parts[0], region.de) : country, spot = region ?? land;
    w = { name, country, flag: flag(code), in: german ? !region && land.in || `in ${name}` : `in ${/^(United|Netherlands|Philippines|Czech R|Dominican R)/.test(name) ? 'the ' : ''}${name}`, lat: m.at?.lat ?? spot.at[0], lon: m.at?.lon ?? spot.at[1], area: spot.area, exact: m.at?.lat != null };
  }
  text.set(key, w); return w;
}
const town = m => m.at?.city && (german && cities.find(c => c[0] === m.at.city)?.[4] || m.at.city);
const chip = cpu => (cpu ?? '').replace(/[™®]|\(R\)|\(TM\)/g, '').replace(/^(AMD|Intel) |^\d+th Gen /g, '').replace(/^\d+th Gen /, '').replace(/ \d+-Cores?( Emb)?( Processor)?$| Processor$/, '').trim();
const kind = h => !h ? '' : h.datacenter ? 'center' : /EPYC|Xeon|Threadripper PRO/i.test(h.cpu ?? '') || h.cards > 3 ? 'server' : 'pc';
const withCards = (en, de, n) => t(`${en} with ${word(n)} card${n > 1 ? 's' : ''}`, `${de} mit ${n > 1 ? word(n) + ' Karten' : 'einer Karte'}`);
export const machine = h => { const k = kind(h); return k === 'center' ? t('data center', 'Rechenzentrum') : k === 'pc' ? withCards('PC', 'PC', h.cards) : k ? withCards('server', 'Server', h.cards) : ''; };

// ---------------------------------------------------------------- any moment, worked out from the runs
function snapshot(T) {
  const runs = raw.runs.filter(r => r.start <= T).map(r => {
    const over = r.end != null && r.end <= T, run = { ...r, over };
    run.machines = r.machines.filter(m => m.rented <= T).map(m => {
      const done = m.done.filter(c => c[0] <= T), left = m.left != null && m.left <= T ? m.left : over ? r.end : null, order = left == null && m.tasks?.filter(x => x[0] <= T).at(-1);
      return { ...m, run, done, left, task: order && !done.some(c => c[4] === order[1]) ? order : null, unsure: over && m.left == null && ['lost', 'unclean'].includes(r.result), frames: sum(done, c => c[1]), state: left != null ? 'gone' : m.ready != null && m.ready <= T ? 'rendering' : 'starting', cost: m.usd * Math.max(0, (left ?? T) - m.rented) / 3600 + (done.at(-1)?.[3] ?? m.fee ?? 0) };
    });
    run.done = Math.min(r.frames, sum(run.machines, m => m.frames)); run.cost = over && r.usd != null ? r.usd : sum(run.machines, m => m.cost);
    if (!over) Object.assign(run, pace(run, T));
    const back = new Set(run.machines.flatMap(m => m.done.map(c => c[4]))), work = new Set(run.machines.map(m => m.task?.[1]));
    if (r.machines.some(m => m.tasks?.length)) run.reel = Array.from({ length: r.chunks }, (_, n) => ({ n, state: back.has(n) ? 'done' : work.has(n) ? 'work' : '' }));     // older notes do not say which chunk it was
    return run;
  });
  const shown = new Set(days[day]?.runs.map(r => r.id)), here = runs.filter(r => shown.has(r.id)), all = here.flatMap(r => r.machines);
  return { time: T, live: when == null, runs: here, cost: sum(runs, r => r.cost), machines: all.filter(m => m.left == null), gone: all.filter(m => m.left != null) };
}
/** Speed from the last clips of every machine, and how far the clips in progress probably are. */
function pace(run, T) {
  const middle = l => [...l].sort((a, b) => a - b)[l.length >> 1], steps = m => m.done.map((c, i) => (c[0] - (i ? m.done[i - 1][0] : m.ready ?? m.rented)) / Math.max(1, c[1])), firsts = run.machines.filter(m => m.done.length).map(m => steps(m)[0]);
  const missing = run.frames - run.done, chunk = run.frames / Math.max(1, run.chunks); let speed = 0, busy = 0;
  if (!firsts.length) return { rate: null, rest: null, busy: 0 };
  for (const m of run.machines.filter(m => m.state === 'rendering').sort((a, b) => (a.done.at(-1)?.[0] ?? a.ready) - (b.done.at(-1)?.[0] ?? b.ready)).slice(0, Math.max(1, Math.ceil(missing / chunk)))) { const s = middle(steps(m).slice(-3).concat(m.done.length ? [] : firsts)) || 1; speed += 1 / s; busy += Math.min(.95 * chunk, (T - (m.done.at(-1)?.[0] ?? m.ready)) / s); }
  return { rate: speed ? Math.round(speed * 60) : null, busy: Math.min(missing, Math.round(busy)), rest: speed && missing ? Math.max(5, (missing - busy) / speed) : null };
}

const WHY = [['does not start in time', 'did not start in time', 'startete nicht rechtzeitig'], ['network too slow', 'has a slow network', 'hat eine zu langsame Leitung'], ['too slow', 'renders too slowly', 'rechnet zu langsam'], ['takes too long', 'took too long to load Blender', 'brauchte zu lange, um Blender zu laden'], ['setup failed', 'could not build the scene', 'konnte die Szene nicht aufbauen'], ['rendering failed', 'failed while rendering', 'brach beim Rendern ab'], ['could not fetch', 'did not hand over its clip', 'gab ihr Ergebnis nicht heraus']];
const why = m => (w => t(w?.[1] ?? 'dropped out', w?.[2] ?? 'ist ausgefallen'))(WHY.find(w => m.why === w[0]));
let told = { raw: null, all: [] };
function events() {
  if (told.raw === raw) return told.all;
  const all = [...(extra.events?.(raw) ?? [])], add = (time, s, id) => all.push([time, s, id]);
  for (const r of days[day]?.runs ?? []) {
    const job = t(`“${r.job}”`, `„${r.job}“`); let ready = 0;
    add(r.start, t(`${job} starts: ${frames(r.frames)}.`, `${job} startet: ${frames(r.frames)}.`));
    for (const m of r.machines) {
      const w = where(m);
      add(m.rented, t(`An ${m.card} ${w.in} is rented for ${job}.`, `${cap(w.in)} ist eine ${m.card} für ${job} gemietet.`), m.id);
      if (m.ready) add(m.ready, t(`The ${m.card} ${w.in} is ready after ${span(m.ready - m.rented)}.`, `Die ${m.card} ${w.in} ist nach ${span(m.ready - m.rented)} startklar.`), m.id);
      for (const [time, n] of m.done) add(time, t(`The ${m.card} ${w.in} delivers ${frames(n)} for ${job}.`, `Die ${m.card} ${w.in} liefert ${frames(n)} für ${job}.`), m.id);
      if (m.why) add(m.left, t(`The ${m.card} ${w.in} ${why(m)}.`, `Die ${m.card} ${w.in} ${why(m)}.`), m.id);
    }
    if (r.end) add(r.end, r.result === 'complete' ? t(`${job} is complete: ${frames(r.frames)} for ${money(r.usd ?? 0)}.`, `${job} ist fertig: ${frames(r.frames)} für ${money(r.usd ?? 0)}.`) : r.result === 'lost' || r.result === 'unclean' ? t(`${job} broke off. Machines may still be running, please look at Vast.ai.`, `${job} ist abgebrochen. Vielleicht laufen noch Rechner, bitte bei Vast.ai nachsehen.`) : t(`${job} stopped before it was complete.`, `${job} hörte auf, bevor alles fertig war.`));
  }
  told = { raw, all: all.sort((a, b) => a[0] - b[0]) }; return told.all;
}

// ---------------------------------------------------------------- the parts of the page
const same = m => m.host?.id ?? `${m.card}${m.place}${m.usd}`, different = l => [...new Map(l.map(m => [same(m), m])).values()];
export function rendering() {                   // what is rendering at the moment shown, null if nothing is
  const m = now.machines, worth = sum(m, x => price(x.card)), n = m.length; if (!n) return null;
  const cards = t(`${word(n)} graphics card${n > 1 ? 's' : ''}`, `${word(n)} Grafikkarte${n > 1 ? 'n' : ''}`), value = worth ? t(` worth <u>${big(worth)}</u>`, ` im Wert von <u>${big(worth)}</u>`) : '', rate = money(sum(m, x => x.usd)), on = m.some(x => x.state === 'rendering');
  return now.live ? t(`${cap(cards)}${value} ${n > 1 ? 'are' : 'is'} ${on ? 'rendering' : 'starting'} for you, for ${rate} an hour.`, `Gerade ${on ? 'rechne' : 'starte'}${n > 1 ? 'n' : 't'} ${cards}${value} für\u00a0uns, für\u00a0${rate.replace(' ', '\u00a0')} je\u00a0Stunde.`)
    : t(`At ${hours(now.time)}, ${cards}${value} ${n > 1 ? 'were' : 'was'} ${on ? 'rendering' : 'starting'}.`, `Um\u00a0${hours(now.time)} ${on ? 'rechnete' : 'startete'}${n > 1 ? 'n' : ''} ${cards}${value}.`);
}
export function record() {                      // what all of them have done so far
  const used = different(now.gone.concat(now.machines).filter(m => m.frames)), lands = new Set(used.map(m => where(m).country)).size, worth = sum(used, m => price(m.card)), n = used.length; if (!n) return null;
  return { cards: n, lands, worth: big(worth), frames: frames(sum(now.runs, r => r.done)), cost: money(sum(now.runs, r => r.cost)) };
}
function headline() {
  const r = record(), h = rendering(), custom = extra.headline?.(now);
  const [a, b] = custom ?? [h ?? (r ? t(`<u>${cap(word(r.cards))} graphics card${r.cards > 1 ? 's' : ''}</u> ${r.lands > 1 ? `in ${word(r.lands)} countries ` : ''}rendered ${r.frames} for you.`, `<u>${cap(word(r.cards))} Grafikkarte${r.cards > 1 ? 'n' : ''}</u> ${r.lands > 1 ? `aus ${word(r.lands)} Ländern ` : ''}haben ${r.frames} gerechnet.`) : t('Nothing has been rendered yet.', 'Noch wurde nichts gerendert.')),
    r ? t(`That cost ${h ? `${r.cost} so far` : r.cost}. Buying the cards would cost about ${r.worth}.`, `Das kostete ${h ? 'bisher ' : ''}${r.cost}. Die Karten zu kaufen, würde rund ${r.worth} kosten.`) : h ? '' : t('Start a render, and the machines appear here.', 'Starte ein Rendering, dann erscheinen hier die Rechner.')];
  if (headline.old !== a) $('#headline').innerHTML = headline.old = a;
  write($('#next'), b);
}

const outcome = r => !r.over ? r.done >= r.frames ? t('finishing', 'wird zusammengesetzt') : r.rest == null ? r.machines.length ? t('machines are starting', 'Rechner starten') : t('renting machines', 'mietet Rechner') : r.rest < 45 ? t('almost done', 'gleich fertig') : t(`about ${span(r.rest)} left`, `noch etwa ${span(r.rest)}`)
  : r.result === 'complete' ? t(`${frames(r.frames)} for ${money(r.cost)}`, `${frames(r.frames)} für ${money(r.cost)}`) : r.result === 'unclean' || r.result === 'lost' && r.machines.some(m => m.unsure) ? t('broke off, please check Vast.ai', 'abgebrochen, bitte Vast.ai prüfen') : `${{ lost: t('broke off', 'abgebrochen'), stopped: t('stopped', 'angehalten') }[r.result] ?? t('incomplete', 'unvollständig')}, ${number(r.done)} / ${number(r.frames)}`;
/** The runs in a list, active ones with their progress. Playing one again is a click away. */
export function runs(box, most) {
  const on = now.runs.filter(r => !r.over), done = now.runs.filter(r => r.over).sort((a, b) => b.end - a.end).slice(0, Math.max(0, most - on.length));
  sync(box, [...on, ...done], r => r.id + r.over, r => { const e = make(`<li><button><b></b><span class="rest"></span></button>${r.over ? '' : BAR + '<span class="small"></span>'}<div class="reel"></div></li>`); e.firstChild.onclick = () => replay(r.id); e.firstChild.title = t('Play this run again', 'Diesen Lauf noch einmal abspielen'); return e; }, (e, r) => {
    e.classList.toggle('past', r.over); write(e.querySelector('b'), r.job); write(e.querySelector('.rest'), outcome(r));
    const box = e.lastChild; box.hidden = !r.reel || r.over && (on.length > 0 || r !== done[0]);                    // when nothing is rendering, the last run stays on view
    if (!box.hidden) { box.dataset.run = r.id; box.style.setProperty('--across', Math.max(on.length > 1 ? 12 : 7, Math.ceil(Math.sqrt(r.chunks * 2.2)))); sync(box, r.reel, x => x.n, () => el('i'), (k, x) => develop(k, r.id, x.n, air.some(f => f.run === r.id && f.n === x.n) ? 'work' : x.state)); }
    if (r.over) return;
    const a = part(r.done, r.frames), b = Math.max(a, part(r.done + (r.busy ?? 0), r.frames)); strokes(e.querySelector('svg'), [['active', 0, a], ['work', a, b], ['open', b, 60]]);
    const s = t(`${number(r.done)} of ${number(r.frames)} frames`, `${number(r.done)} von ${number(r.frames)} Bildern`); e.querySelector('svg').setAttribute('aria-label', s); write(e.querySelector('.small'), s + (r.rate ? t(`, ${number(r.rate)} per minute`, `, ${number(r.rate)} je Minute`) : ''));
  });
}

/** One field of the reel. Its picture is fetched once the chunk is back. */
function develop(field, run, n, state) {
  if (field.className !== state) field.className = state;
  if (state === 'done' && !field.dataset.asked) { field.dataset.asked = 1; field.append(picture(run, n)); }
}
function picture(run, n) { const i = make('<img alt="">'); i.onerror = () => i.remove(); i.src = demo ? demo.picture(n) : `previews/${run}/${n}.jpg`; return i; }
const which = ([, , n, a, b]) => b - a + 1 > n ? frames(n) : a === b ? t(`frame ${a}`, `Bild ${a}`) : t(`frames ${a} to ${b}`, `Bild ${a} bis ${b}`);         // single stills lie far apart

const wide = () => innerWidth > 1100;
function strip() {
  const e = $('#strip'), rem = parseFloat(getComputedStyle(document.documentElement).fontSize), room = wide() ? Math.max(4, Math.floor((innerWidth - 4 * rem) / (8.4 * rem))) : 99;
  const east = (a, b) => (where(a).lon ?? 999) - (where(b).lon ?? 999) || (a.id > b.id ? 1 : -1);                                             // America on the left, Asia on the right: the lines hardly cross
  let l = [...now.machines].sort(east); const idle = !l.length;
  if (idle) l = [...now.gone].filter(m => m.frames).sort((a, b) => b.frames - a.frames).slice(0, wide() ? Math.min(8, room) : 12);                        // nobody is rendering: the most diligent cards
  e.classList.toggle('dense', wide() && l.length > room); e.classList.toggle('idle', idle);
  sync(e, l, m => m.id, m => {
    const k = make(`<li><button>${PRICES[m.card] ? `<img src="cards/${m.card.toLowerCase().replace(' ', '-')}.webp" alt="" width="744" height="300">` : '<span class="blank"></span>'}<span class="head"><b></b><i></i></span><span class="where"></span><span class="what"></span><span class="job"></span><span class="count"></span><span class="load"></span></button></li>`);
    k.firstChild.onclick = () => pick(k.dataset.id); k.onpointerenter = () => { over = k.dataset.id; aim(k.dataset.id); }; k.onpointerleave = () => { over = null; tour = 2; };
    return k;
  }, (k, m) => {
    const w = where(m), q = s => k.querySelector(s), c = price(m.card), wait = now.time - m.rented;
    if (q('.blank')) write(q('.blank'), m.card);
    write(q('b'), m.card); write(q('i'), c ? big(c) : ''); write(q('.where'), `${w.flag} ${w.name}`); write(q('.what'), m.host ? cap(machine(m.host)) : ''); write(q('.job'), m.run.job);
    write(q('.count'), m.state === 'starting' ? t(`starting for ${Math.round(wait)} s`, `startet seit ${Math.round(wait)} s`) : m.task ? which(m.task) : m.frames ? `${frames(m.frames)}${idle ? '' : t(`, ${number(m.done.at(-1)[2], 2)} s each`, `, je ${number(m.done.at(-1)[2], 2)} s`)}` : t('first clip running', 'erstes Paket läuft'));
    write(q('.load'), !idle && now.live && m.load != null && m.state === 'rendering' ? `${Math.round(m.load)} %, ${Math.round(m.temp ?? 0)} °C` : ''); k.firstChild.title = `${m.card}, ${town(m) ?? w.name}, ${t(`${money(m.usd)} an hour`, `${money(m.usd)} je Stunde`)}`;
  });
}

function card() {
  const e = $('#card'), m = picked && [...now.machines, ...now.gone].find(m => m.id === picked);
  if (e.hidden !== !m) { e.hidden = !m; document.body.classList.toggle('open', !!m); }
  if (!m) { card.old = ''; return; }
  const w = where(m), h = m.host, k = kind(h), c = price(m.card), far = home && w.lat != null ? Math.round(distance(w, home) / 10) * 10 : 0, rows = [];
  rows.push([t('Place', 'Ort'), [town(m), town(m) === w.name ? '' : w.name, w.country === w.name ? '' : w.country].filter(Boolean).join(', ') + (far > 50 ? t(`, ${number(far)} km from ${homeName}`, `, ${number(far)} km von ${homeName}`) : '') + '.' + (w.exact ? t(' Judging by its IP address, so only roughly.', ' Laut IP-Adresse, also nur ungefähr.') : t(' Vast.ai does not say it any more exactly.', ' Genauer nennt Vast.ai es nicht.'))]);
  if (m.at?.tz) rows.push([t('Local time', 'Ortszeit'), new Date(now.time * 1000).toLocaleTimeString(LOCALE, { timeZone: m.at.tz, hour: '2-digit', minute: '2-digit' })]);
  if (h) {
    rows.push([t('Host', 'Anbieter'), { center: t('A data center that Vast.ai has certified.', 'Ein von Vast.ai geprüftes Rechenzentrum.'), server: t('A server, but not in a certified data center. Probably a small provider.', 'Ein Server, aber in keinem geprüften Rechenzentrum. Vermutlich ein kleiner Anbieter.'), pc: t('An ordinary PC, probably somebody’s own.', 'Ein gewöhnlicher PC, vermutlich von einer Privatperson.') }[k] + (h.guessed ? t(' Matched afterwards by card, place and price.', ' Nachträglich zugeordnet über Karte, Ort und Preis.') : '')]);
    rows.push([t('Computer', 'Rechner'), [t(`${h.cards} graphics card${h.cards > 1 ? 's' : ''}`, `${h.cards} Grafikkarte${h.cards > 1 ? 'n' : ''}`), chip(h.cpu), h.board && t(`${h.board.trim()} board`, `Mainboard ${h.board.trim()}`), h.ram && t(`${number(h.ram)} GB of memory for us`, `${number(h.ram)} GB Speicher für uns`)].filter(Boolean).join(', ')]);
    rows.push([t('Network', 'Leitung'), t(`${number(h.down)} Mbit/s down, ${number(h.up)} up`, `${number(h.down)} Mbit/s herunter, ${number(h.up)} hinauf`) + (m.at?.isp ? t(`, by ${m.at.isp}`, `, über ${m.at.isp}`) : '')]);
    if (h.reliability) rows.push([t('Reliability', 'Zuverlässigkeit'), t(`${number(h.reliability * 100, 1)} %, says Vast.ai`, `${number(h.reliability * 100, 1)} %, sagt Vast.ai`)]);
  } else rows.push([t('Host', 'Anbieter'), t('Not recorded. From the next run on, it is.', 'Wurde nicht mitgeschrieben. Ab dem nächsten Lauf steht es hier.')]);
  rows.push([t('Work', 'Arbeit'), m.frames ? t(`${frames(m.frames)} for “${m.run.job}”, ${number(m.done.at(-1)[2], 2)} s each`, `${frames(m.frames)} für „${m.run.job}“, je ${number(m.done.at(-1)[2], 2)} s`) : m.why ? cap(why(m)) + '.' : t('Nothing delivered yet.', 'Noch nichts geliefert.')]);
  if (now.live && m.load != null && m.left == null) rows.push([t('Right now', 'Gerade'), t(`${Math.round(m.load)} % busy, ${Math.round(m.temp ?? 0)} °C`, `${Math.round(m.load)} % ausgelastet, ${Math.round(m.temp ?? 0)} °C`)]);
  rows.push([t('Rented', 'Gemietet'), t(`at ${clock(m.rented)}`, `um ${clock(m.rented)}`) + (m.ready ? t(`, ready after ${span(m.ready - m.rented)}`, `, startklar nach ${span(m.ready - m.rented)}`) : '') + (m.unsure ? t('. Whether it was returned is not known, please look at Vast.ai.', '. Ob er zurückgegeben wurde, ist nicht bekannt, bitte bei Vast.ai nachsehen.') : m.left ? t(`, returned at ${hours(m.left)}`, `, zurückgegeben um ${hours(m.left)}`) : '')]);
  rows.push([t('Cost', 'Miete'), t(`${money(m.usd)} an hour, ${m.unsure ? 'at least ' : ''}${money(m.cost)}${m.left ? ' in total' : ' so far'}`, `${money(m.usd)} je Stunde, ${m.unsure ? 'mindestens' : m.left ? 'zusammen' : 'bisher'} ${money(m.cost)}`)]);
  const form = JSON.stringify([m.id, rows]); if (form === card.old) return;
  const fresh = !card.old.startsWith(`["${m.id}"`); card.old = form;
  const close = el('button', t('Close', 'Schließen'), 'close'), dl = document.createElement('dl'); close.onclick = () => pick(null);
  for (const [a, b] of rows) dl.append(el('dt', a), el('dd', b));
  e.replaceChildren(close, ...(PRICES[m.card] ? [make(`<img src="cards/${m.card.toLowerCase().replace(' ', '-')}.webp" alt="" width="744" height="300">`)] : []), el('h2', m.card), el('p', [c && t(`costs about ${big(c)} to buy`, `kostet rund ${big(c)}`), machine(h)].filter(Boolean).join(', '), 'small'), dl);
  if (fresh) e.scrollTop = 0;
}
card.old = '';
const distance = (a, b) => { const r = Math.PI / 180, s = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lon - a.lon) * r / 2) ** 2; return 12742 * Math.asin(Math.sqrt(s)); };

function fresh() {
  const e = $('#fresh'); if (!raw) { write(e, lost ? t('The monitor does not answer.', 'Der Monitor antwortet nicht.') : ''); return; }
  const stale = old(); e.classList.toggle('old', !!lost || stale && raw.runs.some(r => !r.end));
  write(e, lost ? t(`The monitor does not answer, as of ${clock(raw.now)}`, `Der Monitor antwortet nicht, Stand ${clock(raw.now)} Uhr`) : when != null ? t(`Looking back, ${clock(when)}`, `Rückblick, ${clock(when)} Uhr`) : stale ? t(`As of ${clock(raw.now)}`, `Stand ${clock(raw.now)} Uhr`) : t(`Live, ${hours(raw.now, true)}`, `Live, ${hours(raw.now, true)} Uhr`));
}

// ---------------------------------------------------------------- timeline
let line, hinted = false;                       // hinted: the pointer is on a bar, the line above says what it is
const old = () => !DEMO && Date.now() / 1000 - raw.now > 150, moment = () => when ?? (old() || lost ? raw.now : raw.now + (performance.now() - loaded) / 1000);
function sessions() {                           // runs with less than an hour and a half between them belong together
  const l = [], last = when == null && day === days.length - 1;
  for (const r of [...raw.runs].sort((a, b) => a.start - b.start)) { const s = l.at(-1), end = r.end ?? raw.now; if (s && r.start - s.to < 5400) { s.runs.push(r); s.to = Math.max(s.to, end); } else l.push({ runs: [r], from: r.start, to: end }); }
  days = l; if (last || day >= l.length) day = l.length - 1;
}
function plan() {
  const s = days[day], e = $('#time'); e.hidden = !s; if (!s) return;
  const on = s.runs.some(r => !r.end), end = on ? Math.max(s.to, moment()) : s.to, pad = (end - s.from) * .012 + 5;
  line.plan(s.runs, s.from - pad, end + (on ? (end - s.from) * .06 + 30 : pad), end);
  const d = $('#session'), date = new Date(s.from * 1000); d.firstChild.disabled = day <= 0; d.lastChild.disabled = day >= days.length - 1; d.classList.toggle('single', days.length < 2);
  write(d.children[1], today(s.from) ? t('Today', 'Heute') : date.toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short' }));
}
function drawLine() {
  if (!days[day] || !line) return;
  line.draw(now.time, over ?? picked ?? null); const c = $('#line'); c.setAttribute('aria-valuemin', Math.round(line.from)); c.setAttribute('aria-valuemax', Math.round(line.to)); c.setAttribute('aria-valuenow', Math.round(now.time)); c.setAttribute('aria-valuetext', clock(now.time));
}
function news() {
  const all = events(); let i = all.length - 1; while (i >= 0 && all[i][0] > now.time) i--;
  const e = $('#news'), latest = all[i]; if (!e.firstChild) e.append(el('time'), el('span'));
  if (!hinted) { write(e.firstChild, latest ? hours(latest[0]) : ''); write(e.lastChild, latest?.[1] ?? ''); }
  const p = $('#play'), label = playing ? t('Pause', 'Pause') : t('Play again', 'Noch einmal abspielen'); if (p.title !== label) { p.title = label; p.setAttribute('aria-label', label); p.className = playing ? 'on' : ''; }
}
/** Shows another moment. null is live. */
function go(T) {
  const s = days[day]; if (T != null) { T = clamp(T, s.from, s.to); if (T >= s.to - 1 && day === days.length - 1) T = null; }
  when = T; if (when == null && playing) playing = false; show();
}
/** Seconds of a session in which something was rendering. Playing it again skips the rest. */
function busy(s) { let to = 0; return sum([...s.runs].sort((a, b) => a.start - b.start), r => { const end = r.end ?? raw.now, more = Math.max(0, end - Math.max(r.start, to)); to = Math.max(to, end); return more; }); }
function play(on = !playing) { const s = days[day]; if (!s) return; if (on && (when == null || when >= s.to - 1)) when = s.from; playing = on; speed = Math.max(6, busy(s) / 55); if (on) { pick(null); if (globe) fly(28, home.lon, 1); } show(); }
function replay(id) { const i = days.findIndex(d => d.runs.some(r => r.id === id)); if (i < 0) return; day = i; when = days[i].runs.find(r => r.id === id).start; play(true); }

// ---------------------------------------------------------------- globe
function points() {
  const count = {}, l = []; spots = new Map();
  const add = (id, w, k, gap, arc) => {
    if (w.lat == null) return;
    const key = `${w.lat},${w.lon}`, n = count[key] = (count[key] ?? -1) + 1, a = n * 2.4, d = gap * Math.sqrt(n);                         // several at one place: next to each other in a spiral
    const p = { id, lat: w.lat, lon: w.lon, kind: k, area: w.area, shift: [d * Math.cos(a), d * Math.sin(a)], arc }; spots.set(id, p); l.push(p);
  };
  for (const m of now.machines) add(m.id, where(m), m.state, 12, true);
  for (const s of extra.points?.(now) ?? []) add(s.id, s, 'server', 12, false);
  for (const m of now.gone) add(m.id, where(m), 'gone', 5, false);
  globe?.set(l, home);
}
const fly = (...to) => { globe?.fly(...to); if (calm.matches) start(); };
const find = id => now.machines.concat(now.gone).find(m => m.id === id);
function aim(id, zoom) { const m = find(id), w = m && where(m); if (!w || w.lat == null) return; focus = { name: w.name, ids: new Set(now.machines.filter(x => where(x).name === w.name).map(x => x.id).concat(id)), lat: w.lat, lon: w.lon }; if (zoom || globe?.zoom < 1.3) fly(zoom ? w.lat : clamp(w.lat * .8, -38, 42), zoom || !home ? w.lon : w.lon + wrap(home.lon - w.lon) / 2, zoom ?? 1); }          // from afar halfway between machine and home, so that both ends of the arc can be seen
function pick(id) {
  const was = picked; picked = id; if (!now) return;
  if (id) { if (when == null && !find(id)) return; aim(id, where(find(id)).exact ? 22 : 4.5); } else if (was) { focus = null; tour = 3; if (globe?.zoom > 1) fly(clamp(globe.lat, -35, 40), globe.lon, 1); }
  card(); measure(); if (id && !wide()) $('#world').scrollIntoView({ behavior: 'smooth' });      // on a phone the details cover the lower half
}
function travel() {                             // live, the globe visits one place after the other, always further east
  const l = [...new Map(now.machines.filter(m => where(m).lat != null).map(m => [where(m).name, m])).values()].sort((a, b) => where(a).lon - where(b).lon);
  if (!l.length || when != null) { focus = null; return; }
  aim((l.find(m => focus && where(m).lon > focus.lon + .01) ?? l[0]).id);
}

const mix = (a, b, k) => a + (b - a) * k, smooth = x => (x = clamp(x, 0, 1), x * x * (3 - 2 * x));
const layout = zoom => { const k = wide() ? smooth((zoom - 1) / .8) : 0; return { x: mix(area.x ?? 0, area.nearX ?? 0, k), y: mix(area.y ?? 0, area.nearY ?? 0, k), r: (area.r ?? 100) * zoom }; };
function measure() {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize), w = $('#world').getBoundingClientRect(), s = $('#strip').getBoundingClientRect(), side = wide() && picked ? $('#card').getBoundingClientRect().width : 0;
  const full = wide() ? { left: 0, top: 0, width: innerWidth, height: s.top + scrollY } : { left: w.left + scrollX, top: w.top + scrollY, width: w.width, height: w.height };
  Object.assign(area, { left: full.left, top: full.top, x: w.left + scrollX + w.width / 2 - full.left, y: w.top + scrollY + w.height / 2 - full.top + (wide() ? .3 * rem : 0), r: Math.max(60, Math.min(w.width / 2 * (wide() ? 1.03 : .9), (w.height + (wide() ? 3 * rem : 0)) / 2)), nearX: (full.width - side) / 2, nearY: (3 * rem + full.height) / 2, base: s.top + scrollY });
  for (const c of [$('#globe'), $('#names')]) Object.assign(c.style, { left: full.left - w.left - scrollX + 'px', top: full.top - w.top - scrollY + 'px', width: full.width + 'px', height: full.height + 'px' });
  if (globe) globe.resize(full.width, full.height);
  Object.assign(area, { origin: { x: w.left + scrollX, y: w.top + scrollY } });
  const strip = $('#strip').getBoundingClientRect(); cards = [...$('#strip').children].filter(k => spots.get(k.dataset.id)?.arc).map(k => { const r = k.getBoundingClientRect(), b = k.firstChild.firstChild.getBoundingClientRect(); return { id: k.dataset.id, first: r.top - strip.top < 4, x: b.left + b.width / 2 + scrollX, left: r.left + scrollX, y: r.top + scrollY, seen: r.right > 8 && r.left < innerWidth - 8 }; });
  for (const side of [-1, 1]) cards.filter(a => (a.x < full.left + area.x ? -1 : 1) === side).sort((a, b) => Math.abs(a.x - area.x) - Math.abs(b.x - area.x)).forEach((a, i, l) => { a.lane = i / Math.max(6, l.length); });
  for (const n of ['width', 'height']) $('#behind').setAttribute(n, document.body[n === 'width' ? 'scrollWidth' : 'scrollHeight']);
  const g = $('#threads g'); while (g.children.length < cards.length) g.append(document.createElementNS('http://www.w3.org/2000/svg', 'path')); while (g.children.length > cards.length) g.lastChild.remove();
}

function threads() {                            // lines from the cards to their places on the globe
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize), room = (wide() ? 1.7 : 1.2) * rem, bend = .6 * rem, m = $('#behind circle');
  m.setAttribute('cx', area.left + globe.at.x); m.setAttribute('cy', area.top + globe.at.y); m.setAttribute('r', globe.at.r);
  cards.forEach((a, i) => {
    const s = spots.get(a.id), o = globe.project(s.lat, s.lon, s.shift), p = $('#threads g').children[i], zx = o.x + area.left, zy = o.y + area.top, first = focus?.ids.has(a.id) || a.id === over;
    const x = a.first ? a.x : a.left - .35 * rem, start = a.first ? `M${x} ${a.y - 3}` : `M${a.left} ${a.y + .6 * rem}H${x}`, y = area.base - .6 * rem - a.lane * room, d = Math.sign(zx - x) || 1, k = x + (zx - x) * .55;
    const way = Math.abs(zx - x) < 3 * bend ? `${start}V${y}C${x} ${y - (y - zy) * .5} ${zx} ${zy + (y - zy) * .5} ${zx} ${zy}` : `${start}V${y + bend}Q${x} ${y} ${x + d * bend} ${y}H${k}C${zx} ${y} ${zx} ${zy + (y - zy) * .55} ${zx} ${zy}`;
    p.setAttribute('d', a.seen ? way : ''); p.setAttribute('class', (first ? 'first' : '') + (o.front ? '' : ' back')); if (o.front) p.removeAttribute('mask'); else p.setAttribute('mask', 'url(#behind)');          // a place on the far side: the line disappears behind the Earth
  });
  const put = (e, o, dx, dy) => { const hide = !o?.front || o.x < 0 || o.y < 0 || o.x > globe.w || o.y > globe.h; e.hidden = hide; if (hide) return; const b = e.offsetWidth, x = o.x + area.left, left = x + dx + b > innerWidth - 12; e.style.transform = `translate(${Math.round(x - area.origin.x + (left ? -dx - b : dx))}px, ${Math.round(o.y + area.top - area.origin.y + dy)}px)`; };
  const id1 = over ?? picked, m1 = id1 && find(id1), w = m1 && where(m1), name = w ? `${m1.card}, ${town(m1) ?? w.name}` : focus ? `${focus.name}${focus.ids.size > 1 ? t(`, ${focus.ids.size} machines`, `, ${focus.ids.size} Rechner`) : ''}` : '';
  const target = w ?? focus, f = target?.lat != null ? globe.project(target.lat, target.lon, w ? spots.get(id1)?.shift : undefined) : null, h = home && globe.project(home.lat, home.lon);
  write($('#tag'), name); put($('#tag'), f, 1.3 * rem, -1.9 * rem); $('#ring').classList.toggle('on', !!w); put($('#ring'), w && f, 0, 0); write($('#home'), homeName); put($('#home'), f?.front && h && Math.hypot(f.x - h.x, f.y - h.y) < 7 * rem ? null : h, 1.3 * rem, -.55 * rem);
}

function names() {                              // cities, once one is close enough
  const c = $('#names'), g = c.getContext('2d'), k = globe.dpr, z = globe.zoom, taken = [];
  if (z < 1.9 && names.empty) return;
  if (c.width !== globe.canvas.width || c.height !== globe.canvas.height) Object.assign(c, { width: globe.canvas.width, height: globe.canvas.height });
  g.setTransform(k, 0, 0, k, 0, 0); g.clearRect(0, 0, globe.w, globe.h); names.empty = z < 1.9; if (names.empty) return;
  const size = clamp(10 + z / 4, 11, 13), least = 7 / z ** 1.75, font = getComputedStyle(document.body).fontFamily; g.font = `600 ${size}px ${font}`; g.textBaseline = 'middle'; g.lineWidth = 3; g.lineJoin = 'round'; g.globalAlpha = smooth((z - 1.9) / .8);
  for (const e of [$('#tag'), $('#home'), $('#brand'), $('#fresh')]) if (!e.hidden) { const r = e.getBoundingClientRect(); taken.push([r.left + scrollX - area.left - 6, r.top + scrollY - area.top - 4, r.right + scrollX - area.left + 6, r.bottom + scrollY - area.top + 4]); }
  for (const [en, lat, lon, people, de] of cities) {
    if (people < least || taken.length > 44) break;
    const p = globe.project(lat, lon); if (!p.front || p.x < 4 || p.y < 8 || p.x > globe.w - 30 || p.y > globe.h - 6) continue;
    const s = german && de || en, box = [p.x - 3, p.y - size * .75, p.x + 9 + g.measureText(s).width, p.y + size * .75];
    if (taken.some(b => b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1])) continue;
    taken.push(box); g.strokeStyle = 'rgba(12,12,14,.85)'; g.fillStyle = '#C9C9CE'; g.strokeText(s, p.x + 6, p.y); g.fillText(s, p.x + 6, p.y); g.beginPath(); g.arc(p.x, p.y, 1.7, 0, 7); g.stroke(); g.fill();
  }
}

// ---------------------------------------------------------------- one after the other
function show() {
  if (!raw) return;
  now = snapshot(moment()); air = air.filter(f => f.time <= now.time || f.e.remove()); plan(); points(); headline(); strip(); news(); fresh(); card();
  if (extra.show) extra.show(now); else { const s = $('#side'); if (!s.firstChild) s.append(el('h2', t('Runs', 'Läufe')), el('ul', '', 'runs')); s.hidden = !now.runs.length; runs(s.lastChild, Math.max(5, 11 - now.runs.filter(r => !r.over).length)); }
  measure(); drawLine();
}
let before = 0, running = false, shown = 0;
function frame(time) {
  if (document.hidden || calm.matches && !playing) { running = false; return; }                                                               // do not draw what nobody sees
  requestAnimationFrame(frame);
  if (time - before < 28) return;               // at most 30 pictures a second
  const dt = Math.min(.1, (time - before) / 1000); before = time;
  if (!now) return;                             // the first answer is still on its way
  if (playing) {
    const from = when, s = days[day]; when += dt * speed;
    if (!s.runs.some(r => r.start <= when && (r.end ?? raw.now) + 3.5 * speed > when)) when = Math.min(s.to, ...s.runs.map(r => r.start).filter(x => x > when));           // first the last pictures land
    for (const x of moves(s.runs)) if (x.time > from && x.time <= when) launch(x);
    if (when >= s.to) { playing = false; when = day === days.length - 1 ? null : s.to; show(); } else if (time - shown > 180) { shown = time; show(); } else { now.time = when; drawLine(); }
  } else if (time - shown > 1000 && now.live && now.machines.length) { shown = time; show(); }
  if (!globe) return;
  if (!held && !over && !picked && !playing && globe.zoom < 1.3 && (tour -= dt) <= 0) { tour = 9; travel(); }
  globe.spin = playing ? 5 * Math.cos((when - days[day].from) / (days[day].to - days[day].from) * 2 * Math.PI) : focus ? .55 : 2.5; paint(dt);
}
function paint(dt) { globe.frame(dt, held, focus?.ids); document.body.classList.toggle('near', globe.zoom > 1.3); threads(); names(); flights(dt); }

// ---------------------------------------------------------------- orders fly out, pictures come home
let air = [];
const moves = runs => runs.flatMap(r => r.machines.flatMap(m => [...(m.tasks ?? []).map(x => ({ time: x[0], id: m.id, text: which(x) })), ...m.done.map(c => ({ time: c[0], id: m.id, run: r.id, n: c[4] }))]));
function launch({ time, id, run, n, text }) {
  const arc = globe?.arcs.get(id); if (!arc) return;
  if (run) globe.send(id);
  if (run && n == null) return;
  const e = run ? picture(run, n) : el('span', text); $('#air').append(e); air.push({ e, arc, time, run, n, t: 0 });
}
function flights(dt) {
  air = air.filter(f => {
    f.t += dt / FLIGHT; const k = smooth(f.t), end = smooth((f.t - 1) * 3), o = globe.along(f.arc, f.run ? k : 1 - k); let x = o.x + area.left, y = o.y + area.top, size = f.run ? mix(.25, 1, k) : 1, seen = o.front ? 1 - end : 0;
    const field = f.run && end && o.front && globe.zoom < 1.3 && document.querySelector(`[data-run="${f.run}"]:not([hidden]) [data-id="${f.n}"]`);
    if (field) { const r = field.getBoundingClientRect(); x = mix(x, r.left + r.width / 2 + scrollX, end); y = mix(y, r.top + r.height / 2 + scrollY, end); size = mix(1, r.width / (f.e.offsetWidth || 1), end); seen = 1; }
    f.e.style.opacity = seen; f.e.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%) scale(${size})`;
    if (end < 1 && f.e.isConnected) return true;
    f.e.remove(); if (field) develop(field, f.run, f.n, 'done'); return false;
  });
}
function start() {
  if (!now) return;
  if (calm.matches && globe && !playing) { globe.spin = 0; paint(99); }                                                                                           // reduced motion: arrive at once
  if (!running && !document.hidden) { running = true; before = performance.now(); requestAnimationFrame(frame); }
}

let seen = null;
async function load() {
  if (document.hidden) return;
  try {
    const answer = DEMO ? demo.state() : await (await fetch('state.json', { cache: 'no-cache', signal: AbortSignal.timeout(8000) })).json();
    if (answer.now !== raw?.now) { raw = answer; loaded = performance.now(); } lost = null;
    if (raw.extra && !extra.show) { extra = await import(new URL(raw.extra, location.href)); extra.start?.(); }
  } catch (e) { if (!lost) console.warn(e.message); lost ??= Date.now(); }
  if (!raw) return fresh();
  sessions();
  const all = moves(raw.runs.filter(r => !r.end || raw.now - r.end < 60)), key = x => x.id + x.time + !!x.run;
  if (when == null && !calm.matches) for (const x of all) if (seen && !seen.has(key(x)) && raw.now - x.time < 30) launch(x);                  // what is new sets out
  seen = new Set(all.map(key)); show(); start();
}

// ---------------------------------------------------------------- hands on
const g = $('#globe'), hands = new Map(); let press = null, spread = 0;
const spot = e => { const r = g.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }, onEarth = ([x, y]) => globe && (globe.zoom > 1.3 || Math.hypot(x - globe.at.x, y - globe.at.y) < globe.at.r * 1.02);
const rest = () => { clearTimeout(resting); held = true; resting = setTimeout(() => { held = hands.size > 0; tour = 8; }, 1800); }, settled = () => { if (globe.zoom > 1.3) focus = picked ? focus : null; rest(); if (calm.matches) start(); };
const nearest = ([x, y]) => [...spots.values()].filter(s => find(s.id)).map(s => { const p = globe.project(s.lat, s.lon, s.shift); return [p.front ? Math.hypot(p.x - x, p.y - y) : 1e9, s.id]; }).sort((a, b) => a[0] - b[0])[0];
g.addEventListener('wheel', e => { const p = spot(e); if (!onEarth(p)) return; e.preventDefault(); globe.zoomAt(...p, Math.exp(-clamp(e.deltaY * (e.deltaMode ? 16 : 1), -90, 90) * (e.ctrlKey ? .012 : .0032))); settled(); }, { passive: false });
g.onpointerdown = e => { const p = spot(e); if (!onEarth(p)) return; hands.set(e.pointerId, p); g.setPointerCapture(e.pointerId); press = hands.size === 1 ? { p, moved: false } : null; spread = 0; g.classList.add('held'); rest(); };
g.onpointermove = e => {
  const p = spot(e), was = hands.get(e.pointerId);
  if (!was) { if (e.pointerType === 'mouse' && globe && now) { const n = onEarth(p) && nearest(p), id = n && n[0] < 13 ? n[1] : null; if (id !== over) { over = id; g.classList.toggle('hit', !!id); } } return; }
  hands.set(e.pointerId, p);
  if (press && Math.hypot(p[0] - press.p[0], p[1] - press.p[1]) > 4) press.moved = true;
  if (hands.size === 2) { const [a, b] = [...hands.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (spread) globe.zoomAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, d / spread); spread = d; }
  else if (!press || press.moved) globe.drag(p[0] - was[0], p[1] - was[1]);
  settled();
};
g.onpointerup = g.onpointercancel = e => { if (!hands.delete(e.pointerId)) return; if (!hands.size) g.classList.remove('held'); spread = 0; if (press && !press.moved && e.type === 'pointerup') { const n = nearest(press.p); if (n && n[0] < (e.pointerType === 'mouse' ? 14 : 24)) pick(n[1]); else if (picked) pick(null); } press = null; rest(); };
g.onpointerleave = () => { if (!hands.size && over) { over = null; g.classList.remove('hit'); } };
g.ondblclick = e => { const p = spot(e), at = globe?.place(...p); if (at) { fly(at[0], at[1], globe.zoom * 2.6); rest(); start(); } };
g.addEventListener('touchmove', e => { if (hands.size > 1 || globe?.zoom > 1.3) e.preventDefault(); }, { passive: false });
$('#zoom').onclick = e => { const by = e.target.dataset?.by; if (!by || !globe) return; if (+by) fly(globe.lat, globe.lon, globe.zoom * by); else { if (picked) pick(null); fly(24, globe.lon, 1); } rest(); };

const b = $('#line'); let grab = null;
const over_ = e => { const r = b.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
b.onpointerdown = e => { const p = over_(e); grab = { x: p[0], bar: line.bar(...p), moved: false }; b.setPointerCapture(e.pointerId); };
b.onpointermove = e => {
  const p = over_(e);
  if (grab) { if (Math.abs(p[0] - grab.x) > 3) grab.moved = true; if (grab.moved) { playing = false; go(line.time(p[0])); } return; }
  const bar = line.bar(...p), id = bar?.m.id ?? null; if (id !== over) { over = id; b.classList.toggle('hit', !!id); if (id && find(id)) aim(id); drawLine(); hint(bar); }
};
b.onpointerup = b.onpointercancel = e => { if (grab && !grab.moved && e.type === 'pointerup') { if (grab.bar) { if (grab.bar.m.rented > now.time) go(grab.bar.m.ready ?? grab.bar.m.rented + 1); pick(grab.bar.m.id); } else { playing = false; go(line.time(grab.x)); } } grab = null; };
b.onpointerleave = () => { if (!grab && over) { over = null; tour = 2; drawLine(); hint(null); } };
b.onkeydown = e => { const step = (line.to - line.from) / 60, T = { ArrowLeft: now.time - step, ArrowRight: now.time + step, Home: line.from, End: line.to }[e.key]; if (T != null) { playing = false; go(T); e.preventDefault(); } else if (e.key === ' ' || e.key === 'Enter') { play(); e.preventDefault(); } };
function hint(bar) { const n = $('#news'), m = bar?.m; hinted = !!m; if (!m) return news(); const f = sum(m.done, c => c[1]); write(n.firstChild, hours(m.rented)); write(n.lastChild, [`${m.card} ${where(m).in}`, bar.run.job, f ? frames(f) : m.why ? why(m) : '', machine(m.host)].filter(Boolean).join(', ')); }
$('#play').onclick = () => { play(); start(); };
$('#session').onclick = e => { const by = +(e.target.dataset?.by ?? 0); if (!by || !days[day + by]) return; day += by; told.raw = null; playing = false; when = day === days.length - 1 ? null : days[day].to; pick(null); show(); };
$('#news').onclick = () => sheet(el('h2', t('What happened', 'Was passiert ist')), list(events().filter(e => e[0] <= now.time).reverse().slice(0, 300)));
$('#sheet').onclick = e => { if (e.target === $('#sheet') || e.target.className === 'close') $('#sheet').close(); };
addEventListener('keydown', e => { if (e.key !== 'Escape' || $('#sheet').open) return; if (picked) pick(null); else if (globe?.zoom > 1.05) fly(24, globe.lon, 1); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
addEventListener('resize', () => { if (now) { strip(); measure(); drawLine(); start(); } });
$('#strip').addEventListener('scroll', () => measure(), { passive: true });

// ---------------------------------------------------------------- go
document.documentElement.lang = t('en', 'de');
write($('#sheet .close'), t('Close', 'Schließen')); write($('#demo'), t('Demo with invented data', 'Demo mit erfundenen Daten')); $('#demo').hidden = !DEMO;
[['Closer', 'Näher heran'], ['Further away', 'Weiter weg'], ['Whole Earth', 'Ganze Erde']].forEach((l, i) => { const k = $('#zoom').children[i]; k.title = t(...l); k.setAttribute('aria-label', t(...l)); });
g.setAttribute('aria-label', t('Globe with the places of the rented machines. Scroll to zoom, drag to turn.', 'Weltkugel mit den Orten der gemieteten Rechner. Scrollen vergrößert, Ziehen dreht.')); g.setAttribute('role', 'img'); b.setAttribute('aria-label', t('Timeline of all rented machines', 'Zeitleiste aller gemieteten Rechner'));
$('#credits').append(t('Purchase prices are rounded, as of December 2026, the RTX 4090 used. Photos: ', 'Kaufpreise gerundet, Stand Dezember 2026, RTX 4090 gebraucht. Fotos: '), 'Geekerwan (RTX 4090, 5080), ZMASLO (RTX 5090), ', make('<a href="https://creativecommons.org/licenses/by/3.0/" target="_blank" rel="noreferrer">CC BY 3.0</a>'), t(', cut out and straightened. Earth: NASA, Natural Earth. Cities by IP address: ipwho.is.', ', freigestellt und entzerrt. Erde: NASA, Natural Earth. Städte nach IP-Adresse: ipwho.is.'));
const css = getComputedStyle(document.documentElement), hex = () => css.getPropertyValue('--accent').trim(), rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
async function begin() {                         // not at the top level: an addition imports this file and would wait for it forever
  if (DEMO) demo = await import('./demo.js');
  [places, cities] = await Promise.all(['places', 'cities'].map(f => fetch(new URL(`world/${f}.json`, import.meta.url)).then(r => r.json())));
  {                                               // clips fly to the largest city of the viewer's time zone
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '', name = zone.split('/').pop().replace(/_/g, ' '), c = cities.find(c => c[0] === name);
    home = c ? { lat: c[1], lon: c[2] } : { lat: 45, lon: -new Date().getTimezoneOffset() / 4 }; homeName = c ? german && c[4] || c[0] : t('home', 'zu Hause');
  }
  line = new Timeline(b, hex(), s => hours(s));
  await load(); setInterval(load, 2000);
  document.fonts.ready.then(() => { if (now) { measure(); drawLine(); } });
  Globe.load(g, rgb(hex()), layout).then(x => { globe = x; if (!now) return; measure(); points(); travel(); if (globe.flight) Object.assign(globe, { lat: globe.flight.to.lat, lon: globe.flight.to.lon, flight: null }); globe.moved(); tour = 9; start(); }).catch(e => { console.warn('Globe:', e.message); $('#world').classList.add('without'); $('#world').dataset.text = t('The globe needs WebGL 2. Everything else on this page works.', 'Die Weltkugel braucht WebGL 2. Alles andere auf dieser Seite funktioniert.'); });
}
begin();
