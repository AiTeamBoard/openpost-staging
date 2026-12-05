#!/usr/bin/env bash
# Signs in to a LOCAL OpenPost mobile API and prints the device token (opm_…).
#   devtools/mobile-dev/login.sh http://127.0.0.1:17280 anna@example.com anna-dev-2026 [device name]
# Solves the PoW captcha of /auth/challenge when the server asks for it (crypto-puzzle, as adminizer).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BASE="${1:?usage: login.sh <base url> <login> <password> [device name]}"
LOGIN="${2:?login}"
PASSWORD="${3:?password}"
DEVICE="${4:-curl ($(hostname))}"
cd "$ROOT"
BASE="$BASE" LOGIN="$LOGIN" PASSWORD="$PASSWORD" DEVICE="$DEVICE" node --input-type=module -e '
import Puzzle from "crypto-puzzle";
const base = process.env.BASE.replace(/\/+$/, "");
const host = new URL(base).hostname;
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(host)) throw new Error("login.sh is for local dev servers only");
const challenge = await (await fetch(`${base}/api/mobile/auth/challenge`)).json();
const task = challenge.result?.task;
const captchaSolution = task ? await Puzzle.solve(Uint8Array.from(task)) : "";
const res = await fetch(`${base}/api/mobile/auth/login`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ login: process.env.LOGIN, password: process.env.PASSWORD, captchaSolution, device: { name: process.env.DEVICE, platform: "desktop" } }),
});
const body = await res.json();
if (!body.result) { console.error(JSON.stringify(body)); process.exit(1); }
console.log(body.result.token);
'
