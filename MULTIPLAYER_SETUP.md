# Turning on multiplayer (Firebase, about 5 minutes)

1. Go to https://console.firebase.google.com and sign in with a Google account.
2. **Create a project** → name it `rally-park` → turn **off** Google Analytics → **Create project**.
3. In the left menu: **Build → Realtime Database → Create Database**.
   - Location: **Singapore (asia-southeast1)**, the closest to Perth.
   - Choose **Start in locked mode** → **Enable**.
4. Open the **Rules** tab, delete everything there, paste the whole of **`firebase-rules.json`**
   (it's in the game folder), then click **Publish**.
   - The rules only let each player write their own times and lobby entries, and only the host
     can start or end a race.
   - Times quicker than any car can really do a line are refused.
   - If you change a line or add a map, the rules need its minimum time: ask for a new
     `firebase-rules.json`.
4b. In the left menu: **Build → Authentication → Get started → Sign-in method → Anonymous →
    Enable → Save**. Players don't see anything: the game signs each browser in by itself
    with a private id, which is what the rules check.
5. Click the **gear icon → Project settings**. Under **Your apps**, click the **web icon `</>`**,
   give it a nickname (e.g. `rally-park-web`) and click **Register app** (skip Firebase Hosting).
6. Copy the `firebaseConfig = { ... }` block it shows you. Check it has a `databaseURL` line.
   If it doesn't, copy the URL shown at the top of the Realtime Database page and add it as
   `databaseURL: "https://...",`
7. On GitHub, open `src/net/config.js`, click the pencil to edit, and replace `null` in
   `export const FIREBASE_CONFIG = null;` with the `{ ... }` block. Commit.

Done. Open the game on two computers (or two browsers), press Play on the same map,
and you'll see each other. The pause menu shows "Lobby 1 · 2/10 online".

**Is the config secret?** No. Firebase web configs are meant to be public; the rules above
are what keep the database tidy and stop people changing other players' times.

**Free limits:** 100 players connected at once and 10 GB of data a month. A full
10-player lobby uses roughly 250 MB an hour, so a group of friends won't get near it.

## Making yourself admin (so you can block players)

Only admins see a **Block** button next to players in the "online" list. Blocked players vanish
for everyone and can't play online, chat or set times until an admin unblocks them.

1. Open the game, press Play, then Esc → Settings. Copy **Your player ID**.
2. In the Firebase console go to **Realtime Database → Data**.
3. Hover over the top of the tree, press **+**, and add:
   - key `v2` (it's already there: open it instead), then inside it key `admins`,
   - inside `admins`: key = your player ID, value = `true`.
4. Reload the game. Settings now shows **Admin** next to your ID.

Your player ID belongs to that browser. On another computer or browser (or after clearing your
browsing data) you get a new ID, so add that one too. Nobody can make themselves admin from the
game: the rules only let you add admins in the console.

## Mods and automatic bans

Every game watches everyone else's car. Anyone caught going faster than a car can, or flying,
disappears from that player's screen and is reported.

- **Your game (admin) and your mods' games ban them on the spot**, for everyone.
- If **two or more different players** report someone, your game bans them automatically.
- To make a friend a mod: open the "online" list and press **Mod** next to their name. Only
  admins can make mods; mods can't make other mods, and can't ban admins or mods.
- Unban someone from the **Blocked** section of the same list.
