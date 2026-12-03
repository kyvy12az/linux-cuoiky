import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { ComponentCatalog } from "@/components/component-catalog";

it("lets the user filter and open a known MPN", async () => {
  const select = vi.fn();
  render(<ComponentCatalog onSelect={select} />);

  const part = await screen.findByRole("button", { name: /LM2596S-ADJ/ });
  fireEvent.click(part);
  expect(select).toHaveBeenCalledWith("LM2596S-ADJ");

  fireEvent.change(screen.getByLabelText("Lọc theo mã MPN"), { target: { value: "missing" } });
  expect(screen.getByText("Không tìm thấy mã phù hợp.")).toBeInTheDocument();
});
