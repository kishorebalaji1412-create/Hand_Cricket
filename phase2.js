"use strict";

try {
  const roomButtonActions = {
    "create-online-room": ["create", "online"],
    "join-online-room": ["join", "online"],
    "create-team-room": ["create", "team"],
    "join-team-room": ["join", "team"],
  };

  document.addEventListener("click", (event) => {
    const button = event.target instanceof Element
      ? event.target.closest("button[id]")
      : null;
    const action = button && Object.hasOwn(roomButtonActions, button.id)
      ? roomButtonActions[button.id]
      : null;
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (button.disabled) return;
    if (typeof window.requestMultiplayerRoom !== "function") {
      const error = button.closest(".multiplayer-card")?.querySelector('[role="alert"]');
      if (error) {
        error.textContent = "The room feature could not be loaded. Refresh and try again.";
        error.hidden = false;
      }
      return;
    }
    void window.requestMultiplayerRoom(...action, button);
  }, true);
} catch (err) {
  alert(err instanceof Error ? err.message : String(err));
}

window.phase2HandlesReviews = true;

window.applyAuthenticatedPlayer = (result) => {
  if (!result?.player || typeof result.sessionToken !== "string") {
    throw new Error("The player server returned an incomplete sign-in response.");
  }
  window.acceptPlayerSession?.(result.player, result.sessionToken);
  if (mpSocket.connected) mpSocket.emit("auth:resume", {
    email: result.player.email,
    sessionToken: result.sessionToken,
  });
  flushSoloMatchOutbox();
  return result;
};

window.requestPlayerAuthentication = async (credentials) => {
  const savedSession = window.getStoredPlayerSession?.();
  const sessionToken = savedSession?.email?.toLowerCase() === credentials.email.toLowerCase()
    ? savedSession.sessionToken
    : undefined;
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch("/api/player/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...credentials, sessionToken }),
      signal: controller.signal,
    });
    let result = {};
    try {
      const body = await response.json();
      result = body && typeof body === "object" ? body : {};
    } catch (error) {
      console.error("Player sign-in returned an invalid JSON response.", error);
    }
    if (!response.ok || !result.ok) {
      throw new Error(result.error || `Sign-in failed with HTTP ${response.status}.`);
    }
    window.applyAuthenticatedPlayer(result);
    return result;
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error("Sign-in timed out after 6 seconds. Check your connection and try again.");
    }
    if (error instanceof TypeError && error.message === "Failed to fetch") {
      throw new Error("Unable to reach the player server. Check your connection and try again.");
    }
    throw error;
  } finally {
    window.clearTimeout(timeoutId);
  }
};

const mp$ = (selector) => document.querySelector(selector);
const mpSocket = io({ transports: ["polling", "websocket"] });
const SOLO_MATCH_OUTBOX_KEY = "hand-cricket-solo-match-outbox";
const pendingSoloMatchIds = new Set();
const recordedRoomMatchIds = new Set();
const roomFromInvite = new URLSearchParams(window.location.search).get("room");
let activeRoom = null;
let inviteLink = "";
let inviteJoinRequested = false;
let moveRole = null;
let moveLocked = false;
let tossLocked = false;
let tossRevealed = false;
let tossWinnerCanChoose = false;
let tossChoiceSent = false;
let turnEndsAt = 0;
let countdownTimer = 0;
let lastTurn = null;
let mpOverNoticeTimer = 0;
let inningsBreakTimer = 0;
let activeBreakEndsAt = null;
let authenticatedSocketId = null;
let authenticatedSessionToken = null;
let authRequestedSocketId = null;
let authRequestedSessionToken = null;
let roomSocketConnectHandledId = null;
let roomActionPending = false;

function mpRemainingOvers(remainingBalls) {
  const overs = Math.floor(remainingBalls / 6);
  const balls = remainingBalls % 6;
  const parts = [];
  if (overs) parts.push(`${overs} over${overs === 1 ? "" : "s"}`);
  if (balls) parts.push(`${balls} ball${balls === 1 ? "" : "s"}`);
  return `${parts.length ? parts.join(" ") : "0 balls"} left`;
}

function mpRenderCommentary(room) {
  const entries = room.commentary || [];
  const feed = mp$("#mp-commentary-feed");
  mp$("#mp-commentary-count").textContent = entries.length;
  feed.replaceChildren();
  if (!entries.length) {
    const empty = document.createElement("li");
    empty.className = "empty-commentary";
    empty.textContent = "The crowd is waiting. Make the first move.";
    feed.append(empty);
    return;
  }
  for (const entry of entries.slice(-30).reverse()) {
    const row = document.createElement("li");
    row.className = `commentary-entry${entry.out ? " wicket" : ""}${entry.type === "over" ? " over-divider" : ""}`;
    const ball = document.createElement("span");
    ball.className = "commentary-ball";
    ball.textContent = entry.type === "over" ? "OVER" : `${entry.innings}.${entry.over}.${entry.ball}`;
    const text = document.createElement("p");
    if (entry.type === "over") {
      const strong = document.createElement("strong");
      strong.textContent = entry.description;
      text.append(strong);
    } else {
      text.textContent = entry.description;
    }
    row.append(ball, text);
    feed.append(row);
  }
}

function mpShowOverComplete(details) {
  const notice = mp$("#mp-arena-notice");
  window.clearInterval(inningsBreakTimer);
  activeBreakEndsAt = null;
  notice.classList.remove("innings-break-notice");
  mp$("#mp-arena-notice-title").textContent = "OVER COMPLETE!";
  mp$("#mp-arena-notice-line-one").textContent = `End of Over ${details.overNumber}`;
  mp$("#mp-arena-notice-line-two").textContent = `${details.overRuns} run${details.overRuns === 1 ? "" : "s"} in this over`;
  mp$("#mp-arena-notice-line-three").textContent =
    `Score: ${details.runs}/${details.wickets} · ${mpRemainingOvers(details.remainingBalls)}`;
  mp$("#mp-arena-notice-countdown").textContent = "";
  notice.hidden = false;
  window.clearTimeout(mpOverNoticeTimer);
  mpOverNoticeTimer = window.setTimeout(() => { notice.hidden = true; }, 1500);
  window.playGameSound?.("over");
}

function mpShowInningsBreak(details) {
  if (!details) return;
  const notice = mp$("#mp-arena-notice");
  if (activeBreakEndsAt === details.endsAt) return;
  activeBreakEndsAt = details.endsAt;
  window.clearTimeout(mpOverNoticeTimer);
  window.clearInterval(inningsBreakTimer);
  notice.classList.add("innings-break-notice");
  mp$("#mp-arena-notice-title").textContent = details.reason === "all-out"
    ? "1ST INNINGS COMPLETE — ALL OUT!"
    : "1ST INNINGS COMPLETE — OVERS FINISHED!";
  mp$("#mp-arena-notice-line-one").textContent = details.reason === "all-out"
    ? "All Out!"
    : `All ${details.oversLimit} Overs Completed!`;
  mp$("#mp-arena-notice-line-two").textContent =
    `1st Innings Final Score: ${details.runs}/${details.wickets} in ${Math.floor(details.balls / 6)}.${details.balls % 6} overs`;
  mp$("#mp-arena-notice-line-three").textContent =
    `Target to Win: ${details.target} runs in ${details.oversLimit} overs`;
  notice.hidden = false;
  const updateCountdown = () => {
    const remaining = Math.max(0, Math.ceil((details.endsAt - Date.now()) / 1000));
    mp$("#mp-arena-notice-countdown").textContent = remaining
      ? `2nd Innings starting in ${remaining}...`
      : "Switching innings…";
  };
  updateCountdown();
  inningsBreakTimer = window.setInterval(updateCountdown, 100);
}

function mpClearInningsBreak() {
  if (activeBreakEndsAt === null) return;
  window.clearInterval(inningsBreakTimer);
  activeBreakEndsAt = null;
  mp$("#mp-arena-notice").hidden = true;
  mp$("#mp-arena-notice").classList.remove("innings-break-notice");
}

function mpWinnerName(winner, room = activeRoom) {
  if (winner === "draw") return "The match is tied.";
  if (room?.mode === "team") return `Team ${winner}`;
  return room?.players.find((player) => player.team === winner)?.name || "The winner";
}

function mpRenderArenaRoles(turn = lastTurn) {
  const room = activeRoom;
  if (!room) return;
  const self = room.players.find((player) => player.id === room.selfId);
  const teamMode = room.mode === "team";
  const opponentTeam = self?.team === "A" ? "B" : self?.team === "B" ? "A" : null;
  if (room.phase === "toss") {
    if (teamMode) {
      mp$("#mp-player-role").textContent = `Team ${self?.team || room.myTeam || "A"}`;
      mp$("#mp-opponent-role").textContent = `Team ${opponentTeam || (self?.team === "A" ? "B" : "A")}`;
    } else {
      const opponent = room.players.find((player) => player.id !== self?.id);
      mp$("#mp-player-role").textContent = self?.name ? `You · ${self.name}` : "You";
      mp$("#mp-opponent-role").textContent = opponent?.name || "Opponent";
    }
    return;
  }
  const ownRole = turn?.role || null;
  const opponentRole = ownRole === "batter"
    ? "bowler"
    : ownRole === "bowler"
      ? "batter"
      : teamMode && opponentTeam === turn?.batterTeam
        ? "batter"
        : teamMode && opponentTeam === turn?.bowlerTeam
          ? "bowler"
          : null;

  if (teamMode) {
    mp$("#mp-player-role").textContent = self?.team
      ? `Team ${self.team}${ownRole ? ` · ${ownRole.toUpperCase()}` : ""}`
      : "YOUR TEAM";
    mp$("#mp-opponent-role").textContent = opponentTeam
      ? `Team ${opponentTeam}${opponentRole ? ` · ${opponentRole.toUpperCase()}` : ""}`
      : "OPPONENT";
    return;
  }

  const opponent = room.players.find((player) => player.id !== self?.id);
  const opponentName = opponent?.name ||
    (turn?.role === "batter" ? turn.bowler : turn?.batter) ||
    "Opponent";
  mp$("#mp-player-role").textContent = `${self?.name || "You"}${ownRole ? ` · ${ownRole.toUpperCase()}` : ""}`;
  mp$("#mp-opponent-role").textContent = `${opponentName}${opponentRole ? ` · ${opponentRole.toUpperCase()}` : ""}`;
}

function readSoloMatchOutbox() {
  try {
    const saved = JSON.parse(localStorage.getItem(SOLO_MATCH_OUTBOX_KEY) || "[]");
    if (!Array.isArray(saved) || saved.some((entry) =>
      !entry || typeof entry.email !== "string" || !entry.match ||
      typeof (entry.match.matchId || entry.match.id) !== "string"
    )) {
      throw new Error("The saved match queue has an invalid format.");
    }
    return saved;
  } catch (error) {
    console.error("Could not read the pending solo match queue.", error);
    mpToast("A completed match is waiting to sync, but its saved queue could not be read.");
    return null;
  }
}

function writeSoloMatchOutbox(entries) {
  try {
    localStorage.setItem(SOLO_MATCH_OUTBOX_KEY, JSON.stringify(entries));
    return true;
  } catch (error) {
    console.error("Could not save the pending solo match queue.", error);
    mpToast("The match will sync now, but could not be saved for retry on this device.");
    return false;
  }
}

function removeSoloMatchFromOutbox(email, matchId) {
  const entries = readSoloMatchOutbox();
  if (!entries) return;
  writeSoloMatchOutbox(entries.filter((entry) =>
    entry.email.toLowerCase() !== email.toLowerCase() ||
    (entry.match.matchId || entry.match.id) !== matchId
  ));
}

function submitSoloMatch(entry) {
  const matchId = entry.match.matchId || entry.match.id;
  const session = window.getStoredPlayerSession?.();
  if (
    !session?.sessionToken || session.email?.toLowerCase() !== entry.email.toLowerCase() ||
    pendingSoloMatchIds.has(matchId)
  ) return;
  pendingSoloMatchIds.add(matchId);
  fetch("/api/player/match", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: session.email,
      sessionToken: session.sessionToken,
      matchResult: entry.match,
    }),
  }).then(async (response) => {
    const result = await response.json();
    pendingSoloMatchIds.delete(matchId);
    if (response.ok && result.ok && result.player?.email?.toLowerCase() === entry.email.toLowerCase()) {
      window.updatePlayerProfile?.(result.player);
      removeSoloMatchFromOutbox(entry.email, matchId);
      return;
    }
    if (response.status === 400 || response.status === 401) removeSoloMatchFromOutbox(entry.email, matchId);
    mpToast(result.error || "Your match finished, but career stats could not be synced yet.");
  }).catch((error) => {
    pendingSoloMatchIds.delete(matchId);
    console.error("Could not sync the completed match.", error);
    mpToast("Your match finished, but career stats could not be synced yet.");
  });
}

function flushSoloMatchOutbox() {
  const profile = window.playerProfile;
  if (!profile?.email || !window.getStoredPlayerSession?.()?.sessionToken) return;
  const entries = readSoloMatchOutbox();
  if (!entries) return;
  for (const entry of entries) {
    if (entry.email.toLowerCase() === profile.email.toLowerCase()) submitSoloMatch(entry);
  }
}

function queueCareerMatch(match) {
  const email = window.playerProfile?.email;
  if (!email) {
    mpToast("Sign in before playing to save this match to your career stats.");
    return;
  }
  const entry = { email, match };
  const entries = readSoloMatchOutbox();
  if (!entries) {
    submitSoloMatch(entry);
    return;
  }
  const matchId = match.matchId || match.id;
  if (entries.some((entry) =>
    (entry.match.matchId || entry.match.id) === matchId && entry.email.toLowerCase() === email.toLowerCase()
  )) {
    flushSoloMatchOutbox();
    return;
  }
  entries.push(entry);
  if (!writeSoloMatchOutbox(entries)) {
    submitSoloMatch(entry);
    return;
  }
  submitSoloMatch(entry);
}

window.reportSoloMatch = queueCareerMatch;

function mpRecordRoomMatch(room) {
  if (!room.matchId || recordedRoomMatchIds.has(room.matchId)) return;
  const player = room.players.find((entry) => entry.id === room.selfId);
  if (!player || player.bot || !player.team) return;
  const ownInnings = room.innings.find((innings) => innings.battingTeam === player.team);
  const opponentTeam = player.team === "A" ? "B" : "A";
  const opponentInnings = room.innings.find((innings) => innings.battingTeam === opponentTeam);
  if (!ownInnings || !opponentInnings) return;
  recordedRoomMatchIds.add(room.matchId);
  const opponents = room.players.filter((entry) => entry.team === opponentTeam).map((entry) => entry.name);
  const battingScores = room.innings.map((innings) => innings.battingStats?.[player.id]).filter(Boolean);
  const runs = battingScores.reduce((total, score) => total + score.runs, 0);
  const wickets = room.innings.reduce((total, innings) =>
    total + (innings.bowlingStats?.[player.id]?.wickets || 0), 0);
  const highScore = Math.max(0, ...battingScores.map((score) => score.runs));
  queueCareerMatch({
    id: room.matchId,
    opponent: room.mode === "team" ? `Team ${opponentTeam} · ${opponents.join(", ")}` : opponents[0] || `Player ${opponentTeam}`,
    score: `${ownInnings.runs}/${ownInnings.wickets} vs ${opponentInnings.runs}/${opponentInnings.wickets}`,
    outcome: room.winner === "draw" ? "DRAW" : room.winner === player.team ? "WON" : "LOST",
    overs: room.oversLimit,
    mode: room.mode === "team" ? "TEAM MATCH" : "ONLINE 1V1",
    runs,
    wickets,
    highScore,
    highScoreNotOut: battingScores.some((score) => score.runs === highScore && score.wickets === 0),
  });
}

window.logoutPlayerSession = () => {
  const shouldLeaveRoom = Boolean(activeRoom);
  const isConnected = mpSocket.connected;
  const session = window.getStoredPlayerSession?.();
  if (activeRoom) {
    activeRoom = null;
    inviteLink = "";
    lastTurn = null;
    window.clearInterval(countdownTimer);
    window.clearTimeout(mpOverNoticeTimer);
    window.clearInterval(inningsBreakTimer);
    activeBreakEndsAt = null;
    window.showScreen("home-screen");
  }
  window.handlePlayerLogout?.();
  if (isConnected && shouldLeaveRoom) mpSocket.emit("room:leave");
  if (!session) return;
  fetch("/api/player/logout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(session),
  }).then(async (response) => {
    const result = await response.json();
    if (!response.ok || !result.ok) mpToast(result.error || "The server could not release this player session.");
  }).catch((error) => {
    console.error("Could not request server-side sign out.", error);
    mpToast("Signed out on this device, but the server could not be notified.");
  });
};
$("#profile-logout").addEventListener("click", window.logoutPlayerSession);

function mpToast(message) {
  if (typeof window.toast === "function") window.toast(message);
  else mp$("#mp-status").textContent = message;
}

function mpShowScreen() {
  window.showScreen("online-screen");
}

function mpSetup() {
  return {
    maxSign: Number(document.querySelector('input[name="mode"]:checked')?.value) === 10 ? 10 : 6,
    wicketLimit: Number(document.querySelector('input[name="wickets"]:checked')?.value) || 3,
  };
}

function mpResumeSocketSession(session) {
  if (
    !mpSocket.connected || !session?.sessionToken ||
    (authRequestedSocketId === mpSocket.id && authRequestedSessionToken === session.sessionToken)
  ) return;
  authRequestedSocketId = mpSocket.id;
  authRequestedSessionToken = session.sessionToken;
  mpSocket.emit("auth:resume", session);
}

function mpEnsureSocketAuthenticated() {
  const session = window.getStoredPlayerSession?.();
  if (!session?.email || !session.sessionToken) {
    return Promise.reject(new Error("Sign in before creating or joining a room."));
  }
  if (
    mpSocket.connected && authenticatedSocketId === mpSocket.id &&
    authenticatedSessionToken === session.sessionToken &&
    window.playerProfile?.email?.toLowerCase() === session.email.toLowerCase()
  ) {
    return Promise.resolve(window.playerProfile);
  }

  return new Promise((resolve, reject) => {
    let connectionError = "";
    const cleanup = () => {
      window.clearTimeout(timeoutId);
      mpSocket.off("auth:success", onAuthSuccess);
      mpSocket.off("auth:error", onAuthError);
      mpSocket.off("connect_error", onConnectError);
    };
    const finish = (error, profile) => {
      cleanup();
      if (error) reject(error);
      else resolve(profile);
    };
    const onAuthSuccess = ({ profile, sessionToken }) => {
      if (
        profile?.email?.toLowerCase() !== session.email.toLowerCase() ||
        sessionToken !== session.sessionToken
      ) {
        finish(new Error("The connected player session does not match this account."));
        return;
      }
      finish(null, profile);
    };
    const onAuthError = (error) => {
      finish(new Error(error?.message || "The player session could not be authenticated."));
    };
    const onConnectError = (error) => {
      connectionError = error?.message || "The room server could not be reached.";
    };
    const timeoutId = window.setTimeout(() => {
      finish(new Error(connectionError || "Timed out connecting to the room server. Try again."));
    }, 5000);
    mpSocket.on("auth:success", onAuthSuccess);
    mpSocket.on("auth:error", onAuthError);
    mpSocket.on("connect_error", onConnectError);

    if (mpSocket.connected && roomSocketConnectHandledId !== mpSocket.id) {
      roomSocketConnectHandledId = mpSocket.id;
      mpResumeSocketSession(session);
    } else if (!mpSocket.active) {
      if (!mpSocket.connected) mpSocket.connect();
    }
  });
}

function mpAttachRestRoom(room) {
  mpEnsureSocketAuthenticated().then((profile) => new Promise((resolve, reject) => {
    mpSocket.emit("room:attach", {
      code: room.code,
      email: profile.email,
      origin: window.location.origin,
    }, (result) => {
      if (!result?.ok || !result.room) {
        reject(new Error(result?.error || "The room connection could not be attached."));
        return;
      }
      resolve(result.room);
    });
  })).then(mpHandleState).catch((error) => {
    console.error("Could not attach the room to Socket.IO.", error);
    mpToast(error.message || "The room was created, but live updates could not connect.");
  });
}

async function mpRequestRoom(action, mode, clickedButton) {
  if (roomActionPending) return;
  roomActionPending = true;
  const teamMode = mode === "team";
  const button = clickedButton || mp$(`#${action === "create"
    ? teamMode ? "create-team-room" : "create-online-room"
    : teamMode ? "join-team-room" : "join-online-room"}`);
  const roomError = mp$(`#${teamMode ? "team" : "online"}-room-error`);
  roomError.hidden = true;
  roomError.textContent = "";
  const originalLabel = button.textContent;
  button.disabled = true;
  button.textContent = action === "create" ? "Creating..." : "Joining...";
  mp$("#mp-status").textContent = action === "create" ? "Creating room..." : "Joining room...";
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 6000);
  try {
    const session = window.getStoredPlayerSession?.();
    const profile = window.playerProfile;
    if (!session?.email || !session.sessionToken || !profile?.name) {
      throw new Error("Sign in before creating or joining a room.");
    }
    const name = mp$(`#${teamMode ? "team-name" : "online-name"}`).value.trim();
    if (!name || name.length > 24) throw new Error("Enter a name between 1 and 24 characters.");
    const teamSide = mp$("#team-side").value;
    const payload = {
      name,
      email: session.email,
      sessionToken: session.sessionToken,
      origin: window.location.origin,
      teamSide,
    };
    if (action === "create") {
      Object.assign(payload, {
        mode: teamMode ? "team" : "1v1",
        overs: Number(mp$(`#${teamMode ? "team-overs" : "online-overs"}`).value),
        teamSize: Number(mp$("#team-size").value),
        maxSign: mpSetup().maxSign,
        wicketLimit: mpSetup().wicketLimit,
      });
    } else {
      const code = mp$(`#${teamMode ? "team-room-code" : "online-room-code"}`).value.trim().toUpperCase();
      if (!/^[A-Z0-9]{5}$/.test(code)) throw new Error("Enter the five-character room code.");
      Object.assign(payload, { code, mode: teamMode ? "team" : "1v1" });
    }
    const response = await fetch(`/api/room/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    let result;
    try {
      result = await response.json();
    } catch (error) {
      throw new Error(`The room server returned an invalid response (HTTP ${response.status}).`);
    }
    if (!response.ok || !result?.ok || !result.room) {
      throw new Error(result?.error || `The room request failed with HTTP ${response.status}.`);
    }
    activeRoom = result.room;
    inviteLink = result.room.invite || `${window.location.origin}/?room=${result.room.code}`;
    mpShowScreen();
    mpHandleState(result.room);
    if (result.room.phase === "lobby") {
      const lobby = mp$("#mp-lobby");
      lobby.hidden = false;
      lobby.style.display = "block";
      lobby.scrollIntoView({ behavior: "smooth" });
    }
    mp$("#mp-status").textContent = `Connected to room ${result.room.code}.`;
    mpAttachRestRoom(result.room);
  } catch (error) {
    console.error(`Could not ${action} multiplayer room.`, error);
    roomError.textContent = error.name === "AbortError"
      ? "The room request timed out. Check your connection and try again."
      : error.message || `The room could not be ${action === "create" ? "created" : "joined"}.`;
    roomError.hidden = false;
  } finally {
    window.clearTimeout(timeoutId);
    button.disabled = false;
    button.textContent = originalLabel;
    roomActionPending = false;
  }
}

window.requestMultiplayerRoom = (action, mode, button) => mpRequestRoom(action, mode, button);

function mpSetHands(playerSign = 0, opponentSign = 0, ready = true) {
  const render = (selector, sign, opponent) => {
    const holder = mp$(selector);
    const image = document.createElement("img");
    image.className = "hand-image";
    image.src = `hand gestures/${ready ? 0 : sign}.jpg`;
    image.alt = "";
    image.draggable = false;
    holder.classList.toggle("opponent-hand", opponent);
    holder.replaceChildren(image);
    holder.setAttribute("aria-label", ready ? "Ready closed fist" : `Sign ${sign}`);
    holder.classList.toggle("idle", ready);
    holder.classList.toggle("revealed", !ready);
    holder.classList.remove("pumping");
  };
  render("#mp-player-hand", playerSign, false);
  render("#mp-opponent-hand", opponentSign, true);
}

function mpGestureLabel(value) {
  return ["Zero / Mirror", "Index finger", "V-sign", "Three fingers", "Four fingers", "Open palm", "Thumbs-up", "Thumb + index", "Thumb + index + middle", "Thumb + index + middle + ring", "Two open hands"][value] || `Sign ${value}`;
}

function mpMakeGestureButton(sign, kind) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `gesture-button${sign === 0 ? " gesture-button-zero" : ""}`;
  button.setAttribute("aria-label", `Sign ${sign}: ${mpGestureLabel(sign)}`);
  const imageHolder = document.createElement("span");
  imageHolder.className = "gesture-images";
  imageHolder.setAttribute("aria-hidden", "true");
  const image = document.createElement("img");
  image.className = "hand-image";
  image.src = `hand gestures/${sign}.jpg`;
  image.alt = "";
  imageHolder.append(image);
  const number = document.createElement("strong");
  number.textContent = String(sign);
  const label = document.createElement("span");
  label.textContent = mpGestureLabel(sign);
  button.append(imageHolder, number, label);
  if (sign === 0) {
    const hint = document.createElement("small");
    hint.className = "gesture-hint";
    hint.textContent = "Scores bowler's sign; out on 0";
    button.append(hint);
  }
  button.addEventListener("click", () => {
    if (kind === "toss") {
      if (tossLocked || tossRevealed) return;
      tossLocked = true;
      mpDisableChoices("#mp-toss-choices");
      mpSocket.emit("toss:lock", { sign });
    } else {
      if (moveLocked || !lastTurn?.canPlay) return;
      moveLocked = true;
      mpDisableChoices("#mp-move-choices");
      mpSocket.emit("turn:lock", sign);
    }
  });
  return button;
}

function mpDisableChoices(selector, disabled = true) {
  mp$(selector).querySelectorAll("button").forEach((button) => { button.disabled = disabled; });
}

function mpRenderChoices(maxSign) {
  const tossChoices = mp$("#mp-toss-choices");
  const moveChoices = mp$("#mp-move-choices");
  tossChoices.replaceChildren();
  moveChoices.replaceChildren();
  for (let sign = 1; sign <= maxSign; sign += 1) tossChoices.append(mpMakeGestureButton(sign, "toss"));
  for (let sign = 0; sign <= maxSign; sign += 1) moveChoices.append(mpMakeGestureButton(sign, "move"));
}

function mpRenderTossCalls(calls = []) {
  const container = mp$("#mp-toss-calls");
  container.replaceChildren();
  if (!calls.length) {
    const empty = document.createElement("span");
    empty.className = "mp-help";
    empty.textContent = "No calls yet.";
    container.append(empty);
    return;
  }
  for (const call of calls) {
    const badge = document.createElement("span");
    badge.className = "mp-toss-call-badge";
    const own = call.id === activeRoom?.selfId;
    badge.classList.toggle("is-own", own);
    badge.textContent = `${own ? "You" : call.name}${call.team ? ` · Team ${call.team}` : ""} assigned ${call.call.toUpperCase()}`;
    container.append(badge);
  }
}

function mpRenderLobby(room) {
  const lobby = mp$("#mp-lobby");
  const match = mp$("#mp-match");
  lobby.hidden = room.phase !== "lobby";
  match.hidden = room.phase === "lobby";
  mp$("#mp-room-label").textContent = `${room.mode === "team" ? "TEAM MATCH" : "1V1 PRIVATE ROOM"} · ${room.code} · ${room.oversLimit} OVERS`;
  mp$("#mp-title").textContent = room.phase === "lobby" ? "Room lobby" : room.phase === "finished" ? "Match complete" : "The match is on.";
  if (room.phase !== "lobby") return;

  mp$("#mp-lobby-title").textContent = room.code;
  const isTeam = room.mode === "team";
  mp$("#mp-teams").hidden = !isTeam;
  mp$("#fill-team-bots").hidden = !isTeam || !room.host;
  const inviteInstructions = isTeam
    ? `Invite friends with this link. Choose Team A or Team B before filling open places for a ${room.teamSize}v${room.teamSize} match.`
    : "Share this private link. Your friend can join without changing your Vs Computer setup.";
  mp$("#mp-invite-help").textContent = `${inviteInstructions} ${inviteLink}`;
  if (isTeam) {
    for (const [team, selector] of [["A", "#mp-team-a"], ["B", "#mp-team-b"]]) {
      const list = mp$(selector);
      list.replaceChildren();
      const players = room.players.filter((player) => player.team === team);
      for (const player of players) {
        const row = document.createElement("li");
        const name = document.createElement("span");
        name.textContent = player.name;
        row.append(name);
        if (player.bot) {
          const bot = document.createElement("span");
          bot.className = "mp-bot-label";
          bot.textContent = "COMPUTER";
          row.append(bot);
        }
        list.append(row);
      }
      for (let open = players.length; open < room.teamSize; open += 1) {
        const row = document.createElement("li");
        row.textContent = "Open place";
        list.append(row);
      }
    }
  } else {
    const playerNames = room.players.map((player) => player.name).join(", ");
    mp$("#mp-lobby-message").textContent =
      `${room.players.length}/2 players joined${playerNames ? `: ${playerNames}` : ""}. Share the invite link and wait for your opponent.`;
  }
}

function mpRenderScorecard(room) {
  const innings = room.innings || [];
  const current = innings[room.inningsIndex] || innings[0];
  if (!current) return;
  const currentRuns = current.runs || 0;
  const currentWickets = current.wickets || 0;
  const balls = current.balls || 0;
  const batting = current.battingTeam;
  const teamMode = room.mode === "team";
  const teamName = (team) => teamMode ? `Team ${team}` : room.players.find((player) => player.team === team)?.name || `Player ${team}`;
  mp$("#mp-score-title").textContent = `${teamName(batting)} batting`;
  mp$("#mp-score-total").textContent = `${currentRuns}/${currentWickets}`;
  mp$("#mp-overs").textContent = `${Math.floor(balls / 6)}.${balls % 6} overs`;
  mp$("#mp-target").hidden = room.inningsIndex !== 1;
  mp$("#mp-target").textContent = room.inningsIndex === 1 ? `Target ${room.target}` : "";
  const scorecard = mp$("#mp-scorecard");
  scorecard.replaceChildren();
  innings.forEach((entry, index) => {
    const card = document.createElement("article");
    card.className = "mp-innings-card";
    const heading = document.createElement("h3");
    heading.textContent = `INNINGS ${index + 1} · ${teamName(entry.battingTeam)}`;
    const detail = document.createElement("p");
    detail.textContent = `${entry.runs}/${entry.wickets} · ${Math.floor(entry.balls / 6)}.${entry.balls % 6} overs · ${teamName(entry.bowlingTeam)} bowling`;
    card.append(heading, detail);
    scorecard.append(card);
  });
  if (room.phase === "finished") {
    const winnerName = mpWinnerName(room.winner, room);
    const result = room.finishReason === "overs" && room.winner !== "draw"
      ? `OVERS COMPLETED — ${winnerName} wins by ${room.winningMargin} run${room.winningMargin === 1 ? "" : "s"}!`
      : room.winner === "draw" ? "The match is a tie." : `${winnerName} wins the match!`;
    mp$("#mp-message").textContent = result;
    mp$("#mp-role").textContent = "FULL TIME";
  }
}

function mpHandleState(room) {
  const previousPhase = activeRoom?.phase;
  activeRoom = room;
  mpRenderArenaRoles();
  if (room.phase === "finished") mpRecordRoomMatch(room);
  if (room.phase === "innings-break") mpShowInningsBreak(room.inningsBreak);
  else if (previousPhase === "innings-break") mpClearInningsBreak();
  if (room.phase === "toss" && previousPhase !== "toss") {
    tossLocked = false;
    tossRevealed = false;
    tossWinnerCanChoose = false;
    tossChoiceSent = false;
    mp$("#mp-toss-choices").hidden = false;
    mp$("#mp-toss-actions").replaceChildren();
  }
  mpRenderLobby(room);
  mpRenderChoices(room.maxSign);
  mpRenderTossCalls(room.toss?.calls || []);
  mpRenderRematch(room);
  if (room.mode === "team" && room.phase === "lobby") {
    mp$("#mp-lobby-message").textContent = `${room.players.length}/${room.teamSize * 2} players joined. Fill open slots with Computer teammates when ready.`;
  } else if (room.phase === "lobby") {
    const playerNames = room.players.map((player) => player.name).join(", ");
    mp$("#mp-lobby-message").textContent =
      `${room.players.length}/2 players joined${playerNames ? `: ${playerNames}` : ""}. Share the invite link and wait for your opponent.`;
  }
  if (room.phase !== "lobby") mpRenderScorecard(room);
  mpRenderCommentary(room);
  if (room.phase === "toss") {
    const canCall = room.toss?.participants?.includes(room.selfId);
    mp$("#mp-toss-call-status").hidden = !(room.toss?.calls?.length || room.toss?.revealed);
    mp$("#mp-toss-controls").hidden = !canCall || (tossRevealed && !tossWinnerCanChoose);
    mp$("#mp-move-controls").hidden = true;
    if (!tossRevealed && canCall) {
      mpDisableChoices("#mp-toss-choices", tossLocked);
      const otherTossPlayer = room.mode === "team" ? "other captain" : "other player";
      mp$("#mp-message").textContent = tossLocked
        ? `Your toss hand is locked. Waiting for the ${otherTossPlayer}…`
        : "Choose your toss hand. Your Odd or Even call is assigned automatically.";
    } else if (!tossRevealed) {
      mp$("#mp-message").textContent = "Your team captain is choosing a toss hand.";
    }
    if (room.toss?.revealed && room.toss.result && !tossRevealed) mpShowTossResult(room.toss.result);
  } else if (room.phase === "playing" || room.phase === "finished" || room.phase === "innings-break") {
    mp$("#mp-toss-call-status").hidden = true;
    mp$("#mp-toss-controls").hidden = true;
    if (!lastTurn?.canPlay || moveLocked) mp$("#mp-move-controls").hidden = true;
    if (room.phase === "playing") mp$("#mp-role").textContent = "MATCH IN PROGRESS";
    if (room.phase === "innings-break") {
      mp$("#mp-move-controls").hidden = true;
      mp$("#mp-role").textContent = "INNINGS BREAK";
    }
  } else if (room.phase === "rematch-setup") {
    mp$("#mp-toss-call-status").hidden = true;
    mp$("#mp-toss-controls").hidden = true;
    mp$("#mp-move-controls").hidden = true;
  }
}

function mpRenderRematch(room) {
  const panel = mp$("#mp-rematch-panel");
  const dialog = mp$("#mp-rematch-dialog");
  panel.hidden = room.phase !== "finished";
  if (room.phase === "finished") {
    const status = room.rematch;
    const accepted = status?.accepted || [];
    const acceptedByMe = accepted.some((player) => player.id === room.selfId);
    const names = accepted.map((player) => player.name);
    mp$("#mp-rematch").disabled = acceptedByMe;
    mp$("#mp-rematch").textContent = acceptedByMe ? "Rematch accepted" : "Rematch";
    mp$("#mp-rematch-status").textContent = acceptedByMe
      ? `Waiting for the opponent${names.length ? ` · ${names.join(", ")} accepted` : ""}.`
      : `${status?.acceptedCount || 0} of ${status?.requiredCount || 0} players accepted.`;
  }
  if (room.phase === "rematch-setup") {
    const hostControls = mp$("#mp-rematch-host-controls");
    hostControls.hidden = !room.host;
    mp$("#mp-rematch-dialog-message").textContent = room.host
      ? "Choose the overs for the next match, then start a fresh toss with automatic ODD/EVEN calls."
      : "Both sides are ready. The room host is choosing overs for the next match.";
    if (!dialog.open) {
      mp$("#mp-rematch-overs").value = String(room.oversLimit);
      mp$("#mp-rematch-start").disabled = false;
      dialog.showModal();
    }
  } else if (dialog.open) {
    dialog.close();
  }
}

function mpAnimateReveal(playerSign, opponentSign, centerText, message, isOut = false, preserveMessage = false) {
  const arena = mp$("#mp-arena");
  const center = mp$("#mp-center");
  const playerHand = mp$("#mp-player-hand");
  const opponentHand = mp$("#mp-opponent-hand");
  playerHand.classList.remove("idle", "revealed");
  opponentHand.classList.remove("idle", "revealed");
  arena.classList.remove("screen-shake", "returning");
  arena.classList.add("pumping");
  center.classList.remove("impact-out", "impact-runs");
  center.textContent = "1... 2... THROW!";
  mp$("#mp-message").textContent = "Pump... pump... throw!";
  window.setTimeout(() => {
    arena.classList.remove("pumping");
    mpSetHands(playerSign, opponentSign, false);
    center.textContent = centerText;
    center.classList.add(isOut ? "impact-out" : "impact-runs");
    if (isOut) arena.classList.add("screen-shake");
    if (!preserveMessage) mp$("#mp-message").textContent = message;
  }, 620);
}

function mpShowTossResult(result) {
  tossRevealed = true;
  tossWinnerCanChoose = result.winnerId === activeRoom?.selfId;
  mp$("#mp-toss-call-status").hidden = false;
  mp$("#mp-toss-controls").hidden = true;
  const me = result.players.find((player) => player.id === activeRoom?.selfId) ||
    result.players.find((player) => player.team === activeRoom?.myTeam);
  const other = result.players.find((player) => player.team !== me?.team);
  const ownSign = me?.sign ?? 1;
  const otherSign = other?.sign ?? 1;
  const meLabel = activeRoom?.mode === "team" ? `Team ${me?.team || "A"}` : me?.name || "You";
  const otherLabel = activeRoom?.mode === "team" ? `Team ${other?.team || "B"}` : other?.name || "opponent";
  mpSetHands(0, 0, true);
  mpRenderArenaRoles(null);
  const call = result.sum % 2 ? "odd" : "even";
  mpAnimateReveal(ownSign, otherSign, `${result.sum} · ${call.toUpperCase()}`,
    `${meLabel} was assigned ${me?.call || "odd"} and played ${ownSign}; ${otherLabel} was assigned ${other?.call || "even"} and played ${otherSign}. ${result.calledParity || ""}`.trim(),
    false,
    true);
  if (tossWinnerCanChoose) {
    const actions = mp$("#mp-toss-actions");
    actions.replaceChildren();
    const bat = document.createElement("button");
    bat.className = "primary-button";
    bat.type = "button";
    bat.textContent = "Bat";
    const bowl = document.createElement("button");
    bowl.className = "outline-button";
    bowl.type = "button";
    bowl.textContent = "Bowl";
    for (const [button, choice] of [[bat, "bat"], [bowl, "bowl"]]) {
      button.addEventListener("click", () => {
        if (tossChoiceSent) return;
        tossChoiceSent = true;
        tossWinnerCanChoose = false;
        actions.replaceChildren();
        mp$("#mp-toss-controls").hidden = true;
        mpSocket.emit("toss:choice", choice);
        mp$("#mp-message").textContent = `You chose to ${choice} first.`;
      });
    }
    actions.append(bat, bowl);
    mp$("#mp-toss-controls").hidden = false;
    mp$("#mp-toss-controls").querySelector("p").textContent = "You won the toss! Choose Bat or Bowl";
    mp$("#mp-toss-choices").hidden = true;
    mp$("#mp-message").textContent = "You won the toss! Choose Bat or Bowl";
  } else {
    mp$("#mp-message").textContent = `Waiting for ${result.winnerName} to choose Bat or Bowl...`;
  }
}

function mpReviewItem(review) {
  const item = document.createElement("article");
  item.className = "review-item";
  const heading = document.createElement("div");
  heading.className = "review-item-heading";
  const name = document.createElement("strong");
  name.textContent = review.name;
  const stars = document.createElement("span");
  stars.className = "review-stars";
  stars.setAttribute("aria-label", `${review.rating} out of 5 stars`);
  stars.textContent = `${"★".repeat(review.rating)}${"☆".repeat(5 - review.rating)}`;
  heading.append(name, stars);
  const comment = document.createElement("p");
  comment.textContent = review.comment;
  item.append(heading, comment);
  return item;
}

async function mpLoadReviews() {
  const list = mp$("#review-list");
  try {
    const response = await fetch("/api/reviews");
    const reviews = await response.json();
    if (!response.ok || !Array.isArray(reviews)) throw new Error(reviews.error || "Invalid reviews response.");
    mp$("#review-count").textContent = `${reviews.length} review${reviews.length === 1 ? "" : "s"}`;
    list.replaceChildren();
    if (!reviews.length) {
      const empty = document.createElement("p");
      empty.className = "reviews-empty";
      empty.textContent = "No reviews yet. Be the first to share what you think of the game.";
      list.append(empty);
      return;
    }
    reviews.forEach((review) => list.append(mpReviewItem(review)));
  } catch (error) {
    console.error("Could not load public reviews.", error);
    list.replaceChildren();
    const failure = document.createElement("p");
    failure.className = "reviews-empty";
    failure.textContent = "Public reviews are temporarily unavailable.";
    list.append(failure);
  }
}

async function mpRefreshPlayerProfile(session) {
  try {
    const query = new URLSearchParams({
      email: session.email,
      sessionToken: session.sessionToken,
    });
    const response = await fetch(`/api/player/me?${query}`);
    const result = await response.json();
    if (!response.ok || !result.ok) {
      if (response.status === 401) window.clearPlayerSession?.({ preserveProfile: true });
      return;
    }
    window.acceptPlayerSession?.(result.player, session.sessionToken);
    flushSoloMatchOutbox();
  } catch (error) {
    console.error("Could not refresh the player profile.", error);
  }
}

mpSocket.on("connect", () => {
  roomSocketConnectHandledId = mpSocket.id;
  mp$("#mp-status").textContent = roomActionPending
    ? "Connecting to room server..."
    : "Create a room or join with a friend's five-character code.";
  const savedSession = window.getStoredPlayerSession?.();
  if (savedSession) {
    mpResumeSocketSession(savedSession);
    void mpRefreshPlayerProfile(savedSession);
  } else if (!window.playerProfile) {
    window.showPlayerRegistration?.();
  }
});
mpSocket.on("connect_error", (error) => {
  console.error("Could not connect to the multiplayer server.", error);
  mp$("#mp-status").textContent = "The player server is unavailable. Reconnect to sign in or register.";
  if (!window.getStoredPlayerSession?.() && !window.playerProfile) {
    window.showPlayerRegistration?.("Connect to the player server to sign in or register.");
  }
});
mpSocket.on("auth:success", ({ profile, sessionToken }) => {
  authenticatedSocketId = mpSocket.id;
  authenticatedSessionToken = sessionToken;
  authRequestedSocketId = null;
  authRequestedSessionToken = null;
  window.acceptPlayerSession?.(profile, sessionToken);
  flushSoloMatchOutbox();
  if (roomFromInvite && /^[A-Z0-9]{5}$/i.test(roomFromInvite) && !inviteJoinRequested) {
    inviteJoinRequested = true;
    const code = roomFromInvite.toUpperCase();
    mp$("#online-room-code").value = code;
    mpSocket.emit("room:join", {
      code,
      name: window.getActivePlayerDisplayName?.(profile) || profile.name,
      origin: window.location.origin,
    });
  }
});
mpSocket.on("auth:error", (error) => {
  authRequestedSocketId = null;
  authRequestedSessionToken = null;
  window.handlePlayerAuthError?.(error);
});
mpSocket.on("auth:logged-out", () => {
  activeRoom = null;
  inviteLink = "";
  lastTurn = null;
  window.handlePlayerLogout?.();
});
mpSocket.on("career:updated", (profile) => {
  window.updatePlayerProfile?.(profile);
});
mpSocket.on("career:error", (message) => mpToast(message));
mpSocket.on("app:error", (message) => {
  mpToast(message);
  mp$("#mp-rematch-start").disabled = false;
});
mpSocket.on("room:joined", ({ code, invite }) => {
  inviteLink = invite || `${window.location.origin}/?room=${code}`;
  tossLocked = false;
  tossRevealed = false;
  tossWinnerCanChoose = false;
  tossChoiceSent = false;
  moveLocked = false;
  lastTurn = null;
  window.clearTimeout(mpOverNoticeTimer);
  window.clearInterval(inningsBreakTimer);
  activeBreakEndsAt = null;
  mp$("#mp-arena-notice").hidden = true;
  mp$("#mp-arena-notice").classList.remove("innings-break-notice");
  mpRenderTossCalls([]);
  if (mp$("#mp-rematch-dialog").open) mp$("#mp-rematch-dialog").close();
  mpShowScreen();
  mp$("#mp-status").textContent = `Connected to room ${code}.`;
  mp$("#mp-lobby-message").textContent = "Waiting for players…";
  mpSetHands();
});
mpSocket.on("room:state", mpHandleState);
mpSocket.on("lobby:message", (message) => { mp$("#mp-lobby-message").textContent = message; });
mpSocket.on("room:player-left", ({ notice }) => {
  mpToast(notice);
});
mpSocket.on("room:dismantled", ({ reason }) => {
  activeRoom = null;
  inviteLink = "";
  lastTurn = null;
  window.clearInterval(countdownTimer);
  window.clearTimeout(mpOverNoticeTimer);
  window.clearInterval(inningsBreakTimer);
  activeBreakEndsAt = null;
  if (mp$("#mp-rematch-dialog").open) mp$("#mp-rematch-dialog").close();
  window.showScreen("home-screen");
  mpToast(reason);
});
mpSocket.on("match:started", () => {
  if (activeRoom?.phase === "playing") {
    mp$("#mp-message").textContent = "The match is ready. Make your move when it is your turn.";
  }
});
mpSocket.on("toss:locked", () => {
  tossLocked = true;
  mpDisableChoices("#mp-toss-choices");
  const otherTossPlayer = activeRoom?.mode === "team" ? "captain" : "player";
  mp$("#mp-message").textContent = `Toss hand locked. Waiting for the other ${otherTossPlayer}.`;
});
mpSocket.on("toss:progress", ({ lockedCount }) => {
  if (lockedCount === 1 && !tossLocked) {
    const otherTossPlayer = activeRoom?.mode === "team" ? "captain" : "player";
    mp$("#mp-message").textContent = `The other ${otherTossPlayer} has locked their toss hand. Choose yours.`;
  }
});
mpSocket.on("toss:result", mpShowTossResult);
mpSocket.on("turn:start", (turn) => {
  lastTurn = turn;
  moveLocked = false;
  moveRole = turn.role;
  mp$("#mp-toss-controls").hidden = true;
  mp$("#mp-move-controls").hidden = !turn.canPlay;
  if (turn.canPlay && activeRoom) mpRenderChoices(activeRoom.maxSign);
  mp$("#mp-move-prompt").textContent = turn.canPlay
    ? `Your turn to ${turn.role}. Your sign stays secret until both players lock in.`
    : `Waiting for ${turn.batter} to bat and ${turn.bowler} to bowl.`;
  mp$("#mp-role").textContent = turn.canPlay ? `YOUR TURN TO ${turn.role.toUpperCase()}` : "WAITING FOR THE ACTIVE PLAYERS";
  mpRenderArenaRoles(turn);
  mp$("#mp-message").textContent = turn.canPlay ? "Choose your sign before the 12-second timer ends." : "Your move is not needed this ball.";
  mpDisableChoices("#mp-move-choices", !turn.canPlay);
  turnEndsAt = Date.now() + turn.seconds * 1000;
  window.clearInterval(countdownTimer);
  const tick = () => {
    const remaining = Math.max(0, Math.ceil((turnEndsAt - Date.now()) / 1000));
    mp$("#mp-countdown").textContent = `${remaining}s`;
    mp$("#mp-countdown").classList.toggle("mp-countdown-warning", remaining <= 3);
    if (remaining === 0) window.clearInterval(countdownTimer);
  };
  tick();
  countdownTimer = window.setInterval(tick, 200);
});
mpSocket.on("turn:locked", () => {
  moveLocked = true;
  mpDisableChoices("#mp-move-choices");
  mp$("#mp-message").textContent = "Move locked. It stays hidden until both players lock in.";
});
mpSocket.on("turn:progress", ({ lockedCount }) => {
  if (lockedCount === 1 && !moveLocked) mp$("#mp-message").textContent = "Your opponent has locked in. Your move is still secret.";
});
mpSocket.on("ball:result", (result) => {
  window.clearInterval(countdownTimer);
  moveLocked = true;
  mp$("#mp-move-controls").hidden = true;
  const ownSign = moveRole === "bowler" ? result.bowlerSign : result.batterSign;
  const otherSign = moveRole === "bowler" ? result.batterSign : result.bowlerSign;
  const centerText = result.bothZero ? "BOWLED! BOTH THREW 0!" : result.out ? "HOWZAT! OUT!" : result.zeroMirror ? `ZERO MIRROR! +${result.runs}` : `+${result.runs} RUN${result.runs === 1 ? "" : "S"}!`;
  const message = result.bothZero
    ? "Both players threw 0. The batter is OUT!"
    : result.out
      ? `${result.batterName} played ${result.batterSign}; ${result.bowlerName} matched it. OUT!`
      : result.zeroMirror
        ? `ZERO MIRROR! The batter's 0 scores the bowler's ${result.bowlerSign}.`
        : `${result.batterName} scored ${result.runs} run${result.runs === 1 ? "" : "s"} with ${result.batterSign}.`;
  const fallbackMessage = result.randomFallbacks?.length
    ? ` A random ${result.randomFallbacks.join(" and ")} sign was used after the 12-second timeout.`
    : "";
  mpAnimateReveal(ownSign, otherSign, centerText, `${message}${fallbackMessage}`, result.out);
  mpRenderArenaRoles(lastTurn);
});
mpSocket.on("over:complete", (details) => {
  window.setTimeout(() => mpShowOverComplete(details), 620);
});
mpSocket.on("innings:break", mpShowInningsBreak);
mpSocket.on("innings:changed", ({ target }) => {
  mp$("#mp-message").textContent = `New innings. Chase ${target} to win!`;
  mpSetHands();
});
mpSocket.on("match:finished", ({ winner, reason, margin }) => {
  const winnerName = mpWinnerName(winner);
  mp$("#mp-message").textContent = reason === "overs" && winner !== "draw"
    ? `OVERS COMPLETED — ${winnerName} wins by ${margin} run${margin === 1 ? "" : "s"}!`
    : winner === "draw" ? winnerName : `${winnerName} wins the match!`;
  mp$("#mp-role").textContent = "FULL TIME";
  window.clearInterval(countdownTimer);
});
mpSocket.on("disconnect", () => {
  authenticatedSocketId = null;
  authenticatedSessionToken = null;
  authRequestedSocketId = null;
  authRequestedSessionToken = null;
  roomSocketConnectHandledId = null;
  if (activeRoom) mp$("#mp-status").textContent = "Connection lost. Reconnect to continue the match.";
});

function mpLeaveRoom() {
  mpSocket.emit("room:leave");
  activeRoom = null;
  inviteLink = "";
  lastTurn = null;
  if (mp$("#mp-rematch-dialog").open) mp$("#mp-rematch-dialog").close();
  window.clearInterval(countdownTimer);
  window.clearTimeout(mpOverNoticeTimer);
  window.clearInterval(inningsBreakTimer);
  activeBreakEndsAt = null;
  window.showScreen("home-screen");
}

mp$("#fill-team-bots").addEventListener("click", () => mpSocket.emit("room:fill-bots"));
mp$("#mp-rematch").addEventListener("click", () => {
  if (!mp$("#mp-rematch").disabled) mpSocket.emit("room:rematch");
});
mp$("#mp-rematch-start").addEventListener("click", () => {
  const overs = Number(mp$("#mp-rematch-overs").value);
  mp$("#mp-rematch-start").disabled = true;
  mpSocket.emit("room:rematch-setup", overs);
});
mp$("#mp-rematch-dialog").addEventListener("cancel", (event) => event.preventDefault());
mp$("#copy-invite").addEventListener("click", async () => {
  if (!inviteLink) return;
  try {
    await navigator.clipboard.writeText(inviteLink);
    mpToast("Invite link copied.");
  } catch (error) {
    console.error("Could not copy invite link.", error);
    mpToast(`Copy this invite link: ${inviteLink}`);
  }
});
mp$("#mp-leave").addEventListener("click", mpLeaveRoom);
mp$("#mp-leave-after-match").addEventListener("click", mpLeaveRoom);
mp$("#review-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const fields = new FormData(form);
  const review = {
    name: String(fields.get("name") || "").trim(),
    rating: Number(fields.get("rating")),
    comment: String(fields.get("comment") || "").trim(),
  };
  if (!review.name || review.name.length > 40 || !review.comment || review.comment.length > 400 ||
      !Number.isInteger(review.rating) || review.rating < 1 || review.rating > 5) {
    mpToast("Please add your name, a rating, and a review of up to 400 characters.");
    return;
  }
  try {
    const response = await fetch("/api/reviews", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(review),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Review could not be saved.");
    form.reset();
    await mpLoadReviews();
    mpToast("Thanks for sharing your review!");
  } catch (error) {
    console.error("Could not post public review.", error);
    mpToast(error.message || "Your review could not be saved.");
  }
});

if (roomFromInvite && /^[A-Z0-9]{5}$/i.test(roomFromInvite)) {
  mp$("#online-room-code").value = roomFromInvite.toUpperCase();
  mp$("#mp-status").textContent = "Invite code filled in. Enter your name and join the room.";
}
mpLoadReviews();
