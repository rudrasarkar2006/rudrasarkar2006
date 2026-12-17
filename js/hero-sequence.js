/* ==========================================================================
   Hero Scroll-Scrubbed 118-Frame Sequence Engine (Home Page Only)
   Preserves smooth scroll timing, framing, and narrative beats with crisper rendering.
   ========================================================================== */
(() => {
  'use strict';

  const canvas = document.getElementById('sequence-canvas');
  const heroTrack = document.getElementById('hero');
  if (!canvas || !heroTrack) return;

  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return;

  const TOTAL_FRAMES = 118;
  const FRAME_PATH = (index) =>
    `assets/frames/ezgif-frame-${String(index).padStart(3, '0')}.jpg`;

  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const saveDataMode = Boolean(navigator.connection && navigator.connection.saveData);

  const loaderPill = document.getElementById('sequence-loader');
  const loaderPercent = document.getElementById('loader-percent');
  const loaderBar = document.getElementById('loader-bar');

  const railFill = document.getElementById('hero-rail-fill');
  const frameCounter = document.getElementById('hero-frame-counter');
  const beatIntro = document.getElementById('beat-intro');
  const beatMid = document.getElementById('beat-mid');
  const beatReveal = document.getElementById('beat-reveal');
  const scrollCue = document.getElementById('scroll-cue');

  // --------------------------------------------------------------------------
  // 1. Frame Preloader (Preserved anchor-first + batch decoding)
  // --------------------------------------------------------------------------
  const frames = new Array(TOTAL_FRAMES);
  let loadedCount = 0;
  let lastDrawnKey = '';
  const targetTotalToLoad = saveDataMode ? 5 : TOTAL_FRAMES;

  function updateLoaderUI() {
    const pct = Math.min(100, Math.round((loadedCount / targetTotalToLoad) * 100));
    if (loaderPercent) loaderPercent.textContent = `${pct}%`;
    if (loaderBar) loaderBar.style.width = `${pct}%`;
    if (loadedCount >= targetTotalToLoad && loaderPill) {
      loaderPill.classList.add('is-hidden');
      setTimeout(() => {
        loaderPill.style.display = 'none';
      }, 450);
    }
  }

  function loadSingleFrame(index) {
    return new Promise((resolve) => {
      const img = new Image();
      img.decoding = 'async';
      img.src = FRAME_PATH(index + 1);

      const markReady = () => {
        frames[index] = { img, ready: true };
        loadedCount++;
        updateLoaderUI();
        if (index === 0 || (prefersReducedMotion && index === TOTAL_FRAMES - 1)) {
          drawSequenceFrame(currentFrame, true);
        }
        resolve();
      };

      img.onload = () => {
        if (typeof img.decode === 'function') {
          img.decode().then(markReady).catch(markReady);
        } else {
          markReady();
        }
      };

      img.onerror = () => {
        frames[index] = { img: null, ready: false };
        loadedCount++;
        updateLoaderUI();
        resolve();
      };
    });
  }

  async function preloadAllFrames() {
    if (prefersReducedMotion) {
      await loadSingleFrame(TOTAL_FRAMES - 1);
      loadedCount = targetTotalToLoad;
      updateLoaderUI();
      return;
    }

    await loadSingleFrame(0);

    const anchors = [29, 59, 89, 117];
    await Promise.all(anchors.map((i) => loadSingleFrame(i)));

    if (saveDataMode) return;

    const remaining = [];
    for (let i = 1; i < TOTAL_FRAMES; i++) {
      if (!anchors.includes(i)) remaining.push(i);
    }

    const batchSize = 12;
    for (let i = 0; i < remaining.length; i += batchSize) {
      const batch = remaining.slice(i, i + batchSize);
      await Promise.all(batch.map((idx) => loadSingleFrame(idx)));
    }
  }

  // --------------------------------------------------------------------------
  // 2. High-Clarity DPR Cover Renderer (Zero ghosting when settled)
  // --------------------------------------------------------------------------
  let viewportW = 0;
  let viewportH = 0;
  let dpr = 1;

  function resizeCanvas() {
    dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    viewportW = window.innerWidth;
    viewportH = window.innerHeight;
    canvas.width = Math.round(viewportW * dpr);
    canvas.height = Math.round(viewportH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    lastDrawnKey = '';
    drawSequenceFrame(currentFrame, true);
  }

  function findNearestReadyFrame(targetIdx) {
    if (frames[targetIdx]?.ready) return targetIdx;
    for (let offset = 1; offset < TOTAL_FRAMES; offset++) {
      if (targetIdx - offset >= 0 && frames[targetIdx - offset]?.ready) {
        return targetIdx - offset;
      }
      if (targetIdx + offset < TOTAL_FRAMES && frames[targetIdx + offset]?.ready) {
        return targetIdx + offset;
      }
    }
    return -1;
  }

  function drawCoverImage(img, alpha = 1) {
    if (!img || !img.naturalWidth) return;
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    const scale = Math.max(viewportW / iw, viewportH / ih);
    const drawW = iw * scale;
    const drawH = ih * scale;
    const offsetX = (viewportW - drawW) * 0.5;
    const offsetY = (viewportH - drawH) * 0.34;

    ctx.globalAlpha = alpha;
    ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
  }

  function drawSequenceFrame(frameFloat, force = false) {
    if (!viewportW || !viewportH) return;

    const clamped = Math.max(0, Math.min(TOTAL_FRAMES - 1, frameFloat));
    const settled = Math.abs(targetFrame - currentFrame) < 0.08;
    const idx0 = settled ? Math.round(clamped) : Math.floor(clamped);
    const idx1 = Math.min(idx0 + 1, TOTAL_FRAMES - 1);
    const frac = settled ? 0 : clamped - idx0;

    // Snap resting frames to exact single whole frames to prevent double-exposure softness
    const useBlend = !prefersReducedMotion && !settled && frac > 0.06 && frac < 0.94 && idx1 !== idx0 && frames[idx1]?.ready;
    const key = `${idx0}:${useBlend ? frac.toFixed(2) : '0'}:${viewportW}x${viewportH}`;
    if (!force && key === lastDrawnKey) return;
    lastDrawnKey = key;

    const ready0 = findNearestReadyFrame(idx0);
    if (ready0 === -1) return;

    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#070609';
    ctx.fillRect(0, 0, viewportW, viewportH);

    drawCoverImage(frames[ready0].img, 1);

    if (useBlend) {
      drawCoverImage(frames[idx1].img, frac);
      ctx.globalAlpha = 1;
    }
  }

  // --------------------------------------------------------------------------
  // 3. Choreographed Hero Beats (Preserved timing & smoothstep)
  // --------------------------------------------------------------------------
  function clamp01(v) {
    return Math.max(0, Math.min(1, v));
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp01((x - edge0) / (edge1 - edge0));
    return t * t * (3 - 2 * t);
  }

  function windowOpacity(p, inStart, inEnd, outStart, outEnd) {
    if (p <= inStart || p >= outEnd) return 0;
    if (p < inEnd) return smoothstep(inStart, inEnd, p);
    if (p > outStart) return 1 - smoothstep(outStart, outEnd, p);
    return 1;
  }

  function updateHeroNarrative(progress) {
    if (railFill) {
      railFill.style.height = `${(progress * 100).toFixed(2)}%`;
    }

    if (frameCounter) {
      const displayIdx = Math.min(TOTAL_FRAMES, Math.max(1, Math.round(progress * (TOTAL_FRAMES - 1)) + 1));
      frameCounter.textContent = `${String(displayIdx).padStart(3, '0')} / ${TOTAL_FRAMES}`;
    }

    if (scrollCue) {
      const cueAlpha = 1 - smoothstep(0.02, 0.14, progress);
      scrollCue.style.opacity = cueAlpha.toFixed(3);
      scrollCue.style.transform = `translate3d(-50%, ${(1 - cueAlpha) * 12}px, 0)`;
    }

    if (beatIntro) {
      const op = progress < 0.18 ? 1 : 1 - smoothstep(0.18, 0.28, progress);
      const lift = smoothstep(0.18, 0.28, progress) * -28;
      beatIntro.style.opacity = op.toFixed(3);
      beatIntro.style.transform = `translate3d(0, ${lift.toFixed(1)}px, 0)`;
      beatIntro.classList.toggle('is-interactive', op > 0.2);
    }

    if (beatMid) {
      const op = windowOpacity(progress, 0.28, 0.37, 0.54, 0.63);
      const shiftY = (1 - smoothstep(0.28, 0.37, progress)) * 18 - smoothstep(0.54, 0.63, progress) * 18;
      beatMid.style.opacity = op.toFixed(3);
      beatMid.style.transform = `translate3d(0, ${shiftY.toFixed(1)}px, 0)`;
    }

    if (beatReveal) {
      const op = windowOpacity(progress, 0.63, 0.74, 0.94, 1.01);
      const shiftY = (1 - smoothstep(0.63, 0.74, progress)) * 22;
      beatReveal.style.opacity = op.toFixed(3);
      beatReveal.style.transform = `translate3d(0, ${shiftY.toFixed(1)}px, 0)`;
      beatReveal.classList.toggle('is-interactive', op > 0.2);
    }
  }

  // --------------------------------------------------------------------------
  // 4. Unified 60/120fps Loop
  // --------------------------------------------------------------------------
  let currentFrame = prefersReducedMotion ? TOTAL_FRAMES - 1 : 0;
  let targetFrame = currentFrame;
  let lastTimestamp = performance.now();

  function computeHeroScrollProgress() {
    const rect = heroTrack.getBoundingClientRect();
    const scrollable = heroTrack.offsetHeight - window.innerHeight;
    if (scrollable <= 0) return 0;
    return clamp01(-rect.top / scrollable);
  }

  function animationLoop(now) {
    const dt = Math.min((now - lastTimestamp) / 1000, 0.05);
    lastTimestamp = now;

    if (window.__lenis) {
      window.__lenis.raf(now);
    }

    const rawProgress = computeHeroScrollProgress();
    targetFrame = prefersReducedMotion ? TOTAL_FRAMES - 1 : rawProgress * (TOTAL_FRAMES - 1);

    if (prefersReducedMotion) {
      currentFrame = TOTAL_FRAMES - 1;
    } else {
      const diff = targetFrame - currentFrame;
      if (Math.abs(diff) < 0.002) {
        currentFrame = targetFrame;
      } else {
        const lerpAlpha = 1 - Math.exp(-13 * dt);
        currentFrame += diff * lerpAlpha;
      }
    }

    drawSequenceFrame(currentFrame);
    const visualProgress = TOTAL_FRAMES > 1 ? currentFrame / (TOTAL_FRAMES - 1) : 1;
    updateHeroNarrative(prefersReducedMotion ? 1 : visualProgress);

    requestAnimationFrame(animationLoop);
  }

  resizeCanvas();
  window.addEventListener('resize', resizeCanvas, { passive: true });
  preloadAllFrames();
  requestAnimationFrame(animationLoop);
})();
