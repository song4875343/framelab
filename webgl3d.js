/* ============================================================================
 * FrameLab 原生零依赖 WebGL 1.0 硬件 Z-Buffer 3D 渲染引擎 (webgl3d.js)
 * ----------------------------------------------------------------------------
 * 解决痛点：
 *   1. 彻底替代 Canvas 2D 画家算法（Painter's Algorithm），利用 GPU 24-bit
 *      深度缓冲实现像素级精确遮挡消隐，根除梁-柱/梁-墙/墙-板/斜撑/支座/
 *      节点交接处的穿插、闪烁、循环遮挡与浮挂错误。
 *   2. 按 _sceneVer 缓存 GPU VBO（不透明实体 / 半透明实体 / 不透明边线 /
 *      半透明边线 / 3D 支座与节点图标），旋转/平移/缩放仅更新 uniform 矩阵，
 *      零 JS 排序、零顶点重建、零每帧数组分配。
 *   3. 零外部依赖、零构建、完全离线可用；在无 WebGL 环境（如 Node.js 测试）
 *      自动返回 null，由 render3d.js 无缝回退到 Canvas 2D 管线。
 * ============================================================================ */
(function (global) {
  "use strict";

  var SOLID_VS = [
    "attribute vec3 aPos;",
    "attribute vec3 aNorm;",
    "attribute vec4 aColor;",
    "attribute float aLit;",
    "uniform mat4 uMVP;",
    "uniform vec3 uLightDir;",
    "varying vec4 vColor;",
    "void main() {",
    "  gl_Position = uMVP * vec4(aPos, 1.0);",
    "  float lf = 1.0;",
    "  if (aLit > 0.5) {",
    "    vec3 n = aNorm;",
    "    float nl = length(n);",
    "    if (nl > 1e-6) { n = n / nl; }",
    "    float ndl = abs(dot(n, uLightDir));",
    "    if (aLit > 1.5) {",
    "      ndl = max(dot(n, uLightDir), 0.0);",
    "    }",
    "    lf = 0.60 + 0.48 * ndl;",
    "  }",
    "  vColor = vec4(clamp(aColor.rgb * lf, 0.0, 1.0), aColor.a);",
    "}"
  ].join("\n");

  var SOLID_FS = [
    "precision mediump float;",
    "varying vec4 vColor;",
    "void main() {",
    "  if (vColor.a < 0.005) discard;",
    "  gl_FragColor = vColor;",
    "}"
  ].join("\n");

  var LINE_VS = [
    "attribute vec3 aPos;",
    "attribute vec4 aColor;",
    "uniform mat4 uMVP;",
    "uniform float uDepthBias;",
    "varying vec4 vColor;",
    "void main() {",
    "  vec4 p = uMVP * vec4(aPos, 1.0);",
    "  p.z += uDepthBias;",
    "  gl_Position = p;",
    "  vColor = aColor;",
    "}"
  ].join("\n");

  var LINE_FS = [
    "precision mediump float;",
    "varying vec4 vColor;",
    "void main() {",
    "  if (vColor.a < 0.005) discard;",
    "  gl_FragColor = vColor;",
    "}"
  ].join("\n");

  var _ctxByCv = Object.create(null);
  var _disabled = false;

  function compileShader(gl, type, src) {
    var sh = gl.createShader(type);
    if (!sh) { return null; }
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      try { console.warn("[FrameWebGL3D] shader compile error:", gl.getShaderInfoLog(sh)); } catch (e) {}
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function createProgram(gl, vsSrc, fsSrc) {
    var vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    var fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) {
      if (vs) { gl.deleteShader(vs); }
      if (fs) { gl.deleteShader(fs); }
      return null;
    }
    var prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      try { console.warn("[FrameWebGL3D] program link error:", gl.getProgramInfoLog(prog)); } catch (e) {}
      gl.deleteProgram(prog);
      return null;
    }
    return prog;
  }

  function isSupported() {
    if (_disabled) { return false; }
    if (typeof document === "undefined" || typeof window === "undefined") { return false; }
    if (typeof Float32Array === "undefined") { return false; }
    return true;
  }

  function ensureUnderlayCanvas(cvId) {
    if (!isSupported()) { return null; }
    var hostCv = document.getElementById(cvId);
    if (!hostCv || !hostCv.parentNode) { return null; }
    var parent = hostCv.parentNode;
    var existing = parent.querySelector('canvas[data-gl-for="' + cvId + '"]');
    if (existing) { return existing; }
    var glCv = document.createElement("canvas");
    glCv.setAttribute("data-gl-for", cvId);
    glCv.className = "gl-underlay";
    glCv.style.position = "absolute";
    glCv.style.inset = "0";
    glCv.style.width = "100%";
    glCv.style.height = "100%";
    glCv.style.display = "none";
    glCv.style.pointerEvents = "none";
    glCv.style.zIndex = "0";
    hostCv.style.zIndex = "1";
    hostCv.style.background = "transparent";
    parent.insertBefore(glCv, hostCv);
    return glCv;
  }

  function initState(cvId) {
    if (!isSupported()) { return null; }
    var prev = _ctxByCv[cvId];
    if (prev && !prev.lost && prev.gl) { return prev; }
    var glCv = ensureUnderlayCanvas(cvId);
    if (!glCv || typeof glCv.getContext !== "function") { return null; }
    var gl = null;
    var attrs = { alpha: false, antialias: true, depth: true, stencil: false, preserveDrawingBuffer: true };
    try {
      gl = glCv.getContext("webgl", attrs) || glCv.getContext("experimental-webgl", attrs);
    } catch (e) { gl = null; }
    if (!gl) {
      return null;
    }
    var solidProg = createProgram(gl, SOLID_VS, SOLID_FS);
    var lineProg = createProgram(gl, LINE_VS, LINE_FS);
    if (!solidProg || !lineProg) {
      return null;
    }
    var st = {
      cvId: cvId,
      canvas: glCv,
      gl: gl,
      lost: false,
      solid: {
        prog: solidProg,
        aPos: gl.getAttribLocation(solidProg, "aPos"),
        aNorm: gl.getAttribLocation(solidProg, "aNorm"),
        aColor: gl.getAttribLocation(solidProg, "aColor"),
        aLit: gl.getAttribLocation(solidProg, "aLit"),
        uMVP: gl.getUniformLocation(solidProg, "uMVP"),
        uLightDir: gl.getUniformLocation(solidProg, "uLightDir")
      },
      line: {
        prog: lineProg,
        aPos: gl.getAttribLocation(lineProg, "aPos"),
        aColor: gl.getAttribLocation(lineProg, "aColor"),
        uMVP: gl.getUniformLocation(lineProg, "uMVP"),
        uDepthBias: gl.getUniformLocation(lineProg, "uDepthBias")
      },
      // GPU 缓冲（按 sceneKey 缓存）
      sceneKey: null,
      opaqueTriBuf: gl.createBuffer(),
      opaqueTriVerts: 0,
      transTriBuf: gl.createBuffer(),
      transTriVerts: 0,
      opaqueLineBuf: gl.createBuffer(),
      opaqueLineVerts: 0,
      transLineBuf: gl.createBuffer(),
      transLineVerts: 0,
      bounds: { minX: -10, maxX: 10, minY: -10, maxY: 10, minZ: -10, maxZ: 10 },
      mvp: new Float32Array(16)
    };
    glCv.addEventListener("webglcontextlost", function (ev) {
      ev.preventDefault();
      st.lost = true;
      st.sceneKey = null;
    }, false);
    glCv.addEventListener("webglcontextrestored", function () {
      st.lost = false;
      st.sceneKey = null;
      delete _ctxByCv[cvId];
    }, false);
    _ctxByCv[cvId] = st;
    return st;
  }

  function hide(cvId) {
    var st = _ctxByCv[cvId];
    if (st && st.canvas) {
      st.canvas.style.display = "none";
    }
  }

  function hideAll() {
    var keys = Object.keys(_ctxByCv);
    for (var i = 0; i < keys.length; i++) {
      hide(keys[i]);
    }
  }

  // 解析 CSS 颜色 -> [r, g, b, a]（范围 0..1）
  var _rgbaCache = Object.create(null);
  function parseColor01(col, alphaMul) {
    var s = String(col || "#8899aa");
    var base = _rgbaCache[s];
    if (!base) {
      base = [0.55, 0.62, 0.72, 1.0];
      if (s.charCodeAt(0) === 35) {
        var h = s.slice(1);
        if (h.length === 3) { h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2]; }
        if (h.length === 6) {
          var v = parseInt(h, 16);
          if (isFinite(v)) {
            base = [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255, 1.0];
          }
        } else if (h.length === 8) {
          var v8 = parseInt(h, 16);
          if (isFinite(v8)) {
            base = [((v8 >> 24) & 255) / 255, ((v8 >> 16) & 255) / 255, ((v8 >> 8) & 255) / 255, (v8 & 255) / 255];
          }
        }
      } else if (s.indexOf("rgb") === 0) {
        var m = /rgba?\(([^)]+)\)/.exec(s);
        if (m) {
          var p = m[1].split(",");
          var r = parseFloat(p[0]), g = parseFloat(p[1]), b = parseFloat(p[2]);
          var a = (p.length >= 4) ? parseFloat(p[3]) : 1;
          if (isFinite(r) && isFinite(g) && isFinite(b)) {
            base = [r / 255, g / 255, b / 255, isFinite(a) ? a : 1.0];
          }
        }
      }
      _rgbaCache[s] = base;
    }
    var am = (alphaMul != null && isFinite(alphaMul)) ? alphaMul : 1.0;
    return [base[0], base[1], base[2], Math.max(0, Math.min(1, base[3] * am))];
  }

  // 动态 Float32 顶点构建器（避免大量 JS 对象分配与 GC）
  // Solid vertex layout (11 floats): x, y, z, nx, ny, nz, r, g, b, a, lit
  // Line  vertex layout (7 floats):  x, y, z, r, g, b, a
  function FloatGrower(initialFloats) {
    this.data = new Float32Array(initialFloats || 4096);
    this.len = 0;
  }
  FloatGrower.prototype.ensure = function (extra) {
    var need = this.len + extra;
    if (need <= this.data.length) { return; }
    var cap = this.data.length;
    while (cap < need) { cap *= 2; }
    var next = new Float32Array(cap);
    next.set(this.data.subarray(0, this.len), 0);
    this.data = next;
  };
  FloatGrower.prototype.pushTri = function (p0, p1, p2, nx, ny, nz, c0, c1, c2, lit) {
    this.ensure(33);
    var d = this.data, o = this.len;
    d[o] = p0[0]; d[o + 1] = p0[1]; d[o + 2] = p0[2];
    d[o + 3] = nx; d[o + 4] = ny; d[o + 5] = nz;
    d[o + 6] = c0[0]; d[o + 7] = c0[1]; d[o + 8] = c0[2]; d[o + 9] = c0[3]; d[o + 10] = lit;
    o += 11;
    d[o] = p1[0]; d[o + 1] = p1[1]; d[o + 2] = p1[2];
    d[o + 3] = nx; d[o + 4] = ny; d[o + 5] = nz;
    d[o + 6] = c1[0]; d[o + 7] = c1[1]; d[o + 8] = c1[2]; d[o + 9] = c1[3]; d[o + 10] = lit;
    o += 11;
    d[o] = p2[0]; d[o + 1] = p2[1]; d[o + 2] = p2[2];
    d[o + 3] = nx; d[o + 4] = ny; d[o + 5] = nz;
    d[o + 6] = c2[0]; d[o + 7] = c2[1]; d[o + 8] = c2[2]; d[o + 9] = c2[3]; d[o + 10] = lit;
    this.len = o + 11;
  };
  FloatGrower.prototype.pushLine = function (p0, p1, c) {
    this.ensure(14);
    var d = this.data, o = this.len;
    d[o] = p0[0]; d[o + 1] = p0[1]; d[o + 2] = p0[2];
    d[o + 3] = c[0]; d[o + 4] = c[1]; d[o + 5] = c[2]; d[o + 6] = c[3];
    o += 7;
    d[o] = p1[0]; d[o + 1] = p1[1]; d[o + 2] = p1[2];
    d[o + 3] = c[0]; d[o + 4] = c[1]; d[o + 5] = c[2]; d[o + 6] = c[3];
    this.len = o + 7;
  };
  FloatGrower.prototype.pushLineGrad = function (p0, p1, c0, c1) {
    this.ensure(14);
    var d = this.data, o = this.len;
    d[o] = p0[0]; d[o + 1] = p0[1]; d[o + 2] = p0[2];
    d[o + 3] = c0[0]; d[o + 4] = c0[1]; d[o + 5] = c0[2]; d[o + 6] = c0[3];
    o += 7;
    d[o] = p1[0]; d[o + 1] = p1[1]; d[o + 2] = p1[2];
    d[o + 3] = c1[0]; d[o + 4] = c1[1]; d[o + 5] = c1[2]; d[o + 6] = c1[3];
    this.len = o + 7;
  };

  function distSqPt(a, b) {
    var dx = a[0] - b[0], dy = a[1] - b[1], dz = a[2] - b[2];
    return dx * dx + dy * dy + dz * dz;
  }

  function vertexColorFromGrad(pt, colA, colB, grad) {
    if (!grad || !colB) { return colA; }
    var pA = grad.pA, pB = grad.pB;
    var abx = pB[0] - pA[0], aby = pB[1] - pA[1], abz = pB[2] - pA[2];
    var len2 = abx * abx + aby * aby + abz * abz;
    if (len2 < 1e-12) { return colA; }
    var t = ((pt[0] - pA[0]) * abx + (pt[1] - pA[1]) * aby + (pt[2] - pA[2]) * abz) / len2;
    if (t < 0) { t = 0; } else if (t > 1) { t = 1; }
    return [
      colA[0] + (colB[0] - colA[0]) * t,
      colA[1] + (colB[1] - colA[1]) * t,
      colA[2] + (colB[2] - colA[2]) * t,
      colA[3] + (colB[3] - colA[3]) * t
    ];
  }

  // 生成低多边形 3D 球/八面体（用于节点圆点、铰接圆，参与真实 GPU 深度遮挡）
  function pushOcta(opTri, cx, cy, cz, r, col, lit) {
    var px = [cx + r, cy, cz], nx = [cx - r, cy, cz];
    var py = [cx, cy + r, cz], ny = [cx, cy - r, cz];
    var pz = [cx, cy, cz + r], nz = [cx, cy, cz - r];
    var tris = [
      [px, py, pz], [py, nx, pz], [nx, ny, pz], [ny, px, pz],
      [py, px, nz], [nx, py, nz], [ny, nx, nz], [px, ny, nz]
    ];
    for (var i = 0; i < 8; i++) {
      var a = tris[i][0], b = tris[i][1], c = tris[i][2];
      var ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      var vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      opTri.pushTri(a, b, c, uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx, col, col, col, lit);
    }
  }

  // 生成真实 3D 支座几何（固定端=底板方墩，铰支=四棱锥，滚动=棱锥+底线）
  function pushSupport3D(opTri, opLine, p3, bc, sizeWorld, colFill, colStroke, alpha, isHL) {
    var x = p3[0], y = p3[1], z = p3[2];
    var s = Math.max(sizeWorld, 0.08);
    var _ux = !!bc.ux, _uy = !!bc.uy, _uz = !!(bc.uz != null ? bc.uz : bc.uy);
    var _rx = !!bc.rx, _ry = !!(bc.ry != null ? bc.ry : bc.rz), _rz = !!bc.rz;
    var isFix = (_ux && _uy && _uz && _rx && _ry && _rz) || (_ux && _uz && _ry);
    var cF = parseColor01(isHL ? "#ff6b35" : colFill, alpha);
    var cS = parseColor01(isHL ? "#ffffff" : colStroke, alpha);
    var h = s * 0.95;
    if (isFix) {
      // 固定支座：扁平实心方墩
      var bx0 = x - s, bx1 = x + s, by0 = y - s, by1 = y + s, bz0 = z - h * 0.55, bz1 = z;
      var v = [
        [bx0, by0, bz0], [bx1, by0, bz0], [bx1, by1, bz0], [bx0, by1, bz0],
        [bx0, by0, bz1], [bx1, by0, bz1], [bx1, by1, bz1], [bx0, by1, bz1]
      ];
      var quads = [
        [4, 5, 6, 7, 0, 0, 1], [3, 2, 1, 0, 0, 0, -1],
        [0, 1, 5, 4, 0, -1, 0], [1, 2, 6, 5, 1, 0, 0],
        [2, 3, 7, 6, 0, 1, 0], [3, 0, 4, 7, -1, 0, 0]
      ];
      for (var q = 0; q < 6; q++) {
        var qd = quads[q];
        opTri.pushTri(v[qd[0]], v[qd[1]], v[qd[2]], qd[4], qd[5], qd[6], cF, cF, cF, 2.0);
        opTri.pushTri(v[qd[0]], v[qd[2]], v[qd[3]], qd[4], qd[5], qd[6], cF, cF, cF, 2.0);
      }
      var edges = [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];
      for (var e = 0; e < 12; e++) {
        opLine.pushLine(v[edges[e][0]], v[edges[e][1]], cS);
      }
    } else {
      // 铰接 / 滑动支座：四棱锥（尖点精准落在节点 p3）
      var apex = [x, y, z];
      var b0 = [x - s, y - s, z - h], b1 = [x + s, y - s, z - h], b2 = [x + s, y + s, z - h], b3 = [x - s, y + s, z - h];
      var sides = [[apex, b0, b1], [apex, b1, b2], [apex, b2, b3], [apex, b3, b0]];
      for (var k = 0; k < 4; k++) {
        var sa = sides[k][0], sb = sides[k][1], sc = sides[k][2];
        var ux = sb[0] - sa[0], uy = sb[1] - sa[1], uz = sb[2] - sa[2];
        var vx = sc[0] - sa[0], vy = sc[1] - sa[1], vz = sc[2] - sa[2];
        opTri.pushTri(sa, sb, sc, uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx, cF, cF, cF, 2.0);
        opLine.pushLine(sa, sb, cS);
        opLine.pushLine(sb, sc, cS);
      }
      opTri.pushTri(b0, b2, b1, 0, 0, -1, cF, cF, cF, 2.0);
      opTri.pushTri(b0, b3, b2, 0, 0, -1, cF, cF, cF, 2.0);
      // 滚轴支座：再加一圈底盘线表示滑动面
      if (!(_ux && _uy && _uz) && !(_ux && _uz && !_uy)) {
        var gOff = h * 1.28;
        opLine.pushLine([x - s * 1.15, y - s * 1.15, z - gOff], [x + s * 1.15, y - s * 1.15, z - gOff], cS);
        opLine.pushLine([x + s * 1.15, y - s * 1.15, z - gOff], [x + s * 1.15, y + s * 1.15, z - gOff], cS);
        opLine.pushLine([x + s * 1.15, y + s * 1.15, z - gOff], [x - s * 1.15, y + s * 1.15, z - gOff], cS);
        opLine.pushLine([x - s * 1.15, y + s * 1.15, z - gOff], [x - s * 1.15, y - s * 1.15, z - gOff], cS);
      }
    }
  }

  function uploadRawScene(st, rawFaces, opts) {
    var gl = st.gl;
    opts = opts || {};
    var opTri = new FloatGrower(Math.max(4096, rawFaces.length * 66));
    var trTri = new FloatGrower(4096);
    var opLine = new FloatGrower(Math.max(4096, rawFaces.length * 28));
    var trLine = new FloatGrower(1024);

    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    function accPt(p) {
      if (!p) { return; }
      var x = p[0], y = p[1], z = p[2];
      if (x < minX) { minX = x; } if (x > maxX) { maxX = x; }
      if (y < minY) { minY = y; } if (y > maxY) { maxY = y; }
      if (z < minZ) { minZ = z; } if (z > maxZ) { maxZ = z; }
    }

    var supColFill = opts.supColFill || "#4f8ef7";
    var supColStroke = opts.supColStroke || "#e2e8f0";
    var supWorldSize = opts.supWorldSize || 0.28;
    var nodeWorldR = opts.nodeWorldR || 0.085;
    var hingeWorldR = opts.hingeWorldR || 0.14;
    var rigidCol = parseColor01(opts.rigidCol || "#a855f7", 1.0);
    var subSeamCol = parseColor01(opts.subSeamCol || "rgba(251,191,36,0.78)", 1.0);
    var defEdgeCol = parseColor01("rgba(46,52,72,0.52)", 1.0);
    var nodeColOn = parseColor01("#e2e8f0", 1.0);
    var nodeColOff = parseColor01("rgba(180,196,225,0.45)", 1.0);
    var hingeCol = parseColor01("#f59e0b", 1.0);

    for (var i = 0, len = rawFaces.length; i < len; i++) {
      var rf = rawFaces[i];
      var rt = rf.t;
      var alpha = (rf.alpha != null && isFinite(rf.alpha)) ? rf.alpha : 1.0;

      if (rt === 0 || rt === 1 || rt === 2) {
        var pts = rf.pts;
        if (!pts || pts.length < 3) { continue; }
        for (var pk = 0; pk < pts.length; pk++) { accPt(pts[pk]); }

        var colA, colB = null, grad = null;
        if (rt === 0) {
          colA = parseColor01(rf.colA, alpha);
          if (rf.colB && rf.pGradA && rf.pGradB) {
            colB = parseColor01(rf.colB, alpha);
            grad = { pA: rf.pGradA, pB: rf.pGradB };
          }
        } else if (rt === 1) {
          colA = parseColor01(rf.baseCol, alpha);
        } else {
          colA = parseColor01(rf.fill, alpha);
        }

        var isTrans = (colA[3] < 0.992) || (colB && colB[3] < 0.992);
        var triDst = isTrans ? trTri : opTri;
        var lineDst = isTrans ? trLine : opLine;
        var nx = rf.nx || 0, ny = rf.ny || 0, nz = rf.nz || 1;
        // rt===2（导荷板）无光照；rt===0/1 双面 abs(ndl) 受光照，避免任何面法线反向变死黑
        var lit = (rt === 2) ? 0.0 : 1.0;

        var p0 = pts[0];
        var c0 = grad ? vertexColorFromGrad(p0, colA, colB, grad) : colA;
        for (var k = 1; k < pts.length - 1; k++) {
          var p1 = pts[k], p2 = pts[k + 1];
          var c1 = grad ? vertexColorFromGrad(p1, colA, colB, grad) : colA;
          var c2 = grad ? vertexColorFromGrad(p2, colA, colB, grad) : colA;
          triDst.pushTri(p0, p1, p2, nx, ny, nz, c0, c1, c2, lit);
        }

        if (rf.stroke) {
          var sc = parseColor01(rf.stroke, alpha);
          var slDst = (sc[3] < 0.992) ? trLine : opLine;
          for (var e = 0; e < pts.length; e++) {
            var ea = pts[e], eb = pts[(e + 1) % pts.length];
            if (distSqPt(ea, eb) > 1e-12) { slDst.pushLine(ea, eb, sc); }
          }
        }
        if (rf.longEdges && rf.longEdges.length) {
          var ec = rf.edgeCol ? parseColor01(rf.edgeCol, alpha) : defEdgeCol;
          var elDst = (ec[3] < 0.992) ? trLine : lineDst;
          for (var le = 0; le < rf.longEdges.length; le++) {
            elDst.pushLine(rf.longEdges[le][0], rf.longEdges[le][1], ec);
          }
        }
        if (rf.subSeamEdges && rf.subSeamEdges.length) {
          for (var se = 0; se < rf.subSeamEdges.length; se++) {
            opLine.pushLine(rf.subSeamEdges[se][0], rf.subSeamEdges[se][1], subSeamCol);
          }
        }
      } else if (rt === 3) {
        // 真实 3D 支座（参与深度遮挡）
        accPt(rf.p3);
        var sSz = (rf.worldSize || supWorldSize);
        pushSupport3D(alpha < 0.992 ? trTri : opTri, alpha < 0.992 ? trLine : opLine, rf.p3, rf.bc || {}, sSz, supColFill, supColStroke, alpha, !!rf.hl);
      } else if (rt === 4) {
        // 真实 3D 节点小八面体（参与深度遮挡）
        accPt(rf.p3);
        var nR = (rf.worldR || nodeWorldR);
        var nC = rf.on ? [nodeColOn[0], nodeColOn[1], nodeColOn[2], alpha] : [nodeColOff[0], nodeColOff[1], nodeColOff[2], alpha * 0.65];
        pushOcta(nC[3] < 0.992 ? trTri : opTri, rf.p3[0], rf.p3[1], rf.p3[2], nR, nC, 0.0);
      } else if (rt === 5) {
        // 真实 3D 铰接球标
        accPt(rf.p3);
        var hR = (rf.worldR || hingeWorldR);
        var hC = [hingeCol[0], hingeCol[1], hingeCol[2], alpha];
        pushOcta(hC[3] < 0.992 ? trTri : opTri, rf.p3[0], rf.p3[1], rf.p3[2], hR, hC, 1.0);
      } else if (rt === 6) {
        // 刚臂
        accPt(rf.p0); accPt(rf.p1);
        var rC = [rigidCol[0], rigidCol[1], rigidCol[2], alpha];
        (rC[3] < 0.992 ? trLine : opLine).pushLine(rf.p0, rf.p1, rC);
      } else if (rt === 7) {
        // 线框/云图杆件线段（支持两端独立顶点色插值，替代逐段 createLinearGradient）
        accPt(rf.p0); accPt(rf.p1);
        var lc0 = parseColor01(rf.col0 || rf.colA || "#cbd5e1", alpha);
        var lc1 = rf.col1 ? parseColor01(rf.col1, alpha) : lc0;
        var lDst7 = (lc0[3] < 0.992 || lc1[3] < 0.992) ? trLine : opLine;
        if (rf.col1) { lDst7.pushLineGrad(rf.p0, rf.p1, lc0, lc1); }
        else { lDst7.pushLine(rf.p0, rf.p1, lc0); }
      }
    }

    // 额外附加纯线段（如母墙合并后的内部细分网格线）
    if (opts.extraLines && opts.extraLines.length) {
      for (var xi = 0; xi < opts.extraLines.length; xi++) {
        var xl = opts.extraLines[xi];
        var xc = parseColor01(xl.color || "rgba(46,52,72,0.45)", xl.alpha != null ? xl.alpha : 1.0);
        var xDst = xc[3] < 0.992 ? trLine : opLine;
        xDst.pushLine(xl.p0, xl.p1, xc);
        accPt(xl.p0); accPt(xl.p1);
      }
    }

    if (!isFinite(minX)) {
      minX = -5; maxX = 5; minY = -5; maxY = 5; minZ = -5; maxZ = 5;
    }
    st.bounds = { minX: minX, maxX: maxX, minY: minY, maxY: maxY, minZ: minZ, maxZ: maxZ };

    gl.bindBuffer(gl.ARRAY_BUFFER, st.opaqueTriBuf);
    gl.bufferData(gl.ARRAY_BUFFER, opTri.data.subarray(0, opTri.len), gl.STATIC_DRAW);
    st.opaqueTriVerts = (opTri.len / 11) | 0;

    gl.bindBuffer(gl.ARRAY_BUFFER, st.transTriBuf);
    gl.bufferData(gl.ARRAY_BUFFER, trTri.data.subarray(0, trTri.len), gl.STATIC_DRAW);
    st.transTriVerts = (trTri.len / 11) | 0;

    gl.bindBuffer(gl.ARRAY_BUFFER, st.opaqueLineBuf);
    gl.bufferData(gl.ARRAY_BUFFER, opLine.data.subarray(0, opLine.len), gl.STATIC_DRAW);
    st.opaqueLineVerts = (opLine.len / 7) | 0;

    gl.bindBuffer(gl.ARRAY_BUFFER, st.transLineBuf);
    gl.bufferData(gl.ARRAY_BUFFER, trLine.data.subarray(0, trLine.len), gl.STATIC_DRAW);
    st.transLineVerts = (trLine.len / 7) | 0;
  }

  // 与 render3d.js 的 scr3 完全像素级一致的正交投影矩阵（列主序 Float32Array[16]）
  function buildOrthoMVP(out, view, bounds) {
    var cw = view.cw, ch = view.ch;
    var X0 = view.X0, Y0 = view.Y0, bs = view.bs;
    var ax, ay, az, bx, by, bz, wx, wy, wz, cU, cV;
    if (view.kindCode === 0) {
      // persp (Z-up 转台正交轴测)
      var cosY = view.cosY, sinY = view.sinY, cosP = view.cosP, sinP = view.sinP;
      var cx = view.cx, cy = view.cy, cz = view.cz;
      ax = cosY;        ay = sinY;        az = 0;
      bx = -sinY * sinP; by = cosY * sinP; bz = cosP;
      wx = sinY * cosP; wy = -cosY * cosP; wz = sinP;
      cU = -(cx * ax + cy * ay + cz * az);
      cV = -(cx * bx + cy * by + cz * bz);
    } else if (view.kindCode === 1) {
      // plan (XY)
      ax = 1; ay = 0; az = 0;
      bx = 0; by = 1; bz = 0;
      wx = 0; wy = 0; wz = 1;
      cU = 0; cV = 0;
    } else if (view.kindCode === 2) {
      // secX (XZ, 视线朝 +Y 所以 -Y 靠近相机)
      ax = 1; ay = 0; az = 0;
      bx = 0; by = 0; bz = 1;
      wx = 0; wy = -1; wz = 0;
      cU = 0; cV = 0;
    } else {
      // secY (YZ, 视线朝 -X 所以 +X 靠近相机)
      ax = 0; ay = 1; az = 0;
      bx = 0; by = 0; bz = 1;
      wx = 1; wy = 0; wz = 0;
      cU = 0; cV = 0;
    }

    // 计算当前视线方向下包围盒的紧致深度范围 [wMin, wMax]（最大化 24-bit 深度精度）
    var corners = [
      [bounds.minX, bounds.minY, bounds.minZ],
      [bounds.maxX, bounds.minY, bounds.minZ],
      [bounds.minX, bounds.maxY, bounds.minZ],
      [bounds.maxX, bounds.maxY, bounds.minZ],
      [bounds.minX, bounds.minY, bounds.maxZ],
      [bounds.maxX, bounds.minY, bounds.maxZ],
      [bounds.minX, bounds.maxY, bounds.maxZ],
      [bounds.maxX, bounds.maxY, bounds.maxZ]
    ];
    var wMin = Infinity, wMax = -Infinity;
    for (var i = 0; i < 8; i++) {
      var p = corners[i];
      var w = p[0] * wx + p[1] * wy + p[2] * wz;
      if (w < wMin) { wMin = w; }
      if (w > wMax) { wMax = w; }
    }
    var wCenter = 0.5 * (wMin + wMax);
    var wHalf = Math.max(1.0, (wMax - wMin) * 0.65 + 2.0);
    // NDC Z: w 最大(最近) -> -1, w 最小(最远) -> +1
    var sz = -1.0 / wHalf;
    var tz = wCenter / wHalf;

    var sxScale = (2.0 * bs) / cw;
    var sxOff = (2.0 * X0) / cw - 1.0 + sxScale * cU;
    var syScale = (2.0 * bs) / ch;
    var syOff = 1.0 - (2.0 * Y0) / ch + syScale * cV;

    // 列主序写入 mat4
    out[0] = ax * sxScale; out[4] = ay * sxScale; out[8]  = az * sxScale; out[12] = sxOff;
    out[1] = bx * syScale; out[5] = by * syScale; out[9]  = bz * syScale; out[13] = syOff;
    out[2] = wx * sz;      out[6] = wy * sz;      out[10] = wz * sz;      out[14] = tz;
    out[3] = 0;            out[7] = 0;            out[11] = 0;            out[15] = 1;
    return out;
  }

  function drawSolidPass(gl, progInfo, buf, vertCount, mvp, lightDir) {
    if (!vertCount) { return; }
    gl.useProgram(progInfo.prog);
    gl.uniformMatrix4fv(progInfo.uMVP, false, mvp);
    gl.uniform3f(progInfo.uLightDir, lightDir[0], lightDir[1], lightDir[2]);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    var stride = 44; // 11 * 4 bytes
    gl.enableVertexAttribArray(progInfo.aPos);
    gl.vertexAttribPointer(progInfo.aPos, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(progInfo.aNorm);
    gl.vertexAttribPointer(progInfo.aNorm, 3, gl.FLOAT, false, stride, 12);
    gl.enableVertexAttribArray(progInfo.aColor);
    gl.vertexAttribPointer(progInfo.aColor, 4, gl.FLOAT, false, stride, 24);
    gl.enableVertexAttribArray(progInfo.aLit);
    gl.vertexAttribPointer(progInfo.aLit, 1, gl.FLOAT, false, stride, 40);
    gl.drawArrays(gl.TRIANGLES, 0, vertCount);
  }

  function drawLinePass(gl, progInfo, buf, vertCount, mvp, depthBias) {
    if (!vertCount) { return; }
    gl.useProgram(progInfo.prog);
    gl.uniformMatrix4fv(progInfo.uMVP, false, mvp);
    gl.uniform1f(progInfo.uDepthBias, depthBias);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    var stride = 28; // 7 * 4 bytes
    gl.enableVertexAttribArray(progInfo.aPos);
    gl.vertexAttribPointer(progInfo.aPos, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(progInfo.aColor);
    gl.vertexAttribPointer(progInfo.aColor, 4, gl.FLOAT, false, stride, 12);
    gl.drawArrays(gl.LINES, 0, vertCount);
  }

  /**
   * 渲染一个视窗的 3D 硬件 Z-Buffer 拉伸场景。
   * 返回 true 表示 WebGL 成功绘制（调用方应将 2D 主画布清成透明后只画标注叠加层）；
   * 返回 false 表示 WebGL 不可用或上下文丢失（调用方自动回退至 Canvas 2D 管线）。
   */
  function renderExtrude(cvId, view, sceneKey, bgColor, lightDir, buildRawFacesFn, opts) {
    var st = initState(cvId);
    if (!st || st.lost) { return false; }
    var gl = st.gl;
    var glCv = st.canvas;
    var dpr = view.dpr || window.devicePixelRatio || 1;
    var pw = Math.round(view.cw * dpr), ph = Math.round(view.ch * dpr);
    if (glCv.width !== pw || glCv.height !== ph) {
      glCv.width = pw;
      glCv.height = ph;
    }
    if (glCv.style.display !== "block") {
      glCv.style.display = "block";
    }

    if (st.sceneKey !== sceneKey) {
      var rawFaces = (typeof buildRawFacesFn === "function") ? buildRawFacesFn() : [];
      uploadRawScene(st, rawFaces, opts);
      st.sceneKey = sceneKey;
    }

    gl.viewport(0, 0, pw, ph);
    var bg = parseColor01(bgColor || "#0b1020", 1.0);
    gl.clearColor(bg[0], bg[1], bg[2], 1.0);
    gl.clearDepth(1.0);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE);

    var mvp = buildOrthoMVP(st.mvp, view, st.bounds);

    // Pass 1：不透明实体（写入深度缓冲，polygonOffset 稍微后移避免后续边线 z-fighting）
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.0, 1.5);
    drawSolidPass(gl, st.solid, st.opaqueTriBuf, st.opaqueTriVerts, mvp, lightDir);
    gl.disable(gl.POLYGON_OFFSET_FILL);

    // Pass 2：不透明棱边 / 细分网格线 / 刚臂（严格深度测试，微小向相机偏移杜绝自闪烁）
    gl.lineWidth(1.0);
    drawLinePass(gl, st.line, st.opaqueLineBuf, st.opaqueLineVerts, mvp, -0.00018);

    // Pass 3：半透明面（导荷板 / 隔离 / 四层差异虚显；读深度不写深度，绝不挡死后方实体梁柱）
    if (st.transTriVerts > 0 || st.transLineVerts > 0) {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(1.0, 1.5);
      drawSolidPass(gl, st.solid, st.transTriBuf, st.transTriVerts, mvp, lightDir);
      gl.disable(gl.POLYGON_OFFSET_FILL);
      drawLinePass(gl, st.line, st.transLineBuf, st.transLineVerts, mvp, -0.00022);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }

    return true;
  }

  function invalidateAll() {
    var keys = Object.keys(_ctxByCv);
    for (var i = 0; i < keys.length; i++) {
      _ctxByCv[keys[i]].sceneKey = null;
    }
  }

  function getStats(cvId) {
    var st = _ctxByCv[cvId];
    if (!st) { return null; }
    return {
      opaqueTris: (st.opaqueTriVerts / 3) | 0,
      transTris: (st.transTriVerts / 3) | 0,
      opaqueLines: (st.opaqueLineVerts / 2) | 0,
      transLines: (st.transLineVerts / 2) | 0,
      sceneKey: st.sceneKey
    };
  }

  global.FrameWebGL3D = {
    isSupported: isSupported,
    ensureUnderlayCanvas: ensureUnderlayCanvas,
    renderExtrude: renderExtrude,
    hide: hide,
    hideAll: hideAll,
    invalidateAll: invalidateAll,
    getStats: getStats,
    // 导出用于 Node.js 单元测试验证正交投影矩阵与颜色解析
    _buildOrthoMVP: buildOrthoMVP,
    _parseColor01: parseColor01
  };
})(typeof window !== "undefined" ? window : globalThis);
