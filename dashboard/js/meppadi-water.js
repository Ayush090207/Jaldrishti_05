/* Terrain drape for each simulation. The relief is a visual shoreline constraint only.
 * Model depth, concentration, velocities and route hazards stay on the native grid.
 */
(function (global) {
    'use strict';
    const scale = 6;
    const clamp = x => Math.min(1, Math.max(0, x));
    const smooth = x => x * x * (3 - 2 * x);
    const reliefByArea = new Map();
    function loadRelief(id) {
        const name = id === 'wayanad_meppadi' ? 'meppadi' : id;
        if (reliefByArea.has(name)) return reliefByArea.get(name);
        const reliefPromise = fetch('data/sim/' + name + '_relief.bin?v=1')
            .then(res => {
                if (!res.ok) throw new Error('Relief unavailable');
                return res.arrayBuffer();
            }).then(buffer => new Uint8Array(buffer)).catch(() => null);
        reliefByArea.set(name, reliefPromise);
        return reliefPromise;
    }

    // A repeatable foam texture. Subpixel sampling avoids crawling at low speeds.
    const grain = new Float32Array(256 * 256);
    let seed = 1729;
    for (let i = 0; i < grain.length; i++) {
        seed = (1664525 * seed + 1013904223) >>> 0;
        grain[i] = seed / 4294967296;
    }
    function noise(x, y) {
        const i = Math.floor(x), j = Math.floor(y);
        const fx = x - i, fy = y - j;
        const a = (j & 255) << 8, b = ((j + 1) & 255) << 8;
        const l = i & 255, r = (i + 1) & 255;
        return (grain[a + l] * (1 - fx) + grain[a + r] * fx) * (1 - fy) +
            (grain[b + l] * (1 - fx) + grain[b + r] * fx) * fy;
    }
    // A short line integral along the local current stretches the reflected
    // light into streamwise bands. Standing water has no moving whitecaps.
    function streak(x, y, dx, dy) {
        return noise(x, y) * 0.46 + (noise(x + dx, y + dy) + noise(x - dx, y - dy)) * 0.27;
    }

    // Limit extra texture work to the valley in the closer replay camera.
    // Keep pixel centres geographically registered to the full simulation.
    function corridor(t, sc, stops) {
        const plains = !sc.landslide;
        const cells = plains ? stops.map(stop => t.toCell(...stop.xy)) :
            [sc.landslide.source, ...sc.watchPoints.map(p => p.cell)];
        const xs = cells.map(i => i % t.nx), ys = cells.map(i => Math.floor(i / t.nx));
        // Floodplain replays follow the measured breach or tributary cells
        // through a wider field of view than the narrow mountain valley.
        const pad = Math.ceil(23000 / t.dx);
        const left = Math.max(0, Math.min(...xs) - (plains ? pad : 22));
        const right = Math.min(t.nx, Math.max(...xs) + (plains ? pad : 35));
        const top = Math.max(0, Math.min(...ys) - (plains ? pad : 38));
        const bottom = Math.min(t.ny, Math.max(...ys) + (plains ? pad : 16));
        const [w, s, e, n] = t.bounds, dx = (e - w) / t.nx, dy = (n - s) / t.ny;
        return { left, top, right, bottom, scale: plains ? 12 : 20,
            bounds: [w + left * dx, n - bottom * dy, w + right * dx, n - top * dy] };
    }

    function create(t, view, relief = loadRelief(t.id)) {
        const { nx, ny, mask } = t, count = nx * ny;
        const { left, top, right, bottom, scale: resolution } = view ||
            { left: 0, top: 0, right: nx, bottom: ny, scale };
        const width = (right - left) * resolution, height = (bottom - top) * resolution;
        const bank = new Float32Array(width * height);
        relief.then(data => {
            if (!data || data.length !== count * scale * scale) return;
            if (!view) {
                for (let i = 0; i < bank.length; i++) bank[i] = (data[i] - 128) / 127;
                return;
            }
            const stride = nx * scale;
            for (let y = 0; y < height; y++) {
                const gy = Math.max(0, Math.min(ny * scale - 1.001, (top + (y + 0.5) / resolution) * scale - 0.5));
                const iy = Math.floor(gy), fy = gy - iy;
                for (let x = 0; x < width; x++) {
                    const gx = Math.max(0, Math.min(stride - 1.001, (left + (x + 0.5) / resolution) * scale - 0.5));
                    const ix = Math.floor(gx), fx = gx - ix, i = iy * stride + ix;
                    const z = (data[i] * (1 - fx) + data[i + 1] * fx) * (1 - fy) +
                        (data[i + stride] * (1 - fx) + data[i + stride + 1] * fx) * fy;
                    // Fixed fine roughness keeps the shoreline from swimming with the current.
                    bank[y * width + x] = (z - 128) / 127 + 0.42 * (noise(x * 0.49, y * 0.49) - 0.5);
                }
            }
        });
        const wet = new Float32Array(count), unstable = new Uint8Array(count);
        const half = resolution / 2;
        // Each patch joins four model centres. Skip dry patches before shading.
        return function draw(data, field, seconds, layers, slopeLimit, saturation, sc, classes, bounds) {
            const { d, trace, u, v, c, shade } = field;
            const depthMode = layers.style === 'depth';
            const slopes = layers.slope && slopeLimit;
            const phase = (seconds / 2.6) % 1, other = (phase + 0.5) % 1;
            const blend = smooth(1 - Math.abs(2 * phase - 1));
            for (let i = 0; i < count; i++) {
                // Bound the influence of a very deep channel on its dry neighbours.
                wet[i] = Math.max(-1, Math.min(1, (d[i] - 0.1) / (d[i] > 0.1 ? 0.13 : 0.075)));
                if (slopes) unstable[i] = t.slope[i] >= 26 && Math.min(1, saturation * sc.rainWeight[i]) >= slopeLimit[i];
            }
            let x0 = left - 1, x1 = right, y0 = top - 1, y1 = bottom;
            if (bounds) {
                const [w, s, e, n] = t.bounds;
                const x = lon => (lon - w) * nx / (e - w), y = lat => (n - lat) * ny / (n - s);
                x0 = Math.max(x0, Math.floor(x(bounds.getWest())) - 3);
                x1 = Math.min(x1, Math.ceil(x(bounds.getEast())) + 3);
                y0 = Math.max(y0, Math.floor(y(bounds.getNorth())) - 3);
                y1 = Math.min(y1, Math.ceil(y(bounds.getSouth())) + 3);
            }
            for (let row = y0; row < y1; row++) for (let col = x0; col < x1; col++) {
                const a = Math.max(0, row) * nx + Math.max(0, col);
                const b = a + (col >= 0 && col < nx - 1 ? 1 : 0);
                const e = a + (row >= 0 && row < ny - 1 ? nx : 0), f = e + b - a;
                const hatch = slopes && (unstable[a] || unstable[b] || unstable[e] || unstable[f]);
                if (!hatch && Math.max(d[a], d[b], d[e], d[f]) <= 0.1 &&
                    (depthMode || Math.max(trace[a], trace[b], trace[e], trace[f]) < 0.3)) continue;
                for (let iy = row < top ? half : 0; iy < (row === bottom - 1 ? half : resolution); iy++) {
                    const y = (row - top) * resolution + half + iy, fy = (iy + 0.5) / resolution;
                    for (let ix = col < left ? half : 0; ix < (col === right - 1 ? half : resolution); ix++) {
                        const x = (col - left) * resolution + half + ix, fx = (ix + 0.5) / resolution;
                        const idx = y * width + x, p = idx * 4;
                        const home = iy < half ? (ix < half ? a : b) : (ix < half ? e : f);
                        const wa = (1 - fx) * (1 - fy), wb = fx * (1 - fy), we = fy * (1 - fx), wf = fx * fy;
                        const da = d[a] * wa, db = d[b] * wb, de = d[e] * we, df = d[f] * wf;
                        const depth = da + db + de + df;
                        const local = bank[idx];
                        const edge = wet[a] * wa + wet[b] * wb + wet[e] * we + wet[f] * wf;
                        const coverage = depthMode ? +(depth > 0.1) :
                            smooth(clamp(0.5 + 2.8 * (edge + 0.34 * local))) * clamp((depth - 0.075) / 0.045);
                        if (!coverage || (!mask[home] && depth < 0.3)) {
                            if (hatch && unstable[home] && (x + y) % 5 === 0) {
                                data[p] = 242; data[p + 1] = 96; data[p + 2] = 60; data[p + 3] = 170;
                            } else if (mask[home] && !depthMode) {
                                const high = trace[a] * wa + trace[b] * wb + trace[e] * we + trace[f] * wf;
                                if (high > 0.3 && depth < 0.1) {
                                    data[p] = 134; data[p + 1] = 102; data[p + 2] = 68;
                                    data[p + 3] = 72 * clamp(high - 0.3) * clamp(1 - depth * 10);
                                }
                            }
                            continue;
                        }
                        if (depthMode) {
                            const colour = classes[depth <= 0.15 ? 0 : depth <= 0.5 ? 1 : depth <= 1 ? 2 : depth <= 2 ? 3 : 4][1];
                            data[p] = colour[0]; data[p + 1] = colour[1]; data[p + 2] = colour[2]; data[p + 3] = 218;
                            continue;
                        }
                        // Weight velocity and tracer by water volume. Positive v points south.
                        const U = (u[a] * da + u[b] * db + u[e] * de + u[f] * df) / depth;
                        const V = (v[a] * da + v[b] * db + v[e] * de + v[f] * df) / depth;
                        const silt = smooth(clamp(((c[a] * da + c[b] * db + c[e] * de + c[f] * df) / depth - 0.13) / 0.68));
                        const speed = Math.sqrt(U * U + V * V);
                        const fast = clamp(speed / 3.2), deep = depth / (depth + 0.55);
                        const sun = shade[a] * wa + shade[b] * wb + shade[e] * we + shade[f] * wf;
                        let foam = 0, reflection = 0;
                        if (layers.flow && speed > 0.04) {
                            // Travel along the two velocity components, with a bounded visual rate.
                            // Sliding a second, finer texture over the swell breaks up the highlights.
                            // Make slower floodplain currents legible without animating
                            // standing pools or changing hydraulic velocity readings.
                            const k = (view ? 29 : 12) / ((t.dx > 250 ? 0.85 : 1.6) + speed);
                            const ax = x - U * k * phase, ay = y - V * k * phase;
                            const bx = x + 37 - U * k * other, by = y + 53 - V * k * other;
                            const dx = U / (speed + 0.5), dy = V / (speed + 0.5);
                            const n = view ?
                                streak(ax * 0.51, ay * 0.51, dx, dy) * blend +
                                streak(bx * 0.51, by * 0.51, dx, dy) * (1 - blend) :
                                noise(ax * 0.62, ay * 0.62) * blend + noise(bx * 0.62, by * 0.62) * (1 - blend);
                            const ripple = view ? noise(ax, ay) * blend + noise(bx, by) * (1 - blend) : n;
                            reflection = (n - 0.5) * (48 + 122 * fast) + (ripple - 0.5) * (12 + 28 * fast);
                            foam = smooth(clamp((n * 0.8 + ripple * 0.2 - 0.56) * 5.5)) * fast * 0.82;
                        }
                        const shine = 0.46 + 0.54 * sun;
                        const glint = reflection + local * 7 + (1 - coverage) * 18 +
                            (grain[(y & 255) * 256 + (x & 255)] - 0.5) * 18;
                        const R = (111 - 82 * deep) * (1 - silt) + (180 - 54 * deep) * silt;
                        const G = (181 - 91 * deep) * (1 - silt) + (141 - 49 * deep) * silt;
                        const B = (187 - 57 * deep) * (1 - silt) + (103 - 44 * deep) * silt;
                        data[p] = (R * shine + glint) * (1 - foam) + 238 * foam;
                        data[p + 1] = (G * shine + glint) * (1 - foam) + 247 * foam;
                        data[p + 2] = (B * shine + glint) * (1 - foam) + 245 * foam;
                        data[p + 3] = coverage * (132 + 114 * deep + foam * 24);
                    }
                }
            }
        };
    }
    // Select across all wet cells, strongest moving water first. Spacing in
    // screen pixels keeps parallel channels readable at different zoom levels.
    function arrows(t, field, map) {
        const candidates = [];
        const { d, u, v } = field;
        for (let i = 0; i < d.length; i++) {
            if (!t.mask[i] || d[i] < 0.15) continue;
            const speed = Math.hypot(u[i], v[i]);
            if (speed < (t.dx > 250 ? 0.095 : 0.18)) continue;
            candidates.push({ i, speed, flux: d[i] * speed });
        }
        candidates.sort((a, b) => b.flux - a.flux);
        const { clientWidth: width, clientHeight: height } = map.getCanvas();
        const selected = [], features = [];
        const gap = map.getZoom() < 13 ? 66 : 54;
        for (const { i, speed } of candidates) {
            const coordinates = t.toLngLat(i);
            const p = map.project(coordinates);
            if (p.x < 0 || p.x > width || p.y < 0 || p.y > height) continue;
            if (selected.some(q => (q.x - p.x) ** 2 + (q.y - p.y) ** 2 < gap * gap)) continue;
            selected.push(p);
            // Project a short downstream step to account for pitch and bearing.
            const tip = map.project([coordinates[0] + u[i] / speed * (t.bounds[2] - t.bounds[0]) / t.nx,
                coordinates[1] - v[i] / speed * (t.bounds[3] - t.bounds[1]) / t.ny]);
            const bearing = Math.atan2(tip.x - p.x, p.y - tip.y) * 180 / Math.PI;
            const strength = Math.min(1, speed / 3);
            features.push({ type: 'Feature', geometry: { type: 'Point', coordinates },
                properties: { l: 0, b: bearing, k: 0.62 + 0.24 * strength, o: 0.77 + 0.2 * strength } });
        }
        return features;
    }
    global.MeppadiWater = { create, scale, corridor, arrows };
})(window);
