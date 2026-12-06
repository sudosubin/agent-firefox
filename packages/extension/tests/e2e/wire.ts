import net from "node:net";
import {PROTOCOL, type Args, type Result} from "@extension/protocol/index";
import {hostSocket, lineReader} from "@extension-tests/cli";
/** Test-only fault injection. One write, one response, never reconnect/replay. */
export async function request(value: {
  command: string;
  args: Args;
  session: string;
  profile: string;
  timeout: number;
}): Promise<Result> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(hostSocket(process.env.AGENT_FIREFOX_HOME!, value.profile));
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
