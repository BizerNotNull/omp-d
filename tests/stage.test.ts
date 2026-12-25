import { beforeEach, expect, test } from "bun:test";
import { MAX_STAGE_PANES, stageCanAdd, useStageStore } from "../src/lib/omp/stage";

beforeEach(() => useStageStore.getState().reset());

test("stage panes add beside, replace only the focused slot, and return to single mode when closed", () => {
  const stage = () => useStageStore.getState();
  expect(stage().panes).toEqual([]);
  expect(stage().showBeside(1, 2)).toBe(true);
  expect(stage().panes).toEqual([1, 2]);
  // Focusing or re-adding an existing pane never duplicates it.
  expect(stage().showBeside(2, 2)).toBe(true);
  expect(stage().showBeside(2, 1)).toBe(true);
  expect(stage().panes).toEqual([1, 2]);

  stage().replaceActive(2, 3);
  expect(stage().panes).toEqual([1, 3]);
  stage().replaceActive(1, 4);
  expect(stage().panes).toEqual([4, 3]);
  // Selecting an existing pane leaves the layout unchanged.
  stage().replaceActive(3, 3);
  expect(stage().panes).toEqual([4, 3]);

  expect(stage().showBeside(3, 5)).toBe(true);
  expect(stage().panes).toHaveLength(MAX_STAGE_PANES);
  expect(stageCanAdd(stage().panes)).toBe(false);
  expect(stage().showBeside(5, 6)).toBe(false);
  expect(stage().panes).toEqual([4, 3, 5]);
  // An already-visible pane can still be focused while the stage is full.
  expect(stageCanAdd(stage().panes, 3)).toBe(true);

  stage().drop(4);
  expect(stage().panes).toEqual([3, 5]);
  stage().drop(3);
  expect(stage().panes).toEqual([]);
  stage().drop(999);
  expect(stage().panes).toEqual([]);
});