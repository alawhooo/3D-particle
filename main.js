const canvas = document.querySelector("#scene");
const video = document.querySelector("#cameraFeed");
const cameraToggle = document.querySelector("#cameraToggle");
const statusStrip = document.querySelector(".status-strip");
const trackingStatus = document.querySelector("#trackingStatus");
const gestureLabel = document.querySelector("#gestureLabel");
const opennessValue = document.querySelector("#opennessValue");
const sensitivityInput = document.querySelector("#sensitivity");
const smoothingInput = document.querySelector("#smoothing");
const manualInput = document.querySelector("#manualOpenness");
const controlPanel = document.querySelector(".control-panel");
const panelToggle = document.querySelector("#panelToggle");

const state = {
  source: "camera",
  shape: "nebula",
  effectShape: "nebula",
  gestureShape: null,
  gestureCandidate: null,
  gestureCandidateSince: 0,
  gestureLastSeenAt: 0,
  palette: "aurora",
  targetOpen: 0.5,
  smoothOpen: 0.5,
  targetOffset: { x: 0, y: 0, z: 0 },
  smoothOffset: { x: 0, y: 0, z: 0 },
  targetHandScale: 0.5,
  smoothHandScale: 0.5,
  handsSeenAt: 0,
  cameraRunning: false,
  particleCount: 16000,
};

const palettes = {
  aurora: [new THREE.Color("#39d7be"), new THREE.Color("#7c8cff"), new THREE.Color("#f4f7fb")],
  ember: [new THREE.Color("#ffbf5a"), new THREE.Color("#ff5d73"), new THREE.Color("#f4f7fb")],
  mono: [new THREE.Color("#d7f9ff"), new THREE.Color("#78919a"), new THREE.Color("#f4f7fb")],
};

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  alpha: true,
  powerPreference: "high-performance",
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x06070a, 0.035);

const camera = new THREE.PerspectiveCamera(58, 1, 0.1, 120);
camera.position.set(0, 0.25, 8.2);

const group = new THREE.Group();
scene.add(group);

const geometry = new THREE.BufferGeometry();
const positions = new Float32Array(state.particleCount * 3);
const bases = new Float32Array(state.particleCount * 3);
const targetBases = new Float32Array(state.particleCount * 3);
const colors = new Float32Array(state.particleCount * 3);
const speeds = new Float32Array(state.particleCount);
const phases = new Float32Array(state.particleCount);

geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));

const material = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  vertexColors: true,
  uniforms: {
    uSize: { value: 28 },
    uPixelRatio: { value: renderer.getPixelRatio() },
  },
  vertexShader: `
    uniform float uSize;
    uniform float uPixelRatio;
    varying vec3 vColor;

    void main() {
      vColor = color;
      vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
      gl_PointSize = uSize * uPixelRatio / max(1.0, -mvPosition.z);
      gl_Position = projectionMatrix * mvPosition;
    }
  `,
  fragmentShader: `
    varying vec3 vColor;

    void main() {
      vec2 uv = gl_PointCoord - vec2(0.5);
      float dist = length(uv);
      float glow = smoothstep(0.5, 0.02, dist);
      if (glow <= 0.01) discard;
      gl_FragColor = vec4(vColor, glow * 0.82);
    }
  `,
});

const particles = new THREE.Points(geometry, material);
group.add(particles);

const haloGeometry = new THREE.IcosahedronGeometry(2.2, 3);
const haloMaterial = new THREE.MeshBasicMaterial({
  color: 0x39d7be,
  wireframe: true,
  transparent: true,
  opacity: 0.055,
});
const halo = new THREE.Mesh(haloGeometry, haloMaterial);
group.add(halo);

let hands;
let cameraStream;
let sendingFrame = false;
let lastFrame = performance.now();

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(edge0, edge1, value) {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function distance(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = (a.z || 0) - (b.z || 0);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function setStatus(text, mode = "idle") {
  trackingStatus.textContent = text;
  statusStrip.dataset.state = mode;
}

function describeCameraError(error) {
  if (!window.isSecureContext) {
    return "摄像头需要 localhost 或 HTTPS";
  }

  if (error?.name === "NotAllowedError" || error?.name === "SecurityError") {
    return "系统拒绝摄像头权限，请检查 Windows 摄像头隐私设置";
  }

  if (error?.name === "NotFoundError" || error?.name === "DevicesNotFoundError") {
    return "没有找到可用摄像头";
  }

  if (error?.name === "NotReadableError" || error?.name === "TrackStartError") {
    return "摄像头可能被其他应用占用";
  }

  if (error?.name === "OverconstrainedError") {
    return "摄像头不支持当前分辨率";
  }

  return "摄像头不可用，已切换手动模式";
}

function randomInSphere() {
  const u = Math.random();
  const v = Math.random();
  const theta = u * Math.PI * 2;
  const phi = Math.acos(2 * v - 1);
  const radius = Math.cbrt(Math.random()) * 2.1;
  return [
    radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.sin(phi) * Math.sin(theta),
    radius * Math.cos(phi),
  ];
}

function randomHeartPoint() {
  const t = Math.random() * Math.PI * 2;
  const fill = Math.sqrt(Math.random());
  const x = 16 * Math.pow(Math.sin(t), 3);
  const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
  const thickness = (Math.random() - 0.5) * 0.52;

  return [x * 0.13 * fill, (y * 0.13 - 0.25) * fill, thickness];
}

function randomHexagramPoint(index) {
  const outer = 2.1;
  const inner = 0.96;
  const angleOffset = -Math.PI / 2;
  const vertices = Array.from({ length: 12 }, (_, i) => {
    const r = i % 2 === 0 ? outer : inner;
    const angle = angleOffset + (i * Math.PI) / 6;
    return { x: Math.cos(angle) * r, y: Math.sin(angle) * r };
  });

  if (Math.random() < 0.72) {
    const edge = index % vertices.length;
    const a = vertices[edge];
    const b = vertices[(edge + 1) % vertices.length];
    const t = Math.random();
    return [
      lerp(a.x, b.x, t) + (Math.random() - 0.5) * 0.11,
      lerp(a.y, b.y, t) + (Math.random() - 0.5) * 0.11,
      (Math.random() - 0.5) * 0.36,
    ];
  }

  const up = [
    { x: 0, y: -outer },
    { x: Math.cos(Math.PI / 6) * outer, y: outer * 0.5 },
    { x: -Math.cos(Math.PI / 6) * outer, y: outer * 0.5 },
  ];
  const down = [
    { x: 0, y: outer },
    { x: Math.cos(Math.PI / 6) * outer, y: -outer * 0.5 },
    { x: -Math.cos(Math.PI / 6) * outer, y: -outer * 0.5 },
  ];
  const tri = Math.random() < 0.5 ? up : down;
  let a = Math.random();
  let b = Math.random();
  if (a + b > 1) {
    a = 1 - a;
    b = 1 - b;
  }
  const c = 1 - a - b;

  return [
    tri[0].x * a + tri[1].x * b + tri[2].x * c,
    tri[0].y * a + tri[1].y * b + tri[2].y * c,
    (Math.random() - 0.5) * 0.42,
  ];
}

function randomCrossPoint() {
  const vertical = Math.random() < 0.62;
  const thickness = 0.26;
  const depth = (Math.random() - 0.5) * 0.44;

  if (vertical) {
    return [
      (Math.random() - 0.5) * thickness,
      (Math.random() - 0.5) * 4.25,
      depth,
    ];
  }

  return [
    (Math.random() - 0.5) * 2.85,
    0.56 + (Math.random() - 0.5) * thickness,
    depth,
  ];
}

function assignParticleBase(index, shape, output) {
  const i3 = index * 3;
  let x;
  let y;
  let z;

  if (shape === "shell") {
    const golden = Math.PI * (3 - Math.sqrt(5));
    const yv = 1 - (index / (state.particleCount - 1)) * 2;
    const radius = Math.sqrt(1 - yv * yv);
    const theta = golden * index;
    const shellNoise = 1.7 + Math.random() * 0.42;
    x = Math.cos(theta) * radius * shellNoise;
    y = yv * shellNoise;
    z = Math.sin(theta) * radius * shellNoise;
  } else if (shape === "spiral") {
    const t = index / state.particleCount;
    const theta = t * Math.PI * 20 + Math.random() * 0.28;
    const radius = 0.22 + t * 2.5 + Math.random() * 0.22;
    x = Math.cos(theta) * radius;
    y = (t - 0.5) * 3.4 + (Math.random() - 0.5) * 0.38;
    z = Math.sin(theta) * radius;
  } else if (shape === "heart") {
    [x, y, z] = randomHeartPoint();
  } else if (shape === "hexagram") {
    [x, y, z] = randomHexagramPoint(index);
  } else if (shape === "cross") {
    [x, y, z] = randomCrossPoint();
  } else {
    [x, y, z] = randomInSphere();
  }

  output[i3] = x;
  output[i3 + 1] = y;
  output[i3 + 2] = z;
}

function applyPalette() {
  const palette = palettes[state.palette];
  for (let i = 0; i < state.particleCount; i += 1) {
    const i3 = i * 3;
    const mixA = palette[i % palette.length];
    const mixB = palette[(i + 1) % palette.length];
    const t = Math.random() * 0.72;
    const c = mixA.clone().lerp(mixB, t);
    colors[i3] = c.r;
    colors[i3 + 1] = c.g;
    colors[i3 + 2] = c.b;
  }
  geometry.attributes.color.needsUpdate = true;
  haloMaterial.color.copy(palette[0]);
}

function rebuildParticleTarget(shape = state.effectShape, snap = false) {
  for (let i = 0; i < state.particleCount; i += 1) {
    assignParticleBase(i, shape, targetBases);
    if (snap) {
      const i3 = i * 3;
      bases[i3] = targetBases[i3];
      bases[i3 + 1] = targetBases[i3 + 1];
      bases[i3 + 2] = targetBases[i3 + 2];
    }
    speeds[i] = speeds[i] || 0.45 + Math.random() * 1.55;
    phases[i] = phases[i] || Math.random() * Math.PI * 2;
  }
  applyPalette();
}

function setEffectShape(shape) {
  if (state.effectShape === shape) return;
  state.effectShape = shape;
  rebuildParticleTarget(shape);
}

function calculateHandOpenScore(landmarks) {
  const wrist = landmarks[0];
  const tips = [4, 8, 12, 16, 20].map((index) => landmarks[index]);
  const palmRefs = [5, 9, 13, 17].map((index) => landmarks[index]);
  const palmScale =
    palmRefs.reduce((sum, point) => sum + distance(wrist, point), 0) / palmRefs.length || 0.001;
  const tipSpread = tips.reduce((sum, point) => sum + distance(wrist, point), 0) / tips.length;
  const normalized = tipSpread / palmScale;

  return clamp((normalized - 1.06) / 0.68, 0, 1);
}

function handPalmScale(landmarks) {
  const wrist = landmarks[0];
  const refs = [5, 9, 13, 17].map((index) => landmarks[index]);
  return refs.reduce((sum, point) => sum + distance(wrist, point), 0) / refs.length || 0.001;
}

function fingerExtended(landmarks, tip, pip) {
  const wrist = landmarks[0];
  return distance(landmarks[tip], wrist) > distance(landmarks[pip], wrist) * 1.16;
}

function fingerFolded(landmarks, tip, pip) {
  const wrist = landmarks[0];
  return distance(landmarks[tip], wrist) < distance(landmarks[pip], wrist) * 1.02;
}

function detectSingleHandShape(landmarks) {
  const scale = handPalmScale(landmarks);
  const indexExtended = fingerExtended(landmarks, 8, 6);
  const middleExtended = fingerExtended(landmarks, 12, 10);
  const ringFolded = fingerFolded(landmarks, 16, 14);
  const pinkyFolded = fingerFolded(landmarks, 20, 18);
  const middleFolded = fingerFolded(landmarks, 12, 10);
  const indexMiddleClose = distance(landmarks[8], landmarks[12]) / scale < 0.28;
  const thumbToIndex = distance(landmarks[4], landmarks[8]) / scale;
  const thumbTucked =
    Math.min(
      distance(landmarks[4], landmarks[16]),
      distance(landmarks[4], landmarks[20]),
      distance(landmarks[4], landmarks[13]),
      distance(landmarks[4], landmarks[17]),
    ) /
      scale <
    0.46;

  if (indexExtended && middleExtended && indexMiddleClose && ringFolded && pinkyFolded && thumbTucked) {
    return "hexagram";
  }

  if (thumbToIndex < 0.32 && middleFolded && ringFolded && pinkyFolded) {
    return "heart";
  }

  return null;
}

function subtract2(a, b) {
  return { x: a.x - b.x, y: a.y - b.y };
}

function dot2(a, b) {
  return a.x * b.x + a.y * b.y;
}

function length2(v) {
  return Math.sqrt(v.x * v.x + v.y * v.y) || 0.001;
}

function pointLineDistance(point, a, b) {
  const ab = subtract2(b, a);
  const ap = subtract2(point, a);
  const t = clamp(dot2(ap, ab) / dot2(ab, ab), 0, 1);
  const closest = { x: a.x + ab.x * t, y: a.y + ab.y * t };
  return distance(point, closest);
}

function indexLineIntersects(a, b) {
  const p = a[6];
  const r = subtract2(a[8], a[6]);
  const q = b[6];
  const s = subtract2(b[8], b[6]);
  const cross = r.x * s.y - r.y * s.x;
  if (Math.abs(cross) < 0.0001) return false;

  const qp = subtract2(q, p);
  const t = (qp.x * s.y - qp.y * s.x) / cross;
  const u = (qp.x * r.y - qp.y * r.x) / cross;
  const angle = Math.abs(dot2(r, s) / (length2(r) * length2(s)));
  const near = Math.min(pointLineDistance(a[8], b[6], b[8]), pointLineDistance(b[8], a[6], a[8]));

  return t > -0.18 && t < 1.18 && u > -0.18 && u < 1.18 && angle < 0.5 && near < 0.16;
}

function detectTwoHandCross(detectedHands) {
  if (detectedHands.length < 2) return false;
  const [a, b] = detectedHands;
  const aIndexOnly =
    fingerExtended(a, 8, 6) &&
    fingerFolded(a, 12, 10) &&
    fingerFolded(a, 16, 14) &&
    fingerFolded(a, 20, 18);
  const bIndexOnly =
    fingerExtended(b, 8, 6) &&
    fingerFolded(b, 12, 10) &&
    fingerFolded(b, 16, 14) &&
    fingerFolded(b, 20, 18);

  return aIndexOnly && bIndexOnly && indexLineIntersects(a, b);
}

function detectTwoHandHeart(detectedHands) {
  if (detectedHands.length < 2) return false;
  const a = detectedHands[0];
  const b = detectedHands[1];
  const pairDistance = Math.min(
    distance(a[4], b[8]),
    distance(a[8], b[4]),
    distance(a[4], b[4]),
    distance(a[8], b[8]),
  );
  const wristSpan = distance(a[0], b[0]);

  return pairDistance < 0.13 && wristSpan > 0.16;
}

function detectGestureShape(detectedHands) {
  if (detectTwoHandCross(detectedHands)) {
    return "cross";
  }

  if (detectedHands.some((landmarks) => detectSingleHandShape(landmarks) === "hexagram")) {
    return "hexagram";
  }

  if (
    detectedHands.some((landmarks) => detectSingleHandShape(landmarks) === "heart") ||
    detectTwoHandHeart(detectedHands)
  ) {
    return "heart";
  }

  return null;
}

function stabilizeGesture(rawShape, now) {
  const confirmMs = 520;
  const releaseMs = 420;

  if (!rawShape) {
    state.gestureCandidate = null;
    state.gestureCandidateSince = 0;
    if (state.gestureShape && now - state.gestureLastSeenAt > releaseMs) {
      state.gestureShape = null;
    }
    return state.gestureShape;
  }

  if (rawShape !== state.gestureCandidate) {
    state.gestureCandidate = rawShape;
    state.gestureCandidateSince = now;
  }

  state.gestureLastSeenAt = now;
  if (now - state.gestureCandidateSince >= confirmMs) {
    state.gestureShape = rawShape;
  }

  return state.gestureShape;
}

function updateHandOffset(detectedHands) {
  let x = 0;
  let y = 0;
  let scale = 0;
  let points = 0;

  detectedHands.forEach((landmarks) => {
    landmarks.forEach((point) => {
      x += point.x;
      y += point.y;
      points += 1;
    });
    scale += handPalmScale(landmarks);
  });

  x /= points || 1;
  y /= points || 1;
  scale /= detectedHands.length || 1;

  state.targetOffset.x = clamp((0.5 - x) * 5.2, -2.4, 2.4);
  state.targetOffset.y = clamp((0.48 - y) * 3.5, -1.7, 1.9);
  state.targetHandScale = clamp((scale - 0.12) / 0.28, 0, 1);
  state.targetOffset.z = lerp(0.8, -1.15, state.targetHandScale);
}

function updateFromHands(results) {
  if (state.source !== "camera") return;

  const detectedHands = results.multiHandLandmarks || [];
  if (!detectedHands.length) {
    const stale = performance.now() - state.handsSeenAt > 900;
    if (stale) {
      state.targetOpen = 0.5;
      state.gestureShape = null;
      state.gestureCandidate = null;
      state.gestureCandidateSince = 0;
      state.targetOffset.x = 0;
      state.targetOffset.y = 0;
      state.targetOffset.z = 0;
      setEffectShape(state.shape);
      gestureLabel.textContent = "Searching";
      setStatus("没有检测到手", "idle");
    }
    return;
  }

  const openness =
    detectedHands.reduce((sum, landmarks) => sum + calculateHandOpenScore(landmarks), 0) /
    detectedHands.length;

  let twoHandBoost = 0;
  if (detectedHands.length >= 2) {
    const span = distance(detectedHands[0][0], detectedHands[1][0]);
    twoHandBoost = clamp((span - 0.18) / 0.5, 0, 1) * 0.16;
  }

  const sensitivity = Number(sensitivityInput.value);
  state.targetOpen = clamp((openness - 0.5) * sensitivity + 0.5 + twoHandBoost, 0, 1);
  state.handsSeenAt = performance.now();
  updateHandOffset(detectedHands);

  const gestureShape = stabilizeGesture(detectGestureShape(detectedHands), performance.now());
  setEffectShape(gestureShape || state.shape);

  let label = state.targetOpen > 0.62 ? "Open" : state.targetOpen < 0.38 ? "Closed" : "Neutral";
  if (gestureShape === "heart") label = "Heart";
  if (gestureShape === "hexagram") label = "Hexagram";
  if (gestureShape === "cross") label = "Cross";
  gestureLabel.textContent = label;
  setStatus(`正在追踪 ${detectedHands.length} 只手`, "tracking");
}

async function startCamera() {
  if (state.cameraRunning) return;
  if (!window.Hands) {
    setStatus("手势库还未加载，请检查网络", "error");
    state.source = "manual";
    updateSourceButtons();
    return;
  }

  hands = new Hands({
    locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`,
  });
  hands.setOptions({
    maxNumHands: 2,
    modelComplexity: 1,
    minDetectionConfidence: 0.72,
    minTrackingConfidence: 0.68,
  });
  hands.onResults(updateFromHands);

  try {
    setStatus("请求摄像头权限", "idle");
    cameraStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        width: { ideal: 640 },
        height: { ideal: 480 },
        facingMode: "user",
      },
    });
    video.srcObject = cameraStream;
    await video.play();
    state.cameraRunning = true;
    setStatus("把双手放进画面", "idle");
    sendHandFrame();
  } catch (error) {
    console.error(error);
    setStatus(describeCameraError(error), "error");
    state.source = "manual";
    updateSourceButtons();
  }
}

async function sendHandFrame() {
  if (!state.cameraRunning || !hands) return;

  if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !sendingFrame) {
    sendingFrame = true;
    try {
      await hands.send({ image: video });
    } catch (error) {
      console.error(error);
      setStatus("手势识别中断，已切换手动模式", "error");
      state.source = "manual";
      state.cameraRunning = false;
      updateSourceButtons();
      return;
    } finally {
      sendingFrame = false;
    }
  }

  requestAnimationFrame(sendHandFrame);
}

function updateSourceButtons() {
  document.body.dataset.source = state.source;
  document.querySelectorAll("[data-source]").forEach((button) => {
    button.classList.toggle("active", button.dataset.source === state.source);
  });
  if (state.source === "manual") {
    state.gestureShape = null;
    state.gestureCandidate = null;
    state.gestureCandidateSince = 0;
    setEffectShape(state.shape);
    gestureLabel.textContent = "Manual";
    setStatus("使用手动开合滑块", "idle");
  }
}

function animate(now = performance.now()) {
  const dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;

  if (state.source === "manual") {
    state.targetOpen = Number(manualInput.value);
    state.targetOffset.x = 0;
    state.targetOffset.y = 0;
    state.targetOffset.z = 0;
    gestureLabel.textContent =
      state.targetOpen > 0.62 ? "Open" : state.targetOpen < 0.38 ? "Closed" : "Neutral";
  }

  const smooth = Number(smoothingInput.value);
  state.smoothOpen = lerp(state.smoothOpen, state.targetOpen, smooth);
  state.smoothOffset.x = lerp(state.smoothOffset.x, state.targetOffset.x, 0.11);
  state.smoothOffset.y = lerp(state.smoothOffset.y, state.targetOffset.y, 0.11);
  state.smoothOffset.z = lerp(state.smoothOffset.z, state.targetOffset.z, 0.08);
  state.smoothHandScale = lerp(state.smoothHandScale, state.targetHandScale, 0.08);
  opennessValue.textContent = state.smoothOpen.toFixed(2);

  const immersion = smoothstep(0.66, 1, state.smoothOpen);
  const expansion = lerp(0.32, 6.2, state.smoothOpen) * lerp(0.9, 1.18, state.smoothHandScale);
  const pulse = 0.05 * Math.sin(now * 0.0018);
  const twist = (state.smoothOpen - 0.5) * 0.72;
  const morph = state.gestureShape ? 0.14 : 0.075;

  for (let i = 0; i < state.particleCount; i += 1) {
    const i3 = i * 3;
    bases[i3] = lerp(bases[i3], targetBases[i3], morph);
    bases[i3 + 1] = lerp(bases[i3 + 1], targetBases[i3 + 1], morph);
    bases[i3 + 2] = lerp(bases[i3 + 2], targetBases[i3 + 2], morph);

    const bx = bases[i3];
    const by = bases[i3 + 1];
    const bz = bases[i3 + 2];
    const phase = phases[i] + now * 0.001 * speeds[i];
    const wave = Math.sin(phase + by * 0.8) * 0.16 * state.smoothOpen;
    const angle = twist * by + pulse + wave;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);

    positions[i3] = (bx * ca - bz * sa) * expansion;
    positions[i3 + 1] = by * (expansion * 0.9 + wave);
    positions[i3 + 2] = (bx * sa + bz * ca) * expansion;
  }

  geometry.attributes.position.needsUpdate = true;
  material.uniforms.uSize.value = lerp(36, 11, state.smoothOpen);
  group.position.set(state.smoothOffset.x, state.smoothOffset.y, state.smoothOffset.z);
  group.rotation.y += dt * lerp(0.16, 0.68, state.smoothOpen);
  group.rotation.x = Math.sin(now * 0.0003) * 0.12 - state.smoothOffset.y * 0.05;
  group.rotation.z = state.smoothOffset.x * 0.06;
  halo.scale.setScalar(expansion * 0.92);
  halo.material.opacity = lerp(0.12, 0.012, state.smoothOpen);

  camera.position.z = lerp(8.4, 3.25, immersion);
  camera.fov = lerp(58, 82, immersion);
  camera.updateProjectionMatrix();
  scene.fog.density = lerp(0.045, 0.015, immersion);

  renderer.render(scene, camera);
  requestAnimationFrame(animate);
}

function resize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  material.uniforms.uPixelRatio.value = renderer.getPixelRatio();
}

window.__particleSpark = {
  state: () => ({
    source: state.source,
    shape: state.shape,
    effectShape: state.effectShape,
    gestureShape: state.gestureShape,
    gestureCandidate: state.gestureCandidate,
    palette: state.palette,
    targetOpen: Number(state.targetOpen.toFixed(3)),
    smoothOpen: Number(state.smoothOpen.toFixed(3)),
    offset: {
      x: Number(state.smoothOffset.x.toFixed(3)),
      y: Number(state.smoothOffset.y.toFixed(3)),
      z: Number(state.smoothOffset.z.toFixed(3)),
    },
    particleCount: state.particleCount,
  }),
  forceShape: (shape) => {
    state.shape = shape;
    state.gestureShape = null;
    state.gestureCandidate = null;
    state.gestureCandidateSince = 0;
    setEffectShape(shape);
  },
  sampleCanvas: () => {
    const gl = renderer.getContext();
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;
    const pixel = new Uint8Array(4);
    let lit = 0;
    let total = 0;

    for (let gx = 0.2; gx <= 0.8; gx += 0.1) {
      for (let gy = 0.2; gy <= 0.8; gy += 0.1) {
        gl.readPixels(
          Math.floor(width * gx),
          Math.floor(height * gy),
          1,
          1,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          pixel,
        );
        total += 1;
        if (pixel[0] + pixel[1] + pixel[2] + pixel[3] > 12) lit += 1;
      }
    }

    return { lit, total, width, height };
  },
};

document.querySelectorAll("[data-source]").forEach((button) => {
  button.addEventListener("click", () => {
    state.source = button.dataset.source;
    updateSourceButtons();
    if (state.source === "camera") startCamera();
  });
});

document.querySelectorAll("[data-shape]").forEach((button) => {
  button.addEventListener("click", () => {
    state.shape = button.dataset.shape;
    state.gestureShape = null;
    state.gestureCandidate = null;
    state.gestureCandidateSince = 0;
    setEffectShape(state.shape);
    document.querySelectorAll("[data-shape]").forEach((item) => {
      item.classList.toggle("active", item === button);
    });
  });
});

document.querySelectorAll("[data-palette]").forEach((button) => {
  button.addEventListener("click", () => {
    state.palette = button.dataset.palette;
    document.querySelectorAll("[data-palette]").forEach((item) => {
      item.classList.toggle("active", item === button);
    });
    applyPalette();
  });
});

panelToggle.addEventListener("click", () => {
  const collapsed = controlPanel.classList.toggle("is-collapsed");
  panelToggle.title = collapsed ? "显示面板" : "隐藏面板";
  panelToggle.setAttribute("aria-label", collapsed ? "显示面板" : "隐藏面板");
});

cameraToggle.addEventListener("click", () => {
  state.source = "camera";
  updateSourceButtons();
  startCamera();
});

window.addEventListener("resize", resize);

document.body.dataset.source = state.source;
resize();
rebuildParticleTarget(state.shape, true);
animate();
