"use strict";
const dialog = document.querySelector("#studioDialog");
const box = document.querySelector("#studioBody");
const notice = document.querySelector("#studioStatus");
const studioTitle = document.querySelector("#studioTitle");
const $id = (id) => document.getElementById(id);
let language =
  gameStore.getItem("language") ||
  (navigator.language.startsWith("ko") ? "ko" : "en");
const tr = (text) => (language === "en" ? CNM_EN[text] || text : text);
const sec = (ms) => (ms / 1000).toFixed(2) + (language === "en" ? " s" : "초");
const countText = (n) => n + (language === "en" ? " puzzles" : "문제");
const make = (tag, text, parent = box) => {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = tr(text);
  parent.append(el);
  return el;
};
const say = (message) => {
  notice.textContent = tr(message);
};
function action(text, fn, parent = box, primary = false) {
  const b = make("button", text, parent);
  b.type = "button";
  if (primary) b.className = "primary";
  b.addEventListener("click", async () => {
    if (b.disabled) return;
    b.disabled = true;
    try {
      await fn();
    } catch {
      say("계정 요청을 처리하지 못했어요. 연결과 로그인 정보를 확인하세요.");
    } finally {
      b.disabled = false;
    }
  });
  return b;
}
function modal(title) {
  studioTitle.textContent = tr(title);
  box.replaceChildren();
  say("");
  if (!dialog.open) dialog.showModal();
}
function closeStudio() {
  dialog.close();
}
$id("studioClose").onclick = closeStudio;
dialog.addEventListener("close", () => {
  box.replaceChildren();
  say("");
});
function json(key, fallback) {
  try {
    return JSON.parse(gameStore.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}
function save(key, v) {
  gameStore.setItem(key, JSON.stringify(v));
}
function records() {
  return gameStore
    .keys()
    .filter((k) => k.startsWith("run/") || k.startsWith("soloRun/"))
    .map((k) => json(k, null))
    .filter(Boolean)
    .sort((a, b) => b.finishedAt - a.finishedAt);
}
function addRun(row, solo = false) {
  const prefix = solo ? "soloRun/" : "run/";
  if (gameStore.getItem(prefix + row.id)) return;
  save(prefix + row.id, row);
  for (const old of records().filter(r => gameStore.getItem(prefix + r.id)).slice(80)) gameStore.removeItem(prefix + old.id);
}
let syncConnected = false;
let flushing = false,
  syncTimer = null,
  retryDelay = 1500,
  retryCount = 0;
function retrySync() {
  if (syncTimer || !navigator.onLine || retryCount >= 3) return;
  retryCount++;
  syncTimer = setTimeout(() => {
    syncTimer = null;
    void syncRuns();
  }, retryDelay);
  retryDelay = Math.min(retryDelay * 2, 60000);
}
async function syncRuns() {
  if (flushing || !syncConnected || !navigator.onLine || !gameStore.uid || !firebaseState.ready)
    return;
  flushing = true;
  try {
    for (const row of records()
      .filter((r) => !r.synced && gameStore.getItem("run/" + r.id))
      .reverse()) {
      if (gameStore.auth?.currentUser?.uid !== gameStore.uid) return;
      // Use one of 32 slots. RTDB verifies both the parity prefix and the final hex digit.
      const odd = parseInt(row.id.at(-2), 16) % 2 === 1;
      const slot = (odd ? "x" : "") + row.id.at(-1);
      const ref = window.diceFirebase.database.ref(
        "personalRuns/" + gameStore.uid + "/" + slot,
      );
      const code = CnmRules.encode({
        kind: "one",
        difficulty: row.difficulty,
        limit: row.limit,
        problems: [row.problem],
      });
      try {
        await ref.set({
          id: row.id,
          finishedAt: row.finishedAt,
          receivedAt: firebase.database.ServerValue.TIMESTAMP,
          code,
          expression: row.expression || "",
        });
      } catch (error) {
        if (error.code !== "PERMISSION_DENIED") throw error;
        const stored = (await ref.get()).val();
        // The server can already have this receipt or a newer run for this slot.
        if (!stored || (stored.id !== row.id && stored.finishedAt < row.finishedAt)) throw error;
      }
      if (gameStore.getItem("run/" + row.id))
        save("run/" + row.id, { ...row, synced: true });
    }
    retryDelay = 1500;
    retryCount = 0;
  } catch {
    retrySync();
  } finally {
    flushing = false;
  }
}
async function restoreRuns() {
  if (!gameStore.uid || !firebaseState.ready || !navigator.onLine) return;
  try {
    const ref = diceFirebase.database
      .ref("personalRuns/" + gameStore.uid)
      .orderByChild("finishedAt")
      .limitToLast(32);
    const snapshot = await ref.once("value");
    snapshot.forEach((child) => {
      const r = child.val();
      try {
        const c = CnmRules.decode(r.code);
        if (!/^[a-f0-9-]{36}$/.test(r.id) || c.kind !== "one") return;
        addRun({
          id: r.id,
          finishedAt: r.finishedAt,
          problem: c.problems[0],
          difficulty: c.difficulty,
          limit: c.limit,
          expression: r.expression || "",
          synced: true,
        });
      } catch {}
    });
  } catch {}
  await syncRuns();
}
window.addEventListener("offline", () => {
  syncConnected = false;
  diceFirebase.database?.goOffline();
});
window.addEventListener("online", () => {
  retryCount = 0;
  diceFirebase.database?.goOnline();
});
firebaseInitPromise.then(() => {
  if (!firebaseState.ready) return;
  const ref = diceFirebase.database.ref(".info/connected");
  let restored = false;
  ref.on("value", (snap) => {
    syncConnected = snap.val() === true;
    if (!syncConnected) return;
    if (!restored) {
      restored = true;
      void restoreRuns();
    } else {
      void syncRuns();
    }
  });
});
const onceTr = new WeakMap();
function translateText(node) {
  const value = node.nodeValue.trim();
  if (!value) return;
  const old = onceTr.get(node);
  const ko = old && old.rendered === value ? old.ko : value;
  let translated = tr(ko);
  if (language === "en" && translated === ko) {
    translated = ko
      .replace(/^(\d+)점$/, "$1 pts")
      .replace(/^(\d+)분$/, "$1 min")
      .replace(/^(\d+)문제$/, "$1 puzzles")
      .replace(
        /^흰 주사위 (\d+)개를 더 사용해야 합니다\.$/,
        "Use $1 more white dice.",
      )
      .replace(
        /^다음 스킨까지 (\d+)개 남았어요\.$/,
        "$1 more clears to unlock the next theme.",
      )
      .replace(
        /^계산값은 (.+)입니다. 목표 (\d+)에 다시 도전하세요\.$/,
        "Your expression equals $1. Try to reach $2.",
      )
      .replace(/^목표 ([\d?]+)$/, "Target $1")
      .replace(/^(\d+(?:\.\d+)?)초$/, "$1 s")
      .replace(/^(\d+)개$/, "$1")
      .replace(/^다음 스킨까지 (\d+)개$/, "$1 to the next skin");
  }
  onceTr.set(node, { ko, rendered: translated });
  if (translated !== value)
    node.nodeValue = node.nodeValue.replace(value, translated);
}
function translateTree(root) {
  if (root.nodeType === 3) {
    translateText(root);
    return;
  }
  if (
    root.nodeType !== 1 ||
    ["SCRIPT", "STYLE", "TEXTAREA"].includes(root.tagName)
  )
    return;
  for (const el of [
    root,
    ...root.querySelectorAll("[title],[aria-label],[placeholder]"),
  ]) {
    for (const attr of ["title", "aria-label", "placeholder"]) {
      const v = el.getAttribute(attr);
      if (v && tr(v) !== v) el.setAttribute(attr, tr(v));
    }
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode())
    if (!walker.currentNode.parentElement.closest("script,style,textarea"))
      translateText(walker.currentNode);
}
document.documentElement.lang = language;
new MutationObserver((entries) => {
  for (const entry of entries) {
    if (entry.type === "characterData") translateText(entry.target);
    else entry.addedNodes.forEach(translateTree);
  }
}).observe(appFrame, { subtree: true, childList: true, characterData: true });
translateTree(appFrame);
let lastVisit = 0;
async function registerOnlineVisit() {
  try {
    const user = gameStore.auth?.currentUser;
    if (!user || !navigator.onLine) throw Error();
    if (Date.now() - lastVisit < 60000) return true;
    const ref = firebase.database().ref("onlineActivity/" + user.uid);
    const now = Date.now() + (diceFirebase.serverTimeOffset || 0);
    const last = (await ref.get()).val();
    if (last !== null && last <= 0) {
      modal("계정");
      make("p", "온라인 계정의 이용 기간이 끝났거나 삭제 중입니다. 혼자하기 기록은 이 브라우저에 남습니다.");
      action("로그아웃", () => gameStore.logout());
      return false;
    }
    if (last === null || now - last >= 60000) await ref.set(firebase.database.ServerValue.TIMESTAMP);
    lastVisit = Date.now();
    return true;
  } catch {
    modal("계정");
    say("온라인 접속을 확인하지 못했어요. 연결 후 다시 시도하세요.");
    return false;
  }
}
setInterval(() => {
  if (gameStore.uid && !document.hidden && onlineScreen.classList.contains("active"))
    void registerOnlineVisit();
}, 600000);
function browserHelp(link = location.href.split(/[?#]/)[0]) {
  make("p", "이 브라우저에서 계정을 찾지 못했어요. 기존 익명 계정을 쓰려면 링크를 복사해 평소 게임하던 브라우저에서 여세요.");
  action("링크 복사", async () => {
    try { await navigator.clipboard.writeText(link); say("복사했어요."); }
    catch {
      const field = make("input");
      field.readOnly = true;
      field.value = link;
      field.select();
    }
  });
}
function deleteAccountDialog(user) {
  modal("온라인 계정 영구 삭제");
  make("p", "온라인 이용이 즉시 중단되고 프로필과 개인 기록이 삭제됩니다. 복구할 수 없습니다. 남은 인증 정보와 대전방 기록은 관리자가 정리합니다. 혼자하기 기록은 남습니다.");
  let password;
  if (!user.isAnonymous) {
    password = make("input");
    password.type = "password";
    password.autocomplete = "current-password";
    password.placeholder = tr("비밀번호");
    password.setAttribute("aria-label", password.placeholder);
  }
  const label = make("label", "계속하려면 지금삭제를 입력하세요.");
  const input = make("input", undefined, label);
  input.autocomplete = "off";
  const button = action("영구 삭제", async () => {
    if (input.value !== "지금삭제" || user.uid !== gameStore.auth.currentUser?.uid) return;
    if (password) await user.reauthenticateWithCredential(firebase.auth.EmailAuthProvider.credential(user.email, password.value));
    await firebase.database().ref().update({
      ["onlineActivity/" + user.uid]: 0,
      ["users/" + user.uid]: null,
      ["personalRuns/" + user.uid]: null,
    });
    sessionStorage.setItem("cnm-deleted", "1");
    try {
      await user.delete();
    } catch {
      // The durable lock also queues cleanup if Auth requires a fresh login.
      await gameStore.logout();
    }
  });
  button.disabled = true;
  input.oninput = () => { button.disabled = input.value !== "지금삭제"; };
  action("취소", () => studioAccount());
  input.focus();
}
function studioAccount(online = false) {
  modal("계정");
  if (!gameStore.auth) {
    make("p", "온라인 연결을 확인해 주세요.");
    return;
  }
  const user = gameStore.auth.currentUser;
  make(
    "p",
    user
      ? user.isAnonymous
        ? "현재 브라우저의 익명 계정"
        : "로그인한 계정"
      : "도전장과 자랑하기 QR은 가입 없이 열 수 있어요. 새 온라인 계정으로 시작을 선택하면 익명 계정을 만듭니다.",
  );
  make("p", "온라인 모드를 90일 이상 이용하지 않으면 관리자가 정리 작업을 실행할 때 계정과 온라인 기록을 삭제합니다. 혼자하기 기록은 이 브라우저에 남습니다.");
  if (!user) {
    let link;
    if (incoming) {
      try { link = new URL("?challenge=" + CnmRules.encode(CnmRules.decode(incoming)), location.href).href; }
      catch {}
    }
    browserHelp(link);
    make("p", "온라인 대전을 위해 계정 번호와 게임 기록을 미국과 싱가포르의 Firebase에서 처리해요. 별명에는 실명이나 연락처를 쓰지 마세요.");
    make("a", "개인정보처리방침").href = "privacy.html";
    action("새 온라인 계정으로 시작", async () => {
      sessionStorage.setItem("cnm-next", "online");
      await gameStore.auth.signInAnonymously();
    });
  }
  if (gameStore.emailEnabled && (!user || user.isAnonymous)) {
    const email = make("input");
    email.type = "email";
    email.autocomplete = "username";
    email.placeholder = tr("이메일");
    email.setAttribute("aria-label", email.placeholder);
    const pass = make("input");
    pass.type = "password";
    pass.autocomplete = "current-password";
    pass.placeholder = tr("비밀번호");
    pass.setAttribute("aria-label", pass.placeholder);
    if (user)
      action("계정 연결", async () => {
        await user.linkWithCredential(
          firebase.auth.EmailAuthProvider.credential(
            email.value.trim(),
            pass.value,
          ),
        );
        studioAccount();
      });
    if (!user)
      action("이메일 계정 로그인", async () => {
        if (online) sessionStorage.setItem("cnm-next", "online");
        await gameStore.auth.signInWithEmailAndPassword(
          email.value.trim(),
          pass.value,
        );
      });
  }
  if (user) {
    action("온라인 계정 직접 삭제", () => deleteAccountDialog(user));
    if (user.isAnonymous && !gameStore.emailEnabled)
      make(
        "p",
        "이 계정은 이 브라우저에서 복원돼요. 로그아웃하면 같은 익명 계정으로 돌아올 수 없어요.",
      );
    if (user.isAnonymous && gameStore.emailEnabled)
      make(
        "p",
        "익명 계정에서 로그아웃하면 다시 접속할 수 없어요. 이메일 계정을 연결한 후 로그아웃할 수 있어요.",
      );
    action(user.isAnonymous ? "복구 없이 로그아웃" : "로그아웃", async () => {
      if (
        confirm(
          tr(
            "이 브라우저에서 로그아웃할까요? 혼자하기 기록은 남고 온라인 계정의 저장 정보는 지워집니다.",
          ),
        )
      ) {
        clearRoomSubscription();
        await gameStore.logout();
      }
    });
  }
  if (user) make("a", "개인정보처리방침").href = "privacy.html";
}
let sessionRows = [],
  current = null,
  roundId = "",
  lastRow = null,
  sourceDifficulty = null,
  tutorial = false,
  lastComparison = "",
  activeIndex = 0;
let speedStart = 0,
  speedPassed = 0,
  speedReply = null,
  onlineWhole = null,
  onlineRows = [];
function studioEnd() {
  speedStart = 0;
  speedPassed = 0;
  speedReply = null;
  $id("localPass").hidden = true;
  if (sourceDifficulty !== null) {
    selectedDifficulty = sourceDifficulty;
    sourceDifficulty = null;
    renderDifficulty();
  }
  current = null;
  tutorial = false;
  activeIndex = 0;
  sessionRows = [];
  lastComparison = "";
  $id("tutorialGuide")?.remove();
}
function studioRoundProblem() {
  roundId = crypto.randomUUID();
  lastRow = null;
  $id("resultTools").hidden = true;
  $id("resultTools").querySelector('[data-action="challenge"]').hidden = false;
  if (tutorial) return { tens: 10, ones: 5, target: 15, dice: [1, 2, 3, 4, 5] };
  return current?.problems[activeIndex];
}
function studioRoundLimit() {
  return tutorial ? 0 : current?.limit;
}
function studioFastReveal() {
  return (
    (current?.kind === "speedrun" && activeIndex > 0) ||
    tutorial ||
    gameStore.getItem("motion") === "off" ||
    matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
function studioSolved(elapsed) {
  if (tutorial) {
    modal("튜토리얼");
    make(
      "p",
      "잘했어요! 결과 화면에서 내 기록이나 정답을 뺀 도전장을 보낼 수 있어요.",
    );
    action("홈", () => {
      closeStudio();
      openHome();
    });
    return true;
  }
  if (lastRow?.id === roundId) return true;
  const ms = Math.round(elapsed);
  const problem = {
    tens: game.tens,
    ones: game.ones,
    target: game.target,
    dice: game.dice.map((d) => d.value),
    ms,
  };
  const row = {
    id: roundId,
    finishedAt: Date.now(),
    problem,
    expression: stringifyTokens(game.tokens),
    difficulty: selectedDifficulty,
    limit: game.timeLimit,
    personalBest: saveRecord(ms, stringifyTokens(game.tokens)),
  };
  lastRow = row;
  addRun(row, true);
  sessionRows.push(row);
  if (sessionRows.length > 10) sessionRows = [row];
  void syncRuns();
  $id("resultTools").hidden = false;
  if (!current) return false;
  if (current.kind === "speedrun") {
    if (
      sessionRows.length >= current.goal ||
      activeIndex + 1 >= current.problems.length
    )
      finishLocalSpeedrun();
    else {
      activeIndex++;
      startRound();
    }
    return true;
  }
  if (activeIndex + 1 < current.problems.length) {
    activeIndex++;
    startRound();
    return true;
  }
  const total = sessionRows.reduce((n, r) => n + r.problem.ms, 0),
    other = current.problems.reduce((n, p) => n + p.ms, 0);
  const key = CnmRules.encode(current),
    recent = json("recent", []),
    previous = recent.find((r) => r.code === key);
  const result = {
    code: key,
    first: previous?.first ?? total,
    best: Math.min(previous?.best ?? total, total),
    last: total,
  };
  save(
    "recent",
    [result, ...recent.filter((r) => r.code !== key)].slice(0, 30),
  );
  lastComparison = other
    ? tr(total === other ? "무승부" : total < other ? "승리" : "패배") +
      " · " +
      tr("친구 기록") +
      " " +
      sec(other) +
      " · " +
      tr("기록 차이") +
      " " +
      sec(Math.abs(other - total))
    : tr("일일 문제 · 한국 표준시");
  openSuccessResult(total);
  resultKicker.textContent = tr("결과 비교");
  resultMessage.textContent =
    lastComparison +
    " · " +
    tr("첫 도전") +
    " " +
    sec(result.first) +
    " · " +
    tr("최고 도전") +
    " " +
    sec(result.best);
  resultRewardButton.hidden = true;
  resultNextButton.textContent = tr("다시 도전하기");
  return true;
}
function studioTimeout() {
  lastRow = null;
  $id("resultTools").hidden = true;
  if (current) resultNextButton.textContent = tr("다시 도전하기");
}
resultNextButton.addEventListener(
  "click",
  (event) => {
    if (!current) return;
    event.stopImmediatePropagation();
    launch(current);
  },
  true,
);
$id("soloButton").addEventListener(
  "click",
  () => {
    studioEnd();
    resultNextButton.textContent = tr("다음 문제");
  },
  true,
);
function createChallenge(rows, kind) {
  return {
    kind,
    difficulty: rows[0].difficulty,
    limit: rows[0].limit,
    problems: rows.map((r) => r.problem),
  };
}
function launch(c) {
  if (!c.problems.every((p) => canSolveWithBasicOps(p.dice, p.target))) {
    say("코드의 길이, 형식 또는 버전이 올바르지 않아요.");
    return;
  }
  closeStudio();
  studioEnd();
  sourceDifficulty = selectedDifficulty;
  current = c;
  selectedDifficulty = c.difficulty;
  renderDifficulty();
  $id("localPass").hidden = c.kind !== "speedrun";
  openGameScreen();
}
function preview(c, { chooseDifficulty = false } = {}) {
  modal(
    c.kind === "speedrun"
      ? "스피드런"
      : c.kind === "daily"
        ? "오늘의 문제"
        : c.kind === "series"
          ? "전체 게임 도전"
          : "한 문제 도전",
  );
  const rulesText = [countText(c.problems.length), c.limit ? sec(c.limit) : tr("무제한")];
  if (chooseDifficulty) {
    const group = make("fieldset");
    group.className = "daily-difficulty";
    make("legend", "난이도 선택", group);
    for (const [value, name] of [["basic", "사칙연산"], ["power", "지수 포함"]]) {
      const label = make("label", undefined, group);
      const radio = make("input", undefined, label);
      radio.type = "radio";
      radio.name = "daily-difficulty";
      radio.value = value;
      radio.checked = c.difficulty === value;
      radio.onchange = () => { c = { ...c, difficulty: value }; };
      make("span", name, label);
    }
  } else {
    rulesText.unshift(tr(c.difficulty === "power" ? "지수 포함" : "사칙연산"));
  }
  make("p", rulesText.join(" · "));
  if (c.kind === "speedrun")
    make(
      "p",
      tr("전체 제한시간") +
        " " +
        sec(c.totalLimit) +
        " · " +
        tr("완료 문항수") +
        " " +
        c.goal +
        " · " +
        tr("친구 공유 기록 · 서버 미검증") +
        " " +
        c.solved +
        "/" +
        c.goal +
        " · " +
        sec(c.elapsed),
    );
  make("p", "도전을 시작하면 문제가 공개돼요.");
  if (c.problems.some((p) => p.ms))
    make(
      "p",
      tr("친구 공유 기록 · 서버 미검증") +
        "  " +
        sec(c.problems.reduce((n, p) => n + p.ms, 0)),
    );
  action("도전 시작", () => launch(c), box, true);
  action(c.kind === "daily" ? "오늘의 문제 공유" : "공유", () => {
    sharePreview(c, true);
    if (c.kind === "daily") {
      action("문제로 돌아가기", () => preview(c, { chooseDifficulty }));
    }
  });
  if (!gameStore.uid) {
    make("p", "계정 없이 이 도전을 풀 수 있어요.");
    browserHelp(new URL("?challenge=" + CnmRules.encode(c), location.href).href);
    action("기존 아이디로 접속", () => studioAccount());
  }
}
function receive() {
  modal("도전장 받기");
  const input = make("textarea");
  input.maxLength = 240;
  input.setAttribute("aria-label", tr("도전 코드 또는 링크"));
  input.placeholder = tr("도전 코드 또는 링크");
  action("붙여넣기", async () => {
    try {
      const raw = await navigator.clipboard.readText();
      if (raw.length > 240) throw Error();
      input.value = raw;
    } catch {
      say("코드를 직접 붙여넣어 주세요.");
    }
  });
  action(
    "도전장 확인",
    () => {
      try {
        const c = CnmRules.decode(input.value);
        history.replaceState(null, "", "?challenge=" + CnmRules.encode(c));
        preview(c);
      } catch {
        say("코드의 길이, 형식 또는 버전이 올바르지 않아요.");
      }
    },
    box,
    true,
  );
}
function showHistory(rows = records()) {
  modal("푼 문제 보기");
  if (!rows.length) make("p", "아직 완료한 문제가 없어요.");
  for (const [index, row] of rows.slice(0, 30).entries()) {
    const mode = tr(row.difficulty === "power" ? "지수 포함" : "사칙연산");
    make("p", "#" + (index + 1) + " · " + mode + " · " + sec(row.problem.ms));
    const solution = make("details");
    make("summary", "내 풀이 확인", solution);
    make("p", tr("목표") + " " + row.problem.target + " · " + row.problem.dice.join(" · "), solution);
    make("p", tr("정답 수식") + "  " + row.expression, solution);
    action("친구에게 도전장 보내기", () =>
      sharePreview(createChallenge([row], "one"), true),
    );
  }
}
function showRecent() {
  modal("최근 도전 기록");
  const rows = json("recent", []);
  if (!rows.length) make("p", "아직 완료한 문제가 없어요.");
  for (const row of rows) {
    make(
      "p",
      tr("첫 도전") +
        " " +
        sec(row.first) +
        " · " +
        tr("최고 도전") +
        " " +
        sec(row.best),
    );
    action("다시 도전하기", () => preview(CnmRules.decode(row.code)));
  }
}
let guidePhase = 0;
function guide() {
  guidePhase = 0;
  closeStudio();
  studioEnd();
  tutorial = true;
  openGameScreen();
  const bar = document.createElement("div");
  bar.id = "tutorialGuide";
  bar.className = "studio-guide";
  gameScreen.querySelector(".game-board").before(bar);
  make("span", "", bar);
  action("건너뛰기", openHome, bar);
  studioGuideStep();
}
function studioGuideStep() {
  const bar = $id("tutorialGuide");
  if (!tutorial || !bar) return;
  document.querySelector(".guide-focus")?.classList.remove("guide-focus");
  const count = game.tokens.length;
  if (guidePhase === 0 && count === 1) guidePhase = 1;
  else if (guidePhase === 1 && !count) guidePhase = 2;
  else if (guidePhase === 2 && count === 1) guidePhase = 3;
  else if (guidePhase === 3 && !count) guidePhase = 4;
  const sequence = ["(", "1", "+", "2", ")", "+", "3", "+", "4", "+", "5"];
  const value =
    guidePhase === 0 ? "1" : guidePhase === 2 ? "2" : sequence[count];
  const die = () =>
    [...diceTray.children].find((el) => el.textContent.trim() === value);
  const next =
    guidePhase === 1
      ? undoButton
      : guidePhase === 3
        ? clearExpressionButton
        : guidePhase === 4 && count >= sequence.length
          ? answerCheckButton
          : /^[1-6]$/.test(value)
            ? die()
            : [...gameScreen.querySelectorAll("[data-op]")].find(
                (b) => b.dataset.op === value,
              );
  const hints = [
    "목표는 15예요. 먼저 흰 주사위 1을 눌러 보세요.",
    "⌫를 눌러 방금 고른 주사위를 되돌려 보세요.",
    "이번에는 흰 주사위 2를 눌러 보세요.",
    "전체 지우기로 식을 비워 보세요.",
  ];
  bar.firstChild.textContent =
    guidePhase < 4
      ? tr(hints[guidePhase])
      : tr(
          count >= sequence.length
            ? "정답을 확인해 보세요."
            : "강조된 버튼으로 다음 식을 만들어 보세요.",
        ) + "  (1 + 2) + 3 + 4 + 5 = 15";
  for (const b of [
    ...diceTray.children,
    ...gameScreen.querySelectorAll("[data-op]"),
    undoButton,
    clearExpressionButton,
    answerCheckButton,
  ])
    b.disabled = b !== next;
  next?.classList.add("guide-focus");
}
function help() {
  modal("게임 설명서");
  action("게임 방법 배우기", guide, box, true);
  for (const [korean, english] of CNM_GUIDE)
    make("p", language === "en" ? english : korean);
  const img = make("img");
  img.src = "art/guide.png";
  img.alt = tr("게임 설명서");
  make("h3", "동영상 설명서");
  let registered = 0;
  for (const [key, label] of Object.entries({
    intro: "공식 게임 소개",
    start: "처음 시작하는 방법",
    modes: "게임 모드별 설명",
    advanced: "고급 플레이 방법",
    challenge: "친구에게 도전장 보내는 방법",
    share: "SNS 기록 공유 방법",
    install: "스마트폰 및 PC 설치 방법",
  })) {
    const id = CNM_VIDEO_IDS[key];
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) continue;
    registered++;
    action(label, () => {
      if (!navigator.onLine) {
        say("오프라인에서는 위의 설명서를 이용하세요.");
        return;
      }
      modal(label);
      const frame = make("iframe");
      frame.src = "https://www.youtube-nocookie.com/embed/" + id;
      frame.allowFullscreen = true;
      frame.title = tr(label);
      frame.referrerPolicy = "strict-origin-when-cross-origin";
      const link = make("a", "유튜브에서 보기");
      link.href = "https://www.youtube.com/watch?v=" + id;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    });
  }
  if (!registered) make("p", "등록된 영상이 아직 없어요.");
}
function drawQr(ctx, link, x, y, size) {
  const qr = qrcode(0, "M");
  qr.addData(link, "Byte");
  qr.make();
  const n = qr.getModuleCount(),
    cell = Math.floor(size / (n + 8)),
    extent = (n + 8) * cell;
  ctx.fillStyle = "#fff";
  ctx.fillRect(x, y, extent, extent);
  ctx.fillStyle = "#071321";
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++)
      if (qr.isDark(r, c))
        ctx.fillRect(x + (c + 4) * cell, y + (r + 4) * cell, cell, cell);
}
function sharePreview(c, isChallenge, row = null) {
  const includeChallenge = isChallenge || c.kind === "daily";
  const code = CnmRules.encode(c),
    link = CnmRules.site + "?challenge=" + code;
  modal("공유 미리보기");
  const size = make("select");
  size.setAttribute("aria-label", "Image size");
  for (const [n, label] of [
    [1080, "정사각형"],
    [1350, "세로 피드"],
    [1920, "스토리"],
  ]) {
    const opt = make("option", tr(label) + " · 1080 × " + n, size);
    opt.value = n;
  }
  const aliasLabel = make("label"),
    toggle = document.createElement("input");
  toggle.type = "checkbox";
  aliasLabel.append(
    toggle,
    document.createTextNode(" " + tr("공유할 닉네임 표시")),
  );
  const alias = make("input");
  alias.hidden = true;
  alias.maxLength = 10;
  alias.placeholder = tr("공유용 별명");
  alias.setAttribute("aria-label", alias.placeholder);
  alias.autocomplete = "off";
  const canvas = make("canvas");
  canvas.width = 1080;
  canvas.setAttribute("aria-label", tr("공유 미리보기"));
  const copy = make("textarea");
  copy.readOnly = true;
  copy.setAttribute("aria-label", tr("기록 및 게임 링크 복사"));
  const title = tr(
    c.kind === "speedrun"
      ? "스피드런"
      : c.kind === "daily"
        ? "오늘의 문제"
        : c.kind === "series"
          ? "전체 게임 도전"
          : isChallenge
            ? "한 문제 도전"
            : "혼자하기",
  );
  const total =
    c.kind === "speedrun"
      ? c.elapsed
      : c.problems.reduce((n, p) => n + p.ms, 0);
  const detail = total ? sec(total) : countText(c.problems.length);
  const unplayedDaily = c.kind === "daily" && !total;
  const caption = tr(unplayedDaily ? "일일 문제 · 한국 표준시" : "개인 기록 · 서버 미검증");
  const invitation = tr(unplayedDaily ? "오늘의 문제를 풀어 보세요!" : "내 기록을 깰 수 있겠어?");
  const choice = Object.hasOwn(skinNames, selectedSkin)
    ? selectedSkin
    : "arena";
  const art = new Image();
  art.src =
    "art/" +
    ({
      basic: "classic",
      classroom: "classic",
      box: "temple",
      star: "arena",
      robot: "arcade",
      dino: "world",
    }[choice] || choice) +
    ".jpg";
  let file = null,
    revision = 0,
    shareText = "",
    downloadButton,
    nativeButton;
  function ready(enabled) {
    for (const b of [downloadButton, nativeButton])
      if (b) b.disabled = !enabled;
  }
  function paint() {
    const generation = ++revision;
    file = null;
    ready(false);
    const name = toggle.checked ? alias.value.trim() : "";
    const valid =
      !toggle.checked ||
      (/^[\p{L}\p{N}]{1,10}$/u.test(name) &&
        ![
          gameStore.uid,
          gameStore.auth?.currentUser?.displayName,
          gameStore.auth?.currentUser?.email,
        ].includes(name));
    say(valid ? "" : "닉네임은 한글·영문·숫자 1~10자로 입력하세요.");
    const shown = valid ? name : "",
      h = Number(size.value);
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#102039";
    ctx.fillRect(0, 0, 1080, h);
    const top = h * 0.25,
      ph = h * 0.29;
    if (art.complete && art.naturalWidth) {
      ctx.drawImage(art, 0, 0, art.width, art.height, 40, top, 1000, ph);
    }
    ctx.strokeStyle = "#cca66a";
    ctx.lineWidth = 3;
    ctx.strokeRect(24, 24, 1032, h - 48);
    function line(str, y, font, color = "#fff2d4", x = 74, width = 922) {
      ctx.fillStyle = color;
      ctx.font = font;
      ctx.fillText(str, x, y, width);
    }
    line(
      "CNM   D I C E   M A S T E R",
      h * 0.082,
      "bold 27px Georgia",
      "#ecc47e",
    );
    line("CNM 수학주사위", h * 0.18, "bold 72px serif");
    line(
      title +
        "   ·   " +
        tr(c.difficulty === "basic" ? "사칙연산" : "지수 포함") +
        "   ·   " +
        tr(skinNames[choice]),
      h * 0.6,
      "bold 34px sans-serif",
      "#e7c991",
    );
    line(detail, h * 0.69, "bold 78px Georgia");
    const summary =
      c.kind === "speedrun"
        ? tr("푼 문제") +
          " " +
          c.solved +
          "/" +
          c.goal +
          "   ·   " +
          tr("패스") +
          " " +
          c.passed
        : includeChallenge
          ? tr("도전을 시작하면 문제가 공개돼요.")
          : tr("푼 문제") +
            " " +
            c.problems.length +
            (row?.personalBest ? "    " + tr("개인 최고 기록") : "");
    line(summary, h * 0.745, "32px sans-serif");
    line(
      (shown ? shown + "   ·   " : "") + caption,
      h * 0.79,
      "24px sans-serif",
      "#d6cbb7",
    );
    line(
      invitation,
      h * 0.875,
      "bold 36px sans-serif",
      "#f5d495",
      74,
      650,
    );
    line(CnmRules.site, h * 0.93, "27px sans-serif", "#fff2d4", 74, 630);
    drawQr(ctx, link, 790, h - 224, 198);
    const text = [
      "🎲 CNM 수학주사위",
      title + " · " + tr(c.difficulty === "power" ? "지수 포함" : "사칙연산") + " · " + detail,
      summary,
      shown,
      caption,
      invitation,
      CnmRules.site,
      link,
    ]
      .filter(Boolean)
      .join("\n");
    shareText = text;
    copy.value = text;
    if (valid)
      canvas.toBlob((blob) => {
        if (blob && generation === revision) {
          file = new File([blob], "cnm-dice-" + h + ".png", {
            type: "image/png",
          });
          ready(true);
        }
      }, "image/png");
  }
  art.onload = paint;
  size.onchange = paint;
  alias.oninput = paint;
  toggle.onchange = () => {
    alias.hidden = !toggle.checked;
    paint();
  };
  paint();
  const buttons = make("div");
  buttons.className = "studio-buttons";
  downloadButton = action(
    "기록 이미지 저장",
    () => {
      if (!file) {
        say("이미지를 준비하지 못했어요.");
        return;
      }
      const url = URL.createObjectURL(file),
        a = document.createElement("a");
      a.href = url;
      a.download = file.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    },
    buttons,
  );
  const copyText = async (value) => {
    try {
      await navigator.clipboard.writeText(value);
      say("복사했어요.");
    } catch {
      copy.value = value;
      copy.select();
      say("복사를 사용할 수 없어요. 아래 텍스트를 선택해 복사하세요.");
    }
  };
  action("기록 및 게임 링크 복사", () => copyText(shareText), buttons);
  if (includeChallenge) {
    action("도전 코드 복사", () => copyText(code), buttons);
    action("도전 링크 복사", () => copyText(link), buttons);
  }
  nativeButton = action(
    "공유 메뉴 열기",
    async () => {
      if (!navigator.share) {
        say("이 기기에서는 이미지를 저장한 뒤 SNS에 첨부할 수 있어요.");
        return;
      }
      if (!file) {
        say("이미지를 준비하지 못했어요.");
        return;
      }
      try {
        const share = { title: "CNM 수학주사위", text: shareText, url: link };
        if (navigator.canShare?.({ files: [file] })) share.files = [file];
        await navigator.share(share);
      } catch (e) {
        if (e.name !== "AbortError")
          say("이 기기에서는 이미지를 저장한 뒤 SNS에 첨부할 수 있어요.");
      }
    },
    buttons,
    true,
  );
  ready(Boolean(file));
}
function applyMotion() {
  document.body.classList.toggle(
    "no-motion",
    gameStore.getItem("motion") === "off",
  );
}
applyMotion();
function shareResultPuzzle(isChallenge) {
  if (!lastRow) return;
  const kind = current?.kind === "daily" ? "daily" : "one";
  sharePreview(createChallenge([lastRow], kind), isChallenge, lastRow);
}
const menu = {
  onlineHistory: () => showHistory(onlineRows),
  onlineShare: () =>
    onlineWhole
      ? sharePreview(onlineWhole, false)
      : onlineRows.length &&
        sharePreview(createChallenge([onlineRows.at(-1)], "one"), false),
  onlineChallenge: () =>
    onlineWhole ? sharePreview(onlineWhole, true) : showHistory(onlineRows),
  receive,
  help,
  account: () => studioAccount(),
  daily: () => preview(CnmRules.daily(new Date(), createSolvableProblem), { chooseDifficulty: true }),
  history: () => showHistory(),
  recent: showRecent,
  solved: () => showHistory(sessionRows),
  share: () =>
    speedReply
      ? sharePreview(speedReply, false)
      : shareResultPuzzle(false),
  challenge: () => shareResultPuzzle(true),
  series: () =>
    speedReply
      ? sharePreview(speedReply, true)
      : sessionRows.length &&
        sharePreview(createChallenge(sessionRows, "series"), true, lastRow),
  language: () => {
    gameStore.setItem("language", language === "ko" ? "en" : "ko");
    location.reload();
  },
  motion: () => {
    gameStore.setItem(
      "motion",
      gameStore.getItem("motion") === "off" ? "on" : "off",
    );
    applyMotion();
  },
};
document
  .querySelectorAll("[data-action]")
  .forEach((b) =>
    b.addEventListener("click", () => menu[b.dataset.action]?.()),
  );
document.addEventListener("keydown", (event) => {
  if (
    event.key !== "Backspace" ||
    dialog.open ||
    !settingsSheet.hidden ||
    event.target.closest("input,textarea,[contenteditable=true]")
  )
    return;
  if (
    game.isRevealed &&
    !game.isSolved &&
    (gameScreen.classList.contains("active") ||
      onlineScreen.classList.contains("active"))
  ) {
    event.preventDefault();
    undo();
  }
});
const incoming =
  location.search.length <= 250
    ? new URLSearchParams(location.search).get("challenge")
    : null;
if (sessionStorage.getItem("cnm-deleted") && !gameStore.uid) {
  sessionStorage.removeItem("cnm-deleted");
  modal("온라인 계정 영구 삭제");
  make("p", "온라인 이용을 중단하고 프로필과 개인 기록을 삭제했습니다. 혼자하기는 계속 이용할 수 있어요.");
} else if (incoming || location.search.includes("challenge=")) {
  sessionStorage.removeItem("cnm-next");
  try {
    preview(CnmRules.decode(incoming));
  } catch {
    receive();
    say("코드의 길이, 형식 또는 버전이 올바르지 않아요.");
  }
} else if (sessionStorage.getItem("cnm-next") === "online" && gameStore.uid) {
  sessionStorage.removeItem("cnm-next");
  openOnlineDifficultySheet();
} else if (
  !gameStore.uid &&
  !gameStore.getItem("welcomed") &&
  !Object.keys(localStorage).some((k) => k.startsWith("diceMath."))
) {
  gameStore.setItem("welcomed", "1");
  modal("처음 오셨나요?");
  make(
    "p",
    "검은 주사위 두 개를 더한 값이 목표예요. 흰 주사위 다섯 개를 한 번씩 사용해 보세요.",
  );
  action(
    "바로 게임 시작",
    () => {
      closeStudio();
      openGameScreen();
    },
    box,
    true,
  );
  action("게임 방법 배우기", guide);
  action("기존 아이디로 접속", () => studioAccount());
}
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker
    .register("sw.js")
    .then((reg) => {
      function offer() {
        if (
          !reg.waiting ||
          !navigator.serviceWorker.controller ||
          $id("applyUpdate")
        )
          return;
        const button = make(
          "button",
          "게임 종료 후 업데이트",
          home.querySelector(".studio-links"),
        );
        button.id = "applyUpdate";
        button.onclick = () => {
          if (home.classList.contains("active"))
            reg.waiting?.postMessage("activate");
        };
      }
      offer();
      reg.addEventListener("updatefound", () =>
        reg.installing?.addEventListener("statechange", offer),
      );
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (home.classList.contains("active") && $id("applyUpdate"))
          location.reload();
      });
    })
    .catch(() => {});
}

function onlineCapture(time, expression) {
  const problem = {
    tens: game.tens,
    ones: game.ones,
    target: game.target,
    dice: game.dice.map((d) => d.value),
    ms: Math.round(time),
  };
  const limit = isSpeedrunMode()
    ? getSpeedrunProblemTimeLimitMs()
    : getBattleTimeLimitMs();
  problem.ms = Math.max(0, Math.min(limit, problem.ms));
  return {
    id: crypto.randomUUID(),
    finishedAt: Date.now(),
    difficulty:
      battleState.firebaseRoomSnapshot?.difficulty === "power"
        ? "power"
        : "basic",
    limit,
    problem,
    expression,
  };
}
function onlineRemember(row) {
  addRun(row);
  onlineRows.push(row);
  void syncRuns();
}
function onlineFinal(room) {
  onlineWhole = null;
  const me = room?.players?.[gameStore.uid];
  if (room?.speedrun && room.speedrunType !== "competitive" && me) {
    const goal = getSpeedrunQuestionCount(room),
      problems = getSpeedrunProblemSet(room).map((p) => ({ ...p, ms: 0 }));
    const c = {
      kind: "speedrun",
      difficulty: room.difficulty,
      limit: room.problemTimeLimit,
      totalLimit: room.timeLimit,
      goal,
      problems,
      solved: Number(me.solvedCount || 0),
      passed: Number(me.passedCount || 0),
      elapsed: Math.min(
        room.timeLimit,
        Math.round(me.finishTime || getSpeedrunElapsedMs()),
      ),
    };
    try {
      CnmRules.encode(c);
      onlineWhole = c;
    } catch {}
  }
  $id("onlineResultTools").hidden = !onlineWhole && !onlineRows.length;
}
function studioOnReveal() {
  if (current?.kind === "speedrun" && !speedStart)
    speedStart = performance.now();
}
function studioClock() {
  if (current?.kind !== "speedrun" || !speedStart || game.isSolved)
    return false;
  if (performance.now() - speedStart >= current.totalLimit) {
    finishLocalSpeedrun();
    return true;
  }
  return false;
}
function passLocal() {
  if (current?.kind !== "speedrun" || game.isSolved || !game.isRevealed) return;
  game.isSolved = true;
  stopTimer();
  speedPassed++;
  if (
    activeIndex + 1 >= current.problems.length ||
    performance.now() - speedStart >= current.totalLimit
  ) {
    finishLocalSpeedrun();
    return;
  }
  activeIndex++;
  startRound();
}
function finishLocalSpeedrun() {
  game.isSolved = true;
  stopTimer();
  renderGame();
  $id("localPass").hidden = true;
  const elapsed = Math.min(
      current.totalLimit,
      Math.round(performance.now() - speedStart),
    ),
    solved = sessionRows.length;
  speedReply = { ...current, solved, passed: speedPassed, elapsed };
  let order = solved - current.solved;
  if (!order)
    order =
      solved >= current.goal
        ? current.elapsed - elapsed
        : current.passed - speedPassed;
  const code = CnmRules.encode(current),
    recent = json("recent", []),
    old = recent.find((r) => r.code === code);
  const metric = { solved, passed: speedPassed, elapsed };
  const better =
    !old?.bestRun ||
    solved > old.bestRun.solved ||
    (solved === old.bestRun.solved &&
      (solved === current.goal
        ? elapsed < old.bestRun.elapsed
        : speedPassed < old.bestRun.passed));
  const record = {
    code,
    first: old?.first ?? elapsed,
    best: better ? elapsed : old.best,
    last: elapsed,
    firstRun: old?.firstRun || metric,
    bestRun: better ? metric : old.bestRun,
  };
  save(
    "recent",
    [record, ...recent.filter((r) => r.code !== code)].slice(0, 30),
  );
  openSuccessResult(elapsed);
  resultKicker.textContent = tr(
    order === 0 ? "무승부" : order > 0 ? "승리" : "패배",
  );
  resultMessage.textContent =
    tr("친구 기록") +
    " " +
    current.solved +
    "/" +
    current.goal +
    " · " +
    sec(current.elapsed) +
    " / " +
    tr("내 기록") +
    " " +
    solved +
    "/" +
    current.goal +
    " · " +
    sec(elapsed) +
    " · " +
    tr("기록 차이") +
    " " +
    sec(Math.abs(current.elapsed - elapsed));
  $id("resultTools").hidden = false;
  $id("resultTools").querySelector('[data-action="challenge"]').hidden =
    !lastRow;
  resultRewardButton.hidden = true;
  resultNextButton.textContent = tr("다시 도전하기");
}
$id("localPass").onclick = passLocal;
