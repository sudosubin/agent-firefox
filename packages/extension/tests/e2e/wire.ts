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
/** Test-only fault injection. One write, one response, never reconnect/replay. */
export async function request(value: {
  command: string;
  args: Args;
  session: string;
  profile?: string;
  container?: string;
  timeout: number;
}): Promise<Result> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketFor(value.profile));
    const timer = setTimeout(
      () => socket.destroy(new Error("Test RPC timeout")),
      value.timeout + 8000,
    );
    let replied = false;
    socket.once("connect", () =>
      socket.write(
        JSON.stringify({
          ...value,
          role: "client",
          protocol: PROTOCOL,
          deadline: Date.now() + value.timeout + 5000,
        }) + "\n",
      ),
    );
    lineReader(socket, (reply) => {
      if (replied) return;
      replied = true;
      clearTimeout(timer);
      resolve(reply as Result);
      socket.end();
    });
    socket.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.once("close", () => {
      clearTimeout(timer);
      if (!replied) reject(new Error("Test RPC disconnected"));
    });
  });
}
