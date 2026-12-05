// A spec must never outlive itself: a leaked server keeps the inherited
// stderr open, so a piped run never finishes.
const test = require("node:test");
const assert = require("node:assert");
const { spawn } = require("node:child_process");

const FIXTURE = JSON.stringify(require.resolve("./fixture"));

// Run a stand-in spec: start the fixture server, report its pid, then run
// `ending`. Resolves once the process has exited AND its pipes have closed.
function runSpec(ending, signal) {
  const code = `require(${FIXTURE}).startServer(0).then(({ srv }) => { console.log("pid=" + srv.pid); ${ending} });`;
  const child = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    let out = "";
    let server = 0;
    const t = setTimeout(() => {
      child.kill("SIGKILL");
      if (server) process.kill(server, "SIGKILL");
      reject(new Error("pipes still open after 15s: server leaked"));
    }, 15000);
    child.stdout.on("data", (c) => {
      out += c;
      const m = !server && out.match(/pid=(\d+)/);
      if (!m) return;
      server = Number(m[1]);
      if (signal) child.kill(signal);
    });
    child.stderr.resume();
    child.on("close", () => {
      clearTimeout(t);
      resolve(server);
    });
  });
}

async function assertGone(pid) {
  assert.ok(pid > 0, "stand-in spec never started a server");
  for (let i = 0; i < 50; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  process.kill(pid, "SIGKILL");
  assert.fail("server " + pid + " still running");
}

test("process.exit() in a spec takes the server with it", async () => {
  await assertGone(await runSpec("process.exit(0);"));
});

test("a thrown error in a spec takes the server with it", async () => {
  await assertGone(await runSpec('throw new Error("boom");'));
});

test("terminating a hung spec takes the server with it", async () => {
  await assertGone(await runSpec("setInterval(() => {}, 1000);", "SIGTERM"));
});
