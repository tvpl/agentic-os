// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { readHiddenHeader } from "../hiddenNotice";
import HiddenFoldersNotice from "./HiddenFoldersNotice";

const says = (value?: string) =>
  act(() => readHiddenHeader(new Headers(value === undefined ? {} : { "x-hidden-folders": value })));

describe("HiddenFoldersNotice", () => {
  afterEach(() => {
    says("0");
    cleanup();
  });

  it("appears when the service says folders are hidden, stays through an answer that says nothing, and goes", () => {
    render(<HiddenFoldersNotice />);
    expect(screen.queryByRole("status")).toBeNull();
    says("1");
    expect(screen.getByRole("status").textContent).toContain("hidden from this device");
    says();
    expect(screen.queryByRole("status")).not.toBeNull();
    says("0");
    expect(screen.queryByRole("status")).toBeNull();
  });
});
