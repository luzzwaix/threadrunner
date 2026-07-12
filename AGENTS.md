# ThreadRunner development rules

ThreadRunner is a Reddit Games with a Hook hackathon project. Preserve the working WebGL/R3F product and improve it incrementally; do not restart it, replace the engine, or broadly redesign its identity.

## Repository map

- `src/App.tsx`: scene composition, runtime integration, screens, input, and test hooks
- `src/game/`: seeded obstacle director and fairness self-test
- `src/domain/`: daily configuration, command parsing, profile, and mutation rules
- `src/platform/`: platform contract and local browser fallback
- `src/audio/`: gesture-safe procedural WebAudio
- `src/data/`: mocked community input
- `src/styles.css`: shared visual system and responsive UI
- `public/assets/`: small compressed emblems only
- `scripts/`: executable domain tests
- `test-actions/`: short browser action payloads
- `progress.md`: current audit, verification history, and open work

## Commands

Use npm; `package-lock.json` is authoritative.

```bash
npm ci
npm run dev -- --port 5188
npm run lint
npm run typecheck
npm test
npm run build
npm run check
npm run preview -- --port 4173
```

Do not claim a check passed unless it was run in the current worktree. `npm run check` is the required pre-commit quality gate.

## Product and visual identity

The product loop is: community configuration -> daily run -> readable death cause -> permanent mutation -> Avatar Memory -> reason to return.

Preserve:

- the dark living thread tunnel, close rear camera, three clear lanes, neon rails, and floating thread cards
- the large faceted runner, scarf/cloak silhouette, cyan Echo core, and visible mutation layers
- the controlled palette: cyan for player/Echo, amber for Cats, red for Drama, violet for Alien, blue-black for the neutral world
- clipped dark UI panels, restrained emissive accents, consistent contact shadows, and the line `THE RUN REMEMBERS.` only at the death moment
- the hierarchy `player > active hazard > pickup > modifier information > decoration`

Anti-slop rules:

- Do not add generic cyberpunk decoration, random particles, unrelated generated pictures, debug UI, or literal Reddit branding.
- Important gameplay objects must be readable 3D forms, not unsupported flat billboards.
- Reject blurry, sticker-like, inconsistent, or poorly cropped generated material.
- Reuse geometry and materials. Keep textures small, cropped, transparent where appropriate, and sized for their real display footprint.
- Judge visual changes in the rendered game at gameplay distance, not from source or isolated assets.

## Gameplay and input constraints

Keep the existing lane switching, buffered jump, deterministic director, pickups, combo, near misses, Thread Shield, collisions, death, restart, and mutation persistence intact. Hitboxes must remain stable while animation changes. Never create unavoidable obstacle combinations; preserve safe openings and recovery beats.

Desktop controls are Left/Right or A/D, Space/Up/W, Enter/R, and F. Mobile supports swipes plus explicit Left/Jump/Right buttons. Gameplay input and deterministic time stepping must remain gated to the active play view.

## Mobile and Devvit constraints

- WebGL is the required baseline; do not require WebGPU.
- Maintain the single lightweight R3F Canvas, bounded DPR, reusable materials/geometry, limited transparency, and restrained shadows/post-processing.
- Verify 16:9 desktop and 390x844 mobile. Respect safe-area insets; menus may pan vertically, while active play must prevent accidental page gestures.
- Do not expose secrets or add client-side credentials.
- Local fallback must work without Reddit.
- Devvit is not configured in this repository. Keep platform access behind interfaces and document remaining adapter, manifest, API, and persistence work rather than claiming deployment readiness.

## Git workflow

- Work on `completion/showcase-pass`; do not switch to or push directly to `main`.
- Do not create another completion branch, force-push, or create/merge a pull request without explicit instruction.
- Preserve existing unrelated changes and inspect diffs before staging.
- Stage logical files explicitly; never commit `.env`, secrets, `node_modules`, `dist`, caches, logs, `tmp`, or browser artifacts.
- Prefer clear commits grouped by systems, presentation, and documentation/QA.

## Definition of done

A change is complete only when:

1. `npm run check` passes.
2. The relevant rendered flow is exercised through `window.render_game_to_text` and browser interaction.
3. Full-page desktop and 390x844 mobile layouts are visually inspected.
4. Browser console, page errors, failed assets, storage, audio unlock/mute, and touch behavior are clean for the affected flow.
5. Gameplay changes preserve fair patterns, responsive controls, stable hitboxes, death/reveal/persistence, and restart.
6. `progress.md` records verified results and honest remaining limitations.
7. Only intentional files are committed and the current branch is pushed without force.
