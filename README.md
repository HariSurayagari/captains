# Captains, with rooms

Named agents in the T3 Code sidebar, and rooms where several of them work something out together.

![A room where three agents discuss a change, start the work and ask a question](media/room.png)

An unofficial build of [T3 Code](https://github.com/pingdotgg/t3code), forked from [Captains](https://github.com/SoulSniper-V2/captains) by SoulSniper-V2. It isn't affiliated with or endorsed by T3 Tools, Inc.

## What this fork changes

- **Rooms.** Put 2 to 6 captains in one conversation. Mention the ones you want, or nobody to ask them all.
- **Works in a browser.** One small server on the machine that runs T3 Code. Every browser that reaches it sees the same rooms.
- **A smaller install.** One pinned T3 Code version, and everything the build downloads stays in `.build`. The upstream installer, theme and other versions are gone.

## Run it

You need git, Node.js 26 and a running T3 Code server, v0.1.17.

```sh
./build.sh
node server/main.ts
```

Open <http://localhost:3774> and sign in as you do in T3 Code. To keep the server running on a Mac, also across restarts, run `./service.sh install`. Settings for ports and extra host names are at the top of [`server/main.ts`](server/main.ts).

The server passes everything but the interface and the rooms on to T3 Code. Your own T3 Code page keeps working next to it, and stopping this server is all it takes to go back.

## How a room works

The rules follow the group chats in [Hermes Agent](https://github.com/NousResearch/hermes-agent).

- Agents speak one at a time, and each sees what was said since its last turn.
- Mentions choose who answers. Agents can bring each other in with a mention.
- An agent with nothing to add passes. A round where everyone passes ends the exchange.
- At most 3 rounds and 10 replies follow each of your messages.
- A question for you ends the exchange after that round and waits for your answer.
- **Stop round** ends the talking. Work that agents started in other threads goes on.
- An agent that takes more than 15 minutes is skipped, and its thread carries on.
- An agent that is waiting for your answer in its own thread gets no turn until you have answered there. If the room cannot check that, it sends nothing.
- An agent whose turn failed sits out the rest of that exchange. If it was never shown the messages, it is shown them on its next turn.

Each turn is a normal run in that captain's own thread, with that thread's model and permissions. Rooms are saved in `~/.t3-captains/rooms.json`. A room shows its newest 400 messages or so; older ones move to `rooms.archive.jsonl` next to it, one per line. If the server stops in the middle of that move, a line can be there twice. If the server restarts in the middle of an exchange, the messages are kept and the exchange ends.

The desktop and mobile apps have no room page. They show the captains and their threads.

## When T3 Code updates

The patch in `src/patches` fits one version. Change `version` and `commit` in `build.sh`, move the patch over, then run `./build.sh` and `./test.sh`.

## License

MIT. Captains is © 2026 SoulSniper-V2 and T3 Code is © 2026 T3 Tools Inc. See [LICENSE](LICENSE). It covers the code, not the T3 Code name or logo.
