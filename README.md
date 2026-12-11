# Hand Cricket

A mobile-first hand cricket game. Play Classic and Extended sign modes against
the computer, or use private 1v1 rooms and 2v2, 3v3, or 5v5 team matches. Public
player reviews are stored by the server.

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

- Choose Classic (0–6) or Extended (0–10), overs, wickets, and computer difficulty.
- Vs Computer keeps its existing toss and game flow, difficulty settings, live
  scoring and commentary.
- For a private 1v1, create a room and share its five-character code or invite link.
  The toss and ball choices stay secret until both players lock in; stalled turns
  use a random sign after 12 seconds.
- For a team match, choose Team A or B and a 2v2, 3v3, or 5v5 size. The room host
  can fill open team places with computer teammates. Batters rotate on wickets and
  bowlers rotate after each six-ball over.
- Matching nonzero signs are out, as are two zero signs. If the batter plays zero
  against a nonzero bowling sign, they score the bowler's sign; otherwise, the
  batter scores their own sign. The second innings chases the first score plus one.
- Hand artwork is loaded from the local `hand gestures/0.jpg`–`hand gestures/10.jpg`
  files. Sound effects can be enabled from the toss or gameplay screen.
- Player reviews are shared through the server and persisted in `reviews.json`
  (up to 40 reviews).
