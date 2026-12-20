"use strict";

const path = require("node:path");
const { createPluginApi } = require("../../src");

// Documentation-only address (RFC 5737 TEST-NET-1); tests never reach the network.
const DEFAULT_ORIGIN = "http://192.0.2.10:3430";
const MOCK_SECRET = process.env.MAGPIE_TEST_SECRET || ["mock", "secret", "only", "in", "test"].join("-");

function makeHarness(overrides = {}) {
  const requests = [];
  const logs = [];
  const storage = new Map();
  const host = {
    requests,
    logs,
    storage,
    fsAccessed: false,
    network: {
      async request(request) {
        requests.push(request);
        return { status: 200, headers: { "content-type": "application/json" }, body: "{}" };
      }
    },
    credentials: {
      async read() {
        return { authorization: MOCK_SECRET };
      }
    },
    log(entry) {
      logs.push(String(entry));
    },
    ...overrides
  };
  return {
    origin: DEFAULT_ORIGIN,
    packageDir: path.join(__dirname, "..", "fixtures", "valid"),
    host,
    api: createPluginApi({ host, defaultOrigin: DEFAULT_ORIGIN }),
    requests,
    logs,
    storage,
    secret: MOCK_SECRET
  };
}

// Explicit, test-only verified adapters. These are not claims about Magpie APIs.
function makeVerifiedHarness(overrides = {}) {
  const h = makeHarness(overrides);
  const { statusError } = require("../../src");
  async function fixture(path, method, body) {
    const response = await h.host.network.request({ path, method, body });
    const mapped = statusError(response.status, response.headers);
    return mapped || JSON.parse(response.body);
  }
  h.host.library = {
    confirmed: true, documentation: "test-only in-process fixture adapter",
    list: () => fixture("/fixture/resources", "GET"),
    readSkill: () => fixture("/fixture/skill", "GET")
  };
  h.host.memory = {
    confirmed: true, documentation: "test-only in-process fixture adapter",
    query: input => fixture("/fixture/query", "POST", JSON.stringify(input)),
    write: async input => {
      assertConfirmed(input);
      const response = await fixture("/fixture/write", "POST", JSON.stringify(input));
      return response;
    }
  };
  return h;
}
function assertConfirmed(input) {
  if (input.confirmed !== true) throw new Error("confirmation required");
}

module.exports = {
  DEFAULT_ORIGIN,
  MOCK_SECRET,
  makeHarness,
  makeVerifiedHarness
};
