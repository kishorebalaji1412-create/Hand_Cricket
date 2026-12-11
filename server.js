"use strict";

const express = require("express");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = Number(process.env.PORT) || 8000;
const REVIEWS_PATH = path.join(__dirname, "reviews.json");
const rooms = new Map();
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

app.use(express.json({ limit: "2kb" }));
app.get("/api/reviews", (_request, response) => {
  try {
    const reviews = JSON.parse(fs.readFileSync(REVIEWS_PATH, "utf8"));
    response.json(Array.isArray(reviews) ? reviews.slice(0, 40) : []);
  } catch (error) {
    if (error.code === "ENOENT") return response.json([]);
    console.error("Could not read public reviews.", error);
    response.status(500).json({ error: "Reviews could not be loaded." });
  }
});

app.post("/api/reviews", (request, response) => {
  const { name, rating, comment } = request.body || {};
  if (
    typeof name !== "string" || !name.trim() || name.trim().length > 40 ||
    !Number.isInteger(rating) || rating < 1 || rating > 5 ||
    typeof comment !== "string" || !comment.trim() || comment.trim().length > 400
  ) {
    return response.status(400).json({ error: "Enter a name, a 1–5 star rating, and a review of up to 400 characters." });
  }

  try {
    const saved = JSON.parse(fs.readFileSync(REVIEWS_PATH, "utf8"));
    if (!Array.isArray(saved)) throw new Error("Reviews file must contain an array.");
    const review = { name: name.trim(), rating, comment: comment.trim(), createdAt: new Date().toISOString() };
    const reviews = [review, ...saved].slice(0, 40);
    fs.writeFileSync(REVIEWS_PATH, `${JSON.stringify(reviews, null, 2)}\n`, "utf8");
    response.status(201).json(review);
  } catch (error) {
    console.error("Could not save public review.", error);
    response.status(500).json({ error: "Your review could not be saved." });
  }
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

function cleanName(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, 24) : "";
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
  };
}

function sendRoomState(room) {
  const snapshot = publicRoom(room);
  for (const player of room.players.values()) {
    if (!player.bot && player.connected) {
      io.to(player.id).emit("room:state", {
        ...snapshot,
        selfId: player.id,
        myTeam: player.team,
        host: room.hostId === player.id,
      });
    }
  }
}

function sendError(socket, message) {
  socket.emit("app:error", message);
}

function makeInnings(battingTeam, bowlingTeam, room) {
  return {
    battingTeam,
    bowlingTeam,
    runs: 0,
    wickets: 0,
    balls: 0,
    batterIndex: 0,
    bowlerIndex: 0,
    dismissed: [],
    wicketLimit: room.mode === "team" ? room.teamSize - 1 : room.wicketLimit,
    complete: false,
  };
}

function startMatch(room) {
  room.phase = "toss";
  room.turn = null;
  room.innings = [];
  room.inningsIndex = 0;
  room.target = null;
  room.winner = null;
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
  if (!batter || !bowler) return finishInnings(room);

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
  room.phase = "toss";
  room.innings = [];
  room.inningsIndex = 0;
  room.target = null;
  room.winner = null;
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
  if (out) {
    innings.wickets += 1;
    if (room.mode === "team") innings.dismissed.push(turn.batter.id);
  } else {
    innings.runs += runs;
  }
  if (room.mode === "team" && innings.balls % 6 === 0) {
    innings.bowlerIndex = (innings.bowlerIndex + 1) % teamPlayers(room, innings.bowlingTeam).length;
  }
  io.to(room.code).emit("ball:result", {
    batterSign,
    bowlerSign,
    out,
    zeroMirror,
    runs,
    batterName: turn.batter.name,
    bowlerName: turn.bowler.name,
    bothZero: batterSign === 0 && bowlerSign === 0,
    randomFallbacks,
  });
  room.turn = null;
  sendRoomState(room);

  const oversDone = Number.isFinite(room.oversLimit) && innings.balls >= room.oversLimit * 6;
  const wicketsDone = innings.wickets >= innings.wicketLimit;
  const chaseDone = room.inningsIndex === 1 && innings.runs >= room.target;
  setTimeout(() => {
    if (room.phase !== "match") return;
    if (oversDone || wicketsDone || chaseDone) finishInnings(room);
    else startTurn(room);
  }, 1700);
}

function finishInnings(room) {
  const innings = currentInnings(room);
  if (innings) innings.complete = true;
  if (room.inningsIndex === 0) {
    room.target = innings.runs + 1;
    room.inningsIndex = 1;
    room.innings.push(makeInnings(innings.bowlingTeam, innings.battingTeam, room));
    sendRoomState(room);
    io.to(room.code).emit("innings:changed", { target: room.target });
    setTimeout(() => startTurn(room), 1200);
    return;
  }
  const first = room.innings[0];
  const second = room.innings[1];
  room.phase = "finished";
  room.winner = second.runs > first.runs ? second.battingTeam : second.runs < first.runs ? first.battingTeam : "draw";
  room.turn = null;
  sendRoomState(room);
  io.to(room.code).emit("match:finished", { winner: room.winner, innings: room.innings });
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
  const name = cleanName(data?.name);
  if (!name) return sendError(socket, "Enter your name before creating a room.");
  const mode = data.mode === "team" ? "team" : "online";
  const teamSize = mode === "team" && [2, 3, 5].includes(Number(data.teamSize)) ? Number(data.teamSize) : 2;
  const maxSign = Number(data.maxSign) === 10 ? 10 : 6;
  const oversLimit = Number.isInteger(Number(data.overs)) && Number(data.overs) >= 1 && Number(data.overs) <= 10
    ? Number(data.overs)
    : 2;
  const team = mode === "team" && data.team === "B" ? "B" : "A";
  const code = makeCode();
  const room = {
    code, mode, teamSize, maxSign, oversLimit, wicketLimit: [1, 3, 5].includes(Number(data.wicketLimit)) ? Number(data.wicketLimit) : 3,
    phase: "lobby", players: new Map(), hostId: socket.id, innings: [], inningsIndex: 0, target: null, winner: null,
  };
  room.players.set(socket.id, { id: socket.id, name, team, bot: false, connected: true, order: 0 });
  rooms.set(code, room);
  socket.join(code);
  socket.data.roomCode = code;
  socket.emit("room:joined", { code, invite: `${data.origin || ""}/?room=${code}`, mode });
  sendRoomState(room);
}

function joinRoom(socket, data) {
  const code = String(data?.code || "").trim().toUpperCase();
  const room = rooms.get(code);
  const name = cleanName(data?.name);
  if (!name) return sendError(socket, "Enter your name before joining a room.");
  if (!room || room.phase !== "lobby") return sendError(socket, "That room is unavailable or the match has already started.");
  if (room.players.size >= (room.mode === "team" ? room.teamSize * 2 : 2)) return sendError(socket, "That room is full.");
  let team = room.mode === "online" ? (room.players.has([...room.players.keys()][0]) ? "B" : "A") : data.team === "B" ? "B" : "A";
  if (room.mode === "team" && teamPlayers(room, team).length >= room.teamSize) return sendError(socket, `Team ${team} is full. Choose the other team.`);
  const player = { id: socket.id, name, team, bot: false, connected: true, order: teamPlayers(room, team).length };
  room.players.set(socket.id, player);
  socket.join(code);
  socket.data.roomCode = code;
  socket.emit("room:joined", { code, invite: `${data.origin || ""}/?room=${code}`, mode: room.mode });
  if (room.mode === "online" && room.players.size === 2) startMatch(room);
  sendRoomState(room);
  if (room.mode === "team") io.to(code).emit("lobby:message", "Choose teams, then fill open slots with Computer teammates when ready.");
}

io.on("connection", (socket) => {
  socket.on("room:create", (data = {}) => makeRoom(socket, data));
  socket.on("room:join", (data = {}) => joinRoom(socket, data));
  socket.on("room:fill-bots", () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.mode !== "team" || room.phase !== "lobby" || room.hostId !== socket.id) {
      return sendError(socket, "Only the room creator can fill team slots.");
    }
    for (const team of ["A", "B"]) {
      while (teamPlayers(room, team).length < room.teamSize) addBot(room, team);
    }
    startMatch(room);
  });
  socket.on("room:rematch", () => acceptRematch(rooms.get(socket.data.roomCode), socket));
  socket.on("room:rematch-setup", (overs) => startRematchToss(rooms.get(socket.data.roomCode), socket, Number(overs)));
  socket.on("toss:call", (call) => tossCall(rooms.get(socket.data.roomCode), socket, call));
  socket.on("toss:lock", (data) => tossLock(rooms.get(socket.data.roomCode), socket, data));
  socket.on("toss:choice", (choice) => chooseInnings(rooms.get(socket.data.roomCode), socket.id, choice));
  socket.on("turn:lock", (sign) => lockMove(rooms.get(socket.data.roomCode), socket, sign));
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

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Hand Cricket server listening on http://localhost:${PORT}`);
});
