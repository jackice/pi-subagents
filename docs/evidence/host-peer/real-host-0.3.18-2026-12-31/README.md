# Real host and multiprocess acceptance for 0.3.18

- Candidate tarball: `jackice-pi-subagents-0.3.18.tgz`
- Candidate SHA-256: `923decd2f702812aa223e5e79d748e50f83c27affad9de4544ac1e1b0e63e754`
- Source code commit: `d830242337a3b593c296eca9356b66d8ded59408`
- Release artifact commit: `4441767712aadb64250482aba833d11738c52138`
- Model: `openai-codex/gpt-6-luna` (thinking low) through the local proxy `127.0.0.1:7897`
- Hosts: Pi 1.12.0 (`/Users/jackice/.bun/bin/pi`) and Pi 1.6.1 (`node_modules/.bin/pi`)

All runs used isolated temporary agent directories, isolated HOME, and the current candidate tarball extracted into an isolated package installation.

| Evidence | Result |
|---|---|
| `host-1.12.0.json` | Foreground and detached background task runs succeeded; hostBinding Pi 1.12.0; cleanup confirmed; runner, capacity slots and lease cleaned |
| `host-1.6.1.json` | Foreground and detached background task runs succeeded; hostBinding Pi 1.6.1; cleanup confirmed; runner, capacity slots and lease cleaned |
| `cancel-restart-1.12.0.json` | Parent SIGKILL left runner alive; restarted Pi cancelled the exact attempt; state cancelled; cleanup confirmed; runner exited; capacity, claims and lease cleaned |
| `background-restart-1.12.0.json` | Parent SIGKILL did not stop detached runner; restarted Pi adopted succeeded/SLEPT_DONE/cleanup confirmed; capacity, claims and lease cleaned |
| `multiprocess.txt` | Owner open race, lost-ACK acquire replay, admission quota race, workspace claim race all passed |

Not rerun for this candidate: real-host `pi-workflow` packed integration with a real model, and Ghostty GUI visual verification.
