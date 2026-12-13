"use strict";

const express = require("express");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { Server } = require("socket.io");
const { initializeStorage } = require("./db");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = Number(process.env.PORT) || 8000;
const rooms = new Map();
const activeSessions = new Map();
const authenticatingEmails = new Set();
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
let storage;

app.use((request, response, next) => {
  const extension = path.extname(request.path).toLowerCase();
  if (request.path === "/" || [".html", ".js", ".css"].includes(extension)) {
    response.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  }
  next();
});
app.use(express.json({ limit: "2kb" }));
app.get("/api/reviews", async (_request, response) => {
  try {
    response.json(await storage.listReviews(40));
  } catch (error) {
    console.error("Could not read public reviews.", error);
    response.status(500).json({ error: "Reviews could not be loaded." });
  }
});

app.post("/api/reviews", async (request, response) => {
  const { name, rating, comment } = request.body || {};
  if (
    typeof name !== "string" || !name.trim() || name.trim().length > 40 ||
    !Number.isInteger(rating) || rating < 1 || rating > 5 ||
    typeof comment !== "string" || !comment.trim() || comment.trim().length > 400
  ) {
    return response.status(400).json({ error: "Enter a name, a 1–5 star rating, and a review of up to 400 characters." });
  }

  try {
    const review = { name: name.trim(), rating, comment: comment.trim(), createdAt: new Date().toISOString() };
    response.status(201).json(await storage.addReview(review));
  } catch (error) {
    console.error("Could not save public review.", error);
    response.status(500).json({ error: "Your review could not be saved." });
  }
});

app.post("/api/player/auth", async (request, response) => {
  const data = objectOrEmpty(request.body);
  const email = normalizeEmail(data.email);
  const name = typeof data.name === "string" ? data.name.trim().replace(/\s+/g, " ") : "";
  const nickname = typeof data.nickname === "string" ? data.nickname.trim().replace(/\s+/g, " ") : "";
  const preferredMode = Number(data.preferredMode);
  if (!email || !name || name.length > 40 || nickname.length > 24 || ![6, 10].includes(preferredMode)) {
    return response.status(400).json({ ok: false, error: "Enter a valid email, player name, optional nickname, and hand mode." });
  }
  if (authenticatingEmails.has(email)) {
    return response.status(409).json({ ok: false, error: "This email is currently active in another session." });
  }

  authenticatingEmails.add(email);
  try {
    const sessionToken = typeof data.sessionToken === "string" && data.sessionToken
      ? data.sessionToken
      : crypto.randomBytes(32).toString("base64url");
    const player = await storage.authenticatePlayer({
      email,
      name,
      nickname,
      preferredMode,
      stats: emptyPlayerStats(),
      matches: [],
    }, sessionToken);
    if (!player) {
      return response.status(409).json({ ok: false, error: "This email is currently active in another session." });
    }
    const active = activeSessions.get(email);
    if (active && active.sessionToken !== sessionToken) {
      activeSessions.delete(email);
      const oldSocket = io.sockets.sockets.get(active.socketId);
      if (oldSocket) {
        delete oldSocket.data.authenticatedEmail;
        delete oldSocket.data.sessionToken;
        delete oldSocket.data.playerProfile;
        oldSocket.emit("auth:logged-out");
        oldSocket.disconnect(true);
      }
    } else if (active && !io.sockets.sockets.has(active.socketId)) {
      activeSessions.delete(email);
    }
    response.json({ ok: true, player: publicPlayer(player), sessionToken });
  } catch (error) {
    console.error("Could not register or sign in player over HTTP.", error);
    response.status(503).json({ ok: false, error: "Player sign-in is temporarily unavailable." });
  } finally {
    authenticatingEmails.delete(email);
  }
});

app.post("/api/player/logout", async (request, response) => {
  const { email, sessionToken } = objectOrEmpty(request.body);
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail || typeof sessionToken !== "string" || !sessionToken) {
    return response.status(400).json({ ok: false, error: "A valid email and session token are required." });
  }
  try {
    const released = await storage.releasePlayerSession(normalizedEmail, sessionToken);
    if (!released) return response.status(401).json({ ok: false, error: "This player session is no longer active." });
    const active = activeSessions.get(normalizedEmail);
    if (active?.sessionToken === sessionToken) {
      const socket = io.sockets.sockets.get(active.socketId);
      if (socket) {
        delete socket.data.authenticatedEmail;
        delete socket.data.sessionToken;
        delete socket.data.playerProfile;
      }
      activeSessions.delete(normalizedEmail);
    }
    response.json({ ok: true });
  } catch (error) {
    console.error("Could not release player session over HTTP.", error);
    response.status(500).json({ ok: false, error: error.message });
  }
});

app.post("/api/player/match", async (request, response) => {
  const { email, sessionToken, matchResult } = objectOrEmpty(request.body);
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail || typeof sessionToken !== "string" || !sessionToken) {
    return response.status(400).json({ ok: false, error: "A valid email and session token are required." });
  }
  try {
    const result = await saveCareerMatch(normalizedEmail, sessionToken, matchResult);
    if (!result.ok) return response.status(result.status).json({ ok: false, error: result.error });
    response.json({ ok: true, player: result.player });
  } catch (error) {
    console.error("Could not save career match over HTTP.", error);
    response.status(500).json({ ok: false, error: error.message });
  }
});

app.get("/api/player/me", async (request, response) => {
  const email = normalizeEmail(request.query.email);
  const sessionToken = request.query.sessionToken;
  if (!email || typeof sessionToken !== "string" || !sessionToken) {
    return response.status(400).json({ ok: false, error: "A valid email and session token are required." });
  }
  try {
    const player = await storage.findPlayer(email);
    if (!player || player.sessionActive !== true || !sessionMatches(player.sessionToken, sessionToken)) {
      return response.status(401).json({ ok: false, error: "Your saved session expired. Sign in again." });
    }
    response.json({ ok: true, player: publicPlayer(player) });
  } catch (error) {
    console.error("Could not load player profile over HTTP.", error);
    response.status(500).json({ ok: false, error: error.message });
  }
});

app.post("/api/room/create", async (request, response) => {
  const data = objectOrEmpty(request.body);
  try {
    const player = await getRoomPlayerFromRequest(data);
    if (typeof data.name !== "string" || !data.name.trim()) {
      return response.status(400).json({ ok: false, error: "Enter your name before creating a room." });
    }
    const { socket, events } = makeHttpRoomSocket(player);
    makeRoom(socket, data);
    const failure = events.find((event) => event.name === "app:error");
    if (failure) return response.status(400).json({ ok: false, error: failure.data });
    const joined = events.find((event) => event.name === "room:joined");
    const room = joined && rooms.get(joined.data.code);
    if (!room) throw new Error("The room was not created.");
    response.status(200).json({
      ok: true,
      room: { ...roomStateForPlayer(room, socket.id), invite: joined.data.invite },
    });
  } catch (error) {
    if (!error.status) console.error("Could not create room over HTTP.", error);
    response.status(error.status || 503).json({
      ok: false,
      error: error.status ? error.message : "The room could not be created.",
    });
  }
});

app.post("/api/room/join", async (request, response) => {
  const data = objectOrEmpty(request.body);
  try {
    const player = await getRoomPlayerFromRequest(data);
    if (typeof data.name !== "string" || !data.name.trim()) {
      return response.status(400).json({ ok: false, error: "Enter your name before joining a room." });
    }
    const { socket, events } = makeHttpRoomSocket(player);
    joinRoom(socket, data);
    const failure = events.find((event) => event.name === "app:error");
    if (failure) return response.status(400).json({ ok: false, error: failure.data });
    const joined = events.find((event) => event.name === "room:joined");
    const room = joined && rooms.get(joined.data.code);
    if (!room) throw new Error("The room could not be joined.");
    response.status(200).json({
      ok: true,
      room: { ...roomStateForPlayer(room, socket.id), invite: joined.data.invite },
    });
  } catch (error) {
    if (!error.status) console.error("Could not join room over HTTP.", error);
    response.status(error.status || 503).json({
      ok: false,
      error: error.status ? error.message : "The room could not be joined.",
    });
  }
});

app.use((error, _request, response, next) => {
  if (response.headersSent) return next(error);
  console.error("Request middleware failed.", error);
  response.status(error.status || 500).json({ ok: false, error: error.message });
});

app.get("/", (_request, response) => response.sendFile(path.join(__dirname, "index.html")));
for (const file of ["index.html", "styles.css", "app.js", "phase2.js"]) {
  app.get(`/${file}`, (_request, response) => response.sendFile(path.join(__dirname, file)));
}
app.get(/^\/hand%20gestures\/(10|[0-9])\.jpg$/, (request, response) => {
  response.sendFile(path.join(__dirname, "hand gestures", `${request.params[0]}.jpg`));
});

function randomSign(maxSign) {
  return Math.floor(Math.random() * (maxSign + 1));
}

function makeCode() {
  let code;
  do {
    code = Array.from({ length: 5 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join("");
  } while (rooms.has(code));
  return code;
}

function normalizeEmail(value) {
  if (typeof value !== "string") return "";
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "";
}

function emptyPlayerStats() {
  return {
    matchesPlayed: 0,
    wins: 0,
    losses: 0,
    draws: 0,
    highestScore: 0,
    highestScoreNotOut: false,
    totalRuns: 0,
    totalWickets: 0,
  };
}

function publicPlayer(player) {
  return {
    email: player.email,
    name: player.name,
    nickname: player.nickname || "",
    preferredMode: player.preferredMode === 10 ? 10 : 6,
    stats: { ...emptyPlayerStats(), ...player.stats },
    matches: Array.isArray(player.matches) ? player.matches.slice(0, 100) : [],
  };
}

function sessionMatches(savedToken, suppliedToken) {
  if (typeof savedToken !== "string" || typeof suppliedToken !== "string") return false;
  const saved = Buffer.from(savedToken);
  const supplied = Buffer.from(suppliedToken);
  return saved.length === supplied.length && crypto.timingSafeEqual(saved, supplied);
}

function sendAuthError(socket, code, message) {
  socket.emit("auth:error", { code, message });
}

function objectOrEmpty(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function authenticatePlayer(socket, email, player, sessionToken) {
  socket.data.authenticatedEmail = email;
  socket.data.sessionToken = sessionToken;
  socket.data.playerProfile = publicPlayer(player);
  activeSessions.set(email, { socketId: socket.id, sessionToken });
  socket.emit("auth:success", { profile: socket.data.playerProfile, sessionToken });
}

function sessionIsActive(email, socket) {
  const active = activeSessions.get(email);
  if (!active || active.socketId === socket.id) return false;
  if (io.sockets.sockets.has(active.socketId)) return true;
  activeSessions.delete(email);
  return false;
}

function teamPlayers(room, team) {
  return [...room.players.values()].filter((player) => player.team === team).sort((a, b) => a.order - b.order);
}

function tossParticipants(room) {
  return ["A", "B"].map((team) => teamPlayers(room, team)[0]).filter(Boolean);
}

function tossCalls(room) {
  if (!room.toss) return [];
  return room.toss.participantIds.map((id) => {
    const player = room.players.get(id);
    const call = room.toss.calls.get(id);
    return player && call ? {
      id,
      name: player.name,
      team: player.team,
      call,
      automatic: !room.toss.explicitCalls.has(id),
    } : null;
  }).filter(Boolean);
}

function makeToss(room) {
  const participants = tossParticipants(room);
  const toss = {
    participantIds: participants.map((player) => player.id),
    locks: new Map(),
    calls: new Map(),
    explicitCalls: new Set(),
    revealed: false,
    result: null,
  };
  for (const player of participants) {
    if (!player.bot) continue;
    const call = Math.random() < 0.5 ? "odd" : "even";
    toss.calls.set(player.id, call);
    toss.explicitCalls.add(player.id);
    toss.locks.set(player.id, { sign: Math.floor(Math.random() * room.maxSign) + 1, call });
  }
  return toss;
}

function rematchStatus(room) {
  if (!room.rematch) return null;
  const players = [...room.players.values()].filter((player) => !player.bot && player.connected);
  const accepted = players.filter((player) => room.rematch.accepted.has(player.id));
  return {
    accepted: accepted.map((player) => ({ id: player.id, name: player.name })),
    acceptedCount: accepted.length,
    requiredCount: players.length,
  };
}

function publicRoom(room) {
  return {
    code: room.code,
    mode: room.mode,
    matchId: room.matchId,
    teamSize: room.teamSize,
    phase: room.phase,
    players: [...room.players.values()].map(({ id, name, team, bot, order }) => ({ id, name, team, bot, order })),
    maxSign: room.maxSign,
    oversLimit: room.oversLimit,
    toss: room.toss ? {
      participants: room.toss.participantIds,
      calls: tossCalls(room),
      revealed: room.toss.revealed,
      result: room.toss.revealed ? room.toss.result : null,
    } : null,
    rematch: rematchStatus(room),
    innings: room.innings,
    inningsIndex: room.inningsIndex,
    target: room.target,
    winner: room.winner,
    finishReason: room.finishReason,
    winningMargin: room.winningMargin,
    inningsBreak: room.inningsBreak,
    commentary: room.commentary || [],
  };
}

function roomStateForPlayer(room, playerId) {
  const player = room.players.get(playerId);
  return {
    ...publicRoom(room),
    selfId: playerId,
    myTeam: player?.team,
    host: room.hostId === playerId,
  };
}

function sendRoomState(room) {
  for (const player of room.players.values()) {
    if (!player.bot && player.connected) {
      io.to(player.id).emit("room:state", roomStateForPlayer(room, player.id));
    }
  }
}

function sendError(socket, message) {
  socket.emit("app:error", message);
}

async function getRoomPlayerFromRequest(data) {
  const email = normalizeEmail(data.email);
  if (!email || typeof data.sessionToken !== "string" || !data.sessionToken) {
    const error = new Error("Sign in before creating or joining a room.");
    error.status = 401;
    throw error;
  }
  const player = await storage.findPlayer(email);
  if (!player || player.sessionActive !== true || !sessionMatches(player.sessionToken, data.sessionToken)) {
    const error = new Error("Your saved session expired. Sign in again.");
    error.status = 401;
    throw error;
  }
  return publicPlayer(player);
}

function makeHttpRoomSocket(player) {
  const events = [];
  return {
    events,
    socket: {
      id: `http-${crypto.randomUUID()}`,
      connected: false,
      data: { authenticatedEmail: player.email, playerProfile: player },
      join() {},
      emit(name, data) {
        events.push({ name, data });
      },
    },
  };
}

function requirePlayerSession(socket) {
  if (socket.data.authenticatedEmail && socket.data.playerProfile) return true;
  sendAuthError(socket, "AUTH_REQUIRED", "Sign in before creating or joining a match.");
  return false;
}

async function registerOrSignIn(socket, data = {}) {
  data = objectOrEmpty(data);
  if (socket.data.authenticatedEmail) {
    return sendAuthError(socket, "ALREADY_SIGNED_IN", "Log out before switching accounts.");
  }
  const email = normalizeEmail(data.email);
  const name = typeof data.name === "string" ? data.name.trim().replace(/\s+/g, " ") : "";
  const nickname = typeof data.nickname === "string" ? data.nickname.trim().replace(/\s+/g, " ") : "";
  const preferredMode = Number(data.preferredMode);
  if (!email || !name || name.length > 40 || nickname.length > 24 || ![6, 10].includes(preferredMode)) {
    return sendAuthError(socket, "INVALID_PROFILE", "Enter a valid email, player name, optional nickname, and hand mode.");
  }
  if (sessionIsActive(email, socket) || authenticatingEmails.has(email)) {
    return sendAuthError(socket, "SESSION_ACTIVE", "This email is currently active in another session.");
  }

  authenticatingEmails.add(email);
  try {
    const player = await storage.findPlayer(email) || {
      email,
      stats: emptyPlayerStats(),
      matches: [],
    };
    player.name = name;
    player.nickname = nickname;
    player.preferredMode = preferredMode;
    player.stats = { ...emptyPlayerStats(), ...player.stats };
    player.matches = Array.isArray(player.matches) ? player.matches.slice(0, 100) : [];
    const sessionToken = typeof data.sessionToken === "string" && data.sessionToken
      ? data.sessionToken
      : crypto.randomBytes(32).toString("base64url");
    const authenticatedPlayer = await storage.acquirePlayerSession({
      email,
      name: player.name,
      nickname: player.nickname,
      preferredMode: player.preferredMode,
      stats: player.stats,
      matches: player.matches,
    }, sessionToken);
    if (!authenticatedPlayer) {
      return sendAuthError(socket, "SESSION_ACTIVE", "This email is currently active in another session.");
    }
    authenticatePlayer(socket, email, authenticatedPlayer, sessionToken);
  } catch (error) {
    console.error("Could not register or sign in player.", error);
    sendAuthError(socket, "STORAGE_ERROR", "Player registration is temporarily unavailable.");
  } finally {
    authenticatingEmails.delete(email);
  }
}

async function resumePlayerSession(socket, data = {}) {
  data = objectOrEmpty(data);
  if (socket.data.authenticatedEmail) return;
  const email = normalizeEmail(data.email);
  if (!email || typeof data.sessionToken !== "string") {
    return sendAuthError(socket, "SESSION_INVALID", "Sign in to restore your player profile.");
  }
  if (sessionIsActive(email, socket) || authenticatingEmails.has(email)) {
    return sendAuthError(socket, "SESSION_ACTIVE", "This email is currently active in another session.");
  }
  authenticatingEmails.add(email);
  try {
    const player = await storage.findPlayer(email);
    if (!player || !sessionMatches(player.sessionToken, data.sessionToken)) {
      return sendAuthError(socket, "SESSION_INVALID", "Your saved session expired. Sign in again.");
    }
    const authenticatedPlayer = await storage.acquirePlayerSession({
      email: player.email,
      name: player.name,
      nickname: player.nickname || "",
      preferredMode: player.preferredMode,
      stats: player.stats || emptyPlayerStats(),
      matches: Array.isArray(player.matches) ? player.matches : [],
    }, player.sessionToken);
    if (!authenticatedPlayer) {
      return sendAuthError(socket, "SESSION_ACTIVE", "This email is currently active in another session.");
    }
    authenticatePlayer(socket, email, authenticatedPlayer, player.sessionToken);
  } catch (error) {
    console.error("Could not restore player session.", error);
    sendAuthError(socket, "STORAGE_ERROR", "Player profile is temporarily unavailable.");
  } finally {
    authenticatingEmails.delete(email);
  }
}

async function logoutPlayer(socket, acknowledge) {
  const respond = typeof acknowledge === "function" ? acknowledge : () => {};
  const email = socket.data.authenticatedEmail;
  if (!email) {
    socket.emit("auth:logged-out");
    respond({ ok: true });
    return;
  }
  try {
    const player = await storage.findPlayer(email);
    if (player && sessionMatches(player.sessionToken, socket.data.sessionToken)) {
      player.sessionToken = null;
      player.sessionActive = false;
      await storage.savePlayer(player);
    }
    if (activeSessions.get(email)?.socketId === socket.id) activeSessions.delete(email);
    delete socket.data.authenticatedEmail;
    delete socket.data.sessionToken;
    delete socket.data.playerProfile;
    socket.emit("auth:logged-out");
    respond({ ok: true });
  } catch (error) {
    console.error("Could not release player session.", error);
    sendAuthError(socket, "STORAGE_ERROR", "Your session could not be released. Try again.");
    respond({ ok: false, error: "Your session could not be released. Try again." });
  }
}

function makeInnings(battingTeam, bowlingTeam, room) {
  const battingStats = Object.fromEntries(teamPlayers(room, battingTeam).map((player) => [
    player.id,
    { runs: 0, wickets: 0, balls: 0 },
  ]));
  const bowlingStats = Object.fromEntries(teamPlayers(room, bowlingTeam).map((player) => [
    player.id,
    { wickets: 0 },
  ]));
  return {
    battingTeam,
    bowlingTeam,
    runs: 0,
    wickets: 0,
    balls: 0,
    overRuns: 0,
    batterIndex: 0,
    bowlerIndex: 0,
    dismissed: [],
    battingStats,
    bowlingStats,
    wicketLimit: room.mode === "team" ? room.teamSize - 1 : room.wicketLimit,
    complete: false,
  };
}

function scoreIsValid(score) {
  return score && Number.isInteger(score.runs) && score.runs >= 0 && score.runs <= 100000 &&
    Number.isInteger(score.wickets) && score.wickets >= 0 && score.wickets <= 50 &&
    Number.isInteger(score.balls) && score.balls >= 0 && score.balls <= 10000;
}

function updateCareerRecord(player, match) {
  player.stats = { ...emptyPlayerStats(), ...player.stats };
  player.matches = Array.isArray(player.matches) ? player.matches : [];
  if (player.matches.some((entry) => entry.id === match.id)) return false;
  player.stats.matchesPlayed += 1;
  if (match.outcome === "WON") player.stats.wins += 1;
  else if (match.outcome === "LOST") player.stats.losses += 1;
  else player.stats.draws += 1;
  player.stats.totalRuns += match.runs;
  player.stats.totalWickets += match.wickets;
  if (match.highScore > player.stats.highestScore) {
    player.stats.highestScore = match.highScore;
    player.stats.highestScoreNotOut = match.highScoreNotOut;
  } else if (match.highScore === player.stats.highestScore && match.highScoreNotOut) {
    player.stats.highestScoreNotOut = true;
  }
  player.matches.unshift({
    id: match.id,
    opponent: match.opponent,
    score: match.score,
    outcome: match.outcome,
    overs: match.overs,
    playedAt: match.playedAt,
    mode: match.mode,
  });
  player.matches = player.matches.slice(0, 100);
  return true;
}

function formatOvers(value) {
  return value === "unlimited" ? "Unlimited" : `${value} over${value === 1 ? "" : "s"}`;
}

function normalizeCareerMatch(value) {
  const data = objectOrEmpty(value);
  if (typeof data.matchId === "string" && data.userScore && data.opponentScore) {
    if (
      data.matchId.length < 8 || data.matchId.length > 80 ||
      typeof data.opponent !== "string" || !data.opponent.trim() || data.opponent.length > 60 ||
      !scoreIsValid(data.userScore) || !scoreIsValid(data.opponentScore) ||
      !Number.isInteger(data.runs) || data.runs < 0 || data.runs > data.userScore.runs ||
      !Number.isInteger(data.wickets) || data.wickets < 0 || data.wickets > data.opponentScore.wickets ||
      !Number.isInteger(data.highScore) || data.highScore < 0 || data.highScore > data.userScore.runs ||
      !(data.overs === "unlimited" || (Number.isInteger(data.overs) && data.overs >= 1 && data.overs <= 10))
    ) return null;
    const outcome = data.userScore.runs > data.opponentScore.runs
      ? "WON" : data.userScore.runs < data.opponentScore.runs ? "LOST" : "DRAW";
    return {
      id: data.matchId,
      opponent: data.opponent.trim().slice(0, 60),
      score: `${data.userScore.runs}/${data.userScore.wickets} vs ${data.opponentScore.runs}/${data.opponentScore.wickets}`,
      outcome,
      overs: formatOvers(data.overs),
      playedAt: new Date().toISOString(),
      mode: "VS COMPUTER",
      runs: data.runs,
      wickets: data.wickets,
      highScore: data.highScore,
      highScoreNotOut: data.userScore.wickets === 0,
    };
  }

  if (
    typeof data.id !== "string" || data.id.length < 8 || data.id.length > 80 ||
    typeof data.opponent !== "string" || !data.opponent.trim() || data.opponent.length > 120 ||
    typeof data.score !== "string" || !data.score.trim() || data.score.length > 120 ||
    !["WON", "LOST", "DRAW"].includes(data.outcome) ||
    !Number.isInteger(data.runs) || data.runs < 0 || data.runs > 100000 ||
    !Number.isInteger(data.wickets) || data.wickets < 0 || data.wickets > 50 ||
    !Number.isInteger(data.highScore) || data.highScore < 0 || data.highScore > 100000 ||
    !(data.overs === "unlimited" || (Number.isInteger(data.overs) && data.overs >= 1 && data.overs <= 10)) ||
    !["ONLINE 1V1", "TEAM MATCH"].includes(data.mode)
  ) return null;

  return {
    id: data.id,
    opponent: data.opponent.trim(),
    score: data.score.trim(),
    outcome: data.outcome,
    overs: formatOvers(data.overs),
    playedAt: new Date().toISOString(),
    mode: data.mode,
    runs: data.runs,
    wickets: data.wickets,
    highScore: data.highScore,
    highScoreNotOut: data.highScoreNotOut === true,
  };
}

async function saveCareerMatch(email, sessionToken, matchResult) {
  const match = normalizeCareerMatch(matchResult);
  if (!match) {
    return { ok: false, status: 400, error: "This match result could not be saved." };
  }
  const player = await storage.findPlayer(email);
  if (!player || player.sessionActive !== true || !sessionMatches(player.sessionToken, sessionToken)) {
    return { ok: false, status: 401, error: "Sign in again before saving career stats." };
  }
  updateCareerRecord(player, match);
  await storage.savePlayer(player);
  return { ok: true, player: publicPlayer(player) };
}

async function recordSoloMatch(socket, data = {}, acknowledge) {
  const respond = typeof acknowledge === "function" ? acknowledge : () => {};
  data = objectOrEmpty(data);
  const email = normalizeEmail(socket.data.authenticatedEmail);
  if (!email) {
    sendAuthError(socket, "AUTH_REQUIRED", "Sign in before saving career stats.");
    respond({ ok: false, retryable: true, error: "Sign in before saving career stats." });
    return;
  }
  if (
    typeof data.matchId !== "string" || data.matchId.length < 8 || data.matchId.length > 80 ||
    typeof data.opponent !== "string" || !data.opponent.trim() || data.opponent.length > 60 ||
    !scoreIsValid(data.userScore) || !scoreIsValid(data.opponentScore) ||
    !Number.isInteger(data.runs) || data.runs < 0 || data.runs > data.userScore.runs ||
    !Number.isInteger(data.wickets) || data.wickets < 0 || data.wickets > data.opponentScore.wickets ||
    !Number.isInteger(data.highScore) || data.highScore < 0 || data.highScore > data.userScore.runs ||
    !(data.overs === "unlimited" || (Number.isInteger(data.overs) && data.overs >= 1 && data.overs <= 10))
  ) {
    sendAuthError(socket, "INVALID_MATCH", "This match result could not be saved.");
    respond({ ok: false, retryable: false, error: "This match result could not be saved." });
    return;
  }
  try {
    const player = await storage.findPlayer(email);
    if (!player || !sessionMatches(player.sessionToken, socket.data.sessionToken)) {
      sendAuthError(socket, "SESSION_INVALID", "Sign in again before saving career stats.");
      respond({ ok: false, retryable: true, error: "Sign in again before saving career stats." });
      return;
    }
    const ownScore = data.userScore;
    const opponentScore = data.opponentScore;
    const outcome = ownScore.runs > opponentScore.runs ? "WON" : ownScore.runs < opponentScore.runs ? "LOST" : "DRAW";
    const match = {
      id: data.matchId,
      opponent: data.opponent.trim().slice(0, 60),
      score: `${ownScore.runs}/${ownScore.wickets} vs ${opponentScore.runs}/${opponentScore.wickets}`,
      outcome,
      overs: formatOvers(data.overs),
      playedAt: new Date().toISOString(),
      mode: "VS COMPUTER",
      runs: data.runs,
      wickets: data.wickets,
      highScore: data.highScore,
      highScoreNotOut: ownScore.wickets === 0,
    };
    if (updateCareerRecord(player, match)) await storage.savePlayer(player);
    const profile = publicPlayer(player);
    socket.emit("career:updated", profile);
    respond({ ok: true, profile });
  } catch (error) {
    console.error("Could not save solo career match.", error);
    socket.emit("career:error", "Career stats could not be saved.");
    respond({ ok: false, retryable: true, error: "Career stats could not be saved." });
  }
}

function startMatch(room) {
  room.phase = "toss";
  room.matchId = crypto.randomUUID();
  room.turn = null;
  room.innings = [];
  room.inningsIndex = 0;
  room.target = null;
  room.winner = null;
  room.finishReason = null;
  room.winningMargin = 0;
  room.inningsBreak = null;
  room.commentary = [];
  room.toss = makeToss(room);
  sendRoomState(room);
  io.to(room.code).emit("match:started");
  if (room.toss.participantIds.every((id) => room.toss.locks.has(id))) revealToss(room);
}

function currentInnings(room) {
  return room.innings[room.inningsIndex];
}

function currentActors(room) {
  const innings = currentInnings(room);
  const batter = teamPlayers(room, innings.battingTeam).filter((player) => !innings.dismissed.includes(player.id))[0];
  const bowlers = teamPlayers(room, innings.bowlingTeam);
  const bowler = bowlers[innings.bowlerIndex % bowlers.length];
  return { innings, batter, bowler };
}

function startTurn(room) {
  if (room.phase !== "match") return;
  const { batter, bowler } = currentActors(room);
  if (!batter || !bowler) return void finishInnings(room, "all-out");

  const turn = { locks: new Map(), batter, bowler };
  room.turn = turn;
  const eligible = [batter, bowler];
  for (const actor of eligible) {
    if (actor.bot) turn.locks.set(actor.team === currentInnings(room).battingTeam ? "batter" : "bowler", randomSign(room.maxSign));
  }
  for (const player of room.players.values()) {
    if (player.bot || !player.connected) continue;
    const role = player.id === batter.id ? "batter" : player.id === bowler.id ? "bowler" : null;
    io.to(player.id).emit("turn:start", {
      role,
      canPlay: role !== null,
      batter: batter.name,
      bowler: bowler.name,
      seconds: 12,
    });
  }
  turn.timer = setTimeout(() => {
    turn.fallbacks = [];
    for (const [role, actor] of [["batter", batter], ["bowler", bowler]]) {
      if (!turn.locks.has(role)) {
        turn.locks.set(role, randomSign(room.maxSign));
        if (!actor.bot) turn.fallbacks.push(role);
      }
    }
    resolveTurn(room);
  }, 12000);
  if (turn.locks.size === 2) resolveTurn(room);
}

function tossCall(room, socket, call) {
  if (
    !room || room.phase !== "toss" || !room.toss ||
    !room.toss.participantIds.includes(socket.id) ||
    room.toss.locks.has(socket.id) || !["odd", "even"].includes(call)
  ) return;
  room.toss.calls.set(socket.id, call);
  room.toss.explicitCalls.add(socket.id);
  const otherId = room.toss.participantIds.find((id) => id !== socket.id);
  if (otherId && !room.toss.calls.has(otherId)) {
    room.toss.calls.set(otherId, call === "odd" ? "even" : "odd");
  }
  const calls = tossCalls(room);
  io.to(room.code).emit("toss:calls", calls);
  sendRoomState(room);
}

function tossLock(room, socket, data) {
  if (!room || room.phase !== "toss" || !room.toss || !room.toss.participantIds.includes(socket.id)) return;
  const max = room.maxSign;
  if (!Number.isInteger(data?.sign) || data.sign < 1 || data.sign > max || !["odd", "even"].includes(data.call)) {
    return sendError(socket, "Choose a valid toss sign and odd/even call.");
  }
  if (room.toss.locks.has(socket.id)) return;
  if (room.toss.calls.get(socket.id) !== data.call) tossCall(room, socket, data.call);
  room.toss.locks.set(socket.id, { sign: data.sign, call: room.toss.calls.get(socket.id) });
  socket.emit("toss:locked");
  io.to(room.code).emit("toss:progress", { lockedCount: room.toss.locks.size });
  if (!room.toss.participantIds.every((id) => room.toss.locks.has(id))) return;
  revealToss(room);
}

function revealToss(room) {
  if (!room.toss || room.toss.revealed) return;
  const players = room.toss.participantIds.map((id) => room.players.get(id)).filter(Boolean);
  if (players.length !== 2 || !players.every((player) => room.toss.locks.has(player.id))) return;
  const [first, second] = players;
  const firstMove = room.toss.locks.get(first.id);
  const secondMove = room.toss.locks.get(second.id);
  const sum = firstMove.sign + secondMove.sign;
  const parity = sum % 2 ? "odd" : "even";
  const tossWinner = firstMove.call === parity ? first : secondMove.call === parity ? second : null;
  const winner = tossWinner || players[Math.floor(Math.random() * players.length)];
  room.toss.result = {
    players: players.map((player) => ({
      id: player.id,
      name: player.name,
      team: player.team,
      sign: room.toss.locks.get(player.id).sign,
      call: room.toss.locks.get(player.id).call,
    })),
    sum,
    parity,
    winnerId: winner.id,
    winnerName: winner.name,
    calledParity: tossWinner ? null : "No one called correctly; toss decided randomly.",
  };
  room.toss.revealed = true;
  room.toss.winnerId = winner.id;
  io.to(room.code).emit("toss:result", room.toss.result);
  sendRoomState(room);
  if (winner.bot) {
    setTimeout(() => chooseInnings(room, winner.id, Math.random() < 0.5 ? "bat" : "bowl"), 700);
  }
}

function chooseInnings(room, playerId, choice) {
  if (
    room.phase !== "toss" || !room.toss?.revealed ||
    room.toss.winnerId !== playerId || !["bat", "bowl"].includes(choice)
  ) return;
  if (room.mode === "team" && room.toss.winnerId !== tossParticipants(room).find((player) => player.team === room.players.get(playerId)?.team)?.id) return;
  const winner = room.players.get(playerId);
  if (!winner) return;
  const firstTeam = choice === "bat" ? winner.team : (winner.team === "A" ? "B" : "A");
  room.phase = "match";
  room.inningsIndex = 0;
  room.innings = [makeInnings(firstTeam, firstTeam === "A" ? "B" : "A", room)];
  room.toss.choice = choice;
  sendRoomState(room);
  io.to(room.code).emit("match:started");
  startTurn(room);
}

function acceptRematch(room, socket) {
  if (!room || room.phase !== "finished" || !room.players.has(socket.id) || room.players.get(socket.id).bot) return;
  if (!room.rematch) room.rematch = { accepted: new Set() };
  room.rematch.accepted.add(socket.id);
  const players = [...room.players.values()].filter((player) => !player.bot && player.connected);
  if (players.length && players.every((player) => room.rematch.accepted.has(player.id))) {
    room.phase = "rematch-setup";
  }
  sendRoomState(room);
}

function startRematchToss(room, socket, overs) {
  if (!room || room.phase !== "rematch-setup" || socket.id !== room.hostId) {
    return sendError(socket, "The room host sets up the rematch.");
  }
  if (!Number.isInteger(overs) || overs < 1 || overs > 10) {
    return sendError(socket, "Choose between 1 and 10 overs for the rematch.");
  }
  room.oversLimit = overs;
  room.matchId = crypto.randomUUID();
  room.phase = "toss";
  room.innings = [];
  room.inningsIndex = 0;
  room.target = null;
  room.winner = null;
  room.finishReason = null;
  room.winningMargin = 0;
  room.inningsBreak = null;
  room.commentary = [];
  room.turn = null;
  room.rematch = null;
  room.toss = makeToss(room);
  sendRoomState(room);
  io.to(room.code).emit("match:started");
  if (room.toss.participantIds.every((id) => room.toss.locks.has(id))) revealToss(room);
}

function lockMove(room, socket, sign) {
  if (room.phase !== "match" || !room.turn || !Number.isInteger(sign) || sign < 0 || sign > room.maxSign) return;
  const role = socket.id === room.turn.batter?.id ? "batter" : socket.id === room.turn.bowler?.id ? "bowler" : null;
  if (!role || room.turn.locks.has(role)) return;
  room.turn.locks.set(role, sign);
  socket.emit("turn:locked");
  io.to(room.code).emit("turn:progress", { lockedCount: room.turn.locks.size });
  if (room.turn.locks.size === 2) resolveTurn(room);
}

function resolveTurn(room) {
  const turn = room.turn;
  if (!turn || turn.resolved) return;
  turn.resolved = true;
  clearTimeout(turn.timer);
  const innings = currentInnings(room);
  const batterSign = turn.locks.get("batter");
  const bowlerSign = turn.locks.get("bowler");
  const randomFallbacks = ["batter", "bowler"].filter((role) =>
    turn.fallbacks?.includes(role),
  );
  const out = (batterSign === 0 && bowlerSign === 0) || (batterSign !== 0 && batterSign === bowlerSign);
  const zeroMirror = batterSign === 0 && bowlerSign !== 0;
  const runs = out ? 0 : zeroMirror ? bowlerSign : batterSign;
  innings.balls += 1;
  const batterStats = innings.battingStats[turn.batter.id];
  if (batterStats) batterStats.balls += 1;
  if (out) {
    innings.wickets += 1;
    if (batterStats) batterStats.wickets += 1;
    if (innings.bowlingStats[turn.bowler.id]) innings.bowlingStats[turn.bowler.id].wickets += 1;
    if (room.mode === "team") innings.dismissed.push(turn.batter.id);
  } else {
    innings.runs += runs;
    innings.overRuns += runs;
    if (batterStats) batterStats.runs += runs;
  }
  if (room.mode === "team" && innings.balls % 6 === 0) {
    innings.bowlerIndex = (innings.bowlerIndex + 1) % teamPlayers(room, innings.bowlingTeam).length;
  }
  const bothZero = batterSign === 0 && bowlerSign === 0;
  const ballNumber = (innings.balls - 1) % 6 + 1;
  const overNumber = Math.floor((innings.balls - 1) / 6) + 1;
  const oversDone = Number.isFinite(room.oversLimit) && innings.balls >= room.oversLimit * 6;
  const wicketsDone = innings.wickets >= innings.wicketLimit;
  const chaseDone = room.inningsIndex === 1 && innings.runs >= room.target;
  const inningsDone = oversDone || wicketsDone || chaseDone;
  const overFinished = innings.balls % 6 === 0;
  let overNotification = null;
  const ballDescription = bothZero
    ? `${turn.batter.name} and ${turn.bowler.name} both threw 0; the batter is OUT.`
    : out
      ? `${turn.batter.name} is OUT; both played ${batterSign}.`
      : zeroMirror
        ? `ZERO MIRROR! ${turn.batter.name} scored ${runs} from the bowler's ${bowlerSign}.`
        : `${turn.batter.name} scored ${runs} run${runs === 1 ? "" : "s"} with ${batterSign}.`;
  room.commentary ||= [];
  room.commentary.push({
    type: "ball",
    innings: room.inningsIndex + 1,
    over: overNumber,
    ball: ballNumber,
    out,
    description: ballDescription,
  });
  if (overFinished) {
    const overRuns = innings.overRuns;
    innings.overRuns = 0;
    if (!inningsDone) {
      overNotification = {
        overNumber: innings.balls / 6,
        overRuns,
        runs: innings.runs,
        wickets: innings.wickets,
        remainingBalls: room.oversLimit * 6 - innings.balls,
      };
      room.commentary.push({
        type: "over",
        innings: room.inningsIndex + 1,
        over: overNotification.overNumber,
        description: `--- END OF OVER ${overNotification.overNumber} ---`,
      });
    }
  }
  io.to(room.code).emit("ball:result", {
    batterSign,
    bowlerSign,
    out,
    zeroMirror,
    runs,
    batterName: turn.batter.name,
    bowlerName: turn.bowler.name,
    bothZero,
    randomFallbacks,
    overComplete: overNotification,
  });
  if (overNotification) io.to(room.code).emit("over:complete", overNotification);
  room.turn = null;
  sendRoomState(room);

  setTimeout(() => {
    if (room.phase !== "match") return;
    if (inningsDone) void finishInnings(room, chaseDone ? "target" : wicketsDone ? "all-out" : "overs");
    else startTurn(room);
  }, 1700);
}

async function finishInnings(room, reason = "all-out") {
  const innings = currentInnings(room);
  if (innings) innings.complete = true;
  if (room.inningsIndex === 0) {
    room.target = innings.runs + 1;
    room.phase = "innings-break";
    room.turn = null;
    room.inningsBreak = {
      reason,
      oversLimit: room.oversLimit,
      runs: innings.runs,
      wickets: innings.wickets,
      balls: innings.balls,
      target: room.target,
      endsAt: Date.now() + 3000,
    };
    sendRoomState(room);
    io.to(room.code).emit("innings:break", room.inningsBreak);
    setTimeout(() => {
      if (room.phase !== "innings-break") return;
      room.inningsIndex = 1;
      room.innings.push(makeInnings(innings.bowlingTeam, innings.battingTeam, room));
      room.phase = "match";
      room.inningsBreak = null;
      sendRoomState(room);
      io.to(room.code).emit("innings:changed", { target: room.target });
      startTurn(room);
    }, 3000);
    return;
  }
  const first = room.innings[0];
  const second = room.innings[1];
  room.phase = "finished";
  room.winner = second.runs > first.runs ? second.battingTeam : second.runs < first.runs ? first.battingTeam : "draw";
  room.finishReason = reason;
  room.winningMargin = Math.abs(first.runs - second.runs);
  room.turn = null;
  sendRoomState(room);
  io.to(room.code).emit("match:finished", {
    matchId: room.matchId,
    winner: room.winner,
    innings: room.innings,
    reason: room.finishReason,
    margin: room.winningMargin,
  });
}

function addBot(room, team) {
  const order = teamPlayers(room, team).length;
  room.players.set(`bot-${room.code}-${team}-${order}`, {
    id: `bot-${room.code}-${team}-${order}`,
    name: `Computer ${team} ${order + 1}`,
    team,
    bot: true,
    connected: true,
    order,
  });
}

function replaceTeamPlayerWithBot(room, socketId) {
  const player = room.players.get(socketId);
  if (!player) return;
  if (room.phase === "match") {
    const botId = `bot-${room.code}-${player.team}-${player.order}`;
    room.players.delete(socketId);
    player.id = botId;
    player.name = `Computer ${player.team} ${player.order + 1}`;
    player.bot = true;
    player.connected = true;
    room.players.set(botId, player);
    if (room.turn?.batter.id === socketId) {
      room.turn.batter = player;
      if (!room.turn.locks.has("batter")) room.turn.locks.set("batter", randomSign(room.maxSign));
    } else if (room.turn?.bowler.id === socketId) {
      room.turn.bowler = player;
      if (!room.turn.locks.has("bowler")) room.turn.locks.set("bowler", randomSign(room.maxSign));
    }
    if (room.turn?.locks.size === 2) resolveTurn(room);
  } else {
    room.players.delete(socketId);
  }
}

function makeRoom(socket, data) {
  data = objectOrEmpty(data);
  if (!requirePlayerSession(socket)) return;
  if (data.email && normalizeEmail(data.email) !== socket.data.authenticatedEmail) {
    return sendError(socket, "The signed-in player does not match this session.");
  }
  const mode = data.mode === "team"
    ? "team"
    : [undefined, "1v1", "online"].includes(data.mode) ? "online" : null;
  if (!mode) return sendError(socket, "Choose either a 1v1 or team room.");
  const teamSize = mode === "team" ? Number(data.teamSize) : 2;
  if (mode === "team" && ![2, 3, 5].includes(teamSize)) {
    return sendError(socket, "Choose a 2v2, 3v3, or 5v5 team room.");
  }
  const overs = Number(data.overs);
  if (!Number.isInteger(overs) || overs < 1 || overs > 10) {
    return sendError(socket, "Choose between 1 and 10 overs per innings.");
  }
  const requestedTeam = data.teamSide ?? data.team;
  if (mode === "team" && requestedTeam !== undefined && !["A", "B"].includes(requestedTeam)) {
    return sendError(socket, "Choose Team A or Team B.");
  }
  const maxSign = Number(data.maxSign) === 10 ? 10 : 6;
  const oversLimit = overs;
  const team = mode === "team" && requestedTeam === "B" ? "B" : "A";
  const requestedName = typeof data.name === "string" ? data.name.trim().replace(/\s+/g, " ") : "";
  if (data.name !== undefined && (!requestedName || requestedName.length > 24)) {
    return sendError(socket, "Enter a name between 1 and 24 characters.");
  }
  const code = makeCode();
  const { name: playerName, nickname } = socket.data.playerProfile;
  const name = requestedName || (nickname ? `${playerName} ${nickname}` : playerName);
  const room = {
    code, mode, teamSize, maxSign, oversLimit, wicketLimit: [1, 3, 5].includes(Number(data.wicketLimit)) ? Number(data.wicketLimit) : 3,
    matchId: null,
    phase: "lobby", players: new Map(), hostId: socket.id, innings: [], inningsIndex: 0, target: null, winner: null,
    commentary: [], inningsBreak: null, finishReason: null, winningMargin: 0,
  };
  room.players.set(socket.id, {
    id: socket.id,
    name,
    email: socket.data.authenticatedEmail,
    team,
    bot: false,
    connected: socket.connected !== false,
    order: 0,
  });
  rooms.set(code, room);
  socket.join(code);
  socket.data.roomCode = code;
  socket.emit("room:joined", { code, invite: `${data.origin || ""}/?room=${code}`, mode });
  sendRoomState(room);
}

function joinRoom(socket, data) {
  data = objectOrEmpty(data);
  if (!requirePlayerSession(socket)) return;
  if (data.email && normalizeEmail(data.email) !== socket.data.authenticatedEmail) {
    return sendError(socket, "The signed-in player does not match this session.");
  }
  const code = String(data?.code || "").trim().toUpperCase();
  const room = rooms.get(code);
  if (!room || room.phase !== "lobby") return sendError(socket, "That room is unavailable or the match has already started.");
  if (data.mode !== undefined) {
    const requestedMode = ["1v1", "online"].includes(data.mode) ? "online" : data.mode;
    if (!["online", "team"].includes(requestedMode) || requestedMode !== room.mode) {
      return sendError(socket, "That room does not match the selected match type.");
    }
  }
  if (room.players.size >= (room.mode === "team" ? room.teamSize * 2 : 2)) return sendError(socket, "That room is full.");
  const requestedTeam = data.teamSide ?? data.team;
  if (room.mode === "team" && !["A", "B"].includes(requestedTeam)) {
    return sendError(socket, "Choose Team A or Team B.");
  }
  const requestedName = typeof data.name === "string" ? data.name.trim().replace(/\s+/g, " ") : "";
  if (data.name !== undefined && (!requestedName || requestedName.length > 24)) {
    return sendError(socket, "Enter a name between 1 and 24 characters.");
  }
  const { name: playerName, nickname } = socket.data.playerProfile;
  const name = requestedName || (nickname ? `${playerName} ${nickname}` : playerName);
  let team = room.mode === "online" ? (room.players.has([...room.players.keys()][0]) ? "B" : "A") : requestedTeam === "B" ? "B" : "A";
  if (room.mode === "team" && teamPlayers(room, team).length >= room.teamSize) return sendError(socket, `Team ${team} is full. Choose the other team.`);
  const player = {
    id: socket.id,
    name,
    email: socket.data.authenticatedEmail,
    team,
    bot: false,
    connected: socket.connected !== false,
    order: teamPlayers(room, team).length,
  };
  room.players.set(socket.id, player);
  socket.join(code);
  socket.data.roomCode = code;
  socket.emit("room:joined", { code, invite: `${data.origin || ""}/?room=${code}`, mode: room.mode });
  if (room.mode === "online" && room.players.size === 2 && [...room.players.values()].every((candidate) => candidate.connected)) {
    startMatch(room);
  }
  sendRoomState(room);
  if (room.mode === "team") io.to(code).emit("lobby:message", "Choose teams, then fill open slots with Computer teammates when ready.");
}

function attachRoom(socket, data, acknowledge) {
  data = objectOrEmpty(data);
  const respond = (result) => {
    if (typeof acknowledge === "function") acknowledge(result);
  };
  if (!requirePlayerSession(socket)) return respond({ ok: false, error: "Sign in before joining a room." });
  const code = String(data.code || "").trim().toUpperCase();
  const room = rooms.get(code);
  if (!room || room.phase !== "lobby") {
    const error = "That room is unavailable or the match has already started.";
    sendError(socket, error);
    return respond({ ok: false, error });
  }
  const player = [...room.players.values()].find((candidate) =>
    !candidate.bot && candidate.email === socket.data.authenticatedEmail
  );
  if (!player) {
    const error = "Your player is not part of this room. Create or join it first.";
    sendError(socket, error);
    return respond({ ok: false, error });
  }
  const previousId = player.id;
  room.players.delete(previousId);
  player.id = socket.id;
  player.connected = true;
  room.players.set(socket.id, player);
  if (room.hostId === previousId) room.hostId = socket.id;
  socket.join(code);
  socket.data.roomCode = code;
  socket.emit("room:joined", {
    code,
    invite: `${data.origin || ""}/?room=${code}`,
    mode: room.mode,
  });
  if (room.mode === "online" && room.players.size === 2 && [...room.players.values()].every((candidate) => candidate.connected)) {
    startMatch(room);
  }
  sendRoomState(room);
  respond({ ok: true, room: roomStateForPlayer(room, socket.id) });
}

io.on("connection", (socket) => {
  socket.on("auth:register", (data) => { void registerOrSignIn(socket, data); });
  socket.on("auth:resume", (data) => { void resumePlayerSession(socket, data); });
  socket.on("auth:logout", (acknowledge) => { void logoutPlayer(socket, acknowledge); });
  socket.on("career:solo-match", (data, acknowledge) => {
    void recordSoloMatch(socket, data, acknowledge);
  });
  socket.on("room:create", (data = {}) => makeRoom(socket, data));
  socket.on("room:join", (data = {}) => joinRoom(socket, data));
  socket.on("room:attach", (data = {}, acknowledge) => attachRoom(socket, data, acknowledge));
  socket.on("room:rejoin", (data = {}, acknowledge) => attachRoom(socket, data, acknowledge));
  socket.on("room:fill-bots", () => {
    if (!requirePlayerSession(socket)) return;
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.mode !== "team" || room.phase !== "lobby" || room.hostId !== socket.id) {
      return sendError(socket, "Only the room creator can fill team slots.");
    }
    for (const team of ["A", "B"]) {
      while (teamPlayers(room, team).length < room.teamSize) addBot(room, team);
    }
    startMatch(room);
  });
  socket.on("room:rematch", () => {
    if (requirePlayerSession(socket)) acceptRematch(rooms.get(socket.data.roomCode), socket);
  });
  socket.on("room:rematch-setup", (overs) => {
    if (requirePlayerSession(socket)) startRematchToss(rooms.get(socket.data.roomCode), socket, Number(overs));
  });
  socket.on("toss:call", (call) => {
    if (requirePlayerSession(socket)) tossCall(rooms.get(socket.data.roomCode), socket, call);
  });
  socket.on("toss:lock", (data) => {
    if (requirePlayerSession(socket)) tossLock(rooms.get(socket.data.roomCode), socket, data);
  });
  socket.on("toss:choice", (choice) => {
    if (requirePlayerSession(socket)) chooseInnings(rooms.get(socket.data.roomCode), socket.id, choice);
  });
  socket.on("turn:lock", (sign) => {
    if (requirePlayerSession(socket)) lockMove(rooms.get(socket.data.roomCode), socket, sign);
  });
  socket.on("room:leave", () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    if (room.mode === "team" && room.phase === "match") replaceTeamPlayerWithBot(room, socket.id);
    else {
      room.players.delete(socket.id);
      if (room.mode === "online" && room.phase !== "lobby") {
        clearTimeout(room.turn?.timer);
        room.phase = "lobby";
        room.toss = null;
        room.turn = null;
        room.innings = [];
        room.inningsIndex = 0;
      }
    }
    socket.leave(room.code);
    socket.data.roomCode = null;
    if (![...room.players.values()].some((player) => !player.bot)) {
      clearTimeout(room.turn?.timer);
      room.phase = "finished";
      room.turn = null;
      rooms.delete(room.code);
    } else {
      if (room.hostId === socket.id) room.hostId = [...room.players.values()].find((player) => !player.bot)?.id;
      if (room.mode === "online" && room.phase !== "lobby") {
        room.phase = "lobby";
        room.toss = null;
        room.turn = null;
        room.innings = [];
        room.inningsIndex = 0;
      }
      sendRoomState(room);
    }
  });
  socket.on("disconnect", () => {
    const email = socket.data.authenticatedEmail;
    if (email && activeSessions.get(email)?.socketId === socket.id) activeSessions.delete(email);
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const player = room.players.get(socket.id);
    if (!player) return;
    if (room.mode === "team" && room.phase === "match") replaceTeamPlayerWithBot(room, socket.id);
    else {
      room.players.delete(socket.id);
      if (room.mode === "online" && room.phase !== "lobby") {
        clearTimeout(room.turn?.timer);
        room.phase = "lobby";
        room.toss = null;
        room.turn = null;
        room.innings = [];
        room.inningsIndex = 0;
      }
    }
    if (![...room.players.values()].some((entry) => !entry.bot)) {
      clearTimeout(room.turn?.timer);
      room.phase = "finished";
      room.turn = null;
      rooms.delete(room.code);
    }
    else {
      if (room.hostId === socket.id) room.hostId = [...room.players.values()].find((entry) => !entry.bot)?.id;
      sendRoomState(room);
    }
  });
});

async function startServer() {
  storage = await initializeStorage();
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Hand Cricket server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((error) => {
  console.error("Could not initialize persistence storage; server was not started.", error);
  process.exitCode = 1;
});
