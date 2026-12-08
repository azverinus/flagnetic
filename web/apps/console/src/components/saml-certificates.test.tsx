import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { samlDraft, samlProvider } from "@/test/auth-providers";
import { problem } from "@/test/fake-server";
import { openProviderPage } from "@/test/provider-page";

const currentCertificate = {
  sha256: "c0".repeat(32),
  not_after: "2029-11-01T00:00:00Z",
  status: "current" as const,
};
const nextCertificate = {
  sha256: "e1".repeat(32),
  not_after: "2029-11-09T00:00:00Z",
  status: "next" as const,
};

const corp = samlProvider({ slug: "corp", sp_certificates: [currentCertificate], version: 4 });

const rotating = {
  ...corp,
  sp_certificates: [currentCertificate, nextCertificate],
  rotation_pending: true,
  version: 5,
};

// Hidden from the accessibility tree too, as the page is while a dialog is open.
const certificates = () => screen.getByRole("list", { name: "SP certificates", hidden: true });

describe("a SAML provider's certificates", () => {
  it("starts a certificate rotation and says to import the new metadata", async () => {
    const { user, server } = await openProviderPage(corp, {
      routes: {
        "POST /instance/auth-providers/corp/rotate-certificate": { status: 200, body: rotating },
      },
    });

    expect(
      within(await screen.findByRole("list", { name: "SP certificates" })).getAllByRole(
        "listitem",
        { hidden: true },
      ),
    ).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Start certificate rotation" }));
    const dialog = await screen.findByRole("dialog", { name: "Start certificate rotation" });
    await user.click(within(dialog).getByRole("button", { name: "Generate next certificate" }));

    await waitFor(() =>
      expect(within(certificates()).getAllByRole("listitem", { hidden: true })).toHaveLength(2),
    );
    expect(within(certificates()).getAllByRole("listitem", { hidden: true })[1]).toHaveTextContent(
      "Next",
    );
    expect(screen.getByText(/Import the SP metadata at the identity provider again/)).toBeVisible();
    expect(screen.queryByText(/The provider is disabled/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Complete rotation" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Start certificate rotation" }),
    ).not.toBeInTheDocument();
    expect(server.requests.filter((r) => r.method === "POST")).toHaveLength(1);
  });

  it("says to enable a disabled provider before the identity provider imports the metadata of a rotation", async () => {
    await openProviderPage({ ...rotating, enabled: false });

    const notice = await screen.findByText(/A rotation is pending/);
    expect(notice).toHaveTextContent(
      /The provider is disabled, so the instance does not serve its SP metadata: enable it/,
    );
  });

  it("completes a pending rotation, warning that the old key is destroyed", async () => {
    const { user } = await openProviderPage(rotating, {
      routes: {
        "POST /instance/auth-providers/corp/rotate-certificate/complete": {
          status: 200,
          body: {
            ...corp,
            sp_certificates: [{ ...nextCertificate, status: "current" }],
            version: 6,
          },
        },
      },
    });

    await user.click(await screen.findByRole("button", { name: "Complete rotation" }));
    const dialog = await screen.findByRole("dialog", { name: "Complete certificate rotation" });
    expect(dialog).toHaveTextContent(/destroyed/);
    await user.click(within(dialog).getByRole("button", { name: "Complete rotation" }));

    await waitFor(() =>
      expect(within(certificates()).getAllByRole("listitem", { hidden: true })).toHaveLength(1),
    );
    expect(certificates()).toHaveTextContent("e1".repeat(32));
    expect(screen.getByRole("button", { name: "Start certificate rotation" })).toBeVisible();
  });

  it("explains a rotation someone else started first, and shows it", async () => {
    let started = false;
    const { user } = await openProviderPage(corp, {
      routes: {
        "GET /instance/auth-providers/corp": () => ({
          status: 200,
          body: started ? rotating : corp,
        }),
        "POST /instance/auth-providers/corp/rotate-certificate": () => {
          started = true;
          return problem(409, "rotation_pending");
        },
      },
    });

    await user.click(await screen.findByRole("button", { name: "Start certificate rotation" }));
    const dialog = await screen.findByRole("dialog", { name: "Start certificate rotation" });
    await user.click(within(dialog).getByRole("button", { name: "Generate next certificate" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "A certificate rotation is already pending. Complete it before starting another.",
    );
    await waitFor(() =>
      expect(within(certificates()).getAllByRole("listitem", { hidden: true })).toHaveLength(2),
    );
  });

  it("explains completing a rotation nobody started", async () => {
    const { user } = await openProviderPage(rotating, {
      routes: {
        "POST /instance/auth-providers/corp/rotate-certificate/complete": problem(
          409,
          "no_rotation_pending",
        ),
      },
    });

    await user.click(await screen.findByRole("button", { name: "Complete rotation" }));
    const dialog = await screen.findByRole("dialog", { name: "Complete certificate rotation" });
    await user.click(within(dialog).getByRole("button", { name: "Complete rotation" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "No certificate rotation is pending: start one first.",
    );
  });

  it("are no part of setting a draft up", async () => {
    await openProviderPage(samlDraft());

    expect(screen.queryByRole("region", { name: "Certificates" })).toBeNull();
  });
});
