const assert = require("assert");
const {
  MAX_BYTES,
  readProject,
  writeProject,
  isAllowedSavePath,
  isMainFrameSender,
} = require("../../src/main/nomosim-files");

// Minimal in-memory fs. `failRename` simulates a failed final step, `failWrite` a failed write.
function memFs({ failWrite = false, failRename = false } = {}) {
  const files = new Map();
  return {
    files,
    statSync: (p) => {
      if (!files.has(p)) throw new Error("ENOENT: " + p);
      return { size: Buffer.byteLength(files.get(p), "utf8") };
    },
    readFileSync: (p) => {
      if (!files.has(p)) throw new Error("ENOENT: " + p);
      return files.get(p);
    },
    writeFileSync: (p, text) => {
      if (failWrite) {
        files.set(p, text.slice(0, 3)); // partial data left behind
        throw new Error("ENOSPC");
      }
      files.set(p, text);
    },
    renameSync: (a, b) => {
      if (failRename) throw new Error("EPERM");
      files.set(b, files.get(a));
      files.delete(a);
    },
    rmSync: (p) => files.delete(p),
  };
}

describe("nomosim-files", () => {
  it("MAX_BYTES is 1 MB", () => assert.strictEqual(MAX_BYTES, 1048576));

  describe("readProject", () => {
    it("reads a .nomosim file", () => {
      const fs = memFs();
      fs.files.set("/a/p.nomosim", '{"x":1}');
      assert.deepStrictEqual(readProject("/a/p.nomosim", fs), { path: "/a/p.nomosim", text: '{"x":1}' });
    });
    it("accepts exactly MAX_BYTES and rejects MAX_BYTES + 1", () => {
      const fs = memFs();
      fs.files.set("/a/ok.nomosim", "a".repeat(MAX_BYTES));
      fs.files.set("/a/big.nomosim", "a".repeat(MAX_BYTES + 1));
      assert.ok(readProject("/a/ok.nomosim", fs).text);
      assert.ok(readProject("/a/big.nomosim", fs).error);
    });
    it("rejects a non-.nomosim extension without reading", () => {
      const fs = memFs();
      fs.files.set("/a/p.txt", "hi");
      assert.ok(readProject("/a/p.txt", fs).error);
    });
    it("returns an error when the file cannot be read", () => {
      assert.ok(readProject("/missing.nomosim", memFs()).error);
    });
  });

  describe("writeProject", () => {
    it("writes via a tmp file and renames", () => {
      const fs = memFs();
      assert.deepStrictEqual(writeProject("/a/p.nomosim", "{}", fs), { path: "/a/p.nomosim" });
      assert.strictEqual(fs.files.get("/a/p.nomosim"), "{}");
      assert.ok(!fs.files.has("/a/p.nomosim.tmp"));
    });
    it("appends .nomosim when missing", () => {
      const fs = memFs();
      assert.deepStrictEqual(writeProject("/a/p", "{}", fs), { path: "/a/p.nomosim" });
      assert.ok(fs.files.has("/a/p.nomosim"));
    });
    it("rejects more than MAX_BYTES and writes nothing", () => {
      const fs = memFs();
      assert.ok(writeProject("/a/p.nomosim", "a".repeat(MAX_BYTES + 1), fs).error);
      assert.strictEqual(fs.files.size, 0);
    });
    it("a failed write leaves no target and no tmp", () => {
      const fs = memFs({ failWrite: true });
      assert.ok(writeProject("/a/p.nomosim", "{}", fs).error);
      assert.strictEqual(fs.files.size, 0);
    });
    it("a failed rename leaves no tmp and keeps an existing target intact", () => {
      const fs = memFs({ failRename: true });
      fs.files.set("/a/p.nomosim", "OLD");
      assert.ok(writeProject("/a/p.nomosim", "{}", fs).error);
      assert.deepStrictEqual([...fs.files.keys()], ["/a/p.nomosim"]);
      assert.strictEqual(fs.files.get("/a/p.nomosim"), "OLD");
    });
  });

  describe("isAllowedSavePath", () => {
    it("is true only for paths in the set", () => {
      const set = new Set(["/a/p.nomosim"]);
      assert.strictEqual(isAllowedSavePath("/a/p.nomosim", set), true);
      assert.strictEqual(isAllowedSavePath("/etc/passwd", set), false);
      assert.strictEqual(isAllowedSavePath(null, set), false);
      assert.strictEqual(isAllowedSavePath(42, set), false);
    });
  });

  describe("isMainFrameSender", () => {
    const main = { id: "main" };
    const wc = { mainFrame: main };
    const win = { webContents: wc, isDestroyed: () => false };
    it("accepts the main frame of the window", () => {
      assert.strictEqual(isMainFrameSender({ sender: wc, senderFrame: main }, win), true);
    });
    it("rejects a subframe of the same WebContents", () => {
      assert.strictEqual(isMainFrameSender({ sender: wc, senderFrame: { id: "iframe" } }, win), false);
    });
    it("rejects other senders, a missing frame and a destroyed window", () => {
      assert.strictEqual(isMainFrameSender({ sender: {}, senderFrame: main }, win), false);
      assert.strictEqual(isMainFrameSender({ sender: wc }, win), false);
      assert.strictEqual(isMainFrameSender({ sender: wc, senderFrame: main }, { ...win, isDestroyed: () => true }), false);
      assert.strictEqual(isMainFrameSender({ sender: wc, senderFrame: main }, null), false);
    });
  });
});
