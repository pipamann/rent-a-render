// The timeline: one bar per rented machine, stacked by run. Grey while it starts, white while it renders, with a gap after every clip it delivered.
const LABEL = 1.4, STEPS = [60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 28800, 86400];      // rows kept free above a run, distances of the time marks in seconds

export class Timeline {
  constructor(canvas, accent, clock) { Object.assign(this, { canvas, accent, clock, bars: [], blocks: [], rows: 1, from: 0, to: 1 }); }

  /** Which machine gets which row. Runs that overlap in time are stacked. until: where machines end that are still rented. */
  plan(runs, from, to, until) {
    Object.assign(this, { from, to, blocks: [], bars: [] });
    for (const run of [...runs].sort((a, b) => a.start - b.start)) {
      const rows = [], block = { run, from: run.start, to: run.end ?? until, top: LABEL };
      const bars = [...run.machines].sort((a, b) => a.rented - b.rented).map(m => {
        const end = m.left ?? run.end ?? until; let row = rows.findIndex(free => free <= m.rented);
        if (row < 0) row = rows.push(0) - 1;
        rows[row] = end; return { m, run, block, row, to: end };
      });
      block.rows = Math.max(1, rows.length);
      for (const o of this.blocks.filter(o => o.from < block.to + 15 && o.to > block.from - 15).sort((a, b) => a.top - b.top)) if (o.top - LABEL < block.top + block.rows && o.top + o.rows > block.top - LABEL) block.top = o.top + o.rows + LABEL;
      this.blocks.push(block); this.bars.push(...bars);
    }
    this.rows = Math.max(8, ...this.blocks.map(b => b.top + b.rows));
  }

  x(t) { return this.left + (t - this.from) / Math.max(1, this.to - this.from) * this.width; }
  time(x) { return this.from + Math.max(0, Math.min(1, (x - this.left) / this.width)) * (this.to - this.from); }
  bar(x, y) {
    const near = b => { const a = this.x(b.m.rented), e = this.x(b.to), top = (b.block.top + b.row) * this.row; return x < a - 3 || x > e + 3 ? 99 : Math.max(0, top - y, y - top - this.row); };
    const best = this.bars.map(b => [near(b), b]).sort((a, b) => a[0] - b[0])[0];
    return best && best[0] < 4 ? best[1] : null;
  }

  /** now: moment on the globe. mark: id of the machine to emphasize. */
  draw(now, mark) {
    const { canvas } = this, r = canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2), g = canvas.getContext('2d'), size = Math.max(9, Math.min(11, r.height / 9)), high = r.height - size - 7;
    if (!r.width) return;
    if (canvas.width !== Math.round(r.width * dpr) || canvas.height !== Math.round(r.height * dpr)) Object.assign(canvas, { width: Math.round(r.width * dpr), height: Math.round(r.height * dpr) });
    this.left = 14; this.width = r.width - 28; this.row = Math.min(7, high / this.rows);
    const font = getComputedStyle(canvas).fontFamily, base = high - this.rows * this.row; this.base = base;
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, r.width, r.height); g.lineWidth = 1; g.textBaseline = 'middle';
    // time marks
    const step = STEPS.find(s => s / (this.to - this.from) * this.width > 64) ?? 86400, shift = new Date(this.from * 1000).getTimezoneOffset() * 60; g.font = `500 ${size}px ${font}`;
    for (let t = Math.ceil((this.from - shift) / step) * step + shift; t <= this.to; t += step) { const x = Math.round(this.x(t)) + .5; g.strokeStyle = 'rgba(255,255,255,.09)'; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, high + 3); g.stroke(); g.fillStyle = '#96969B'; g.textAlign = x < 30 ? 'left' : x > r.width - 30 ? 'right' : 'center'; g.fillText(this.clock(t), x, high + 3 + size * .75); }
    // machines
    const thick = Math.max(1.2, this.row - (this.row > 3 ? 1 : .6));
    for (const b of this.bars) {
      const y = (b.block.top + b.row) * this.row, m = b.m, dim = !mark || m.id === mark ? 1 : .35;
      const piece = (a, e, color, alpha) => { const cut = Math.min(e, Math.max(a, now)); for (const [p, q, k] of [[a, cut, 1], [cut, e, .28]]) if (q > p) { g.globalAlpha = alpha * k * dim; g.fillStyle = color; g.fillRect(this.x(p), y, Math.max(.6, this.x(q) - this.x(p) - .7), thick); } };
      const ready = m.ready ?? b.to; let last = ready;
      piece(m.rented, Math.min(ready, b.to), '#8A8A92', .55);
      for (const [t] of m.done) { piece(last, t, '#FFFFFF', .9); last = t; }
      if (m.ready && b.to > last + 1) piece(last, b.to, b.run.end ? '#8A8A92' : '#FFFFFF', b.run.end ? .4 : .6);
      if (m.why && m.left && m.left <= now) { g.globalAlpha = dim; g.fillStyle = this.accent; g.fillRect(this.x(b.to) - 1.5, y - .5, 3, thick + 1); }
      if (m.id === mark) { g.globalAlpha = 1; g.strokeStyle = this.accent; g.strokeRect(this.x(m.rented) - 2, y - 2, this.x(b.to) - this.x(m.rented) + 4, thick + 4); }
    }
    // name of the run under the pointer
    const hit = mark && this.bars.find(b => b.m.id === mark)?.block;
    if (hit) { g.globalAlpha = 1; g.textAlign = 'left'; g.font = `600 ${size}px ${font}`; const wide = g.measureText(hit.run.job).width + 10, left = Math.max(2, Math.min(r.width - wide - 2, this.x(hit.from))), top = hit.top * this.row > size + 7 ? hit.top * this.row - size - 6 : (hit.top + hit.rows) * this.row + 3; g.fillStyle = this.accent; g.fillRect(left, top, wide, size + 5); g.fillStyle = '#141518'; g.fillText(hit.run.job, left + 5, top + size / 2 + 3); }
    // the moment shown
    const x = this.x(Math.min(now, this.to)); g.globalAlpha = 1; g.strokeStyle = g.fillStyle = this.accent; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x, 4); g.lineTo(x, high + 3); g.stroke(); g.beginPath(); g.arc(x, 5, 4.5, 0, 7); g.fill();
  }
}
