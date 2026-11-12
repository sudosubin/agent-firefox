import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import {PROTOCOL, type Args, type Result} from "@extension/protocol/index";
import {hostSocket, lineReader} from "@extension-tests/cli";
/** The native host socket of `profile`, or of the only connected profile. */
function socketFor(profile?: string): string {
  const home = process.env.AGENT_FIREFOX_HOME!;
  if (profile) return hostSocket(home, profile);
  const directory = path.join(home, "hosts");
  const sockets = fs.readdirSync(directory).filter((name) => name.endsWith(".sock"));
  if (sockets.length !== 1) throw new Error("Name a profile: " + sockets.length + " hosts");
  return path.join(directory, sockets[0]);
}
