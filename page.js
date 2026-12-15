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
const supportSources = document.querySelector("#support-sources");
const sourceLinks = document.querySelector("#source-links");
const isSupport = document.body.classList.contains("support-demo");
const isTester = isSupport && ["/testers", "/testers/"].includes(window.location.pathname);
const personaName = isSupport ? "Lina" : "Cora";
const tokenEndpoint = isTester ? "/api/testers/token" : isSupport ? "/api/support/token" : "/api/nuance-token";
const toolEndpoint = isTester ? "/api/testers/tools" : isSupport ? "/api/support/tools" : "/api/tools";
const testerInvite = isTester ? loadTesterInvite() : null;
const testerHeaders = testerInvite ? { Authorization: `Bearer ${testerInvite}` } : {};

function loadTesterInvite() {
  const invite = window.location.hash.slice(1);
  try {
    if (invite) {
      sessionStorage.setItem("lina-tester-invite", invite);
      window.history.replaceState(null, "", window.location.pathname);
    }
    return invite || sessionStorage.getItem("lina-tester-invite");
  } catch {
    return invite;
  }
}

function showSupportSources({ sources, help_url: helpUrl }) {
  if (!sourceLinks) return;
  const links = sources?.length ? sources : [{
    title: "Hilfe & Kontakt", url: helpUrl ?? "https://pflegewaechter.de/hilfe/",
  }];
  sourceLinks.replaceChildren();
  for (const { title, url } of links) {
    if (!url.startsWith("https://pflegewaechter.de/hilfe/")) continue;
    const link = document.createElement("a");
    link.href = url;
    link.textContent = title;
    const item = document.createElement("li");
    item.append(link);
    sourceLinks.append(item);
  }
  supportSources.hidden = !sourceLinks.childElementCount;
}

function setStatus(message) {
  status.textContent = message;
}

function connectionErrorMessage(error) {
  const messages = {
    legal_blocked: "Nuance Live is unavailable in your region.",
    legal_required: "Nuance denied access. Ask the API account owner to check account eligibility and agreements.",
    api_not_open: "Nuance Live is temporarily paused. Check the Nuance platform for updates.",
    organization_paused: "Nuance has paused this organization’s access.",
    policy_curfew: "Nuance has temporarily paused access for this user.",
    credits_spent: "Nuance credits are exhausted.",
    concurrency_limit: "Another voice call is already active.",
    tester_invite_required: "Your tester link is missing or expired. Ask the owner for a new one.",
  };
  if (Object.hasOwn(messages, error?.code)) return messages[error.code];
  if (error?.status === 403) return error.code === "demo_origin_refused"
    ? "This page’s address was refused. Open the demo directly and try again."
    : "Nuance refused the voice session (403).";
  if (error?.status === 401) return "Sign in to the demo before starting a call.";
  if (error?.status === 429) return "Nuance is limiting new sessions. Try again later.";
  return "Couldn’t connect. Please try again.";
}

async function runTool(call) {
  try {
    const response = await fetch(toolEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...testerHeaders },
      body: JSON.stringify({ name: call.name, arguments: call.arguments ?? {} }),
      signal: AbortSignal.timeout(9000),
    });
    const result = await response.json();
    if (isSupport && !result?.error && (!Array.isArray(result?.results) || !Array.isArray(result?.sources))) {
      throw new Error("Unexpected Help Center response");
    }
    return result;
  } catch {
    return { error: { message: "The lookup is unavailable right now." } };
  }
}

function setupConversation({ createNuanceConversation, MediaAccessError }) {
  const conversation = createNuanceConversation({
    maxSessionSeconds: 10 * 60,
    // Request the camera separately so denying access still leaves a voice call.
    mediaDevices: { cameraEnabled: false },
    token: async () => {
      const response = await fetch(tokenEndpoint, { method: "POST", headers: testerHeaders });
      if (!response.ok) {
        const { code } = await response.json().catch(() => ({}));
        throw Object.assign(new Error("Could not get a session token"), {
          status: response.status,
          code: code ?? (response.status === 403 ? "demo_origin_refused" : undefined),
        });
      }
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
    if (!inCall || !cameraToggle || cameraToggle.hidden) return;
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
    if (cameraToggle) {
      cameraToggle.hidden = true;
      cameraStatus.textContent = "Your browser controls camera access.";
    }
    start.hidden = false;
    start.disabled = restartBlocked;
  }

  conversation.onChange(async (event) => {
    if (event.type === "state-changed" && !ended) {
      const labels = { connecting: "Connecting…", queued: "Waiting for an available session…", connected: "Connected" };
      if (labels[event.state]) setStatus(labels[event.state]);
    }
    if (event.type === "avatar-preparing" && !ended) setStatus(`${personaName} is getting ready…`);
    if (event.type === "join-slow" && !ended) setStatus("Still connecting…");
    if (event.type === "tracks-changed" && inCall) {
      conversation.avatar.videoTrack?.attach(video);
      conversation.avatar.audioTrack?.attach(audio);
    }
    if (event.type === "camera-changed" || event.type === "tracks-changed") syncCamera();
    if (event.type === "avatar-presented" && inCall) {
      stage.classList.add("is-live");
      setStatus(`${personaName} is live`);
      try {
        await conversation.sendInterfaceEvent({
          type: "response.create",
          response: { instructions: isSupport
            ? "Briefly introduce yourself as Lina from Pflegewaechter. Say the company name PFLEY-guh-vekh-ter, then ask how you can help in English."
            : "Briefly introduce yourself as Cora, then invite the user to ask about the ocean." },
        });
      } catch {
        if (inCall) setStatus(`${personaName} is live. You can say hello.`);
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
    const activeCall = callNumber;
    if (isSupport) setStatus("Searching the Help Center…");
    const result = await runTool(call);
    if (!inCall || activeCall !== callNumber) return;

    // German titles are displayed in the browser. Give Nuance the English answer
    // and whether the page has matching links, so it can describe that next step.
    let output = result;
    if (isSupport) {
      showSupportSources(result);
      setStatus(result.error ? "Help Center lookup unavailable" : "Lina is live");
      if (!result.error) {
        output = { results: result.results, article_links_shown: result.sources.length > 0 };
      }
    }
    try {
      await conversation.sendToolResult(call.callId, output);
    } catch {
      if (inCall) setStatus(`${personaName} couldn’t receive the lookup result.`);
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
    if (supportSources) {
      sourceLinks.replaceChildren();
      supportSources.hidden = true;
    }
    turn = undefined;
    setStatus("Connecting…");
    try {
      await conversation.connect();
      if (inCall && !isSupport) {
        cameraToggle.hidden = false;
        void setCamera(true);
      }
    } catch (error) {
      resetCall();
      if (!ended) {
        setStatus(error instanceof MediaAccessError
          ? `Allow microphone access to talk to ${personaName}.`
          : connectionErrorMessage(error));
      }
    } finally {
      hangUp.disabled = false;
    }
  });

  cameraToggle?.addEventListener("click", () => {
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

if (isTester && !testerInvite) {
  setStatus("Open the personal invite link from the owner to test Lina.");
} else {
  import("@nuancelabs/js-sdk").then(setupConversation).catch(() => {
    setStatus("The conversation service couldn’t load. Refresh to try again.");
  });
}
