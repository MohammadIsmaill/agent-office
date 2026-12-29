# Agent Office

A small 3D office where your coding agents are the employees. Watch them work, walk into your friends' offices, and bonk an agent when it deserves it. It is slapstick only: nothing in the game can message, stop or change a real agent.

![Five offices side by side on one map](docs/screenshot.png)

The names and tasks in the picture are made up.

- Everyone who joins gets their own office on one shared map, which grows as people arrive.
- Click the ground to walk, an office's name to zoom in, or an agent to see what it is doing.
- It seats agents from Orchestrator, Claude Code and Codex.
- The page is one HTML file with [three.js](https://threejs.org) inside. The server is written in [Blood](https://github.com/anomalyco/blood) and keeps everything in memory.

## Run it

You need Node.js 20 or newer and Docker.

```sh
docker build -t agent-office .
docker run --rm -e PORT=4830 -p 4830:4830 agent-office
```

Open http://localhost:4830, type a name, then use **Invite** for a link and **My agents** for the command that seats your agents.

Without Docker, install Blood 0.0.26, then:

```sh
node build.mjs
blood test office
blood build office.main --release -o ./agent-office
(cd office && ../agent-office)
```

### Just for you, no sharing

If you use Orchestrator, this shows your own agents in a page that only your computer can open. It also shows each agent's latest message, with anything that looks like a secret removed.

```sh
npm run local   # http://127.0.0.1:4823
```

Set `OFFICE_PROJECT` to show a single project.

## Put it online

`heroku.yml` builds the Dockerfile on Heroku's container stack. Any host that runs a container and handles HTTPS works too. Rooms live in memory, so run one copy; a restart empties them and open pages join again by themselves.

| Setting | Meaning |
| --- | --- |
| `PORT` | Port to listen on. Default 4830. |
| `OFFICE_ORIGIN` | The server's public address. Plain http is redirected there. |
| `OFFICE_SITE` | The page's address, if it is hosted separately. |

To host the page separately, for example on Vercel, run `OFFICE_API=https://your-server node build.mjs` and publish `dist/site`.

## What is shared

- The connector sends each agent's name and whether it is working. `--tasks` adds task titles or folder names, and `--progress` adds pull request status and when it was last active. `--project NAME` limits it to one project.
- It never sends prompts, messages or code.
- **Anyone with a room's link can see that room and join it.** Treat the link like a password. The key in your own connector command is private to you.
- There are no accounts, and limits are simple: 200 rooms, 12 people in a room, 30 agents each. There is no rate limiting, so add some in front of a busy public server.

## Layout

| Path | What |
| --- | --- |
| `client/office.html` | The game |
| `client/connect.mjs` | The connector people run to seat their agents |
| `office/` | The shared server and its tests |
| `local/server.mjs` | The read-only server for the private version |
| `pkg/` | Blood packages, copied from the Blood repository |
| `test/map.mjs` | Browser test with several people |

Tested in Chromium. Safari, Firefox and real phones have not been tested yet.

## Licence

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
