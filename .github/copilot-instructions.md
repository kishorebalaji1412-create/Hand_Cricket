# Hand Cricket — Agent Instructions

## Project summary

This is a dependency-free, browser-only Hand Cricket game. The current implementation is a static single-page app for playing against a computer; multiplayer and team modes are planned features, not currently implemented.

The app uses:
- `index.html` for screens and semantic markup
- `styles.css` for the stadium theme, responsive layout, animations, and accessibility states
- `app.js` for match state, rendering, AI, toss logic, audio, commentary, and local reviews
- Browser local storage for player reviews

No build system or package manager is configured. Run the app with:

```sh
python3 -m http.server 8000
```

Open `http://localhost:8000`.

## Repository workflow

- Make the smallest complete change that addresses the request.
- Preserve existing vanilla HTML/CSS/JavaScript conventions; do not introduce a framework or dependency without an explicit requirement.
- Keep UI, game logic, and state behavior coherent across all existing screens.
- Inspect the live app before and after behavioral or layout changes.
- Use `git diff` to review changes and avoid reverting unrelated worktree changes.
- Update `README.md` when setup, gameplay, or supported features change.

## Architecture and state

- `state` in `app.js` is the main in-memory match state. Extend it only when state is genuinely shared across match flows.
- Use the existing `$()` and `$$()` helpers for DOM queries unless a new helper improves a repeated pattern.
- Use `showScreen()` for navigation between the home, toss, game, and summary screens.
- Match setup and innings live in `state`; innings are represented by objects from `createInnings()`.
- Gesture values are numeric. Keep `state.maxSign` as 6 for Classic mode and 10 for Extended mode.
- Delivery and toss transitions use boolean locks and timers. Preserve these locks to prevent duplicate moves during reveal animations.
- Player reviews are device-local and must remain compatible with the `hand-cricket-reviews` local-storage key.

## Hand Cricket rules

Preserve these core rules:
- Valid signs are 1–6 in Classic mode and 1–10 in Extended mode.
- A matching batter and bowler sign is OUT.
- A differing batter sign scores that batter sign's numeric value.
- Both innings use the selected wicket limit and finite overs limit unless overs are `Infinity` for Unlimited mode.
- The second innings has a target of `first innings runs + 1`.
- Each over has 6 balls; use `oversText()` for the canonical `overs.balls` display.
- The computer must only make a sign choice after the user's move is locked.
- The toss sum determines odd/even; the toss winner chooses or receives batting first.

Gesture rendering and labels must stay consistent:
- 1: Index finger
- 2: V-sign
- 3: Three fingers
- 4: Four fingers
- 5: Open palm
- 6: Thumbs-up
- 7: Thumb plus index
- 8: Thumb plus index plus middle
- 9: Thumb plus index plus middle plus ring
- 10: Two open hands, clearly labeled 10

## Computer AI

Keep the difficulty behavior in `computerSign()` and `predictPlayerSign()`:
- Easy: uniformly random valid sign.
- Medium: mostly predicts recent player choices, otherwise random.
- Hard: predicts recent choices and returns a non-predicted sign when the computer is batting.

Do not let AI logic escape or bypass `state.maxSign`. Never expose a hidden move or predicted sign before lock-in in multiplayer work.

## UI and accessibility

- Maintain the mobile-first stadium theme and existing CSS variables in `:root`.
- Keep the 320px minimum width in mind and verify layouts at narrow mobile sizes.
- All interactive controls must remain keyboard accessible and have visible focus states.
- Use existing semantic markup and `aria-live` regions for gameplay and review updates.
- Preserve button labels and descriptive gesture labels for screen readers.
- Sound is opt-in. Guard Web Audio API usage and do not assume audio is supported.
- Use `prefers-reduced-motion` behavior without removing essential game feedback.
- Keep text and star rendering safe: reviews are inserted with `textContent`; do not convert player-provided review text into HTML.

## Reviews

- Validate review name, comment, integer rating, and the 1–5 rating range.
- Read and write only through `loadReviews()` and `postReview()` patterns.
- Preserve the 40-review and local-storage persistence limit.
- Handle malformed JSON and storage failures without breaking the app.

## Validation

Before finishing, perform the relevant checks:
1. Serve the app locally and test the complete toss → innings → summary flow.
2. Test Classic and Extended sign selection.
3. Test all wickets, overs, Unlimited overs, both batting roles, and both innings.
4. Test Easy, Medium, and Hard AI moves.
5. Test review add/read behavior and malformed or unavailable local storage.
6. Verify desktop and narrow-mobile layouts, keyboard focus, and reduced-motion behavior.
7. Check the browser console for runtime errors.

There is no automated test suite or linter in the repository. For changes to `app.js`, use a local HTTP server and manual browser verification; do not claim tests passed unless they were actually run.