var handPose = globalThis.handPose ?? null;
var video = globalThis.video ?? null;
var mirrorBuffer = globalThis.mirrorBuffer ?? null;
var handLocal = globalThis.handLocal ?? [];
var hueValue = globalThis.hueValue ?? 0;

// Fade ON by default so trails clear out and keep the canvas uncluttered (Spacebar toggles)
var spacebarIsPressed = globalThis.spacebarIsPressed ?? true;
var mIsPressed = globalThis.mIsPressed ?? false;
var autoMicAttempted = globalThis.autoMicAttempted ?? false;

// Web Audio API mic analyzer for beat & pitch
var micCtx = globalThis.micCtx ?? null;
var micStream = globalThis.micStream ?? null;
var micAnalyser = globalThis.micAnalyser ?? null;
var timeData = globalThis.timeData ?? null;
var freqData = globalThis.freqData ?? null;

// Beat & pitch tracking state
var energyHistory = globalThis.energyHistory ?? 0;
var beatPulse = globalThis.beatPulse ?? 0;
var lastBeatMs = globalThis.lastBeatMs ?? 0;
var smoothedPitch = globalThis.smoothedPitch ?? 0.5;

// Adjust Settings:
var bminSense = -0.03;
var bmaxSense = 0;
var bminSize = 12;
var bmaxSize = 54;

var FADE_ALPHA = 11;        // 5 = long slow fade, 11 = balanced trail, 20+ = quick fade
var BEAT_RATIO = 1.25;      // lower = catches more beats in quieter speaker playback; higher = only strong hits
var BEAT_COOLDOWN_MS = 135; // minimum ms between beat triggers
var BEAT_SIZE_BOOST = 22;   // extra circle diameter at peak of a beat pulse

// On-canvas Sound button bounds (top-left, clear of the bottom-left meters)
function getSoundButtonRect() {
  return { x: 46, y: 14, w: 148, h: 32 };
}

function isPointInRect(px, py, r) {
  return px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
}

async function setup() {
  createCanvas(windowWidth, windowHeight);
  background(0);

  mirrorBuffer = createGraphics(windowWidth, windowHeight);

  handPose = await ml5.handPose();

  video = createCapture(VIDEO);
  video.size(windowWidth, windowHeight);
  video.hide();

  handPose.detectStart(video, handTrack);

  // Try starting the mic right away (works if mic permission is already granted & allowed)
  if (!autoMicAttempted && !mIsPressed) {
    autoMicAttempted = true;
    await toggleMic();
  }
}

async function toggleMic() {
  if (!mIsPressed) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!micCtx) {
        micCtx = new AudioCtx();
      }
      if (micCtx.state === 'suspended') {
        await micCtx.resume();
      }

      micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false
        }
      });
      const source = micCtx.createMediaStreamSource(micStream);

      micAnalyser = micCtx.createAnalyser();
      micAnalyser.fftSize = 1024;
      micAnalyser.smoothingTimeConstant = 0.45;

      timeData = new Uint8Array(micAnalyser.fftSize);
      freqData = new Uint8Array(micAnalyser.frequencyBinCount);

      source.connect(micAnalyser);

      mIsPressed = true;
      print('Mic ON! (Listening for beat & pitch)');
    } catch (err) {
      print('Mic waiting for interaction / error:', err);
    }
  } else {
    if (micStream) {
      micStream.getTracks().forEach((track) => track.stop());
      micStream = null;
    }
    if (micCtx) {
      await micCtx.close();
      micCtx = null;
    }
    micAnalyser = null;
    timeData = null;
    freqData = null;
    beatPulse = 0;
    smoothedPitch = 0.5;
    mIsPressed = false;
    print('Mic OFF!');
  }
}

function analyzeBeatAndPitch() {
  if (!mIsPressed || !micAnalyser || !timeData || !freqData) {
    beatPulse = max(0, beatPulse - 0.09);
    return { beat: beatPulse, pitch: smoothedPitch };
  }

  micAnalyser.getByteTimeDomainData(timeData);
  micAnalyser.getByteFrequencyData(freqData);

  // 1. Short-window energy for beat onset detection
  let sumSq = 0;
  for (let i = 0; i < timeData.length; i++) {
    const norm = (timeData[i] - 128) / 128;
    sumSq += norm * norm;
  }
  const instantEnergy = Math.sqrt(sumSq / timeData.length);

  energyHistory = lerp(energyHistory, instantEnergy, 0.08);
  const now = millis();

  if (
    instantEnergy > 0.0035 &&
    instantEnergy > energyHistory * BEAT_RATIO &&
    now - lastBeatMs > BEAT_COOLDOWN_MS
  ) {
    beatPulse = 1.0;
    lastBeatMs = now;
  } else {
    beatPulse = max(0, beatPulse - 0.09);
  }

  // 2. Spectral centroid for pitch height (0 = low/warm bass, 1 = high/bright treble)
  let weightedSum = 0;
  let magSum = 0;
  const maxBin = Math.min(freqData.length - 1, Math.floor(freqData.length * 0.65));

  for (let bin = 1; bin <= maxBin; bin++) {
    const mag = freqData[bin];
    if (mag > 18) {
      weightedSum += bin * mag;
      magSum += mag;
    }
  }

  if (magSum > 0) {
    const centroidBin = weightedSum / magSum;
    const rawPitch = constrain(map(centroidBin, 6, 95, 0, 1), 0, 1);
    smoothedPitch = lerp(smoothedPitch, rawPitch, 0.25);
  }

  return { beat: beatPulse, pitch: smoothedPitch };
}

// Maps pitch (0..1) across vivid non-green hues:
// Low (0.0) -> Warm Coral/Orange (12°) -> Mid (0.5) -> Violet/Magenta (295°) -> High (1.0) -> Sky/Cyan (195°)
function pitchToBaseHue(p) {
  if (p < 0.5) {
    // Wrap 12 -> 295 smoothly across the red/magenta side (372 -> 295)
    return lerp(372, 295, p * 2) % 360;
  }
  return lerp(295, 195, (p - 0.5) * 2) % 360;
}

function drawSoundButton() {
  const btn = getSoundButtonRect();
  const hovered = isPointInRect(mouseX, mouseY, btn);

  colorMode(RGB);
  push();
  if (mIsPressed) {
    fill(hovered ? color(40, 185, 130, 235) : color(25, 150, 105, 215));
    stroke(120, 255, 200, 220);
  } else {
    fill(hovered ? color(75, 75, 90, 235) : color(45, 45, 55, 210));
    stroke(180, 180, 195, 170);
  }
  strokeWeight(1.5);
  rect(btn.x, btn.y, btn.w, btn.h, 16);

  noStroke();
  fill(mIsPressed ? color(130, 255, 195) : color(255, 110, 110));
  circle(btn.x + 16, btn.y + btn.h / 2, 9);

  fill(255);
  textAlign(LEFT, CENTER);
  textSize(12);
  text(mIsPressed ? 'Sound Detect: ON' : 'Enable Sound (M)', btn.x + 28, btn.y + btn.h / 2 + 0.5);
  pop();
}

function draw() {
  if (!video || !mirrorBuffer) return;

  // Mirroring the video
  mirrorBuffer.push();
  mirrorBuffer.translate(mirrorBuffer.width, 0);
  mirrorBuffer.scale(-1, 1);
  mirrorBuffer.image(video, 0, 0, mirrorBuffer.width, mirrorBuffer.height);
  mirrorBuffer.pop();

  // Gradual fade so earlier circles dissolve and keep the canvas clean
  colorMode(RGB);
  background(0, 0, 0, spacebarIsPressed ? FADE_ALPHA : 0);

  const { beat, pitch } = analyzeBeatAndPitch();

  colorMode(HSB, 360, 100, 100);
  hueValue = (hueValue + 0.4 + beat * 24) % 360;

  const basePitchHue = pitchToBaseHue(pitch);
  const pitchScale = lerp(1.38, 0.66, pitch);

  for (let i = 0; i < handLocal.length; i++) {
    let hand = handLocal[i];
    let sumZ = 0;

    if (hand.keypoints3D && hand.keypoints3D.length > 0) {
      for (let k = 0; k < hand.keypoints3D.length; k++) {
        sumZ += hand.keypoints3D[k].z;
      }
    }
    let avgZ =
      hand.keypoints3D && hand.keypoints3D.length > 0
        ? sumZ / hand.keypoints3D.length
        : -0.015;

    for (let j = 0; j < hand.keypoints.length; j++) {
      let keypoint = hand.keypoints[j];
      let mirroredX = width - keypoint.x;

      let depthSize = map(avgZ, bminSense, bmaxSense, bminSize, bmaxSize, true);
      let circleSize = depthSize * pitchScale + beat * BEAT_SIZE_BOOST;

      // Combine pitch hue with evolving song-flow drift so colors shift richly over time
      let flowOffset = sin(hueValue * (PI / 180)) * 45 + (beat * 18);
      let finalHue = (basePitchHue + flowOffset) % 360;
      if (finalHue < 0) finalHue += 360;

      let sat = constrain(lerp(92, 68, pitch) + beat * 10, 0, 100);
      let bri = constrain(lerp(72, 100, pitch) + beat * 28, 40, 100);

      noStroke();
      fill(finalHue, sat, bri);
      circle(mirroredX, keypoint.y, circleSize);

      // Soft, clean outer ring that pops with each beat without harsh neon contrast
      if (beat > 0.18) {
        noFill();
        let softRingHue = (finalHue + 35) % 360;
        stroke(softRingHue, 52, 95, map(beat, 0.18, 1.0, 35, 195));
        strokeWeight(map(beat, 0.18, 1.0, 1.5, 3.2));
        circle(mirroredX, keypoint.y, circleSize + beat * 36);
      }
    }
  }

  // Clearer HUD on left: Pitch meter + Beat pulse bar
  colorMode(HSB, 360, 100, 100);
  noStroke();
  fill(15, 90, 90);
  rect(8, height - 20, 10, 12);
  fill(195, 85, 98);
  rect(8, height - 118, 10, 12);
  fill(0, 0, 35);
  rect(10, height - 106, 6, 86);

  let markerY = height - 16 - pitch * 94;
  fill(pitchToBaseHue(pitch), 90, 100);
  stroke(0, 0, 100);
  strokeWeight(1.5);
  circle(13, markerY, 13);

  noStroke();
  fill(52, 80, 95);
  let barHeight = constrain(beat * 100, 0, 100);
  rect(26, height - barHeight, 10, barHeight);

  // On-canvas Sound Detect toggle button
  drawSoundButton();
}

function handTrack(results) {
  handLocal = results || [];
}

async function mousePressed() {
  const btn = getSoundButtonRect();
  if (isPointInRect(mouseX, mouseY, btn)) {
    await toggleMic();
  }
}

async function keyPressed() {
  if (key === ' ') {
    spacebarIsPressed = !spacebarIsPressed;
    print('Fade', spacebarIsPressed ? 'ON!' : 'OFF!');
  }

  if (key === 'm' || key === 'M') {
    await toggleMic();
  }
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
  if (video) video.size(windowWidth, windowHeight);
  mirrorBuffer = createGraphics(windowWidth, windowHeight);
}