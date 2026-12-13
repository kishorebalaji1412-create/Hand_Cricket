# 🏏 Hand Cricket — Online Multiplayer & AI Web Game

A modern, interactive **Hand Cricket** web application featuring realistic 3D hand signs (`0–10`), face-to-face fist-pump throw animations, real-time 1v1 and team multiplayer rooms, and MongoDB-backed player sessions.

🌐 **Play Live:** [https://hand-cricket-pl9y.onrender.com](https://hand-cricket-pl9y.onrender.com)

---

## ✨ Features

### 🎮 Gameplay & Rules
- **Two Hand Sign Modes:**
  - **Classic (`0–6`):** Standard 0 to 6 finger signs.
  - **Extended (`0–10`):** Full 0 to 10 hand signs (`6` = thumbs-up, `7–9` = thumb + 1–3 fingers, `10` = two open hands).
- **Special Zero Mirror (`0`) Rule:**
  - **Batter `0` vs Bowler `1–10`:** Batter steals runs equal to the bowler's sign.
  - **Batter `0` vs Bowler `0`:** **BOWLED!** Both threw `0`, so the batter is **OUT**.
- **Flexible Match Lengths:** Play **1, 2, 5, or 10 Overs** (plus `1–10` overs on rematch), or select **Until Out** to bat until all wickets fall while retaining 6-ball over banners and bowler rotation.
- **Face-to-Face Battlefield Arena:** Both players pump closed fists (`0`) across the crease before revealing their chosen hand signs simultaneously, complete with **End-of-Over** banners and **1st Innings Break** summaries.
- **Interactive Rules / How to Play Modal:** Built-in quick guide accessible anytime from the top header with the full `0–10` hand gesture gallery.
- **Day / Dark Theme Toggle:** Switch seamlessly between a crisp stadium broadcast light theme and a high-contrast dark mode.

### 🌐 3-Mode Selector & Multiplayer
- **Play with Computer:** Challenge **Easy**, **Medium**, or **Hard** AI with customizable hand sign mode (`0–6` / `0–10`), overs (`1`, `2`, `5`, `10`, or `Until Out`), and wickets (`1`, `3`, `5`).
- **Play Online with Friend (1v1):** Create or join a private 5-character room code (or 1-click invite link) with custom hand sign mode and overs (`1` wicket), automatic random Odd/Even toss assignment, winner Bat/Bowl choice, real player nicknames, and instant **Rematch** or **Leave Room** controls.
- **Team Match Multiplayer (`2v2` / `3v3` / `5v5`):** Squad battles across **Team A** and **Team B** with friends or Computer teammates, automatic batter/bowler rotation, seat reopening when a guest leaves, and automatic room dismantling if the host departs.

### 👤 Player Accounts & Session Management
- **Email Registration & Nicknames:** Sign in with your email address and optional nickname—if set, your nickname automatically serves as your active display name across all solo and multiplayer matches.
- **Single-Active-Session Protection:** Backed by MongoDB Atlas with automatic local JSON fallback (`players.json`) and instant client-side logout/account switching.

---

## 🛠️ Tech Stack
- **Frontend:** HTML5, CSS3, Vanilla JavaScript (`app.js`, `phase2.js`)
- **Backend:** Node.js, Express, Socket.IO (`server.js`)
- **Database:** MongoDB Atlas (`db.js`) with automatic local JSON fallback
- **Hosting:** Render Web Service

---

## 🚀 Run Locally

1. **Clone the repository:**
   ```bash
   git clone https://github.com
   cd Hand_Cricket
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Configure environment variables (optional):**
   Export `MONGODB_URI` to persist player accounts in MongoDB Atlas (if omitted, the server automatically falls back to local JSON storage):
   ```bash
   export MONGODB_URI="your_mongodb_atlas_connection_string"
   ```

4. **Start the server:**
   ```bash
   npm start
   ```
   Open `http://localhost:8000` in your browser.

---

## ☁️ Deployment (Render)
- **Live URL:** [https://hand-cricket-pl9y.onrender.com](https://hand-cricket-pl9y.onrender.com)
- **Build Command:** `npm install`
- **Start Command:** `npm start`
- **Environment Variable:** `MONGODB_URI` (MongoDB Atlas connection string)