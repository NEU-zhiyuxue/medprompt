(function () {
  const LAUNCH_KEY = "medprompt.launch.v1";

  const fallback = {
    title: "提词板",
    content: "",
    fontSize: 42,
    textColor: "#0B3A4A",
    bgColor: "#E8F4F8",
    bgOpacity: 0.92,
    speed: 36,
    lineHeight: 1.6,
    mirrorX: false,
    mirrorY: false,
    loopPlay: false,
    showGuide: true,
    hideFromCapture: false,
    smartPause: false,
  };

  function invoke(cmd, args) {
    const core = window.__TAURI__ && window.__TAURI__.core;
    if (!core || typeof core.invoke !== "function") {
      return Promise.reject(new Error("Tauri API unavailable"));
    }
    return core.invoke(cmd, args);
  }

  function hexToRgba(hex, alpha) {
    const h = String(hex || "#E8F4F8").replace("#", "");
    const full =
      h.length === 3
        ? h
            .split("")
            .map((c) => c + c)
            .join("")
        : h.padEnd(6, "0").slice(0, 6);
    const n = Number.parseInt(full, 16);
    if (Number.isNaN(n)) return `rgba(232, 244, 248, ${alpha})`;
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
  }

  function readLocalLaunch() {
    try {
      const raw = localStorage.getItem(LAUNCH_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  const stage = document.getElementById("stage");
  const scroller = document.getElementById("scroller");
  const content = document.getElementById("content");
  const guide = document.getElementById("guide");
  const statusEl = document.getElementById("status");
  const titleEl = document.getElementById("title");
  const btnPlay = document.getElementById("btn-play");

  let launch = { ...fallback };
  let playing = false;
  let offset = 0;
  let speed = 36;
  let lastTs = 0;
  let raf = 0;
  let clickthrough = false;
  let voiceOpen = false;
  let audioCtx = null;
  let analyser = null;
  let micStream = null;
  let voiceLevel = 0;

  function applyLaunch(cfg) {
    launch = { ...fallback, ...(cfg || {}) };
    titleEl.textContent = launch.title || "提词板";
    content.textContent = launch.content || "（无内容）";
    content.style.fontSize = `${launch.fontSize || 42}px`;
    content.style.lineHeight = String(launch.lineHeight || 1.6);
    content.style.color = launch.textColor || "#0B3A4A";
    const opacity = Math.min(1, Math.max(0.7, Number(launch.bgOpacity) || 0.92));
    stage.style.background = hexToRgba(launch.bgColor || "#E8F4F8", opacity);
    document.body.style.background = hexToRgba(launch.bgColor || "#E8F4F8", 1);
    guide.hidden = !launch.showGuide;
    document.body.classList.toggle("mirror-x", !!launch.mirrorX);
    document.body.classList.toggle("mirror-y", !!launch.mirrorY);
    speed = Number(launch.speed) || 36;
    offset = 0;
    paint();
  }

  function maxScroll() {
    return Math.max(0, content.scrollHeight - stage.clientHeight * 0.55);
  }

  function paint() {
    scroller.style.transform = `translate3d(0, ${-offset}px, 0)`;
  }

  function setPlaying(next) {
    playing = !!next;
    statusEl.textContent = playing ? "播放中" : "暂停";
    btnPlay.textContent = playing ? "暂停" : "播放";
    if (playing) {
      lastTs = performance.now();
      if (!raf) raf = requestAnimationFrame(tick);
      if (launch.smartPause) startMic();
    }
  }

  function tick(ts) {
    raf = 0;
    if (!playing) return;
    const dt = Math.min(0.05, (ts - lastTs) / 1000);
    lastTs = ts;

    let allow = true;
    if (launch.smartPause && voiceOpen) allow = voiceLevel > 0.04;

    if (allow) {
      offset += speed * dt * 6;
      const max = maxScroll();
      if (offset >= max) {
        if (launch.loopPlay) offset = 0;
        else {
          offset = max;
          setPlaying(false);
        }
      }
      paint();
    }
    if (playing) raf = requestAnimationFrame(tick);
  }

  function toggleClickthrough() {
    clickthrough = !clickthrough;
    invoke("set_prompt_clickthrough", { enabled: clickthrough })
      .then(() => {
        document.getElementById("btn-clickthrough").textContent = clickthrough
          ? "取消穿透"
          : "穿透";
      })
      .catch(console.warn);
  }

  function closePrompt() {
    stopMic();
    invoke("close_prompt_window").catch(() => {
      window.close();
    });
  }

  function startMic() {
    if (!launch.smartPause || voiceOpen) return;
    navigator.mediaDevices
      .getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: false,
      })
      .then((stream) => {
        micStream = stream;
        audioCtx = new AudioContext();
        const src = audioCtx.createMediaStreamSource(micStream);
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 512;
        src.connect(analyser);
        voiceOpen = true;
        const data = new Uint8Array(analyser.frequencyBinCount);
        const sample = () => {
          if (!voiceOpen || !analyser) return;
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) {
            const v = (data[i] - 128) / 128;
            sum += v * v;
          }
          voiceLevel = Math.sqrt(sum / data.length);
          requestAnimationFrame(sample);
        };
        sample();
      })
      .catch(() => {
        launch.smartPause = false;
      });
  }

  function stopMic() {
    voiceOpen = false;
    if (micStream) {
      micStream.getTracks().forEach((t) => t.stop());
      micStream = null;
    }
    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    analyser = null;
  }

  function bindUi() {
    btnPlay.addEventListener("click", () => setPlaying(!playing));
    document.getElementById("btn-reset").addEventListener("click", () => {
      offset = 0;
      paint();
    });
    document.getElementById("btn-faster").addEventListener("click", () => {
      speed = Math.min(160, speed + 6);
    });
    document.getElementById("btn-slower").addEventListener("click", () => {
      speed = Math.max(8, speed - 6);
    });
    document
      .getElementById("btn-clickthrough")
      .addEventListener("click", toggleClickthrough);
    document.getElementById("btn-close").addEventListener("click", closePrompt);

    window.addEventListener("keydown", (e) => {
      if (e.code === "Space") {
        e.preventDefault();
        setPlaying(!playing);
      } else if (e.key === "ArrowUp") speed = Math.min(160, speed + 6);
      else if (e.key === "ArrowDown") speed = Math.max(8, speed - 6);
      else if (e.key === "r" || e.key === "R") {
        offset = 0;
        paint();
      } else if (e.key === "Escape") closePrompt();
    });
  }

  function boot() {
    bindUi();
    // 先用 localStorage，立刻有字；再用 Rust 状态覆盖
    applyLaunch(readLocalLaunch() || fallback);

    invoke("take_prompt_launch")
      .then((cfg) => {
        if (cfg) applyLaunch(cfg);
      })
      .catch(() => {});
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
