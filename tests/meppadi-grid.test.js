const { test } = require('node:test');
const assert = require('node:assert/strict');
global.window = global;
require('../dashboard/js/flood-scenarios.js');
require('../dashboard/js/flood-sim.js');
require('../dashboard/js/meppadi-water.js');
require('../dashboard/js/flood-grid.js');

for (const villageId of ['wayanad_meppadi', 'darbhanga', 'dhemaji'])
test(villageId + ' grid conserves accumulated water, interpolates risk and keeps route snapshots independent', () => {
    const terrain = FloodScenarios.decodeTerrain(require('../dashboard/data/sim/' + villageId + '_terrain.json'));
    const scenario = FloodScenarios.buildScenario(terrain, villageId, 400);
    const N = terrain.nx * terrain.ny;
    const frames = [0, 40, 120, 300, 1000, 120, 0].map((mm, k) => ({
        k, t: k * 30, depth: new Uint16Array(N).fill(mm), conc: new Uint8Array(N),
        u: new Int8Array(N).fill(k === 5 ? 100 : 0), v: new Int8Array(N)
    }));
    const st = FloodSim.state;
    Object.assign(st, { frames, terrain, scenario, villageId, cellPop: new Float32Array(N), t: 0 });
    let tick;
    global.requestAnimationFrame = cb => { tick = cb; };
    const noOp = () => {};
    let onScenario;
    const originalOn = FloodSim.on;
    FloodSim.on = (event, handler) => { if (event === 'scenario') onScenario = handler; };
    FloodGrid.init({
        isStyleLoaded: () => true, getSource: () => ({ setData: noOp }), getZoom: () => 9,
        setLayoutProperty: noOp, getLayer: () => false, getPaintProperty: () => 1,
        setPaintProperty: noOp, setFeatureState: noOp
    });
    onScenario();
    FloodSim.on = originalOn;
    const cells = terrain.mask.reduce((sum, x) => sum + x, 0);
    for (const [time, avg, level] of [[0, 0, 0], [45, 80, 1], [60, 120, 2], [90, 300, 3],
        [120, 1000, 4], [150, 120, 3], [180, 0, 0]]) {
        st.t = time;
        tick();
        const summary = FloodGrid.summary();
        assert.equal(summary.counts[level], summary.total, 'level at ' + time);
        assert.ok(Math.abs(summary.volume - avg / 1000 * cells * terrain.dx * terrain.dy) < 0.01);
        if (time === 45) {
            const blocked = new Uint8Array(N);
            FloodGrid.markHighRisk(4, blocked);
            assert.equal(blocked.reduce((sum, x) => sum + x, 0), cells);
            assert.deepEqual(FloodGrid.summary(), summary);
        }
    }
    // One wet cell in a mostly dry hex must still be visible.
    const hex = Array.from({length:FloodGrid.summary().total}, (_, i) => FloodGrid.hex(i))
        .find(h => h.cells.length > 15 && !h.channelCells);
    for (const [mm, risk] of [[20, 1], [100, 2], [300, 3], [1000, 4]]) {
        frames.at(-1).depth[hex.cells[0]] = mm;
        st.runId = mm;
        tick();
        const hit = FloodGrid.ranked(1)[0];
        assert.equal(hit.s.risk, risk);
        assert.equal(hit.s.peak, mm / 1000);
        assert.ok(hit.s.stored < 0.1);
        const mask = new Uint8Array(N);
        FloodGrid.markHighRisk(frames.length - 1, mask);
        if (risk >= 3) assert.equal(mask[hex.cells[0]], 1);
    }
});

test('arrows follow the projected current and prefer high flux over nearby weak flow', () => {
    const t = { nx: 6, ny: 1, bounds: [0, 0, 6, 1], mask: [1, 1, 1, 1, 1, 0], toLngLat: i => [i, 0] };
    const map = { getCanvas: () => ({ clientWidth: 600, clientHeight: 400 }), getZoom: () => 11,
        project: ([x, y]) => ({ x: 50 + x * 54, y: 120 - y * 30 }) };
    const field = { d: [0.2, 2, 0, 1, 2, 3], u: [1, 2, 4, 0, 0, 6], v: [0, 0, 0, -1, 0, 0] };
    const arrows = MeppadiWater.arrows(t, field, map);
    assert.deepEqual(arrows.map(a => a.geometry.coordinates), [[1, 0], [3, 0]]);
    assert.deepEqual(arrows.map(a => a.properties.b), [90, 0]);
    map.project = ([x, y]) => ({ x: 100 + y * 30, y: 360 - x * 54 });
    assert.deepEqual(MeppadiWater.arrows(t, field, map).map(a => a.properties.b), [0, 90]);
});
