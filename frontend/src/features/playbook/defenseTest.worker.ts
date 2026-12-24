import { testAgainstDefense, type DefenseTestMessage, type DefenseTestRequest } from "./defenseTest.ts";

const send = (message: DefenseTestMessage) => self.postMessage(message);
self.onmessage = (event: MessageEvent<DefenseTestRequest>) => {
  const { play, settings, schemes } = event.data;
  try {
    // One row at a time, so the table fills in while the rest is running.
    for (const scheme of schemes) send({ row: testAgainstDefense(play, settings, scheme) });
    send({ done: true });
  } catch (error) { send({ error: error instanceof Error ? error.message : "The defense test could not finish" }); }
};
