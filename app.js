const MODEL_URL = "./model/";
const GAUGE_CIRCUMFERENCE = 2 * Math.PI * 26;
const CAPTURE_SIZE = 400;

let model = null;
let mediaStream = null;
let videoEl = null;
let canvasEl = null;
let canvasCtx = null;
let rafId = null;
let isRunning = false;
let isBusy = false;
let isFrontCamera = true;
let currentDeviceId = null;
let frameCount = 0;
let lastFpsTime = 0;

const webcamContainer = document.getElementById("webcam-container");
const resultBox = document.getElementById("result-box");
const resultLabel = document.getElementById("result-label");
const resultSub = document.getElementById("result-sub");
const resultPercent = document.getElementById("result-percent");
const gaugeFill = document.getElementById("gauge-fill");
const barsContainer = document.getElementById("bars-container");
const statusText = document.getElementById("status-text");

const hudLiveText = document.getElementById("hud-live-text");
const hudCamText = document.getElementById("hud-cam-text");
const hudFps = document.getElementById("hud-fps");

const btnStart = document.getElementById("btn-start");
const btnSwitch = document.getElementById("btn-switch");
const btnStop = document.getElementById("btn-stop");

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function setStatus(message) {
  statusText.textContent = message;
}

function setVisualState(state, isLive) {
  document.body.dataset.state = state;
  document.body.classList.toggle("is-live", Boolean(isLive));

  if (isLive) {
    hudLiveText.textContent = "กำลังคัดกรอง";
  } else if (state === "loading") {
    hudLiveText.textContent = "กำลังเชื่อมต่อ";
  } else if (state === "error") {
    hudLiveText.textContent = "ระบบขัดข้อง";
  } else {
    hudLiveText.textContent = "พร้อมใช้งาน";
  }
}

function updateCamBadge() {
  hudCamText.textContent = isFrontCamera ? "กล้องหน้า" : "กล้องหลัง";
}

function setGauge(probability) {
  const clamped = Math.max(0, Math.min(1, Number(probability) || 0));
  gaugeFill.style.strokeDashoffset = (
    GAUGE_CIRCUMFERENCE * (1 - clamped)
  ).toFixed(2);
}

function updateButtons() {
  btnStart.disabled = isRunning || isBusy;
  btnSwitch.disabled = !isRunning || isBusy;
  btnStop.disabled = !isRunning || isBusy;
}

function classifyName(rawName) {
  const upper = rawName.trim().toUpperCase();
  if (
    (upper.includes("NO") && upper.includes("MASK")) ||
    upper.includes("WITHOUT") ||
    upper.includes("UNMASK") ||
    (upper.includes("ไม่") &&
      (upper.includes("ใส่") ||
        upper.includes("สวม") ||
        upper.includes("หน้ากาก") ||
        upper.includes("แมส")))
  ) {
    return {
      text: "NO MASK",
      sub: "กรุณาสวมหน้ากากอนามัยก่อนเข้าพื้นที่",
      key: "nomask",
    };
  }
  if (
    upper.includes("MASK") ||
    upper.includes("ใส่") ||
    upper.includes("สวม") ||
    upper.includes("หน้ากาก") ||
    upper.includes("แมส")
  ) {
    return {
      text: "MASK",
      sub: "ผ่านเกณฑ์ • สวมหน้ากากอนามัยแล้ว",
      key: "mask",
    };
  }
  return {
    text: upper,
    sub: "ผลลัพธ์จากการจำแนกคลาส",
    key: "mask",
  };
}

function renderBars(predictions, bestIndex) {
  if (barsContainer.children.length !== predictions.length) {
    barsContainer.textContent = "";
    predictions.forEach((pred) => {
      const info = classifyName(pred.className);
      const row = document.createElement("div");
      row.className = "bar-row";
      row.dataset.key = info.key;

      const meta = document.createElement("div");
      meta.className = "bar-meta";

      const nameEl = document.createElement("span");
      nameEl.className = "bar-name";

      const dotEl = document.createElement("span");
      dotEl.className = "bar-dot";

      const labelEl = document.createElement("span");
      labelEl.textContent = info.text;

      nameEl.appendChild(dotEl);
      nameEl.appendChild(labelEl);

      const pctEl = document.createElement("span");
      pctEl.className = "bar-pct";
      pctEl.textContent = "0.0%";

      meta.appendChild(nameEl);
      meta.appendChild(pctEl);

      const track = document.createElement("div");
      track.className = "bar-track";

      const fill = document.createElement("div");
      fill.className = `bar-fill ${info.key}`;
      fill.style.width = "0%";

      track.appendChild(fill);
      row.appendChild(meta);
      row.appendChild(track);
      barsContainer.appendChild(row);
    });
  }

  predictions.forEach((pred, index) => {
    const prob = Math.max(0, Math.min(1, Number(pred.probability) || 0));
    const pct = (prob * 100).toFixed(1);
    const row = barsContainer.children[index];
    row.classList.toggle("is-leading", index === bestIndex);
    row.querySelector(".bar-pct").textContent = `${pct}%`;
    row.querySelector(".bar-fill").style.width = `${pct}%`;
  });
}

function resetBars() {
  Array.from(barsContainer.children).forEach((row) => {
    row.classList.remove("is-leading");
    row.querySelector(".bar-pct").textContent = "0.0%";
    row.querySelector(".bar-fill").style.width = "0%";
  });
}

function stopMediaStream() {
  if (mediaStream) {
    mediaStream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch (_) {}
    });
    mediaStream = null;
  }
  if (videoEl) {
    try {
      videoEl.pause();
    } catch (_) {}
    videoEl.srcObject = null;
  }
}

function stopStreamTracks(stream) {
  if (!stream) return;
  stream.getTracks().forEach((track) => {
    try {
      track.stop();
    } catch (_) {}
  });
}

async function requestStream(constraints) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error("เบราว์เซอร์ไม่รองรับการใช้งานกล้อง");
  }
  return navigator.mediaDevices.getUserMedia(constraints);
}

async function pickOtherVideoDevice(targetFacing, previousDeviceId) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
    return null;
  }
  const devices = await navigator.mediaDevices.enumerateDevices();
  const videoInputs = devices.filter((d) => d.kind === "videoinput");

  if (videoInputs.length <= 1) {
    const err = new Error("SINGLE_CAMERA");
    err.code = "SINGLE_CAMERA";
    throw err;
  }

  const others = videoInputs.filter(
    (d) => !previousDeviceId || d.deviceId !== previousDeviceId
  );
  if (!others.length) {
    const err = new Error("SINGLE_CAMERA");
    err.code = "SINGLE_CAMERA";
    throw err;
  }

  const rearRegex = /back|rear|environment|world|หลัง/i;
  const frontRegex = /front|user|selfie|facetime|face|หน้า/i;
  const targetRegex = targetFacing === "environment" ? rearRegex : frontRegex;

  const matchedAll = others.filter((d) => targetRegex.test(d.label || ""));
  if (matchedAll.length) {
    const primary = matchedAll.find(
      (d) => !/ultra|macro|depth|tele|ir\b/i.test(d.label || "")
    );
    return primary || matchedAll[0];
  }

  const currentIdx = videoInputs.findIndex(
    (d) => d.deviceId === previousDeviceId
  );
  if (currentIdx >= 0) {
    return videoInputs[(currentIdx + 1) % videoInputs.length];
  }
  return others[0];
}

function getStreamDeviceId(stream) {
  const track = stream && stream.getVideoTracks()[0];
  if (!track || typeof track.getSettings !== "function") return null;
  return track.getSettings().deviceId || null;
}

async function tryExactFacingStream(targetFacing, strictSwitch, previousDeviceId) {
  const attempts = [
    {
      video: {
        facingMode: { exact: targetFacing },
        width: { ideal: 640 },
        height: { ideal: 640 },
      },
      audio: false,
    },
    {
      video: {
        facingMode: { exact: targetFacing },
      },
      audio: false,
    },
  ];

  for (const constraints of attempts) {
    try {
      const stream = await requestStream(constraints);
      const deviceId = getStreamDeviceId(stream);
      if (
        strictSwitch &&
        previousDeviceId &&
        deviceId &&
        deviceId === previousDeviceId
      ) {
        stopStreamTracks(stream);
        continue;
      }
      return stream;
    } catch (_) {
      // Try next fallback strategy
    }
  }
  return null;
}

async function tryDeviceIdStream(deviceId) {
  const attempts = [
    {
      video: {
        deviceId: { exact: deviceId },
        width: { ideal: 640 },
        height: { ideal: 640 },
      },
      audio: false,
    },
    {
      video: {
        deviceId: { exact: deviceId },
      },
      audio: false,
    },
  ];

  let lastErr = null;
  for (const constraints of attempts) {
    try {
      return await requestStream(constraints);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("เปิดกล้องจาก deviceId ไม่สำเร็จ");
}

function ensureCameraElements() {
  if (!canvasEl) {
    canvasEl = document.createElement("canvas");
    canvasEl.width = CAPTURE_SIZE;
    canvasEl.height = CAPTURE_SIZE;
    canvasCtx = canvasEl.getContext("2d");
  }
  if (!videoEl) {
    videoEl = document.createElement("video");
    videoEl.setAttribute("playsinline", "true");
    videoEl.setAttribute("webkit-playsinline", "true");
    videoEl.setAttribute("muted", "true");
    videoEl.setAttribute("autoplay", "true");
    videoEl.muted = true;
    videoEl.style.cssText =
      "position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;z-index:-1;";
  }
  if (!webcamContainer.contains(canvasEl) || !webcamContainer.contains(videoEl)) {
    webcamContainer.textContent = "";
    webcamContainer.appendChild(videoEl);
    webcamContainer.appendChild(canvasEl);
  }
}

async function waitForVideoReady(video) {
  if (video.readyState < 1) {
    await new Promise((resolve, reject) => {
      const onLoaded = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error("โหลดสตรีมวิดีโอไม่สำเร็จ"));
      };
      const cleanup = () => {
        video.removeEventListener("loadedmetadata", onLoaded);
        video.removeEventListener("error", onError);
      };
      video.addEventListener("loadedmetadata", onLoaded);
      video.addEventListener("error", onError);
    });
  }

  await video.play();

  const deadline = performance.now() + 1500;
  while (
    (video.videoWidth === 0 || video.videoHeight === 0) &&
    performance.now() < deadline
  ) {
    await wait(30);
  }
}

function drawVideoFrame() {
  if (
    !videoEl ||
    !canvasCtx ||
    !canvasEl ||
    videoEl.readyState < 2 ||
    !videoEl.videoWidth ||
    !videoEl.videoHeight
  ) {
    return false;
  }

  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  const size = Math.min(vw, vh);
  const sx = (vw - size) / 2;
  const sy = (vh - size) / 2;

  canvasCtx.save();
  if (isFrontCamera) {
    canvasCtx.translate(canvasEl.width, 0);
    canvasCtx.scale(-1, 1);
  }
  canvasCtx.drawImage(
    videoEl,
    sx,
    sy,
    size,
    size,
    0,
    0,
    canvasEl.width,
    canvasEl.height
  );
  canvasCtx.restore();
  return true;
}

async function ensureModelLoaded() {
  if (model) return;
  setStatus("กำลังเตรียมระบบคัดกรอง...");
  model = await tmImage.load(
    `${MODEL_URL}model.json`,
    `${MODEL_URL}metadata.json`
  );
}

async function openCamera({
  targetFront = isFrontCamera,
  strictSwitch = false,
  previousDeviceId = null,
} = {}) {
  const targetFacing = targetFront ? "user" : "environment";
  const hadActiveStream = Boolean(mediaStream);

  stopMediaStream();
  if (hadActiveStream) {
    await wait(200);
  }

  let stream = await tryExactFacingStream(
    targetFacing,
    strictSwitch,
    previousDeviceId
  );

  if (!stream) {
    try {
      const otherDevice = await pickOtherVideoDevice(
        targetFacing,
        previousDeviceId
      );
      if (otherDevice) {
        stream = await tryDeviceIdStream(otherDevice.deviceId);
      }
    } catch (err) {
      if (strictSwitch) {
        throw err;
      }
    }
  }

  if (!stream && !strictSwitch) {
    try {
      stream = await requestStream({
        video: { facingMode: targetFacing },
        audio: false,
      });
    } catch (_) {
      stream = await requestStream({ video: true, audio: false });
    }
  }

  if (!stream) {
    const err = new Error("SWITCH_FAILED");
    err.code = "SWITCH_FAILED";
    throw err;
  }

  mediaStream = stream;
  const track = stream.getVideoTracks()[0];
  const settings =
    track && typeof track.getSettings === "function"
      ? track.getSettings()
      : {};
  const label = (track && track.label) || "";

  currentDeviceId = settings.deviceId || null;

  if (settings.facingMode === "user") {
    isFrontCamera = true;
  } else if (settings.facingMode === "environment") {
    isFrontCamera = false;
  } else if (/back|rear|environment|world|หลัง/i.test(label)) {
    isFrontCamera = false;
  } else if (/front|user|selfie|facetime|face|หน้า/i.test(label)) {
    isFrontCamera = true;
  } else {
    isFrontCamera = targetFront;
  }

  ensureCameraElements();
  videoEl.srcObject = stream;
  await waitForVideoReady(videoEl);
  drawVideoFrame();
  updateCamBadge();
}

async function predict() {
  if (!model || !canvasEl || !isRunning) return;
  const predictions = await model.predict(canvasEl);
  if (!predictions.length || !isRunning) return;

  let bestIndex = 0;
  for (let i = 1; i < predictions.length; i++) {
    if (predictions[i].probability > predictions[bestIndex].probability) {
      bestIndex = i;
    }
  }

  const best = predictions[bestIndex];
  const prob = Math.max(0, Math.min(1, Number(best.probability) || 0));
  const info = classifyName(best.className);
  const pct = (prob * 100).toFixed(1);

  resultLabel.textContent = info.text;
  resultSub.textContent = info.sub;
  resultPercent.textContent = `${pct}%`;
  setGauge(prob);

  const isNoMask = info.key === "nomask";
  resultBox.className = isNoMask
    ? "result-box status-nomask"
    : "result-box status-mask";
  setVisualState(isNoMask ? "nomask" : "mask", true);

  renderBars(predictions, bestIndex);
}

async function loop() {
  if (!isRunning || !canvasEl) return;
  const hasFrame = drawVideoFrame();
  if (hasFrame) {
    await predict();
    frameCount++;
    const now = performance.now();
    if (now - lastFpsTime >= 600) {
      const fps = Math.round((frameCount * 1000) / (now - lastFpsTime));
      hudFps.textContent = `${fps} FPS`;
      frameCount = 0;
      lastFpsTime = now;
    }
  }

  if (isRunning) {
    rafId = window.requestAnimationFrame(loop);
  }
}

async function startApp() {
  if (isBusy || isRunning) return;
  isBusy = true;
  setVisualState("loading", false);
  updateButtons();

  try {
    await ensureModelLoaded();
    setStatus("กำลังเชื่อมต่อกล้องคัดกรอง...");
    await openCamera({ targetFront: isFrontCamera, strictSwitch: false });
    isRunning = true;
    frameCount = 0;
    lastFpsTime = performance.now();
    setVisualState("idle", true);
    setStatus("");
    loop();
  } catch (err) {
    isRunning = false;
    stopMediaStream();
    hudFps.textContent = "-- FPS";
    setVisualState("error", false);
    setStatus(
      "ไม่สามารถโหลดโมเดลหรือเปิดกล้องได้ กรุณาตรวจสอบสิทธิ์กล้องและไฟล์ใน model/"
    );
    console.error(err);
  } finally {
    isBusy = false;
    updateButtons();
  }
}

async function switchCamera() {
  if (isBusy || !isRunning) return;
  isBusy = true;
  isRunning = false;
  if (rafId) {
    window.cancelAnimationFrame(rafId);
    rafId = null;
  }
  setVisualState("loading", false);
  hudFps.textContent = "-- FPS";
  updateButtons();

  const previousMode = isFrontCamera;
  const previousDeviceId = currentDeviceId;
  const targetFront = !previousMode;
  setStatus("กำลังสลับกล้อง...");

  try {
    await openCamera({
      targetFront,
      strictSwitch: true,
      previousDeviceId,
    });
    isRunning = true;
    frameCount = 0;
    lastFpsTime = performance.now();
    setVisualState("idle", true);
    setStatus("");
    loop();
  } catch (err) {
    isFrontCamera = previousMode;
    try {
      await openCamera({
        targetFront: previousMode,
        strictSwitch: false,
      });
      isRunning = true;
      frameCount = 0;
      lastFpsTime = performance.now();
      setVisualState("idle", true);
      setStatus(
        err && err.code === "SINGLE_CAMERA"
          ? "อุปกรณ์นี้มีกล้องเพียงตัวเดียว ไม่สามารถสลับหน้า-หลังได้"
          : "ไม่สามารถสลับไปยังกล้องอีกฝั่งได้"
      );
      loop();
    } catch (innerErr) {
      stopMediaStream();
      setVisualState("error", false);
      setStatus("เปิดกล้องไม่สำเร็จ กรุณากดเริ่มตรวจจับใหม่");
      console.error(innerErr);
    }
    console.error(err);
  } finally {
    isBusy = false;
    updateButtons();
  }
}

function stopApp() {
  isRunning = false;
  if (rafId) {
    window.cancelAnimationFrame(rafId);
    rafId = null;
  }
  stopMediaStream();
  videoEl = null;
  canvasEl = null;
  canvasCtx = null;
  currentDeviceId = null;

  webcamContainer.textContent = "";
  resultBox.className = "result-box status-idle";
  resultLabel.textContent = "หยุดพักการคัดกรอง";
  resultSub.textContent = "กดเริ่มตรวจจับเพื่อคัดกรองต่อ";
  resultPercent.textContent = "--%";
  hudFps.textContent = "-- FPS";
  setGauge(0);
  resetBars();
  setVisualState("idle", false);
  setStatus("");
  updateButtons();
}

btnStart.addEventListener("click", startApp);
btnSwitch.addEventListener("click", switchCamera);
btnStop.addEventListener("click", stopApp);

setGauge(0);
updateCamBadge();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}