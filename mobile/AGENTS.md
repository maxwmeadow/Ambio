# The Ambio mobile app

The iOS (later Android) app for remote agent sessions with Ambio on your
computer. The plan is [../docs/REMOTE_AND_MOBILE_PLAN.md](../docs/REMOTE_AND_MOBILE_PLAN.md)
(§9 for the app); the work items are under *Remote sessions and mobile* in
[../WORK.md](../WORK.md). The repository's [../AGENTS.md](../AGENTS.md) rules
apply here too.

- Protocol types, validators, the projection reducer and the client runtime
  live in `../src/shared/remote/` and are imported as `@shared/remote/...`.
  Never copy them into `mobile/`. Shared code the app imports must not use
  Node, the DOM, Electron or any package; `src/shared/remote/portable.test.mjs`
  checks that (`npm run test:renderer` at the root).
- `metro.config.js` makes packages imported from `src/shared` resolve from
  `mobile/node_modules`. `app.config.ts` gives development, preview and
  production builds their own bundle identifiers so they install side by side;
  `eas.json` sets `APP_VARIANT`.
- Checks: `npm run typecheck` and `npx expo-doctor` here; CI also bundles the
  app for iOS with `npx expo export --platform ios`.

## Expo guidance

This is an Expo/React Native mobile application. Prioritize mobile-first patterns, performance, and cross-platform compatibility.

## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

Use `bunx` instead of `npx` if the project uses bun (`bun.lock` present).

```bash
npx expo install <package>  # ALWAYS use instead of npm/yarn/pnpm/bun add — resolves SDK-compatible versions
npx expo start              # start the dev server
npx expo lint               # lint
npx tsc --noEmit            # typecheck
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

Run the typecheck (and `npx expo-doctor` after dependency changes) before declaring any task done.

## Navigation & Routing

- Use **Expo Router** for all navigation. Routes live in `src/app/` — every file there is a screen, `_layout.tsx` files define navigators. Keep non-route code (components, hooks, utils) outside `src/app/`.
- Import `Link`, `router`, and `useLocalSearchParams` from `expo-router`.
- Docs: https://docs.expo.dev/router/introduction.md

## Building with EAS

Use EAS to build, sign, and submit the app in the cloud (`eas build`, `eas submit`) and to ship over-the-air updates (`eas update`) — no local Xcode or Android Studio required. Run EAS CLI as `bunx eas-cli <command>` in Bun projects, or `npx eas-cli@latest <command>` otherwise; substitute that for bare `eas` in docs examples.
Docs: https://docs.expo.dev/eas/index.md

## Rules

- If `ios/` and `android/` directories do not exist, they are generated (Continuous Native Generation). Never create or edit them by hand — configure native behavior in `app.json` and config plugins.
- Expo Go only includes its bundled native modules. After adding a library with native code, the app needs a development build: `npx expo run:ios|android` locally, or `eas build --profile development`.
- Prefer recommended Expo modules over third-party libraries, and check your available skills before adding dependencies. Docs: https://docs.expo.dev/versions/latest/index.md
