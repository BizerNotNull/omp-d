import { expect, test } from "bun:test";
import { duplicateModel, newModel, newProvider, parseModelIds, serializeProviders } from "../src/lib/omp/model-providers";

test("bulk paste skips existing and repeated IDs while retaining namespaced IDs and case", () => {
  expect(parseModelIds("  lab/a,lab/b\r\nlab/a\tLAB/A, lab/b ,", [newModel(" lab/a ")])).toEqual({
    ids: ["lab/b", "LAB/A"], duplicates: 3,
  });
});

test("duplicating a copy keeps the source for hidden fields without claiming its identity", () => {
  const model = { ...newModel("fast"), original: 7, options: { supportsTools: false } };
  const copy = duplicateModel(model, [model, newModel("fast-copy"), newModel("fast-copy-2")]);
  expect(copy.id).toBe("fast-copy-3");
  const second = duplicateModel(copy, [copy]);
  expect(second.original).toBeNull();
  expect(second.copyFrom).toBe(7);
  expect(second.options.supportsTools).toBe(false);
});

test("blank key edits keep the saved key, and override patterns stay separate from model IDs", () => {
  const p = { ...newProvider(), id: " lab ", apiKey: "  ", hasKey: true,
    models: [newModel(" lab/a ")], overrides: [{ ...newModel(" lab/* "), maxTokens: 512 }] };
  const [wire] = serializeProviders([p]);
  expect(wire.apiKey).toBeUndefined();
  expect(wire.models[0].id).toBe("lab/a");
  expect(wire.models[0].maxTokens).toBeNull();
  expect(wire.overrides[0].id).toBe("lab/*");
  expect(wire.overrides[0].maxTokens).toBe(512);
});
