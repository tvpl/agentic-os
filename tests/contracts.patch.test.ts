import { describe, expect, it } from "vitest";
import { SettingsPatchSchema, UiPreferencesPatchSchema } from "@mordomo/contracts";

/**
 * A partial update carries what its writer sent and nothing else. A key filled in with its default would overwrite
 * what the owner had saved, folders hidden from devices among it.
 */
describe("a settings or preferences patch", () => {
  it("adds no key that was not sent", () => {
    expect(SettingsPatchSchema.parse({})).toEqual({});
    expect(UiPreferencesPatchSchema.parse({})).toEqual({});
    expect(SettingsPatchSchema.parse({ theme: "light" })).toEqual({ theme: "light" });
    expect(SettingsPatchSchema.parse({ limits: {}, memory: {}, providers: { claude: {} } })).toEqual({
      limits: {},
      memory: {},
      providers: { claude: {} },
    });
  });
});
