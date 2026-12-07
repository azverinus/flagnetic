import type { AuthProviderIcon } from "@flagnetic/api";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ProviderButton } from "./provider-button";

const icons: AuthProviderIcon[] = [
  "github",
  "google",
  "yandex",
  "gitlab",
  "microsoft",
  "okta",
  "keycloak",
  "authentik",
  "key",
  "shield",
  "building",
];

function markOf(icon: AuthProviderIcon): SVGElement {
  const view = render(
    <ProviderButton icon={icon} href="/sso/acme/start">
      Sign in with Acme
    </ProviderButton>,
  );
  const link = screen.getByRole("link", { name: "Sign in with Acme" });
  expect(link).toHaveAttribute("href", "/sso/acme/start");
  const mark = link.querySelector("svg")!;
  view.unmount();
  return mark;
}

describe("a provider's button", () => {
  it("shows the provider's mark without adding it to the name, each unlike the others", () => {
    const drawn = icons.map((icon) => {
      const mark = markOf(icon);
      expect(mark).toHaveAttribute("aria-hidden", "true");
      return mark.innerHTML;
    });

    expect(new Set(drawn).size).toBe(icons.length);
  });

  it("shows Google in its four colours, the only way Google allows", () => {
    const colours = [...markOf("google").querySelectorAll("path")].map((p) =>
      p.getAttribute("fill"),
    );

    expect(colours).toEqual(["#4285F4", "#34A853", "#FBBC05", "#EA4335"]);
  });

  it("shows a mark it does not know, of a newer server, as the key", () => {
    expect(markOf("newer" as AuthProviderIcon).innerHTML).toBe(markOf("key").innerHTML);
  });
});
