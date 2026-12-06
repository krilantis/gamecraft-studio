/**
 * GameCraft Studio — Browser Recorder & 3D->2D Photoshoot Controller.
 *
 * Zero-dependency browser capture:
 *  1. Record Full Studio Tab (includes WASM ArtCraft apps, Terminal UI, QA gates) via getDisplayMedia + MediaRecorder -> .webm
 *  2. Record Active Canvas Stage (2D Game or 3D Model canvas, no screen-share prompt) via canvas.captureStream + MediaRecorder -> .webm
 *  3. 3D -> 2D Turntable Photoshoot: rotates the 3D viewport across 8 angles (0..315 deg), saves crisp PNGs + captions.srt on server,
 *     and optionally imports the hero angle into the Studio 2D Asset Library.
 *  4. Server Beat Timelapse toggle: records every Studio command + QA FAIL->PASS verdict into timeline.json + captions.srt.
 */
export function initRecorderUi({
  studioFetch,
  ensureAuthenticated,
  getViewports,
  getStageCanvas,
  onAssetImported = null
} = {}) {
  const btnRec = document.getElementById("btn-rec-menu");
  const recMenu = document.getElementById("rec-menu");
  const btnCloseRec = document.getElementById("btn-close-rec-menu");
  const recStatusEl = document.getElementById("rec-status-text");
  const btnRecTab = document.getElementById("btn-rec-tab");
  const btnRecCanvas = document.getElementById("btn-rec-canvas");
  const btnRecStopBrowser = document.getElementById("btn-rec-stop-browser");
  const btnRecTurntable = document.getElementById("btn-rec-turntable");
  const btnRecTimelapse = document.getElementById("btn-rec-timelapse");
  const recAspectEl = document.getElementById("rec-aspect-select");

  if (!btnRec || !recMenu) return null;

  let mediaRecorder = null;
  let activeStream = null;
  let recordedChunks = [];
  let browserMode = null;
  let serverRecording = false;

  function setStatus(text, isRecording = false) {
    if (recStatusEl) recStatusEl.textContent = text;
    const anyActive = Boolean(mediaRecorder) || serverRecording || isRecording;
    btnRec.textContent = anyActive ? "● REC" : "● Rec ▾";
    btnRec.classList.toggle("btn-danger", anyActive);
    if (btnRecStopBrowser) btnRecStopBrowser.disabled = !mediaRecorder;
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function pickMimeType() {
    if (typeof MediaRecorder === "undefined") return "";
    for (const mime of ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"]) {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    }
    return "";
  }

  function stopBrowserRecorder() {
    if (!mediaRecorder) return;
    try {
      if (mediaRecorder.state !== "inactive") mediaRecorder.stop();
    } catch { /* ignore */ }
    if (activeStream) {
      for (const track of activeStream.getTracks()) {
        try { track.stop(); } catch { /* ignore */ }
      }
      activeStream = null;
    }
  }

  function startMediaRecorder(stream, label) {
    if (typeof MediaRecorder === "undefined") {
      setStatus("MediaRecorder API unavailable in this browser.");
      return;
    }
    recordedChunks = [];
    activeStream = stream;
    browserMode = label;
    const mimeType = pickMimeType();
    mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);

    mediaRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) recordedChunks.push(ev.data);
    };
    mediaRecorder.onstop = () => {
      const blob = new Blob(recordedChunks, { type: mimeType || "video/webm" });
      const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const fname = `gamecraft-${browserMode || "rec"}-${ts}.webm`;
      if (blob.size > 0) {
        downloadBlob(blob, fname);
        setStatus(`Saved ${fname} (${Math.round(blob.size / 1024)} KB).`);
      } else {
        setStatus("Recording stopped (0 bytes).");
      }
      mediaRecorder = null;
      browserMode = null;
      if (activeStream) {
        for (const t of activeStream.getTracks()) {
          try { t.stop(); } catch { /* ignore */ }
        }
        activeStream = null;
      }
      setStatus(recStatusEl?.textContent || "Ready", false);
    };

    for (const track of stream.getVideoTracks()) {
      track.addEventListener("ended", () => stopBrowserRecorder(), { once: true });
    }
    mediaRecorder.start(500);
    setStatus(`Recording ${label} (.webm)... click Stop to download.`, true);
  }

  btnRec.addEventListener("click", (e) => {
    e.stopPropagation();
    document.getElementById("windows-menu")?.classList.add("hidden");
    document.getElementById("ui-size-menu")?.classList.add("hidden");
    recMenu.classList.toggle("hidden");
  });
  if (btnCloseRec) {
    btnCloseRec.addEventListener("click", () => recMenu.classList.add("hidden"));
  }
  document.addEventListener("pointerdown", (e) => {
    if (!recMenu.classList.contains("hidden") && !recMenu.contains(e.target) && e.target !== btnRec) {
      recMenu.classList.add("hidden");
    }
  });

  if (btnRecTab) {
    btnRecTab.addEventListener("click", async () => {
      if (mediaRecorder) {
        stopBrowserRecorder();
        return;
      }
      if (!navigator.mediaDevices?.getDisplayMedia) {
        setStatus("Tab capture requires a desktop browser with getDisplayMedia.");
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: 30 },
          audio: true,
          preferCurrentTab: true
        });
        startMediaRecorder(stream, "studio-tab");
      } catch (err) {
        setStatus(`Tab capture canceled: ${err.message}`);
      }
    });
  }

  if (btnRecCanvas) {
    btnRecCanvas.addEventListener("click", () => {
      if (mediaRecorder) {
        stopBrowserRecorder();
        return;
      }
      const vp = getViewports?.();
      const canvas = vp?.mode === "model3d" ? vp.canvas3d : getStageCanvas?.();
      if (!canvas || typeof canvas.captureStream !== "function") {
        setStatus("Active viewport has no capturable canvas (switch to 2D Game or 3D Model, or use Tab Capture).");
        return;
      }
      const stream = canvas.captureStream(30);
      startMediaRecorder(stream, vp?.mode === "model3d" ? "stage-3d" : "stage-2d");
    });
  }

  if (btnRecStopBrowser) {
    btnRecStopBrowser.addEventListener("click", stopBrowserRecorder);
  }

  if (btnRecTurntable) {
    btnRecTurntable.addEventListener("click", async () => {
      if (!(await ensureAuthenticated())) return;
      const vp = getViewports?.();
      if (!vp || !vp.canvas3d) {
        setStatus("3D viewport unavailable.");
        return;
      }
      vp.setMode("model3d", { emit: false });
      const origRotY = vp.rotY;
      const aspect = recAspectEl?.value || "1:1";
      setStatus("Running 8-angle 3D -> 2D photoshoot...", true);

      try {
        const startRes = await studioFetch("/api/agent/actions/recorder_start", {
          method: "POST",
          body: JSON.stringify({ title: `3d_photoshoot_${vp.meshName || "model"}`, aspect, fps: 4, autoCaptureBeats: false })
        });
        const startData = await startRes.json();
        if (!startRes.ok || !startData.ok) {
          setStatus(`Photoshoot start error: ${startData.error || startRes.status}`);
          return;
        }

        let heroDataUrl = "";
        const angles = 8;
        for (let i = 0; i < angles; i++) {
          const deg = Math.round((360 / angles) * i);
          vp.rotY = origRotY + (deg * Math.PI) / 180;
          vp.render3d();
          const dataUrl = vp.canvas3d.toDataURL("image/png");
          if (i === 0) heroDataUrl = dataUrl;
          await studioFetch("/api/agent/actions/recorder_capture", {
            method: "POST",
            body: JSON.stringify({
              source: "dataUrl",
              imageDataUrl: dataUrl,
              label: `angle_${deg}deg`,
              caption: `3D -> 2D Photoshoot: ${vp.meshName || "model"} (${deg} deg)`
            })
          });
        }
        vp.rotY = origRotY;
        vp.render3d();

        const stopRes = await studioFetch("/api/agent/actions/recorder_stop", {
          method: "POST",
          body: JSON.stringify({ render: true, format: "mp4" })
        });
        const stopData = await stopRes.json();

        // Also import hero angle into 2D Asset Library for immediate sprite/sheet reuse
        if (heroDataUrl) {
          await studioFetch("/api/assets/import", {
            method: "POST",
            body: JSON.stringify({
              name: `${String(vp.meshName || "model3d").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 32)}_shot.png`,
              kind: "image",
              src: heroDataUrl
            })
          });
          onAssetImported?.();
        }

        const r = stopData.result || {};
        setStatus(
          r.rendered
            ? `3D->2D Photoshoot done: 8 PNGs + captions.srt + ${r.videoFile} (+hero imported to Assets).`
            : `3D->2D Photoshoot done: 8 PNGs + captions.srt saved in .recordings/${r.session?.id || ""} (+hero imported to Assets).`,
          false
        );
      } catch (err) {
        vp.rotY = origRotY;
        vp.render3d();
        setStatus(`Photoshoot error: ${err.message}`, false);
      }
    });
  }

  if (btnRecTimelapse) {
    btnRecTimelapse.addEventListener("click", async () => {
      if (!(await ensureAuthenticated())) return;
      try {
        if (!serverRecording) {
          const aspect = recAspectEl?.value || "16:9";
          const res = await studioFetch("/api/agent/actions/recorder_start", {
            method: "POST",
            body: JSON.stringify({ title: "build_timelapse", aspect, fps: 2, autoCaptureBeats: true })
          });
          const data = await res.json();
          if (!res.ok || !data.ok) {
            setStatus(`Error: ${data.error || res.status}`);
            return;
          }
          serverRecording = true;
          btnRecTimelapse.textContent = "Stop Timelapse & Export SRT";
          btnRecTimelapse.classList.add("btn-danger");
          setStatus(`Timelapse ${data.result?.id} active (auto-capturing beats & QA verdicts).`, true);
        } else {
          const res = await studioFetch("/api/agent/actions/recorder_stop", {
            method: "POST",
            body: JSON.stringify({ render: true, format: "mp4" })
          });
          const data = await res.json();
          serverRecording = false;
          btnRecTimelapse.textContent = "Start Beat Timelapse";
          btnRecTimelapse.classList.remove("btn-danger");
          const r = data.result || {};
          setStatus(`Saved ${r.session?.beatCount || 0} beats + captions.srt (${r.rendered ? r.videoFile : "frames ready for FilmCraft/ffmpeg"}).`, false);
        }
      } catch (err) {
        setStatus(`Timelapse error: ${err.message}`, false);
      }
    });
  }

  return {
    async refreshStatus() {
      try {
        const res = await studioFetch("/api/recorder/status");
        if (!res.ok) return;
        const data = await res.json();
        const st = data.recorder;
        serverRecording = Boolean(st?.recording);
        if (btnRecTimelapse) {
          btnRecTimelapse.textContent = serverRecording ? "Stop Timelapse & Export SRT" : "Start Beat Timelapse";
          btnRecTimelapse.classList.toggle("btn-danger", serverRecording);
        }
        setStatus(
          serverRecording
            ? `Timelapse active (${st.activeSession?.beatCount || 0} beats, ${st.activeSession?.frameCount || 0} frames)`
            : `Ready · ${st?.sessions?.length || 0} saved · ffmpeg:${st?.ffmpegAvailable ? "on" : "off"}`,
          serverRecording
        );
      } catch {
        // ignore
      }
    }
  };
}
