// A small SVG path parser for the island's line icons (24 x 24 viewBox, as in the design).
// Output uses only absolute M, L, C and Z, so any 2D drawing API (Cairo) can replay it.

const ARGS = {m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0};

function tokenize(d) {
    const out = [];
    const re = /([MmLlHhVvCcSsQqTtAaZz])|(-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)/g;
    let m;
    while ((m = re.exec(d))) out.push(m[1] ?? Number(m[2]));
    return out;
}

/** Arc endpoint form to cubic Béziers (SVG spec, appendix F.6). Returns [[x1,y1,x2,y2,x,y], ...]. */
function arcToCubics(x0, y0, rx, ry, phiDeg, large, sweep, x, y) {
    if (rx === 0 || ry === 0 || (x0 === x && y0 === y)) return [[x0, y0, x, y, x, y]];
    rx = Math.abs(rx); ry = Math.abs(ry);
    const phi = phiDeg * Math.PI / 180, cos = Math.cos(phi), sin = Math.sin(phi);
    const dx = (x0 - x) / 2, dy = (y0 - y) / 2;
    const x1p = cos * dx + sin * dy, y1p = -sin * dx + cos * dy;
    const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
    const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
    const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
    let k = Math.sqrt(Math.max(0, num / den));
    if (large === sweep) k = -k;
    const cxp = k * rx * y1p / ry, cyp = -k * ry * x1p / rx;
    const cx = cos * cxp - sin * cyp + (x0 + x) / 2, cy = sin * cxp + cos * cyp + (y0 + y) / 2;
    const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
    let dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
    if (!sweep && dt > 0) dt -= 2 * Math.PI;
    else if (sweep && dt < 0) dt += 2 * Math.PI;
    const n = Math.ceil(Math.abs(dt) / (Math.PI / 2) - 1e-9);
    const step = dt / n, alpha = 4 / 3 * Math.tan(step / 4);
    const pt = t => [cx + rx * Math.cos(t) * cos - ry * Math.sin(t) * sin, cy + rx * Math.cos(t) * sin + ry * Math.sin(t) * cos];
    const der = t => [-rx * Math.sin(t) * cos - ry * Math.cos(t) * sin, -rx * Math.sin(t) * sin + ry * Math.cos(t) * cos];
    const out = [];
    for (let i = 0; i < n; i++) {
        const a = t1 + i * step, b = a + step;
        const [ax, ay] = pt(a), [bx, by] = pt(b), [dax, day] = der(a), [dbx, dby] = der(b);
        out.push([ax + alpha * dax, ay + alpha * day, bx - alpha * dbx, by - alpha * dby, bx, by]);
    }
    out[out.length - 1][4] = x; out[out.length - 1][5] = y;
    return out;
}

/**
 * @param {string} d an SVG path
 * @returns {Array<['M'|'L',number,number]|['C',number,number,number,number,number,number]|['Z']>}
 */
export function parsePath(d) {
    const tok = tokenize(d);
    const out = [];
    let i = 0, cmd = null, x = 0, y = 0, sx = 0, sy = 0, lastC = null, lastQ = null;
    const num = () => {
        if (typeof tok[i] !== 'number') throw new SyntaxError(`bad path near token ${i}: ${d}`);
        return tok[i++];
    };
    while (i < tok.length) {
        if (typeof tok[i] === 'string') cmd = tok[i++];
        else if (!cmd) throw new SyntaxError(`path must start with a command: ${d}`);
        const lc = cmd.toLowerCase(), rel = cmd !== cmd.toUpperCase();
        const ox = rel ? x : 0, oy = rel ? y : 0;
        let c = null, q = null;
        switch (lc) {
        case 'm':
            x = ox + num(); y = oy + num(); sx = x; sy = y;
            out.push(['M', x, y]);
            cmd = rel ? 'l' : 'L'; // further pairs are line-tos
            break;
        case 'l': x = ox + num(); y = oy + num(); out.push(['L', x, y]); break;
        case 'h': x = ox + num(); out.push(['L', x, y]); break;
        case 'v': y = oy + num(); out.push(['L', x, y]); break;
        case 'c': {
            const a = [ox + num(), oy + num(), ox + num(), oy + num(), ox + num(), oy + num()];
            out.push(['C', ...a]); c = [a[2], a[3]]; x = a[4]; y = a[5];
            break;
        }
        case 's': {
            const r = lastC ? [2 * x - lastC[0], 2 * y - lastC[1]] : [x, y];
            const a = [ox + num(), oy + num(), ox + num(), oy + num()];
            out.push(['C', r[0], r[1], ...a]); c = [a[0], a[1]]; x = a[2]; y = a[3];
            break;
        }
        case 'q': case 't': {
            const p = lc === 'q' ? [ox + num(), oy + num()] : (lastQ ? [2 * x - lastQ[0], 2 * y - lastQ[1]] : [x, y]);
            const e = [ox + num(), oy + num()];
            out.push(['C', x + 2 / 3 * (p[0] - x), y + 2 / 3 * (p[1] - y), e[0] + 2 / 3 * (p[0] - e[0]), e[1] + 2 / 3 * (p[1] - e[1]), e[0], e[1]]);
            q = p; x = e[0]; y = e[1];
            break;
        }
        case 'a': {
            const rx = num(), ry = num(), rot = num(), large = num(), sweep = num();
            const ex = ox + num(), ey = oy + num();
            for (const seg of arcToCubics(x, y, rx, ry, rot, !!large, !!sweep, ex, ey)) out.push(['C', ...seg]);
            x = ex; y = ey;
            break;
        }
        case 'z': out.push(['Z']); x = sx; y = sy; break;
        default: throw new SyntaxError(`unsupported path command ${cmd}`);
        }
        lastC = c; lastQ = q;
        if (ARGS[lc] === 0) cmd = null;
    }
    return out;
}
