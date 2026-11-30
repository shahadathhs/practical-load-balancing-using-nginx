/**
 * The backend every load-balanced container runs — plain Node, zero
 * dependencies, shrunk to what a load-balancing lab needs: each response
 * says WHO served it and HOW MANY requests that server has handled so far.
 *
 * One file backs all three containers (api1–api3 in compose.yaml); each
 * takes its identity from env vars instead of three copied files:
 *
 *   NAME     who I am — "api1", "api2", "api3" (response body + startup log)
 *   PORT     listen port inside the container (default 3000)
 *   DELAY_MS artificial per-response delay, default 0 — the lab makes a
 *            backend slow on purpose with `make slow api=api1 ms=2000`
 *            (steps 04 and 06 depend on this)
 *
 * The response body is deliberately "name first": the lab's probe commands
 * pipe through `cut -d' ' -f1` to count which server handled what.
 *
 * If an X-Forwarded-For header arrives (step 08), it is echoed as a second
 * line — proof the load balancer forwarded the real client address.
 */
const http = require("http");

const name = process.env.NAME ?? "api";
const port = Number(process.env.PORT ?? 3000);
const delayMs = Number(process.env.DELAY_MS ?? 0);

let handled = 0;

http
  .createServer((req, res) => {
    if (req.url === "/health") {
      // liveness probe: never delayed, never counted
      res.end("ok\n");
      return;
    }

    handled += 1;
    const count = handled;

    const lines = [`${name} · handled ${count} request${count === 1 ? "" : "s"}`];
    const xff = req.headers["x-forwarded-for"];
    if (xff) {
      lines.push(`x-forwarded-for: ${xff}`);
    }

    setTimeout(() => {
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end(`${lines.join("\n")}\n`);
    }, delayMs);
  })
  .listen(port, () => {
    console.info(`${name} up on :${port} · delay ${delayMs}ms`);
  });
