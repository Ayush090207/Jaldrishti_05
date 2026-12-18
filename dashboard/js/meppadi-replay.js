/* A camera on the same simulation clock as the dashboard. */
(function (global) {
    'use strict';
    const $ = id => document.getElementById(id);
    const area = 'wayanad_meppadi';
    const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
    const mix = (a, b, f) => a + (b - a) * f;
    const ease = f => f * f * (3 - 2 * f);
    let map, session = null, pin, cameraTimer;

    function clock(t) {
        const pad = n => String(Math.floor(n)).padStart(2, '0');
        return 'T+' + pad(t / 3600) + ':' + pad(t / 60 % 60) + ':' + pad(t % 60);
    }
    function camera(t) {
        const { stops, start, end } = session;
        const [first, middle, last] = stops;
        const a = t <= middle.t ? first : middle, b = t <= middle.t ? middle : last;
        const progress = Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t)));
        const f = ease(progress), travel = 4 * f * (1 - f);
        const whole = (t - start) / (end - start);
        const center = [mix(a.xy[0], b.xy[0], f), mix(a.xy[1], b.xy[1], f)];
        const width = map.getCanvas().clientWidth;
        const zoom = Math.min(15.1, (session.pulse ? 14.35 : 11.65) + Math.log2(Math.max(430, width) / 680));
        return {
            center, zoom: zoom - 0.48 * travel - 0.35 * Math.max(0, (t - last.t) / (end - last.t)),
            pitch: (session.pulse ? 52 : 40) - 6 * whole, bearing: (session.pulse ? 45 : 22) - 26 * whole,
            padding: { top: 0, right: 0, bottom: 55, left: 0 }
        };
    }
    function syncPlay() {
        const playing = FloodSim.state.playing;
        $('valleyPlay').setAttribute('aria-label', playing ? 'Pause replay' : 'Play replay');
        $('valleyIcon').setAttribute('d', playing ? 'M5 4h5v16H5zM14 4h5v16h-5z' : 'M6 3v18l15-9z');
    }
    function update() {
        if (!session?.ready) return;
        const { start, end, pulse, stops } = session;
        const t = Math.max(start, Math.min(end, FloodSim.state.t));
        if (t >= end && FloodSim.state.playing) {
            FloodSim.pause();
            if (FloodSim.state.t !== end) { FloodSim.seek(end); return; }
        }
        const index = t < (stops[0].t + stops[1].t) / 2 ? 0 : t < (stops[1].t + stops[2].t) / 2 ? 1 : 2;
        const stop = stops[index], sample = FloodSim.sample(...stop.xy, t);
        if (index !== session.index) {
            session.index = index;
            $('valleyPlace').textContent = stop.name;
            pin.setLngLat(stop.xy).addTo(map);
        }
        $('valleyStage').textContent = !pulse ? stop.label : t < pulse.t ? 'Monsoon runoff' : index === 0 ? 'Slope failure' :
            sample.conc > 0.24 ? 'Sediment surge' : 'Downstream flow';
        $('valleyDepth').textContent = sample.depth.toFixed(2);
        $('valleySpeed').textContent = sample.speed.toFixed(1);
        $('valleyTime').textContent = clock(t);
        $('valleySeek').value = t;
        $('valleySeek').setAttribute('aria-valuetext', clock(t));
        $('valleySeek').style.setProperty('--pct', (100 * (t - start) / (end - start)) + '%');
        if (!session.entering && session.cameraTime !== t) {
            session.cameraTime = t;
            map.jumpTo(camera(t));
        }
    }
    // Follow actual wet cells near the first breach or tributary gauge.
    // Keep the three measured locations close enough for a continuous pan.
    function floodplainStops(sc, terrain, frames) {
        const origin = sc.breachSites?.[0] || sc.gauge;
        const { nx, dx, mask } = terrain;
        const range = (i, j) => dx * Math.hypot(i % nx - j % nx, Math.floor(i / nx) - Math.floor(j / nx));
        const first = { name: origin.label || origin.name, xy: terrain.toLngLat(origin.cell),
            t: sc.tEnd * 0.2, label: sc.riverCorridor ? 'Embankment' : 'Tributary gauge' };
        let previous = origin.cell;
        const stops = [first];
        for (const fraction of [0.51, 0.85]) {
            const frame = frames.find(f => f.t >= fraction * sc.tEnd);
            let best = -1, cell = previous;
            for (let i = 0; i < mask.length; i++) {
                if (!mask[i] || sc.initialDepth?.[i] > 0 || range(i, previous) > 6500) continue;
                const rise = frame.depth[i] - frames[0].depth[i];
                if (rise <= 0) continue;
                const score = rise * (1 + Math.min(1, range(i, previous) / 4000));
                if (score > best) { best = score; cell = i; }
            }
            stops.push({ name: sc.riverCorridor ? 'Darbhanga floodplain' : 'Dhemaji floodplain',
                xy: terrain.toLngLat(cell), t: frame.t, label: fraction < 0.6 ? 'Mid-storm' : 'Late storm' });
            previous = cell;
        }
        return stops;
    }

    function valleyStops(scenario, terrain, frames, pulse, end) {
        const points = scenario.watchPoints.map(p => {
            let peak = -1, t = pulse.t;
            for (const frame of frames) {
                if (frame.t < pulse.t || frame.t > end - 60) continue;
                if (frame.depth[p.cell] > peak) { peak = frame.depth[p.cell]; t = frame.t; }
            }
            return { name: p.name, xy: terrain.toLngLat(p.cell), t };
        });
        if (points[0].t < pulse.t + 300 || points[1].t <= points[0].t + 180) {
            points[0].t = pulse.t + 780;
            points[1].t = pulse.t + 1740;
        }
        return [{ name: 'Above Punchirimattam', xy: terrain.toLngLat(scenario.landslide.source),
            t: pulse.t + 90 }, ...points];
    }
    function prepare() {
        if (!session || session.ready) return;
        const { frames, terrain, scenario } = FloodSim.state;
        const { start, end, pulse } = session;
        const done = frames.at(-1)?.t || 0;
        if (done < end) {
            $('valleyLoading').textContent = 'Computing flood flow · ' + Math.floor(100 * done / end) + '%';
            return;
        }
        const rate = pulse ? 60 : 1800;
        session.stops = pulse ? valleyStops(scenario, terrain, frames, pulse, end)
            : floodplainStops(scenario, terrain, frames);
        session.ready = true;
        session.entering = true;
        const slider = $('valleySeek');
        slider.min = start;
        slider.max = end;
        $('valleyControls').hidden = false;
        $('valleyLoading').hidden = true;
        $('valleyRate').textContent = rate + '×';
        FloodSim.setSpeed(rate);
        FloodSim.seek(start);
        syncPlay();
        const duration = reduced() ? 0 : 1550;
        map.easeTo({ ...camera(start), duration });
        cameraTimer = setTimeout(() => {
            session.entering = false;
            FloodRender.set('valley', session.stops);
            update();
            if (!session.manual && !reduced()) FloodSim.play();
        }, duration);
    }
    function toggle() {
        if (!session?.ready) return;
        session.manual = true;
        if (FloodSim.state.t >= session.end) FloodSim.seek(session.start);
        FloodSim.toggle();
    }
    function open() {
        const st = FloodSim.state;
        if (session || !st.scenario) return;
        const id = st.scenario.villageId;
        const pulse = id === area ? st.scenario.pulses[0] : null;
        if (id === area && !pulse) return;
        $('valley').querySelector('.valley-caption').textContent = {
            wayanad_meppadi: 'Meppadi / Wayanad', darbhanga: 'Darbhanga / Bihar', dhemaji: 'Dhemaji / Assam'
        }[id];
        session = {
            pulse, start: pulse ? Math.max(0, pulse.t - 240) : 0,
            end: pulse ? Math.min(st.scenario.tEnd, pulse.t + 2460) : st.scenario.tEnd,
            camera: { center: map.getCenter(), padding: map.getPadding(), zoom: map.getZoom(),
                bearing: map.getBearing(), pitch: map.getPitch() },
            playing: st.playing, speed: st.speed, time: st.t, grid: FloodGrid.visible,
            layers: Object.fromEntries(['water', 'slope', 'style', 'flow'].map(key => [key, FloodRender.get(key)]))
        };
        FloodSim.pause();
        // Avoid holes in the dynamically draped 3D mesh when the camera
        // crosses tile boundaries on the plains. Retain DEM hillshading
        // and the terrain-aligned water bank texture in this overhead view.
        if (!pulse) map.setTerrain(null);
        FloodGrid.setVisible(false);
        session.boundaries = ['village-boundary-layer', 'village-boundary-glow']
            .filter(id => map.getLayer(id)).map(id => [id, map.getLayoutProperty(id, 'visibility') || 'visible']);
        for (const [id] of session.boundaries) map.setLayoutProperty(id, 'visibility', 'none');
        FloodRender.set('water', true);
        FloodRender.set('flow', true);
        FloodRender.set('slope', false);
        FloodRender.set('style', 'natural');
        $('hud').inert = true;
        $('eventBanner').hidden = true;
        document.body.classList.add('valley-replay');
        $('valleyStorm').textContent = ' · ' + st.storm + ' mm in 24 h';
        $('valleyLoading').hidden = false;
        $('valleyControls').hidden = true;
        $('valley').hidden = false;
        $('valleyClose').focus();
        prepare();
    }
    function close() {
        if (!session) return;
        clearTimeout(cameraTimer);
        const saved = session;
        FloodSim.pause();
        session = null;
        pin.remove();
        document.body.classList.remove('valley-replay');
        $('valley').hidden = true;
        $('hud').inert = false;
        if (FloodRender.get('valley')) FloodRender.set('valley', false);
        for (const [id, visibility] of saved.boundaries) {
            if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visibility);
        }
        if (!saved.pulse) global.OpsUI.applyTerrain(appState.currentVillageId);
        FloodGrid.setVisible(saved.grid);
        for (const [key, value] of Object.entries(saved.layers)) FloodRender.set(key, value);
        FloodSim.setSpeed(saved.speed);
        FloodSim.seek(saved.time);
        map.easeTo({ ...saved.camera, duration: reduced() ? 0 : 900 });
        if (saved.playing) FloodSim.play();
        $('btnTour').focus();
    }
    function init(m) {
        map = m;
        const el = document.createElement('div');
        el.className = 'valley-pin';
        pin = new maplibregl.Marker({ element: el });
        FloodSim.on('frame', prepare);
        FloodSim.on('time', update);
        FloodSim.on('play', () => { if (session) syncPlay(); });
        $('valleyPlay').addEventListener('click', toggle);
        $('valleyClose').addEventListener('click', close);
        $('valleySeek').addEventListener('input', e => {
            session.manual = true;
            FloodSim.pause();
            FloodSim.seek(+e.target.value);
        });
        document.addEventListener('keydown', e => {
            if (!session) return;
            if (e.key === 'Escape') close();
            else if (e.code === 'Space' && !e.target.closest('button')) { e.preventDefault(); toggle(); }
        });
    }
    global.MeppadiReplay = { init, open, close, get active() { return !!session; } };
})(window);
