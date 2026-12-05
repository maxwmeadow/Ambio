# Ambio mobile

The Expo app for remote agent sessions with Ambio on your computer. See
[AGENTS.md](AGENTS.md) for how it is put together and
[../docs/REMOTE_AND_MOBILE_PLAN.md](../docs/REMOTE_AND_MOBILE_PLAN.md) for the plan.

## Builds

| Profile | Installs as | For |
|---|---|---|
| `development` | Ambio Dev (`com.maxwmeadow.ambio.dev`) | Daily work: loads JavaScript from `npx expo start` |
| `preview` | Ambio Preview (`com.maxwmeadow.ambio.preview`) | A standalone internal build to try on the phone |
| `production` | Ambio (`com.maxwmeadow.ambio`) | TestFlight and the App Store |

All three can be installed on one phone at once. Builds run on Expo's servers,
so no Mac is needed.

## First build on an iPhone

Once the Apple Developer membership is active, from this folder:

```bash
npm install
```

```bash
npx eas-cli@latest login
```

If `app.config.ts` has no `EAS_PROJECT_ID` yet, link the Expo project; with a
dynamic config EAS prints the id to paste into `EAS_PROJECT_ID` instead of
writing it:

```bash
npx eas-cli@latest init
```

Register the iPhone for internal builds; it gives a link to open on the phone,
which installs a profile:

```bash
npx eas-cli@latest device:create
```

Build. EAS asks for the Apple Account and creates the certificates and the
provisioning profile:

```bash
npx eas-cli@latest build --profile development --platform ios
```

Open the link EAS prints on the iPhone to install *Ambio Dev*. iOS asks for
Developer Mode the first time (Settings, Privacy & Security, Developer Mode).
Then start the development server and open the app:

```bash
npx expo start
```

The phone and computer need to be on the same network, or on the same tailnet
with `npx expo start --tunnel` as a fallback.
