# Hand Cricket

A mobile-first hand cricket game. Play Classic and Extended sign modes against
the computer, or use private 1v1 rooms and 2v2, 3v3, or 5v5 team matches.
Registered player profiles and match history are stored by the server.

## Play online

The live game is available at [https://hand-cricket-pl9y.onrender.com](https://hand-cricket-pl9y.onrender.com).

## Run locally

Install the server dependencies once, then start the combined static-file and
multiplayer server:

```sh
npm install
npm start
```

Open [http://localhost:8000](http://localhost:8000). To stop the server, press
Ctrl+C in the terminal. Set `PORT` to use a different port.

## Gameplay

- Choose Classic (0–6) or Extended (0–10), 1, 2, 5, or 10 overs, Until Out
  (Unlimited Overs), wickets, and computer difficulty.
- Vs Computer keeps its existing toss and game flow, difficulty settings, live
  scoring and commentary.
- Computer difficulty controls its choices: Easy plays randomly, Medium tends
  to predict recent player signs, and Hard predicts recent signs and avoids the
  predicted sign when batting.
- For a private 1v1, create a room and share its five-character code or invite link.
  The host chooses Classic or Extended signs, 1, 2, 5, or 10 overs, or Until Out
  (Unlimited Overs) (2 overs by default), with one wicket per innings. Toss hands
  and ball choices stay secret until both players lock in; ODD/EVEN calls are
  assigned automatically and the winner chooses whether to bat or bowl. Stalled
  turns use a random sign after 12 seconds.
- For a team match, choose Team A or B and a 2v2, 3v3, or 5v5 size. The room host
  can choose Classic or Extended signs, 1, 2, 5, or 10 overs, or Until Out
  (Unlimited Overs), and fill open team places with computer teammates. Wickets
  are determined by team size. Team captains receive automatic ODD/EVEN calls for
  the toss, then the winner chooses whether to bat or bowl. Batters rotate on
  wickets and bowlers rotate after each six-ball over.
- After an online match, players can accept a rematch. The host chooses the new
  overs after everyone accepts, then the match starts with a fresh toss.
- When a non-host leaves a 1v1 or team room, their place reopens and the room
  returns to its lobby; when the host leaves, the room is dismantled.
- Matching nonzero signs are out, as are two zero signs. If the batter plays zero
  against a nonzero bowling sign, they score the bowler's sign; otherwise, the
  batter scores their own sign. The second innings chases the first score plus one.
- Until Out matches continue until a side is all out or the chasing side reaches
  its target. End-of-over banners and team bowler rotation still occur every six
  balls.
- Every completed six-ball over shows its runs and current score, adds an end-of-
  over divider to commentary, and plays a chime when sound is enabled. An innings
  break summarizes the first-innings score and target; online rooms show a
  countdown before swapping roles. The final result calls out wins when the
  overs limit is reached or a side is all out.
- Hand artwork is loaded from the local `hand gestures/0.jpg`–`hand gestures/10.jpg`
  files. Sound effects can be enabled from the toss or gameplay screen. The
  header theme control switches between Day and Dark themes and remembers the
  selection in browser storage.
- Register or sign in with an email-based player profile to save career stats and
  recent match history across devices. A profile can have one active session at
  a time; signing in again with the same email takes over that session and signs
  out its connected device. Sign-in uses the email as an account identifier and
  does not verify email ownership. Player data and session tokens are kept in
  the server-only `players.json` file when MongoDB is not configured, while the
  current session is cached in browser storage. Vs Computer, 1v1, and team
  results update the profile's wins, losses, win rate, highest score, and match
  history.
- Player sign-in, session release, profile refresh, and match-history updates
  use the `/api/player/auth`, `/api/player/logout`, `/api/player/me`, and
  `/api/player/match` HTTP endpoints. Multiplayer Socket.io connections run
  separately, so a delayed connection does not block sign-in or career updates.

## Persistence

By default, player profiles and reviews use the local `players.json` and
`reviews.json` files. Set `MONGODB_URI` to use MongoDB Atlas; the server
connects to the `hand_cricket` database and creates the required player email
and review date indexes on startup. MongoDB operations time out after three
seconds (sign-in switches to JSON fallback after 2.5 seconds); connection,
timeout, and network failures switch storage to the local JSON files.
Fallback JSON data is local to the server instance and is not synchronized to
Atlas. The MongoDB driver requires Node.js 20.19 or newer.