# Hand Cricket

A mobile-first hand cricket game. Phase 1 includes Classic and Extended sign modes,
match setup, an odd/even toss, computer opponents, live scoring and commentary,
match summaries, sound effects, and locally saved player reviews.

## Run locally

The app is dependency-free. With Python 3 installed, run this from the project
directory:

```sh
python3 -m http.server 8000
```

Then open [http://localhost:8000](http://localhost:8000). To stop the server, press
Ctrl+C in the terminal.

## Gameplay

- Choose Classic (0–6) or Extended (0–10), overs, wickets, and computer difficulty.
- Call odd or even and choose a sign from 1–6 or 1–10 for the toss. The toss winner
  chooses to bat or bowl first.
- Matching nonzero signs are out, as are two zero signs. If the batter plays zero
  against a nonzero bowling sign, they score the bowler's sign; otherwise, the
  batter scores their own sign. The second innings chases the first score plus one.
- Hand artwork is loaded from the local `hand gestures/0.jpg`–`hand gestures/10.jpg`
  files.
- Sound effects can be enabled from the toss or gameplay screen. Reviews are
  stored in this browser's local storage.
