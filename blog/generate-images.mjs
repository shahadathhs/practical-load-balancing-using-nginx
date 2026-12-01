#!/usr/bin/env node
/**
 * Blog images for "Practical Load Balancing with Nginx: A Lab You Can Watch Work"
 * Hand-drawn sketch style matching the author's Medium infographics (same
 * system as the AI-toolbox post: one shared grid, margin 80, footer rule +
 * handle at a fixed offset with guaranteed bottom spacing, text >= 26px).
 * Output: images/*.png: 5 article images (1400x933, 3:2) plus the Medium
 * cover/thumbnail images/thumbnail.png (1400x788, 16:9, Medium's
 * recommended cover size). Run from anywhere: node blog/generate-images.mjs
 */
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "images");
mkdirSync(OUT, { recursive: true });

const HAND_PATHS = [
  "/System/Library/Fonts/MarkerFelt.ttc",
  "/System/Library/Fonts/Supplemental/Bradley Hand Bold.ttf",
  "/System/Library/Fonts/Supplemental/Chalkduster.ttf",
];
let HAND = "Georgia";
for (const p of HAND_PATHS) {
  if (existsSync(p)) {
    GlobalFonts.registerFromPath(p, "KivabeHand");
    HAND = "KivabeHand";
    break;
  }
}
console.info("hand font:", HAND);

const PAPER = "#FBF8F1";
const INK = "#2B2822";
const MUTED = "#6E675B";
const BLUE = "#3B6EA5";
const GREEN = "#4E8A5A";
const ORANGE = "#D97E36";
const PURPLE = "#7C5CBF";
const RED = "#C4453C";

const W = 1400;
const H = 933;
const M = 80;

const save = (canvas, name) => {
  writeFileSync(join(OUT, name), canvas.toBuffer("image/png"));
  console.info("✓", name);
};

function roundRect(g, x, y, w, h, r, fill, stroke = INK, lw = 4) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
  if (fill) {
    g.fillStyle = fill;
    g.fill();
  }
  g.strokeStyle = stroke;
  g.lineWidth = lw;
  g.stroke();
}

function arrow(g, x1, y1, x2, y2, color = INK, lw = 4, dashed = false) {
  g.beginPath();
  if (dashed) g.setLineDash([12, 9]);
  g.moveTo(x1, y1);
  g.lineTo(x2, y2);
  g.strokeStyle = color;
  g.lineWidth = lw;
  g.stroke();
  g.setLineDash([]);
  const ang = Math.atan2(y2 - y1, x2 - x1);
  g.beginPath();
  g.moveTo(x2, y2);
  g.lineTo(x2 - 16 * Math.cos(ang - 0.45), y2 - 16 * Math.sin(ang - 0.45));
  g.lineTo(x2 - 16 * Math.cos(ang + 0.45), y2 - 16 * Math.sin(ang + 0.45));
  g.closePath();
  g.fillStyle = color;
  g.fill();
}

function hand(g, text, x, y, size, color = INK, align = "left", bold = false) {
  g.font = `${bold ? "bold " : ""}${size}px ${HAND}`;
  g.fillStyle = color;
  g.textAlign = align;
  g.textBaseline = "middle";
  g.fillText(text, x, y);
  return g.measureText(text).width;
}

function footer(g, ruleY) {
  g.strokeStyle = "#D9D2C4";
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(M, ruleY);
  g.lineTo(W - M, ruleY);
  g.stroke();
  hand(g, "@shahadathhs  ·  medium.com/@shahadathhs", M, ruleY + 36, 28, MUTED);
}

// ============ 1. the lab cover: one LB, three backends =====================
{
  const c = createCanvas(W, H);
  const g = c.getContext("2d");
  g.fillStyle = PAPER;
  g.fillRect(0, 0, W, H);

  hand(g, "PRACTICAL LOAD", M, 95, 76, INK, "left", true);
  hand(g, "BALANCING", M, 180, 76, BLUE, "left", true);
  hand(g, "eight configs you hot-swap while the load balancer runs", M, 248, 38, MUTED);

  // doodle: arc + dot, top right
  g.strokeStyle = ORANGE;
  g.lineWidth = 12;
  g.beginPath();
  g.arc(W - 144, 115, 48, Math.PI * 1.05, Math.PI * 2.1);
  g.stroke();
  g.beginPath();
  g.arc(W - 144, 225, 11, 0, Math.PI * 2);
  g.fillStyle = ORANGE;
  g.fill();

  // requests → nginx
  roundRect(g, 80, 400, 190, 90, 16, "#FFFFFF");
  hand(g, "requests", 175, 445, 30, INK, "center");
  hand(g, ":8080", 310, 412, 26, MUTED, "center");
  arrow(g, 274, 445, 346, 445);

  roundRect(g, 350, 340, 260, 210, 18, "#FFFFFF");
  roundRect(g, 350, 340, 260, 66, 18, BLUE);
  hand(g, "NGINX", 480, 373, 34, "#FFFFFF", "center", true);
  hand(g, "proxy_pass", 480, 440, 28, INK, "center");
  hand(g, "worker per core", 480, 487, 26, MUTED, "center");

  // fan out to the backends
  arrow(g, 614, 380, 894, 340);
  arrow(g, 614, 445, 894, 470);
  arrow(g, 614, 510, 894, 600);

  // the private network (dashed boundary, backends unreachable from outside)
  g.setLineDash([12, 9]);
  roundRect(g, 856, 268, 424, 392, 16, null, MUTED, 3);
  g.setLineDash([]);
  hand(g, "the private network", 1068, 686, 26, MUTED, "center");

  const backends = [
    { y: 300, name: "api1 · :3000" },
    { y: 430, name: "api2 · :3000" },
    { y: 560, name: "api3 · :3000" },
  ];
  for (const b of backends) {
    roundRect(g, 900, b.y, 300, 80, 16, "#FFFFFF");
    hand(g, b.name, 1050, b.y + 40, 30, GREEN, "center", true);
  }

  hand(g, "only the LB faces the world", 480, 630, 28, MUTED, "center");
  hand(
    g,
    "round robin · zone · weight · least_conn · hash · failover · rate limit",
    M,
    742,
    30,
    MUTED,
  );
  footer(g, 800);
  save(c, "nginx-lab.png");
}

// ============ 2. the round-robin surprise and the zone fix =================
{
  const c = createCanvas(W, H);
  const g = c.getContext("2d");
  g.fillStyle = PAPER;
  g.fillRect(0, 0, W, H);

  hand(g, "SIX CURLS,", M, 85, 76, INK, "left", true);
  hand(g, "ONE SURPRISE", M, 170, 76, ORANGE, "left", true);

  // the surprise: curls → per-worker counters → everything on api1
  roundRect(g, 80, 270, 240, 130, 16, "#FFFFFF");
  hand(g, "6 curls", 200, 312, 32, INK, "center", true);
  hand(g, "fresh connections", 200, 358, 26, MUTED, "center");

  arrow(g, 326, 335, 366, 335);

  roundRect(g, 380, 270, 420, 130, 16, "#FFFFFF");
  hand(g, "one worker per CPU core", 590, 312, 28, INK, "center");
  hand(g, "each keeps its own counter", 590, 358, 26, MUTED, "center");

  arrow(g, 806, 335, 846, 335);

  roundRect(g, 860, 270, 300, 130, 16, "#FFFFFF", RED, 5);
  hand(g, "api1", 1010, 312, 44, RED, "center", true);
  hand(g, "serves all six", 1010, 358, 26, MUTED, "center");
  hand(g, "the surprise", 1010, 444, 32, RED, "center", true);

  hand(g, "w1: next = api1", 590, 418, 26, MUTED, "center");
  hand(g, "w2: next = api1", 590, 452, 26, MUTED, "center");

  // the header that tells the truth (real output from the lab)
  hand(g, "the header tells the truth:", 80, 505, 28, MUTED);
  hand(g, "X-Upstream: 172.20.0.2:3000", 80, 545, 28, INK, "left", true);

  // the fix: one line, shared state (dashed side branch)
  arrow(g, 880, 415, 800, 500, PURPLE, 4, true);
  g.setLineDash([12, 9]);
  roundRect(g, 600, 505, 560, 105, 16, "#F6E9F2", PURPLE, 4);
  g.setLineDash([]);
  hand(g, "the fix: zone biryani 64k;", 880, 540, 30, INK, "center", true);
  hand(g, "one counter, shared by all workers", 880, 578, 26, PURPLE, "center");

  // the result strip
  roundRect(g, M, 640, W - 160, 115, 16, "#FFFFFF");
  hand(g, "with the zone:", 116, 678, 32, INK, "left", true);
  hand(g, "api1 → api2 → api3 → api1 → api2 → api3", 380, 678, 32, GREEN, "left", true);
  hand(g, "one process's state goes wrong the moment there are two", 116, 720, 28, MUTED);
  footer(g, 785);
  save(c, "round-robin-surprise.png");
}

// ============ 3. pick the algorithm by what's uneven =======================
{
  const c = createCanvas(W, H);
  const g = c.getContext("2d");
  g.fillStyle = PAPER;
  g.fillRect(0, 0, W, H);

  hand(g, "PICK THE ALGORITHM", M, 95, 76, INK, "left", true);
  hand(g, "BY WHAT'S UNEVEN", M, 180, 76, BLUE, "left", true);
  hand(g, "( machines, request cost, or sessions, then measure )", M, 248, 36, MUTED);

  const rows = [
    {
      color: GREEN,
      tab: "ROUND ROBIN",
      lines: [
        "the default: even machines, even requests",
        "add the zone, then measure: that's the whole fix",
      ],
    },
    {
      color: BLUE,
      tab: "WEIGHT",
      lines: [
        "machines uneven: weight=3 → 6/2/2 over ten",
        "new big box takes the load, small ones stay up",
      ],
    },
    {
      color: ORANGE,
      tab: "LEAST_CONN",
      lines: [
        "cost uneven: measured 6.1s → 2.1s, same load",
        "route by in-flight load: slow backends get less",
      ],
    },
    {
      color: PURPLE,
      tab: "HASH",
      lines: [
        "sessions stick: same cookie, same backend",
        "consistent hashing: only ~1/N of keys move",
      ],
    },
  ];
  let y = 272;
  for (const r of rows) {
    roundRect(g, M, y, W - 160, 122, 18, "#FFFFFF");
    roundRect(g, M, y, 340, 122, 18, r.color);
    hand(g, r.tab, M + 170, y + 61, 30, "#FFFFFF", "center", true);
    hand(g, r.lines[0], 460, y + 48, 34, INK, "left");
    hand(g, r.lines[1], 460, y + 90, 30, MUTED, "left");
    y += 136;
  }

  hand(g, "there is no best algorithm, only the uneven thing you're fixing", M, 830, 32, MUTED);
  footer(g, 860);
  save(c, "algorithm-zones.png");
}

// ============ 4. two ways a backend dies ====================================
{
  const c = createCanvas(W, H);
  const g = c.getContext("2d");
  g.fillStyle = PAPER;
  g.fillRect(0, 0, W, H);

  hand(g, "TWO WAYS", M, 85, 76, INK, "left", true);
  hand(g, "A BACKEND DIES", M, 170, 76, RED, "left", true);

  // dead: fails fast, gets benched, customers never notice
  roundRect(g, 80, 280, 550, 330, 18, "#FFFFFF");
  roundRect(g, 80, 280, 550, 66, 18, GREEN);
  hand(g, "DEAD: connection refused", 355, 313, 30, "#FFFFFF", "center", true);
  hand(g, "fails to connect, instantly", 116, 382, 28, INK);
  hand(g, "benched: 'temporarily disabled'", 116, 422, 28, INK);
  hand(g, "proxy_next_upstream moves it on", 116, 462, 28, INK);
  hand(g, "six curls → six 200s", 116, 520, 32, GREEN, "left", true);
  hand(g, "real traffic judges: no probes,", 116, 560, 26, MUTED);
  hand(g, "after fail_timeout (10s), back", 116, 590, 26, MUTED);

  // hung: timeout, GET retried, POST never (idempotency)
  roundRect(g, 750, 280, 570, 330, 18, "#FFFFFF");
  roundRect(g, 750, 280, 570, 66, 18, ORANGE);
  hand(g, "HUNG: accepts, never answers", 1035, 313, 30, "#FFFFFF", "center", true);
  hand(g, "connection fine, no reply", 786, 382, 28, INK);
  hand(g, "proxy_read_timeout 3s fires", 786, 422, 28, INK);
  hand(g, "GET → retried → 200 in 3.0s", 786, 470, 30, GREEN, "left", true);
  hand(g, "POST → 504, never auto-retried", 786, 515, 30, RED, "left", true);
  hand(g, "the order may already be written:", 786, 560, 26, MUTED);
  hand(g, "idempotency decides what may repeat", 786, 590, 26, MUTED);

  // the lab strip: real captured results
  roundRect(g, M, 650, W - 160, 110, 16, "#FFFFFF");
  hand(g, "dead:", 116, 688, 32, INK, "left", true);
  hand(g, "stop api2 → six 200s, benched 10s", 210, 688, 30, GREEN);
  hand(g, "hung:", 116, 728, 32, INK, "left", true);
  hand(g, "api1 30s delay → GET 200 in 3.0s · POST 504", 210, 728, 30, RED);
  footer(g, 790);
  save(c, "failure-modes.png");
}

// ============ 5. the mental model: one request, three questions =============
{
  const c = createCanvas(W, H);
  const g = c.getContext("2d");
  g.fillStyle = PAPER;
  g.fillRect(0, 0, W, H);

  hand(g, "ONE REQUEST,", M, 95, 76, INK, "left", true);
  hand(g, "THREE QUESTIONS", M, 180, 76, BLUE, "left", true);
  hand(g, "every nginx directive answers one of them", M, 248, 38, MUTED);

  const cards = [
    {
      x: 80,
      color: GREEN,
      q: "WHAT'S UNEVEN?",
      lines: ["round robin · weight", "least_conn · hash"],
      note: "pick by what's uneven",
    },
    {
      x: 515,
      color: ORANGE,
      q: "WHAT BROKE?",
      lines: ["retry GETs elsewhere", "bench the backend"],
      note: "POSTs never repeat",
    },
    {
      x: 950,
      color: PURPLE,
      q: "WHAT'S THE RATE?",
      lines: ["token bucket → 429", "honest, not 503"],
      note: "11 of 30 pass",
    },
  ];
  for (const card of cards) {
    roundRect(g, card.x, 300, 370, 260, 18, "#FFFFFF");
    roundRect(g, card.x, 300, 370, 70, 18, card.color);
    hand(g, card.q, card.x + 185, 335, 32, "#FFFFFF", "center", true);
    hand(g, card.lines[0], card.x + 185, 425, 28, INK, "center");
    hand(g, card.lines[1], card.x + 185, 470, 28, INK, "center");
    hand(g, card.note, card.x + 185, 604, 26, MUTED, "center");
  }
  arrow(g, 456, 430, 509, 430);
  arrow(g, 891, 430, 944, 430);

  // the shared-state closer
  roundRect(g, M, 660, W - 160, 110, 16, "#FFFFFF");
  hand(g, "and every answer needs", 116, 698, 32, INK, "left", true);
  hand(g, "shared state (zone)", 540, 698, 32, GREEN, "left", true);
  hand(g, "one state for every worker, or each decides alone", 116, 738, 28, MUTED);
  footer(g, 805);
  save(c, "mental-model.png");
}

// ============ 5. the medium cover/thumbnail (16:9) =========================
// Medium's recommended cover size: 1400x788. Same style, larger type,
// centered composition; it must survive being shown small in feeds.
{
  const TW = 1400;
  const TH = 788;
  const c = createCanvas(TW, TH);
  const g = c.getContext("2d");
  g.fillStyle = PAPER;
  g.fillRect(0, 0, TW, TH);

  hand(g, "PRACTICAL LOAD", M, 95, 80, INK, "left", true);
  hand(g, "BALANCING", M, 182, 80, BLUE, "left", true);
  hand(g, "a load balancer you can actually watch work", M, 248, 36, MUTED);

  // doodle: arc + dot, top right
  g.strokeStyle = ORANGE;
  g.lineWidth = 12;
  g.beginPath();
  g.arc(TW - 144, 105, 44, Math.PI * 1.05, Math.PI * 2.1);
  g.stroke();
  g.beginPath();
  g.arc(TW - 144, 200, 10, 0, Math.PI * 2);
  g.fillStyle = ORANGE;
  g.fill();

  // requests → nginx
  roundRect(g, 80, 385, 200, 80, 16, "#FFFFFF");
  hand(g, "requests", 180, 425, 28, INK, "center");
  hand(g, ":8080", 337, 392, 26, MUTED, "center");
  arrow(g, 284, 425, 394, 425);

  roundRect(g, 400, 350, 260, 150, 18, "#FFFFFF");
  roundRect(g, 400, 350, 260, 60, 18, BLUE);
  hand(g, "NGINX", 530, 380, 30, "#FFFFFF", "center", true);
  hand(g, "proxy_pass", 530, 438, 26, INK, "center");
  hand(g, "hot-swap live", 530, 476, 26, MUTED, "center");

  // fan out to the backends
  arrow(g, 664, 392, 874, 338);
  arrow(g, 664, 425, 874, 425);
  arrow(g, 664, 458, 874, 512);

  // the private network (dashed boundary)
  g.setLineDash([12, 9]);
  roundRect(g, 840, 280, 360, 300, 16, null, MUTED, 3);
  g.setLineDash([]);
  hand(g, "the private network", 1020, 605, 26, MUTED, "center");

  const backends = [
    { y: 303, name: "api1 · :3000" },
    { y: 390, name: "api2 · :3000" },
    { y: 477, name: "api3 · :3000" },
  ];
  for (const b of backends) {
    roundRect(g, 880, b.y, 280, 70, 16, "#FFFFFF");
    hand(g, b.name, 1020, b.y + 35, 28, GREEN, "center", true);
  }

  hand(g, "round robin · least_conn · sticky · failover · rate limits", M, 655, 34, MUTED);

  // footer (local: the shared footer() is tied to the 1400x933 grid)
  g.strokeStyle = "#D9D2C4";
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(M, 700);
  g.lineTo(TW - M, 700);
  g.stroke();
  hand(g, "@shahadathhs  ·  medium.com/@shahadathhs", M, 736, 28, MUTED);
  save(c, "thumbnail.png");
}
