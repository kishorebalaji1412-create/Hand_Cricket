"use strict";

const screens = [...document.querySelectorAll(".screen")];
const state = {
  maxSign: 6,
  oversLimit: 1,
  wicketLimit: 1,
  difficulty: "easy",
  soundOn: false,
  battingFirst: "you",
  inningsIndex: 0,
  innings: [],
  tossLocked: false,
  deliveryLocked: false,
  moveHistory: [],
  audioContext: null,
};
let overNoticeTimer = 0;

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const randomSign = (max) => Math.floor(Math.random() * max) + 1;
const randomGameSign = (max) => Math.floor(Math.random() * (max + 1));
const oversText = (balls) => `${Math.floor(balls / 6)}.${balls % 6}`;
const currentInnings = () => state.innings[state.inningsIndex];
const PLAYER_SESSION_KEY = "hand-cricket-player-session";
const LEGACY_PLAYER_PROFILE_KEY = "hc_player_profile";
let cachedPlayerSession = null;
window.playerProfile = null;

function readPlayerSessionCache() {
  try {
    const saved = JSON.parse(localStorage.getItem(PLAYER_SESSION_KEY) || "null");
    return saved && typeof saved === "object" ? saved : null;
  } catch (error) {
    console.warn("Could not read the cached player profile.", error);
    return null;
  }
}

function savePlayerSessionCache(value) {
  try {
    localStorage.setItem(PLAYER_SESSION_KEY, JSON.stringify(value));
  } catch (error) {
    console.error("Could not cache the player profile.", error);
    toast("Your profile is active, but could not be cached on this device.");
  }
}

function renderPlayerProfile(profile) {
  const stats = profile.stats || {};
  const matches = Array.isArray(profile.matches) ? profile.matches : [];
  $("#profile-name-badge").textContent = `${profile.name}${profile.nickname ? ` · ${profile.nickname}` : ""}`;
  $("#profile-email-badge").textContent = profile.email;
  const wins = stats.wins || 0;
  const losses = stats.losses || 0;
  $("#profile-record-badge").textContent = `${wins}W · ${losses}L`;
  $("#profile-record-badge").setAttribute("aria-label", `${wins} wins, ${losses} losses`);
  $("#profile-player-info").hidden = false;
  $("#profile-sign-in").hidden = true;
  $("#profile-pill").hidden = false;
  $("#profile-logout").hidden = false;
  $("#profile-identity").textContent = `${profile.name}${profile.nickname ? ` · ${profile.nickname}` : ""} · ${profile.email} · ${profile.preferredMode === 10 ? "Extended 0–10" : "Classic 0–6"}`;
  $("#profile-wins").textContent = String(stats.wins || 0);
  $("#profile-losses").textContent = String(stats.losses || 0);
  $("#profile-high-score").textContent = `${stats.highestScore || 0}${stats.highestScoreNotOut ? "*" : ""}`;
  $("#profile-win-rate").textContent = `${stats.matchesPlayed ? Math.round((stats.wins / stats.matchesPlayed) * 100) : 0}%`;
  $("#profile-career-totals").textContent = `${stats.matchesPlayed || 0} matches · ${stats.totalRuns || 0} career runs · ${stats.totalWickets || 0} wickets · ${stats.draws || 0} draws`;
  const history = $("#profile-match-history");
  history.replaceChildren();
  if (!matches.length) {
    const empty = document.createElement("p");
    empty.className = "profile-history-empty";
    empty.textContent = "Your completed matches will appear here.";
    history.append(empty);
    return;
  }
  for (const match of matches) {
    const item = document.createElement("article");
    item.className = "profile-match-item";
    const heading = document.createElement("div");
    heading.className = "profile-match-heading";
    const opponent = document.createElement("strong");
    opponent.textContent = `vs ${match.opponent || "Opponent"}`;
    const outcome = document.createElement("span");
    outcome.className = `profile-outcome ${String(match.outcome || "DRAW").toLowerCase()}`;
    outcome.textContent = match.outcome || "DRAW";
    heading.append(opponent, outcome);
    const score = document.createElement("p");
    score.className = "profile-match-score";
    score.textContent = match.score || "Score unavailable";
    const details = document.createElement("p");
    details.className = "profile-match-meta";
    const date = new Date(match.playedAt);
    const dateText = Number.isNaN(date.getTime()) ? "Date unavailable" : date.toLocaleString();
    details.textContent = `${match.mode || "MATCH"} · ${match.overs || "Overs unavailable"} · ${dateText}`;
    item.append(heading, score, details);
    history.append(item);
  }
}

window.getStoredPlayerSession = () => {
  cachedPlayerSession = readPlayerSessionCache();
  if (!cachedPlayerSession?.email || !cachedPlayerSession?.sessionToken) return null;
  return { email: cachedPlayerSession.email, sessionToken: cachedPlayerSession.sessionToken };
};

window.showPlayerRegistration = (message = "") => {
  const dialog = $("#welcome-dialog");
  const status = $("#welcome-status");
  dialog.style.display = "";
  dialog.removeAttribute("hidden");
  dialog.hidden = false;
  status.textContent = message;
  status.style.color = "";
  const cachedProfile = cachedPlayerSession?.profile;
  if (cachedProfile) {
    $("#player-email").value = cachedProfile.email || cachedPlayerSession.email || "";
    $("#player-name").value = cachedProfile.name || "";
    $("#player-nickname").value = cachedProfile.nickname || "";
    $("#player-preferred-mode").value = String(cachedProfile.preferredMode === 10 ? 10 : 6);
  }
  if (!dialog.open) dialog.showModal();
};

window.acceptPlayerSession = (profile, sessionToken) => {
  window.playerProfile = profile;
  cachedPlayerSession = { email: profile.email, sessionToken, profile };
  savePlayerSessionCache(cachedPlayerSession);
  renderPlayerProfile(profile);
  $("#online-name").value = profile.name;
  $("#team-name").value = profile.name;
  const mode = $(`input[name="mode"][value="${profile.preferredMode === 10 ? 10 : 6}"]`);
  if (mode) {
    mode.checked = true;
    updateSelectedControls();
  }
  $("#welcome-status").textContent = "";
  const registrationDialog = $("#welcome-dialog");
  if (registrationDialog.open) registrationDialog.close();
  registrationDialog.hidden = true;
  registrationDialog.style.display = "none";
  showScreen("home-screen");
};

window.updatePlayerProfile = (profile) => {
  if (!profile || profile.email !== window.playerProfile?.email) return;
  window.playerProfile = profile;
  cachedPlayerSession = { ...(cachedPlayerSession || {}), email: profile.email, profile };
  savePlayerSessionCache(cachedPlayerSession);
  renderPlayerProfile(profile);
};

window.clearPlayerSession = ({ preserveProfile = false } = {}) => {
  const cached = cachedPlayerSession || readPlayerSessionCache();
  cachedPlayerSession = preserveProfile && cached?.profile ? {
    email: cached.email,
    profile: cached.profile,
    sessionToken: null,
  } : null;
  try {
    if (cachedPlayerSession) localStorage.setItem(PLAYER_SESSION_KEY, JSON.stringify(cachedPlayerSession));
    else localStorage.removeItem(PLAYER_SESSION_KEY);
    localStorage.removeItem(LEGACY_PLAYER_PROFILE_KEY);
  } catch (error) {
    console.error("Could not clear the cached player session.", error);
  }
  window.playerProfile = null;
  $("#profile-sign-in").hidden = false;
  $("#profile-player-info").hidden = true;
  $("#profile-pill").hidden = true;
  $("#profile-logout").hidden = true;
};

window.handlePlayerAuthError = ({ code, message } = {}) => {
  if (code === "SESSION_INVALID") window.clearPlayerSession({ preserveProfile: true });
  if ($("#profile-dialog").open) $("#profile-dialog").close();
  window.showPlayerRegistration(message || "Sign in to continue.");
  $("#player-register-submit").disabled = false;
};

window.handlePlayerLogout = () => {
  window.clearPlayerSession();
  $("#profile-dialog").close();
  window.showPlayerRegistration("You have been signed out. Sign in or switch accounts to continue.");
};

function initializePlayerProfile() {
  const savedSession = window.getStoredPlayerSession();
  if (savedSession && cachedPlayerSession?.profile) {
    window.playerProfile = cachedPlayerSession.profile;
    renderPlayerProfile(cachedPlayerSession.profile);
  } else {
    window.showPlayerRegistration();
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializePlayerProfile, { once: true });
} else {
  initializePlayerProfile();
}

function showScreen(id) {
  for (const screen of screens) {
    const active = screen.id === id;
    screen.hidden = !active;
    screen.classList.toggle("active", active);
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function makeHandImage(value, ready = false) {
  const image = document.createElement("img");
  image.className = "hand-image";
  image.src = `hand gestures/${ready ? 0 : value}.jpg`;
  image.alt = "";
  image.draggable = false;
  return image;
}

function renderSignImages(container, value, { opponent = false, ready = false } = {}) {
  container.classList.toggle("opponent-hand", opponent);
  container.replaceChildren(makeHandImage(value, ready));
  container.setAttribute("aria-label", ready ? "Ready closed fist" : `Sign ${value}: ${gestureLabel(value)}`);
}

function renderReadyHands(playerHand, opponentHand) {
  renderSignImages(playerHand, 0, { ready: true });
  renderSignImages(opponentHand, 0, { opponent: true, ready: true });
  playerHand.classList.remove("revealed", "pumping");
  opponentHand.classList.remove("revealed", "pumping");
  playerHand.classList.add("idle");
  opponentHand.classList.add("idle");
}

function gestureLabel(value) {
  if (value === 0) return "Zero / Mirror";
  if (value === 1) return "Index finger";
  if (value === 2) return "V-sign";
  if (value === 3) return "Three fingers";
  if (value === 4) return "Four fingers";
  if (value === 5) return "Open palm";
  if (value === 6) return "Thumbs-up";
  if (value === 7) return "Thumb + index";
  if (value === 8) return "Thumb + index + middle";
  if (value === 9) return "Thumb + index + middle + ring";
  return "Full hand (6 + 4)";
}

function makeGestureButton(value, type) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `gesture-button${value === 0 ? " gesture-button-zero" : ""}`;
  button.dataset.value = String(value);
  button.setAttribute("aria-label", value === 0
    ? "Sign 0: Zero / Mirror. Scores the bowler's sign; out on 0."
    : `Sign ${value}: ${gestureLabel(value)}`);
  const images = document.createElement("span");
  images.className = "gesture-images";
  images.setAttribute("aria-hidden", "true");
  images.append(makeHandImage(value));
  const number = document.createElement("strong");
  number.textContent = value;
  const label = document.createElement("span");
  label.textContent = gestureLabel(value);
  button.append(images, number, label);
  if (value === 0) {
    const hint = document.createElement("small");
    hint.className = "gesture-hint";
    hint.textContent = "0 = Scores bowler's sign; Out on 0";
    button.append(hint);
  }
  button.addEventListener("click", () => type === "toss" ? playToss(value) : playDelivery(value));
  return button;
}

function renderGestureChoices() {
  const tossChoices = $("#toss-choices");
  const gameChoices = $("#game-choices");
  tossChoices.replaceChildren();
  gameChoices.replaceChildren();
  for (let value = 1; value <= state.maxSign; value += 1) {
    tossChoices.append(makeGestureButton(value, "toss"));
  }
  for (let value = 0; value <= state.maxSign; value += 1) {
    gameChoices.append(makeGestureButton(value, "game"));
  }
}

function getSetup() {
  const oversValue = $('input[name="overs"]:checked').value;
  return {
    maxSign: Number($('input[name="mode"]:checked').value),
    oversLimit: oversValue === "unlimited" ? Infinity : Number(oversValue),
    wicketLimit: Number($('input[name="wickets"]:checked').value),
    difficulty: $('input[name="difficulty"]:checked').value,
  };
}

function updateSelectedControls() {
  $$('input[type="radio"]').forEach((input) => {
    input.closest("label")?.classList.toggle("selected", input.checked);
  });
}

function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.add("visible");
  window.clearTimeout(toast.timer);
  toast.timer = window.setTimeout(() => el.classList.remove("visible"), 2600);
}

function applyTheme(theme) {
  const isDark = theme === "dark";
  document.documentElement.dataset.theme = isDark ? "dark" : "light";
  const button = $("#theme-toggle");
  button.textContent = isDark ? "🌙 Dark" : "☀️ Day";
  button.setAttribute("aria-label", `Switch to ${isDark ? "day" : "dark"} theme`);
  button.setAttribute("aria-pressed", String(isDark));
}

function initializeTheme() {
  try {
    applyTheme(localStorage.getItem("theme") === "dark" ? "dark" : "light");
  } catch (error) {
    console.warn("Could not read the saved theme preference.", error);
    applyTheme("light");
  }
}

function toggleTheme() {
  const nextTheme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  applyTheme(nextTheme);
  try {
    localStorage.setItem("theme", nextTheme);
  } catch (error) {
    console.error("Could not save the theme preference.", error);
    toast("Theme changed, but this preference could not be saved.");
  }
}

function playSound(kind = "tap") {
  if (!state.soundOn) return;
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  if (!AudioContext) return;
  state.audioContext ||= new AudioContext();
  const context = state.audioContext;
  if (context.state === "suspended") context.resume();
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  const now = context.currentTime;
  const notes = kind === "out" ? [280, 180] : kind === "run" ? [520, 760] : kind === "pump" ? [150, 88] : kind === "over" ? [880, 1175] : [390, 540];
  oscillator.type = kind === "pump" ? "triangle" : "sine";
  oscillator.frequency.setValueAtTime(notes[0], now);
  oscillator.frequency.setValueAtTime(notes[1], now + .09);
  gain.gain.setValueAtTime(.0001, now);
  gain.gain.exponentialRampToValueAtTime(.07, now + .015);
  gain.gain.exponentialRampToValueAtTime(.0001, now + .22);
  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.start(now);
  oscillator.stop(now + .23);
}

window.playGameSound = playSound;

function setSoundButtons() {
  for (const button of $$(".sound-button")) {
    button.setAttribute("aria-pressed", String(state.soundOn));
    button.setAttribute("aria-label", `${state.soundOn ? "Turn" : "Turn"} sound effects ${state.soundOn ? "off" : "on"}`);
    $("span", button).textContent = state.soundOn ? "Sound on" : "Sound off";
  }
}

function toggleSound() {
  state.soundOn = !state.soundOn;
  setSoundButtons();
  if (state.soundOn) playSound();
}

function createInnings(batter, first = false) {
  return { batter, runs: 0, wickets: 0, balls: 0, overRuns: 0, events: [], first, complete: false };
}

function startMatch() {
  const inningsDialog = $("#innings-break-dialog");
  if (inningsDialog.open) inningsDialog.close();
  window.clearTimeout(overNoticeTimer);
  $("#game-over-notice").hidden = true;
  Object.assign(state, getSetup(), {
    battingFirst: "you",
    inningsIndex: 0,
    innings: [],
    tossLocked: false,
    deliveryLocked: false,
    moveHistory: [],
  });
  renderGestureChoices();
  const tossArena = $("#toss-arena");
  tossArena.classList.remove("pumping", "screen-shake");
  $("#toss-center").textContent = "READY?";
  renderReadyHands($("#toss-player-hand"), $("#toss-ai-hand"));
  $("#toss-message").textContent = "Call odd or even and choose your sign to flip the coin.";
  $("#toss-actions").replaceChildren();
  $("#toss-actions").classList.remove("hidden-action");
  showScreen("toss-screen");
}

function displayHand(container, value, opponent = false) {
  container.classList.remove("idle", "pumping");
  renderSignImages(container, value, { opponent });
  void container.offsetWidth;
  container.classList.add("revealed");
}

function addActionButton(text, callback, className = "primary-button") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = text;
  button.addEventListener("click", callback);
  return button;
}

function playToss(playerSign) {
  if (state.tossLocked) return;
  state.tossLocked = true;
  $("#toss-choices").querySelectorAll("button").forEach((button) => { button.disabled = true; });
  const aiSign = randomSign(state.maxSign);
  const call = $('input[name="call"]:checked').value;
  const won = (playerSign + aiSign) % 2 === (call === "even" ? 0 : 1);
  const playerHand = $("#toss-player-hand");
  const aiHand = $("#toss-ai-hand");
  renderReadyHands(playerHand, aiHand);
  playerHand.classList.remove("idle");
  aiHand.classList.remove("idle");
  $("#toss-arena").classList.remove("screen-shake");
  $("#toss-arena").classList.add("pumping");
  $("#toss-center").textContent = "1... 2... THROW!";
  $("#toss-message").textContent = "Pump... pump... throw!";
  playSound("pump");
  window.setTimeout(() => {
    $("#toss-arena").classList.remove("pumping");
    displayHand(playerHand, playerSign);
    displayHand(aiHand, aiSign, true);
    const sum = playerSign + aiSign;
    $("#toss-center").textContent = won ? "YOU WIN THE TOSS" : "COMPUTER WINS";
    $("#toss-message").textContent = `You called ${call}. ${playerSign} + ${aiSign} = ${sum}, ${sum % 2 ? "odd" : "even"}.`;
    const actions = $("#toss-actions");
    actions.replaceChildren();
    if (won) {
      $("#toss-message").textContent += " You won the toss — choose your innings.";
      actions.append(
        addActionButton("Bat first", () => beginMatch("you")),
        addActionButton("Bowl first", () => beginMatch("computer"), "outline-button"),
      );
      playSound("run");
    } else {
      const aiChoice = Math.random() < .5 ? "computer" : "you";
      $("#toss-message").textContent += ` Computer won the toss and chose to ${aiChoice === "computer" ? "bat" : "bowl"} first.`;
      actions.classList.add("hidden-action");
      window.setTimeout(() => beginMatch(aiChoice), 1250);
    }
  }, 620);
}

function beginMatch(battingFirst) {
  state.battingFirst = battingFirst;
  state.innings = [createInnings(battingFirst, true)];
  state.inningsIndex = 0;
  renderGestureChoices();
  showScreen("game-screen");
  updateGameScreen();
}

function predictPlayerSign() {
  if (!state.moveHistory.length) return randomGameSign(state.maxSign);
  const weights = Array(state.maxSign + 1).fill(1);
  state.moveHistory.slice(-8).forEach((move, index, recent) => {
    const recency = 1 + index / Math.max(1, recent.length);
    weights[move] += recency;
  });
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let choice = Math.random() * total;
  for (let index = 0; index < weights.length; index += 1) {
    choice -= weights[index];
    if (choice <= 0) return index;
  }
  return state.maxSign;
}

function computerSign(batting) {
  if (state.difficulty === "easy") return randomGameSign(state.maxSign);
  if (state.difficulty === "medium") {
    return Math.random() < .7 ? predictPlayerSign() : randomGameSign(state.maxSign);
  }
  const predicted = predictPlayerSign();
  if (!batting) {
    if (predicted === 0 || (predicted >= 6 && Math.random() < .25)) return 0;
    return predicted;
  }
  const options = Array.from({ length: state.maxSign + 1 }, (_, index) => index).filter((value) => value !== predicted);
  return options[Math.floor(Math.random() * options.length)] ?? predicted;
}

function resolveSigns(batterSign, bowlerSign) {
  const bothZero = batterSign === 0 && bowlerSign === 0;
  const isOut = bothZero || (batterSign !== 0 && batterSign === bowlerSign);
  const zeroMirror = batterSign === 0 && bowlerSign !== 0;
  const runs = isOut ? 0 : zeroMirror ? bowlerSign : batterSign;
  return { isOut, zeroMirror, bothZero, runs };
}

function updateGameScreen(message, { preserveReveal = false, enableChoices = true } = {}) {
  const innings = currentInnings();
  const chasing = state.inningsIndex === 1;
  const isUserBatting = innings.batter === "you";
  const overText = Number.isFinite(state.oversLimit) ? `of ${state.oversLimit}` : "unlimited";
  $("#innings-label").textContent = chasing ? "SECOND INNINGS · THE CHASE" : "FIRST INNINGS";
  $("#game-title").textContent = isUserBatting ? (chasing ? "Chase it down." : "Your innings.") : (chasing ? "Defend the total." : "Time to bowl.");
  $("#game-subtitle").textContent = isUserBatting ? "Choose your hand sign. Make it count." : "Pick a sign to bowl your delivery.";
  $("#batting-name").textContent = isUserBatting ? "YOU" : "COMPUTER";
  $("#score-runs").textContent = innings.runs;
  $("#score-wickets").textContent = innings.wickets;
  $("#score-overs").textContent = `${oversText(innings.balls)} overs`;
  $("#overs-display").textContent = oversText(innings.balls);
  $("#overs-limit").textContent = overText;
  $("#run-rate").textContent = innings.balls ? (innings.runs / (innings.balls / 6)).toFixed(2) : "0.00";
  $("#target-stat").hidden = !chasing;
  if (chasing) {
    const target = state.innings[0].runs + 1;
    $("#target-display").textContent = target;
    $("#runs-needed").textContent = `${Math.max(0, target - innings.runs)} to win`;
  }
  $("#you-role").textContent = `YOU · ${isUserBatting ? "BATTER" : "BOWLER"}`;
  $("#computer-role").textContent = `COMPUTER · ${isUserBatting ? "BOWLER" : "BATTER"}`;
  $("#play-turn").innerHTML = `<span class="live-dot"></span> YOUR TURN TO ${isUserBatting ? "BAT" : "BOWL"}`;
  $("#delivery-number").textContent = `BALL ${innings.balls + 1}`;
  $("#delivery-message").textContent = message || (isUserBatting ? "Pick a number to play your shot." : "Choose your bowling sign.");
  if (!preserveReveal) {
    const arena = $("#game-arena");
    arena.classList.remove("pumping", "screen-shake", "returning");
    renderReadyHands($("#you-hand"), $("#computer-hand"));
    $("#duel-center").textContent = "READY?";
    $("#duel-center").classList.remove("impact-out", "impact-runs");
  }
  $("#game-choices").querySelectorAll("button").forEach((button) => { button.disabled = !enableChoices; });
  renderCommentary();
}

function addCommentary(event) {
  const innings = currentInnings();
  innings.events.unshift(event);
  renderCommentary();
}

function renderCommentary() {
  const feed = $("#commentary-feed");
  const allEvents = state.innings.flatMap((innings, index) => innings.events.map((event) => ({ ...event, inningsIndex: index })));
  $("#commentary-count").textContent = allEvents.length;
  feed.replaceChildren();
  if (!allEvents.length) {
    const empty = document.createElement("li");
    empty.className = "empty-commentary";
    empty.textContent = "The crowd is waiting. Make the first move.";
    feed.append(empty);
    return;
  }
  for (const event of allEvents.slice(0, 30)) {
    const row = document.createElement("li");
    row.className = `commentary-entry${event.out ? " wicket" : ""}${event.overEnd ? " over-divider" : ""}`;
    const ball = document.createElement("span");
    ball.className = "commentary-ball";
    ball.textContent = event.overEnd ? "OVER" : `${event.inningsIndex + 1}.${event.overBall}`;
    const text = document.createElement("p");
    if (event.overEnd) {
      const strong = document.createElement("strong");
      strong.textContent = event.description;
      text.append(strong);
    } else {
      text.innerHTML = event.description;
    }
    row.append(ball, text);
    feed.append(row);
  }
}

function showOverComplete(innings, overNumber, overRuns) {
  const notice = $("#game-over-notice");
  const remainingBalls = Number.isFinite(state.oversLimit)
    ? state.oversLimit * 6 - innings.balls
    : null;
  const remaining = remainingBalls === null
    ? "Unlimited overs"
    : `${Math.floor(remainingBalls / 6)} over${Math.floor(remainingBalls / 6) === 1 ? "" : "s"}${remainingBalls % 6 ? ` ${remainingBalls % 6} ball${remainingBalls % 6 === 1 ? "" : "s"}` : ""} left`;
  $("#game-over-number").textContent = `End of Over ${overNumber}`;
  $("#game-over-runs").textContent = `${overRuns} run${overRuns === 1 ? "" : "s"} in this over`;
  $("#game-over-score").textContent = `Score: ${innings.runs}/${innings.wickets} · ${remaining}`;
  notice.hidden = false;
  window.clearTimeout(overNoticeTimer);
  overNoticeTimer = window.setTimeout(() => { notice.hidden = true; }, 1500);
}

function playDelivery(userSign) {
  if (state.deliveryLocked) return;
  state.deliveryLocked = true;
  const innings = currentInnings();
  const userBatting = innings.batter === "you";
  const aiSign = computerSign(!userBatting);
  const playerHand = $("#you-hand");
  const aiHand = $("#computer-hand");
  const arena = $("#game-arena");
  const center = $("#duel-center");
  $("#game-choices").querySelectorAll("button").forEach((button) => { button.disabled = true; });
  playerHand.classList.remove("idle", "revealed");
  aiHand.classList.remove("idle", "revealed");
  arena.classList.remove("screen-shake", "returning");
  arena.classList.add("pumping");
  center.classList.remove("impact-out", "impact-runs");
  center.textContent = "1... 2... THROW!";
  $("#delivery-message").textContent = "Pump... pump... throw!";
  playSound("pump");

  window.setTimeout(() => {
    arena.classList.remove("pumping");
    displayHand(playerHand, userSign);
    displayHand(aiHand, aiSign, true);
    const batterSign = userBatting ? userSign : aiSign;
    const bowlerSign = userBatting ? aiSign : userSign;
    const { isOut, zeroMirror, bothZero, runs } = resolveSigns(batterSign, bowlerSign);
    innings.balls += 1;
    state.moveHistory.push(userSign);
    if (isOut) {
      innings.wickets += 1;
      center.textContent = bothZero ? "BOWLED! Both threw 0!" : "HOWZAT! OUT!";
      center.classList.add("impact-out");
      arena.classList.add("screen-shake");
      $("#delivery-message").textContent = bothZero
        ? "BOWLED! Both threw 0!"
        : `${batterSign} meets ${bowlerSign} — ${userBatting ? "you're" : "computer is"} OUT!`;
    } else {
      innings.runs += runs;
      innings.overRuns += runs;
      center.textContent = zeroMirror
        ? `ZERO MIRROR! +${runs} RUNS!`
        : runs === 6 ? "+6 SIX!" : runs === 10 ? "+10!" : `+${runs} RUNS!`;
      center.classList.add("impact-runs");
      $("#delivery-message").textContent = zeroMirror
        ? `ZERO MIRROR! Stole +${runs} runs from the bowler!`
        : `${userBatting ? "You" : "Computer"} played ${batterSign}; the bowler showed ${bowlerSign}. ${runs} run${runs === 1 ? "" : "s"}!`;
    }
    const ballInOver = (innings.balls - 1) % 6 + 1;
    const batterName = userBatting ? "You" : "Computer";
    const bowlerName = userBatting ? "Computer" : "You";
    const description = bothZero
      ? "<strong>BOWLED! Both threw 0!</strong> The batter is OUT."
      : isOut
        ? `<strong>${batterName} is OUT!</strong> Both played ${batterSign}.`
        : zeroMirror
          ? `<strong>ZERO MIRROR!</strong> Stole +${runs} runs from the bowler.`
          : `<strong>${batterName} gets ${runs}!</strong> ${batterSign} against ${bowlerName}'s ${bowlerSign}.`;
    addCommentary({ overBall: `${Math.floor((innings.balls - 1) / 6)}.${ballInOver}`, description, out: isOut });
    updateGameScreen($("#delivery-message").textContent, { preserveReveal: true, enableChoices: false });
    playSound(isOut ? "out" : "run");

    const chasedTarget = state.inningsIndex === 1 && innings.runs >= state.innings[0].runs + 1;
    const oversFinished = Number.isFinite(state.oversLimit) && innings.balls >= state.oversLimit * 6;
    const wicketsFinished = innings.wickets >= state.wicketLimit;
    const inningsFinished = chasedTarget || oversFinished || wicketsFinished;
    const overFinished = innings.balls % 6 === 0;
    if (overFinished && !inningsFinished) {
      const overNumber = innings.balls / 6;
      const overRuns = innings.overRuns;
      innings.overRuns = 0;
      addCommentary({
        overEnd: true,
        overBall: `${overNumber}.6`,
        description: `--- END OF OVER ${overNumber} ---`,
      });
      showOverComplete(innings, overNumber, overRuns);
      playSound("over");
    }
    if (inningsFinished) {
      innings.complete = true;
      window.setTimeout(() => endInnings(), 1250);
    } else {
      window.setTimeout(() => {
        arena.classList.remove("screen-shake");
        arena.classList.add("returning");
        renderReadyHands(playerHand, aiHand);
        center.classList.remove("impact-out", "impact-runs");
        center.textContent = "READY?";
        window.setTimeout(() => arena.classList.remove("returning"), 360);
        $("#game-choices").querySelectorAll("button").forEach((button) => { button.disabled = false; });
        state.deliveryLocked = false;
      }, overFinished ? 1500 : 1250);
    }
  }, 620);
}

function endInnings() {
  if (state.inningsIndex === 0) {
    const first = state.innings[0];
    const allOut = first.wickets >= state.wicketLimit;
    const dialog = $("#innings-break-dialog");
    $("#innings-break-title").textContent = allOut
      ? "1ST INNINGS COMPLETE — ALL OUT!"
      : "1ST INNINGS COMPLETE — OVERS FINISHED!";
    $("#innings-break-reason").textContent = allOut
      ? "All Out!"
      : `All ${state.oversLimit} Overs Completed!`;
    $("#innings-break-score").textContent = `1st Innings Final Score: ${first.runs}/${first.wickets} in ${oversText(first.balls)} overs`;
    const oversLabel = Number.isFinite(state.oversLimit) ? state.oversLimit : "unlimited";
    $("#innings-break-target").textContent = `Target to Win: ${first.runs + 1} runs in ${oversLabel} overs`;
    if (!dialog.open) dialog.showModal();
    return;
  }
  finishMatch();
}

function startSecondInnings() {
  const dialog = $("#innings-break-dialog");
  if (dialog.open) dialog.close();
  state.inningsIndex = 1;
  state.innings.push(createInnings(state.battingFirst === "you" ? "computer" : "you"));
  state.deliveryLocked = false;
  updateGameScreen(`First innings complete: ${state.innings[0].runs} runs. Target: ${state.innings[0].runs + 1}.`);
}

function finishMatch() {
  const first = state.innings[0];
  const second = state.innings[1];
  const winner = second.runs > first.runs ? second.batter : first.batter;
  const userWon = winner === "you";
  const oversFinishedWithoutTarget = Number.isFinite(state.oversLimit) &&
    second.balls >= state.oversLimit * 6 && second.runs < state.innings[0].runs + 1;
  const winByRuns = first.runs - second.runs;
  $("#winner-announcement").textContent = oversFinishedWithoutTarget && !userWon
    ? `OVERS COMPLETED — Computer wins by ${winByRuns} run${winByRuns === 1 ? "" : "s"}!`
    : oversFinishedWithoutTarget
      ? `OVERS COMPLETED — You win by ${winByRuns} run${winByRuns === 1 ? "" : "s"}!`
      : userWon ? "You win. What a chase!" : "Computer wins this one.";
  $("#summary-detail").textContent = second.runs > first.runs
    ? `${second.batter === "you" ? "You" : "Computer"} chased down ${first.runs + 1} with ${state.wicketLimit - second.wickets} wicket${state.wicketLimit - second.wickets === 1 ? "" : "s"} to spare.`
    : `${first.batter === "you" ? "Your" : "Computer's"} first-innings total was too much to chase.`;
  $("#summary-title").textContent = userWon ? "A winning innings." : "Back to the nets.";
  $("#summary-format").textContent = `${state.maxSign + 1} SIGNS · ${Number.isFinite(state.oversLimit) ? `${state.oversLimit} OVER${state.oversLimit === 1 ? "" : "S"}` : "UNLIMITED"}`;
  const scorecard = $("#final-scorecard");
  scorecard.replaceChildren();
  const header = document.createElement("div");
  header.className = "scorecard-row scorecard-header";
  header.innerHTML = "<span>INNINGS</span><span>SCORE</span><span>OVERS</span><span>RUN RATE</span>";
  scorecard.append(header);
  for (const innings of state.innings) {
    const row = document.createElement("div");
    row.className = "scorecard-row";
    const team = document.createElement("strong");
    team.className = "innings-team";
    team.textContent = innings.batter === "you" ? "You" : "Computer";
    const score = document.createElement("strong");
    score.className = "innings-score";
    score.textContent = `${innings.runs}/${innings.wickets}`;
    const overs = document.createElement("span");
    overs.textContent = oversText(innings.balls);
    const rate = document.createElement("span");
    rate.textContent = innings.balls ? (innings.runs / (innings.balls / 6)).toFixed(2) : "0.00";
    row.append(team, score, overs, rate);
    scorecard.append(row);
  }
  const playerInnings = state.innings.find((innings) => innings.batter === "you");
  const computerInnings = state.innings.find((innings) => innings.batter === "computer");
  if (playerInnings && computerInnings) {
    window.reportSoloMatch?.({
      matchId: window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      opponent: `Computer (${state.difficulty[0].toUpperCase()}${state.difficulty.slice(1)})`,
      userScore: { runs: playerInnings.runs, wickets: playerInnings.wickets, balls: playerInnings.balls },
      opponentScore: { runs: computerInnings.runs, wickets: computerInnings.wickets, balls: computerInnings.balls },
      runs: playerInnings.runs,
      wickets: computerInnings.wickets,
      highScore: playerInnings.runs,
      overs: Number.isFinite(state.oversLimit) ? state.oversLimit : "unlimited",
    });
  }
  showScreen("summary-screen");
}

function loadReviews() {
  try {
    const saved = JSON.parse(localStorage.getItem("hand-cricket-reviews") || "[]");
    return Array.isArray(saved) ? saved.filter((review) =>
      review && typeof review.name === "string" && typeof review.comment === "string" &&
      Number.isInteger(review.rating) && review.rating >= 1 && review.rating <= 5,
    ).slice(0, 40) : [];
  } catch (error) {
    console.warn("Could not read saved reviews.", error);
    return [];
  }
}

function renderReviews() {
  const reviews = loadReviews();
  $("#review-count").textContent = `${reviews.length} review${reviews.length === 1 ? "" : "s"}`;
  const list = $("#review-list");
  list.replaceChildren();
  if (!reviews.length) {
    const empty = document.createElement("p");
    empty.className = "reviews-empty";
    empty.textContent = "No reviews yet. Be the first to share what you think of the game.";
    list.append(empty);
    return;
  }
  for (const review of reviews) {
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
    list.append(item);
  }
}

function postReview(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const formData = new FormData(form);
  const review = {
    name: String(formData.get("name")).trim(),
    rating: Number(formData.get("rating")),
    comment: String(formData.get("comment")).trim(),
  };
  if (!review.name || !review.comment || !Number.isInteger(review.rating) || review.rating < 1 || review.rating > 5) {
    toast("Please add your name, a rating, and a review.");
    return;
  }
  try {
    const reviews = loadReviews();
    reviews.unshift(review);
    localStorage.setItem("hand-cricket-reviews", JSON.stringify(reviews.slice(0, 40)));
    renderReviews();
    form.reset();
    toast("Thanks for sharing your review!");
  } catch (error) {
    console.error("Could not save your review.", error);
    toast("Your review could not be saved on this device.");
  }
}

document.addEventListener("change", (event) => {
  if (event.target.matches('input[type="radio"]')) updateSelectedControls();
});
function submitPlayerRegistration(event) {
  event.preventDefault();
  const form = $("#player-registration-form");
  if (!form.reportValidity()) return;
  const fields = new FormData(form);
  const credentials = {
    email: String(fields.get("email") || "").trim().toLowerCase(),
    name: String(fields.get("name") || "").trim(),
    nickname: String(fields.get("nickname") || "").trim(),
    preferredMode: Number(fields.get("preferredMode")),
  };
  const submitButton = $("#player-register-submit");
  $("#player-email").value = credentials.email;
  submitButton.disabled = true;
  submitButton.textContent = "Signing in...";
  const status = $("#welcome-status");
  status.style.color = "";
  status.textContent = "Signing in...";
  const authenticate = typeof window.requestPlayerAuthentication === "function"
    ? () => window.requestPlayerAuthentication(credentials)
    : async () => {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 6000);
      try {
        const response = await fetch("/api/player/auth", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(credentials),
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok || !data?.ok) {
          throw new Error(data?.error || `Sign-in failed with HTTP ${response.status}.`);
        }
        if (!data.player || typeof data.sessionToken !== "string") {
          throw new Error("The player server returned an incomplete sign-in response.");
        }
        if (typeof window.applyAuthenticatedPlayer === "function") {
          window.applyAuthenticatedPlayer(data);
        } else {
          window.acceptPlayerSession(data.player, data.sessionToken);
        }
        return data;
      } catch (error) {
        if (error.name === "AbortError") {
          throw new Error("Sign-in timed out after 6 seconds. Check your connection and try again.");
        }
        throw error;
      } finally {
        window.clearTimeout(timeoutId);
      }
    };
  Promise.resolve().then(authenticate).catch((error) => {
    console.error("Could not sign in the player.", error);
    status.textContent = error.message || "Player registration is temporarily unavailable.";
    status.style.color = "var(--red)";
  }).finally(() => {
    submitButton.disabled = false;
    submitButton.textContent = "Continue to the match";
    if (status.textContent === "Signing in...") status.textContent = "";
  });
}
$("#player-registration-form").addEventListener("submit", submitPlayerRegistration);
$("#player-register-submit").addEventListener("click", submitPlayerRegistration);
$("#welcome-dialog").addEventListener("cancel", (event) => event.preventDefault());
$("#profile-pill").addEventListener("click", () => {
  if ((window.playerProfile || cachedPlayerSession?.profile) && !$("#profile-dialog").open) $("#profile-dialog").showModal();
});
$("#profile-sign-in").addEventListener("click", () => window.showPlayerRegistration?.());
$("#profile-close").addEventListener("click", () => $("#profile-dialog").close());
$("#profile-logout").addEventListener("click", () => window.logoutPlayerSession?.());
$("#profile-dialog-logout").addEventListener("click", () => window.logoutPlayerSession?.());
$("#innings-break-dialog").addEventListener("cancel", (event) => event.preventDefault());
$("#start-match").addEventListener("click", startMatch);
$("#theme-toggle").addEventListener("click", toggleTheme);
$("#toss-sound-toggle").addEventListener("click", toggleSound);
$("#game-sound-toggle").addEventListener("click", toggleSound);
$("#mp-sound-toggle").addEventListener("click", toggleSound);
$("#innings-break-start").addEventListener("click", startSecondInnings);
[
  ["create-online-room", "create", "online"],
  ["join-online-room", "join", "online"],
  ["create-team-room", "create", "team"],
  ["join-team-room", "join", "team"],
].forEach(([id, action, mode]) => {
  $(`#${id}`).addEventListener("click", (event) => {
    event.preventDefault();
    if (typeof window.requestMultiplayerRoom !== "function") {
      console.error("The multiplayer room handler is unavailable.");
      $("#mp-status").textContent = "The room feature could not be loaded. Refresh and try again.";
      return;
    }
    window.requestMultiplayerRoom(action, mode);
  });
});
$("#review-form").addEventListener("submit", (event) => {
  if (!window.phase2HandlesReviews) postReview(event);
});
initializeTheme();
$("#play-again").addEventListener("click", startMatch);
$("#change-mode").addEventListener("click", () => showScreen("home-screen"));
$$(".back-button").forEach((button) => button.addEventListener("click", () => showScreen(button.dataset.screen)));
let heroSign = 0;
const heroHand = $("#hero-hand");
const heroSignNumber = $("#hero-sign-number");
const heroHandImages = Array.from({ length: 11 }, (_, sign) => {
  const image = new Image();
  image.src = `hand gestures/${sign}.jpg`;
  return image;
});
heroHand.src = heroHandImages[heroSign].src;
window.setInterval(() => {
  heroHand.classList.add("is-changing");
  window.setTimeout(() => {
    heroSign = (heroSign + 1) % heroHandImages.length;
    heroHand.src = heroHandImages[heroSign].src;
    heroSignNumber.textContent = String(heroSign).padStart(2, "0");
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => heroHand.classList.remove("is-changing"));
    });
  }, 180);
}, 1200);
renderReviews();
