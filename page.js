const stage = document.querySelector("#stage");
const video = document.querySelector("#avatar-video");
const audio = document.querySelector("#avatar-audio");
const transcript = document.querySelector("#transcript");
const transcriptPanel = document.querySelector("#transcript-panel");
const status = document.querySelector("#status");
const start = document.querySelector("#start");
const hangUp = document.querySelector("#hang-up");
const cameraToggle = document.querySelector("#camera-toggle");
const cameraStatus = document.querySelector("#camera-status");

function setStatus(message) {
  status.textContent = message;
}

async function runTool(call) {
  try {
    const response = await fetch("/api/tools", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: call.name, arguments: call.arguments ?? {} }),
      signal: AbortSignal.timeout(9000),
    });
    return await response.json();
  } catch {
    return { error: { message: "The lookup is unavailable right now." } };
  }
}

function setupConversation({ createNuanceConversation, MediaAccessError }) {
  const conversation = createNuanceConversation({
    // Request the camera separately so denying access still leaves a voice call.
    mediaDevices: { cameraEnabled: false },
    token: async () => {
      const response = await fetch("/api/nuance-token", { method: "POST" });
      if (!response.ok) throw new Error(await response.text());
      return (await response.json()).token;
    },
  });
  let turn;
  let inCall = false;
  let restartBlocked = false;
  let ended = false;
  let callNumber = 0;

  function cameraIsOn() {
    return Boolean(conversation.user.isVideoEnabled &&
      conversation.user.videoTrack?.mediaStreamTrack?.readyState !== "ended");
  }

  function syncCamera() {
    if (!inCall || cameraToggle.hidden) return;
    const enabled = cameraIsOn();
    cameraToggle.textContent = enabled ? "Turn camera off" : "Turn camera on";
    cameraStatus.textContent = enabled ? "Camera on" : "Camera off";
    conversation.user.videoTrack?.mediaStreamTrack?.addEventListener("ended", syncCamera, { once: true });
  }

  async function setCamera(enabled) {
    const activeCall = callNumber;
    cameraToggle.disabled = true;
    cameraStatus.textContent = enabled ? "Waiting for camera access…" : "Turning camera off…";
    try {
      if (enabled) await conversation.user.enableVideo();
      else await conversation.user.disableVideo();
      if (inCall && activeCall === callNumber) syncCamera();
    } catch {
      if (inCall && activeCall === callNumber) {
        syncCamera();
        cameraStatus.textContent = enabled
          ? "Camera unavailable. Check your browser permissions."
          : "Couldn’t turn off the camera. Use your browser’s camera controls.";
      }
    } finally {
      if (inCall && activeCall === callNumber) cameraToggle.disabled = false;
    }
  }

  function resetCall() {
    inCall = false;
    video.srcObject = null;
    audio.srcObject = null;
    stage.classList.remove("is-live");
    hangUp.hidden = true;
    cameraToggle.hidden = true;
    cameraStatus.textContent = "Your browser controls camera access.";
    start.hidden = false;
    start.disabled = restartBlocked;
  }

  conversation.onChange(async (event) => {
    if (event.type === "state-changed" && !ended) {
      const labels = { connecting: "Connecting…", queued: "Waiting for an available session…", connected: "Connected" };
      if (labels[event.state]) setStatus(labels[event.state]);
    }
    if (event.type === "avatar-preparing" && !ended) setStatus("Cora is getting ready…");
    if (event.type === "join-slow" && !ended) setStatus("Still connecting…");
    if (event.type === "tracks-changed" && inCall) {
      conversation.avatar.videoTrack?.attach(video);
      conversation.avatar.audioTrack?.attach(audio);
    }
    if (event.type === "camera-changed" || event.type === "tracks-changed") syncCamera();
    if (event.type === "avatar-presented" && inCall) {
      stage.classList.add("is-live");
      setStatus("Cora is live");
      try {
        await conversation.sendInterfaceEvent({
          type: "response.create",
          response: { instructions: "Briefly introduce yourself as Cora, then invite the user to ask about the ocean." },
        });
      } catch {
        if (inCall) setStatus("Cora is live. You can say hello.");
      }
    }
    if (event.type === "session-ended") {
      ended = true;
      restartBlocked = ["policy-violation", "age-check"].includes(event.reason);
      resetCall();
      setStatus(event.message || "Conversation ended");
    }
  });

  conversation.onInterfaceEvent((event) => {
    if (event.type === "session.output_audio.done") turn = undefined;
    if (event.type !== "session.output_transcript.delta") return;
    if (!turn) {
      turn = document.createElement("p");
      transcript.append(turn);
      transcriptPanel.hidden = false;
    }
    turn.append(String(event.delta));
  });

  conversation.onToolCall(async (call) => {
    const result = await runTool(call);
    try {
      await conversation.sendToolResult(call.callId, result);
    } catch {
      if (inCall) setStatus("Cora couldn’t receive the lookup result.");
    }
  });

  start.addEventListener("click", async () => {
    callNumber += 1;
    inCall = true;
    ended = false;
    start.disabled = true;
    start.hidden = true;
    hangUp.hidden = false;
    hangUp.disabled = true;
    transcript.replaceChildren();
    transcriptPanel.hidden = true;
    turn = undefined;
    setStatus("Connecting…");
    try {
      await conversation.connect();
      if (inCall) {
        cameraToggle.hidden = false;
        void setCamera(true);
      }
    } catch (error) {
      resetCall();
      if (!ended) {
        setStatus(error instanceof MediaAccessError
          ? "Allow microphone access to talk to Cora."
          : "Couldn’t connect. Please try again.");
      }
    } finally {
      hangUp.disabled = false;
    }
  });

  cameraToggle.addEventListener("click", () => {
    void setCamera(!cameraIsOn());
  });

  hangUp.addEventListener("click", async () => {
    hangUp.disabled = true;
    try {
      await conversation.disconnect();
      resetCall();
      if (!ended) setStatus("Conversation ended");
    } catch {
      setStatus("Couldn’t end the conversation. Please try again.");
    } finally {
      hangUp.disabled = false;
    }
  });
  start.disabled = false;
  setStatus("Ready to talk");
}

import("@nuancelabs/js-sdk").then(setupConversation).catch(() => {
  setStatus("The conversation service couldn’t load. Refresh to try again.");
});
