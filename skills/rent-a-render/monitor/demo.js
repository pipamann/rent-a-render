// Invented data for ?demo, in the same form as state.json. The page then asks no server.
const START = Date.now() / 1000, ROUND = 460;                    // after this many seconds the show begins again
// card, place, city, latitude, longitude, time zone, provider, USD per hour, certified data center, cards in the computer, processor, board, seconds per frame
const MACHINES = [
  ['RTX 5090', 'Norway, NO', 'Bergen', 60.39, 5.32, 'Europe/Oslo', 'Fjord Fiber', .42, 0, 2, 'AMD Ryzen 9 9950X 16-Core Processor', 'ProArt X870E-CREATOR WIFI', .82],
  ['RTX 5080', 'Texas, US', 'Austin', 30.27, -97.74, 'America/Chicago', 'Prairie Cable', .27, 0, 1, '13th Gen Core™ i5-13400F', 'TUF GAMING B760M-PLUS WIFI', 1.24],
  ['RTX 5080', 'India, IN', 'Pune', 18.52, 73.86, 'Asia/Kolkata', 'Deccan Net', .24, 0, 4, 'AMD Ryzen Threadripper PRO 5975WX 32-Cores', 'WRX80 Creator R2', 1.32],
  ['RTX 4090', 'Quebec, CA', 'Montreal', 45.5, -73.57, 'America/Toronto', 'Maple Colo', .39, 1, 8, 'AMD EPYC 7B13 64-Core Processor', 'ROME2D32GM-2T', 1.12],
  ['RTX 5080', 'Japan, JP', 'Osaka', 34.69, 135.5, 'Asia/Tokyo', 'Kansai Broadband', .29, 0, 1, 'AMD Ryzen 7 7700 8-Core Processor', 'B650M PG RIPTIDE', 1.18],
  ['RTX 4090', 'South Africa, ZA', 'Cape Town', -33.92, 18.42, 'Africa/Johannesburg', 'Table Bay Telecom', .36, 0, 4, 'AMD EPYC 7452 32-Core Processor', 'ROMED8-2T', 1.42],
  ['RTX 5080', 'Brazil, BR', 'Recife', -8.05, -34.88, 'America/Recife', 'Atlântico Net', .25, 0, 1, 'AMD Ryzen 5 7600 6-Core Processor', 'PRIME B650M-A', 1.36],
  ['RTX 5090', 'Taiwan, TW', 'Taichung', 24.15, 120.67, 'Asia/Taipei', 'Formosa Fiber', .51, 0, 1, 'AMD Ryzen 7 9800X3D 8-Core Processor', 'ROG STRIX B850-F GAMING WIFI', .88],
  ['RTX 5080', 'New Zealand, NZ', 'Wellington', -41.29, 174.78, 'Pacific/Auckland', 'Harbour Broadband', .28, 0, 2, 'Core™ i7-14700K', 'Z790 AORUS ELITE AX', 1.29]];
// name, frames, chunks, start within the round, machines
const RUNS = [['Copper knot', 480, 8, -2900, [1, 4]], ['Watch, exploded', 1512, 18, -2300, [0, 2, 3, 6]], ['Night train', 1200, 14, -1250, [0, 5, 7]], ['City flyover', 2400, 27, -150, [0, 1, 2, 3, 7]], ['Copper knot', 960, 12, -60, [4, 5, 6, 8]]];

function build([job, frames, chunks, start, who], n, base, now) {
  const from = base + start, at = who.map((w, i) => ({ w, rented: from + 1 + i * 1.3, ready: from + 62 + (w * 37 % 60), tasks: [], done: [] })), size = Math.round(frames / chunks);
  for (const m of at) m.free = m.ready;
  for (let left = frames, i = 0; left > 0; left -= size, i++) { const m = at.reduce((a, b) => a.free < b.free ? a : b), s = MACHINES[m.w][12] * (1 + .12 * Math.sin(left)), k = Math.min(size, left); m.tasks.push([m.free, i, k, frames - left + 1, frames - left + k]); m.free += k * s; m.done.push([m.free, k, s, 0, i]); }
  const end = Math.max(...at.map(m => m.free)) + 4, over = end <= now, id = `demo${n}${start}`;
  const machines = at.filter(m => m.rented <= now).map(m => {
    const [card, place, city, lat, lon, tz, isp, usd, datacenter, cards, cpu, board] = MACHINES[m.w], on = m.ready <= now;
    return { id: `${id}:${m.w}`, card, place, usd, rented: m.rented, ready: on ? m.ready : null, left: null, why: '', tasks: m.tasks.filter(x => x[0] <= now), done: m.done.filter(c => c[0] <= now), load: on ? 95 + Math.round(3 * Math.sin(now / 5 + m.w)) : 0, temp: on ? 61 + m.w % 7 : 34,
      host: { id: m.w, datacenter: !!datacenter, cards, cpu, board, ram: 32, down: 420 + m.w * 97, up: 180 + m.w * 41, reliability: .985 + m.w / 700 }, at: { city, lat, lon, tz, isp } };
  });
  return { id, job, frames, chunks, start: from, end: over ? end : null, result: over ? 'complete' : null, usd: over ? at.reduce((s, m) => s + MACHINES[m.w][7] * (end - m.rented) / 3600, 0) : null, machines };
}

/** Instead of a rendered picture: the sun moves on a little from chunk to chunk. */
export const picture = n => { const x = n % 27 / 26, y = 78 - 56 * Math.sin(Math.PI * x); return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 100 100"><rect width="100" height="100" fill="hsl(${250 - 45 * Math.sin(Math.PI * x)} 45% ${14 + 38 * Math.sin(Math.PI * x)}%)"/><circle cx="${10 + 80 * x}" cy="${y}" r="9" fill="#FFD9A0"/><path d="M0 74 28 52 50 70 74 44 100 68V100H0Z" fill="#23262E"/></svg>`)}`; };

export function state() {
  const now = Date.now() / 1000, n = Math.floor((now - START) / ROUND), base = START + n * ROUND;
  return { now, runs: RUNS.map(r => build(r, n, base, now)).filter(r => r.start <= now) };
}
