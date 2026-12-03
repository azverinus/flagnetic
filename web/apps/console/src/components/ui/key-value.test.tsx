import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithProviders } from "@/test/render";

import { KeyValue, KeyValueItem } from "./key-value";

describe("a key-value list", () => {
  it("is a definition list of terms and values", () => {
    renderWithProviders(
      <KeyValue>
        <KeyValueItem term="Status">Active</KeyValueItem>
        <KeyValueItem term="Projects">3</KeyValueItem>
      </KeyValue>,
    );

    expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual([
      "Status",
      "Projects",
    ]);
    expect(screen.getAllByRole("definition").map((value) => value.textContent)).toEqual([
      "Active",
      "3",
    ]);
  });

  it("names each value by its term when asked", () => {
    renderWithProviders(
      <KeyValue named>
        <KeyValueItem term="Evaluation reason">Off</KeyValueItem>
      </KeyValue>,
    );
    expect(screen.getByLabelText("Evaluation reason")).toHaveTextContent("Off");
  });

  it("leaves its values unnamed otherwise, so they do not shadow a field's label", () => {
    renderWithProviders(
      <KeyValue layout="columns">
        <KeyValueItem term="Issuer">https://login.example</KeyValueItem>
      </KeyValue>,
    );
    expect(screen.queryByLabelText("Issuer")).not.toBeInTheDocument();
  });
});
