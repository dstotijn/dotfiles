import { createConnection } from "node:net";
import { checkDirectory, encode, readRecords, socketPath } from "./protocol.mjs";

try {
  checkDirectory(socketPath);
  const socket = createConnection(socketPath);
  let received = false;
  const fail = (error) => {
    console.error(`HUD adapter: ${error.message}`);
    process.exitCode = 1;
    socket.destroy();
  };
  socket.setTimeout(500, () => fail(new Error("lookup timed out")));
  socket.once("error", fail);
  socket.once("end", () => {
    if (!received) fail(new Error("no lookup response"));
  });
  socket.once("connect", () => socket.write(encode({ action: "lookup", thread_id: process.argv[2] })));
  readRecords(socket, (reply) => {
    received = true;
    if (reply.ok !== true || !Array.isArray(reply.blocks)) {
      fail(new Error(reply.error ?? "invalid lookup response"));
      return;
    }
    console.log(JSON.stringify(reply.blocks));
    socket.destroy();
  }, fail);
} catch (error) {
  console.error(`HUD adapter: ${error.message}`);
  process.exitCode = 1;
}
