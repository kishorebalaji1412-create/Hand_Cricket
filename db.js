"use strict";

const fs = require("fs");
const path = require("path");
const { MongoClient } = require("mongodb");

function normalizePlayerEmail(email) {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

function writeJson(filePath, value, mode) {
  const temporaryPath = `${filePath}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { mode });
  fs.renameSync(temporaryPath, filePath);
}

function createJsonStorage(playersPath, reviewsPath) {
  function readPlayers() {
    const players = readJson(playersPath, {});
    if (!players || typeof players !== "object" || Array.isArray(players)) {
      throw new Error("Player storage must contain a JSON object");
    }
    return players;
  }

  function readReviews() {
    const reviews = readJson(reviewsPath, []);
    if (!Array.isArray(reviews)) {
      throw new Error("Review storage must contain a JSON array");
    }
    return reviews;
  }

  return {
    async findPlayer(email) {
      const normalizedEmail = normalizePlayerEmail(email);
      if (!normalizedEmail) return null;
      const players = readPlayers();
      return players[normalizedEmail] || Object.entries(players).find(([key, player]) =>
        normalizePlayerEmail(player?.email || key) === normalizedEmail
      )?.[1] || null;
    },
    async savePlayer(player) {
      const email = normalizePlayerEmail(player.email);
      if (!email) throw new Error("Cannot save a player without a valid email address");
      const players = readPlayers();
      for (const [key, existing] of Object.entries(players)) {
        if (key !== email && normalizePlayerEmail(existing?.email || key) === email) delete players[key];
      }
      players[email] = { ...player, email };
      writeJson(playersPath, players, 0o600);
    },
    async listReviews(limit) {
      return readReviews().slice(0, limit);
    },
    async addReview(review) {
      const reviews = [review, ...readReviews()].slice(0, 40);
      writeJson(reviewsPath, reviews, 0o600);
      return review;
    },
    async close() {},
  };
}

async function createMongoStorage(uri) {
  const client = new MongoClient(uri);
  let players;
  let reviews;
  try {
    await client.connect();
    const database = client.db("hand_cricket");
    players = database.collection("players");
    reviews = database.collection("reviews");
    await players.createIndex({ email: 1 }, { unique: true });
    await reviews.createIndex({ createdAt: -1 });
  } catch (error) {
    await client.close();
    throw error;
  }
  console.log("Connected to MongoDB Atlas");

  return {
    async findPlayer(email) {
      const normalizedEmail = normalizePlayerEmail(email);
      return normalizedEmail ? players.findOne({ email: normalizedEmail }) : null;
    },
    async savePlayer(player) {
      const email = normalizePlayerEmail(player.email);
      if (!email) throw new Error("Cannot save a player without a valid email address");
      await players.replaceOne({ email }, { ...player, email }, { upsert: true });
    },
    async listReviews(limit) {
      return reviews
        .find({}, { projection: { _id: 0 } })
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit)
        .toArray();
    },
    async addReview(review) {
      await reviews.insertOne(review);
      return review;
    },
    async close() {
      await client.close();
    },
  };
}

async function initializeStorage(options = {}) {
  const uri = options.mongoUri ?? process.env.MONGODB_URI;
  if (uri) return createMongoStorage(uri);

  const baseDirectory = options.baseDirectory || __dirname;
  console.log("Using local JSON storage fallback");
  return createJsonStorage(
    options.playersPath || path.join(baseDirectory, "players.json"),
    options.reviewsPath || path.join(baseDirectory, "reviews.json"),
  );
}

module.exports = { initializeStorage };
