// Token Radar interactive offline UI. Reads window.RADAR from ../data.js (zero network).
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;

  var root = document.getElementById('radar-app');
  var cfg = Object.assign({}, DATA.model);
  var state = {
    tab: 'all',
    q: '',
    category: 'all',
    chain: 'all',
    growth: 'all',
    sort: 'implied',
    dir: -1,
    selected: null,
    sandboxOpen: false,
    copiedSlug: null,
  };

  var usdFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usdFmt.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(1) + '%';
  }
  function fmtAge(d) {
    if (d === null || d === undefined) return 'n/a';
    return d >= 365 ? (d / 365).toFixed(1) + 'y' : Math.round(d) + 'd';
  }
  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  // Mirrors lib/model.ts scoreProtocol() so sandbox sliders recalculate exact model values live.
  function recomputeRow(row) {
    var comp = DATA.category_comps[row.category || 'Other'];
    var catMult = comp
      ? (comp.comp_count * comp.raw_median_mult + cfg.prior_weight * DATA.global_median_mult) / (comp.comp_count + cfg.prior_weight)
      : DATA.global_median_mult;
    var effTvl = Math.pow(row.tvl_usd / cfg.tvl_anchor_usd, cfg.tvl_exponent) * cfg.tvl_anchor_usd;
    var g = clamp(row.change_7d === null ? 0 : row.change_7d, cfg.growth_floor, cfg.growth_cap);
    var growthMult = g >= 0
      ? 1 + cfg.growth_pos_weight * Math.log1p(g / cfg.growth_pos_scale)
      : 1 + cfg.growth_neg_weight * (g / 100);
    var age = row.age_days === null ? cfg.unknown_age_days : row.age_days;
    var ageRatio = Math.min(1, Math.log1p(age / 90) / Math.log1p(cfg.maturity_days / 90));
    var maturityMult = cfg.maturity_floor + cfg.maturity_range * ageRatio;
    var chainMult = 1 + Math.min(cfg.chain_cap, Math.max(0, (row.chains.length - 1) * cfg.chain_step));
    var implied = Math.max(1, Math.round(effTvl * catMult * growthMult * maturityMult * chainMult));
    return Object.assign({}, row, {
      category_mult: Math.round(catMult * 1e4) / 1e4,
      effective_tvl_usd: Math.round(effTvl),
      growth_multiplier: Math.round(growthMult * 1e4) / 1e4,
      maturity_multiplier: Math.round(maturityMult * 1e4) / 1e4,
      chain_multiplier: Math.round(chainMult * 1e4) / 1e4,
      implied_value_usd: implied,
      implied_tvl_mult: Math.round((implied / row.tvl_usd) * 1e4) / 1e4,
    });
  }

  function scoredRows() {
    var list = DATA.rows.map(recomputeRow).sort(function (a, b) {
      return b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1);
    });
    list.forEach(function (r, idx) { r.rank = idx + 1; });
    return list;
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var ch = arguments[i];
      if (ch === null || ch === undefined) continue;
      if (Array.isArray(ch)) ch.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof ch === 'string') node.appendChild(document.createTextNode(ch));
      else node.appendChild(ch);
    }
    return node;
  }

  function svgEl(tag, attrs, children) {
    var node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { node.setAttribute(k, String(attrs[k])); });
    if (children) children.forEach(function (c) { if (c) node.appendChild(c); });
    return node;
  }

  function readHash() {
    var raw = window.location.hash.replace(/^#/, '');
    if (!raw) return;
    var p = new URLSearchParams(raw);
    if (p.get('tab')) state.tab = p.get('tab');
    if (p.get('q')) state.q = p.get('q');
    if (p.get('category')) state.category = p.get('category');
    if (p.get('chain')) state.chain = p.get('chain');
    if (p.get('growth')) state.growth = p.get('growth');
    if (p.get('p')) state.selected = p.get('p');
  }
  function writeHash() {
    var p = new URLSearchParams();
    if (state.tab !== 'all') p.set('tab', state.tab);
    if (state.q) p.set('q', state.q);
    if (state.category !== 'all') p.set('category', state.category);
    if (state.chain !== 'all') p.set('chain', state.chain);
    if (state.growth !== 'all') p.set('growth', state.growth);
    if (state.selected) p.set('p', state.selected);
    var s = p.toString();
    window.history.replaceState(null, '', s ? '#' + s : window.location.pathname + window.location.search);
  }

  function resetFilters() {
    state.tab = 'all';
    state.q = '';
    state.category = 'all';
    state.chain = 'all';
    state.growth = 'all';
    writeHash();
    render();
  }

  function filterRows(all) {
    var q = state.q.trim().toLowerCase();
    return all.filter(function (r) {
      if (state.tab === 'watchlist' && r.tier !== 'watchlist') return false;
      if (state.tab === 'early' && r.tier !== 'early') return false;
      if (state.category !== 'all' && (r.category || 'Other') !== state.category) return false;
      if (state.chain !== 'all' && (r.chains || []).indexOf(state.chain) < 0) return false;
      if (state.growth === 'pos' && !(r.change_7d !== null && r.change_7d > 0)) return false;
      if (state.growth === 'surge' && !(r.change_7d !== null && r.change_7d >= 10)) return false;
      if (q) {
        var hay = [r.name, r.slug, r.category || '', (r.chains || []).join(' ')].join(' ').toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
  }

  function sortRows(list) {
    var key = state.sort;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'category') { av = (a.category || '').toLowerCase(); bv = (b.category || '').toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else if (key === 'mult') { av = a.category_mult; bv = b.category_mult; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  // Log-log scatter plot of TVL vs Implied Launch Value with Global Median reference slope.
  function buildScatterSvg(rows) {
    var w = 580, h = 158, padL = 46, padR = 16, padT = 12, padB = 24;
    var plotW = w - padL - padR, plotH = h - padT - padB;
    var minX = Math.log10(4e6), maxX = Math.log10(4e9);
    var minY = Math.log10(5e5), maxY = Math.log10(1.5e9);
    if (rows.length) {
      var xs = rows.map(function (r) { return Math.log10(Math.max(1e6, r.tvl_usd)); });
      var ys = rows.map(function (r) { return Math.log10(Math.max(1e5, r.implied_value_usd)); });
      minX = Math.min.apply(null, xs) - 0.12;
      maxX = Math.max.apply(null, xs) + 0.15;
      minY = Math.min.apply(null, ys) - 0.15;
      maxY = Math.max.apply(null, ys) + 0.18;
    }
    var mapX = function (v) { return padL + ((Math.log10(v) - minX) / Math.max(0.1, maxX - minX)) * plotW; };
    var mapY = function (v) { return padT + plotH - ((Math.log10(v) - minY) / Math.max(0.1, maxY - minY)) * plotH; };

    var svg = svgEl('svg', { viewBox: '0 0 ' + w + ' ' + h, role: 'img', 'aria-label': 'Log-scale TVL vs implied launch value scatter plot' });

    // Subtle grid ticks
    [1e7, 2.5e7, 5e7, 2.5e8, 1e9].forEach(function (tv) {
      var lx = Math.log10(tv);
      if (lx < minX || lx > maxX) return;
      var x = mapX(tv);
      svg.appendChild(svgEl('line', { x1: x, y1: padT, x2: x, y2: padT + plotH, stroke: '#1b2533', 'stroke-width': 1 }));
      svg.appendChild(svgEl('text', { x: x, y: h - 6, 'text-anchor': 'middle', fill: '#8b9bb0', 'font-size': 9.5, 'font-family': 'ui-monospace, monospace' }, [document.createTextNode(fmtUsd(tv).replace(/\.00$/, '').replace(/\.0$/, ''))]));
    });
    [1e6, 2.5e6, 1e7, 2.5e7, 1e8, 5e8].forEach(function (iv) {
      var ly = Math.log10(iv);
      if (ly < minY || ly > maxY) return;
      var y = mapY(iv);
      svg.appendChild(svgEl('line', { x1: padL, y1: y, x2: w - padR, y2: y, stroke: '#1b2533', 'stroke-width': 1 }));
      svg.appendChild(svgEl('text', { x: padL - 5, y: y + 3, 'text-anchor': 'end', fill: '#8b9bb0', 'font-size': 9.5, 'font-family': 'ui-monospace, monospace' }, [document.createTextNode(fmtUsd(iv).replace(/\.00$/, '').replace(/\.0$/, ''))]));
    });

    // Global median reference line (Implied = global_median_mult * TVL)
    var refX1 = Math.pow(10, minX), refX2 = Math.pow(10, maxX);
    var gm = DATA.global_median_mult;
    svg.appendChild(svgEl('line', {
      x1: mapX(refX1), y1: mapY(refX1 * gm), x2: mapX(refX2), y2: mapY(refX2 * gm),
      stroke: '#10b981', 'stroke-width': 1, 'stroke-dasharray': '4 3', opacity: 0.55
    }));

    // Plot points (draw early first so watchlist and top leaders sit cleanly on top)
    var ordered = rows.slice().sort(function (a, b) { return a.implied_value_usd - b.implied_value_usd; });
    ordered.forEach(function (r) {
      var cx = clamp(mapX(r.tvl_usd), padL + 3, w - padR - 3);
      var cy = clamp(mapY(r.implied_value_usd), padT + 3, padT + plotH - 3);
      var isSel = state.selected === r.slug;
      var rad = isSel ? 5.5 : r.tier === 'watchlist' ? 4 : 3;
      var fill = r.tier === 'watchlist' ? '#f59e0b' : '#38bdf8';
      var dot = svgEl('circle', {
        class: 'svg-dot', cx: cx, cy: cy, r: rad, fill: fill,
        opacity: isSel ? 1 : 0.82,
        stroke: isSel ? '#10b981' : '#0b0f14', 'stroke-width': isSel ? 2 : 0.8,
        onclick: function () { state.selected = r.slug; writeHash(); render(); }
      });
      dot.appendChild(svgEl('title', null, [document.createTextNode('#' + r.rank + ' ' + r.name + ' · TVL ' + fmtUsd(r.tvl_usd) + ' · Implied ' + fmtUsd(r.implied_value_usd))]));
      svg.appendChild(dot);
    });

    // Label top 3 matching rows without overlap
    var placed = [];
    rows.slice(0, 4).forEach(function (r) {
      var cx = clamp(mapX(r.tvl_usd), padL + 4, w - padR - 4);
      var cy = clamp(mapY(r.implied_value_usd), padT + 4, padT + plotH - 4);
      var lx = cx > w - 135 ? cx - 6 : cx + 6;
      var anchor = cx > w - 135 ? 'end' : 'start';
      var ly = cy + 3;
      if (placed.some(function (p) { return Math.abs(p.y - ly) < 12 && Math.abs(p.x - cx) < 90; })) return;
      placed.push({ x: cx, y: ly });
      svg.appendChild(svgEl('text', {
        x: lx, y: ly, 'text-anchor': anchor, fill: '#e8eef6',
        'font-size': 10, 'font-family': 'system-ui, sans-serif', 'pointer-events': 'none'
      }, [document.createTextNode('#' + r.rank + ' ' + r.name.split(' ')[0])]));
    });

    return svg;
  }

  // Sector Calibration & Implied Value (clickable rows filter by category).
  function buildSectorSvg(allRows) {
    var map = {};
    allRows.forEach(function (r) {
      var c = r.category || 'Other';
      if (!map[c]) map[c] = { cat: c, implied: 0, count: 0, mult: r.category_mult };
      map[c].implied += r.implied_value_usd;
      map[c].count += 1;
    });
    var top = Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) { return b.implied - a.implied; }).slice(0, 6);
    var maxV = top.length ? top[0].implied : 1;
    var w = 540, rowH = 25, h = Math.max(40, top.length * rowH + 6);
    var svg = svgEl('svg', { viewBox: '0 0 ' + w + ' ' + h, role: 'img', 'aria-label': 'Top sectors by implied launch value and shrunk multiple' });
    top.forEach(function (item, i) {
      var y = i * rowH + 3;
      var barW = Math.max(8, Math.round((item.implied / maxV) * 205));
      var comp = DATA.category_comps[item.cat];
      var compStr = comp ? comp.comp_count + 'c' : 'med';
      var g = svgEl('g', {
        class: 'svg-bar-row',
        onclick: function () {
          state.category = state.category === item.cat ? 'all' : item.cat;
          writeHash();
          render();
        }
      });
      g.appendChild(svgEl('rect', { class: 'bar-bg', x: 0, y: y, width: w, height: rowH - 2, rx: 4, fill: 'transparent' }));
      g.appendChild(svgEl('text', { x: 4, y: y + 14, fill: state.category === item.cat ? '#10b981' : '#e8eef6', 'font-size': 11, 'font-family': 'system-ui, sans-serif' }, [document.createTextNode(item.cat.slice(0, 26) + ' (' + item.count + ')')]));
      g.appendChild(svgEl('rect', { x: 204, y: y + 5, width: 190, height: 10, rx: 3, fill: '#0b0f14' }));
      g.appendChild(svgEl('rect', { x: 204, y: y + 5, width: Math.max(8, Math.round((item.implied / maxV) * 190)), height: 10, rx: 3, fill: i === 0 ? '#10b981' : '#38bdf8' }));
      g.appendChild(svgEl('text', { x: 402, y: y + 14, fill: '#8b9bb0', 'font-size': 10.5, 'font-family': 'ui-monospace, monospace' }, [document.createTextNode(fmtUsd(item.implied) + ' · ' + item.mult.toFixed(2) + 'x (' + compStr + ')')]));
      svg.appendChild(g);
    });
    return svg;
  }

  function exportCsv(rows) {
    var headers = ['rank', 'slug', 'name', 'tier', 'category', 'tvl_usd', 'change_7d_pct', 'age_days', 'sector_mult', 'implied_value_usd', 'implied_tvl_mult', 'farm_capital_usd', 'farm_hold_days', 'chains'];
    var lines = [headers.join(',')];
    rows.forEach(function (r) {
      lines.push([
        r.rank, r.slug, '"' + String(r.name).replace(/"/g, '""') + '"', r.tier,
        '"' + String(r.category || 'Other').replace(/"/g, '""') + '"',
        r.tvl_usd, r.change_7d === null ? '' : r.change_7d, r.age_days === null ? '' : r.age_days,
        r.category_mult, r.implied_value_usd, r.implied_tvl_mult, r.farm_capital_usd, r.farm_hold_days,
        '"' + (r.chains || []).join('; ') + '"'
      ].join(','));
    });
    var blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'token-radar-' + DATA.as_of + '.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 500);
  }

  function renderSandbox() {
    return el('section', { class: 'sandbox', hidden: state.sandboxOpen ? null : 'hidden' },
      el('div', { class: 'card-head' },
        el('h2', { text: 'Interactive Model Sandbox (' + cfg.version + ')' }),
        el('button', {
          type: 'button', class: 'btn', text: 'Reset Defaults',
          onclick: function () { cfg = Object.assign({}, DATA.model); render(); }
        })
      ),
      el('p', { class: 'proto-sub', text: 'Adjust Empirical-Bayes shrinkage and fundamental factor weights to stress-test implied launch rankings in real time (zero network).' }),
      el('div', { class: 'sandbox-grid' },
        sliderControl('TVL Exponent', 'tvl_exponent', 0.75, 1.05, 0.01, function (v) { return v.toFixed(2); }),
        sliderControl('Shrinkage Prior k', 'prior_weight', 2, 16, 1, function (v) { return String(v); }),
        sliderControl('7d Growth Weight', 'growth_pos_weight', 0.1, 1.0, 0.05, function (v) { return v.toFixed(2); }),
        sliderControl('Maturity Floor', 'maturity_floor', 0.4, 0.9, 0.05, function (v) { return v.toFixed(2); }),
        sliderControl('Chain Cap Bonus', 'chain_cap', 0.0, 0.36, 0.03, function (v) { return '+' + Math.round(v * 100) + '%'; })
      )
    );
  }

  function sliderControl(label, key, min, max, step, fmt) {
    var inp = el('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(cfg[key]) });
    inp.addEventListener('input', function () {
      cfg[key] = parseFloat(inp.value);
      if (key === 'maturity_floor') cfg.maturity_range = Math.max(0, 1 - cfg.maturity_floor);
      render();
    });
    return el('div', { class: 'slider-box' },
      el('label', null, el('span', { text: label }), el('b', { text: fmt(cfg[key]) })),
      inp
    );
  }

  function sortBtn(key, label) {
    var arrow = state.sort === key ? (state.dir < 0 ? ' ↓' : ' ↑') : '';
    return el('th', { scope: 'col' },
      el('button', {
        type: 'button', text: label + arrow,
        onclick: function () {
          if (state.sort === key) state.dir = -state.dir;
          else { state.sort = key; state.dir = key === 'name' || key === 'category' ? 1 : -1; }
          render();
        }
      })
    );
  }

  function renderPreTokenTable(filtered) {
    if (filtered.length === 0) {
      return el('div', { class: 'table-card' }, el('div', { class: 'empty' },
        el('h2', { text: 'No pre-token protocols match these filters' }),
        el('p', { text: 'Reset search, category, chain, or momentum filters to view the full board.' }),
        el('button', { type: 'button', class: 'btn active', text: 'Clear All Filters', onclick: resetFilters })
      ));
    }
    var list = sortRows(filtered);
    var maxVal = Math.max.apply(null, list.map(function (r) { return r.implied_value_usd; })) || 1;
    var tbody = el('tbody');
    list.forEach(function (r) {
      var gStr = r.change_7d === null ? 'n/a' : fmtPct(r.change_7d);
      var gCls = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var chainsLabel = r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') + (r.chains.length > 2 ? ' +' + (r.chains.length - 2) : '') : 'Multi-chain';
      var tr = el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: function () { state.selected = r.slug; writeHash(); render(); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); state.selected = r.slug; writeHash(); render(); } }
      },
        el('td', { class: 'num', text: '#' + r.rank }),
        el('td', null, el('div', { class: 'proto-cell' },
          el('div', { class: 'proto-top' },
            el('span', { class: 'proto-name', text: r.name }),
            el('span', { class: 'badge ' + (r.tier === 'watchlist' ? 'badge-wl' : 'badge-early'), text: r.tier === 'watchlist' ? 'WATCHLIST' : 'EARLY' })
          ),
          el('span', { class: 'proto-sub', text: chainsLabel })
        )),
        el('td', { text: r.category || 'Other' }),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + gCls, text: gStr }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', { class: 'num', text: r.category_mult.toFixed(2) + 'x' }),
        el('td', null, el('div', { class: 'val-bar' },
          el('div', { class: 'track', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(4, Math.round((r.implied_value_usd / maxVal) * 100)) + '%' })),
          el('div', { class: 'val-stack' },
            el('b', { class: 'num pos', text: fmtUsd(r.implied_value_usd) }),
            el('span', { class: 'proto-sub num', text: r.implied_tvl_mult.toFixed(2) + 'x TVL' })
          )
        )),
        el('td', null, el('div', { class: 'val-stack' },
          el('span', { class: 'num', text: '$' + r.farm_capital_usd + ' / ' + r.farm_hold_days + 'd' }),
          el('span', { class: 'proto-sub num', text: r.farm_gas_est })
        ))
      );
      tbody.appendChild(tr);
    });
    return el('div', { class: 'table-card' }, el('div', { class: 'table-wrap' },
      el('table', null,
        el('thead', null, el('tr', null,
          sortBtn('implied', 'Rank'),
          sortBtn('name', 'Protocol & Chains'),
          sortBtn('category', 'Category'),
          sortBtn('tvl', 'TVL'),
          sortBtn('growth', '7d Flow'),
          sortBtn('age', 'Age'),
          sortBtn('mult', 'Sector Mult'),
          sortBtn('implied', 'Implied Value'),
          el('th', { scope: 'col', text: 'Farm Plan' })
        )),
        tbody
      )
    ));
  }

  function renderLiveTable() {
    var q = state.q.trim().toLowerCase();
    var list = DATA.live.filter(function (r) {
      if (state.category !== 'all' && (r.category || 'Other') !== state.category) return false;
      if (state.chain !== 'all' && (r.chains || []).indexOf(state.chain) < 0) return false;
      if (q && [r.name, r.symbol || '', r.category || ''].join(' ').toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var tbody = el('tbody');
    list.forEach(function (r, idx) {
      tbody.appendChild(el('tr', null,
        el('td', { class: 'num', text: String(idx + 1) }),
        el('td', null, el('div', { class: 'proto-cell' },
          el('div', { class: 'proto-top' },
            el('span', { class: 'proto-name', text: r.name }),
            el('span', { class: 'badge badge-live', text: r.symbol || 'TOKEN' })
          ),
          el('span', { class: 'proto-sub', text: (r.chains || []).slice(0, 3).join(', ') })
        )),
        el('td', { text: r.category || 'Other' }),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num pos', text: r.mcap_tvl.toFixed(2) + 'x' }),
        el('td', { class: 'num ' + (r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) })
      ));
    });
    return el('div', { class: 'table-card' }, el('div', { class: 'table-wrap' },
      el('table', null,
        el('thead', null, el('tr', null,
          el('th', { text: '#' }),
          el('th', { text: 'Live Protocol & Ticker' }),
          el('th', { text: 'Category' }),
          el('th', { text: 'TVL' }),
          el('th', { text: 'Market Cap' }),
          el('th', { text: 'MCap / TVL' }),
          el('th', { text: '7d Flow' })
        )),
        tbody
      )
    ));
  }

  function renderDrawer(allRows, visibleList) {
    if (!state.selected) return [];
    var row = allRows.find(function (r) { return r.slug === state.selected; });
    if (!row) return [];
    var navList = visibleList.length ? visibleList : allRows;
    var navIdx = navList.findIndex(function (r) { return r.slug === row.slug; });
    var prevRow = navIdx > 0 ? navList[navIdx - 1] : null;
    var nextRow = navIdx >= 0 && navIdx + 1 < navList.length ? navList[navIdx + 1] : null;

    var comp = DATA.category_comps[row.category || 'Other'];
    var steps = row.farm_steps || [];
    var close = function () { state.selected = null; writeHash(); render(); };
    var growthCapped = row.change_7d !== null && (row.change_7d > cfg.growth_cap || row.change_7d < cfg.growth_floor);
    var formulaText = fmtUsd(row.effective_tvl_usd) + ' × ' + row.category_mult.toFixed(3) + 'x × ' + row.growth_multiplier.toFixed(3) + 'x × ' + row.maturity_multiplier.toFixed(3) + 'x × ' + row.chain_multiplier.toFixed(3) + 'x = ' + fmtUsd(row.implied_value_usd);

    var backdrop = el('div', { class: 'backdrop', onclick: close });
    var drawer = el('aside', { class: 'drawer', role: 'dialog', 'aria-label': row.name + ' details' },
      el('div', { class: 'drawer-head' },
        el('div', null,
          el('div', { class: 'proto-top' },
            el('span', { class: 'badge ' + (row.tier === 'watchlist' ? 'badge-wl' : 'badge-early'), text: row.tier === 'watchlist' ? 'WATCHLIST $50M+' : 'EARLY RADAR <$50M' }),
            el('span', { class: 'brand-sub', text: 'RANK #' + row.rank + ' · ' + (row.category || 'Other') })
          ),
          el('h2', { class: 'drawer-title', text: row.name }),
          el('p', { class: 'proto-sub', text: 'Slug: ' + row.slug + ' · Chains: ' + (row.chains.length ? row.chains.join(', ') : 'n/a') })
        ),
        el('div', { class: 'drawer-actions' },
          el('button', { type: 'button', class: 'btn', text: '←', title: 'Previous protocol', disabled: prevRow ? null : 'disabled', onclick: function () { if (prevRow) { state.selected = prevRow.slug; writeHash(); render(); } } }),
          el('button', { type: 'button', class: 'btn', text: '→', title: 'Next protocol', disabled: nextRow ? null : 'disabled', onclick: function () { if (nextRow) { state.selected = nextRow.slug; writeHash(); render(); } } }),
          el('button', { type: 'button', class: 'btn', text: 'Close (Esc)', onclick: close })
        )
      ),
      el('div', { class: 'drawer-stats' },
        el('div', { class: 'dstat' }, el('span', { text: 'Implied Value' }), el('b', { class: 'pos', text: fmtUsd(row.implied_value_usd) })),
        el('div', { class: 'dstat' }, el('span', { text: 'Implied / TVL' }), el('b', { text: row.implied_tvl_mult.toFixed(2) + 'x' })),
        el('div', { class: 'dstat' }, el('span', { text: 'Current TVL' }), el('b', { text: fmtUsd(row.tvl_usd) })),
        el('div', { class: 'dstat' }, el('span', { text: '7d TVL / Age' }), el('b', { text: fmtPct(row.change_7d) + ' · ' + fmtAge(row.age_days) }))
      ),
      el('div', { class: 'section-box' },
        el('div', { class: 'section-head' },
          el('h3', { text: '5-Factor Implied Valuation Model (' + cfg.version + ')' }),
          el('span', { class: 'brand-sub', text: comp && comp.comp_count >= 5 ? 'High comp sample (' + comp.comp_count + ')' : 'EB shrunk to ' + DATA.global_median_mult.toFixed(2) + 'x prior' })
        ),
        el('div', { class: 'formula-strip', text: formulaText }),
        el('div', { class: 'eq-row' }, el('span', { text: '1. Sublinear TVL Anchor (TVL^' + cfg.tvl_exponent.toFixed(2) + ')' }), el('b', { text: fmtUsd(row.effective_tvl_usd) })),
        el('div', { class: 'eq-row' }, el('span', { text: '2. Sector Comps Multiple (EB shrunk k=' + cfg.prior_weight + ')' }), el('b', { text: row.category_mult.toFixed(4) + 'x' })),
        el('div', { class: 'eq-row' }, el('span', { text: '3. 7-Day Momentum Factor' + (growthCapped ? ' (clamped)' : '') }), el('b', { text: row.growth_multiplier.toFixed(4) + 'x' })),
        el('div', { class: 'eq-row' }, el('span', { text: '4. Tokenless Maturity Factor (' + fmtAge(row.age_days) + ')' }), el('b', { text: row.maturity_multiplier.toFixed(4) + 'x' })),
        el('div', { class: 'eq-row' }, el('span', { text: '5. Multi-Chain Breadth (' + row.chains.length + ' chains)' }), el('b', { text: row.chain_multiplier.toFixed(4) + 'x' })),
        el('div', { class: 'eq-row' }, el('span', { text: 'Sector Live Comps' }), el('b', { text: comp ? comp.comp_count + ' live (' + comp.sample_tickers.join(', ') + ') · raw ' + comp.raw_median_mult.toFixed(2) + 'x' : 'Global median ' + DATA.global_median_mult.toFixed(2) + 'x' }))
      ),
      el('div', { class: 'section-box' },
        el('div', { class: 'section-head' },
          el('h3', { text: 'Concrete Farm Playbook (Costed & Time-Bounded)' }),
          el('button', {
            type: 'button', class: 'btn',
            text: state.copiedSlug === row.slug ? 'Copied!' : 'Copy Plan',
            onclick: function () {
              var txt = row.name + ' (#' + row.rank + ', Implied ' + fmtUsd(row.implied_value_usd) + ')\n' +
                steps.map(function (st, i) { return (i + 1) + '. [' + st.phase + '] ' + st.action + ' (' + st.cost + ' | ' + st.time + ')'; }).join('\n');
              if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(txt); }
              state.copiedSlug = row.slug;
              render();
            }
          })
        ),
        el('div', { class: 'farm-summary' },
          el('span', { text: 'Capital: $' + row.farm_capital_usd }),
          el('span', { text: 'Gas: ' + row.farm_gas_est }),
          el('span', { text: 'Hold: ' + row.farm_hold_days + 'd' }),
          el('span', { text: 'Setup: ~25m + 5m/wk' })
        ),
        el('div', { class: 'steps-list' }, steps.map(function (st, idx) {
          return el('div', { class: 'step-card' },
            el('div', { class: 'step-top' },
              el('span', { class: 'step-phase', text: (idx + 1) + '. ' + st.phase }),
              el('div', { class: 'step-meta' }, el('span', { text: st.cost }), el('span', { text: st.time }))
            ),
            el('div', { class: 'step-body', text: st.action })
          );
        }))
      )
    );
    return [backdrop, drawer];
  }

  function render() {
    var allRows = scoredRows();
    var filtered = filterRows(allRows);
    var sortedFiltered = sortRows(filtered);
    var isFiltered = state.tab === 'watchlist' || state.tab === 'early' || state.category !== 'all' || state.chain !== 'all' || state.growth !== 'all' || state.q.trim() !== '';

    var kpiRows = isFiltered && state.tab !== 'live' ? sortedFiltered : allRows;
    var kpiTvl = kpiRows.reduce(function (a, r) { return a + r.tvl_usd; }, 0);
    var kpiImplied = kpiRows.reduce(function (a, r) { return a + r.implied_value_usd; }, 0);
    var kpiTop = kpiRows[0] || null;

    var categories = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    var chainCounts = {};
    DATA.rows.forEach(function (r) { (r.chains || []).forEach(function (c) { chainCounts[c] = (chainCounts[c] || 0) + 1; }); });
    var chains = Object.keys(chainCounts).sort(function (a, b) { return chainCounts[b] - chainCounts[a] || (a < b ? -1 : 1); }).slice(0, 30);

    var qInput = el('input', { type: 'search', id: 'search-q', placeholder: 'Search protocol, slug, chain...', value: state.q, 'aria-label': 'Search protocols' });
    qInput.addEventListener('input', function () { state.q = qInput.value; writeHash(); render(); });

    var catSel = el('select', { id: 'cat-sel', 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All Categories' }),
      categories.map(function (c) { return el('option', { value: c, text: c, selected: state.category === c ? 'selected' : null }); })
    );
    catSel.addEventListener('change', function () { state.category = catSel.value; writeHash(); render(); });

    var chSel = el('select', { id: 'chain-sel', 'aria-label': 'Filter by chain' },
      el('option', { value: 'all', text: 'All Chains' }),
      chains.map(function (c) { return el('option', { value: c, text: c + ' (' + chainCounts[c] + ')', selected: state.chain === c ? 'selected' : null }); })
    );
    chSel.addEventListener('change', function () { state.chain = chSel.value; writeHash(); render(); });

    var grSel = el('select', { id: 'growth-sel', 'aria-label': 'Filter by 7d momentum' },
      el('option', { value: 'all', text: 'All Momentum', selected: state.growth === 'all' ? 'selected' : null }),
      el('option', { value: 'pos', text: 'Positive 7d (>0%)', selected: state.growth === 'pos' ? 'selected' : null }),
      el('option', { value: 'surge', text: 'Surging 7d (+10%)', selected: state.growth === 'surge' ? 'selected' : null })
    );
    grSel.addEventListener('change', function () { state.growth = grSel.value; writeHash(); render(); });

    var chips = [];
    if (state.tab !== 'all') chips.push({ label: 'Tier: ' + state.tab, clear: function () { state.tab = 'all'; } });
    if (state.category !== 'all') chips.push({ label: 'Category: ' + state.category, clear: function () { state.category = 'all'; } });
    if (state.chain !== 'all') chips.push({ label: 'Chain: ' + state.chain, clear: function () { state.chain = 'all'; } });
    if (state.growth !== 'all') chips.push({ label: '7d: ' + state.growth, clear: function () { state.growth = 'all'; } });
    if (state.q.trim()) chips.push({ label: 'Query: "' + state.q.trim() + '"', clear: function () { state.q = ''; } });

    var activeId = document.activeElement ? document.activeElement.id : null;
    var selStart = activeId === 'search-q' && document.activeElement.selectionStart !== null ? document.activeElement.selectionStart : null;

    root.innerHTML = '';
    root.appendChild(el('header', { class: 'topbar' },
      el('div', { class: 'brand' },
        el('span', { class: 'pulse', 'aria-hidden': 'true' }),
        el('div', null,
          el('h1', { class: 'brand-title', text: 'Token Radar' }),
          el('div', { class: 'brand-sub', text: 'Pre-token launch valuation & farming desk · DefiLlama snapshot ' + DATA.as_of })
        )
      ),
      el('div', { class: 'top-pills' },
        el('span', { class: 'pill ok', text: 'Watchlist ' + DATA.watchlist_size + '/' + DATA.watchlist_size + ' Covered' }),
        el('span', { class: 'pill', text: DATA.live_comps_total + ' Live Comps · Global ' + DATA.global_median_mult.toFixed(2) + 'x' }),
        el('button', { type: 'button', class: 'btn', text: 'Export CSV', onclick: function () { exportCsv(sortedFiltered); } }),
        el('button', {
          type: 'button',
          class: 'btn' + (state.sandboxOpen ? ' active' : ''),
          text: state.sandboxOpen ? 'Hide Sandbox' : 'Model Sandbox',
          onclick: function () { state.sandboxOpen = !state.sandboxOpen; render(); }
        })
      )
    ));

    var kpiCls = isFiltered && state.tab !== 'live' ? 'kpi filtered' : 'kpi';
    root.appendChild(el('section', { class: 'kpis' },
      el('div', { class: kpiCls },
        el('span', { class: 'kpi-label', text: isFiltered && state.tab !== 'live' ? 'Matching Protocols' : 'Pre-Token Universe' }),
        el('b', { class: 'kpi-val', text: isFiltered && state.tab !== 'live' ? kpiRows.length + ' / ' + DATA.board_size : String(DATA.board_size) }),
        el('span', { class: 'kpi-sub', text: DATA.watchlist_size + ' watchlist + ' + DATA.early_size + ' early (<$50M)' })
      ),
      el('div', { class: kpiCls },
        el('span', { class: 'kpi-label', text: isFiltered && state.tab !== 'live' ? 'Filtered TVL' : 'Tracked Pre-Token TVL' }),
        el('b', { class: 'kpi-val', text: fmtUsd(kpiTvl) }),
        el('span', { class: 'kpi-sub', text: 'Clean non-wrapped/non-CEX protocols' })
      ),
      el('div', { class: kpiCls },
        el('span', { class: 'kpi-label', text: isFiltered && state.tab !== 'live' ? 'Filtered Implied Value' : 'Total Implied Launch Value' }),
        el('b', { class: 'kpi-val pos', text: fmtUsd(kpiImplied) }),
        el('span', { class: 'kpi-sub', text: 'Avg ' + (kpiTvl > 0 ? (kpiImplied / kpiTvl).toFixed(2) : '0.00') + 'x TVL · ' + cfg.version })
      ),
      el('div', { class: kpiCls },
        el('span', { class: 'kpi-label', text: isFiltered && state.tab !== 'live' ? 'Top Matching Pick' : 'Top Ranked Opportunity' }),
        el('b', { class: 'kpi-val', text: kpiTop ? '#' + kpiTop.rank + ' ' + kpiTop.name : 'n/a' }),
        el('span', { class: 'kpi-sub', text: kpiTop ? fmtUsd(kpiTop.implied_value_usd) + ' implied (' + fmtUsd(kpiTop.tvl_usd) + ' TVL)' : 'No match' })
      )
    ));

    var chartRows = state.tab === 'live' ? allRows : sortedFiltered;
    root.appendChild(el('section', { class: 'charts' },
      el('div', { class: 'card' },
        el('div', { class: 'card-head' },
          el('h2', { text: 'TVL vs. Implied Launch Value (Log Scale)' }),
          el('span', { text: 'Amber: Watchlist · Blue: Early · Dashed: ' + DATA.global_median_mult.toFixed(2) + 'x' })
        ),
        el('div', { class: 'svg-wrap' }, buildScatterSvg(chartRows))
      ),
      el('div', { class: 'card' },
        el('div', { class: 'card-head' },
          el('h2', { text: 'Sector Calibration & Shrunk Comps' }),
          el('span', { text: chips.length && state.tab !== 'live' ? 'Filtered (' + chartRows.length + ') · click bar to filter' : 'Click sector bar to filter' })
        ),
        el('div', { class: 'svg-wrap' }, buildSectorSvg(chartRows))
      )
    ));

    root.appendChild(renderSandbox());

    root.appendChild(el('section', { class: 'controls' },
      el('div', { class: 'tabs' },
        el('button', { type: 'button', class: 'tab', 'aria-pressed': state.tab === 'all' ? 'true' : 'false', text: 'All Pre-Token (' + DATA.board_size + ')', onclick: function () { state.tab = 'all'; writeHash(); render(); } }),
        el('button', { type: 'button', class: 'tab', 'aria-pressed': state.tab === 'watchlist' ? 'true' : 'false', text: 'Watchlist $50M+ (' + DATA.watchlist_size + ')', onclick: function () { state.tab = 'watchlist'; writeHash(); render(); } }),
        el('button', { type: 'button', class: 'tab', 'aria-pressed': state.tab === 'early' ? 'true' : 'false', text: 'Early <$50M (' + DATA.early_size + ')', onclick: function () { state.tab = 'early'; writeHash(); render(); } }),
        el('button', { type: 'button', class: 'tab', 'aria-pressed': state.tab === 'live' ? 'true' : 'false', text: 'Live Token Comps (' + DATA.live.length + ')', onclick: function () { state.tab = 'live'; writeHash(); render(); } })
      ),
      el('div', { class: 'ctrl-inputs' }, qInput, catSel, chSel, grSel)
    ));

    root.appendChild(el('div', { class: 'filter-meta' },
      el('div', null,
        el('span', { text: state.tab === 'live' ? 'Showing live-token reference benchmarks (strictly excluded from pre-token ranks)' : 'Showing ' + filtered.length + ' of ' + allRows.length + ' pre-token protocols · click any row or scatter dot for valuation math & farm playbook' }),
        chips.length ? el('span', { class: 'chip-list' }, chips.map(function (c) {
          return el('button', {
            type: 'button', class: 'active-chip', text: c.label + ' ×',
            onclick: function () { c.clear(); writeHash(); render(); }
          });
        })) : null
      ),
      chips.length ? el('button', { type: 'button', class: 'btn', text: 'Clear Filters', onclick: resetFilters }) : null
    ));

    root.appendChild(state.tab === 'live' ? renderLiveTable() : renderPreTokenTable(filtered));

    root.appendChild(el('footer', { class: 'foot' },
      el('span', { text: 'Source: ' + DATA.source }),
      el('span', { text: 'Offline static render · zero network calls · ' + cfg.version })
    ));

    renderDrawer(allRows, sortedFiltered).forEach(function (node) { root.appendChild(node); });

    if (activeId === 'search-q') {
      var elQ = document.getElementById('search-q');
      if (elQ) {
        elQ.focus();
        if (selStart !== null) elQ.setSelectionRange(selStart, selStart);
      }
    }
  }

  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && state.selected) {
      state.selected = null;
      writeHash();
      render();
    }
  });

  readHash();
  render();
})();
