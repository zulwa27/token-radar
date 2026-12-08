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
    });
  }

  function scoredRows() {
    var list = DATA.rows.map(recomputeRow).sort(function (a, b) {
      return b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1);
    });
    list.forEach(function (r, idx) { r.rank = idx + 1; });
    return list;
  }

  // Mirrors lib/model.ts buildFarmSteps() so detail cards match board.json farm_steps.
  function gasProfileFor(chain) {
    var c = (chain || '').toLowerCase();
    if (c === 'ethereum') return { setup: '$6-$14 gas', weekly: '$4-$9/wk gas' };
    if (c === 'bitcoin') return { setup: '$3-$8 network fee', weekly: '$2-$5/wk fee' };
    if (c.indexOf('solana') >= 0 || c.indexOf('sui') >= 0 || c.indexOf('aptos') >= 0 || c.indexOf('tron') >= 0 || c.indexOf('stellar') >= 0 || c.indexOf('ton') >= 0) {
      return { setup: '<$0.05 gas', weekly: '<$0.05/wk gas' };
    }
    return { setup: '$0.10-$0.60 L2 gas', weekly: '$0.10-$0.40/wk gas' };
  }
  function capitalTier(tvl) {
    if (tvl >= 1e9) return 500;
    if (tvl >= 250e6) return 250;
    if (tvl >= 50e6) return 150;
    return 75;
  }
  function holdDays(age) {
    if (age === null || age === undefined) return 45;
    if (age < 90) return 75;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  }
  function coreAction(p, cap, chain) {
    var c = (p.category || '').toLowerCase();
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return 'Deposit $' + cap + ' USDC or blue-chip collateral into ' + p.name + "'s flagship curated vault on " + chain + ' to accrue curator and underlying points.';
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'Supply $' + cap + ' USDC as collateral on ' + p.name + ' (' + chain + ') and borrow 25-35% against it to register active credit utilization.';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged') >= 0 || c.indexOf('liquidity') >= 0) return 'Provide $' + cap + ' in a correlated pair or active liquidity pool on ' + p.name + ' (' + chain + ') with moderate range width to earn fees plus points.';
    if (c.indexOf('derivative') >= 0 || c.indexOf('perpetual') >= 0 || c.indexOf('basis') >= 0) return 'Deposit $' + cap + ' USDC margin on ' + p.name + ' (' + chain + ') and run a delta-neutral or low-leverage trade to build weekly volume.';
    if (c.indexOf('rwa') >= 0) return 'Mint or subscribe $' + cap + ' into ' + p.name + "'s tokenized yield instrument on " + chain + ' and hold the receipt token in your farming wallet.';
    if (c.indexOf('prediction') >= 0) return 'Fund $' + cap + ' on ' + p.name + ' (' + chain + ') and place 3-5 liquid market positions across distinct resolution dates.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return 'Stake or delegate $' + cap + ' of base collateral through ' + p.name + ' on ' + chain + ' and keep the receipt across epochs.';
    if (c.indexOf('insurance') >= 0 || c.indexOf('payment') >= 0 || c.indexOf('card') >= 0) return 'Allocate $' + cap + ' into ' + p.name + "'s active pool or payment rail on " + chain + ' and complete at least two verifiable settlements.';
    return 'Deposit $' + cap + ' USDC into ' + p.name + "'s core pool on " + chain + ' and retain the LP or vault receipt in the dedicated wallet.';
  }
  function farmPlaybook(p) {
    var chain = (p.chains && p.chains[0]) || 'its primary chain';
    var sec = p.chains && p.chains[1];
    var cap = capitalTier(p.tvl_usd);
    var hold = holdDays(p.age_days);
    var gas = gasProfileFor(chain);
    var gNote = p.change_7d !== null && p.change_7d >= 15
      ? '7d TVL jumped +' + p.change_7d.toFixed(1) + '%, enter early before dilution spikes'
      : p.change_7d !== null && p.change_7d <= -10
        ? '7d TVL pulled back ' + p.change_7d.toFixed(1) + '%, size conservatively'
        : 'TVL flow is steady across the recent 7d window';
    return [
      { phase: '1. Wallet & Gas', action: 'Create a dedicated wallet for ' + p.name + ', bridge $' + cap + ' USDC plus gas to ' + chain + ', and verify contract addresses via official docs.', cost: '$' + cap + ' + ' + gas.setup, time: '10m' },
      { phase: '2. Deploy Position', action: coreAction(p, cap, chain), cost: gas.setup + ' + 0.1% slip', time: '15m' },
      { phase: '3. Cadence & Chains', action: sec ? 'Run one qualifying rebalance or cross-chain interaction touching ' + sec + ' every 7-10 days.' : 'Execute one qualifying action (compound, rebalance, or governance vote) every 7-10 days.', cost: gas.weekly, time: '5m/wk' },
      { phase: '4. Snapshot Hold', action: 'Maintain the $' + cap + ' position for at least ' + hold + ' days across multiple snapshots (' + gNote + ').', cost: '$' + cap + ' capital', time: hold + ' days' },
      { phase: '5. Claim Hygiene', action: 'Monitor ' + p.name + "'s official TGE or points portal; never approve claims charging upfront fees.", cost: '$0 + claim gas', time: '10m' },
      { phase: '6. Ledger & Unwind', action: 'Log entry date, chain, tx hashes, and gas spent; unwind principal cleanly after snapshot lock.', cost: gas.setup, time: '10m' },
    ];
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
    var w = 560, rowH = 26, h = top.length * rowH + 6;
    var svg = svgEl('svg', { viewBox: '0 0 ' + w + ' ' + h, role: 'img', 'aria-label': 'Top sectors by implied launch value' });
    top.forEach(function (item, i) {
      var y = i * rowH + 4;
      var barW = Math.max(8, Math.round((item.implied / maxV) * 235));
      svg.appendChild(svgEl('text', { x: 0, y: y + 14, fill: '#e8eef6', 'font-size': 11, 'font-family': 'system-ui, sans-serif' }, [document.createTextNode(item.cat + ' (' + item.count + ')')]));
      svg.appendChild(svgEl('rect', { x: 195, y: y + 4, width: 235, height: 11, rx: 3, fill: '#0b0f14' }));
      svg.appendChild(svgEl('rect', { x: 195, y: y + 4, width: barW, height: 11, rx: 3, fill: i === 0 ? '#10b981' : '#38bdf8' }));
      svg.appendChild(svgEl('text', { x: 440, y: y + 14, fill: '#8b9bb0', 'font-size': 11, 'font-family': 'ui-monospace, monospace' }, [document.createTextNode(fmtUsd(item.implied) + ' · ' + item.mult.toFixed(2) + 'x')]));
    });
    return svg;
  }

  function buildLeadersSvg(allRows) {
    var top = allRows.slice(0, 6);
    var maxV = top.length ? top[0].implied_value_usd : 1;
    var w = 520, rowH = 26, h = top.length * rowH + 6;
    var svg = svgEl('svg', { viewBox: '0 0 ' + w + ' ' + h, role: 'img', 'aria-label': 'Top 6 ranked pre-token protocols' });
    top.forEach(function (r, i) {
      var y = i * rowH + 4;
      var barW = Math.max(8, Math.round((r.implied_value_usd / maxV) * 230));
      var fill = r.tier === 'watchlist' ? '#f59e0b' : '#38bdf8';
      svg.appendChild(svgEl('text', { x: 0, y: y + 14, fill: '#e8eef6', 'font-size': 11, 'font-family': 'system-ui, sans-serif' }, [document.createTextNode('#' + r.rank + ' ' + r.name.slice(0, 22))]));
      svg.appendChild(svgEl('rect', { x: 185, y: y + 4, width: 230, height: 11, rx: 3, fill: '#0b0f14' }));
      svg.appendChild(svgEl('rect', { x: 185, y: y + 4, width: barW, height: 11, rx: 3, fill: fill }));
      svg.appendChild(svgEl('text', { x: 424, y: y + 14, fill: '#10b981', 'font-size': 11, 'font-family': 'ui-monospace, monospace' }, [document.createTextNode(fmtUsd(r.implied_value_usd))]));
    });
    return svg;
  }

  function renderSandbox() {
    var box = el('section', { class: 'sandbox', hidden: state.sandboxOpen ? null : 'hidden' },
      el('div', { class: 'card-head' },
        el('h2', { text: 'Interactive Model Sandbox (' + cfg.version + ')' }),
        el('button', {
          type: 'button',
          class: 'btn',
          text: 'Reset Defaults',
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
    return box;
  }

  function sliderControl(label, key, min, max, step, fmt) {
    var inp = el('input', {
      type: 'range',
      min: String(min),
      max: String(max),
      step: String(step),
      value: String(cfg[key]),
    });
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
        type: 'button',
        text: label + arrow,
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
        el('button', {
          type: 'button', class: 'btn active', text: 'Clear All Filters',
          onclick: function () { state.tab = 'all'; state.q = ''; state.category = 'all'; state.chain = 'all'; state.growth = 'all'; writeHash(); render(); }
        })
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
          el('b', { class: 'num pos', text: fmtUsd(r.implied_value_usd) })
        )),
        el('td', { class: 'num', text: '$' + capitalTier(r.tvl_usd) + ' / ' + holdDays(r.age_days) + 'd' })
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

  function renderDrawer(allRows) {
    if (!state.selected) return [];
    var row = allRows.find(function (r) { return r.slug === state.selected; });
    if (!row) return [];
    var comp = DATA.category_comps[row.category || 'Other'];
    var steps = farmPlaybook(row);
    var close = function () { state.selected = null; writeHash(); render(); };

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
        el('button', { type: 'button', class: 'drawer-close', text: 'Close (Esc)', onclick: close })
      ),
      el('div', { class: 'drawer-stats' },
        el('div', { class: 'dstat' }, el('span', { text: 'Implied Launch Value' }), el('b', { class: 'pos', text: fmtUsd(row.implied_value_usd) })),
        el('div', { class: 'dstat' }, el('span', { text: 'Current TVL' }), el('b', { text: fmtUsd(row.tvl_usd) })),
        el('div', { class: 'dstat' }, el('span', { text: '7d TVL / Age' }), el('b', { text: fmtPct(row.change_7d) + ' · ' + fmtAge(row.age_days) }))
      ),
      el('div', { class: 'section-box' },
        el('h3', { text: '5-Factor Implied Valuation Model (' + cfg.version + ')' }),
        el('div', { class: 'eq-row' }, el('span', { text: '1. Sublinear TVL Anchor (TVL^' + cfg.tvl_exponent.toFixed(2) + ')' }), el('b', { text: fmtUsd(row.effective_tvl_usd) })),
        el('div', { class: 'eq-row' }, el('span', { text: '2. Sector Comps Multiple (EB shrunk k=' + cfg.prior_weight + ')' }), el('b', { text: row.category_mult.toFixed(4) + 'x' })),
        el('div', { class: 'eq-row' }, el('span', { text: '3. 7-Day Momentum Factor' }), el('b', { text: row.growth_multiplier.toFixed(4) + 'x' })),
        el('div', { class: 'eq-row' }, el('span', { text: '4. Tokenless Maturity Factor (' + fmtAge(row.age_days) + ')' }), el('b', { text: row.maturity_multiplier.toFixed(4) + 'x' })),
        el('div', { class: 'eq-row' }, el('span', { text: '5. Multi-Chain Breadth (' + row.chains.length + ' chains)' }), el('b', { text: row.chain_multiplier.toFixed(4) + 'x' })),
        el('div', { class: 'eq-row' }, el('span', { text: 'Sector Benchmark Comps' }), el('b', { text: comp ? comp.comp_count + ' live (' + comp.sample_tickers.join(', ') + ') · raw ' + comp.raw_median_mult.toFixed(2) + 'x' : 'Global median ' + DATA.global_median_mult.toFixed(2) + 'x' }))
      ),
      el('div', { class: 'section-box' },
        el('h3', { text: 'Concrete Farm Playbook (Costed & Time-Bounded)' }),
        el('div', { class: 'steps-list' }, steps.map(function (st) {
          return el('div', { class: 'step-card' },
            el('div', { class: 'step-top' },
              el('span', { class: 'step-phase', text: st.phase }),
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
    var totalPreTvl = allRows.reduce(function (a, r) { return a + r.tvl_usd; }, 0);
    var totalImplied = allRows.reduce(function (a, r) { return a + r.implied_value_usd; }, 0);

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
    if (state.tab !== 'all') chips.push('Tier: ' + state.tab);
    if (state.category !== 'all') chips.push('Category: ' + state.category);
    if (state.chain !== 'all') chips.push('Chain: ' + state.chain);
    if (state.growth !== 'all') chips.push('7d: ' + state.growth);
    if (state.q.trim()) chips.push('Query: "' + state.q.trim() + '"');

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
        el('button', {
          type: 'button',
          class: 'btn' + (state.sandboxOpen ? ' active' : ''),
          text: state.sandboxOpen ? 'Hide Model Sandbox' : 'Model Sandbox',
          onclick: function () { state.sandboxOpen = !state.sandboxOpen; render(); }
        })
      )
    ));

    root.appendChild(el('section', { class: 'kpis' },
      el('div', { class: 'kpi' },
        el('span', { class: 'kpi-label', text: 'Pre-Token Universe' }),
        el('b', { class: 'kpi-val', text: String(DATA.board_size) }),
        el('span', { class: 'kpi-sub', text: DATA.watchlist_size + ' watchlist + ' + DATA.early_size + ' early (<$50M)' })
      ),
      el('div', { class: 'kpi' },
        el('span', { class: 'kpi-label', text: 'Tracked Pre-Token TVL' }),
        el('b', { class: 'kpi-val', text: fmtUsd(totalPreTvl) }),
        el('span', { class: 'kpi-sub', text: 'Clean non-wrapped/non-CEX protocols' })
      ),
      el('div', { class: 'kpi' },
        el('span', { class: 'kpi-label', text: 'Total Implied Launch Value' }),
        el('b', { class: 'kpi-val pos', text: fmtUsd(totalImplied) }),
        el('span', { class: 'kpi-sub', text: 'Model: ' + cfg.version + ' (comps-calibrated)' })
      ),
      el('div', { class: 'kpi' },
        el('span', { class: 'kpi-label', text: 'Top Ranked Opportunity' }),
        el('b', { class: 'kpi-val', text: allRows[0] ? allRows[0].name : 'n/a' }),
        el('span', { class: 'kpi-sub', text: allRows[0] ? fmtUsd(allRows[0].implied_value_usd) + ' implied (' + fmtUsd(allRows[0].tvl_usd) + ' TVL)' : '' })
      )
    ));

    var chartRows = state.tab === 'live' ? allRows : filtered;
    var chartLabel = chips.length && state.tab !== 'live' ? 'Filtered (' + chartRows.length + ')' : 'EB shrunk MCap/TVL';
    var leaderTitle = chips.length && state.tab !== 'live' ? 'Top 6 Matching Protocols' : 'Top 6 Pre-Token Launch Leaders';
    root.appendChild(el('section', { class: 'charts' },
      el('div', { class: 'card' },
        el('div', { class: 'card-head' }, el('h2', { text: 'Sector Calibration & Implied Value' }), el('span', { text: chartLabel })),
        el('div', { class: 'svg-wrap' }, buildSectorSvg(chartRows))
      ),
      el('div', { class: 'card' },
        el('div', { class: 'card-head' }, el('h2', { text: leaderTitle }), el('span', { text: 'Watchlist vs Early' })),
        el('div', { class: 'svg-wrap' }, buildLeadersSvg(chartRows))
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
        el('span', { text: state.tab === 'live' ? 'Showing live-token reference benchmarks (strictly excluded from pre-token ranks)' : 'Showing ' + filtered.length + ' of ' + allRows.length + ' pre-token protocols · click any row for valuation math & farm playbook' }),
        chips.length ? el('span', { style: 'margin-left:8px;' }, chips.map(function (c) { return el('span', { class: 'active-chip', text: c, style: 'margin-right:6px;' }); })) : null
      ),
      chips.length ? el('button', { type: 'button', class: 'btn', text: 'Clear Filters', onclick: function () { state.tab = 'all'; state.q = ''; state.category = 'all'; state.chain = 'all'; state.growth = 'all'; writeHash(); render(); } }) : null
    ));

    root.appendChild(state.tab === 'live' ? renderLiveTable() : renderPreTokenTable(filtered));

    root.appendChild(el('footer', { class: 'foot' },
      el('span', { text: 'Source: ' + DATA.source }),
      el('span', { text: 'Offline static render · zero network calls · ' + cfg.version })
    ));

    renderDrawer(allRows).forEach(function (node) { root.appendChild(node); });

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
