import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@/test/render";

import { Field } from "./field";
import { TagsInput, type TagsInputProps, type TagsValue } from "./tags-input";

const words = (text: string) => text.split(/[\s,]+/).filter(Boolean);
const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

function setup(props: Partial<TagsInputProps> = {}, initial: string[] = []) {
  const held = { value: { items: initial, typing: "" } as TagsValue };
  function Held() {
    const [value, setValue] = useState(held.value);
    return (
      <Field label="Domains">
        <TagsInput
          split={words}
          words
          placeholder="acme.example"
          {...props}
          value={value}
          onChange={(next) => {
            held.value = next;
            setValue(next);
          }}
        />
      </Field>
    );
  }
  renderWithProviders(
    <>
      <Held />
      <button type="button">Elsewhere</button>
    </>,
  );
  return { user: userEvent.setup(), input: screen.getByLabelText("Domains"), held };
}

describe("a list typed into one field", () => {
  it("adds what was typed only after the click that leaves it, which would miss a button that moved", async () => {
    const { user, input, held } = setup();
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });

    await user.type(input, "a.example");
    await user.pointer({ keys: "[MouseLeft>]", target: elsewhere });
    expect(elsewhere).toHaveFocus();
    expect(held.value).toEqual({ items: [], typing: "a.example" });

    await user.pointer({ keys: "[/MouseLeft]", target: elsewhere });
    await waitFor(() => expect(held.value).toEqual({ items: ["a.example"], typing: "" }));
  });

  it("adds what was typed on Enter, a space, a comma and on leaving", async () => {
    const { user, input, held } = setup();

    await user.type(input, "a.example{Enter}b.example c.example,d.example");
    expect(held.value).toEqual({
      items: ["a.example", "b.example", "c.example"],
      typing: "d.example",
    });
    await user.click(screen.getByRole("button", { name: "Elsewhere" }));
    expect(held.value).toEqual({
      items: ["a.example", "b.example", "c.example", "d.example"],
      typing: "",
    });
  });

  it("keeps spaces and commas in items that may hold them", async () => {
    const { user, input, held } = setup({ words: false, split: lines });

    await user.type(input, "Platform team, EU{Enter}");
    expect(held.value.items).toEqual(["Platform team, EU"]);
  });

  it("adds a pasted list item by item, and no item twice", async () => {
    const { user, input, held } = setup({ words: false, split: lines }, ["ops"]);

    await user.click(input);
    await user.paste("ops\nstaff\n");
    expect(held.value).toEqual({ items: ["ops", "staff"], typing: "" });
  });

  it("removes an item by its button, and takes the last one back with Backspace", async () => {
    const { user, input, held } = setup({}, ["a.example", "b.example", "c.example"]);

    await user.click(screen.getByRole("button", { name: "Remove a.example" }));
    expect(held.value.items).toEqual(["b.example", "c.example"]);
    expect(input).toHaveFocus();
    await user.keyboard("{Backspace}");
    expect(held.value).toEqual({ items: ["b.example"], typing: "c.example" });
  });

  it("leaves a text with a problem to be corrected, and says when it was", async () => {
    const onChecked = vi.fn();
    const { user, input, held } = setup({
      check: (item) => (item.includes("@") ? "Leave out the name." : undefined),
      onChecked,
    });

    await user.type(input, "ada@a.example{Enter}");
    expect(held.value).toEqual({ items: [], typing: "ada@a.example" });
    expect(onChecked).toHaveBeenLastCalledWith("Leave out the name.");
    await user.clear(input);
    await user.type(input, "a.example{Enter}");
    expect(held.value.items).toEqual(["a.example"]);
    expect(onChecked).toHaveBeenLastCalledWith(undefined);
  });

  it("sends the form on Enter only with nothing left to add", async () => {
    const submitted = vi.fn((event: React.FormEvent) => event.preventDefault());
    renderWithProviders(
      <form onSubmit={submitted}>
        <TagsInput
          aria-describedby="none"
          split={words}
          value={{ items: ["a.example"], typing: "" }}
          onChange={vi.fn()}
        />
        <button>Save</button>
      </form>,
    );
    await userEvent.setup().type(screen.getByRole("textbox"), "{Enter}");
    expect(submitted).toHaveBeenCalledOnce();
  });

  it("shows its example while the list is empty, and drops a text of spaces", async () => {
    const { user, input, held } = setup({ words: false });

    expect(input).toHaveAttribute("placeholder", "acme.example");
    await user.type(input, "  ");
    await user.tab();
    expect(held.value).toEqual({ items: [], typing: "" });
  });

  it("takes a click beside the text as one on the field", async () => {
    const { user, input } = setup({}, ["a.example"]);

    await user.click(input.parentElement!);
    expect(input).toHaveFocus();
  });
});
