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
    async acquirePlayerSession(player, sessionToken) {
      const email = normalizePlayerEmail(player.email);
      if (!email) throw new Error("Cannot authenticate a player without a valid email address");
      const players = readPlayers();
      const existingEntry = Object.entries(players).find(([key, savedPlayer]) =>
        normalizePlayerEmail(savedPlayer?.email || key) === email
      );
      const existing = existingEntry?.[1] || null;
      if (existing?.sessionActive && existing.sessionToken !== sessionToken) return null;
      for (const [key, savedPlayer] of Object.entries(players)) {
        if (key !== email && normalizePlayerEmail(savedPlayer?.email || key) === email) delete players[key];
      }
      const saved = {
        ...(existing || {}),
        ...player,
        email,
        sessionToken,
        sessionActive: true,
        stats: player.stats || existing?.stats || {},
        matches: player.matches || existing?.matches || [],
      };
      players[email] = saved;
      writeJson(playersPath, players, 0o600);
      return saved;
    },
    async releasePlayerSession(email, sessionToken) {
      const player = await this.findPlayer(email);
      if (!player || player.sessionToken !== sessionToken) return false;
      player.sessionActive = false;
      player.sessionToken = null;
      await this.savePlayer(player);
      return true;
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
  const client = new MongoClient(uri, {
    serverSelectionTimeoutMS: 5000,
    connectTimeoutMS: 5000,
    socketTimeoutMS: 5000,
  });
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
    try {
      await client.close();
    } catch (closeError) {
      console.error("Could not close the failed MongoDB connection.", closeError);
    }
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
    async acquirePlayerSession(player, sessionToken) {
      const email = normalizePlayerEmail(player.email);
      if (!email) throw new Error("Cannot authenticate a player without a valid email address");
      try {
        const result = await players.updateOne(
          {
            email,
            $or: [
              { sessionActive: { $ne: true } },
              { sessionToken },
            ],
          },
          {
            $set: {
              ...player,
              email,
              sessionToken,
              sessionActive: true,
            },
          },
          { upsert: true },
        );
        if (!result.matchedCount && !result.upsertedCount) return null;
        return players.findOne({ email });
      } catch (error) {
        if (error.code === 11000) return null;
        throw error;
      }
    },
    async releasePlayerSession(email, sessionToken) {
      const normalizedEmail = normalizePlayerEmail(email);
      if (!normalizedEmail || typeof sessionToken !== "string") return false;
      const result = await players.updateOne(
        { email: normalizedEmail, sessionToken },
        { $set: { sessionActive: false, sessionToken: null } },
      );
      return result.matchedCount > 0;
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
  const baseDirectory = options.baseDirectory || __dirname;
  const createFallbackStorage = () => createJsonStorage(
    options.playersPath || path.join(baseDirectory, "players.json"),
    options.reviewsPath || path.join(baseDirectory, "reviews.json"),
  );

  if (!uri) {
    console.log("Using local JSON storage");
    return createFallbackStorage();
  }

  let mongoStorage;
  try {
    mongoStorage = await createMongoStorage(uri);
  } catch (error) {
    console.error("MongoDB is unavailable; using local JSON storage.", error);
    return createFallbackStorage();
  }

  let activeStorage = mongoStorage;
  let failoverPromise;
  const switchToFallback = (error) => {
    if (!failoverPromise) {
      console.error("MongoDB operation failed; switching to local JSON storage.", error);
      activeStorage = createFallbackStorage();
      failoverPromise = (async () => {
        try {
          await mongoStorage.close();
        } catch (closeError) {
          console.error("Could not close the failed MongoDB connection.", closeError);
        }
        return activeStorage;
      })();
    }
    return failoverPromise;
  };
  const storage = {};
  for (const method of [
    "findPlayer",
    "savePlayer",
    "acquirePlayerSession",
    "releasePlayerSession",
    "listReviews",
    "addReview",
  ]) {
    storage[method] = async (...args) => {
      const currentStorage = activeStorage;
      try {
        return await currentStorage[method](...args);
      } catch (error) {
        if (currentStorage !== mongoStorage) throw error;
        const fallbackStorage = await switchToFallback(error);
        return fallbackStorage[method](...args);
      }
    };
  }
  storage.close = async () => mongoStorage.close();
  return storage;
}

module.exports = { initializeStorage };
