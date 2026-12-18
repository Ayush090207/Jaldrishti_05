/**
 * Jal Drishti - operations panels
 * ---------------------------------------------------------------------------
 * Binds the flood simulation (flood-sim.js / flood-render.js) to the
 * dashboard: simulation clock, alert level, rainfall, accumulated water,
 * scenario player (timeline, speed, water accumulated), layer switches, event
 * log, settlement / facility exposure and the click-to-inspect readout.
 */
(function (global) {
    'use strict';

    const HOUR = 3600;
    const $ = (id) => document.getElementById(id);
    const LEVEL_NAME = { green: 'Green', yellow: 'Yellow', orange: 'Orange', red: 'Red' };
    const LEVEL_COLOR = { green: '#3f9d6a', yellow: '#d8b638', orange: '#e0832f', red: '#d44b45', info: '#5aa9d6' };

    let map = null;
    let terrainOn = true;
    // camera + relief per area: steep Ghats need little exaggeration, the flat
    // Bihar plain needs a lot before its levees and river beds read at all
    const VIEW = {
        wayanad_meppadi: { exaggeration: 1.4, pitch: 58, bearing: -18 },
        darbhanga: { exaggeration: 6, pitch: 45, bearing: -8 },
        dhemaji: { exaggeration: 2.2, pitch: 48, bearing: 0 },
        default: { exaggeration: 1.5, pitch: 50, bearing: 0 }
    };
    let lastUi = 0;
    let lastLogKey = '';
    let lastListKey = '';
    let inspectLngLat = null;
    let inspectMarker = null;

    const fmtInt = (n) => Math.round(n).toLocaleString('en-IN');
    function fmtT(t) {
        const m = Math.max(0, Math.round(t / 60));
        return `T+${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    }
    function fmtDur(s) {
        const m = Math.max(0, Math.round(s / 60));
        return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} m` : `${m} min`;
    }
    function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

    function flyTo(lngLat, zoom) {
        if (map && lngLat) map.flyTo({ center: lngLat, zoom: zoom || 14.2, essential: true, duration: 1400 });
    }

    // ------------------------------------------------------------ scenario
    function syncWaterLegend() {
        const depth = FloodRender.get('style') === 'depth';
        $('layerFlow').querySelector('.layer-row__name').textContent =
            !depth ? 'Currents and flow arrows' : 'Flow direction';
        const ramp = $(depth ? 'legendDepth' : 'legendNatural');
        const legend = $('mapLegend').firstElementChild;
        legend.hidden = !FloodRender.get('water');
        legend.querySelector('.map-legend__ramp').innerHTML = ramp.querySelector('.legend-ramp').innerHTML;
        legend.querySelector('.map-legend__labels').innerHTML = ramp.querySelector('.legend-labels').innerHTML;
        legend.classList.toggle('natural', !depth);
    }
    function onScenario(sc) {
        const valley = sc.villageId === 'wayanad_meppadi';
        const hasReplay = valley && sc.pulses.length > 0;
        if (!document.body.classList.contains('meppadi-sim')) {
            const grid = false, slope = false;
            document.body.classList.add('meppadi-sim');
            FloodGrid.setVisible(grid);
            FloodRender.set('slope', slope);
            $('layerGrid').classList.toggle('active', grid);
            $('layerSlope').classList.toggle('active', slope);
            $('gridLegend').hidden = $('mapLegendGrid').hidden = !grid;
        }
        for (const legend of [$('gridLegend'), $('mapLegendGrid').querySelector('.map-legend__swatches')]) {
            legend.firstElementChild.lastChild.textContent = 'Minimal';
            let low = legend.querySelector('.grid-low');
            if (!low) {
                low = document.createElement('span');
                low.className = 'grid-low';
                low.innerHTML = '<i style="background:#ffe579"></i>Low';
                legend.firstElementChild.after(low);
            }
            low.hidden = false;
            legend.style.flexWrap = 'wrap';
            legend.title = 'Low from 2 cm locally. Peak rise of 10 cm, 30 cm and 1 m triggers moderate, high and severe. Fast currents and river rise can raise risk.';
        }
        $('btnTour').disabled = false;
        $('btnTour').textContent = hasReplay ? 'Valley replay' : valley ? 'Guided replay' : 'Flood replay';
        $('btnTour').title = hasReplay ? 'Follow the simulated surge through Mundakkai and Chooralmala' :
            valley ? 'Play the scenario and fly to each major event' : 'Watch water spread across the floodplain';
        syncWaterLegend();
        $('opsAlert').querySelector('.alert-chip__label').textContent = 'Simulated alert';
        $('opsFloodType').textContent = sc.flood_type;
        $('opsFloodType').title = sc.summary;
        $('layerSlope').hidden = !sc.landslide;
        $('opsComputeState').textContent = 'running model…';
        lastLogKey = ''; lastListKey = '';
        $('opsLog').innerHTML = '';
        renderAxis();
        renderAll(FloodSim.snapshot(), true);
    }

    // ------------------------------------------------------------ top bar + KPIs
    function renderClock(s) {
        const a = $('opsAlert');
        a.dataset.level = s.alert;
        $('opsAlertText').textContent = LEVEL_NAME[s.alert];
    }

    function setupCanvas(cv) {
        const dpr = window.devicePixelRatio || 1;
        const w = cv.clientWidth, h = cv.clientHeight;
        if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
        const ctx = cv.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        return { ctx, w, h };
    }

    function renderAxis() {
        $('opsTimelineAxis').innerHTML = [0, 3, 6, 9, 12, 15, 18, 21, 24].map(h => `<span style="left:${h / 24 * 100}%">${h}h</span>`).join('');
    }

    /** Scenario timeline: static rain profile; only the playhead moves, and only when playing or scrubbing. */
    function renderTimeline(s) {
        const sc = s.scenario;
        const cv = $('opsTimeline');
        if (!sc || !cv.clientWidth) return;
        const { ctx, w, h } = setupCanvas(cv);
        const X = (t) => t / sc.tEnd * w;
        ctx.fillStyle = '#1a222d'; ctx.fillRect(0, 0, w, h);
        let rmax = 1;
        const n = 96, vals = [];
        for (let i = 0; i < n; i++) { const v = FloodScenarios.seriesValueAt(sc.rain, sc.tStart, (i + 0.5) / n * sc.tEnd); vals.push(v); rmax = Math.max(rmax, v); }
        vals.forEach((v, i) => {
            const bh = v / rmax * (h - 14);
            ctx.fillStyle = (i + 0.5) / n * sc.tEnd <= s.t ? 'rgba(90,169,214,0.8)' : 'rgba(90,169,214,0.35)';
            ctx.fillRect(i / n * w + 0.5, h - 12 - bh, w / n - 1, bh);
        });
        // events that have happened so far
        FloodSim.state.events.forEach(e => {
            if (e.t > s.t) return;
            ctx.fillStyle = LEVEL_COLOR[e.level] || '#748291';
            const x = X(e.t);
            ctx.beginPath(); ctx.moveTo(x, h - 9); ctx.lineTo(x - 4, h - 1); ctx.lineTo(x + 4, h - 1); ctx.closePath(); ctx.fill();
        });
        ctx.fillStyle = '#fff'; ctx.fillRect(X(s.t) - 1, 0, 2, h);
    }

    // ------------------------------------------------------------ water accumulated
    /** Floodwater volume at the clock time, interpolated between frames like the map. */
    function floodVolAt(t) {
        const b = FloodSim.frameBracket(t);
        const der = FloodSim.state.derived;
        const d0 = b && der[b.f0.k], d1 = b && der[b.f1.k];
        if (!d0) return null;
        return d1 ? d0.floodVol * (1 - b.a) + d1.floodVol * b.a : d0.floodVol;
    }

    function fmtVolume(m3) {
        if (m3 >= 1e5) return `${(m3 / 1e6).toFixed(2)}<small> million m³</small>`;
        return `${fmtInt(m3)}<small> m³</small>`;
    }

    function renderReadings(s) {
        $('demoTime').textContent = fmtT(s.t);
        $('demoRain').textContent = Math.round(s.rainSoFar) + ' mm';
        $('accumValue').innerHTML = fmtVolume(floodVolAt(s.t) || 0);
        const status = $('opsComputeState');
        status.hidden = s.done;
        if (!s.done) status.textContent = (s.buffering ? 'Buffering ' : 'Preparing ') +
            Math.max(0, Math.floor(s.computedUntil / s.scenario.tEnd * 100)) + '%';
    }

    // ------------------------------------------------------------ events
    function renderEvents(s) {
        const evs = FloodSim.state.events;
        const past = evs.filter(e => e.t <= s.t);
        const future = evs.filter(e => e.t > s.t && e.t <= Math.max(s.computedUntil, 0) + (e.kind === 'breach' || e.kind === 'landslide' || e.kind === 'gauge' || e.kind === 'surge' ? 1e9 : 0));
        $('opsEventCount').textContent = `${past.length} of ${evs.length}`;
        const key = past.length + ':' + FloodSim.state.runId;
        if (key !== lastLogKey) {
            const fresh = lastLogKey && lastLogKey.split(':')[1] === String(FloodSim.state.runId) ? past.length - Number(lastLogKey.split(':')[0]) : 0;
            lastLogKey = key;
            if (fresh > 0 && s.playing) onNewEvents(past.slice(-fresh));
            $('opsLog').innerHTML = past.slice().reverse().map((e, i) => `
                <li class="event ${i < fresh ? 'is-new' : ''}" data-level="${e.level}" data-idx="${evs.indexOf(e)}">
                    <span class="event__time">${fmtT(e.t).slice(2)}</span>
                    <span class="event__title">${esc(e.title)}</span>
                    <span class="event__detail">${esc(e.detail || '')}</span>
                </li>`).join('') || '<li class="empty-note">No events yet. Press play to run the scenario.</li>';
        }
        const next = future.slice(0, 2);
        $('opsUpcoming').innerHTML = next.length ? '<div class="upcoming__label">Model expects</div>' + next.map(e => `
            <div class="upcoming__item" data-idx="${evs.indexOf(e)}"><span>${esc(e.title)}</span><span class="mono">in ${fmtDur(e.t - s.t)}</span></div>`).join('') : '';
    }

    // ------------------------------------------------------------ event banner + guided replay
    const RANK = { info: 0, green: 0, yellow: 1, orange: 2, red: 3 };
    let bannerTimer = null;
    const tour = { active: false, busy: false, timers: [] };

    function showBanner(e, ms) {
        const b = $('eventBanner');
        b.dataset.level = e.level;
        $('eventBannerTime').textContent = fmtT(e.t);
        $('eventBannerTitle').textContent = e.title;
        $('eventBannerDetail').textContent = e.detail || '';
        b.hidden = false;
        b.style.animation = 'none'; void b.offsetWidth; b.style.animation = '';
        clearTimeout(bannerTimer);
        bannerTimer = setTimeout(() => { b.hidden = true; }, ms || 6000);
    }

    function onNewEvents(list) {
        const top = list.slice().sort((a, b) => RANK[b.level] - RANK[a.level])[0];
        if (!top || RANK[top.level] < (tour.active ? 1 : 2)) return;
        showBanner(top, tour.active ? 6000 : 2900);
        if (tour.active && !tour.busy && top.lngLat && RANK[top.level] >= 2) focusEvent(top);
    }

    function later(fn, ms) { tour.timers.push(setTimeout(fn, ms)); }

    function focusEvent(e) {
        tour.busy = true;
        FloodSim.pause();
        map.flyTo({ center: e.lngLat, zoom: FloodSim.state.terrain && FloodSim.state.terrain.dx > 200 ? 11.6 : 13.4, pitch: 50, bearing: 0, duration: 2200, essential: true });
        showBanner(e, 5200);
        later(() => { if (!tour.active) return; global.OpsUI.fitArea(appState.currentVillageId); }, 5000);
        later(() => { if (!tour.active) return; tour.busy = false; FloodSim.play(); }, 6900);
    }

    function startTour() {
        tour.active = true; tour.busy = false;
        $('btnTour').classList.add('active');
        $('btnTour').textContent = 'Stop replay';
        FloodSim.seek(0);
        FloodSim.setSpeed(3600);
        [...$('opsSpeed').children].forEach(x => x.classList.toggle('active', x.dataset.speed === '3600'));
        global.OpsUI.fitArea(appState.currentVillageId);
        later(() => { if (tour.active) FloodSim.play(); }, 1900);
    }

    function stopTour() {
        if (!tour.active) return;
        tour.active = false; tour.busy = false;
        tour.timers.forEach(clearTimeout); tour.timers = [];
        $('btnTour').classList.remove('active');
        $('btnTour').textContent = 'Guided replay';
    }

    // ------------------------------------------------------------ exposure lists
    function renderLists(s, force) {
        const d = s.derived;
        const sampleTime = s.t;
        const key = [FloodSim.state.runId, sampleTime, d?.t, FloodSim.state.facilityCells.length].join(':');
        if (!force && key === lastListKey) return;
        lastListKey = key;
        if (window.FloodGrid) {
            const ranked = FloodGrid.ranked(15);
            $('opsGridList').innerHTML = ranked.length ? ranked.map(r => `
                <div class="xrow" data-hex="${r.idx}">
                    <span class="xrow__name mono">${r.hex.id}</span><span class="risk-chip" data-risk="${r.s.risk}">${FloodGrid.RISK[r.s.risk]} · ${(r.s.stored * 100).toFixed(1) + ' cm avg'}</span>
                    <span class="xrow__sub">${r.s.maxDepth.toFixed(1)} m max · ${Math.round(r.s.wetFrac * 100)}% flooded · ${(r.s.volume / 1e6).toFixed(2)} M m³</span>
                    <span class="xrow__sub mono">${fmtInt(r.s.atRisk)} at risk</span>
                </div>`).join('') : '<div class="empty-note">No grid cell has standing water yet.</div>';
        }
        const rows = d ? Object.entries(d.perCluster).sort((a, b) => b[1].people - a[1].people).slice(0, 10) : [];
        const top = rows.length ? rows[0][1].people : 1;
        $('opsSettlements').innerHTML = rows.length ? rows.map(([name, c]) => `
            <div class="xrow" data-cluster="${esc(name)}">
                <span class="xrow__name">${esc(name)}</span><span class="xrow__val">${fmtInt(c.people)}</span>
                <span class="xrow__sub">in water up to ${c.maxDepth.toFixed(1)} m</span><span class="xrow__sub">people</span>
                <span class="xrow__bar"><span style="width:${Math.max(4, c.people / top * 100)}%"></span></span>
            </div>`).join('') : '<div class="empty-note">No settlement has water over 30 cm at this time.</div>';

        const fac = FloodSim.state.facilityCells;
        const meppadi = FloodSim.state.villageId === MeppadiRouting.AREA;
        const bracket = FloodSim.frameBracket(s.t);
        $('opsFacilities').innerHTML = fac.length ? fac.map((f, i) => {
            const depth = ShelterStatus.depthAt(MeppadiRouting.siteCells(FloodSim.state.terrain, f), bracket);
            const info = ShelterStatus.assess(f, depth);
            const level = depth == null || depth >= 0.02 ? (depth >= 0.1 ? 'inundated' : 'access') : 'ok';
            return `<div class="xrow" data-fac="${i}">
                <span class="xrow__name">${esc(f.name)}</span><span class="status status--${level}">${info.flood}</span>
                <span class="xrow__sub">${f.candidate ? 'Shelter status unknown' : !f.osm ? 'Scenario facility' : meppadi && f.type === 'shelter' ? 'Past relief camp · opening unknown' : esc(String(f.type).replace(/_/g, ' '))}${info.assumed ? ' · Assumed' : ''} · Capacity ${info.capacity == null ? 'unknown' : fmtInt(info.capacity)} · Supplies ${info.supplies.toLowerCase()}</span>
                <span class="xrow__sub mono">${depth == null ? 'Unknown' : (depth * 100).toFixed(1) + ' cm'}</span></div>`;
        }).join('') : '<div class="empty-note">No facilities mapped for this area.</div>';
    }

    // ------------------------------------------------------------ inspector
    function renderInspector() {
        if (!inspectLngLat) return;
        const body = $('simInspectorBody');
        const facility = inspectLngLat.facility;
        if (facility) {
            const access = facility.access;
            const state = FloodSim.state;
            const depth = ShelterStatus.depthAt(MeppadiRouting.siteCells(state.terrain, facility),
                FloodSim.frameBracket(state.t));
            const info = ShelterStatus.assess(facility, depth);
            const value = v => v == null ? 'Unknown' : String(v);
            const position = xy => xy[1].toFixed(6) + ', ' + xy[0].toFixed(6);
            $('simInspectorTitle').textContent = facility.name;
            body.innerHTML = `<div class="inspector-section">
                <a class="facility-link" href="https://www.openstreetmap.org/${esc(facility.osm)}" target="_blank" rel="noopener">© OpenStreetMap contributors ↗</a>
                <div class="mono">${position(facility.lngLat)}</div>
                <div class="subhead">Simulated flood status</div>
                <div>${info.flood} · ${depth == null ? 'Depth unknown' : (depth * 100).toFixed(1) + ' cm max'}</div>
                <div class="subhead">${info.assumed ? 'Scenario assumptions · unverified' : 'Recorded inventory'}</div>
                <div>Total holding capacity · ${value(info.capacity)} people</div>
                <div>Food packs ${value(info.food)} · Water packs ${value(info.water)}</div>
                <div>24 h supplies at full capacity · ${info.supplies}</div>
                <div class="subhead">Closest mapped street approach</div>
                ${access ? `<div class="mono">${position(access.coordinates)}</div>Gap to site · ${access.gap_m} m` : 'No clear approach within 35 m'}
                <div class="empty-note">${facility.candidate ? 'Mapped site. Shelter status, access and capacity unverified.' : facility.past_camp_source ? 'Past relief camp. Gate, opening and capacity unconfirmed.' : 'No verified relief camp record. Excluded from shelter routing.'}</div>
            </div>`;
            return;
        }
        const r = FloodSim.sample(inspectLngLat.lng, inspectLngLat.lat);
        const hexIdx = window.FloodGrid ? FloodGrid.hexAt(inspectLngLat.lng, inspectLngLat.lat) : -1;
        const hexHtml = hexIdx >= 0 ? `<div class="inspector-section"><div class="inspector-section__title">Grid cell</div>${FloodGrid.card(hexIdx)}</div>` : '';
        $('simInspectorTitle').textContent = hexIdx >= 0 ? `Readout · ${FloodGrid.hex(hexIdx).id}` : 'Point readout';
        if (!r) {
            body.innerHTML = '<div class="empty-note">Outside the simulated area.</div>';
            return;
        }
        const type = r.depth < 0.02 ? '—' : (r.conc > 0.7 ? 'Debris / mud flow' : (r.conc > 0.35 ? 'Silt-laden river water' : 'Rain runoff'));
        let advice, cls = '';
        if (r.depth > 1.2 || r.depth * r.speed > 1) { advice = 'Not passable on foot or by vehicle. Boat or air access only.'; cls = 'callout--red'; }
        else if (r.depth >= 0.3) { advice = 'Unsafe for pedestrians and cars. High-clearance vehicles and boats only.'; cls = 'callout--orange'; }
        else if (r.depth >= 0.05) advice = 'Shallow water. Passable with care; watch for open drains.';
        else advice = r.peakDepth >= 0.3 ? 'Dry now, but the model floods this point later.' : 'Dry in this scenario so far.';
        const vid = appState.currentVillageId;
        const t = FloodSim.state.terrain;
        const people = typeof estimateAmbientPopulationDensity === 'function' ? estimateAmbientPopulationDensity(inspectLngLat.lng, inspectLngLat.lat, vid) * t.cellKm2 : null;
        body.innerHTML = hexHtml + `<div class="inspector-section"><div class="inspector-section__title">This point (${Math.round(t.dx)} m model cell)</div>
            <dl class="readout">
                <dt>Water depth now</dt><dd class="mono">${r.depth.toFixed(2)} m</dd>
                <dt>Flow speed</dt><dd class="mono">${r.speed.toFixed(1)} m/s</dd>
                <dt>Water type</dt><dd>${type}</dd>
                <dt>Peak depth${r.complete ? '' : ' (so far)'}</dt><dd class="mono">${r.peakDepth.toFixed(2)} m${r.peakT !== null && r.peakDepth > 0.02 ? ` at ${fmtT(r.peakT).slice(2)}` : ''}</dd>
                <dt>Over 30 cm from</dt><dd class="mono">${r.arrival !== null ? fmtT(r.arrival).slice(2) : '—'}</dd>
                <dt>Ground elevation</dt><dd class="mono">${Math.round(r.elevation)} m</dd>
                <dt>Slope</dt><dd class="mono">${r.slope.toFixed(0)}°</dd>
                ${people !== null ? `<dt>Residents in cell</dt><dd class="mono">~${fmtInt(people)}</dd>` : ''}
            </dl>
            <div class="callout ${cls}">${advice}</div>
            <div class="empty-note mono">${inspectLngLat.lat.toFixed(4)}, ${inspectLngLat.lng.toFixed(4)}</div></div>`;
    }

    function setTools(open) {
        $('demoTools').hidden = !open;
        $('hud').classList.toggle('panels-hidden', !open);
        $('hud').classList.toggle('panels-shown', open);
        $('btnHidePanels').textContent = open ? 'Close panel' : 'Layers & events';
        $('btnHidePanels').setAttribute('aria-expanded', String(open));
        if (!open && inspectLngLat) closeSimInspector();
    }

    function openInspector(lngLat) {
        setTools(true);
        inspectLngLat = lngLat;
        $('simInspector').hidden = false;
        if (!inspectMarker) {
            const el = document.createElement('div');
            el.className = 'sim-marker';
            el.innerHTML = '<span class="sim-marker__dot" style="background:#fff"></span>';
            inspectMarker = new maplibregl.Marker({ element: el }).setLngLat(lngLat).addTo(map);
        } else inspectMarker.setLngLat(lngLat).addTo(map);
        renderInspector();
        $('simInspector').scrollIntoView({ block: 'nearest' });
    }

    function closeSimInspector() {
        inspectLngLat = null;
        $('simInspector').hidden = true;
        if (inspectMarker) inspectMarker.remove();
    }

    // ------------------------------------------------------------ render loop
    function renderAll(s, force) {
        if (MeppadiReplay.active) return;
        renderClock(s);
        if (!s.scenario) return;
        renderReadings(s);
        renderTimeline(s);
        renderEvents(s);
        renderLists(s, force);
        if (inspectLngLat) renderInspector();
        const pb = $('masterPlayBtn');
        pb.classList.toggle('playing', s.playing);
        pb.setAttribute('aria-label', s.playing ? 'Pause' : 'Play');
        syncTimeStep(s.t);
    }

    function syncTimeStep(t) {
        if (typeof TIME_STEPS === 'undefined') return;
        const step = TIME_STEPS[Math.max(0, Math.min(TIME_STEPS.length - 1, Math.round(t / (4 * HOUR))))];
        if (appState.currentTimeStep === step) return;
        appState.currentTimeStep = step;
        if (document.getElementById('btnLayerRisk')?.classList.contains('active')) {
            updateMapVision(appState.data.villages[appState.currentVillageId]);
        }
    }

    function onTime(s) {
        const now = performance.now();
        if (now - lastUi < 90 && s.playing) return;
        lastUi = now;
        renderAll(s);
    }

    // ------------------------------------------------------------ controls
    function bindControls() {
        $('masterPlayBtn').addEventListener('click', () => { stopTour(); FloodSim.toggle(); });
        $('btnTour').addEventListener('click', () => {
            if (tour.active) return stopTour();
            if (FloodSim.state.scenario && (FloodSim.state.scenario.villageId !== 'wayanad_meppadi' || FloodSim.state.scenario.pulses.length)) {
                return MeppadiReplay.open();
            }
            startTour();
        });

        $('opsSpeed').addEventListener('click', (e) => {
            const b = e.target.closest('button'); if (!b) return;
            [...$('opsSpeed').children].forEach(x => x.classList.toggle('active', x === b));
            FloodSim.setSpeed(Number(b.dataset.speed));
        });

        const tl = $('opsTimeline');
        let dragging = false;
        const seekAt = (e) => {
            const sc = FloodSim.state.scenario; if (!sc) return;
            const r = tl.getBoundingClientRect();
            FloodSim.seek(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * sc.tEnd);
        };
        tl.addEventListener('pointerdown', (e) => { stopTour(); dragging = true; tl.setPointerCapture(e.pointerId); seekAt(e); });
        tl.addEventListener('pointermove', (e) => { if (dragging) seekAt(e); });
        tl.addEventListener('pointerup', () => { dragging = false; });

        $('layerTerrain').addEventListener('click', () => {
            terrainOn = !terrainOn;
            $('layerTerrain').classList.toggle('active', terrainOn);
            global.OpsUI.applyTerrain(appState.currentVillageId);
            map.easeTo({ pitch: terrainOn ? (VIEW[appState.currentVillageId] || VIEW.default).pitch : 0, duration: 900 });
        });
        $('btnResetView').addEventListener('click', () => global.OpsUI.fitArea(appState.currentVillageId));
        map.addControl(new maplibregl.NavigationControl({ visualizePitch: true, showZoom: true, showCompass: true }), 'bottom-right');

        ['layerWater', 'layerFlow', 'layerRain', 'layerSlope', 'layerGrid'].forEach(id => {
            $(id).addEventListener('click', () => {
                const on = !$(id).classList.contains('active');
                $(id).classList.toggle('active', on);
                if (id === 'layerGrid') { FloodGrid.setVisible(on); $('gridLegend').hidden = !on; $('mapLegendGrid').hidden = !on; return; }
                FloodRender.set($(id).dataset.layer, on);
                if (id === 'layerWater') { $('waterLegend').hidden = !on; syncWaterLegend(); }
            });
        });
        $('waterStyle').addEventListener('click', (e) => {
            const b = e.target.closest('button'); if (!b) return;
            [...$('waterStyle').children].forEach(x => x.classList.toggle('active', x === b));
            FloodRender.set('style', b.dataset.style);
            $('legendNatural').hidden = b.dataset.style !== 'natural';
            $('legendDepth').hidden = b.dataset.style !== 'depth';
            syncWaterLegend();
        });

        $('opsExposureTabs').addEventListener('click', (e) => {
            const b = e.target.closest('button'); if (!b) return;
            [...$('opsExposureTabs').children].forEach(x => x.classList.toggle('active', x === b));
            $('opsSettlements').hidden = b.dataset.tab !== 'settlements';
            $('opsGridList').hidden = b.dataset.tab !== 'grid';
            $('opsFacilities').hidden = b.dataset.tab !== 'facilities';
        });

        const eventClick = (e) => {
            const el = e.target.closest('[data-idx]'); if (!el) return;
            const ev = FloodSim.state.events[Number(el.dataset.idx)];
            if (ev && ev.lngLat) flyTo(ev.lngLat);
        };
        $('opsLog').addEventListener('click', eventClick);
        $('opsUpcoming').addEventListener('click', eventClick);
        $('opsSettlements').addEventListener('click', (e) => {
            const el = e.target.closest('[data-cluster]'); if (!el) return;
            const p = FloodSim.state.popPoints.find(pp => pp.cluster === el.dataset.cluster);
            if (p) flyTo(FloodSim.state.terrain.toLngLat(p.cell), 15);
        });
        $('opsGridList').addEventListener('click', (e) => {
            const el = e.target.closest('[data-hex]'); if (!el) return;
            const h = FloodGrid.hex(Number(el.dataset.hex));
            if (h) { flyTo(h.center, 12.5); openInspector({ lng: h.center[0], lat: h.center[1] }); }
        });
        $('opsFacilities').addEventListener('click', (e) => {
            const el = e.target.closest('[data-fac]'); if (!el) return;
            const f = FloodSim.state.facilityCells[Number(el.dataset.fac)];
            if (f) {
                flyTo(f.lngLat, 15.5);
                if (MeppadiRouting.supports(appState.currentVillageId) && f.osm) {
                    openInspector({ lng: f.lngLat[0], lat: f.lngLat[1], facility: f });
                    $('simInspector').scrollIntoView({ block: 'nearest' });
                }
            }
        });

        $('simInspectorClose').addEventListener('click', closeSimInspector);

        const togglePanels = () => setTools($('demoTools').hidden);
        setTools(false);
        $('btnHidePanels').addEventListener('click', togglePanels);

        document.addEventListener('keydown', (e) => {
            if (MeppadiView.active || MeppadiReplay.active) return;
            if (e.key === 'Escape') { setTools(false); return; }
            if (e.target.closest('input, select, textarea')) return;
            if (e.code === 'Space') { e.preventDefault(); stopTour(); FloodSim.toggle(); }
            else if (e.key === 'h' || e.key === 'H') togglePanels();
            else if (e.key === 'ArrowRight') FloodSim.seek(FloodSim.state.t + 1800);
            else if (e.key === 'ArrowLeft') FloodSim.seek(FloodSim.state.t - 1800);
        });

        map.on('click', (e) => {
            if (appState.rescueMode || MeppadiReplay.active) return;
            if (FloodSim.sample(e.lngLat.lng, e.lngLat.lat)) openInspector(e.lngLat);
        });

        window.addEventListener('resize', () => renderAll(FloodSim.snapshot(), true));
    }

    // ------------------------------------------------------------ public
    global.OpsUI = {
        stopTour,
        start(m) {
            map = m;
            FloodSim.init({ getPopulation: () => appState.apiData && appState.apiData.population });
            FloodRender.init(map);
            FloodGrid.init(map);
            MeppadiView.init(appState.currentVillageId);
            MeppadiReplay.init(map);
            FloodSim.on('scenario', onScenario);
            FloodSim.on('time', onTime);
            FloodSim.on('frame', () => { if (!FloodSim.state.playing) onTime(FloodSim.snapshot()); });
            FloodSim.on('done', () => renderAll(FloodSim.snapshot(), true));
            FloodSim.on('play', (p) => { if (!p && tour.active && !tour.busy && FloodSim.state.t >= FloodSim.state.scenario.tEnd) stopTour(); });
            FloodSim.on('play', () => renderAll(FloodSim.snapshot()));
            FloodSim.on('error', (e) => { $('opsComputeState').hidden = false; $('opsComputeState').textContent = e.message; });
            bindControls();
            renderAxis();
            // If the last tile request fails, MapLibre may never render again and
            // so never fire 'load' (which builds the risk/boundary layers). Nudge it.
            let loaded = false;
            map.once('load', () => { loaded = true; });
            const nudge = setInterval(() => { if (loaded) clearInterval(nudge); else map.triggerRepaint(); }, 1000);
            // steady monsoon rain for the full 24 h; the storm total is set per area (FloodSim)
            FloodSim.setVillage(appState.currentVillageId);
            appState.rainfallAmount = FloodSim.state.storm;
        },
        /** Vertical exaggeration per area: enough to read the relief, not so much that SRTM noise shows. */
        terrainExaggeration(id) { return terrainOn ? (VIEW[id] || VIEW.default).exaggeration : 0; },
        applyTerrain(id) {
            if (!map || !map.getSource('terrainSource')) return;
            const source = id === 'wayanad_meppadi' ? 'terrainSource' : 'plainsTerrain';
            map.setTerrain({ source, exaggeration: global.OpsUI.terrainExaggeration(id) });
            if (global.FloodRender) FloodRender.invalidate();
        },
        /** Frame the whole village / district in 3D, leaving room for the side panels. */
        fitArea(id) {
            const cfg = typeof SIMULATION_CONFIG !== 'undefined' && SIMULATION_CONFIG[id];
            if (!map || !cfg) return false;
            global.OpsUI.applyTerrain(id);
            const v = VIEW[id] || VIEW.default;
            const [w, s, e, n] = cfg.bbox;
            const narrow = window.innerWidth <= 900;
            // frame the area top-down, then tilt in: a tilted fitBounds leaves it tiny in the middle
            const padding = narrow ? { top: 130, bottom: 130, left: 18, right: 18 } :
                { top: 88, bottom: 102, left: 32, right: 32 };
            // zoom that fits the bounds top-down in the space between the panels (512 px tiles)
            const my = (lat) => (1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2;
            const availW = Math.max(200, window.innerWidth - padding.left - padding.right);
            const availH = Math.max(200, window.innerHeight - padding.top - padding.bottom);
            const zx = Math.log2(availW / ((e - w) / 360 * 512));
            const zy = Math.log2(availH / ((my(s) - my(n)) * 512));
            map.flyTo({
                center: [(w + e) / 2, (s + n) / 2], zoom: Math.min(zx, zy) + (terrainOn ? (zx < zy ? 0.1 : 0.3) : 0),
                pitch: terrainOn ? v.pitch : 0, bearing: terrainOn ? v.bearing : 0, duration: 2000, essential: true,
                padding
            });
            return true;
        },
        onVillageChange(id) {
            MeppadiReplay.close();
            $('btnTour').disabled = true;
            stopTour();
            MeppadiView.setArea(id);
            closeSimInspector();
            FloodSim.setVillage(id);
            appState.rainfallAmount = FloodSim.state.storm;
        },
        /** Short spoken/printed summary of the current situation. */
        summary() {
            const s = FloodSim.snapshot();
            if (!s.scenario || !s.derived) return '';
            return `${s.scenario.flood_type}. ${fmtT(s.t)}. Alert ${LEVEL_NAME[s.alert]}. ${s.derived.wetKm2.toFixed(1)} square kilometres under water; ${fmtInt(s.derived.exposed)} people in water over 30 centimetres.`;
        }
    };
})(window);
