/* Resolve the Firebase identity before opening any saved game state. */
(async function boot() {
  "use strict";
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(
    location.hostname,
  );
  const emulator = loopback && location.port === "4173";
  const cfg = window.DICE_MATH_FIREBASE_CONFIG;
  let auth = null;
  const hosted =
    location.protocol === "https:" &&
    (
      cfg?.allowedHosts || [
        "cnmmath-dice.web.app",
        "cnmmath-dice.firebaseapp.com",
        cfg?.config?.authDomain,
        cfg?.config?.projectId + ".web.app",
      ]
    ).includes(location.hostname);
  const githubPages = cfg?.config?.projectId === "operation-dice" &&
    location.origin === "https://dfantasy2357-sys.github.io" &&
    location.pathname.startsWith("/dice-math/");
  if (cfg?.enabled && (hosted || githubPages || emulator)) {
    const options = emulator
      ? {
          projectId: "demo-cnm-dice",
          apiKey: "demo-key",
          authDomain: "localhost",
          databaseURL: "https://demo-cnm-dice-default-rtdb.firebaseio.com",
        }
      : cfg.config;
    firebase.initializeApp(options);
    auth = firebase.auth();
    if (emulator) {
      auth.useEmulator("http://127.0.0.1:9099", { disableWarnings: true });
      firebase.database().useEmulator("127.0.0.1", 9000);
    }
    await new Promise((resolve, reject) => {
      const unsubscribe = auth.onAuthStateChanged(() => {
        unsubscribe();
        resolve();
      }, reject);
    });
  }
  const uid = auth?.currentUser?.uid || null;
  const prefix = "cnm2/" + (uid || "guest") + "/";
  const store = window.localStorage;
  const device = "cnm2/guest/";
  const localKey = k => k.startsWith("soloRun/") || k.startsWith("diceMath:record:") ||
    ["recent", "language", "welcomed"].includes(k);
  const path = k => (localKey(k) ? device : prefix) + k;
  const keysAt = base => Object.keys(store).filter(k => k.startsWith(base)).map(k => k.slice(base.length));
  for (const k of keysAt(device).filter(k => k.startsWith("run/"))) {
    store.setItem(device + "soloRun/" + k.slice(4), store.getItem(device + k));
    store.removeItem(device + k);
  }
  if (uid) {
    // A locally completed solo row has personalBest; online and downloaded rows do not.
    for (const k of keysAt(prefix).filter(k => k.startsWith("run/"))) {
      try {
        const row = JSON.parse(store.getItem(prefix + k));
        if (typeof row?.personalBest !== "boolean") continue;
        store.setItem(device + "soloRun/" + k.slice(4), JSON.stringify(row));
        store.removeItem(prefix + k);
      } catch {}
    }
    // Old per-account bests and challenge summaries were only written by solo play.
    for (const k of keysAt(prefix).filter(k => k.startsWith("diceMath:record:") || k === "recent")) {
      try {
        const old = JSON.parse(store.getItem(prefix + k));
        const current = JSON.parse(store.getItem(device + k));
        if (k === "recent") {
          const combined = [...(current || []), ...old];
          store.setItem(device + k, JSON.stringify(combined.filter((r,i) => combined.findIndex(x => x.code === r.code) === i).slice(0,30)));
        } else if (!current || old.time < current.time) store.setItem(device + k, JSON.stringify(old));
        store.removeItem(prefix + k);
      } catch {}
    }
  }
  const keys = () => [...new Set([...keysAt(prefix), ...keysAt(device).filter(localKey)])];
  let closing = false;
  const scope = {
    uid,
    auth,
    keys,
    soloGet(k) { return store.getItem(device + k); },
    soloSet(k,v) { if (!closing) store.setItem(device + k,v); },
    emailEnabled: emulator || cfg?.emailEnabled === true,
    getItem(k) {
      return closing ? null : store.getItem(path(k));
    },
    setItem(k, v) {
      if (!closing) store.setItem(path(k), v);
    },
    removeItem(k) {
      store.removeItem(path(k));
    },
    clear() {
      if (uid) for (const k of keysAt(prefix)) store.removeItem(prefix + k);
    },
    async logout() {
      if (!auth?.currentUser) return;
      closing = true;
      document.body.hidden = true;
      window.diceFirebase?.database?.goOffline();
      try {
        await auth.signOut();
        this.clear();
        location.reload();
      } catch {
        closing = false;
        document.body.hidden = false;
        window.diceFirebase?.database?.goOnline();
        throw new Error("sign-out");
      }
    },
  };
  window.gameStore = scope;
  function checkIdentity(user) {
    if ((user?.uid || null) === uid || closing) return;
    closing = true;
    document.body.hidden = true;
    window.diceFirebase?.database?.goOffline();
    if (uid) scope.clear();
    location.reload();
  }
  auth?.onAuthStateChanged(checkIdentity);
  // Detect a server-deleted account when this browser returns, even if it
  // still has a cached token. A network failure leaves offline solo usable.
  if (uid && navigator.onLine) auth.currentUser.getIdToken(true).catch(() => {});
  window.addEventListener("pagehide", () => {
    document.body.style.visibility = "hidden";
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      location.reload();
      return;
    }
    document.body.style.visibility = "";
  });
  // On first anonymous sign-in the auth observer reloads into its own namespace.
  for (const path of ["app.js", "studio.js"]) {
    await new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = path;
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
  }
})().catch(() => {
  document.querySelector("#splash")?.classList.add("done");
  const error = document.createElement("p");
  error.setAttribute("role", "alert");
  error.textContent =
    "게임을 열지 못했어요. 브라우저의 저장 공간과 연결을 확인하고 새로고침해 주세요.";
  document.querySelector("#home").prepend(error);
});
