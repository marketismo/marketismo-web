/* Fit Your Eyes: 3D glasses.
   Each model is built in three.js from its traced front shape (the TRACED block in index.html):
   - the frame front is the traced silhouette with the lens openings cut out, extruded to its real thickness with rounded,
     bevelled edges, then curved round the face. The curve keeps every point's position as seen from the front, so the front
     view still matches the photo the outline was traced from; turned views show the wrap and the thickness.
   - the lenses sit in grooves in the frame, curved the same way, tinted or mirror-coated.
   - the temples run back from the hinges and curl down behind the ears.
   It is lit by a studio of soft boxes so the plastic and metal pick up real highlights, and rendered off-screen with a
   transparent background, then drawn onto the 2D canvas at the face position. If WebGL or the three.js download fails,
   the page keeps its flat 2D drawing. */
(() => {
  const G3D = (window.G3D = { ready: false, failed: false });
  const VER = "0.170.0";
  let T, renderer, scene, camera, root, occluder, noseOcc;
  const geoCache = new Map(), groups = new Map();

  // How strongly each model wraps round the face: the radius of the front curve, in frame widths (smaller = more wrap).
  const WRAP = { minute: 0.6, monsterdog: 0.6, racingjacket: 0.6, jawbone: 0.62, splitjacket: 0.64, splitthump: 0.7, thump: 0.62,
    razrwire: 0.64, romeo: 0.6, xx: 0.66, xsquared: 0.8, fuelcell: 0.95 };

  /* ---------- outlines → solids ---------- */
  const PX = 1000, X0 = -0.62, X1 = 0.62, Y0 = -0.42, Y1 = 0.42;   // raster window in frame units (y down, as in TRACED)
  function mask(draw) {
    const W = Math.round((X1 - X0) * PX) + 2, H = Math.round((Y1 - Y0) * PX) + 2;
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const g = c.getContext("2d"); g.setTransform(PX, 0, 0, PX, 1 - X0 * PX, 1 - Y0 * PX); draw(g);
    const d = g.getImageData(0, 0, W, H).data, a = new Float32Array(W * H);
    for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3] / 255;
    return { a, W, H };
  }
  // marching squares on the alpha channel (sub-pixel, from the anti-aliasing) → closed outlines in frame units
  function contours({ a, W, H }) {
    const v = (x, y) => a[y * W + x], nb = new Map(), pos = new Map();
    const key = (x, y, h) => (h ? "h" : "v") + x + "_" + y;
    const at = (x, y, h) => { const p = v(x, y), q = h ? v(x + 1, y) : v(x, y + 1), t = (0.5 - p) / (q - p); return h ? [x + t, y] : [x, y + t]; };
    const link = (A, B) => {
      for (const [k, p] of [A, B]) if (!pos.has(k)) pos.set(k, p);
      (nb.get(A[0]) || nb.set(A[0], []).get(A[0])).push(B[0]);
      (nb.get(B[0]) || nb.set(B[0], []).get(B[0])).push(A[0]);
    };
    const CASES = { 1: [["L", "B"]], 2: [["B", "R"]], 3: [["L", "R"]], 4: [["T", "R"]], 5: [["L", "B"], ["T", "R"]], 6: [["T", "B"]], 7: [["L", "T"]],
      8: [["L", "T"]], 9: [["T", "B"]], 10: [["L", "T"], ["B", "R"]], 11: [["T", "R"]], 12: [["L", "R"]], 13: [["B", "R"]], 14: [["L", "B"]] };
    for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) {
      const c = (v(x, y) >= 0.5 ? 8 : 0) | (v(x + 1, y) >= 0.5 ? 4 : 0) | (v(x + 1, y + 1) >= 0.5 ? 2 : 0) | (v(x, y + 1) >= 0.5 ? 1 : 0);
      if (c === 0 || c === 15) continue;
      const E = { T: [key(x, y, 1), at(x, y, 1)], B: [key(x, y + 1, 1), at(x, y + 1, 1)], L: [key(x, y, 0), at(x, y, 0)], R: [key(x + 1, y, 0), at(x + 1, y, 0)] };
      for (const [p, q] of CASES[c]) link(E[p], E[q]);
    }
    const seen = new Set(), loops = [];
    for (const k0 of nb.keys()) {
      if (seen.has(k0)) continue;
      const loop = []; let prev = null, k = k0;
      while (k && !seen.has(k)) { seen.add(k); loop.push(pos.get(k)); const n = nb.get(k); const nx = n[0] !== prev ? n[0] : n[1]; prev = k; k = nx; }
      if (loop.length > 12) loops.push(simplify(soften(loop.map(([x, y]) => [(x - 1) / PX + X0, (y - 1) / PX + Y0])), 0.0004));
    }
    return loops;
  }
  // even out the small wiggles a photo trace leaves: resample every 3 thousandths of the frame width, then a short moving average
  function soften(L, step = 0.003, win = 3) {
    const out = []; let carry = 0;
    for (let i = 0; i < L.length; i++) {
      const a = L[i], b = L[(i + 1) % L.length], d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      let t = carry; while (t < d) { out.push([a[0] + ((b[0] - a[0]) * t) / d, a[1] + ((b[1] - a[1]) * t) / d]); t += step; }
      carry = t - d;
    }
    const n = out.length; if (n < 8) return L;
    return out.map((_, i) => { let x = 0, y = 0; for (let k = -win; k <= win; k++) { const q = out[(i + k + n) % n]; x += q[0]; y += q[1]; } return [x / (2 * win + 1), y / (2 * win + 1)]; });
  }
  function simplify(L, eps) {          // Ramer–Douglas–Peucker on a closed loop
    const rdp = (pts) => {
      if (pts.length < 3) return pts;
      const [ax, ay] = pts[0], [bx, by] = pts[pts.length - 1], len = Math.hypot(bx - ax, by - ay) || 1e-9;
      let dm = 0, im = 0;
      for (let i = 1; i < pts.length - 1; i++) { const d = Math.abs((bx - ax) * (ay - pts[i][1]) - (ax - pts[i][0]) * (by - ay)) / len; if (d > dm) { dm = d; im = i; } }
      return dm > eps ? [...rdp(pts.slice(0, im + 1)).slice(0, -1), ...rdp(pts.slice(im))] : [pts[0], pts[pts.length - 1]];
    };
    const h = L.length >> 1;
    return [...rdp(L.slice(0, h + 1)).slice(0, -1), ...rdp([...L.slice(h), L[0]]).slice(0, -1)];
  }
  const area = (L) => { let s = 0; for (let i = 0; i < L.length; i++) { const p = L[i], q = L[(i + 1) % L.length]; s += p[0] * q[1] - q[0] * p[1]; } return s / 2; };
  const inside = (p, L) => { let c = false; for (let i = 0, j = L.length - 1; i < L.length; j = i++) { const [xi, yi] = L[i], [xj, yj] = L[j]; if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c; } return c; };
  function shapes(loops) {              // nesting depth decides solid or hole
    const info = loops.map((L) => ({ L, A: Math.abs(area(L)) }));
    for (const o of info) { o.parents = info.filter((p) => p !== o && p.A > o.A && inside(o.L[0], p.L)); o.depth = o.parents.length; }
    const v2 = (L) => L.map(([x, y]) => new T.Vector2(x, -y));
    return info.filter((o) => o.depth % 2 === 0).map((o) => {
      const s = new T.Shape(v2(o.L));
      for (const h of info) if (h.depth === o.depth + 1 && h.parents.includes(o)) s.holes.push(new T.Path(v2(h.L)));
      return s;
    });
  }
  // split every edge longer than L (each edge decided once, so neighbouring triangles stay joined) so the curve bends smoothly
  function refine(geo, L = 0.03) {
    if (geo.index) geo = geo.toNonIndexed();
    let P = Array.from(geo.attributes.position.array), U = geo.attributes.uv ? Array.from(geo.attributes.uv.array) : null;
    // corners 0 = A, 1 = B, 2 = C; midpoints 3 = AB, 4 = BC, 5 = CA
    const PAT = { none: [0, 1, 2], all: [0, 3, 5, 3, 1, 4, 5, 4, 2, 3, 4, 5], ab: [0, 3, 2, 3, 1, 2], bc: [0, 1, 4, 0, 4, 2], ca: [0, 1, 5, 5, 1, 2],
      abbc: [0, 3, 2, 3, 1, 4, 3, 4, 2], bcca: [0, 1, 5, 1, 4, 5, 5, 4, 2], abca: [0, 3, 5, 3, 1, 2, 3, 2, 5] };
    const L2 = L * L;
    for (let pass = 0; pass < 8; pass++) {
      const n = P.length / 3, NP = [], NU = []; let any = false;
      const d2 = (i, j) => { const x = P[i * 3] - P[j * 3], y = P[i * 3 + 1] - P[j * 3 + 1], z = P[i * 3 + 2] - P[j * 3 + 2]; return x * x + y * y + z * z; };
      const put = (i, j) => {          // a corner (j < 0) or the midpoint of edge i–j
        if (j < 0) { NP.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); if (U) NU.push(U[i * 2], U[i * 2 + 1]); }
        else { NP.push((P[i * 3] + P[j * 3]) / 2, (P[i * 3 + 1] + P[j * 3 + 1]) / 2, (P[i * 3 + 2] + P[j * 3 + 2]) / 2); if (U) NU.push((U[i * 2] + U[j * 2]) / 2, (U[i * 2 + 1] + U[j * 2 + 1]) / 2); }
      };
      for (let t = 0; t < n; t += 3) {
        const a = t, b = t + 1, c = t + 2;
        const sAB = d2(a, b) > L2, sBC = d2(b, c) > L2, sCA = d2(c, a) > L2;
        const pat = sAB && sBC && sCA ? PAT.all : sAB && sBC ? PAT.abbc : sBC && sCA ? PAT.bcca : sAB && sCA ? PAT.abca
          : sAB ? PAT.ab : sBC ? PAT.bc : sCA ? PAT.ca : PAT.none;
        if (pat !== PAT.none) any = true;
        for (const k of pat) {
          if (k === 0) put(a, -1); else if (k === 1) put(b, -1); else if (k === 2) put(c, -1);
          else if (k === 3) put(a, b); else if (k === 4) put(b, c); else put(c, a);
        }
      }
      P = NP; if (U) U = NU;
      if (!any) break;
    }
    const out = new T.BufferGeometry();
    out.setAttribute("position", new T.Float32BufferAttribute(P, 3));
    if (U) out.setAttribute("uv", new T.Float32BufferAttribute(U, 2));
    return out;
  }
  // curve a flat solid round a vertical axis. Points move only backwards (along the view axis), the way a moulded frame's walls
  // run parallel to the mould's opening: the front view keeps the traced outline exactly, lens openings included.
  // zFront is the solid's front face.
  function bend(geo, R, zFront, toric = 0.35, crease = 0.64) {
    geo = refine(geo);
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i), cx = Math.min(Math.abs(x), R * 0.995);
      p.setXYZ(i, x, y, Math.sqrt(R * R - cx * cx) - R + (z - zFront) - toric * y * y);
    }
    p.needsUpdate = true;
    smoothNormals(geo, crease);
    return geo;
  }
  // normals averaged over the faces that meet at a point, but only across gentle angles (crease 50°), so the bevels shade
  // smoothly without smearing the front face into the edges
  function smoothNormals(geo, crease = 0.64) {
    if (geo.index) { const g2 = geo.toNonIndexed(); geo.setAttribute("position", g2.attributes.position); geo.setIndex(null); }
    const p = geo.attributes.position, n = p.count, faces = new Map(), keys = new Array(n), fn = [];
    const a = new T.Vector3(), b = new T.Vector3(), c = new T.Vector3(), cb = new T.Vector3(), ab = new T.Vector3();
    // one number per position (each axis quantised to 1/40000 of the frame width, three 17-bit fields)
    for (let i = 0; i < n; i++) keys[i] = ((Math.round(p.getX(i) * 4e4) + 65536) * 131072 + (Math.round(p.getY(i) * 4e4) + 65536)) * 131072 + (Math.round(p.getZ(i) * 4e4) + 65536);
    for (let t = 0; t < n; t += 3) {
      a.fromBufferAttribute(p, t); b.fromBufferAttribute(p, t + 1); c.fromBufferAttribute(p, t + 2);
      cb.subVectors(c, b).cross(ab.subVectors(a, b));
      const w = cb.length() || 1e-12, f = [cb.x / w, cb.y / w, cb.z / w, w]; fn.push(f);
      for (let k = 0; k < 3; k++) (faces.get(keys[t + k]) || faces.set(keys[t + k], []).get(keys[t + k])).push(f);
    }
    const nrm = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const own = fn[(i / 3) | 0]; let x = 0, y = 0, z = 0;
      for (const f of faces.get(keys[i])) if (f[0] * own[0] + f[1] * own[1] + f[2] * own[2] > crease) { x += f[0] * f[3]; y += f[1] * f[3]; z += f[2] * f[3]; }
      const l = Math.hypot(x, y, z) || 1; nrm[i * 3] = x / l; nrm[i * 3 + 1] = y / l; nrm[i * 3 + 2] = z / l;
    }
    geo.setAttribute("normal", new T.BufferAttribute(nrm, 3));
  }
  function lensOutlinePath(m, grow) {   // both lenses, at their places, grown by the groove depth
    const lp = lensPath(m), p = new Path2D();
    for (const sd of [1, -1]) p.addPath(lp, new DOMMatrix([sd, 0, 0, 1, sd * m.lensCx, 0]));
    return (g) => { g.fill(p); if (grow) { g.lineWidth = grow * 2; g.lineJoin = "round"; g.stroke(p); } };
  }

  // vents: small see-through slots cut through lens and frame, mirrored to both sides
  function notchPath(m) {
    const p = new Path2D();
    for (const tri of m.geo.notches || []) for (const sd of [1, -1]) { tri.forEach(([x, y], i) => (i ? p.lineTo(sd * x, y) : p.moveTo(sd * x, y))); p.closePath(); }
    return p;
  }
  function modelGeometry(m) {
    if (geoCache.has(m.id)) return geoCache.get(m.id);
    const metal = !!m.metal, R = WRAP[m.id] || 0.65;
    const depth = metal ? 0.017 : Math.min(0.036, Math.max(0.026, (m.thick || 0.03) * 0.9)), bev = metal ? 0.004 : 0.0075;
    // frame front: silhouette minus the lens openings
    const fm = mask((g) => {
      g.fillStyle = "#000"; g.fill(frameSilhouette(m));
      g.globalCompositeOperation = "destination-out"; lensOutlinePath(m, 0)(g); g.fill(notchPath(m));
    });
    const frame = new T.ExtrudeGeometry(shapes(contours(fm)), { depth, bevelEnabled: true, bevelThickness: bev, bevelSize: bev * 0.85,
      bevelOffset: -bev * 0.85, bevelSegments: 4, curveSegments: 1 });
    const frameG = bend(frame, R, depth + bev);
    // lenses: grown into the groove, a little behind the front face
    const groove = metal ? 0.004 : 0.007, lt = 0.006;
    const lm = mask((g) => { g.fillStyle = "#000"; g.strokeStyle = "#000"; lensOutlinePath(m, groove)(g); g.globalCompositeOperation = "destination-out"; g.fill(notchPath(m)); });
    const lens = new T.ExtrudeGeometry(shapes(contours(lm)), { depth: lt, bevelEnabled: true, bevelThickness: 0.0015, bevelSize: 0.0015,
      bevelOffset: -0.0015, bevelSegments: 2, curveSegments: 1 });
    const lensG = bend(lens, R, lt + 0.0015 + depth * 0.45, 0.35, 0.94);
    // where the temples leave the frame: the traced hinge, on the curved front, at the back face
    const [hx, hy] = m.geo.hinge;
    const hw = m.templeW || (metal ? 0.03 : 0.044);
    const hinge = new T.Vector3(hx - 0.004, -hy - hw * 0.3, Math.sqrt(R * R - Math.min(hx, R * 0.995) ** 2) - R - depth * 0.6 - hy * hy * 0.35);
    // sculpted details in frame material: a raised lip round each lens, and bolts (XX)
    const extras = [];
    const surf = (x, y) => Math.sqrt(R * R - Math.min(Math.abs(x), R * 0.995) ** 2) - R - 0.35 * y * y;   // the frame's front face
    if (m.geo.rim) {
      const rm = mask((g) => {
        g.fillStyle = "#000"; g.strokeStyle = "#000"; lensOutlinePath(m, m.geo.rim)(g);
        g.globalCompositeOperation = "destination-out"; lensOutlinePath(m, 0)(g);
        g.globalCompositeOperation = "destination-in"; g.fill(frameSilhouette(m));
      });
      const rd = 0.003, rb = 0.0025;
      const rimG = new T.ExtrudeGeometry(shapes(contours(rm)), { depth: rd, bevelEnabled: true, bevelThickness: rb, bevelSize: rb,
        bevelOffset: -rb, bevelSegments: 3, curveSegments: 1 });
      extras.push(bend(rimG, R, rd + rb - 0.0035));          // stands 3.5 thousandths proud of the front
    }
    for (const [bx, by, br] of m.geo.bolts || []) for (const sd of [1, -1]) {
      const bolt = new T.SphereGeometry(br, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2);
      bolt.rotateX(Math.PI / 2); bolt.scale(1, 1, 0.55); bolt.translate(sd * bx, -by, surf(bx, by) + 0.002);
      extras.push(bolt);
    }
    const out = { frame: frameG, lens: lensG, temple: templeGeometry(m, metal), hinge, metal, depth, extras };
    geoCache.set(m.id, out);
    return out;
  }

  // a temple seen from the side: a tapered bar that curls down at the ear, given its thickness across
  function templeGeometry(m, metal) {
    const L = 0.8, h0 = m.templeW || (metal ? 0.03 : 0.044), h1 = Math.max(0.018, h0 * 0.55), th = metal ? 0.011 : 0.016;
    const s = new T.Shape();
    s.moveTo(0, h0 / 2);
    s.bezierCurveTo(L * 0.35, h0 / 2, L * 0.62, h1 / 2 + 0.006, L * 0.8, h1 / 2);
    s.bezierCurveTo(L * 0.9, h1 / 2 - 0.002, L * 0.98, -0.02, L * 0.99, -0.1);
    s.quadraticCurveTo(L * 0.99, -0.125, L * 0.97, -0.12);
    s.bezierCurveTo(L * 0.96, -0.06, L * 0.9, -h1 / 2 - 0.004, L * 0.8, -h1 / 2);
    s.bezierCurveTo(L * 0.62, -h1 / 2 + 0.004, L * 0.35, -h0 / 2, 0, -h0 / 2);
    s.closePath();
    const b = metal ? 0.0025 : 0.004;
    const g = new T.ExtrudeGeometry(s, { depth: th, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelOffset: -b, bevelSegments: 3, curveSegments: 24 });
    const p = g.attributes.position;        // profile (u back, v up), thickness w → x = w, y = v, z = -u
    for (let i = 0; i < p.count; i++) { const u = p.getX(i), v = p.getY(i), w = p.getZ(i); p.setXYZ(i, w - th / 2, v, -u); }
    smoothNormals(g);
    return g;
  }

  /* ---------- materials ---------- */
  function colour(str) {
    const m = /rgba?\(([^)]+)\)/.exec(str || "");
    if (m) { const [r, g, b, a = 1] = m[1].split(",").map(Number); return { c: new T.Color().setRGB(r / 255, g / 255, b / 255, T.SRGBColorSpace), a }; }
    return { c: new T.Color(str || "#111"), a: 1 };
  }
  function frameMaterial(frame) {
    if (frame.kind === "metal") {
      const { c } = colour(frame.stops[1]);
      return new T.MeshPhysicalMaterial({ color: c, metalness: 1, roughness: 0.27, anisotropy: 0.6, anisotropyRotation: 0, envMapIntensity: 1.35 });
    }
    if (frame.kind === "paint") return new T.MeshPhysicalMaterial({ color: colour(frame.stops[1]).c, metalness: 0.75, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.08 });
    if (frame.kind === "tortoise") {
      const tex = new T.CanvasTexture(getTortoiseTile(frame.palette));
      tex.wrapS = tex.wrapT = T.RepeatWrapping; tex.repeat.set(5, 5); tex.colorSpace = T.SRGBColorSpace;
      return new T.MeshPhysicalMaterial({ map: tex, roughness: 0.2, clearcoat: 1, clearcoatRoughness: 0.05 });
    }
    const { c, a } = colour(frame.color), polished = (frame.sheen || 0) > 0.2;
    const mat = new T.MeshPhysicalMaterial({ color: c, roughness: polished ? 0.24 : 0.6, clearcoat: polished ? 1 : 0.15, clearcoatRoughness: polished ? 0.05 : 0.5 });
    if (a < 1) Object.assign(mat, { transparent: true, opacity: Math.max(0.55, a), roughness: 0.12, clearcoat: 1 });
    return mat;
  }
  function lensMaterial(lens) {
    const tint = new T.Color().setRGB(...lens.tint.map((v) => v / 255), T.SRGBColorSpace);
    const opacity = Math.min(0.93, Math.max(0.42, 1.0 - (lens.vlt / 100) * 1.1));
    if (lens.mirror) {
      const mc = new T.Color().setRGB(...lens.mirror.map((v) => v / 255), T.SRGBColorSpace);
      // a mirror coating keeps its colour at every angle, so give it a floor of its own colour where the studio reflection is dim
      return new T.MeshPhysicalMaterial({ color: mc, emissive: mc.clone().multiplyScalar(0.22), metalness: 0.85, roughness: 0.16, transparent: true, opacity: Math.max(opacity, 0.84),
        clearcoat: 1, clearcoatRoughness: 0.12, envMapIntensity: 1.25, depthWrite: false });
    }
    return new T.MeshPhysicalMaterial({ color: tint, metalness: 0.2, roughness: 0.14, transparent: true, opacity, clearcoat: 1,
      clearcoatRoughness: 0.1, envMapIntensity: 0.95, depthWrite: false });
  }

  function assemble(m, frame, lens) {
    const G = modelGeometry(m), fm = frameMaterial(frame), lm = lensMaterial(lens);
    const grp = new T.Group(); grp.userData.arms = {};
    grp.add(new T.Mesh(G.frame, fm));
    for (const x of G.extras) grp.add(new T.Mesh(x, fm));
    const lensMesh = new T.Mesh(G.lens, lm); lensMesh.renderOrder = 2; grp.add(lensMesh);
    for (const sd of [1, -1]) {
      const arm = new T.Group();
      const mesh = new T.Mesh(G.temple, fm); mesh.position.x = sd * -0.006; arm.add(mesh);
      if (m.audio === "buds") {           // an earbud on a short stem, hanging in front of the ear
        const dark = new T.MeshPhysicalMaterial({ color: 0x16181b, roughness: 0.35, clearcoat: 0.6 });
        const stem = new T.Mesh(new T.CylinderGeometry(0.004, 0.004, 0.07, 12), dark); stem.position.set(sd * -0.012, -0.045, -0.7); arm.add(stem);
        const bud = new T.Mesh(new T.CylinderGeometry(0.026, 0.026, 0.016, 32), dark); bud.rotation.z = Math.PI / 2; bud.position.set(sd * -0.02, -0.085, -0.7); arm.add(bud);
        const ring = new T.Mesh(new T.TorusGeometry(0.02, 0.0025, 8, 32), new T.MeshPhysicalMaterial({ color: 0xc8ced6, metalness: 1, roughness: 0.3 }));
        ring.rotation.y = Math.PI / 2; ring.position.set(sd * -0.029, -0.085, -0.7); arm.add(ring);
      }
      if (m.audio === "bt") {             // the Bluetooth module on the arm, with its blue light
        const mod = new T.Mesh(new T.CapsuleGeometry(0.022, 0.13, 6, 16), fm); mod.rotation.x = Math.PI / 2; mod.position.set(sd * 0.008, 0, -0.42); arm.add(mod);
        const led = new T.Mesh(new T.SphereGeometry(0.006, 12, 8), new T.MeshBasicMaterial({ color: 0x3aa0ff })); led.position.set(sd * 0.03, 0.004, -0.36); arm.add(led);
      }
      arm.position.set(sd * G.hinge.x, G.hinge.y, G.hinge.z);
      arm.rotation.y = sd * -0.035;       // temples splay out a little towards the ears
      grp.add(arm); grp.userData.arms[sd] = { arm, temple: mesh, th: m.metal ? 0.011 : 0.016 };
    }
    return grp;
  }

  /* ---------- studio ---------- */
  function studio(pm) {
    const s = new T.Scene();
    const room = new T.Mesh(new T.BoxGeometry(1, 1, 1), new T.MeshBasicMaterial({ color: 0x4c5058, side: T.BackSide }));
    room.scale.set(30, 16, 30); s.add(room);
    const panel = (w, h, p, k) => {
      const m = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ color: new T.Color(k, k, k), side: T.DoubleSide }));
      m.position.set(...p); m.lookAt(0, 0, 0); s.add(m);
    };
    panel(12, 3.5, [0, 7, 2.5], 6);       // overhead soft box: the long highlight along the top of the frame
    panel(2.4, 9, [-8, 1.5, 4], 4);       // tall strip, left
    panel(2.4, 9, [8, 0.5, 2.5], 2.2);    // dimmer strip, right
    panel(14, 2.2, [0, -4.5, 6], 0.7);    // low fill from a white card
    panel(6, 6, [0, 2, -9], 0.5);         // faint back light, for the far side of the temples
    panel(10, 5, [0, 1.5, 9], 0.7);       // broad soft fill from behind the camera, so metal fronts read as metal
    const floor = new T.Mesh(new T.PlaneGeometry(40, 40), new T.MeshBasicMaterial({ color: new T.Color(1.3, 1.3, 1.32) }));
    floor.rotation.x = -Math.PI / 2; floor.position.y = -5; s.add(floor);   // the bright sweep a product sits on
    return pm.fromScene(s, 0.035).texture;
  }

  G3D.init = async () => {
    try {
      T = await import(`https://cdn.jsdelivr.net/npm/three@${VER}/build/three.module.min.js`);
      renderer = new T.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true, premultipliedAlpha: true });
    } catch (e) { G3D.failed = true; return false; }
    renderer.setPixelRatio(1);
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = T.SRGBColorSpace;
    renderer.toneMapping = T.NeutralToneMapping;
    renderer.toneMappingExposure = 1.0;
    scene = new T.Scene();
    const pm = new T.PMREMGenerator(renderer);
    scene.environment = studio(pm);
    const key = new T.DirectionalLight(0xffffff, 1.6); key.position.set(-2.5, 3.5, 4); scene.add(key);
    const rim = new T.DirectionalLight(0xffffff, 0.5); rim.position.set(3, 1, -2); scene.add(rim);
    camera = new T.OrthographicCamera(-1.15, 1.15, 0.65, -0.65, -10, 10); camera.position.set(0, 0, 5);
    root = new T.Group(); root.rotation.order = "YXZ"; scene.add(root);
    // the head, invisible: it only hides what passes behind it (the far temple)
    occluder = new T.Mesh(new T.SphereGeometry(1, 40, 28), new T.MeshBasicMaterial({ colorWrite: false }));
    occluder.scale.set(0.43, 0.62, 0.62); occluder.position.set(0, -0.08, -0.72); occluder.renderOrder = -1; root.add(occluder);
    // the display head's nose, invisible: below the bridge it stands in front of the lenses. Fitted to the head image's nose
    // at its turn: each level is y, the ridge (x, z) and the far-side contour (x, z), where the nose meets the cheek.
    const L = [[0.06, 0.03, -0.08, 0.1, -0.1], [-0.03, 0.02, -0.03, 0.11, -0.03], [-0.07, 0, 0.054, 0.13, -0.01], [-0.16, 0, 0.098, 0.172, -0.01],
      [-0.22, 0, 0.14, 0.183, -0.01], [-0.3, 0, 0.146, 0.165, -0.01], [-0.33, 0, 0.11, 0.14, -0.02]];
    const P = [], I = [], K = 4;                       // per level: near base, ridge, far contour, far back
    for (const [y, rx, rz, cx, cz] of L) P.push(-0.08, y, -0.09, rx, y, rz, cx, y, cz, cx + 0.02, y, -0.12);
    for (let i = 0; i < L.length - 1; i++) for (let j = 0; j < K; j++) {
      const a = i * K + j, b = i * K + ((j + 1) % K), c = a + K, d = b + K; I.push(a, c, b, b, c, d);
    }
    const n = (L.length - 1) * K; I.push(0, 1, 2, 0, 2, 3, n, n + 2, n + 1, n, n + 3, n + 2);
    const ng = new T.BufferGeometry(); ng.setAttribute("position", new T.Float32BufferAttribute(P, 3)); ng.setIndex(I);
    noseOcc = new T.Mesh(ng, new T.MeshBasicMaterial({ colorWrite: false, side: T.DoubleSide })); noseOcc.renderOrder = -1; root.add(noseOcc);
    G3D.ready = true;
    return true;
  };

  /* On a head (not floating): the far temple runs behind the head, so it is hidden once the head turns; and when the ear
     position is known exactly (t.earExact, t.el), the near temple is swung so that it runs into the ear, the point
     a little over halfway along it landing on t.el. */
  const EAR_AT = 0.5;   // how far along the temple the ear sits (temples are 0.8 long)
  function placeArms(grp, t) {
    const A = grp.userData.arms, ys = t.ys || 0;
    for (const sd of [1, -1]) { A[sd].arm.rotation.set(0, sd * -0.035, 0); A[sd].arm.visible = true; }
    if (t.floating) return;
    const near = ys > 0 ? -1 : 1;
    if (Math.abs(ys) > 0.12) A[-near].arm.visible = false;
    if (!(t.earExact && t.el)) return;
    // the ear in camera units, relative to the glasses' centre (screen y down, camera y up)
    const c = Math.cos(-(t.roll || 0)), s = Math.sin(-(t.roll || 0)), dx = t.el[0] - t.cx, dy = t.el[1] - t.cy;
    const ex = (dx * c - dy * s) / t.w, ey = -(dx * s + dy * c) / t.w;
    const { arm, temple, th } = A[near], p = new T.Vector3();
    const at = (rx, ry) => { arm.rotation.set(rx, ry, 0); root.updateMatrixWorld(true); temple.localToWorld(p.set(th / 2, 0, -EAR_AT)); return [p.x - ex, p.y - ey]; };
    let rx = 0, ry = near * -0.035;
    for (let i = 0; i < 12; i++) {           // Newton steps on the two arm angles
      const f = at(rx, ry), h = 1e-4, fx = at(rx + h, ry), fy = at(rx, ry + h);
      const a = (fx[0] - f[0]) / h, b = (fy[0] - f[0]) / h, cc = (fx[1] - f[1]) / h, d = (fy[1] - f[1]) / h, det = a * d - b * cc;
      if (Math.abs(det) < 1e-9 || Math.hypot(f[0], f[1]) < 1e-5) break;
      rx = Math.max(-0.6, Math.min(0.6, rx - (d * f[0] - b * f[1]) / det));
      ry = Math.max(-0.9, Math.min(0.9, ry - (-cc * f[0] + a * f[1]) / det));
    }
    arm.rotation.set(rx, ry, 0);
  }

  /* t = { cx, cy, w, roll, ys, pitch, floating } in canvas pixels: w = frame width, ys = sine of the head turn. */
  G3D.draw = (ctx, m, frame, lens, t) => {
    if (!G3D.ready || !m.geo) return false;
    const k = `${m.id}|${frame.name}|${lens.name}`;
    let grp = groups.get(k);
    if (!grp) {
      grp = assemble(m, frame, lens); groups.set(k, grp);
      if (groups.size > 12) { const [old, g] = groups.entries().next().value; groups.delete(old); root.remove(g); }
    }
    for (const g of groups.values()) g.visible = g === grp;
    if (!grp.parent) root.add(grp);
    occluder.visible = !t.floating; noseOcc.visible = !!t.nose;
    root.rotation.set(t.pitch || 0, Math.asin(Math.max(-0.95, Math.min(0.95, t.ys || 0))), 0);
    placeArms(grp, t);
    const W = Math.max(64, Math.min(2400, Math.ceil((t.w * 2.3) / 16) * 16)), H = Math.round((W * 1.3) / 2.3);
    const cv = renderer.domElement;
    if (cv.width !== W || cv.height !== H) renderer.setSize(W, H, false);
    renderer.render(scene, camera);
    ctx.save();
    ctx.translate(t.cx, t.cy); ctx.rotate(t.roll || 0);
    ctx.drawImage(cv, -1.15 * t.w, -0.65 * t.w, 2.3 * t.w, 1.3 * t.w);
    ctx.restore();
    return true;
  };
})();
