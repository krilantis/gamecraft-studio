/**
 * Client UI controller for the Chat-Surface Paste Bridge (gamecraft-paste/v1).
 *
 * Uses the Studio's existing HttpOnly cookie + X-GameCraft-Csrf studioFetch helper;
 * stores zero credentials in localStorage or URL query params.
 */
export function initPasteBridgeUi({
  studioFetch,
  ensureAuthenticated,
  getGoalText = () => "",
  onLog = () => {},
  onAfterTurn = async () => {}
}) {
  const statusEl = document.getElementById("paste-session-pill");
  const outEl = document.getElementById("paste-outgoing-block");
  const inEl = document.getElementById("paste-incoming-block");
  const btnNew = document.getElementById("btn-paste-new");
  const btnEmit = document.getElementById("btn-paste-emit");
  const btnCopy = document.getElementById("btn-paste-copy");
  const btnSubmit = document.getElementById("btn-paste-submit");

  if (!outEl || !inEl || !btnNew || !btnSubmit) {
    return { getHandle: () => null };
  }

  let activeSession = null;

  function renderPill() {
    if (!statusEl) return;
    if (!activeSession) {
      statusEl.textContent = "No session";
      return;
    }
    statusEl.textContent = `${activeSession.handle} · seq #${activeSession.nextSeq} · ${activeSession.lane || "hub"} · builder`;
  }

  async function startSession() {
    if (!(await ensureAuthenticated())) return;
    btnNew.disabled = true;
    try {
      const goal = String(getGoalText() || "").trim();
      const res = await studioFetch("/api/agent/paste/session", {
        method: "POST",
        body: JSON.stringify({ goal })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        onLog(`Paste Bridge error: ${data.error || `HTTP ${res.status}`}`, "error");
        return;
      }
      activeSession = data.session;
      outEl.value = data.pasteBlock || "";
      inEl.value = "";
      renderPill();
      onLog(`Paste session ${activeSession.handle} ready (expect seq #${activeSession.nextSeq}, role: builder).`, "action");
    } catch (err) {
      onLog(`Paste Bridge error: ${err.message}`, "error");
    } finally {
      btnNew.disabled = false;
    }
  }

  async function refreshBlock() {
    if (!activeSession) {
      await startSession();
      return;
    }
    if (!(await ensureAuthenticated())) return;
    if (btnEmit) btnEmit.disabled = true;
    try {
      const goal = String(getGoalText() || "").trim();
      const res = await studioFetch("/api/agent/paste/block", {
        method: "POST",
        body: JSON.stringify({
          handle: activeSession.handle,
          includeActions: true,
          goal
        })
      });
      const data = await res.json();
      if (data.pasteBlock) {
        outEl.value = data.pasteBlock;
      }
      if (data.ok && data.session) {
        activeSession = data.session;
        renderPill();
      } else {
        onLog(`Paste Bridge emit error: ${data.error || data.code || `HTTP ${res.status}`}`, "error");
      }
    } catch (err) {
      onLog(`Paste Bridge error: ${err.message}`, "error");
    } finally {
      if (btnEmit) btnEmit.disabled = false;
    }
  }

  async function copyOutgoing() {
    const text = outEl.value || "";
    if (!text) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        outEl.focus();
        outEl.select();
        document.execCommand("copy");
      }
      onLog("Copied Paste Bridge block to clipboard.", "info");
    } catch {
      outEl.focus();
      outEl.select();
      onLog("Selected Paste Bridge block (press Ctrl/Cmd+C to copy).", "info");
    }
  }

  async function submitIncoming() {
    const rawText = inEl.value || "";
    if (!rawText.trim()) {
      onLog("Paste the AI's fenced ```json reply first.", "error");
      return;
    }
    if (!(await ensureAuthenticated())) return;
    btnSubmit.disabled = true;
    try {
      const res = await studioFetch("/api/agent/paste/submit", {
        method: "POST",
        body: JSON.stringify({
          handle: activeSession?.handle || null,
          text: rawText
        })
      });
      const data = await res.json();
      if (data.pasteBlock) {
        outEl.value = data.pasteBlock;
      }
      if (data.executed) {
        activeSession = {
          handle: data.handle,
          lane: data.lane,
          nextSeq: data.nextSeq,
          role: data.role
        };
        renderPill();
        inEl.value = "";
        onLog(
          `Paste turn #${data.seq} ${data.ok ? "succeeded" : "hit a runtime error"} (next seq #${data.nextSeq}). Next block ready to copy.`,
          data.ok ? "action" : "error"
        );
        await onAfterTurn(data);
      } else {
        onLog(
          `Paste rejected (${data.code || `HTTP ${res.status}`} · 0 calls executed): ${data.error || "Invalid block"}. Paste-able error block ready to copy.`,
          "error"
        );
      }
    } catch (err) {
      onLog(`Paste Bridge submit error: ${err.message}`, "error");
    } finally {
      btnSubmit.disabled = false;
    }
  }

  btnNew.addEventListener("click", startSession);
  if (btnEmit) btnEmit.addEventListener("click", refreshBlock);
  if (btnCopy) btnCopy.addEventListener("click", copyOutgoing);
  btnSubmit.addEventListener("click", submitIncoming);
  renderPill();

  return {
    getHandle: () => activeSession?.handle || null,
    getSession: () => activeSession
  };
}
