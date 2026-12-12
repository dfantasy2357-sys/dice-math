(function () {
  const globalConfig = window.DICE_MATH_FIREBASE_CONFIG || {};
  const hasFirebaseSdk = Boolean(window.firebase?.initializeApp);
  const hasConfig = Boolean(globalConfig.enabled && globalConfig.config?.apiKey && globalConfig.config?.projectId);
  const roomCodeChars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const onlineTimeLimitMs = 120000;

  function createRoomCode() {
    return Array.from({ length: 6 }, () => (
      roomCodeChars[crypto.getRandomValues(new Uint8Array(1))[0] % roomCodeChars.length]
    )).join("");
  }

  function normalizeTimeLimit(value) {
    return Number(value) === 60000 ? 60000 : onlineTimeLimitMs;
  }

  function normalizeSpeedrunTimeLimit(value) {
    const limit = Number(value || 300000);
    return limit >= 300000 && limit <= 1800000 && limit % 300000 === 0 ? limit : 300000;
  }

  function normalizeSpeedrunType(value) {
    return value === "competitive" ? "competitive" : "individual";
  }

  function normalizeSpeedrunQuestionCount(value) {
    return Number(value) === 10 ? 10 : 5;
  }

  function normalizeSoloTimeLimit(value) {
    return Number(value) === 0 ? 0 : normalizeTimeLimit(value);
  }

  function normalizeProfilePayload(profile = {}) {
    const targetScore = Math.min(500, Math.max(100, Number(profile.battleTargetScore || 200)));
    return {
      nickname: cleanNickname(profile.nickname),
      selectedSkin: String(profile.selectedSkin || "basic"),
      selectedDifficulty: profile.selectedDifficulty === "power" ? "power" : "basic",
      selectedOnlineDifficulty: profile.selectedOnlineDifficulty === "power" ? "power" : "basic",
      battleTargetScore: [100, 200, 300, 500].includes(targetScore) ? targetScore : 200,
      soloTimeLimit: normalizeSoloTimeLimit(profile.soloTimeLimit),
      roomTimeLimit: normalizeTimeLimit(profile.roomTimeLimit),
      soundEnabled: profile.soundEnabled !== false,
    };
  }

  function cleanNickname(nickname) {
    const fallback = "나의 닉네임";
    const safeCleaned = String(nickname || fallback).trim().slice(0, 10) || fallback;
    const safeNormalized = safeCleaned
      .normalize("NFKC")
      .replace(/\s+/g, "")
      .replace(/[^\p{L}\p{N}]/gu, "")
      .toLowerCase();
    const safeBannedPatterns = [
      /시발|씨발|ㅅㅂ|병신|ㅂㅅ|개새|개색|좆|존나|지랄|염병/i,
      /꺼져|닥쳐|죽어|자살|살인|테러/i,
      /섹스|보지|자지|애미|느금|니미/i,
      /fuck|shit|sex|bitch|asshole|nigger|nigga/i,
      /admin|관리자|운영자|cnmmath/i,
    ];
    if (!safeNormalized || safeBannedPatterns.some((pattern) => pattern.test(safeNormalized))) {
      return fallback;
    }
    return safeCleaned;

    const cleaned = (nickname || "나의 닉네임").trim().slice(0, 10) || "나의 닉네임";
    const normalized = cleaned
      .replace(/\s+/g, "")
      .replace(/[^\p{L}\p{N}ㄱ-ㅎㅏ-ㅣ가-힣]/gu, "")
      .toLowerCase();
    const bannedPatterns = [
      /씨\s*발/i,
      /시\s*발/i,
      /ㅅ\s*ㅂ/i,
      /병\s*신/i,
      /ㅂ\s*ㅅ/i,
      /개\s*새/i,
      /새\s*끼/i,
      /존\s*나/i,
      /좆/i,
      /fuck/i,
      /shit/i,
      /sex/i,
    ];
    return bannedPatterns.some((pattern) => pattern.test(normalized)) ? "나의 닉네임" : cleaned;
  }

  function requireDatabase(client) {
    if (!client.enabled || !client.database || !client.user) {
      throw Object.assign(new Error("Firebase Database가 아직 준비되지 않았습니다."), { code: "database-not-ready" });
    }
  }

  const client = {
    enabled: false,
    user: null,
    app: null,
    auth: null,
    database: null,
    serverTimeOffset: 0,
    disconnectRoomCode: "",
    disconnectOperations: [],
    async init() {
      if (!hasFirebaseSdk || !hasConfig || !gameStore.auth?.currentUser) return { enabled: false, reason: "not-configured" };

      try {
        this.app = window.firebase.apps.length
          ? window.firebase.app()
          : window.firebase.initializeApp(globalConfig.config);
        this.auth = window.firebase.auth();
        this.database = globalConfig.config.databaseURL ? window.firebase.database() : null;
        if (this.database) {
          this.database.ref(".info/serverTimeOffset").on("value", (snapshot) => {
            this.serverTimeOffset = Number(snapshot.val() || 0);
          });
        }
        this.user = this.auth.currentUser;
        this.enabled = true;
        return {
          enabled: true,
          databaseReady: Boolean(this.database),
          reason: this.database ? "ready" : "database-url-missing",
          uid: this.user.uid,
        };
      } catch (error) {
        this.enabled = false;
        console.warn("Firebase 연결 실패:", error);
        return { enabled: false, reason: error.code || "firebase-error" };
      }
    },
    isEnabled() {
      return this.enabled;
    },
    getUid() {
      return this.user?.uid || null;
    },
    getDatabase() {
      return this.database;
    },
    getServerNow() {
      return Date.now() + Number(this.serverTimeOffset || 0);
    },
    async cancelRoomDisconnect(code = "") {
      const normalizedCode = String(code || "").trim().toUpperCase();
      if (normalizedCode && this.disconnectRoomCode && normalizedCode !== this.disconnectRoomCode) return;

      const operations = [...this.disconnectOperations];
      this.disconnectOperations = [];
      this.disconnectRoomCode = "";
      await Promise.all(operations.map((operation) => operation.cancel().catch(() => null)));
    },
    async armRoomDisconnect(code, room = null) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const uid = this.getUid();
      await this.cancelRoomDisconnect();

      const currentRoom = room || (await this.database.ref(`rooms/${normalizedCode}`).once("value")).val();
      if (!currentRoom?.players?.[uid]) return;

      const operations = [];
      const userRoomOperation = this.database.ref(`userRooms/${uid}/${normalizedCode}`).onDisconnect();
      await userRoomOperation.remove();
      operations.push(userRoomOperation);

      if (currentRoom.hostUid === uid) {
        const roomOperation = this.database.ref(`rooms/${normalizedCode}`).onDisconnect();
        await roomOperation.remove();
        operations.push(roomOperation);
      } else {
        const removal=this.database.ref("rooms/"+normalizedCode+"/players/"+uid).onDisconnect();
        await removal.remove();
        operations.push(removal);
      }

      this.disconnectRoomCode = normalizedCode;
      this.disconnectOperations = operations;
    },
    async ensureUserProfile(defaultProfile = {}) {
      requireDatabase(this);
      const uid = this.getUid();
      const ref = this.database.ref("users/" + uid);
      const existing = (await ref.once("value")).val();
      if (existing) return { ...existing, uid };
      const profile = { ...normalizeProfilePayload(defaultProfile), publicId: "cnm-" + crypto.randomUUID(), updatedAt: window.firebase.database.ServerValue.TIMESTAMP };
      try{await ref.update(profile);}catch(error){
        const winner=(await ref.once("value")).val();
        if(winner?.publicId)return {...winner,uid};
        throw error;
      }
      return { ...profile, uid };
    },
    async saveUserProfile(profile = {}) {
      requireDatabase(this);
      if (this.auth.currentUser?.uid !== gameStore.uid) throw new Error("session changed");
      const prefs = normalizeProfilePayload(profile);
      if(["star","robot","dino"].includes(prefs.selectedSkin) && !firebaseUserProfile?.claimedSkins?.[prefs.selectedSkin])delete prefs.selectedSkin;
      await this.database.ref("users/" + this.getUid()).update({ ...prefs, updatedAt: window.firebase.database.ServerValue.TIMESTAMP });
      return prefs;
    },
    async cleanupUserRooms() {
      requireDatabase(this);

      const uid = this.getUid();
      const snapshot = await this.database.ref(`userRooms/${uid}`).once("value");
      const userRooms = snapshot.val() || {};
      const updates = {};
      let removedCount = 0;

      for (const code of Object.keys(userRooms)) {
        const normalizedCode = String(code || "").trim().toUpperCase();
        let member;
        try {
          member = await this.database.ref("rooms/"+normalizedCode+"/players/"+uid).once("value");
        } catch { continue; }
        if (!member.exists()) {
          updates[`userRooms/${uid}/${normalizedCode}`] = null;
          removedCount += 1;
        }
      }

      if (removedCount > 0) {
        await this.database.ref().update(updates);
      }

      return { removedCount };
    },
    async leaveExistingRooms({ exceptCode = "" } = {}) {
      requireDatabase(this);

      await this.cleanupUserRooms();

      const uid = this.getUid();
      const normalizedExceptCode = String(exceptCode || "").trim().toUpperCase();
      const snapshot = await this.database.ref(`userRooms/${uid}`).once("value");
      const userRooms = snapshot.val() || {};
      let leftCount = 0;

      for (const code of Object.keys(userRooms)) {
        const normalizedCode = String(code || "").trim().toUpperCase();
        if (normalizedCode && normalizedCode !== normalizedExceptCode) {
          await this.leaveRoom(normalizedCode);
          leftCount += 1;
        }
      }

      return { leftCount };
    },
    async createRoom({
      mode,
      playerCount,
      nickname,
      matchmaking = false,
      difficulty = "basic",
      targetScore = 200,
      timeLimit = onlineTimeLimitMs,
      code: preferredCode = "",
      skipLeaveExistingRooms = false,
    }) {
      requireDatabase(this);

      const uid = this.getUid();
      const now = window.firebase.database.ServerValue.TIMESTAMP;

      if (!skipLeaveExistingRooms) {
        await this.leaveExistingRooms();
      }

      for (let attempt = 0; attempt < 14; attempt += 1) {
        const code = preferredCode || createRoomCode();
        await this.database.ref("roomTickets/"+uid).set({code,at:window.firebase.database.ServerValue.TIMESTAMP});
        const roomRef = this.database.ref(`rooms/${code}`);
        const roomPayload = {
          code,
          mode,
          playerCount,
          matchmaking: Boolean(matchmaking),
          difficulty: difficulty === "power" ? "power" : "basic",
          targetScore: Math.min(500, Math.max(100, Number(targetScore || 200))),
          timeLimit: normalizeTimeLimit(timeLimit),
          phase: "lobby",
          round: 0,
          hostUid: uid,
          autoStartPaused: false,
          createdAt: now,
          updatedAt: now,
          seats: {0:uid},
          players: {
            [uid]: {
              seat:"0",
              name: cleanNickname(nickname),
              score: 0,
              status: "준비 전",
              ready: false,
              isHost: true,
              online: true,
              activeRound: 0,
              waitingNextRound: false,
              joinedAt: now,
            },
          },
        };

        const result = await roomRef.transaction((currentRoom) => (
          currentRoom === null ? roomPayload : undefined
        ));

        if (result.committed) {
          await this.database.ref(`userRooms/${uid}/${code}`).set({ role: "host", joinedAt: now });
          const createdRoom = result.snapshot.val();
          await this.armRoomDisconnect(code, createdRoom);
          return { code, room: createdRoom };
        }

        if (preferredCode) break;
      }

      throw Object.assign(new Error("중복되지 않는 방 코드를 만들지 못했습니다."), { code: "room-code-collision" });
    },
    async createSpeedrunRoom({
      nickname,
      difficulty = "basic",
      speedrunType = "individual",
      timeLimit = 300000,
      problemTimeLimit = 60000,
      playerLimit = 10,
      questionCount = 5,
    }) {
      requireDatabase(this);

      const uid = this.getUid();
      const now = window.firebase.database.ServerValue.TIMESTAMP;
      await this.leaveExistingRooms();

      for (let attempt = 0; attempt < 14; attempt += 1) {
        const code = createRoomCode();
        await this.database.ref("roomTickets/"+uid).set({code,at:window.firebase.database.ServerValue.TIMESTAMP});
        const roomRef = this.database.ref(`rooms/${code}`);
        const roomPayload = {
          code,
          mode: "스피드런 대회방",
          speedrun: true,
          speedrunType: normalizeSpeedrunType(speedrunType),
          playerCount: Math.min(10, Math.max(2, Number(playerLimit || 10))),
          matchmaking: false,
          difficulty: difficulty === "power" ? "power" : "basic",
          targetScore: 200,
          questionCount: normalizeSpeedrunQuestionCount(questionCount),
          targetSolves: normalizeSpeedrunQuestionCount(questionCount),
          timeLimit: normalizeSpeedrunTimeLimit(timeLimit),
          problemTimeLimit: normalizeTimeLimit(problemTimeLimit),
          phase: "lobby",
          round: 0,
          hostUid: uid,
          autoStartPaused: false,
          createdAt: now,
          updatedAt: now,
          seats: {0:uid},
          players: {
            [uid]: {
              seat:"0",
              name: cleanNickname(nickname),
              score: 0,
              solvedCount: 0,
              passedCount: 0,
              currentIndex: 0,
              finishTime: 0,
              finished: false,
              passedRound: -1,
              status: "준비 전",
              ready: false,
              isHost: true,
              online: true,
              activeRound: 0,
              waitingNextRound: false,
              joinedAt: now,
            },
          },
        };

        const result = await roomRef.transaction((currentRoom) => (
          currentRoom === null ? roomPayload : undefined
        ));

        if (result.committed) {
          await this.database.ref(`userRooms/${uid}/${code}`).set({ role: "host", joinedAt: now });
          const createdRoom = result.snapshot.val();
          await this.armRoomDisconnect(code, createdRoom);
          return { code, room: createdRoom };
        }
      }

      throw Object.assign(new Error("스피드런 대회방 코드를 만들지 못했습니다."), { code: "room-code-collision" });
    },
    async findOrCreateMatch({ playerCount, nickname, difficulty = "basic", targetScore = 200 }) {
      requireDatabase(this);

      const size = Number(playerCount || 2);
      const mode = `${size}인 자동매칭`;
      const roomDifficulty = difficulty === "power" ? "power" : "basic";
      const scoreGoal = Math.min(500, Math.max(100, Number(targetScore || 200)));
      const uid = this.getUid();

      await this.leaveExistingRooms();

      const pointer = this.database.ref("matchPointers/" + size + "/" + scoreGoal + "/" + roomDifficulty);
      for (let attempt=0; attempt<3; attempt++) {
        const active = (await pointer.once("value")).val();
        if (active) {
          try { return await this.joinRoom(active,{nickname,skipLeaveExistingRooms:true}); }
          catch(error) {
            if (!["room-full","room-not-found","match-started"].includes(error.code)) throw error;
            // Replace this exact stale or full pointer atomically after creating its successor.
          }
        }
        const fresh = await this.createRoom({mode,playerCount:size,nickname,matchmaking:true,difficulty:roomDifficulty,targetScore:scoreGoal,skipLeaveExistingRooms:true});
        const winner = await pointer.transaction(code => !code || code === active ? fresh.code : undefined);
        if (winner.committed) return fresh;
        await this.leaveRoom(fresh.code);
        if (winner.snapshot.val()) return this.joinRoom(winner.snapshot.val(),{nickname,skipLeaveExistingRooms:true});
      }
      throw Object.assign(new Error("자동매칭 대기방을 만들지 못했습니다."), { code: "matchmaking-failed" });
    },
    async joinQueuedMatchRoom(code, { nickname }) {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        try {
          return await this.joinRoom(code, { nickname, skipLeaveExistingRooms: true });
        } catch (error) {
          if (error.code !== "room-not-found" || attempt === 7) throw error;
          await new Promise((resolve) => setTimeout(resolve, 180));
        }
      }

      throw Object.assign(new Error("자동매칭 방을 찾을 수 없습니다."), { code: "room-not-found" });
    },
    async joinRoom(code, { nickname, skipLeaveExistingRooms = false, retry = 0 } = {}) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const roomRef = this.database.ref(`rooms/${normalizedCode}`);
      await this.database.ref("roomAdmissions/" + this.getUid()).set({code:normalizedCode,at:window.firebase.database.ServerValue.TIMESTAMP});
      const snapshot = await roomRef.once("value");

      if (!snapshot.exists()) {
        throw Object.assign(new Error("방을 찾을 수 없습니다."), { code: "room-not-found" });
      }

      const room = snapshot.val();
      const uid = this.getUid();
      if (room.speedrun === true && room.phase !== "lobby" && !room.players?.[uid]) {
        throw Object.assign(new Error("이미 시작된 스피드런 대회방입니다."), { code: "speedrun-started" });
      }
      if (!skipLeaveExistingRooms) {
        await this.leaveExistingRooms({ exceptCode: normalizedCode });
      }
      if(room.matchmaking && room.phase !== "lobby" && !room.players?.[uid])throw Object.assign(new Error("Match in progress"),{code:"match-started"});
      const players = room.players || {};
      const alreadyJoined = Boolean(players[uid]);
      const playerCount = Object.keys(players).length;

      if (!alreadyJoined && playerCount >= Number(room.playerCount || 4)) {
        throw Object.assign(new Error("방이 가득 찼습니다."), { code: "room-full" });
      }

      const now = window.firebase.database.ServerValue.TIMESTAMP;
      const isWaitingForNextRound = room.speedrun === true ? false : (room.phase === "playing" || room.phase === "result");
      const seat = players[uid]?.seat ?? Array.from({length:room.playerCount},(_,i)=>String(i)).find(i=>!room.players?.[room.seats?.[i]]);
      if(seat===undefined)throw Object.assign(new Error("Room full"),{code:"room-full"});
      const player = {
        seat,
        name: cleanNickname(nickname),
        score: players[uid]?.score || 0,
        solvedCount: players[uid]?.solvedCount || 0,
        passedCount: players[uid]?.passedCount || 0,
        currentIndex: players[uid]?.currentIndex || 0,
        finishTime: players[uid]?.finishTime || 0,
        finished: players[uid]?.finished || false,
        passedRound: Number(players[uid]?.passedRound ?? -1),
        lastSolvedAt: Number(players[uid]?.lastSolvedAt || 0),
        status: isWaitingForNextRound ? "다음 라운드 대기" : "준비 전",
        ready: false,
        isHost: room.hostUid === uid,
        online: true,
        activeRound: isWaitingForNextRound ? Number(room.round || 0) + 1 : Number(room.round || 0),
        waitingNextRound: isWaitingForNextRound,
        joinedAt: players[uid]?.joinedAt || now,
      };
      try { await roomRef.update({["seats/"+seat]:uid,["players/"+uid]:player}); }
      catch(error) {if(retry<2 && error.code==="PERMISSION_DENIED")return this.joinRoom(code,{nickname,skipLeaveExistingRooms:true,retry:retry+1});throw error;}
      await roomRef.update({ updatedAt: now });
      await this.database.ref(`userRooms/${uid}/${normalizedCode}`).set({
        role: room.hostUid === uid ? "host" : "player",
        joinedAt: now,
      });

      const updatedSnapshot = await roomRef.once("value");
      const updatedRoom = updatedSnapshot.val();
      try {await this.armRoomDisconnect(normalizedCode, updatedRoom);}catch(error){throw new Error("Room disconnect registration: "+error.code);}
      return { code: normalizedCode, room: updatedRoom };
    },
    watchRoom(code, callback) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const roomRef = this.database.ref(`rooms/${normalizedCode}`);
      const handler = (snapshot) => callback(snapshot.val());
      roomRef.on("value", handler);
      return () => roomRef.off("value", handler);
    },
    async setReady(code, ready = true) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const uid = this.getUid();
      const now = window.firebase.database.ServerValue.TIMESTAMP;
      await this.database.ref(`rooms/${normalizedCode}/players/${uid}`).update({
        status: ready ? "준비 완료" : "준비 전",
        ready: Boolean(ready),
        readyAt: ready ? now : null,
      });
      await this.database.ref(`rooms/${normalizedCode}`).update({ updatedAt: now });
    },
    async startRound(code, problem) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const uid = this.getUid();
      const roomRef = this.database.ref(`rooms/${normalizedCode}`);
      const snapshot = await roomRef.once("value");

      if (!snapshot.exists()) {
        throw Object.assign(new Error("방을 찾을 수 없습니다."), { code: "room-not-found" });
      }

      const room = snapshot.val();
      const players = room.players || {};
      const currentPlayer = players[uid] || {};
      const isHost = room.hostUid === uid;

      if (!isHost) {
        throw Object.assign(new Error("방장만 시작할 수 있습니다."), { code: "not-host" });
      }

      const playerEntries = Object.entries(players);
      const isAutoMatch = room.matchmaking === true || String(room.mode || "").includes("자동매칭");
      const isFullAutoMatch = isAutoMatch && playerEntries.length === Number(room.playerCount || playerEntries.length);
      const allReady = isFullAutoMatch || (playerEntries.length >= 2 && playerEntries.every(([, player]) => (
        player.ready === true || player.status === "준비 완료"
      )));

      if (!allReady) {
        throw Object.assign(new Error("아직 준비하지 않은 참가자가 있습니다."), { code: "not-all-ready" });
      }

      const now = window.firebase.database.ServerValue.TIMESTAMP;
      const playerUpdates = {};
      const nextRound = Number(room.round || 0) + 1;
      playerEntries.forEach(([playerUid]) => {
        playerUpdates[`players/${playerUid}/status`] = "풀이중";
        playerUpdates[`players/${playerUid}/ready`] = false;
        playerUpdates[`players/${playerUid}/readyAt`] = null;
        playerUpdates[`players/${playerUid}/activeRound`] = nextRound;
        playerUpdates[`players/${playerUid}/waitingNextRound`] = false;
      });

      await roomRef.update({
        ...playerUpdates,
        currentProblem: problem || null,
        submissions: null,
        roundResults: null,
        resultRound: null,
        resultAt: null,
        phase: "playing",
        round: nextRound,
        roundStartedAt: now,
        updatedAt: now,
      });
    },
    async startSpeedrun(code, {
      problemSet,
      speedrunType = "individual",
      timeLimit = 300000,
      questionCount = 5,
    }) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const uid = this.getUid();
      const roomRef = this.database.ref(`rooms/${normalizedCode}`);
      const snapshot = await roomRef.once("value");

      if (!snapshot.exists()) {
        throw Object.assign(new Error("방을 찾을 수 없습니다."), { code: "room-not-found" });
      }

      const room = snapshot.val();
      const players = room.players || {};
      const currentPlayer = players[uid] || {};
      const isHost = room.hostUid === uid;
      const playerEntries = Object.entries(players);
      const allReady = playerEntries.length >= 2 && playerEntries.every(([, player]) => (
        player.ready === true || player.status === "준비 완료"
      ));

      if (!isHost) {
        throw Object.assign(new Error("방장만 시작할 수 있습니다."), { code: "not-host" });
      }
      if (!allReady) {
        throw Object.assign(new Error("아직 준비하지 않은 참가자가 있습니다."), { code: "not-all-ready" });
      }

      const now = window.firebase.database.ServerValue.TIMESTAMP;
      const normalizedType = normalizeSpeedrunType(speedrunType || room.speedrunType);
      const normalizedQuestionCount = normalizeSpeedrunQuestionCount(questionCount || room.questionCount);
      const normalizedProblemSet = Array.isArray(problemSet) ? problemSet : [];
      const updates = {
        phase: "playing",
        round: Number(room.round || 0) + 1,
        startedAt: now,
        speedrunType: normalizedType,
        timeLimit: normalizeSpeedrunTimeLimit(timeLimit),
        questionCount: normalizedQuestionCount,
        targetSolves: normalizedQuestionCount,
        problemSet: normalizedProblemSet,
        progress: null,
        currentIndex: normalizedType === "competitive" ? 0 : null,
        currentProblem: normalizedType === "competitive" ? normalizedProblemSet[0] || null : null,
        currentProblemStartedAt: normalizedType === "competitive" ? now : null,
        roundState: normalizedType === "competitive" ? "active" : null,
        competitiveClaim: null,
        roundWinner: null,
        roundResolvedAt: null,
        finalResults: null,
        updatedAt: now,
      };

      playerEntries.forEach(([playerUid]) => {
        updates[`players/${playerUid}/status`] = "도전 중";
        updates[`players/${playerUid}/ready`] = false;
        updates[`players/${playerUid}/readyAt`] = null;
        updates[`players/${playerUid}/solvedCount`] = 0;
        updates[`players/${playerUid}/passedCount`] = 0;
        updates[`players/${playerUid}/currentIndex`] = 0;
        updates[`players/${playerUid}/finishTime`] = 0;
        updates[`players/${playerUid}/finished`] = false;
        updates[`players/${playerUid}/passedRound`] = -1;
        updates[`players/${playerUid}/lastSolvedAt`] = 0;
        updates[`players/${playerUid}/problemStartedAt`] = now;
        updates[`players/${playerUid}/activeRound`] = Number(room.round || 0) + 1;
        updates[`players/${playerUid}/waitingNextRound`] = false;
      });

      await roomRef.update(updates);
    },
    async submitAnswer(code, { expression, time }) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const uid = this.getUid();
      const now = window.firebase.database.ServerValue.TIMESTAMP;
      const roomRef = this.database.ref(`rooms/${normalizedCode}`);
      const roomSnapshot = await roomRef.once("value");
      const timeLimit = normalizeTimeLimit(roomSnapshot.val()?.timeLimit);
      await roomRef.update({
        [`players/${uid}/status`]: "완료",
        [`submissions/${uid}/expression`]: expression,
        [`submissions/${uid}/time`]: Math.max(0, Math.round(Number(time || 0))),
        [`submissions/${uid}/submittedAt`]: now,
        updatedAt: now,
      });
    },
    async submitTimeout(code) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const uid = this.getUid();
      const now = window.firebase.database.ServerValue.TIMESTAMP;
      const roomRef = this.database.ref(`rooms/${normalizedCode}`);
      const roomSnapshot = await roomRef.once("value");
      const timeLimit = normalizeTimeLimit(roomSnapshot.val()?.timeLimit);
      await roomRef.update({
        [`players/${uid}/status`]: "시간초과",
        [`submissions/${uid}/expression`]: "",
        [`submissions/${uid}/time`]: timeLimit,
        [`submissions/${uid}/timedOut`]: true,
        [`submissions/${uid}/submittedAt`]: now,
        updatedAt: now,
      });
    },
    async submitSpeedrunSolve(code, { problemIndex, expression, elapsed }) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const uid = this.getUid();
      const now = window.firebase.database.ServerValue.TIMESTAMP;
      const roomRef = this.database.ref(`rooms/${normalizedCode}`);
      const snapshot = await roomRef.once("value");
      const room = snapshot.val();
      if (!room || room.phase !== "playing" || room.speedrun !== true) return;

      const player = room.players?.[uid] || {};
      if (player.finished) return;

      const normalizedIndex = Math.max(0, Number(problemIndex || player.currentIndex || 0));
      if (normalizedIndex !== Number(player.currentIndex || 0)) return;

      const targetSolves = normalizeSpeedrunQuestionCount(room.questionCount || room.targetSolves);
      const solvedCount = Number(player.solvedCount || 0) + 1;
      const finishTime = solvedCount >= targetSolves ? Math.max(0, Math.round(Number(elapsed || 0))) : 0;
      const updates = {
        [`players/${uid}/solvedCount`]: solvedCount,
        [`players/${uid}/currentIndex`]: normalizedIndex + 1,
        [`players/${uid}/problemStartedAt`]: finishTime ? player.problemStartedAt || now : now,
        [`players/${uid}/lastSolvedAt`]: Math.max(0, Math.round(Number(elapsed || 0))),
        [`players/${uid}/status`]: finishTime ? "완주" : "도전 중",
        [`players/${uid}/finished`]: Boolean(finishTime),
        [`players/${uid}/finishTime`]: finishTime,
        [`progress/${uid}/${normalizedIndex}/type`]: "solve",
        [`progress/${uid}/${normalizedIndex}/expression`]: String(expression || ""),
        [`progress/${uid}/${normalizedIndex}/elapsed`]: Math.max(0, Math.round(Number(elapsed || 0))),
        [`progress/${uid}/${normalizedIndex}/updatedAt`]: now,
        updatedAt: now,
      };

      await roomRef.update(updates);
    },
    async submitSpeedrunPass(code, { problemIndex, elapsed }) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const uid = this.getUid();
      const now = window.firebase.database.ServerValue.TIMESTAMP;
      const roomRef = this.database.ref(`rooms/${normalizedCode}`);
      const snapshot = await roomRef.once("value");
      const room = snapshot.val();
      if (!room || room.phase !== "playing" || room.speedrun !== true) return;

      const player = room.players?.[uid] || {};
      if (player.finished) return;

      const normalizedIndex = Math.max(0, Number(problemIndex || player.currentIndex || 0));
      if (normalizedIndex !== Number(player.currentIndex || 0)) return;

      const updates = {
        [`players/${uid}/passedCount`]: Number(player.passedCount || 0) + 1,
        [`players/${uid}/currentIndex`]: normalizedIndex + 1,
        [`players/${uid}/problemStartedAt`]: now,
        [`players/${uid}/status`]: "도전 중",
        [`progress/${uid}/${normalizedIndex}/type`]: "pass",
        [`progress/${uid}/${normalizedIndex}/elapsed`]: Math.max(0, Math.round(Number(elapsed || 0))),
        [`progress/${uid}/${normalizedIndex}/updatedAt`]: now,
        updatedAt: now,
      };

      await roomRef.update(updates);
    },
    async submitCompetitiveSolve(code, { roundIndex, expression, elapsed }) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const uid = this.getUid();
      const roomRef = this.database.ref(`rooms/${normalizedCode}`);
      const claimRef = roomRef.child("competitiveClaim");
      const roomSnapshot = await roomRef.once("value");
      const room = roomSnapshot.val();
      const normalizedRound = Math.max(0, Number(roundIndex || 0));

      if (!room
        || room.phase !== "playing"
        || normalizeSpeedrunType(room.speedrunType) !== "competitive"
        || room.roundState !== "active"
        || Number(room.currentIndex || 0) !== normalizedRound
        || !room.players?.[uid]) {
        return { wonClaim: false, claim: room?.competitiveClaim || null };
      }

      const claim = {
        uid,
        name: cleanNickname(room.players[uid].name),
        roundIndex: normalizedRound,
        expression: String(expression || "").slice(0, 200),
        elapsed: Math.max(0, Math.round(Number(elapsed || 0))),
        submittedAt: this.getServerNow(),
      };
      const result = await claimRef.transaction((current) => (current === null ? claim : undefined));

      return {
        wonClaim: result.committed,
        claim: result.snapshot.val(),
      };
    },
    async submitCompetitivePass(code, { roundIndex }) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const uid = this.getUid();
      const roomRef = this.database.ref(`rooms/${normalizedCode}`);
      const snapshot = await roomRef.once("value");
      const room = snapshot.val();
      const normalizedRound = Math.max(0, Number(roundIndex || 0));

      if (!room
        || room.phase !== "playing"
        || normalizeSpeedrunType(room.speedrunType) !== "competitive"
        || room.roundState !== "active"
        || Number(room.currentIndex || 0) !== normalizedRound
        || !room.players?.[uid]
        || Number(room.players[uid].passedRound ?? -1) === normalizedRound) {
        return;
      }

      await roomRef.update({
        [`players/${uid}/passedRound`]: normalizedRound,
        [`players/${uid}/passedCount`]: Number(room.players[uid].passedCount || 0) + 1,
        [`players/${uid}/status`]: "패스",
        updatedAt: window.firebase.database.ServerValue.TIMESTAMP,
      });
    },
    async resolveCompetitiveClaim(code, roundIndex) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const uid = this.getUid();
      const roomRef = this.database.ref(`rooms/${normalizedCode}`);
      const normalizedRound = Math.max(0, Number(roundIndex || 0));

      const result = await roomRef.transaction((room) => {
        if (!room
          || room.hostUid !== uid
          || room.phase !== "playing"
          || normalizeSpeedrunType(room.speedrunType) !== "competitive"
          || room.roundState !== "active"
          || Number(room.currentIndex || 0) !== normalizedRound) {
          return room;
        }

        const claim = room.competitiveClaim;
        const winner = claim?.uid ? room.players?.[claim.uid] : null;
        if (!winner || Number(claim.roundIndex || 0) !== normalizedRound) return room;

        const resolvedAt = Date.now();
        const nextPlayers = { ...(room.players || {}) };
        nextPlayers[claim.uid] = {
          ...winner,
          solvedCount: Number(winner.solvedCount || 0) + 1,
          status: "최초 정답",
          lastSolvedAt: resolvedAt,
        };

        return {
          ...room,
          players: nextPlayers,
          roundState: "resolved",
          roundWinner: {
            uid: claim.uid,
            name: claim.name || winner.name || "플레이어",
            expression: claim.expression || "",
            elapsed: Number(claim.elapsed || 0),
          },
          roundResolvedAt: resolvedAt,
          updatedAt: resolvedAt,
        };
      });
    },
    async advanceCompetitiveRound(code, { roundIndex, reason = "resolved" } = {}) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const uid = this.getUid();
      const roomRef = this.database.ref(`rooms/${normalizedCode}`);
      const normalizedRound = Math.max(0, Number(roundIndex || 0));

      const result = await roomRef.transaction((room) => {
        if (!room
          || room.hostUid !== uid
          || room.phase !== "playing"
          || normalizeSpeedrunType(room.speedrunType) !== "competitive"
          || Number(room.currentIndex || 0) !== normalizedRound) {
          return room;
        }

        const canAdvance = room.roundState === "resolved"
          || (room.roundState === "active" && (reason === "all-passed" || reason === "timeout"));
        if (!canAdvance) return room;

        const targetScore = normalizeSpeedrunQuestionCount(room.questionCount || room.targetSolves);
        const maxRounds = targetScore * 2;
        const nextIndex = normalizedRound + 1;
        const nextPlayers = {};
        Object.entries(room.players || {}).forEach(([playerUid, player]) => {
          nextPlayers[playerUid] = {
            ...player,
            status: "도전 중",
            passedRound: -1,
          };
        });

        const hasWinner = Object.values(nextPlayers)
          .some((player) => Number(player.solvedCount || 0) >= targetScore);
        const reachedRoundLimit = nextIndex >= maxRounds;

        if (hasWinner || reachedRoundLimit) {
          Object.keys(nextPlayers).forEach((playerUid) => {
            nextPlayers[playerUid] = {
              ...nextPlayers[playerUid],
              status: "완료",
            };
          });
          const finalResults = Object.entries(nextPlayers)
            .map(([playerUid, player]) => ({
              id: playerUid,
              name: String(player.name || "이름 없음"),
              solvedCount: Number(player.solvedCount || 0),
              passedCount: Number(player.passedCount || 0),
              lastSolvedAt: Number(player.lastSolvedAt || 0),
            }))
            .sort((a, b) => {
              if (a.solvedCount !== b.solvedCount) return b.solvedCount - a.solvedCount;
              if (a.lastSolvedAt !== b.lastSolvedAt) return a.lastSolvedAt - b.lastSolvedAt;
              return a.name.localeCompare(b.name, "ko");
            })
            .map((player, index) => ({ ...player, rankLabel: String(index + 1) }));

          return {
            ...room,
            players: nextPlayers,
            phase: "final",
            currentIndex: nextIndex,
            roundState: "finished",
            competitiveClaim: null,
            roundWinner: null,
            finalResults,
            finalAt: Date.now(),
            updatedAt: Date.now(),
          };
        }

        const problemSet = Array.isArray(room.problemSet)
          ? room.problemSet
          : Object.keys(room.problemSet || {})
            .sort((a, b) => Number(a) - Number(b))
            .map((key) => room.problemSet[key]);
        const nextProblem = problemSet.length
          ? problemSet[nextIndex % problemSet.length]
          : null;

        return {
          ...room,
          players: nextPlayers,
          currentIndex: nextIndex,
          currentProblem: nextProblem,
          currentProblemStartedAt: Date.now(),
          roundState: "active",
          competitiveClaim: null,
          roundWinner: null,
          roundResolvedAt: null,
          updatedAt: Date.now(),
        };
      });

      const updatedRoom = result.snapshot.val();
      return {
        advanced: Boolean(
          result.committed
          && updatedRoom
          && (
            updatedRoom.phase === "final"
            || Number(updatedRoom.currentIndex || 0) > normalizedRound
          )
        ),
        room: updatedRoom,
      };
    },
    async submitSpeedrunTimeout(code, { elapsed }) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const uid = this.getUid();
      const now = window.firebase.database.ServerValue.TIMESTAMP;
      await this.database.ref(`rooms/${normalizedCode}`).update({
        [`players/${uid}/status`]: "시간 종료",
        [`players/${uid}/finishTime`]: Math.max(0, Math.round(Number(elapsed || 0))),
        [`players/${uid}/timeoutAt`]: now,
        updatedAt: now,
      });
    },
    async submitTimeouts(code, playerIds = []) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const ids = [...new Set(playerIds.map((id) => String(id || "")).filter(Boolean))];
      if (!ids.length) return { updatedCount: 0 };

      const now = window.firebase.database.ServerValue.TIMESTAMP;
      const roomRef = this.database.ref(`rooms/${normalizedCode}`);
      const roomSnapshot = await roomRef.once("value");
      const timeLimit = normalizeTimeLimit(roomSnapshot.val()?.timeLimit);
      const updates = { updatedAt: now };
      ids.forEach((playerUid) => {
        updates[`players/${playerUid}/status`] = "시간초과";
        updates[`submissions/${playerUid}/expression`] = "";
        updates[`submissions/${playerUid}/time`] = timeLimit;
        updates[`submissions/${playerUid}/timedOut`] = true;
        updates[`submissions/${playerUid}/submittedAt`] = now;
      });

      await roomRef.update(updates);
      return { updatedCount: ids.length };
    },
    async finishRound(code, { round, results }) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const uid = this.getUid();
      const roomRef = this.database.ref(`rooms/${normalizedCode}`);
      const normalizedRound = Number(round || 0);
      const resultList = Array.isArray(results) ? results : [];
      const now = Date.now();

      await roomRef.transaction((room) => {
        if (!room) return room;
        const players = room.players || {};
        const currentPlayer = players[uid] || {};
        const isHost = room.hostUid === uid;
        const roomRound = Number(room.round || 0);

        if (!isHost || roomRound !== normalizedRound) return room;
        if ((room.phase === "result" || room.phase === "final") && Number(room.resultRound || 0) === roomRound) return room;

        const nextPlayers = { ...players };
        resultList.forEach((result) => {
          if (!result?.id || !nextPlayers[result.id]) return;
          nextPlayers[result.id] = {
            ...nextPlayers[result.id],
            score: Number(nextPlayers[result.id].score || 0) + Number(result.points || 0),
            status: result.timedOut ? "시간초과" : "완료",
            ready: false,
          };
        });
        const targetScore = Math.min(500, Math.max(100, Number(room.targetScore || 200)));
        const finalResults = Object.entries(nextPlayers)
          .map(([playerUid, player]) => ({
            id: playerUid,
            name: String(player.name || "이름 없음"),
            score: Number(player.score || 0),
          }))
          .sort((a, b) => b.score - a.score)
          .map((player, index) => ({
            ...player,
            rankLabel: String(index + 1),
          }));
        const isFinal = finalResults.some((player) => player.score >= targetScore);

        return {
          ...room,
          players: nextPlayers,
          targetScore,
          phase: isFinal ? "final" : "result",
          resultRound: roomRound,
          roundResults: resultList.map((result) => ({
            id: String(result.id || ""),
            name: String(result.name || ""),
            expression: String(result.expression || ""),
            time: Math.max(0, Math.round(Number(result.time || 0))),
            timedOut: Boolean(result.timedOut),
            rankLabel: String(result.rankLabel || ""),
            points: Number(result.points || 0),
            timeLabel: String(result.timeLabel || ""),
          })),
          finalResults: isFinal ? finalResults : null,
          resultAt: now,
          updatedAt: now,
        };
      });
    },
    async finishSpeedrunRoom(code) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const uid = this.getUid();
      const roomRef = this.database.ref(`rooms/${normalizedCode}`);
      const now = Date.now();

      await roomRef.transaction((room) => {
        if (!room
          || room.speedrun !== true
          || normalizeSpeedrunType(room.speedrunType) !== "individual"
          || room.phase !== "playing") return room;
        const players = room.players || {};
        const currentPlayer = players[uid] || {};
        const isHost = room.hostUid === uid;
        if (!isHost) return room;

        const targetSolves = normalizeSpeedrunQuestionCount(room.questionCount || room.targetSolves);
        const finalResults = Object.entries(players)
          .map(([playerUid, player]) => {
            const solvedCount = Number(player.solvedCount || 0);
            return {
              id: playerUid,
              name: String(player.name || "이름 없음"),
              solvedCount,
              passedCount: Number(player.passedCount || 0),
              finishTime: Number(player.finishTime || 0),
              finished: solvedCount >= targetSolves,
            };
          })
          .sort((a, b) => {
            if (a.finished !== b.finished) return a.finished ? -1 : 1;
            if (a.finished && b.finished) return a.finishTime - b.finishTime;
            if (a.solvedCount !== b.solvedCount) return b.solvedCount - a.solvedCount;
            if (a.passedCount !== b.passedCount) return a.passedCount - b.passedCount;
            return a.name.localeCompare(b.name, "ko");
          })
          .map((player, index) => ({
            ...player,
            rankLabel: String(index + 1),
          }));

        return {
          ...room,
          phase: "final",
          finalResults,
          finalAt: now,
          updatedAt: now,
        };
      });
    },
    async startNextRound(code, problem) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const uid = this.getUid();
      const roomRef = this.database.ref(`rooms/${normalizedCode}`);
      const snapshot = await roomRef.once("value");

      if (!snapshot.exists()) {
        throw Object.assign(new Error("방을 찾을 수 없습니다."), { code: "room-not-found" });
      }

      const room = snapshot.val();
      const players = room.players || {};
      const currentPlayer = players[uid] || {};
      const isHost = room.hostUid === uid;

      if (!isHost) {
        throw Object.assign(new Error("방장만 다음 문제를 시작할 수 있습니다."), { code: "not-host" });
      }

      if (room.phase !== "result") {
        throw Object.assign(new Error("아직 다음 문제를 시작할 수 없습니다."), { code: "round-not-finished" });
      }

      const now = window.firebase.database.ServerValue.TIMESTAMP;
      const playerUpdates = {};
      const nextRound = Number(room.round || 0) + 1;
      Object.keys(players).forEach((playerUid) => {
        playerUpdates[`players/${playerUid}/status`] = "풀이중";
        playerUpdates[`players/${playerUid}/ready`] = false;
        playerUpdates[`players/${playerUid}/readyAt`] = null;
        playerUpdates[`players/${playerUid}/activeRound`] = nextRound;
        playerUpdates[`players/${playerUid}/waitingNextRound`] = false;
      });

      await roomRef.update({
        ...playerUpdates,
        currentProblem: problem || null,
        submissions: null,
        roundResults: null,
        resultRound: null,
        resultAt: null,
        phase: "playing",
        round: nextRound,
        roundStartedAt: now,
        updatedAt: now,
      });
    },
    async leaveRoom(code) {
      requireDatabase(this);

      const normalizedCode = String(code || "").trim().toUpperCase();
      const uid = this.getUid();
      await this.cancelRoomDisconnect(normalizedCode);
      const roomRef = this.database.ref(`rooms/${normalizedCode}`);
      const snapshot = await roomRef.once("value");

      if (!snapshot.exists()) {
        await this.database.ref(`userRooms/${uid}/${normalizedCode}`).remove();
        return { removedRoom: false };
      }

      const room = snapshot.val();
      await this.database.ref(`userRooms/${uid}/${normalizedCode}`).remove();

      const leavingPlayer = room.players?.[uid] || {};
      const isHost = room.hostUid === uid;
      const isAutoMatch = room.matchmaking === true || String(room.mode || "").includes("자동매칭");
      const remainingPlayers = { ...(room.players || {}) };
      delete remainingPlayers[uid];
      const remainingPlayerIds = Object.keys(remainingPlayers);
      const roomPhase = room.phase || "lobby";
      const roomPlayerCount = Math.min(10, Math.max(2, Number(room.playerCount || 2)));
      const roomTargetScore = Math.min(500, Math.max(100, Number(room.targetScore || 200)));
      const roomDifficulty = room.difficulty === "power" ? "power" : "basic";
      const queuePath = isAutoMatch ? `matchPointers/${roomPlayerCount}/${roomTargetScore}/${roomDifficulty}` : "";
      const queueMatchesRoom = queuePath && (await this.database.ref(queuePath).once("value")).val() === normalizedCode;
      if (roomPhase === "final" && isHost) {
        const updates = {
          [`rooms/${normalizedCode}`]: null,
        };
        if (queueMatchesRoom) {
          updates[queuePath] = null;
        }
        await this.database.ref().update(updates);
        return { removedRoom: true };
      }

      if (isAutoMatch) {
        const shouldKeepSoloLobby = roomPhase === "lobby"
          && roomPlayerCount > 2
          && remainingPlayerIds.length === 1;
        const shouldDeleteAutoRoom = remainingPlayerIds.length <= 1 && !shouldKeepSoloLobby;
        if (shouldDeleteAutoRoom && isHost) {
          const updates = {
            [`rooms/${normalizedCode}`]: null,
          };
          if (queueMatchesRoom) {
            updates[queuePath] = null;
          }
          await this.database.ref().update(updates);
          return { removedRoom: true };
        }

        const nextHostUid = remainingPlayers[room.hostUid]
          ? room.hostUid
          : remainingPlayerIds
            .sort((a, b) => Number(remainingPlayers[a]?.joinedAt || 0) - Number(remainingPlayers[b]?.joinedAt || 0))[0];
        const updates = {
          [`rooms/${normalizedCode}/players/${uid}`]: null,
          [`rooms/${normalizedCode}/seats/${leavingPlayer.seat}`]: null,
          [`rooms/${normalizedCode}/updatedAt`]: window.firebase.database.ServerValue.TIMESTAMP,
        };
        if (isHost) {
          updates[`rooms/${normalizedCode}/hostUid`] = nextHostUid;
          updates[`rooms/${normalizedCode}/phase`] = roomPhase === "lobby" ? "lobby" : room.phase;
        }

        if (isHost) {
          remainingPlayerIds.forEach((playerUid) => {
            updates[`rooms/${normalizedCode}/players/${playerUid}/isHost`] = playerUid === nextHostUid;
          });
        }

        await this.database.ref().update(updates);
        return { removedRoom: false };
      }

      if (isHost) {
        if (roomPhase === "lobby" && remainingPlayerIds.length > 0) {
          const nextHostUid = remainingPlayerIds
            .sort((a, b) => Number(remainingPlayers[a]?.joinedAt || 0) - Number(remainingPlayers[b]?.joinedAt || 0))[0];
          const updates = {
            [`rooms/${normalizedCode}/players/${uid}`]: null,
          [`rooms/${normalizedCode}/seats/${leavingPlayer.seat}`]: null,
            [`rooms/${normalizedCode}/hostUid`]: nextHostUid,
            [`rooms/${normalizedCode}/updatedAt`]: window.firebase.database.ServerValue.TIMESTAMP,
          };
          remainingPlayerIds.forEach((playerUid) => {
            updates[`rooms/${normalizedCode}/players/${playerUid}/isHost`] = playerUid === nextHostUid;
          });
          await this.database.ref().update(updates);
          return { removedRoom: false };
        }

        await roomRef.remove();
        return { removedRoom: true };
      }

      await roomRef.update({["players/"+uid]:null,["seats/"+leavingPlayer.seat]:null});
      return { removedRoom: false };
    },
  };

  window.diceFirebase = client;
})();
