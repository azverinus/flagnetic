import type { Me } from "@flagnetic/api";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithProviders } from "@/test/render";

import { PersonalHeader } from "./personal-header";

function me(instanceAdmin: boolean): Me {
  return {
    client_ip: "127.0.0.1",
    credential: { method: "session" },
    member: {
      id: "0192f0c4-0000-7000-8000-000000000001",
      email: "grace@example.com",
      display_name: "Grace Hopper",
      status: "active",
      instance_admin: instanceAdmin,
      locale: null,
    },
    max_token_lifetime_seconds: null,
    require_token_expiry: false,
    experimental_features: [],
  };
}

describe("the personal settings header", () => {
  it("names whose settings they are and marks an instance admin", () => {
    renderWithProviders(<PersonalHeader me={me(true)} />);

    expect(screen.getByRole("heading", { level: 1, name: "Personal settings" })).toBeVisible();
    expect(screen.getByText("Grace Hopper")).toBeVisible();
    expect(screen.getByText("grace@example.com")).toBeVisible();
    expect(screen.getByText("Instance admin")).toBeVisible();
  });

  it("leaves the mark out for a member who is not an instance admin", () => {
    renderWithProviders(<PersonalHeader me={me(false)} />);

    expect(screen.getByText("grace@example.com")).toBeVisible();
    expect(screen.queryByText("Instance admin")).not.toBeInTheDocument();
  });
});
