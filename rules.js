/* Pure game and share rules, also exercised by node:test. */
(function (root) {
  "use strict";
  const productionSite = "https://cnmmath-dice.web.app/";
  const testSite = "https://operation-dice-test.web.app/";
  const site = ["operation-dice-test.web.app", "operation-dice-test.firebaseapp.com"].includes(globalThis.location?.hostname)
    ? testSite : productionSite;
  const limits = [0, 60000, 120000];
  const maxProblems = 10;
  const maxCode = 192;
  const integer = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
  function invalid() {
    throw new Error("Invalid or unsupported challenge");
  }

  function evaluate(tokens) {
    if (!Array.isArray(tokens) || !tokens.length || tokens.length > 64)
      invalid();
    let pos = 0;
    const precedence = { "+": 1, "-": 1, "*": 2, "/": 2, "^": 3 };
    function expression(level) {
      const token = tokens[pos++];
      let value;
      if (token?.type === "number" && integer(token.value, 1, 6)) {
        value = token.value;
        if (token.power) {
          if (!integer(token.power.value, 1, 6)) invalid();
          value **= token.power.value;
        }
      } else if (token?.type === "operator" && token.value === "(") {
        value = expression(1);
        if (tokens[pos]?.type !== "operator" || tokens[pos++].value !== ")")
          invalid();
      } else invalid();
      while (pos < tokens.length && tokens[pos].type === "operator") {
        const op = tokens[pos].value;
        if (!Object.hasOwn(precedence, op) || precedence[op] < level) break;
        pos++;
        const right = expression(precedence[op] + (op === "^" ? 0 : 1));
        if (op === "+") value += right;
        if (op === "-") value -= right;
        if (op === "*") value *= right;
        if (op === "/") value /= right;
        if (op === "^") value **= right;
        if (!Number.isFinite(value)) invalid();
      }
      return value;
    }
    const value = expression(1);
    if (pos !== tokens.length) invalid();
    return value;
  }

  function speedrunBytes(c) {
    if (
      !["basic", "power"].includes(c.difficulty) ||
      ![60000, 120000].includes(c.limit) ||
      ![5, 10].includes(c.goal) ||
      !integer(c.totalLimit / 300000, 1, 6) ||
      !integer(c.solved, 0, c.goal) ||
      !integer(c.passed, 0, 40) ||
      !integer(c.elapsed, 0, c.totalLimit) ||
      !Array.isArray(c.problems) ||
      c.problems.length !== c.goal * 4 ||
      c.solved + c.passed > c.problems.length
    )
      invalid();
    const bytes = [
      2,
      1,
      1,
      3,
      Number(c.difficulty === "power"),
      limits.indexOf(c.limit),
      c.problems.length,
      c.totalLimit / 300000,
      c.goal,
      c.solved,
      c.passed,
      c.elapsed >>> 24,
      (c.elapsed >>> 16) & 255,
      (c.elapsed >>> 8) & 255,
      c.elapsed & 255,
    ];
    for (const p of c.problems) {
      validate({
        kind: "one",
        difficulty: c.difficulty,
        limit: c.limit,
        problems: [p],
      });
      let packed = 0;
      for (const face of [p.tens / 10, p.ones, ...p.dice])
        packed = packed * 6 + face - 1;
      bytes.push(packed >>> 16, (packed >>> 8) & 255, packed & 255);
    }
    return bytes;
  }
  function unpackSpeedrun(bytes) {
    const count = bytes[6],
      view = new DataView(bytes.buffer);
    if (![20, 40].includes(count) || bytes.length !== 17 + 3 * count) invalid();
    const problems = [];
    for (let i = 15; problems.length < count; i += 3) {
      let packed = (bytes[i] << 16) + (bytes[i + 1] << 8) + bytes[i + 2];
      const faces = Array(7);
      for (let j = 6; j >= 0; j--) {
        faces[j] = (packed % 6) + 1;
        packed = Math.floor(packed / 6);
      }
      if (packed) invalid();
      const [ten, ones, ...dice] = faces;
      problems.push({
        tens: ten * 10,
        ones,
        target: ten * 10 + ones,
        dice,
        ms: 0,
      });
    }
    const c = {
      kind: "speedrun",
      difficulty: bytes[4] ? "power" : "basic",
      limit: limits[bytes[5]],
      totalLimit: bytes[7] * 300000,
      goal: bytes[8],
      solved: bytes[9],
      passed: bytes[10],
      elapsed: view.getUint32(11),
      problems,
    };
    speedrunBytes(c);
    return c;
  }
  function validate(c) {
    if (
      !c ||
      !["one", "series", "daily"].includes(c.kind) ||
      !["basic", "power"].includes(c.difficulty) ||
      !limits.includes(c.limit) ||
      !Array.isArray(c.problems) ||
      !integer(c.problems.length, 1, c.kind === "series" ? maxProblems : 1)
    )
      invalid();
    for (const p of c.problems) {
      if (
        !integer(p.tens, 10, 60) ||
        p.tens % 10 ||
        !integer(p.ones, 1, 6) ||
        p.target !== p.tens + p.ones ||
        !Array.isArray(p.dice) ||
        p.dice.length !== 5 ||
        !p.dice.every((n) => integer(n, 1, 6)) ||
        !integer(p.ms, 0, c.limit || 86400000)
      )
        invalid();
    }
    return c;
  }
  function checksum(bytes) {
    let crc = 65535;
    for (const byte of bytes) {
      crc ^= byte << 8;
      for (let bit = 0; bit < 8; bit++)
        crc = (crc & 32768 ? (crc << 1) ^ 4129 : crc << 1) & 65535;
    }
    return crc;
  }
  function encode(c) {
    if (c?.kind === "speedrun") return pack(speedrunBytes(c));
    validate(c);
    // Format, rule and generator versions. No free-text or identity fields.
    const bytes = [
      2,
      1,
      1,
      ["one", "series", "daily"].indexOf(c.kind),
      Number(c.difficulty === "power"),
      limits.indexOf(c.limit),
      c.problems.length,
    ];
    for (const p of c.problems)
      bytes.push(
        p.tens / 10,
        p.ones,
        ...p.dice,
        p.ms >>> 24,
        (p.ms >>> 16) & 255,
        (p.ms >>> 8) & 255,
        p.ms & 255,
      );
    return pack(bytes);
  }
  function pack(bytes) {
    const crc = checksum(bytes);
    return (
      "CNM2-" +
      btoa(String.fromCharCode(...bytes, crc >> 8, crc & 255))
        .replace(/=/g, "")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
    );
  }
  function decode(raw) {
    if (typeof raw !== "string" || raw.length > maxCode + testSite.length + 20)
      invalid();
    let code = raw.trim();
    for (const origin of [productionSite, testSite]) {
      if (code.startsWith(origin + "?challenge=")) code = code.slice(origin.length + 11);
    }
    if (code.length > maxCode || !/^CNM2-[A-Za-z0-9_-]+$/.test(code)) invalid();
    const bytes = Uint8Array.from(
      atob(code.slice(5).replace(/-/g, "+").replace(/_/g, "/")),
      (ch) => ch.charCodeAt(0),
    );
    const [format, rules, engine, kind, difficulty, limit, count] = bytes;
    if (
      format !== 2 ||
      rules !== 1 ||
      engine !== 1 ||
      kind > 3 ||
      difficulty > 1 ||
      limit > 2 ||
      (kind !== 3 &&
        (!integer(count, 1, maxProblems) || bytes.length !== 9 + 11 * count))
    )
      invalid();
    const view = new DataView(bytes.buffer);
    if (view.getUint16(bytes.length - 2) !== checksum(bytes.subarray(0, -2)))
      invalid();
    if (kind === 3) {
      const c = unpackSpeedrun(bytes);
      if (encode(c) !== code) invalid();
      return c;
    }
    const problems = [];
    for (let i = 7; problems.length < count; i += 11) {
      const tens = bytes[i] * 10,
        ones = bytes[i + 1];
      problems.push({
        tens,
        ones,
        target: tens + ones,
        dice: [...bytes.slice(i + 2, i + 7)],
        ms: view.getUint32(i + 7),
      });
    }
    const result = validate({
      kind: ["one", "series", "daily"][kind],
      difficulty: difficulty ? "power" : "basic",
      limit: limits[limit],
      problems,
    });
    if (encode(result) !== code) invalid();
    return result;
  }
  function daily(date, makeProblem) {
    let seed = Number(
      new Date(date.getTime() + 9 * 3600000)
        .toISOString()
        .slice(0, 10)
        .replace(/-/g, ""),
    );
    const rand = (min, max) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return min + Math.floor((seed / 4294967296) * (max - min + 1));
    };
    return {
      kind: "daily",
      difficulty: "basic",
      limit: 0,
      problems: [{ ...makeProblem(rand), ms: 0 }],
    };
  }
  const api = { site, maxCode, maxProblems, evaluate, encode, decode, daily };
  root.CnmRules = api;
  if (typeof module !== "undefined") module.exports = api;
})(globalThis);
