import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { PACKAGED_RUNTIME_MODE, configurePackagedRuntime } = require("./runtime-mode.cjs");

describe("packaged runtime mode", () => {
  it("configures an unset environment for production dependencies", () => {
    const env = {};

    configurePackagedRuntime(env);

    expect(env.NODE_ENV).toBe("production");
    expect(PACKAGED_RUNTIME_MODE).toBe("production");
  });

  it("accepts an explicitly configured production environment", () => {
    const env = { NODE_ENV: "production" };

    configurePackagedRuntime(env);

    expect(env.NODE_ENV).toBe("production");
  });

  it.each(["development", "test", "", "production "])(
    "rejects the invalid packaged mode %j",
    (mode) => {
      expect(() => configurePackagedRuntime({ NODE_ENV: mode })).toThrow(
        "the packaged CLI requires NODE_ENV=production",
      );
    },
  );

  it.each([null, undefined, "production", 1])("rejects a non-object environment %j", (env) => {
    expect(() => configurePackagedRuntime(env)).toThrow("runtime environment must be an object");
  });
});
