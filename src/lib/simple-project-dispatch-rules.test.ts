import { ProjectStatus } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { isActiveProjectStatus } from "@/lib/simple-project-dispatch-service";

describe("Project Dispatch project status rule (PRD v0.3)", () => {
  it("treats Complete (CLOSED) and Dropped (DROPPED) as not Active", () => {
    expect(isActiveProjectStatus(ProjectStatus.CLOSED)).toBe(false);
    expect(isActiveProjectStatus(ProjectStatus.DROPPED)).toBe(false);
  });

  it("treats every other status as Active", () => {
    expect(isActiveProjectStatus(ProjectStatus.OPEN)).toBe(true);
    expect(isActiveProjectStatus(ProjectStatus.PARTIALLY_DISPATCHED)).toBe(true);
    expect(isActiveProjectStatus(ProjectStatus.FULLY_DISPATCHED)).toBe(true);
  });
});
