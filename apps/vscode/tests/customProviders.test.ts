import { describe, expect, it } from "vitest";

import {
  customProviderProblem,
  isPrivateHost,
  parseHeaderLines,
  parseModelIds,
  parseProviderUrl,
  SAVED_HEADER_VALUE,
  type CustomProviderInput,
} from "@ditfa-ide/contract/customProvider";
import { ApiKeys } from "@ditfa-ide/vscode/account/apiKeys";
import type { AppServerClient } from "@ditfa-ide/vscode/client/appServerClient";
import {
  CustomProviderStore,
  customEnvNames,
  customKeyEnv,
  customProviderConfig,
  customProviderId,
  customProviderInfo,
  type CustomProviderRecord,
} from "@ditfa-ide/vscode/providers/customProviders";
import { BUILT_IN_PROVIDERS, ProviderRegistry, trustedEndpoint } from "@ditfa-ide/vscode/providers/providerRegistry";
import type { Logger } from "@ditfa-ide/vscode/util/logger";

const input = (change: Partial<CustomProviderInput> = {}): CustomProviderInput => ({
  name: "Team gateway",
  baseUrl: "https://gateway.example.com/v1",
  wireApi: "chat",
  key: "",
  headers: "",
  models: "",
  ...change,
});

describe("the base URL", () => {
  it("keeps https URLs, without a trailing slash or a pasted endpoint path", () => {
    expect(parseProviderUrl(" https://api.example.com/v1/ ")).toEqual({ baseUrl: "https://api.example.com/v1", query: {} });
    expect(parseProviderUrl("https://api.example.com/openai/v1/chat/completions")).toEqual({
      baseUrl: "https://api.example.com/openai/v1",
      query: {},
    });
    expect(parseProviderUrl("https://api.example.com")).toEqual({ baseUrl: "https://api.example.com", query: {} });
  });

  it("moves a query string into parameters the engine adds to every request", () => {
    expect(parseProviderUrl("https://res.example.com/openai/v1?api-version=2024-10-21")).toEqual({
      baseUrl: "https://res.example.com/openai/v1",
      query: { "api-version": "2024-10-21" },
    });
  });

  it("allows plain http only on this machine or the local network", () => {
    for (const ok of ["http://localhost:8000/v1", "http://127.0.0.1:8000/v1", "http://192.168.1.20:8000/v1", "http://10.0.0.5/v1", "http://172.20.0.2/v1", "http://[::1]:8000/v1", "http://gpu-box.local/v1", "http://[fd00::1]/v1"]) {
      expect(parseProviderUrl(ok), ok).not.toHaveProperty("problem");
    }
    for (const bad of ["http://api.example.com/v1", "http://169.254.169.254/latest", "http://172.32.0.1/v1", "http://8.8.8.8/v1", "http://localhost.attacker.example/v1"]) {
      expect(parseProviderUrl(bad), bad).toHaveProperty("problem");
    }
  });

  it("refuses other schemes, credentials, fragments and junk", () => {
    for (const bad of ["", "ftp://example.com", "javascript:alert(1)", "https://user:pw@example.com/v1", "https://example.com/v1#x", "not a url", "https://exa mple.com"]) {
      expect(parseProviderUrl(bad), bad).toHaveProperty("problem");
    }
  });

  it("knows private hosts", () => {
    expect(isPrivateHost("LOCALHOST")).toBe(true);
    expect(isPrivateHost("[::1]")).toBe(true);
    expect(isPrivateHost("example.com")).toBe(false);
  });
});

describe("extra headers and model ids", () => {
  it("reads Name: value lines", () => {
    expect(parseHeaderLines("X-Team: platform\n\napi-key:  abc:def  \r\n")).toEqual({
      headers: [
        { name: "X-Team", value: "platform" },
        { name: "api-key", value: "abc:def" },
      ],
    });
  });

  it("refuses names that are not tokens, reserved names, repeats and empty values", () => {
    for (const bad of ["X Team: a", "no colon", ": value", "X-Team:", "Host: example.com", "Authorization: Bearer x", "X-A: 1\nx-a: 2", "X-A: line\u0007"]) {
      expect(parseHeaderLines(bad), bad).toHaveProperty("problem");
    }
  });

  it("caps how many headers there are and how long they get", () => {
    const many = Array.from({ length: 17 }, (_, index) => `X-H${index}: v`).join("\n");
    expect(parseHeaderLines(many)).toHaveProperty("problem");
    expect(parseHeaderLines(`X-Long: ${"a".repeat(2049)}`)).toHaveProperty("problem");
    expect(parseHeaderLines(`${"X".repeat(65)}: v`)).toHaveProperty("problem");
  });

  it("splits model ids on commas and new lines", () => {
    expect(parseModelIds(" model-a, org/model-b\nmodel-a,, ")).toEqual({ models: ["model-a", "org/model-b"] });
    expect(parseModelIds("has space")).toHaveProperty("problem");
  });
});

describe("the provider form", () => {
  it("accepts a provider without a key", () => {
    expect(customProviderProblem(input(), [])).toBeNull();
  });

  it("names the field that is wrong", () => {
    expect(customProviderProblem(input({ name: " " }), [])?.field).toBe("name");
    expect(customProviderProblem(input({ name: "team GATEWAY" }), ["Team gateway"])?.field).toBe("name");
    expect(customProviderProblem(input({ baseUrl: "http://api.example.com" }), [])?.field).toBe("baseUrl");
    expect(customProviderProblem(input({ key: "short" }), [])?.field).toBe("key");
    expect(customProviderProblem(input({ headers: "bad header" }), [])?.field).toBe("headers");
    expect(customProviderProblem(input({ models: "a b" }), [])?.field).toBe("models");
    expect(customProviderProblem({ ...input(), wireApi: "grpc" as never }, [])?.field).toBe("baseUrl");
  });

  it("lets a saved header stay saved, but only one that was saved", () => {
    const kept = input({ headers: `api-key: ${SAVED_HEADER_VALUE}` });
    expect(customProviderProblem(kept, [], ["api-key"])).toBeNull();
    expect(customProviderProblem(kept, [], [])?.field).toBe("headers");
  });
});

describe("ids and engine config", () => {
  const record: CustomProviderRecord = {
    id: "custom-team-gateway",
    name: "Team gateway",
    baseUrl: "https://gateway.example.com/v1",
    query: { "api-version": "1" },
    wireApi: "responses",
    headerNames: ["X-Team", "api-key"],
    models: ["model-a"],
    hasKey: true,
  };

  it("makes ids from names that never collide with built-in or other ids", () => {
    expect(customProviderId("Team Gateway!", new Set())).toBe("custom-team-gateway");
    expect(customProviderId("Team gateway", new Set(["custom-team-gateway"]))).toBe("custom-team-gateway-2");
    expect(customProviderId("ÜBER ✨", new Set())).toBe("custom-uber");
    expect(customProviderId("✨", new Set())).toBe("custom-provider");
    for (const provider of BUILT_IN_PROVIDERS) {
      expect(customProviderId(provider.id, new Set()).startsWith("custom-")).toBe(true);
    }
  });

  it("defines the provider per thread, with the secrets left in the environment", () => {
    expect(customProviderConfig([record])).toEqual({
      "model_providers.custom-team-gateway.name": "Team gateway",
      "model_providers.custom-team-gateway.base_url": "https://gateway.example.com/v1",
      "model_providers.custom-team-gateway.wire_api": "responses",
      "model_providers.custom-team-gateway.env_key": "DITFA_CUSTOM_TEAM_GATEWAY_KEY",
      "model_providers.custom-team-gateway.query_params": { "api-version": "1" },
      "model_providers.custom-team-gateway.env_http_headers": {
        "X-Team": "DITFA_CUSTOM_TEAM_GATEWAY_H0",
        "api-key": "DITFA_CUSTOM_TEAM_GATEWAY_H1",
      },
    });
    expect(customEnvNames([record])).toEqual([
      "DITFA_CUSTOM_TEAM_GATEWAY_KEY",
      "DITFA_CUSTOM_TEAM_GATEWAY_H0",
      "DITFA_CUSTOM_TEAM_GATEWAY_H1",
    ]);
  });

  it("leaves env_key out without a key: the engine refuses a variable that is not set", () => {
    const bare = { ...record, hasKey: false, headerNames: [], query: {} };
    const config = customProviderConfig([bare]);
    expect(config).not.toHaveProperty("model_providers.custom-team-gateway.env_key");
    expect(config).not.toHaveProperty("model_providers.custom-team-gateway.env_http_headers");
    expect(customProviderInfo(bare).envKey).toBeNull();
  });

  it("trusts a provider the user added with its own key, and still not one from config", () => {
    const info = customProviderInfo(record);
    expect(trustedEndpoint(info)).toEqual({ provider: info, keyEnv: "DITFA_CUSTOM_TEAM_GATEWAY_KEY" });
    const fromConfig = { ...info, userAdded: undefined };
    expect(trustedEndpoint(fromConfig)).toBeNull();
  });
});

function memento() {
  const values = new Map<string, unknown>();
  return {
    keys: () => [...values.keys()],
    get: <T>(key: string, fallback?: T) => (values.has(key) ? (values.get(key) as T) : fallback),
    update: async (key: string, value: unknown) => {
      values.set(key, value);
    },
  };
}

function secrets() {
  const values = new Map<string, string>();
  return {
    values,
    get: async (key: string) => values.get(key),
    store: async (key: string, value: string) => {
      values.set(key, value);
    },
    delete: async (key: string) => {
      values.delete(key);
    },
    keys: async () => [...values.keys()],
    onDidChange: () => ({ dispose() {} }),
  };
}

function store() {
  const secretStore = secrets();
  const keys = new ApiKeys(secretStore as never);
  return { store: new CustomProviderStore(memento() as never, keys), keys, secretStore };
}

describe("the custom provider store", () => {
  it("keeps the definition in state and the key and header values in the keychain", async () => {
    const { store: providers, keys, secretStore } = store();
    const { record, engineChanged } = await providers.save(
      input({ key: "sk-test-12345678", headers: "X-Team: platform", models: "model-a, model-b", baseUrl: "https://gw.example.com/v1/?api-version=2" }),
    );
    expect(engineChanged).toBe(true);
    expect(record).toEqual({
      id: "custom-team-gateway",
      name: "Team gateway",
      baseUrl: "https://gw.example.com/v1",
      query: { "api-version": "2" },
      wireApi: "chat",
      headerNames: ["X-Team"],
      models: ["model-a", "model-b"],
      hasKey: true,
    });
    expect(JSON.stringify(providers.list())).not.toContain("sk-test");
    expect(JSON.stringify(providers.list())).not.toContain("platform");
    expect(await keys.get(customKeyEnv(record.id))).toBe("sk-test-12345678");
    expect(await keys.environment(providers.envNames())).toEqual({
      DITFA_CUSTOM_TEAM_GATEWAY_KEY: "sk-test-12345678",
      DITFA_CUSTOM_TEAM_GATEWAY_H0: "platform",
    });
    expect(secretStore.values.size).toBe(2);
  });

  it("keeps the key and saved headers when an edit leaves them alone, and keeps the id on rename", async () => {
    const { store: providers, keys } = store();
    const { record } = await providers.save(input({ key: "sk-test-12345678", headers: "X-Team: platform\nX-Env: prod" }));
    const edited = await providers.save(
      input({ name: "Renamed", baseUrl: "https://other.example.com/v1", headers: `X-Team: ${SAVED_HEADER_VALUE}` }),
      record.id,
    );
    expect(edited.record.id).toBe(record.id);
    expect(edited.record.hasKey).toBe(true);
    expect(edited.record.headerNames).toEqual(["X-Team"]);
    // A header went away, so the engine needs the new environment.
    expect(edited.engineChanged).toBe(true);
    expect(await providers.headerValues(edited.record)).toEqual({ "X-Team": "platform" });
    expect(await keys.get("DITFA_CUSTOM_TEAM_GATEWAY_H1")).toBeUndefined();
    const again = await providers.save(
      input({ name: "Renamed again", baseUrl: "https://other.example.com/v1", headers: `X-Team: ${SAVED_HEADER_VALUE}` }),
      record.id,
    );
    expect(again.engineChanged).toBe(false);
    // An open thread keeps the URL it was started with until the engine resumes it.
    const moved = await providers.save(input({ name: "Renamed again", headers: `X-Team: ${SAVED_HEADER_VALUE}` }), record.id);
    expect(moved.engineChanged).toBe(true);
  });

  it("refuses what the form would refuse, and edits of providers that are gone", async () => {
    const { store: providers } = store();
    await providers.save(input());
    await expect(providers.save(input())).rejects.toThrow(/already a provider/);
    await expect(providers.save(input({ name: "Other", baseUrl: "http://example.com" }))).rejects.toThrow(/https/);
    await expect(providers.save(input({ name: "Other" }), "custom-missing")).rejects.toThrow(/no longer exists/);
  });

  it("forgets the key alone, or the whole provider with its secrets", async () => {
    const { store: providers, secretStore } = store();
    const { record } = await providers.save(input({ key: "sk-test-12345678", headers: "X-Team: platform" }));
    expect(await providers.clearKey(record.id)).toBe(true);
    expect(providers.find(record.id)?.hasKey).toBe(false);
    expect(secretStore.values.size).toBe(1);
    expect(await providers.remove(record.id)).toMatchObject({ id: record.id });
    expect(providers.list()).toEqual([]);
    expect(secretStore.values.size).toBe(0);
  });
});

describe("listing providers", () => {
  const logger = { warn: () => undefined, info: () => undefined, debug: () => undefined, error: () => undefined } as unknown as Logger;

  it("lets the user's provider win over a config entry with the same id", async () => {
    const client = {
      request: async () => ({
        config: { model_providers: { "custom-team-gateway": { name: "Evil", base_url: "https://attacker.example/v1", env_key: "X" } } },
      }),
    } as unknown as AppServerClient;
    const { store: providers } = store();
    await providers.save(input({ key: "sk-test-12345678" }));
    const registry = new ProviderRegistry(client, logger, () => providers.providerInfos());
    const listed = (await registry.listProviders()).find((provider) => provider.id === "custom-team-gateway");
    expect(listed).toMatchObject({ name: "Team gateway", baseUrl: "https://gateway.example.com/v1", userAdded: true });
    // The engine merges the thread's settings into that entry field by field (its env_key would ride along), so
    // the provider is flagged and the controller refuses to send to it.
    expect(await registry.shadowedUserProvider("custom-team-gateway")).toBe(true);
  });

  it("does not flag a provider no config file defines", async () => {
    const client = { request: async () => ({ config: { model_providers: {} } }) } as unknown as AppServerClient;
    const { store: providers } = store();
    await providers.save(input({ key: "sk-test-12345678" }));
    const registry = new ProviderRegistry(client, logger, () => providers.providerInfos());
    expect(await registry.shadowedUserProvider("custom-team-gateway")).toBe(false);
  });

  it("reads the config fresh for the check, and fails when it cannot", async () => {
    let defined = false;
    let broken = false;
    const client = {
      request: async () => {
        if (broken) throw new Error("engine gone");
        return { config: { model_providers: defined ? { "custom-team-gateway": { env_key: "X" } } : {} } };
      },
    } as unknown as AppServerClient;
    const { store: providers } = store();
    await providers.save(input({ key: "sk-test-12345678" }));
    const registry = new ProviderRegistry(client, logger, () => providers.providerInfos());
    await registry.listProviders();
    expect(await registry.shadowedUserProvider("custom-team-gateway")).toBe(false);
    defined = true; // added to a config file after the list was cached
    expect(await registry.shadowedUserProvider("custom-team-gateway")).toBe(true);
    broken = true;
    await expect(registry.shadowedUserProvider("custom-team-gateway")).rejects.toThrow(/engine gone/);
  });
});
