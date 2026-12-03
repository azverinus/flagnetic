import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ProviderButton } from "./provider-button";

describe("a provider's button", () => {
  it.each([
    ["oidc", "Sign in with Acme SSO"],
    ["saml", "Sign in with Globex"],
  ] as const)("shows the icon of a %s provider without adding it to the name", (kind, name) => {
    render(
      <ProviderButton kind={kind} href="/sso/acme/start">
        {name}
      </ProviderButton>,
    );

    const link = screen.getByRole("link", { name });
    expect(link).toHaveAttribute("href", "/sso/acme/start");
    const icon = link.querySelector("svg");
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(icon).toHaveAttribute("data-kind", kind);
  });

  it("tells the two kinds apart", () => {
    render(
      <>
        <ProviderButton kind="oidc" href="/sso/a/start">
          A
        </ProviderButton>
        <ProviderButton kind="saml" href="/sso/b/start">
          B
        </ProviderButton>
      </>,
    );

    const oidc = screen.getByRole("link", { name: "A" }).querySelector("svg")!;
    const saml = screen.getByRole("link", { name: "B" }).querySelector("svg")!;
    expect(oidc.innerHTML).not.toBe(saml.innerHTML);
  });
});
