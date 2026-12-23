# Captains, with rooms

A fork of `SoulSniper-V2/captains` (remote `upstream`): a sidebar for T3 Code plus shared rooms. `README.md` says what it does.

## Layout
- `src/captains/` and `src/routes/`: copied into a T3 Code checkout by `build.sh`. They only compile there.
- `src/patches/<version>.patch`: the changes to T3 Code's own files. Edit those files in `.build/t3code`, then write the patch again with `git diff` over the same four files.
- `server/`: plain TypeScript that Node runs directly, with no dependencies. `rooms.logic.ts` holds the rules without I/O, `engine.ts` runs the turns, `http.ts` serves the page and stands in front of T3 Code.
- `src/captains/rooms.ts` repeats the shapes the server sends. Change both together.
- `src/captains/roomText.ts` is the one file both sides run: what counts as code in a message. Keep it free of imports, so Node can run it as it is.
- `service.sh` installs the server as a macOS LaunchAgent that runs from the folder it is in.

## Rules
- This repository is public. No agent names, briefs, host names or anything personal in it, beyond the owner's first name in the prompts.
- The server listens on 127.0.0.1 only. Every room request needs a T3 Code session that may send messages, and every change needs an Origin that matches the host.
- Text from agents is untrusted. It never becomes HTML, a command or an argument.
- Keep `src/captains` close to upstream, so its changes still merge.

## Check
- `node --test server/` is quick and needs no build.
- `./build.sh && ./test.sh` for anything in `src`.
