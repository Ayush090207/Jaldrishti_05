// Run with node --test tests/meppadi-water.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
global.window = global;
require('../dashboard/js/flood-scenarios.js');
require('../dashboard/js/flood-sim.js');
require('../dashboard/js/meppadi-water.js');
const runSolver = require('../dashboard/js/flood-sim-solver.js');

function run(surgeFrames, extra = {}) {
    return new Promise(resolve => {
        const frames = [];
        const worker = { postMessage(msg) {
            if (msg.type === 'frame') frames.push(msg);
            if (msg.type === 'done') resolve({ frames, balance: msg.massBalance });
        } };
        runSolver(worker);
        const values = n => new Float32Array(25).fill(n);
        worker.onmessage({ data: {
            type: 'run', runId: 1, nx: 5, ny: 5, dx: 100, dy: 100, tStart: 0,
            tEnd: 1200, frameEvery: 600, seriesStep: 300, surgeFrames,
            z: values(0).map((_, i) => 100 - i % 5), manning: values(0.06),
            rain: [0, 0], rainWeight: values(1), drainRate: values(0), infilMul: values(1),
            infil: { f0: 0, fc: 0, Fk: 0.02 },
            ...extra, pulses: [{ t: 300, duration: 120, cells: [12], volume: 35000, conc: 1 }]
        } });
    });
}
test('extra snapshots capture the surge without changing solver steps or regular outputs', async () => {
    const original = await run(false), sampled = await run(true);
    assert.deepEqual(original.frames.map(f => f.t), [0, 600, 1200]);
    assert.deepEqual(original.balance, sampled.balance);
    assert.ok(sampled.frames.some(f => f.t > 300 && f.t < 600 && f.depth[12] > 0 && f.u[12] > 0));
    const regular = sampled.frames.filter(f => f.t % 600 === 0).map((f, k) => ({ ...f, k }));
    assert.deepEqual(regular, original.frames);
    const frames = sampled.frames;
    Object.assign(FloodSim.state, { frames, derived: frames, scenario: { frameEvery: 600 } });
    for (const [k, frame] of frames.entries()) {
        assert.equal(frame.k, k);
        assert.equal(FloodSim.derivedAt(frame.t), frame);
        if (k) {
            assert.ok(frame.t > frames[k - 1].t);
            const bracket = FloodSim.frameBracket((frame.t + frames[k - 1].t) / 2);
            assert.equal(bracket.k0, k - 1);
            assert.ok(Math.abs(bracket.a - 0.5) < 1e-8);
        }
    }
});

test('plains sample rapid changes without changing regular frames or water balance', async () => {
    for (const [key, config] of [
        ['tributaryFrames', {tEnd: 12600}],
        ['breachFrames', {breaches: [{watch:12, cells:[12], lowerTo:[97], trigger:0, sustain:60}]}]
    ]) {
        const baseline = await run(false, structuredClone(config));
        const detailed = await run(false, {...config, [key]:true});
        assert.ok(detailed.frames.length > baseline.frames.length);
        assert.deepEqual(detailed.balance, baseline.balance);
        assert.deepEqual(detailed.frames.filter(f => f.t % 600 === 0).map((f,k) => ({...f,k})), baseline.frames);
    }
});

const nx = 10, ny = 8, N = nx * ny, width = nx * MeppadiWater.scale;
const grid = { nx, ny, mask: new Uint8Array(N).fill(1) };
const values = n => new Float32Array(N).fill(n);
const water = (u, v, d = 1) => ({
    d: values(d), u: values(u), v: values(v), c: values(0.12), trace: values(0), shade: values(1)
});
const draw = MeppadiWater.create(grid, null, Promise.resolve(null));
function raster(field, time, flow = true) {
    const data = new Uint8ClampedArray(width * ny * MeppadiWater.scale * 4);
    draw(data, field, time, { flow, style: 'natural' });
    return data;
}

test('dry land stays clear, stationary surfaces stay still and sediment changes the colour', () => {
    assert.ok(raster(water(5, 1, 0), 0).every(x => !x));
    assert.deepEqual(raster(water(0, 0), 0.3), raster(water(0, 0), 0.8));
    assert.deepEqual(raster(water(3, 2), 0.3, false), raster(water(3, 2), 0.8, false));
    const field = water(0, 0), clear = raster(field, 0);
    field.c.fill(1);
    const muddy = raster(field, 0);
    assert.ok(clear[2] > clear[0] && muddy[0] > muddy[2]);
    assert.equal(clear[3], muddy[3]);
    field.d.fill(0);
    field.d[44] = 5;
    const channel = raster(field, 0);
    const alpha = (x, y) => channel[((y * 6 + 3) * width + x * 6 + 3) * 4 + 3];
    assert.ok(alpha(4, 4) > 0);
    assert.equal(alpha(5, 4), 0);
    assert.equal(alpha(4, 5), 0);
});

test('moving highlights follow east, west, north and south velocities', () => {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const field = water(dx * 2, dy * 2);
        const before = raster(field, 1.105), after = raster(field, 1.495);
        const step = 4 * (dx + width * dy);
        let along = 0, against = 0;
        for (let i = 4 * width; i < before.length - 4 * width; i += 4) {
            along += Math.abs(before[i] - after[i + step]);
            against += Math.abs(before[i] - after[i - step]);
        }
        assert.ok(along < against * 0.6);
    }
});

test('packaged relief and the high-detail camera window are aligned with actual valley cells', () => {
    const root = path.join(__dirname, '../dashboard/data/sim');
    const t = FloodScenarios.decodeTerrain(JSON.parse(fs.readFileSync(path.join(root, 'wayanad_meppadi_terrain.json'))));
    const sc = FloodScenarios.buildScenario(t, 'wayanad_meppadi', 400);
    const view = MeppadiWater.corridor(t, sc);
    assert.equal(fs.statSync(path.join(root, 'meppadi_relief.bin')).size, t.nx * t.ny * MeppadiWater.scale ** 2);
    const [w, s, e, n] = view.bounds;
    for (const cell of [sc.landslide.source, ...sc.watchPoints.map(p => p.cell)]) {
        const [x, y] = t.toLngLat(cell);
        assert.ok(x > w && x < e && y > s && y < n);
        const r = view.top + Math.floor((n - y) / (n - s) * (view.bottom - view.top));
        const c = view.left + Math.floor((x - w) / (e - w) * (view.right - view.left));
        assert.equal(r * t.nx + c, cell);
    }
});
