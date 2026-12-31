"use strict";

// Teach an offline Kettu double the OpenedResponse / network.read contract.
// Existing fixtures may handle both fetch and open in one path dispatcher.
function withStreams(host, respond) {
  const call = host.call.bind(host);
  const streams = new Map();
  let serial = 0;
  host.call = async (name, ...args) => {
    const [arg, options] = args;
    if (name === "network.open") {
      const reply = await (respond ? respond(arg, options) : call(name, ...args));
      const handle = "stream-" + ++serial;
      const chunks = reply.chunks || [reply.body];
      streams.set(handle, reply.read || (() => ({ data: chunks.shift(), done: chunks.length === 0 })));
      return { handle, url: reply.url ?? arg, status: reply.status ?? 200, headers: reply.headers || {} };
    }
    if (name === "network.read") {
      if (options && options.encoding !== "text") throw new Error("expected text mode");
      const part = await streams.get(arg)();
      if (part.done) streams.delete(arg);
      return part;
    }
    if (name === "network.close") { streams.delete(arg); return null; }
    return call(name, ...args);
  };
  return streams;
}

module.exports = { withStreams };
