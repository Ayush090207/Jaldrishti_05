/* Meppadi walking routes. The graph is generated offline from OSM. FloodSim
 * and FloodGrid supply read-only scenario snapshots, never road geometry. */
(function (global) {
    'use strict';

    const AREA = 'wayanad_meppadi';
    const CLEAR = 65535;
    const LIMIT = 200; // maximum estimated approach length, in metres
    const supports = id => [AREA, 'darbhanga', 'dhemaji'].includes(id);

    // Keep the original conservative street buffer even though the new
    // shoreline no longer widens deep channels into neighbouring cells.
    // A bilinear surface reaches its maximum on each quarter cell at a
    // corner, edge midpoint or centre. Close every cell touched by 100 mm.
    function markWater(t, frame, mask) {
        const { nx, ny } = t;
        const d = frame.depth, surface = new Float32Array(d.length);
        for (let i = 0; i < d.length; i++) {
            if (d[i] >= 50 && frame.u[i] ** 2 + frame.v[i] ** 2 >= 25) mask[i] = 1;
            const x = i % nx, y = Math.floor(i / nx);
            let sum = 0, count = 0, max = 0;
            for (let r = Math.max(0, y - 1); r <= Math.min(ny - 1, y + 1); r++) {
                for (let c = Math.max(0, x - 1); c <= Math.min(nx - 1, x + 1); c++) {
                    const h = d[r * nx + c];
                    sum += h;
                    count++;
                    max = Math.max(max, h);
                }
            }
            surface[i] = Math.max(d[i], 0.35 * d[i] + 0.65 * sum / count, max > 500 ? 0.4 * max : 0);
        }
        for (let i = 0; i < d.length; i++) {
            const east = i % nx < nx - 1, south = i + nx < d.length;
            const h = surface[i];
            if (h >= 100) mask[i] = 1;
            if (east && h + surface[i + 1] >= 200) mask[i] = mask[i + 1] = 1;
            if (south && h + surface[i + nx] >= 200) mask[i] = mask[i + nx] = 1;
            if (east && south && h + surface[i + 1] + surface[i + nx] + surface[i + nx + 1] >= 400) {
                mask[i] = mask[i + 1] = mask[i + nx] = mask[i + nx + 1] = 1;
            }
        }
    }

    // Build once per storm, backwards. next[k][cell] is the first hazardous
    // frame at or after k. A shorter route can clear a road before it closes.
    async function forecast(state, grid, stillCurrent = () => true) {
        const { scenario: sc, terrain: t, frames } = state;
        const count = t.nx * t.ny;
        const regularCount = 1 + sc.tEnd / sc.frameEvery;
        if (!state.done || !supports(sc.villageId) || (t.id && t.id !== sc.villageId) || frames.length < regularCount) {
            throw new Error('Incomplete or mismatched simulation');
        }
        const next = new Array(regularCount);
        const row = new Uint16Array(count).fill(CLEAR);
        const slopes = [];
        for (let i = 0; i < count; i++) if (sc.villageId === AREA && t.slope[i] >= 26) slopes.push(i);
        for (let k = frames.length - 1; k >= 0; k--) {
            if (!stillCurrent()) return null;
            const frame = frames[k], blocked = new Uint8Array(count);
            if (frame.k !== k || frame.depth.length !== count || !Number.isFinite(frame.t) ||
                frame.t < 0 || frame.t > sc.tEnd || (k && frames[k - 1].t >= frame.t)) {
                throw new Error('Missing flood snapshot');
            }
            grid.markHighRisk(k, blocked);
            markWater(t, frame, blocked);
            const rain = FloodScenarios.seriesValueAt(sc.cumRain, sc.tStart, frame.t);
            for (const i of slopes) {
                const wet = Math.min(1, rain * sc.rainWeight[i] / FloodScenarios.SLOPE_MODEL.saturationMm);
                if (FloodScenarios.factorOfSafety(t.slope[i], wet) < 1) blocked[i] = 1;
            }
            // Keep the route clock on its regular grid. Intervening surge
            // hazards close the preceding interval, including brief peaks.
            const slot = Math.ceil(frame.t / sc.frameEvery);
            for (let i = 0; i < count; i++) if (blocked[i] || !t.mask[i]) row[i] = slot;
            if (frame.t === slot * sc.frameEvery) next[slot] = row.slice();
            if (k % 8 === 0) await new Promise(resolve => setTimeout(resolve, 0));
        }
        if (next.includes(undefined)) throw new Error('Missing flood snapshot');
        return { next, step: sc.frameEvery, end: sc.tEnd };
    }

    // Cover the whole bounding rectangle, including both sides of any
    // diagonal cell crossing. Street segments are at most 20 metres long.
    function cells(t, a, b) {
        const i = t.toCell(...a), j = t.toCell(...b), nx = t.nx;
        if (i < 0 || j < 0) return [-1];
        if (i === j) return [i];
        const result = [];
        for (let row = Math.floor(Math.min(i, j) / nx); row <= Math.floor(Math.max(i, j) / nx); row++) {
            for (let x = Math.min(i % nx, j % nx); x <= Math.max(i % nx, j % nx); x++) result.push(row * nx + x);
        }
        return result;
    }

    function siteCells(terrain, site) {
        const area = site.campus_bounds ? cells(terrain, ...site.campus_bounds) : [site.cell];
        const link = site.access ? cells(terrain, site.access.coordinates, site.access.frontage) : [];
        return [...new Set([...area, ...link])];
    }

    function box(ring) {
        let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
        for (const [x, y] of ring) {
            w = Math.min(w, x); s = Math.min(s, y);
            e = Math.max(e, x); n = Math.max(n, y);
        }
        return { w, s, e, n, ring };
    }

    function side(a, b, c) {
        return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    }

    // A tap must not jump to a road across a stream, wall or building.
    function obstructed(a, b, barriers) {
        const bounds = box([a, b]);
        return barriers.some(({ w, s, e, n, ring }) => {
            if (e < bounds.w || w > bounds.e || n < bounds.s || s > bounds.n) return false;
            let inside = false;
            for (let i = 1; i < ring.length; i++) {
                const p = ring[i - 1], q = ring[i];
                if ((p[1] > a[1]) !== (q[1] > a[1]) &&
                    a[0] < (q[0] - p[0]) * (a[1] - p[1]) / (q[1] - p[1]) + p[0]) inside = !inside;
                if (Math.max(p[0], q[0]) < bounds.w || Math.min(p[0], q[0]) > bounds.e ||
                    Math.max(p[1], q[1]) < bounds.s || Math.min(p[1], q[1]) > bounds.n) continue;
                if (side(a, b, p) * side(a, b, q) <= 0 && side(p, q, a) * side(p, q, b) <= 0) return true;
            }
            return inside;
        });
    }

    // Binary min-heap for earliest arrival times.
    class Queue {
        constructor() { this.items = []; }
        push(node, time) {
            const heap = this.items;
            let i = heap.length;
            while (i && heap[(i - 1) >> 1].time > time) {
                heap[i] = heap[(i - 1) >> 1];
                i = (i - 1) >> 1;
            }
            heap[i] = { node, time };
        }
        pop() {
            const heap = this.items, first = heap[0], last = heap.pop();
            if (heap.length) {
                let i = 0;
                while (2 * i + 1 < heap.length) {
                    let child = 2 * i + 1;
                    if (child + 1 < heap.length && heap[child + 1].time < heap[child].time) child++;
                    if (heap[child].time >= last.time) break;
                    heap[i] = heap[child];
                    i = child;
                }
                heap[i] = last;
            }
            return first;
        }
    }

    function create(network, sites, terrain) {
        const id = network.area, valley = id === AREA;
        if (!supports(id) || terrain.id !== id) throw new Error('Wrong routing area');
        const MX = valley ? 109080 : 111320 * Math.cos((network.bounds[1] + network.bounds[3]) * Math.PI / 360);
        const MY = valley ? 110620 : 110800;
        const distance = (a, b) => Math.hypot((a[0] - b[0]) * MX, (a[1] - b[1]) * MY);
        const { nodes, streets, stops } = network;
        const graph = nodes.map(() => []), edges = [];
        const barriers = network.barriers.map(box);
        for (const street of streets) {
            for (let j = 1; j < street.nodes.length; j++) {
                const a = street.nodes[j - 1], b = street.nodes[j];
                const covered = cells(terrain, nodes[a], nodes[b]);
                if (covered.some(i => !terrain.mask[i])) continue;
                const metres = distance(nodes[a], nodes[b]);
                const slope = Math.max(...covered.map(i => terrain.slope[i]));
                // Planning speed 4 km/h with a terrain and steps allowance.
                const seconds = metres * 0.9 * (1 + slope / 30) * (street.kind === 'steps' ? 1.5 : 1);
                const edge = { a, b, covered, metres, seconds, street };
                edges.push(edge);
                graph[a].push(edge);
                graph[b].push(edge);
            }
        }
        const camps = [];
        for (const p of sites) {
            const stop = stops[p.id];
            const formerCamp = valley && p.type === 'shelter' && p.past_camp_source;
            const candidate = p.candidate === true && p.osm && !p.past_camp_source &&
                ['school', 'hospital', 'college', 'university', 'community_centre', 'social_facility', 'townhall', 'ngo'].includes(p.type);
            const maxGap = formerCamp ? 12 : p.unmapped_entrance && p.type === 'hospital' ? 75 : 35;
            if (p.village_id !== id || !p.campus_bounds || !(formerCamp || candidate) ||
                !['open', 'unconfirmed'].includes(p.status) || !p.access || !nodes[stop] ||
                !(p.access.gap_m <= maxGap) || p.capacity === 0) continue;
            if (distance(nodes[stop], p.access.coordinates) > 0.1 ||
                !graph[stop].some(edge => edge.street.id === p.access.way)) continue;
            const location = p.lngLat;
            const covered = siteCells(terrain, p);
            camps.push({ ...p, location, stop, covered });
        }

        // Search from the actual tap. Off-street travel is an estimate, so
        // stop at a nearby reachable road and stay on the graph from there.
        function approach(point, departure, hazard, clear, inventory) {
            const [lng, lat] = point;
            const nearby = barriers.filter(b => b.e >= lng - LIMIT / MX && b.w <= lng + LIMIT / MX &&
                b.n >= lat - LIMIT / MY && b.s <= lat + LIMIT / MY);
            if (obstructed(point, point, nearby)) return { error: 'barrier' };

            function project(p, edge) {
                const a = nodes[edge.a], b = nodes[edge.b];
                const dx = (b[0] - a[0]) * MX, dy = (b[1] - a[1]) * MY;
                const dot = (p[0] - a[0]) * MX * dx + (p[1] - a[1]) * MY * dy;
                const fraction = Math.min(1, Math.max(0, dot / (dx * dx + dy * dy)));
                const start = [a[0] + fraction * dx / MX, a[1] + fraction * dy / MY];
                return { start, gap: distance(p, start), edge, fraction };
            }
            const options = [];
            for (const edge of edges) {
                const a = nodes[edge.a];
                if (!edge.metres || Math.abs(a[0] - lng) * MX > LIMIT + edge.metres ||
                    Math.abs(a[1] - lat) * MY > LIMIT + edge.metres) continue;
                const snap = project(point, edge);
                if (snap.gap <= LIMIT) options.push(snap);
            }
            if (!options.length) return { error: 'far' };
            options.sort((a, b) => a.gap - b.gap);
            const { latest } = reachability(departure, hazard, inventory);
            const onStreet = options[0].gap < 1;
            const candidates = options.filter(({ edge, gap }) =>
                (!onStreet || gap < 1) && Math.max(latest[edge.a], latest[edge.b]) >= departure);
            if (!candidates.length) return { error: 'disconnected', start: point };

            // Check all cells along each short move, including diagonals.
            // Budget 2.5 km/h away from streets and reject steep ground.
            const pace = 1.44;
            function passable(a, b, metres) {
                const covered = cells(terrain, a, b);
                return clear(covered, metres * pace) && covered.every(i => terrain.slope[i] < 20) &&
                    !obstructed(a, b, nearby);
            }
            function joins(snap, metres) {
                const { edge, start, fraction } = snap;
                function feasible(node, share) {
                    const seconds = metres * pace + edge.seconds * share;
                    return departure + seconds <= latest[node] && clear(cells(terrain, start, nodes[node]), seconds);
                }
                return feasible(edge.a, fraction) || feasible(edge.b, 1 - fraction);
            }

            // A six-metre search lattice permits detours around obstacles.
            // The straight-line distance to the nearest road is a lower
            // bound, so stop once no shorter connection remains possible.
            const queue = new Queue(), visited = new Set(), shortest = new Map();
            const first = { x: 0, y: 0, p: point, travelled: 0 };
            let best = null, limit = LIMIT;
            function enqueue(node) {
                let lower = Infinity;
                for (const option of candidates) {
                    if (option.gap > limit) break;
                    const snap = node === first ? option : project(node.p, option.edge);
                    lower = Math.min(lower, snap.gap);
                    const length = node.travelled + snap.gap;
                    if (length > limit || (node !== first && snap.gap > 9)) continue;
                    if (!joins(snap, length)) continue;
                    if (length > 0.01) {
                        const n = Math.ceil(snap.gap / 6);
                        let prev = node.p, valid = true;
                        for (let j = 1; j <= n; j++) {
                            const p = node.p.map((v, i) => v + (snap.start[i] - v) * j / n);
                            if (!passable(prev, p, node.travelled + snap.gap * j / n)) { valid = false; break; }
                            prev = p;
                        }
                        if (!valid) continue;
                    }
                    limit = length;
                    best = { ...snap, gap: length, seconds: length * pace, via: node };
                }
                const score = node.travelled + lower;
                if (!onStreet && score < limit - 0.01) queue.push(node, score);
            }
            enqueue(first);
            while (queue.items.length) {
                const { node, time } = queue.pop();
                if (time >= limit - 0.01) break;
                const key = node.y * 100 + node.x;
                if (visited.has(key)) continue;
                visited.add(key);
                for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
                    const x = node.x + dx, y = node.y + dy;
                    if (visited.has(y * 100 + x)) continue;
                    const travelled = node.travelled + 6 * Math.hypot(dx, dy);
                    const id = y * 100 + x;
                    if (travelled >= limit || shortest.get(id) <= travelled) continue;
                    const p = [lng + 6 * x / MX, lat + 6 * y / MY];
                    if (passable(node.p, p, travelled)) {
                        shortest.set(id, travelled);
                        enqueue({ x, y, p, travelled, prev: node });
                    }
                }
            }
            if (!best) return { error: 'blocked', start: point };
            const path = [best.start];
            for (let node = best.via; node; node = node.prev) path.push(node.p);
            return { ...best, path: path.reverse() };
        }

        // Walk backwards from eligible camps, propagating the latest time
        // a walker can leave each junction. Only hint a segment if the whole
        // segment can be traversed and a camp reached before closures.
        function reachability(departure, { next, step, end }, inventory) {
            const row = next[Math.floor(departure / step)];
            if (!row || departure + step > end) return {};
            const latest = new Float64Array(nodes.length).fill(-Infinity);
            const queue = new Queue(), reachable = new Set();
            for (const camp of camps) {
                if (inventory?.get(camp.id)?.eligible === false || !camp.covered.every(i => row[i] === CLEAR)) continue;
                latest[camp.stop] = end;
                queue.push(camp.stop, -end);
            }
            while (queue.items.length) {
                const { node, time } = queue.pop();
                if (latest[node] > -time) continue;
                for (const edge of graph[node]) {
                    const other = edge.a === node ? edge.b : edge.a;
                    let deadline = -time;
                    for (const i of edge.covered) deadline = Math.min(deadline, (row[i] - 1) * step);
                    const leave = deadline - edge.seconds;
                    if (leave < departure) continue;
                    reachable.add(edge);
                    if (leave <= latest[other]) continue;
                    latest[other] = leave;
                    queue.push(other, -leave);
                }
            }
            return { latest, reachable };
        }

        function guides(departure, hazard, inventory) {
            const { reachable } = reachability(departure, hazard, inventory);
            if (!reachable) return [];
            const paths = [];
            let last;
            for (const edge of edges) {
                if (!reachable.has(edge)) continue;
                if (!last || last.b !== edge.a || last.street !== edge.street) paths.push([nodes[edge.a]]);
                paths[paths.length - 1].push(nodes[edge.b]);
                last = edge;
            }
            return paths;
        }

        function fromNearestStreet(point, departure, hazard, inventory) {
            const { step, end, next } = hazard;
            const k = Math.floor(departure / step), row = next[k];
            if (!row || departure + step > end) return { error: 'horizon' };
            if (network.bounds) {
                const [w, s, e, n] = network.bounds;
                if (point[0] < w || point[0] > e || point[1] < s || point[1] > n) return { error: 'far' };
            }
            const cell = terrain.toCell(...point);
            if (cell < 0 || !terrain.mask[cell]) return { error: 'far' };
            if (!clear([cell], 1)) return { error: 'hazard' };
            // Check both ends of the forecast interval containing arrival.
            // Never assume a road will reopen after a modelled closure.
            function clear(covered, seconds) {
                const until = Math.ceil((departure + seconds) / step);
                return until < next.length && covered.every(i => row[i] > until);
            }
            const clearSites = camps.filter(camp => camp.covered.every(i => row[i] === CLEAR));
            if (!clearSites.length) return { error: 'closed' };
            const targets = clearSites.filter(c => inventory?.get(c.id)?.eligible !== false);
            if (!targets.length) return { error: 'capacity' };
            const snap = approach(point, departure, hazard, clear, inventory);
            if (snap.error) return snap;
            const { start, gap, edge, fraction } = snap;
            // Minimise actual walking distance. Keep faster but longer arrivals
            // too, since they can still beat a flood closure farther ahead.
            const labels = new Map(), queue = new Queue();
            const pending = new Set(targets.map(c => c.stop));
            function visit(node, from, road, share) {
                const seconds = (from?.seconds ?? snap.seconds) + road.seconds * share;
                const metres = road.metres * share;
                const distance = (from?.distance ?? gap) + metres;
                const prior = labels.get(node) || [];
                if (prior.some(l => l.distance <= distance && l.seconds <= seconds)) return;
                const covered = from ? road.covered : cells(terrain, start, nodes[node]);
                if (!clear(covered, seconds)) return;
                const label = { node, from, street: road.street, metres, seconds, distance };
                labels.set(node, [...prior.filter(l => l.distance < distance || l.seconds < seconds), label]);
                queue.push(label, distance);
            }
            visit(edge.a, null, edge, fraction);
            visit(edge.b, null, edge, 1 - fraction);
            while (queue.items.length && pending.size) {
                const { node: label } = queue.pop();
                const node = label.node;
                if (!labels.get(node).includes(label)) continue;
                pending.delete(node);
                for (const road of graph[node]) visit(road.a === node ? road.b : road.a, label, road, 1);
            }
            const routes = [];
            for (const camp of targets) {
                const status = inventory?.get(camp.id);
                const shortest = labels.get(camp.stop)?.reduce((a,b) => a.distance < b.distance ? a : b);
                if (!shortest) continue;
                const path = [], legs = [];
                let metres = gap;
                for (let leg = shortest; leg; leg = leg.from) {
                    if (leg.metres < 0.001) continue;
                    path.push(nodes[leg.node]);
                    metres += leg.metres;
                    const last = legs[legs.length - 1];
                    if (last && last.street.id === leg.street.id) last.metres += leg.metres;
                    else legs.push({ street: leg.street, metres: leg.metres });
                }
                path.push(start);
                routes.push({ camp, status, metres, seconds: shortest.seconds, path: path.reverse(), legs: legs.reverse(), gap,
                    approach: snap.path });
            }
            return routes.length ? { routes } : { error: 'disconnected', start };
        }

        function plan(point, departure, hazard, inventory) {
            const result = fromNearestStreet(point, departure, hazard, inventory);
            if (result.error) return result;
            const { routes } = result;
            // An outdoor tap may be near two separate street networks. If the
            // first reaches only one site, try another screened approach from
            // the original tap. Never jump off a mapped street mid-route.
            if (routes.length === 1 && routes[0].gap >= 1 && camps.length > 1) {
                const remaining = new Map(inventory);
                remaining.set(routes[0].camp.id, {eligible:false});
                const other = fromNearestStreet(point, departure, hazard, remaining);
                if (other.routes) routes.push(...other.routes);
            }
            // Compare similar walking distances in 100 m bands, so a large
            // facility can't displace a much closer equally stocked one.
            const stockRank = { Enough: 0, Unknown: 1, Shortage: 2 };
            routes.sort((a, b) => {
                if (a.status && b.status) {
                    const supply = stockRank[a.status.supplies] - stockRank[b.status.supplies];
                    const band = Math.floor(a.metres / 100) - Math.floor(b.metres / 100);
                    const capacity = (b.status.capacity ?? 0) - (a.status.capacity ?? 0);
                    if (supply || band || capacity) return supply || band || capacity;
                }
                return a.metres - b.metres || a.seconds - b.seconds;
            });
            return { routes: routes.slice(0, 3) };
        }
        return { plan, guides, camps };
    }

    global.MeppadiRouting = { create, forecast, AREA, supports, siteCells };
})(globalThis);
