import { screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { activateForTests, renderWithProviders } from "@/test/render";

import { Button } from "./button";
import { DangerZone, DangerZoneRow } from "./danger-zone";

beforeEach(() => activateForTests("en"));

describe("a danger zone", () => {
  it("is a card named Danger zone listing each destructive action with what it does", () => {
    renderWithProviders(
      <DangerZone>
        <DangerZoneRow
          title="Archive this flag"
          description="SDKs stop receiving it."
          action={<Button variant="destructive">Archive</Button>}
        />
        <DangerZoneRow
          title="Delete this flag"
          description="It cannot be undone."
          action={<Button variant="destructive">Delete</Button>}
        />
      </DangerZone>,
    );

    const zone = screen.getByRole("region", { name: "Danger zone" });
    const rows = within(zone).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Archive this flagSDKs stop receiving it.Archive");
    expect(within(rows[1]!).getByRole("button", { name: "Delete" })).toHaveAttribute(
      "data-variant",
      "destructive",
    );
  });

  it("takes another title", () => {
    renderWithProviders(
      <DangerZone title="Salts">
        <DangerZoneRow title="Regenerate" description="Units are reassigned." action={null} />
      </DangerZone>,
    );
    expect(screen.getByRole("region", { name: "Salts" })).toBeInTheDocument();
  });
});
